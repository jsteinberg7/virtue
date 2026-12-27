import Foundation

@main
struct AutoBackupCheck {
    static func main() throws {
        let files = FileManager.default
        let temp = files.temporaryDirectory.appendingPathComponent("virtue-auto-backup-" + UUID().uuidString)
        try files.createDirectory(at:temp, withIntermediateDirectories:false, attributes:[.posixPermissions:0o700])
        defer { try? files.removeItem(at:temp) }
        let metadata = temp.appendingPathComponent("private")
        let destination = temp.appendingPathComponent("simulated cloud")
        try files.createDirectory(at:destination, withIntermediateDirectories:false)
        let source = JournalLibrary(root:temp.appendingPathComponent("library"))
        let restored = JournalLibrary(root:temp.appendingPathComponent("replacement"))
        for library in [source, restored] {
            try library.load()
            try files.createDirectory(at:library.root.appendingPathComponent("media"), withIntermediateDirectories:false)
        }
        let secret = UUID().uuidString
        let privateText = "An invented observation for a backup test."
        let item: [String:Any] = ["id":"a", "date":"2026-12-01", "title":"Test entry",
                                  "blocks":[["id":"p","type":"text","text":privateText]]]
        try JSONSerialization.data(withJSONObject:[item]).write(to:source.journalURL(for:"personal"), options:.atomic)
        var engine = try AutoBackup(stateDirectory:metadata)
        try engine.markChanged()
        precondition(!engine.isEnabled && !engine.needsBackup && !files.fileExists(atPath:metadata.path))
        try engine.reset(configurationID:"fixture-device")
        let file = try files.contentsOfDirectory(at:metadata, includingPropertiesForKeys:nil).first!
        let before = try Data(contentsOf:file)
        try engine.markChanged()
        let coalesced = try Data(contentsOf:file)
        precondition(coalesced == before, "Repeated typing should use one pending generation")
        engine = try AutoBackup(stateDirectory:metadata)
        try engine.reset(configurationID:"fixture-device")
        precondition(engine.needsBackup && engine.lastBackup == nil, "A pending session survives restart")
        let first = try engine.begin()!
        let simultaneous = try engine.begin()
        precondition(simultaneous == nil)
        try first.write(libraryRoot:source.root, destination:destination, password:secret)
        try engine.markChanged()
        try engine.finish(first)
        precondition(engine.needsBackup && engine.lastBackup != nil, "A new edit during archiving must still require another backup")
        let firstURL = destination.appendingPathComponent(engine.lastFilename!)
        precondition(!AutoBackup.uploaded(at:firstURL), "A local write cannot prove cloud delivery")
        let count = try LibraryBackup.restore(firstURL, into:restored, password:secret)
        let recovered = try restored.read(restored.activeID) as? [[String:Any]]
        let blocks = recovered?.first?["blocks"] as? [[String:Any]]
        precondition(count == 2 && blocks?.first?["text"] as? String == privateText)
        do {
            _ = try LibraryBackup.restore(firstURL, into:restored, password:"wrong-passphrase")
            fatalError("A replacement computer could read this archive without the recovery password")
        } catch {}
        let retry = try engine.begin()!
        do {
            try retry.write(libraryRoot:source.root, destination:temp.appendingPathComponent("not-mounted"), password:secret)
            fatalError("An unavailable destination was accepted")
        } catch { engine.failed(retry) }
        engine = try AutoBackup(stateDirectory:metadata)
        precondition(engine.needsBackup && engine.lastFilename == firstURL.lastPathComponent)
        let interrupted = try engine.begin()!
        DispatchQueue.global().asyncAfter(deadline:.now()+0.05) { interrupted.cancel() }
        let started = Date()
        do {
            try interrupted.write(libraryRoot:source.root, destination:destination, password:secret)
            fatalError("A cancelled job published an archive")
        } catch { engine.failed(interrupted) }
        precondition(Date().timeIntervalSince(started) < 8, "Lock must promptly interrupt a background image operation")
        let afterCancel = try files.contentsOfDirectory(at:destination, includingPropertiesForKeys:nil)
        precondition(afterCancel.map(\.lastPathComponent) == [firstURL.lastPathComponent], "A cancellation must leave existing backups and no partial archive")
        let second = try engine.begin()!
        try second.write(libraryRoot:source.root, destination:destination, password:secret)
        try engine.finish(second)
        let secondName = engine.lastFilename!
        precondition(!engine.needsBackup && secondName != firstURL.lastPathComponent && files.fileExists(atPath:firstURL.path))
        engine = try AutoBackup(stateDirectory:metadata)
        precondition(!engine.needsBackup && engine.lastFilename == secondName)
        let noWork = try engine.begin()
        precondition(noWork == nil)
        let savedState = String(decoding:try Data(contentsOf:file), as:UTF8.self)
        precondition(!savedState.contains(secret) && !savedState.contains(privateText))
        try engine.markChanged()
        let stale = try engine.begin()!
        try engine.reset(configurationID:"new-folder")
        try engine.finish(stale)
        precondition(engine.needsBackup && engine.lastFilename == nil)
        try engine.reset(configurationID:nil)
        precondition(!engine.isEnabled && !engine.needsBackup && files.fileExists(atPath:firstURL.path))
        let versions = (0..<20).map { index in AutoBackup.Snapshot(id:UUID(), date:Date(timeIntervalSince1970:Double(index))) }
        let pending = Set([versions[0].id, versions[7].id, versions[16].id])
        let expired = AutoBackup.expired(from:versions) { !pending.contains($0.id) }
        precondition(expired.map(\.id) == versions[1...3].map(\.id), "Keep pending copies and fourteen newer confirmed uploads")
        print("PASS automatic encrypted snapshots, restore, interrupted and offline retry, concurrent edits, configuration isolation and conservative retention")
    }
}
