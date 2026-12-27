import Foundation

private final class TestPasswords: AutoBackupPasswords {
    var items = [String:String]()
    var saves = 0, reads = 0, removes = 0
    var rejectSave = false, rejectRemoval = false
    func save(_ password: String, id: String) throws {
        saves += 1
        if rejectSave { throw CocoaError(.fileWriteNoPermission) }
        items[id] = password
    }
    func read(id: String) throws -> String {
        reads += 1
        guard let value = items[id] else { throw CocoaError(.fileReadNoSuchFile) }
        return value
    }
    func remove(id: String) throws {
        removes += 1
        if rejectRemoval { throw CocoaError(.fileWriteNoPermission) }
        items.removeValue(forKey:id)
    }
}

@main struct AutoBackupSetupCheck {
    static func main() throws {
        let suite = "virtue-setup-fixture-" + UUID().uuidString
        let defaults = UserDefaults(suiteName:suite)!
        let root = FileManager.default.temporaryDirectory.resolvingSymlinksInPath().appendingPathComponent(suite, isDirectory:true)
        try FileManager.default.createDirectory(at:root, withIntermediateDirectories:false)
        defer { defaults.removePersistentDomain(forName:suite); try? FileManager.default.removeItem(at:root) }
        var available = true, account = NSUUID(), touchedDrive = false
        let passwords = TestPasswords()
        let drive = AutoBackupDrive(suggestedRoot:root, contains:{ url in
            touchedDrive = true
            var relation = FileManager.URLRelationship.other
            try? FileManager.default.getRelationship(&relation, ofDirectoryAt:root, toItemAt:url)
            return available && relation != .other
        }, identity:{ account })
        func makeSetup() -> AutoBackupSetup { AutoBackupSetup(defaults:defaults, passwords:passwords, drive:drive) }
        let setup = makeSetup()
        func rejected(_ operation: () throws -> Void) {
            do { try operation(); fatalError("Expected rejection") } catch {}
        }
        precondition(!setup.isEnabled && !touchedDrive && passwords.reads == 0)
        rejected { try setup.enable(in:root, password:"x") }
        precondition(!touchedDrive && passwords.saves == 0)
        try setup.enable(in:root, password:"synthetic-passphrase")
        let first = setup.configurationID!, folder = root.appendingPathComponent("Virtue Backups", isDirectory:true)
        let reopened = makeSetup()
        precondition(reopened.vaultID == nil)
        try reopened.withDestinationAndPassword(expectedID:first, libraryCredential:(UUID(), "unused")) { url, password in
            precondition(url.lastPathComponent == folder.lastPathComponent && password == "synthetic-passphrase")
        }
        let persisted = defaults.persistentDomain(forName:suite)!
        let bytes = try PropertyListSerialization.data(fromPropertyList:persisted, format:.binary, options:0)
        precondition(bytes.range(of:Data("synthetic-passphrase".utf8)) == nil)
        let oldAccount = account
        account = NSUUID()
        rejected { try reopened.withDestinationAndPassword(expectedID:first) { _,_ in fatalError() } }
        account = oldAccount
        available = false
        rejected { try reopened.withDestinationAndPassword(expectedID:first) { _,_ in fatalError() } }
        precondition(passwords.reads == 1)
        available = true
        passwords.rejectSave = true
        rejected { try reopened.enable(in:root, password:"different-key") }
        precondition(reopened.configurationID == first && passwords.items.count == 1)
        passwords.rejectSave = false
        try reopened.enable(in:root, password:"different-key")
        let second = reopened.configurationID!
        precondition(first != second && passwords.items.count == 1 && passwords.items[second] == "different-key")
        rejected { try reopened.withDestinationAndPassword(expectedID:first) { _,_ in fatalError() } }
        try FileManager.default.moveItem(at:folder, to:root.appendingPathComponent("renamed", isDirectory:true))
        try FileManager.default.createDirectory(at:folder, withIntermediateDirectories:false)
        // If the OS follows the bookmark to the original, only that original is allowed.
        _ = try? reopened.withDestinationAndPassword(expectedID:second) { url,_ in precondition(url.lastPathComponent == "renamed") }
        passwords.rejectRemoval = true
        rejected { try reopened.disable() }
        precondition(!makeSetup().isEnabled && passwords.items.count == 1)
        passwords.rejectRemoval = false
        try makeSetup().disable()
        precondition(passwords.items.isEmpty)
        print("PASS opt-in, local Keychain references, folder/account identity, restart, setup rollback, and disable with deferred credential cleanup")

        let counts = (passwords.saves, passwords.reads, passwords.removes)
        let library = UUID(), secret = "synthetic-library-secret"
        passwords.rejectSave = true
        passwords.rejectRemoval = true
        try setup.enableForLibrary(library)
        let bound = makeSetup(), id = bound.configurationID!
        precondition(bound.vaultID == library)
        rejected { try bound.withDestinationAndPassword(expectedID:id) { _,_ in fatalError() } }
        rejected { try bound.withDestinationAndPassword(expectedID:id, libraryCredential:(UUID(), secret)) { _,_ in fatalError() } }
        rejected { try bound.withDestinationAndPassword(expectedID:id, libraryCredential:(library, "")) { _,_ in fatalError() } }
        let result = try bound.withDestinationAndPassword(expectedID:id, libraryCredential:(library, secret)) { url, password in
            url.standardizedFileURL == folder.standardizedFileURL && password == secret
        }
        precondition(result)
        let snapshot = try PropertyListSerialization.data(fromPropertyList:defaults.persistentDomain(forName:suite)!, format:.binary, options:0)
        precondition(snapshot.range(of:Data(secret.utf8)) == nil)
        available = false
        rejected { try bound.enableForLibrary(UUID()) }
        precondition(bound.configurationID == id && bound.vaultID == library)
        available = true
        try bound.enableForLibrary(library)
        precondition(bound.configurationID != id)
        rejected { try bound.withDestinationAndPassword(expectedID:id, libraryCredential:(library, secret)) { _,_ in fatalError() } }
        try bound.disable()
        precondition(!makeSetup().isEnabled && makeSetup().vaultID == nil)
        precondition((passwords.saves, passwords.reads, passwords.removes) == counts)
        print("PASS unlocked library credential required, no password persistence or Keychain activity, safe reconfiguration and disable")

        passwords.rejectSave = false
        passwords.rejectRemoval = false
        try setup.enableForLibrary(library)
        try setup.enable(in:root, password:"separate-password")
        let separate = setup.configurationID!
        precondition(setup.vaultID == nil && passwords.removes == counts.2)
        try setup.withDestinationAndPassword(expectedID:separate, libraryCredential:(library, secret)) { _, password in
            precondition(password == "separate-password")
        }
        try setup.enableForLibrary(library)
        precondition(setup.vaultID == library && passwords.items.isEmpty && passwords.removes == counts.2 + 1)
        try setup.disable()
        precondition(passwords.removes == counts.2 + 1)
        print("PASS switching modes retires only the separate password")

        let updated = UUID()
        try setup.useUpdatedLibraryPassword(previousID:library, newID:updated)
        precondition(!setup.isEnabled)
        try setup.enableForLibrary(library)
        let original = setup.configurationID!
        rejected { try setup.useUpdatedLibraryPassword(previousID:UUID(), newID:updated) }
        precondition(setup.configurationID == original && setup.vaultID == library)
        try setup.useUpdatedLibraryPassword(previousID:library, newID:updated)
        precondition(makeSetup().configurationID == original && makeSetup().vaultID == updated)
        rejected { try setup.withDestinationAndPassword(expectedID:original, libraryCredential:(library, secret)) { _,_ in fatalError() } }
        precondition(passwords.removes == counts.2 + 1)

        let custom = root.appendingPathComponent("Custom", isDirectory:true)
        try FileManager.default.createDirectory(at:custom, withIntermediateDirectories:false)
        try setup.enable(in:custom, password:"synthetic-old-password")
        let retained = setup.configurationID!, reads = passwords.reads
        available = false
        passwords.rejectRemoval = true
        rejected { try setup.useUpdatedLibraryPassword(previousID:library, newID:updated) }
        precondition(makeSetup().vaultID == updated && setup.configurationID == retained && passwords.items[retained] != nil)
        passwords.rejectRemoval = false
        try makeSetup().useUpdatedLibraryPassword(previousID:updated, newID:updated)
        precondition(passwords.items.isEmpty && passwords.reads == reads)
        available = true
        account = NSUUID()
        rejected { try setup.withDestination(expectedID:retained) { _ in fatalError() } }
        account = oldAccount
        try makeSetup().withDestinationAndPassword(expectedID:retained, libraryCredential:(updated, secret)) { url, password in
            precondition(url.standardizedFileURL == custom.appendingPathComponent("Virtue Backups", isDirectory:true).standardizedFileURL)
            precondition(password == secret)
        }
        precondition(passwords.reads == reads)
        print("PASS changing password preserves backup identity, custom destination and account, with retryable Keychain cleanup")
    }
}
