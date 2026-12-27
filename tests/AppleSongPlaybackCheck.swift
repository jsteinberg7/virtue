import Foundation
import MusicKit

@MainActor private final class TestApplePlayer: AppleSongPlayer {
    var configured = true, authorized = true, subscription = true, trackAvailable = true
    var suspendLoad = false, suspendPlay = false
    var pendingLoad: CheckedContinuation<Void,Never>?, pendingPlay: CheckedContinuation<Void,Never>?
    var status = MusicPlayer.PlaybackStatus.stopped
    var calls = [String]()

    func authorize() async -> Bool { calls.append("authorize"); return authorized }
    func hasCatalogPlayback() async throws -> Bool { calls.append("subscription"); return subscription }
    func song(id: String) async throws -> Song {
        calls.append("lookup")
        if suspendLoad { await withCheckedContinuation { pendingLoad = $0 } }
        guard trackAvailable else { throw AppleSongPlaybackError.unavailable }
        let data = Data("{\"id\":\"\(id)\",\"type\":\"songs\",\"attributes\":{\"name\":\"Example\",\"artistName\":\"Artist\",\"genreNames\":[]}}".utf8)
        return try JSONDecoder().decode(Song.self,from:data)
    }
    func enqueue(_ song: Song) { calls.append("queue " + song.id.rawValue) }
    func play() async throws {
        calls.append("play")
        if suspendPlay { await withCheckedContinuation { pendingPlay = $0 } }
        status = .playing
    }
    func pause() { calls.append("pause"); status = .paused }
    func stop() { calls.append("stop"); status = .stopped }
}

@main struct AppleSongPlaybackCheck {
    @MainActor static func main() async throws {
        let service = TestApplePlayer(), controls = AppleSongPlayback(player:service)
        func expect(_ failure: AppleSongPlaybackError, id: String = "123") async {
            do {
                try await controls.play(trackID:id)
                preconditionFailure("Expected \(failure)")
            } catch { precondition(error as? AppleSongPlaybackError == failure) }
        }
        await expect(.invalidTrack,id:"https://example.org")
        service.configured = false
        await expect(.unconfigured)
        precondition(service.calls.isEmpty)
        service.configured = true
        service.authorized = false
        await expect(.accessDenied)
        precondition(service.calls == ["authorize"])
        service.authorized = true
        service.subscription = false
        service.calls.removeAll()
        await expect(.subscriptionRequired)
        precondition(service.calls == ["authorize","subscription"])
        service.subscription = true
        service.trackAvailable = false
        await expect(.unavailable)
        service.trackAvailable = true
        service.calls.removeAll()
        try await controls.play(trackID:"123")
        precondition(controls.state() == "playing" && service.calls == ["authorize","subscription","lookup","queue 123","play"])
        controls.pause()
        precondition(controls.state() == "paused")
        service.calls.removeAll()
        try await controls.play(trackID:"123")
        precondition(controls.state() == "playing" && service.calls == ["play"])
        service.status = .stopped
        precondition(controls.state() == "stopped")
        try await controls.play(trackID:"456")
        precondition(service.calls.contains("queue 456"))
        controls.stop()
        precondition(controls.state() == "stopped")

        service.calls.removeAll()
        service.suspendLoad = true
        let lookup = Task { try await controls.play(trackID:"123") }
        while service.pendingLoad == nil { await Task.yield() }
        controls.stop()
        service.pendingLoad?.resume()
        do { try await lookup.value; preconditionFailure("Started a stale lookup") } catch is CancellationError { }
        precondition(!service.calls.contains("play"))
        service.suspendLoad = false
        service.suspendPlay = true
        let launch = Task { try await controls.play(trackID:"456") }
        while service.pendingPlay == nil { await Task.yield() }
        controls.stop()
        service.pendingPlay?.resume()
        do { try await launch.value; preconditionFailure("Reported obsolete playback") } catch is CancellationError { }
        precondition(controls.state() == "stopped" && service.status == .stopped)
        print("PASS Apple Music gating, catalog playback, resume, track changes, completion, stale lookup and late playback after stop.")
    }
}
