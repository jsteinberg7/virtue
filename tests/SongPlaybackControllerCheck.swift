import Foundation

@MainActor private final class TestSongBackend: SongPlaybackBackend {
    var calls: [String] = []
    var status = "stopped"
    var delayPlay = false
    var failure: AppleSongPlaybackError?
    var resumePlay: CheckedContinuation<Void, Never>?

    func play(trackID: String) async throws {
        calls.append("play " + trackID)
        if let failure { throw failure }
        if delayPlay { await withCheckedContinuation { resumePlay = $0 } }
        try Task.checkCancellation()
        status = "playing"
    }
    func pause() { calls.append("pause"); status = "paused" }
    func stop() { calls.append("stop"); status = "stopped" }
    func state() -> String { status }
}

@main struct SongPlaybackControllerCheck {
    @MainActor static func main() async throws {
        let apple = TestSongBackend(), spotify = TestSongBackend()
        let preview = TestSongBackend()
        let controller = SongPlaybackController(apple:apple, spotify:spotify, preview:preview)
        let appleURL = URL(string:"https://music.apple.com/us/album/example/99?i=123")!
        let spotifyURL = URL(string:"https://open.spotify.com/track/1234567890123456789012")!
        var events: [String:String] = [:]
        func send(_ action: String, _ url: URL, previewOnly: Bool = false) -> String {
            let id = UUID().uuidString
            controller.handle(action:action,id:id,url:url,previewOnly:previewOnly) { key, state, _ in events[key] = state }
            return id
        }
        func waitFor(_ check: () -> Bool) async throws {
            for _ in 0..<500 {
                if check() { return }
                try await Task.sleep(for:.milliseconds(10))
            }
            preconditionFailure("Timed out waiting for the fixture")
        }
        let invalid = send("play",URL(string:"https://example.org/us/song/123")!)
        precondition(events[invalid] == "error" && apple.calls.isEmpty && spotify.calls.isEmpty)
        let start = send("play",appleURL)
        try await waitFor { events[start] == "playing" }
        precondition(apple.calls == ["play 123"])
        let unrelated = send("pause",spotifyURL)
        precondition(events[unrelated] == "ended" && spotify.calls.isEmpty)
        let paused = send("pause",appleURL)
        try await waitFor { events[paused] == "paused" }
        let switched = send("play",spotifyURL)
        try await waitFor { events[switched] == "playing" }
        precondition(apple.calls == ["play 123","pause","stop"])
        spotify.status = "stopped"
        try await waitFor { events[switched] == "ended" }
        apple.delayPlay = true
        let pending = send("play",appleURL)
        try await waitFor { apple.resumePlay != nil }
        await controller.stop()?.value
        apple.resumePlay?.resume()
        await Task.yield()
        precondition(events[pending] == nil && apple.status == "stopped")
        apple.delayPlay = false
        apple.failure = .subscriptionRequired
        let sample = send("play",appleURL)
        try await waitFor { events[sample] == "previewPlaying" }
        precondition(preview.calls == ["play https://music.apple.com/us/song/123"])
        let samplePause = send("pause", appleURL)
        try await waitFor { events[samplePause] == "previewPaused" }
        let fullCalls = apple.calls
        let sampleResume = send("play",appleURL,previewOnly:true)
        try await waitFor { events[sampleResume] == "previewPlaying" }
        precondition(apple.calls == fullCalls && preview.calls.suffix(2) == ["pause", "play https://music.apple.com/us/song/123"])
        await controller.stop()?.value
        precondition(preview.status == "stopped")
        let short = send("play",URL(string:"https://apple.co/example?tracking=unused")!,previewOnly:true)
        try await waitFor { events[short] == "previewPlaying" }
        precondition(preview.calls.last == "play https://apple.co/example")
        await controller.stop()?.value
        print("PASS track validation, switching, pause, external completion and cancellation")
    }
}
