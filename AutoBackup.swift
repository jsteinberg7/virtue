import Foundation

// Main-thread bookkeeping and a single background job. The vault lease serializes app instances.
final class AutoBackup {
    struct Snapshot: Codable {
        let id: UUID
        let date: Date

        var filename: String {
            let clock = ISO8601DateFormatter()
            let stamp = clock.string(from:date).replacingOccurrences(of:":", with:"-")
            return "Virtue Backup " + stamp + " " + id.uuidString + ".dmg"
        }
    }

    private struct State: Codable {
        var configurationID: String?
        var dirty: UUID?
        var history: [Snapshot] = []
        var completedAt: Date?
    }

    private let stateFile: URL
    private var state: State
    private var active: Job?
    private var needsStateWrite = false
    var isEnabled: Bool { state.configurationID != nil }
    var configurationID: String? { state.configurationID }
    var needsBackup: Bool { state.dirty != nil }
    var lastBackup: Date? { state.completedAt }
    var lastFilename: String? { state.history.last?.filename }

    init(stateDirectory: URL) throws {
        stateFile = stateDirectory.appendingPathComponent("Automatic backups.json")
        do { state = try JSONDecoder().decode(State.self, from:Data(contentsOf:stateFile)) }
        catch let error as CocoaError where error.code == .fileReadNoSuchFile { state = State() }
    }

    private func save(_ next: State) throws {
        try FileManager.default.createDirectory(at:stateFile.deletingLastPathComponent(), withIntermediateDirectories:true,
                                                attributes:[.posixPermissions:0o700])
        try JSONEncoder().encode(next).write(to:stateFile, options:.atomic)
        state = next
        needsStateWrite = false
    }

    func reset(configurationID: String?) throws {
        guard configurationID != state.configurationID else { return }
        var next = State()
        next.configurationID = configurationID
        if configurationID != nil { next.dirty = UUID() }
        try save(next)
        active?.cancel()
        active = nil
    }

    func markChanged() throws {
        guard isEnabled, state.dirty == nil || state.dirty == active?.generation else { return }
        // Keep a failed dirty mark in memory. A retry must still have a
        // generation to persist, including during an already-running backup.
        state.dirty = UUID()
        needsStateWrite = true
        try save(state)
    }

    func begin() throws -> Job? {
        guard active == nil, let generation = state.dirty, let configurationID = state.configurationID else { return nil }
        if needsStateWrite { try save(state) }
        let job = Job(configurationID:configurationID, generation:generation, history:state.history)
        active = job
        return job
    }

    func finish(_ job: Job) throws {
        guard active === job else { return }
        defer { active = nil }
        guard let completed = job.completedAt else { throw CocoaError(.fileWriteUnknown) }
        var next = state
        if next.dirty == job.generation { next.dirty = nil }
        next.history.removeAll { job.retired.contains($0.id) }
        next.history.append(job.snapshot)
        next.completedAt = completed
        try save(next)
    }

    func failed(_ job: Job) {
        if active === job { active = nil }
    }

    // Only cancel() crosses into the worker while it runs. The owner reads the
    // receipt after the completed worker hands the job back to the main queue.
    final class Job: @unchecked Sendable {
        let configurationID: String
        fileprivate let generation: UUID
        fileprivate let snapshot = Snapshot(id:UUID(), date:Date())
        fileprivate var completedAt: Date?
        fileprivate var retired = Set<UUID>()
        private let history: [Snapshot]
        private let cancellation = BackupCancellation()
        private let coordinator = NSFileCoordinator(filePresenter:nil)

        fileprivate init(configurationID: String, generation: UUID, history: [Snapshot]) {
            self.configurationID = configurationID
            self.generation = generation
            self.history = history
        }

        func cancel() {
            cancellation.cancel()
            coordinator.cancel()
        }

        // Only a fully closed encrypted image is ever moved into the selected folder.
        // A fresh filename per attempt preserves earlier archives even after a crash.
        func write(libraryRoot: URL, destination: URL, password: String) throws {
            try cancellation.check()
            guard try destination.resourceValues(forKeys:[.isDirectoryKey]).isDirectory == true else {
                throw CocoaError(.fileNoSuchFile)
            }
            let files = FileManager.default
            let archive = destination.appendingPathComponent(snapshot.filename)
            let stage = try files.url(for:.itemReplacementDirectory, in:.userDomainMask,
                                      appropriateFor:archive, create:true)
            defer { try? files.removeItem(at:stage) }
            let encrypted = stage.appendingPathComponent("Snapshot.dmg")
            // A worker reads its own catalog. Autosaves atomically replace entry files and
            // edits made during this job leave another generation pending.
            let source = JournalLibrary(root:libraryRoot)
            try source.loadExisting()
            try LibraryBackup.create(source, at:encrypted, password:password, cancellation:cancellation)
            try coordinatedWrite(to:archive, options:[]) { target in
                // Destination and replacement directory share a volume. Never overwrite a user's file.
                if renamex_np(encrypted.path, target.path, UInt32(RENAME_EXCL)) != 0 {
                    throw POSIXError(POSIXErrorCode(rawValue:errno) ?? .EIO)
                }
            }
            completedAt = Date()
            let versions = history + [snapshot]
            guard versions.count > AutoBackup.retainedUploads else { return }
            // Ask providers only about our own snapshots. Offline/unknown files are kept.
            let old = AutoBackup.expired(from:versions) { item in
                guard (try? self.cancellation.check()) != nil else { return false }
                return AutoBackup.uploaded(at:destination.appendingPathComponent(item.filename))
            }
            for item in old {
                do {
                    try coordinatedWrite(to:destination.appendingPathComponent(item.filename), options:.forDeleting) { url in
                        try files.removeItem(at:url)
                    }
                    retired.insert(item.id)
                } catch { break } // Retention can retry after a later successful backup.
            }
        }

        private func coordinatedWrite(to url: URL, options: NSFileCoordinator.WritingOptions,
                                      _ body: (URL) throws -> Void) throws {
            try cancellation.check()
            var error: NSError?
            var result: Result<Void, Error>?
            coordinator.coordinate(writingItemAt:url, options:options, error:&error) { target in
                result = Result {
                    try cancellation.check()
                    try body(target)
                }
            }
            if let error { throw error }
            guard let result else { throw CocoaError(.fileWriteUnknown) }
            try result.get()
        }
    }

    static let retainedUploads = 14

    static func expired(from versions: [Snapshot], uploaded: (Snapshot) -> Bool) -> [Snapshot] {
        let confirmed = versions.filter(uploaded)
        return Array(confirmed.dropLast(min(confirmed.count, retainedUploads)))
    }

    static func uploaded(at url: URL) -> Bool {
        BackupUploadStatus.read(at:url) == .uploaded
    }
}
