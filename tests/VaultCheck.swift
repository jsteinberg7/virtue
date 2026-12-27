import Darwin
import Foundation

@main struct VaultCheck {
    static let files = FileManager.default
    static func main() {
        do {
            if CommandLine.arguments.count == 3 && CommandLine.arguments[1] == "--child" {
                // Only the parent-created temporary fixture is eligible.
                let legacy = URL(fileURLWithPath: CommandLine.arguments[2])
                guard legacy.deletingLastPathComponent().lastPathComponent.hasPrefix("VirtueVaultFixture-"),
                      let password = readLine() else { exit(1) }
                let opened = JournalVault(legacy: legacy)
                try opened.begin()
                try opened.unlock(password: password)
                print("ready"); fflush(stdout)
                _ = withExtendedLifetime(opened) { sleep(25) }
                return
            }
            try check()
            print("PASS first-run choice, verified per-journal chat and draft migration, exclusive access, wrong password, interrupted retirement, force-quit ejection, fresh encrypted creation and password rotation")
        } catch { print("FAIL", error.localizedDescription); exit(1) }
    }

    static func check() throws {
        let temp = files.temporaryDirectory.appendingPathComponent("VirtueVaultFixture-" + UUID().uuidString)
        let legacy = temp.appendingPathComponent("Old", isDirectory: true)
        let control = temp.appendingPathComponent("Old.vault")
        let mounted = control.appendingPathComponent("Mounted/Library")
        let entries = Data(#"[{"title":"Synthetic journal fixture"}]"#.utf8)
        let photo = Data((0..<256).map { UInt8($0) })
        let thread = UUID().uuidString.lowercased()
        let original = JournalLibrary(root:legacy)
        func chat(_ text: String) -> [String:Any] {
            ["id":thread, "title":text, "messages":[["role":"user","text":text]], "input":text + " draft", "scope":"chat"]
        }
        func verifyChats(_ root: URL) throws {
            let opened = JournalLibrary(root:root)
            try opened.loadExisting()
            for (id,text) in [("personal","Synthetic personal memory"),("business","Synthetic business decision")] {
                let listing = try opened.conversationListing(in:id)
                precondition(listing.unreadable == 0 && listing.threads.map { $0["id"] } == [thread])
                let result = try opened.conversation(in:id,id:thread)
                precondition(NSDictionary(dictionary:result).isEqual(to:chat(text)))
            }
        }
        var identity: UUID?
        let password = UUID().uuidString
        defer { if !files.fileExists(atPath: mounted.path) { try? files.removeItem(at:temp) } }

        try files.createDirectory(at: legacy.appendingPathComponent("media"), withIntermediateDirectories:true)
        try entries.write(to: legacy.appendingPathComponent("entries.json"))
        try photo.write(to: legacy.appendingPathComponent("media/test.png"))
        try original.load()
        try original.saveConversation(chat("Synthetic personal memory"),in:"personal")
        try original.saveConversation(chat("Synthetic business decision"),in:"business")
        try verifyChats(legacy)
        do {
            let vault = JournalVault(legacy:legacy)
            try vault.begin()
            precondition(!vault.accessible && !vault.protected && vault.touchIDIdentifier == nil)
            try vault.useUnencryptedLibrary()
            precondition(vault.accessible)
            do { try JournalVault(legacy:legacy).begin(); fatalError("A second instance accessed the same library") }
            catch let error as JournalVault.Issue { precondition(error.localizedDescription.contains("Another copy")) }
        }
        do {
            let vault = JournalVault(legacy: legacy)
            try vault.begin()
            precondition(vault.accessible && vault.choseUnencrypted)
            vault.sessionOpen = false
            try vault.enable(password:password)
            vault.sessionOpen = true
            identity = vault.touchIDIdentifier
            precondition(vault.accessible && vault.protected && identity != nil)
            let copy = try Data(contentsOf: vault.root.appendingPathComponent("entries.json"))
            precondition(copy == entries && !files.fileExists(atPath: legacy.path))
            try verifyChats(vault.root)
            vault.sessionOpen = false
            try vault.detach()
        }
        do {
            let vault = JournalVault(legacy:legacy)
            try vault.begin()
            precondition(vault.protected && !vault.accessible && !files.fileExists(atPath:mounted.path))
            precondition(vault.touchIDIdentifier == identity)
            do { try vault.unlock(password:"definitely wrong"); fatalError("Wrong password unlocked the image") } catch {}
            precondition(!files.fileExists(atPath:mounted.path))
            try Data().write(to:control.appendingPathComponent("Migration"))
            try files.createDirectory(at:legacy, withIntermediateDirectories:false)
            try Data("changed original".utf8).write(to: legacy.appendingPathComponent("entries.json"))
            do { try vault.unlock(password:password); fatalError("A divergent original was erased") } catch {}
            precondition(files.fileExists(atPath:legacy.appendingPathComponent("entries.json").path))
            try files.removeItem(at:legacy)
            let retired = control.appendingPathComponent("Verified original pending removal")
            try files.createDirectory(at:retired, withIntermediateDirectories:false)
            try Data("synthetic partial retirement".utf8).write(to:retired.appendingPathComponent("remaining"))
            try Data().write(to:control.appendingPathComponent("Retirement verified"))
            try vault.unlock(password:password)
            precondition(!files.fileExists(atPath:retired.path))
            let restoredPhoto = try Data(contentsOf:mounted.appendingPathComponent("media/test.png"))
            precondition(restoredPhoto == photo)
            try verifyChats(vault.root)
            try vault.detach()
        }
        let child = Process(), input = Pipe(), output = Pipe()
        child.executableURL = URL(fileURLWithPath: CommandLine.arguments[0])
        child.arguments = ["--child", legacy.path]
        child.standardInput = input; child.standardOutput = output
        try child.run()
        try input.fileHandleForWriting.write(contentsOf: Data((password + "\n").utf8))
        try input.fileHandleForWriting.close()
        let ready = try output.fileHandleForReading.read(upToCount: 6)
        precondition(ready == Data("ready\n".utf8) && files.fileExists(atPath: mounted.path))
        kill(child.processIdentifier, SIGKILL)
        child.waitUntilExit()
        for _ in 0..<100 {
            if !files.fileExists(atPath:mounted.path) { break }
            Thread.sleep(forTimeInterval:0.1)
        }
        precondition(!files.fileExists(atPath:mounted.path), "The helper did not detach the volume after a force quit")

        let fresh = JournalVault(legacy:temp.appendingPathComponent("New"))
        try fresh.begin()
        precondition(!fresh.accessible && !files.fileExists(atPath:fresh.legacy.path))
        do {
            try fresh.enable(password:"abc")
            fatalError("Three characters protected a new journal")
        } catch {}
        precondition(!fresh.protected && !files.fileExists(atPath:fresh.legacy.path))
        try fresh.enable(password:"fern", forBackups:true)
        precondition(fresh.backupCredential?.password == "fern" && fresh.backupCredential?.id == fresh.touchIDIdentifier)
        precondition(fresh.protected && !files.fileExists(atPath:fresh.legacy.path))
        precondition(fresh.touchIDIdentifier != nil && fresh.touchIDIdentifier != identity)
        try entries.write(to:fresh.root.appendingPathComponent("entries.json"))
        try fresh.detach()
        precondition(fresh.backupCredential == nil)
        try fresh.unlock(password:"fern")
        precondition(fresh.backupCredential == nil, "Never keep a session password without opt-in")
        try fresh.detach()
        try fresh.unlock(password:"fern", forBackups:true)
        precondition(fresh.backupCredential?.password == "fern" && fresh.backupCredential?.id == fresh.touchIDIdentifier)
        let reopened = try Data(contentsOf:fresh.root.appendingPathComponent("entries.json"))
        precondition(reopened == entries)
        let firstID = fresh.touchIDIdentifier
        let replacement = "New 🍂 pass"
        for (old, new) in [("fern","abc"), ("fern","fern"), ("fern","bad\0string"), ("wrong",replacement)] {
            do { try fresh.changePassword(from:old, to:new, forBackups:true); fatalError("Invalid rotation succeeded") }
            catch { precondition(fresh.touchIDIdentifier == firstID) }
        }
        try fresh.unlock(password:"fern", forBackups:true)
        try fresh.changePassword(from:"fern", to:replacement, forBackups:true)
        precondition(fresh.touchIDIdentifier != firstID && fresh.backupCredential?.id == fresh.touchIDIdentifier)
        precondition(fresh.backupCredential?.password == replacement)
        let pending = try fresh.pendingBackupChange()
        precondition(pending?.previous == firstID && pending?.updated == fresh.touchIDIdentifier)
        try fresh.completeBackupChange()
        try fresh.detach()
        do { try fresh.unlock(password:"fern"); fatalError("Old password still works") } catch {}
        try fresh.unlock(password:replacement)
        let rotated = try Data(contentsOf:fresh.root.appendingPathComponent("entries.json"))
        precondition(rotated == entries && fresh.backupCredential == nil)
        try fresh.detach()
    }
}
