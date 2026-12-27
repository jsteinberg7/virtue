import Foundation
import SQLite3

@main
struct OpenCodeAuthCheck {
    @MainActor static func main() throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at:folder, withIntermediateDirectories:false)
        defer { try? FileManager.default.removeItem(at:folder) }
        let file = folder.appendingPathComponent("auth.json")
        let store = folder.appendingPathComponent("opencode.db")
        let openAI = "opencode:openai/fixture"
        let anthropic = "opencode:anthropic/fixture"
        let studio = "opencode:lmstudio/org/fixture"
        let data = Data(#"""
        {"chatgpt":[{"name":"GPT-5.4","id":"fixture"},{"name":"Invalid","id":"sk-synthetic"}],
         "openai":[{"name":"GPT-5 mini","id":"api-fixture"}],
         "anthropic":[{"name":"Claude Sonnet 4.6","id":"fixture"}]}
        """#.utf8)
        let catalog = try CloudCatalog(data:data)
        let subscription = catalog.choices(for:.chatgpt,matching:"")
        precondition(subscription.map(\.model) == [openAI] && subscription.first?.name == "GPT-5.4")
        precondition(catalog.choices(for:.chatgpt,matching:"gpt 54").first?.model == openAI)
        precondition(catalog.choices(for:.chatgpt,matching:"mini").isEmpty)
        precondition(catalog.choices(for:.openai,matching:"MINI").first?.model == "opencode:openai/api-fixture")
        precondition(catalog.choices(for:.anthropic,matching:"Sonnet 4").first?.model == anthropic)
        let picker = OpenCodePicker()
        picker.updateLocalModels([openAI, anthropic, studio])
        precondition(!picker.allows(openAI) && !picker.allows(anthropic) && picker.allows(studio))
        picker.reset()
        precondition(!picker.allows(studio))
        func login(_ model: String) throws -> [String:Any]? {
            try OpenCodeAuth.credentials(for:model, in:folder, now:Date(timeIntervalSince1970:1000))
        }
        func denied(_ model: String) {
            do {
                _ = try login(model)
                preconditionFailure("Unexpected credential")
            } catch {
                precondition(!error.localizedDescription.contains("fixture"))
            }
        }
        for local in [studio, "fixture:latest"] {
            let credential = try login(local)
            precondition(credential == nil)
        }
        denied(openAI)
        try Data(#"{"openai":{"type":"oauth","accountId":"account","access":"legacy","expires":1500000,"refresh":"fixture"},"anthropic":{"type":"api","key":"synthetic"}}"#.utf8).write(to:file)
        let oauth = try login(openAI)!
        precondition(oauth["access"] as? String == "legacy" && oauth["refresh"] as? String == "")
        precondition(oauth["methodID"] as? String == "chatgpt-browser")
        precondition(oauth["metadata"] as? [String:String] == ["accountID":"account"])
        let verified = try OpenCodeAuth.credentials(for:anthropic,requiring:CloudCatalog.Account.anthropic.credentialType,in:folder)
        precondition(verified["key"] as? String == "synthetic")
        do {
            _ = try OpenCodeAuth.credentials(for:anthropic,requiring:CloudCatalog.Account.chatgpt.credentialType,in:folder)
            preconditionFailure("Credential type changed without consent")
        } catch OpenCodeAuth.Failure.wrongAccount {}
        let legacy = try login(anthropic)
        precondition(legacy as? [String:String] == ["type":"key","key":"synthetic"])
        for bad in ["opencode:unknown/fixture","opencode:openai/sk-fake","opencode:openai/path/id"] { denied(bad) }
        var db: OpaquePointer?
        precondition(sqlite3_open(store.path,&db) == SQLITE_OK)
        defer { sqlite3_close(db) }
        func sql(_ query: String) {
            precondition(sqlite3_exec(db,query,nil,nil,nil) == SQLITE_OK)
        }
        sql("CREATE TABLE old_table (id TEXT)")
        let old = try login(anthropic)
        precondition(old?["key"] as? String == "synthetic")
        sql("CREATE TABLE credential (integration_id TEXT, active INTEGER, value TEXT)")
        denied(openAI) // A sign-out must not revive the legacy login.
        sql("""
        INSERT INTO credential VALUES
        ('anthropic',NULL,'{"type":"key","key":"migrated"}'),
        ('openai',0,'{"type":"key","key":"inactive"}')
        """)
        denied(openAI)
        let migrated = try login(anthropic)
        precondition(migrated?["key"] as? String == "migrated")
        sql("""
        INSERT INTO credential VALUES
        ('openai',1,'{"type":"oauth","access":"selected","refresh":"fixture","methodID":"chatgpt-headless","metadata":{"accountID":"chosen","other":"fixture"},"expires":1500000}')
        """)
        let selected = try login(openAI)!
        precondition(selected["access"] as? String == "selected" && selected["refresh"] as? String == "")
        precondition(selected["methodID"] as? String == "chatgpt-headless")
        precondition(selected["metadata"] as? [String:String] == ["accountID":"chosen"])
        sql("UPDATE credential SET active=1 WHERE integration_id='openai'")
        denied(openAI)
        sql("""
        DELETE FROM credential;
        INSERT INTO credential VALUES
        ('openai',1,'{"type":"oauth","methodID":"chatgpt-browser","access":"fixture","expires":990000}'),
        ('anthropic',1,'{"type":"oauth","methodID":"chatgpt-browser","access":"fixture","expires":1500000}')
        """)
        denied(openAI)
        denied(anthropic)
        sql("UPDATE credential SET value='bad fixture data'")
        denied(openAI)
        print("PASS OpenCode local consent, legacy credentials, active account isolation and expiry")
    }
}
