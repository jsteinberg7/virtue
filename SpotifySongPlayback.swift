import AppKit
import Carbon

enum SpotifyPlaybackState: String { case playing, paused, stopped }

protocol SpotifyPlaybackTransport: Sendable {
    func prepare() async throws
    func start(_ id: String, resume: Bool) async throws
    func state(of id: String) async throws -> SpotifyPlaybackState
    func pauseIfPlaying(_ id: String) async throws -> Bool
}

enum SpotifyPlaybackError: LocalizedError {
    case invalidTrack, notInstalled, permission, unavailable
    var errorDescription: String? {
        switch self {
        case .invalidTrack: return "Choose a Spotify track link."
        case .notInstalled: return "Install Spotify for Mac and sign in to play the full track."
        case .permission: return "Allow Virtue to control Spotify in System Settings → Privacy & Security → Automation."
        case .unavailable: return "Spotify couldn’t play this track. Check that you’re signed in and your account can play it on demand."
        }
    }
}

@MainActor
final class SpotifySongPlayback {
    private let desktop: any SpotifyPlaybackTransport
    private var generation: UInt = 0
    private var ownedTrack: String?
    private var lastChange: Task<Void, Error>?
    private var preparation: Task<Void, Error>?
    private var confirmationDeadline: ContinuousClock.Instant?
    private var latePauses: [String:UUID] = [:]

    init(transport: any SpotifyPlaybackTransport = SpotifyDesktopTransport()) { desktop = transport }

    // Keep commands ordered even while a journal closes or the user switches tracks.
    // Authorization is outside this queue so locking never waits on a permission sheet.
    private func enqueue(_ change: @escaping @MainActor () async throws -> Void) -> Task<Void, Error> {
        let previous = lastChange
        let task = Task { @MainActor in
            _ = await previous?.result
            try await change()
        }
        lastChange = task
        return task
    }

    func play(trackID: String) async throws {
        let bytes = trackID.utf8
        guard bytes.count == 22, bytes.allSatisfy({
            (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0)
        }) else { throw SpotifyPlaybackError.invalidTrack }
        generation &+= 1
        let request = generation
        preparation?.cancel()
        let authorize = Task { try await desktop.prepare() }
        preparation = authorize
        try await withTaskCancellationHandler { try await authorize.value } onCancel: { authorize.cancel() }
        try Task.checkCancellation()
        guard request == generation else { throw CancellationError() }
        preparation = nil

        try await enqueue { [self] in
            guard request == generation else { throw CancellationError() }
            latePauses[trackID] = nil
            try await desktop.start(trackID, resume: ownedTrack == trackID)
            ownedTrack = trackID
            confirmationDeadline = .now.advanced(by: .seconds(3))
        }.value

        // Wait for Spotify to confirm the track outside the command queue so Pause
        // and locking can go through while the desktop client is still buffering.
        guard let deadline = confirmationDeadline else { throw CancellationError() }
        while ContinuousClock.now < deadline {
            try Task.checkCancellation()
            guard request == generation else { throw CancellationError() }
            let state = try await desktop.state(of: trackID)
            guard request == generation else { throw CancellationError() }
            if state == .playing { confirmationDeadline = nil; return }
            try await Task.sleep(until: min(deadline, .now.advanced(by: .milliseconds(120))), clock: .continuous)
        }
        throw SpotifyPlaybackError.unavailable
    }

    private func pauseOwned(release: Bool) async throws {
        guard let id = ownedTrack else { return }
        let deadline = confirmationDeadline
        confirmationDeadline = nil
        if release { ownedTrack = nil }
        if try await desktop.pauseIfPlaying(id) { latePauses[id] = nil; return }
        // The desktop client can accept Play, acknowledge Pause while still idle,
        // and only then start the stream. Stop that exact track if it appears.
        guard let deadline, ContinuousClock.now < deadline else { return }
        let token = UUID()
        latePauses[id] = token
        Task { @MainActor [self] in
            while latePauses[id] == token && ContinuousClock.now < deadline {
                try? await Task.sleep(for: .milliseconds(120))
                _ = await enqueue { [self] in
                    guard latePauses[id] == token else { return }
                    if try await desktop.pauseIfPlaying(id) { latePauses[id] = nil }
                }.result
            }
            if latePauses[id] == token { latePauses[id] = nil }
        }
    }

    func pause() async throws {
        generation &+= 1
        preparation?.cancel()
        try await enqueue { [self] in try await pauseOwned(release: false) }.value
    }

    func stop() async {
        generation &+= 1
        preparation?.cancel()
        _ = await enqueue { [self] in try await pauseOwned(release: true) }.result
    }

    // A running app can release a buffered track in the background. At quit,
    // briefly keep that cleanup alive after the library has been saved.
    func settleBeforeQuit() async {
        guard !latePauses.isEmpty else { return }
        let limit = ContinuousClock.now.advanced(by: .seconds(4))
        while !latePauses.isEmpty && ContinuousClock.now < limit && !Task.isCancelled {
            try? await Task.sleep(until: min(limit, .now.advanced(by: .milliseconds(50))), clock: .continuous)
        }
    }

    func state() async -> String {
        guard let id = ownedTrack else { return SpotifyPlaybackState.stopped.rawValue }
        let request = generation
        let status = try? await desktop.state(of: id)
        guard request == generation, id == ownedTrack else { return SpotifyPlaybackState.stopped.rawValue }
        if status == .stopped, confirmationDeadline == nil { ownedTrack = nil }
        return (status ?? .stopped).rawValue
    }
}

// Spotify.sdef exposes play track, play, pause, player state and current track.
// Address only the live process. Reading state and stopping must never launch Spotify.
private actor SpotifyDesktopTransport: SpotifyPlaybackTransport {
    private let bundleID = "com.spotify.client"

    func prepare() async throws {
        try Task.checkCancellation()
        let application: NSRunningApplication
        if let running = runningApplication() {
            application = running
        } else {
            guard let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleID) else {
                throw SpotifyPlaybackError.notInstalled
            }
            let config = NSWorkspace.OpenConfiguration()
            config.activates = false
            config.hides = true
            config.addsToRecentItems = false
            config.promptsUserIfNeeded = false
            do { application = try await NSWorkspace.shared.openApplication(at: url, configuration: config) }
            catch { throw SpotifyPlaybackError.unavailable }
        }
        let target = NSAppleEventDescriptor(processIdentifier: application.processIdentifier)
        try Task.checkCancellation()
        try checkPermission(target, ask: true)
    }

    func start(_ id: String, resume: Bool) throws {
        guard let target = try target() else { throw SpotifyPlaybackError.unavailable }
        if resume {
            switch try state(of: id, target: target) {
            case .playing: return
            case .paused:
                _ = try command("Play", target: target)
                return
            case .stopped: break
            }
        }
        _ = try command("PCtx", target: target, value: NSAppleEventDescriptor(string: "spotify:track:" + id))
    }

    func state(of id: String) throws -> SpotifyPlaybackState {
        guard let target = try target() else { return .stopped }
        return try state(of: id, target: target)
    }

    func pauseIfPlaying(_ id: String) throws -> Bool {
        guard let target = try target(), try state(of: id, target: target) == .playing else { return false }
        _ = try command("Paus", target: target)
        return true
    }

    private func runningApplication() -> NSRunningApplication? {
        NSRunningApplication.runningApplications(withBundleIdentifier: bundleID).first { !$0.isTerminated }
    }

    private func checkPermission(_ target: NSAppleEventDescriptor, ask: Bool) throws {
        guard let descriptor = target.aeDesc else { throw SpotifyPlaybackError.unavailable }
        let code = AEDeterminePermissionToAutomateTarget(descriptor, typeWildCard, typeWildCard, ask)
        if code == errAEEventNotPermitted || code == errAEEventWouldRequireUserConsent { throw SpotifyPlaybackError.permission }
        guard code == noErr else { throw SpotifyPlaybackError.unavailable }
    }

    private func target() throws -> NSAppleEventDescriptor? {
        guard let app = runningApplication() else { return nil }
        let descriptor = NSAppleEventDescriptor(processIdentifier: app.processIdentifier)
        try checkPermission(descriptor, ask: false)
        return descriptor
    }

    private func state(of id: String, target: NSAppleEventDescriptor) throws -> SpotifyPlaybackState {
        let status = try command("getd", suite: "core", target: target, value: property("pPlS"))?.enumCodeValue
        guard status == code("kPSP") || status == code("kPSp") else { return .stopped }
        let identifier = try command("getd", suite: "core", target: target,
                                     value: property("ID  ", of: property("pTrk")))?.stringValue
        guard identifier == id || identifier == "spotify:track:" + id else { return .stopped }
        return status == code("kPSP") ? .playing : .paused
    }

    private func code(_ chars: StaticString) -> OSType {
        chars.withUTF8Buffer { $0.reduce(0) { $0 << 8 | UInt32($1) } }
    }

    private func property(_ name: StaticString, of container: NSAppleEventDescriptor? = nil) throws -> NSAppleEventDescriptor {
        let spec = NSAppleEventDescriptor.record()
        spec.setDescriptor(NSAppleEventDescriptor(typeCode: typeProperty), forKeyword: UInt32(keyAEDesiredClass))
        spec.setDescriptor(NSAppleEventDescriptor(enumCode: UInt32(formPropertyID)), forKeyword: UInt32(keyAEKeyForm))
        spec.setDescriptor(NSAppleEventDescriptor(typeCode: code(name)), forKeyword: UInt32(keyAEKeyData))
        spec.setDescriptor(container ?? .null(), forKeyword: UInt32(keyAEContainer))
        guard let object = spec.coerce(toDescriptorType: typeObjectSpecifier) else { throw SpotifyPlaybackError.unavailable }
        return object
    }

    private func command(_ action: StaticString, suite: StaticString = "spfy", target: NSAppleEventDescriptor,
                         value: NSAppleEventDescriptor? = nil) throws -> NSAppleEventDescriptor? {
        let event = NSAppleEventDescriptor(eventClass: code(suite), eventID: code(action), targetDescriptor: target,
                                           returnID: AEReturnID(kAutoGenerateReturnID), transactionID: AETransactionID(kAnyTransactionID))
        if let value { event.setParam(value, forKeyword: keyDirectObject) }
        do {
            let reply = try event.sendEvent(options: [.waitForReply, .neverInteract], timeout: event.eventClass == kAECoreSuite ? 0.75 : 4)
            let error = reply.paramDescriptor(forKeyword: keyErrorNumber)?.int32Value ?? 0
            if event.eventClass == kAECoreSuite && error == errAENoSuchObject { return nil }
            if error != noErr { throw NSError(domain: NSOSStatusErrorDomain, code: Int(error)) }
            return reply.paramDescriptor(forKeyword: keyDirectObject)
        } catch let error as NSError {
            if error.code == Int(errAEEventNotPermitted) { throw SpotifyPlaybackError.permission }
            throw SpotifyPlaybackError.unavailable
        }
    }
}
