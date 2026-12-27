import Foundation

// Run the production scheduler and image writer. Only the destination and timing
// are synthetic. Gates let the fixture edit again while a known snapshot is open.
private final class Writer {
    enum Mode { case online, offline, holdBeforeWriting, holdAfterWriting }
    let folder: URL
    private let password: String
    private let lock = NSLock()
    private let release = DispatchSemaphore(value:0)
    private var mode: Mode = .online
    private var waiting = false
    private var attempts = 0
    init(_ folder: URL, _ password: String) { self.folder = folder; self.password = password }
    func use(_ value: Mode) { lock.withLock { mode = value } }
    var held: Bool { lock.withLock { waiting } }
    var count: Int { lock.withLock { attempts } }
    func proceed() { release.signal() }
    func write(_ job: AutoBackup.Job, _ root: URL, _ id: String) throws {
        precondition(id == job.configurationID)
        let action = lock.withLock { attempts += 1; return mode }
        if action == .offline { throw CocoaError(.fileWriteNoPermission) }
        func hold() {
            lock.withLock { waiting = true }
            precondition(release.wait(timeout:.now()+30) == .success)
            lock.withLock { waiting = false }
        }
        if action == .holdBeforeWriting { hold() }
        try job.write(libraryRoot:root, destination:folder, password:password)
        if action == .holdAfterWriting { hold() }
    }
}

@main struct WritingSessionBackupCheck {
    @MainActor static func main() async throws {
        let files = FileManager.default
        let root = files.temporaryDirectory.appendingPathComponent("virtue-session-test-" + UUID().uuidString, isDirectory:true)
        let folder = root.appendingPathComponent("cloud fixture"), state = root.appendingPathComponent("control")
        try files.createDirectory(at:folder, withIntermediateDirectories:true, attributes:[.posixPermissions:0o700])
        defer { try? files.removeItem(at:root) }
        let journal = JournalLibrary(root:root.appendingPathComponent("writer"))
        let replacement = JournalLibrary(root:root.appendingPathComponent("replacement"))
        for library in [journal,replacement] {
            try library.load()
            try files.createDirectory(at:library.root.appendingPathComponent("media"), withIntermediateDirectories:false)
        }
        let password = UUID().uuidString, writer = Writer(folder,password)
        var saves = 0
        func makeSession() throws -> WritingSessionBackup {
            WritingSessionBackup(engine:try AutoBackup(stateDirectory:state), idleDelay:0.7, awayDelay:0.05, retryDelay:0.18,
                                 availableLibrary:{ journal.root }, writer:writer.write, didSave:{ saves += 1 }, notify:{})
        }
        func wait(_ label: String, _ condition: () -> Bool) async throws {
            let end = Date().addingTimeInterval(40)
            while !condition() {
                precondition(Date() < end, "Timed out waiting for \(label)")
                try await Task.sleep(nanoseconds:10_000_000)
            }
        }
        var session = try makeSession()
        func latest(_ text: String) throws {
            let entry: [String:Any] = ["id":"fixture", "title":"Test", "date":"2026-12-08", "blocks":[["id":"p","type":"text","text":text]]]
            try JSONSerialization.data(withJSONObject:[entry]).write(to:journal.journalURL(for:"personal"), options:.atomic)
            session.changed()
        }
        func countFiles() throws -> Int { try files.contentsOfDirectory(atPath:folder.path).filter { $0.hasSuffix(".dmg") }.count }
        func expectCount(_ n: Int) throws { let count = try countFiles(); precondition(count == n, "Expected \(n) completed backups, found \(count)") }
        func settled() -> Bool { !session.isRunning && !session.engine.needsBackup && session.failure == nil }
        try session.configure("fixture")
        try await wait("initial opted-in backup", settled)
        try expectCount(1)
        try latest("First edit.")
        try latest("Second edit.")
        precondition(writer.count == 1)
        try await wait("two quick edits in one archive", settled)
        try expectCount(2)
        session.setActive(false)
        _ = try journal.read("personal")
        session.setActive(true)
        session.resume()
        session.retry()
        try await Task.sleep(nanoseconds:800_000_000)
        try expectCount(2)

        // Leaving the app should use the shorter away grace after a new edit.
        try latest("A short session.")
        writer.use(.holdBeforeWriting)
        session.setActive(false)
        try await wait("away-triggered worker", { writer.held })
        writer.use(.online)
        writer.proceed()
        try await wait("away snapshot", settled)
        try expectCount(3)

        // The previous archive already captured the third edit. A clean quit must
        // wait for that job, then archive the later edit before signalling done.
        writer.use(.holdAfterWriting)
        try latest("Before my final edit.")
        session.retry()
        try await wait("already captured previous revision", { writer.held })
        try latest("Final words before quit.")
        var closed = false
        session.finishSession(root:journal.root, mayContinue:{ true }, done:{ closed = true })
        precondition(!closed)
        writer.use(.online)
        writer.proceed()
        try await wait("final save barrier", { closed })
        precondition(settled())
        try expectCount(5)
        let newest = folder.appendingPathComponent(session.engine.lastFilename!)
        _ = try LibraryBackup.restore(newest, into:replacement, password:password)
        let restored = try replacement.read(replacement.activeID) as? [[String:Any]]
        let blocks = restored?.first?["blocks"] as? [[String:Any]]
        precondition(blocks?.first?["text"] as? String == "Final words before quit.")

        writer.use(.offline)
        try latest("Pending after an unavailable drive.")
        session.retry()
        try await wait("unavailable destination", { session.failure != nil })
        precondition(session.engine.needsBackup)
        let originalError = session.failure
        writer.use(.holdBeforeWriting)
        try await wait("automatic retry started", { writer.held })
        precondition(session.isRunning && session.failure == originalError)
        writer.use(.online)
        writer.proceed()
        try await wait("automatic retry", settled)
        try expectCount(6)

        writer.use(.offline)
        try latest("Offline when quitting.")
        closed = false
        session.finishSession(root:journal.root, mayContinue:{ true }, done:{ closed = true })
        try await wait("quit offline", { closed })
        precondition(session.engine.needsBackup && session.failure != nil)
        writer.use(.online)
        session = try makeSession()
        try session.configure("fixture")
        try await wait("retry after new app session", settled)
        try expectCount(7)

        writer.use(.holdBeforeWriting)
        try latest("Typing before locking.")
        session.retry()
        try await wait("active worker before privacy lock", { writer.held })
        var released = false
        session.pause { released = true }
        precondition(!released)
        writer.use(.online)
        writer.proceed()
        try await wait("lock waits for cancellation", { released })
        precondition(!session.isRunning && session.engine.needsBackup)
        try expectCount(7)
        session.resume()
        try await wait("resume remaining work on unlock", settled)
        try expectCount(8)
        // Simulate a transient state write failure with no previous dirty
        // generation. Retry must persist it and run a real encrypted backup.
        let saved = saves
        let previous = root.appendingPathComponent("old state")
        try files.moveItem(at:state, to:previous)
        try Data([1]).write(to:state)
        try latest("Save after failure")
        precondition(session.failure?.action == .retry && session.engine.needsBackup && saves == saved)
        try files.removeItem(at:state)
        try files.moveItem(at:previous, to:state)
        session.retry()
        try await wait("retry dirty mark", settled)
        precondition(saves == saved + 1)
        try expectCount(9)
        print("PASS automatic idle/away archives, coalesced typing, read-only sessions, final edit during quit, encrypted restore, offline retry after restart and cancellation before locking")
    }
}
