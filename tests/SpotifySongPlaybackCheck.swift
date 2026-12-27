import Foundation

private actor FakeSpotify: SpotifyPlaybackTransport {
    private(set) var track: String?
    private(set) var currentState = SpotifyPlaybackState.stopped
    private(set) var commands: [String] = []
    var permissionGranted = true
    private var holdPreparation = false, holdStart = false, bufferNext = false
    private var blocked: CheckedContinuation<Void, Never>?

    func prepare() async throws {
        commands.append("prepare")
        if holdPreparation { holdPreparation = false; await withCheckedContinuation { blocked = $0 } }
        if !permissionGranted { throw SpotifyPlaybackError.permission }
    }
    func start(_ id: String, resume: Bool) async throws {
        commands.append(resume && id == track ? "resume" : "start")
        if holdStart { holdStart = false; await withCheckedContinuation { blocked = $0 } }
        track = id
        currentState = bufferNext ? .stopped : .playing
        bufferNext = false
    }
    func state(of id: String) -> SpotifyPlaybackState { track == id ? currentState : .stopped }
    func pauseIfPlaying(_ id: String) -> Bool {
        guard track == id, currentState == .playing else { return false }
        currentState = .paused; commands.append("pause"); return true
    }
    func bufferNextStart() { bufferNext = true }
    func takeOver(with id: String) { track = id; currentState = .playing }
    func deny() { permissionGranted = false }
    func blockPreparation() { holdPreparation = true }
    func blockStart() { holdStart = true }
    func release() { blocked?.resume(); blocked = nil }
    func waitForBlock() async throws {
        for _ in 0..<500 {
            if blocked != nil { return }
            try await Task.sleep(for: .milliseconds(10))
        }
        fatalError("Playback did not reach the expected suspension point")
    }
}

@main struct SpotifySongPlaybackCheck {
    static func check(_ success: Bool, _ message: String) { precondition(success, message) }
    @MainActor static func main() async throws {
        let fake = FakeSpotify(), player = SpotifySongPlayback(transport: fake)
        let first = String(repeating: "a", count: 22), second = String(repeating: "b", count: 22)
        check(await player.state() == "stopped", "Reading an idle card is local")
        await player.stop()
        await player.settleBeforeQuit()
        do {
            try await player.play(trackID: "spotify:track:bad")
            fatalError("Invalid track reached Spotify")
        } catch SpotifyPlaybackError.invalidTrack { }
        check(await fake.commands.isEmpty, "Invalid IDs and passive/idle controls never contact the provider")

        try await player.play(trackID: first)
        check(await player.state() == "playing", "Confirmed target is playing")
        try await player.pause()
        check(await player.state() == "paused", "Native pause state reaches the card")
        try await player.play(trackID: first)
        check(await fake.commands.last == "resume", "Play after pause resumes the owned track")
        await fake.takeOver(with: second)
        check(await player.state() == "stopped", "External song changes release ownership")
        await fake.takeOver(with: first)
        await player.stop()
        check(await fake.currentState == .playing, "Stop leaves a track started later by the user alone")

        await fake.blockPreparation()
        let authorizing = Task { try await player.play(trackID: second) }
        try await fake.waitForBlock()
        await player.stop()
        await fake.release()
        do {
            try await authorizing.value
            fatalError("Stale permission result started Spotify")
        } catch is CancellationError { }
        check(await fake.track == first, "Closing while authorizing never starts the requested track")

        await fake.blockStart()
        let starting = Task { try await player.play(trackID: second) }
        try await fake.waitForBlock()
        let stopping = Task { await player.stop() }
        await Task.yield()
        await fake.release()
        _ = await starting.result
        await stopping.value
        check(await fake.currentState == .paused, "Closing during delivery pauses the late command")
        check(await player.state() == "stopped", "Stopped control is released")

        await fake.bufferNextStart()
        let buffering = Task { try await player.play(trackID: first) }
        while await fake.track != first { try await Task.sleep(for: .milliseconds(10)) }
        let before = ContinuousClock.now
        await player.stop()
        check(before.duration(to: .now) < .seconds(1), "Lock can finish before Spotify confirms playback")
        var finishedQuit = false
        let quit = Task {
            await player.settleBeforeQuit()
            finishedQuit = true
        }
        try await Task.sleep(for: .milliseconds(60))
        check(!finishedQuit, "Quit keeps pending desktop cleanup alive")
        await fake.takeOver(with: first)
        await quit.value
        check(await fake.currentState == .paused, "Quit releases a delayed stream from the closed journal")
        do {
            try await buffering.value
            fatalError("A late confirmation marked a stopped request as playing")
        } catch is CancellationError { }
        await fake.deny()
        do {
            try await player.play(trackID: second)
            fatalError("Authorization was denied")
        } catch SpotifyPlaybackError.permission { }
        check(await fake.commands.last == "prepare", "Permission errors never dispatch a start event")
        print("PASS Spotify track playback, resume, external takeover, stale authorization, in-flight stop and permission denial.")
    }
}
