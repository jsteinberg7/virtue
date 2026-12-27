import Foundation

/// Runs on the UI thread. The archive worker reads atomically saved files on its own queue.
@MainActor
final class WritingSessionBackup {
    typealias Writer = (AutoBackup.Job, URL, String) throws -> Void
    let engine: AutoBackup
    private let writer: Writer
    private let availableLibrary: () -> URL?
    private let notify: () -> Void
    private let didSave: () -> Void
    private let idleDelay: TimeInterval
    private let awayDelay: TimeInterval
    private let retryDelay: TimeInterval
    private var scheduled: DispatchWorkItem?
    private var running: AutoBackup.Job?
    private var onStopped: (() -> Void)?
    private var active = true
    private var configuration: String?
    private(set) var failure: BackupProblem?
    var isRunning: Bool { running != nil }

    init(engine: AutoBackup, idleDelay: TimeInterval = 120, awayDelay: TimeInterval = 15,
         retryDelay: TimeInterval = 600, availableLibrary: @escaping () -> URL?,
         writer: @escaping Writer, didSave: @escaping () -> Void = {}, notify: @escaping () -> Void) {
        self.engine = engine
        self.idleDelay = idleDelay
        self.awayDelay = awayDelay
        self.retryDelay = retryDelay
        self.availableLibrary = availableLibrary
        self.writer = writer
        self.notify = notify
        self.didSave = didSave
    }

    func configure(_ id: String?) throws {
        try engine.reset(configurationID: id)
        if configuration != id { failure = nil }
        configuration = id
        schedule(after: 0)
        notify()
    }

    func changed() {
        guard configuration != nil else { return }
        let pending = engine.needsBackup
        do {
            try engine.markChanged()
            schedule(after: active ? idleDelay : awayDelay)
            if !pending { notify() }
        } catch { report(error); schedule(after: retryDelay) }
    }

    func setActive(_ value: Bool) {
        active = value
        if engine.needsBackup { schedule(after: value ? idleDelay : awayDelay) }
    }

    func resume() {
        if engine.needsBackup { schedule(after: 1) }
    }

    func retry() { schedule(after: 0) }

    private func schedule(after delay: TimeInterval) {
        scheduled?.cancel()
        scheduled = nil
        guard configuration != nil, engine.needsBackup, onStopped == nil else { return }
        let task = DispatchWorkItem { [weak self] in self?.attempt() }
        scheduled = task
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: task)
    }

    private func attempt() {
        scheduled = nil
        guard !isRunning, engine.needsBackup else { return }
        guard let root = availableLibrary() else { schedule(after: 30); return }
        start(root: root)
    }

    private func report(_ error: Error) {
        failure = .classify(error, during:.state)
        notify()
    }

    private func start(root: URL) {
        guard let configuration else { return }
        do {
            guard let job = try engine.begin() else { return }
            running = job
            // Retain the previous error until this archive has actually been saved.
            notify()
            let write = writer
            DispatchQueue.global(qos: .utility).async {
                let result = Result { try write(job, root, configuration) }
                DispatchQueue.main.async { self.completed(job, result) }
            }
        } catch { report(error); schedule(after: retryDelay) }
    }

    private func completed(_ job: AutoBackup.Job, _ writeResult: Result<Void, Error>) {
        running = nil
        do {
            try writeResult.get()
            try engine.finish(job)
            failure = nil
            didSave()
        } catch {
            engine.failed(job)
            if !(error is CancellationError) {
                if case .success = writeResult { failure = .classify(error, during:.state) }
                else { failure = .classify(error, during:.archive) }
            }
        }
        notify()
        if let done = onStopped {
            onStopped = nil
            done()
        } else if scheduled == nil {
            schedule(after: failure == nil ? (active ? idleDelay : awayDelay) : retryDelay)
        }
    }

    /// Wait for the source to be released before unmounting or migrating a library.
    func pause(_ done: @escaping () -> Void) {
        scheduled?.cancel()
        scheduled = nil
        guard let running else { done(); return }
        afterCurrentJob(done)
        running.cancel()
    }

    private func afterCurrentJob(_ action: @escaping () -> Void) {
        let previous = onStopped
        onStopped = { previous?(); action() }
    }

    /// The editor has already flushed and stopped accepting input. Include that final revision
    /// before a normal quit. An unavailable destination remains pending across launches.
    func finishSession(root: URL, mayContinue: @escaping () -> Bool, done: @escaping () -> Void) {
        scheduled?.cancel()
        scheduled = nil
        guard configuration != nil, engine.needsBackup, mayContinue() else { pause(done); return }
        if isRunning {
            afterCurrentJob {
                guard self.failure == nil else { done(); return }
                self.finishSession(root: root, mayContinue: mayContinue, done: done)
            }
            return
        }
        start(root: root)
        if isRunning { afterCurrentJob(done) }
        else { done() }
    }
}
