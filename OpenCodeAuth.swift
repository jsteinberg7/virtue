import Foundation
import SQLite3

/// Called only after native consent. Do not forward refresh tokens, credential
/// labels or other provider metadata to the per-turn OpenCode process.
enum OpenCodeAuth {
    enum Failure: LocalizedError {
        case unavailable, expired, ambiguous, wrongAccount

        var errorDescription: String? {
            switch self {
            case .unavailable: return "Sign in to this provider in OpenCode first."
            case .wrongAccount: return "Choose the account type you use in OpenCode, or switch accounts there."
            case .expired: return "Your ChatGPT login has expired. Sign in again through OpenCode."
            case .ambiguous: return "Select one active account for this provider in OpenCode, then reconnect."
            }
        }
    }

    static func cloudModel(provider: String, id: String) -> String? {
        let name = id.trimmingCharacters(in:.whitespacesAndNewlines)
        guard ["openai", "anthropic"].contains(provider),
              name.range(of:"^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$",options:.regularExpression) != nil,
              !name.lowercased().hasPrefix("sk-") else { return nil }
        return "opencode:" + provider + "/" + name
    }

    static func credentials(for model: String, requiring type: String,
                            in directory: URL = FileManager.default.homeDirectoryForCurrentUser
                                .appendingPathComponent(".local/share/opencode")) throws -> [String:Any] {
        guard let login = try credentials(for:model,in:directory) else { throw Failure.unavailable }
        guard login["type"] as? String == type else { throw Failure.wrongAccount }
        return login
    }

    static func credentials(for model: String, in directory: URL, now: Date = Date()) throws -> [String:Any]? {
        guard model.hasPrefix("opencode:") else { return nil }
        if model.hasPrefix("opencode:lmstudio/") { return nil }
        let parts = model.dropFirst("opencode:".count).split(separator:"/",maxSplits:1)
        guard parts.count == 2, cloudModel(provider:String(parts[0]), id:String(parts[1])) == model else {
            throw Failure.unavailable
        }
        let provider = String(parts[0])
        let credential = try activeLogin(provider, directory.appendingPathComponent("opencode.db"))
        let legacy = credential == nil
        let login = try credential ?? legacyLogin(provider, directory.appendingPathComponent("auth.json"))
        let type = login["type"] as? String
        if type == (legacy ? "api" : "key") {
            return ["type":"key", "key":try token(login["key"])]
        }
        let method = legacy ? "chatgpt-browser" : login["methodID"] as? String
        guard provider == "openai", type == "oauth",
              let method, ["chatgpt-browser","chatgpt-headless"].contains(method),
              let expires = login["expires"] as? Int64 else { throw Failure.unavailable }
        guard Double(expires) > (now.timeIntervalSince1970 + 60) * 1000 else { throw Failure.expired }
        var value: [String:Any] = ["type":"oauth", "methodID":method, "access":try token(login["access"]),
                                   "refresh":"", "expires":expires]
        if let account = legacy ? login["accountId"] : (login["metadata"] as? [String:Any])?["accountID"] {
            value["metadata"] = ["accountID":try token(account)]
        }
        return value
    }

    private static func token(_ raw: Any?) throws -> String {
        guard let value = raw as? String, !value.isEmpty, value.utf8.count <= 65536,
              value.utf8.allSatisfy({ (33...126).contains($0) }) else { throw Failure.unavailable }
        return value
    }

    private static func legacyLogin(_ provider: String, _ url: URL) throws -> [String:Any] {
        guard let file = try? url.resourceValues(forKeys:[.fileSizeKey,.isRegularFileKey,.isSymbolicLinkKey]),
              file.isRegularFile == true, file.isSymbolicLink == false, let size = file.fileSize, size <= 1048576,
              let data = try? Data(contentsOf:url),
              let all = try? JSONSerialization.jsonObject(with:data) as? [String:Any] else { throw Failure.unavailable }
        let matches = all.filter { $0.key == provider || $0.key == provider + "/" }
        guard matches.count <= 1 else { throw Failure.ambiguous }
        guard let value = matches.first?.value as? [String:Any] else { throw Failure.unavailable }
        return value
    }

    /// nil only for pre-v2 installs. A signed-out, locked or corrupt v2 store
    /// must never resurrect an older credential from auth.json.
    private static func activeLogin(_ provider: String, _ url: URL) throws -> [String:Any]? {
        var info = stat()
        guard lstat(url.path, &info) == 0 else {
            if errno == ENOENT { return nil }
            throw Failure.unavailable
        }
        guard info.st_mode & S_IFMT == S_IFREG else { throw Failure.unavailable }
        guard let parent = realpath(url.deletingLastPathComponent().path,nil) else { throw Failure.unavailable }
        defer { free(parent) }
        let path = String(cString:parent) + "/" + url.lastPathComponent
        var db: OpaquePointer?
        defer { sqlite3_close(db) }
        guard sqlite3_open_v2(path, &db, SQLITE_OPEN_READONLY | SQLITE_OPEN_NOFOLLOW, nil) == SQLITE_OK,
              sqlite3_exec(db,"PRAGMA trusted_schema=OFF",nil,nil,nil) == SQLITE_OK else { throw Failure.unavailable }
        var schema: OpaquePointer?
        defer { sqlite3_finalize(schema) }
        guard sqlite3_prepare_v2(db,"SELECT type FROM sqlite_master WHERE name='credential'",-1,&schema,nil) == SQLITE_OK else {
            throw Failure.unavailable
        }
        let status = sqlite3_step(schema)
        if status == SQLITE_DONE { return nil }
        guard status == SQLITE_ROW, let type = sqlite3_column_text(schema,0),
              String(cString:type) == "table" else { throw Failure.unavailable }

        // Migrated v1 logins can have a NULL active bit. Accept that only for
        // a single account. An explicit inactive bit never grants access.
        let sql = """
        SELECT value FROM credential WHERE integration_id=?1 AND
        (active=1 OR (active IS NULL AND (SELECT count(*) FROM credential WHERE integration_id=?1)=1))
        LIMIT 2
        """
        var rows: OpaquePointer?
        defer { sqlite3_finalize(rows) }
        guard sqlite3_prepare_v2(db,sql,-1,&rows,nil) == SQLITE_OK,
              sqlite3_bind_text(rows,1,provider,-1,unsafeBitCast(-1,to:sqlite3_destructor_type.self)) == SQLITE_OK,
              sqlite3_step(rows) == SQLITE_ROW,
              sqlite3_column_type(rows,0) == SQLITE_TEXT,
              (1...131072).contains(sqlite3_column_bytes(rows,0)),
              let bytes = sqlite3_column_blob(rows,0) else { throw Failure.unavailable }
        let data = Data(bytes:bytes,count:Int(sqlite3_column_bytes(rows,0)))
        guard sqlite3_step(rows) == SQLITE_DONE else { throw Failure.ambiguous }
        guard let value = try? JSONSerialization.jsonObject(with:data) as? [String:Any] else { throw Failure.unavailable }
        return value
    }
}
