import Foundation

private final class NoKeychain: AutoBackupPasswords {
    func save(_ password:String, id:String) throws { fatalError("Unexpected Keychain write") }
    func read(id:String) throws -> String { fatalError("Unexpected Keychain read") }
    func remove(id:String) throws { fatalError("Unexpected Keychain removal") }
}

@main struct PasswordBackupCheck {
    static func main() throws {
        let suite = "virtue-rotation-" + UUID().uuidString
        let defaults = UserDefaults(suiteName:suite)!
        let files = FileManager.default
        let root = files.temporaryDirectory.resolvingSymlinksInPath().appendingPathComponent(suite, isDirectory:true)
        try files.createDirectory(at:root, withIntermediateDirectories:false, attributes:[.posixPermissions:0o700])
        let vault = JournalVault(legacy:root.appendingPathComponent("Library"))
        defer {
            defaults.removePersistentDomain(forName:suite)
            try? vault.detach()
            if !vault.needsEject { try? files.removeItem(at:root) }
        }
        let account = NSUUID()
        let drive = AutoBackupDrive(suggestedRoot:root, contains:{ url in
            var relation = FileManager.URLRelationship.other
            try? files.getRelationship(&relation, ofDirectoryAt:root, toItemAt:url)
            return relation != .other
        }, identity:{ account })
        let setup = AutoBackupSetup(defaults:defaults, passwords:NoKeychain(), drive:drive)
        let old = UUID().uuidString, new = "🌱" + UUID().uuidString
        try vault.begin()
        try vault.enable(password:old, forBackups:true)
        let library = JournalLibrary(root:vault.root)
        try library.load()
        try files.createDirectory(at:library.root.appendingPathComponent("media"), withIntermediateDirectories:true)
        try setup.enableForLibrary(vault.touchIDIdentifier!)
        let id = setup.configurationID!
        let engine = try AutoBackup(stateDirectory:vault.control)
        try engine.reset(configurationID:id)
        func snapshot() throws -> URL {
            let job = try engine.begin()!
            try setup.withDestinationAndPassword(expectedID:id, libraryCredential:vault.backupCredential) { folder, secret in
                try job.write(libraryRoot:vault.root, destination:folder, password:secret)
            }
            try engine.finish(job)
            return root.appendingPathComponent("Virtue Backups").appendingPathComponent(engine.lastFilename!)
        }
        let before = try snapshot()
        try vault.changePassword(from:old, to:new, forBackups:true)
        let transition = try vault.pendingBackupChange()!
        // Repeat after a simulated interruption between relinking and scheduling.
        for _ in 0..<2 {
            try setup.useUpdatedLibraryPassword(previousID:transition.previous, newID:transition.updated)
        }
        try engine.markChanged()
        try vault.completeBackupChange()
        let after = try snapshot()
        try vault.detach()
        precondition(before != after)
        let restored = JournalLibrary(root:root.appendingPathComponent("Restored"))
        try restored.load()
        try files.createDirectory(at:restored.root.appendingPathComponent("media"), withIntermediateDirectories:true)
        do {
            _ = try LibraryBackup.restore(after, into:restored, password:old)
            fatalError("The old password opened the post-change backup")
        } catch {}
        let newCount = try LibraryBackup.restore(after, into:restored, password:new)
        let oldCount = try LibraryBackup.restore(before, into:restored, password:old)
        precondition(newCount > 0 && newCount == oldCount)
        print("PASS automatic backup rotation, old password rejection and historical restore")
    }
}
