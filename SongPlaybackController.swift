import Foundation

@MainActor protocol SongPlaybackBackend: AnyObject {
    func play(trackID: String) async throws
    func pause() async throws
    func stop() async
    func state() async -> String
    func settleBeforeQuit() async
}

extension SongPlaybackBackend {
    func settleBeforeQuit() async {}
}

extension AppleSongPlayback: SongPlaybackBackend {}
extension SpotifySongPlayback: SongPlaybackBackend {}

@MainActor final class SongPlaybackController {
    typealias Report = (_ request: String, _ state: String, _ message: String) -> Void
    private let apple: any SongPlaybackBackend
    private let spotify: any SongPlaybackBackend
    private let preview: any SongPlaybackBackend

    private struct Selection {
        let url: URL
        let backend: any SongPlaybackBackend
        let id: String
        let isPreview: Bool
    }
    private var active: Selection?
    private var request: String?
    private var operation: Task<Void, Never>?
    private var observation: Task<Void, Never>?
    private(set) var pendingStop: Task<Void, Never>?

    init(apple: any SongPlaybackBackend, spotify: any SongPlaybackBackend, preview: any SongPlaybackBackend) {
        self.apple = apple
        self.spotify = spotify
        self.preview = preview
    }

    func settleBeforeQuit() async { await spotify.settleBeforeQuit() }

    private func selection(for url: URL, previewOnly: Bool) -> Selection? {
        if url.host?.lowercased() == "apple.co", let short = SongMetadata.shortShareURL(url) {
            return Selection(url:short, backend:preview, id:short.absoluteString, isPreview:true)
        }
        guard let track = SongMetadata.Track(url) else { return nil }
        let link = track.shareURL
        switch track {
        case let .apple(_, id):
            return Selection(url:link, backend:previewOnly ? preview : apple, id:previewOnly ? link.absoluteString : id, isPreview:previewOnly)
        case let .spotify(id) where !previewOnly:
            return Selection(url:link, backend:spotify, id:id, isPreview:false)
        default: return nil
        }
    }

    @discardableResult func stop() -> Task<Void, Never>? {
        operation?.cancel()
        observation?.cancel()
        request = nil
        guard let player = active else { return pendingStop }
        active = nil
        let earlier = pendingStop
        pendingStop = Task {
            await earlier?.value
            await player.backend.stop()
        }
        return pendingStop
    }

    func handle(action: String, id: String, url: URL, previewOnly: Bool = false, report: @escaping Report) {
        guard UUID(uuidString:id) != nil else { return }
        guard var player = selection(for:url, previewOnly:previewOnly) else {
            report(id,"error","Choose an Apple Music or Spotify track.")
            return
        }
        guard action == "play" || action == "pause" else { return }
        if action == "pause" {
            guard let active, active.url == player.url else { report(id,"ended",""); return }
            player = active
        }
        if player.url != active?.url || player.isPreview != active?.isPreview { stop() }
        operation?.cancel()
        observation?.cancel()
        request = id
        active = player
        let released = pendingStop
        operation = Task {
            await released?.value
            guard !Task.isCancelled else { return }
            do {
                if action == "play" {
                    do {
                        try await player.backend.play(trackID:player.id)
                    } catch is AppleSongPlaybackError {
                        guard !Task.isCancelled, request == id,
                              let fallback = selection(for:player.url, previewOnly:true) else { throw CancellationError() }
                        player = fallback
                        active = fallback
                        try await fallback.backend.play(trackID:fallback.id)
                    }
                } else { try await player.backend.pause() }
                guard !Task.isCancelled, request == id else { return }
                let state = action == "play" ? "playing" : "paused"
                report(id,reportedState(state, player:player),"")
                observe(player, id:id, initial:state, report:report)
            } catch {
                guard !Task.isCancelled, request == id else { return }
                stop()
                report(id,"error",error.localizedDescription)
            }
        }
    }

    private func reportedState(_ state: String, player: Selection) -> String {
        guard player.isPreview else { return state }
        return state == "playing" ? "previewPlaying" : "previewPaused"
    }

    // While a linked song is active, follow changes from the system's media controls.
    private func observe(_ player: Selection, id: String, initial: String, report: @escaping Report) {
        observation = Task {
            var previous = initial
            while !Task.isCancelled {
                try? await Task.sleep(for:.seconds(1))
                guard !Task.isCancelled else { return }
                let state = await player.backend.state()
                guard !Task.isCancelled, request == id else { return }
                if state == "stopped" || state == "error" {
                    let failure = (player.backend as? AppleSongPreview)?.playbackFailure ?? .failed
                    stop()
                    report(id,state == "error" ? "error" : "ended",state == "error" ? failure.localizedDescription : "")
                    return
                }
                if state != previous {
                    previous = state
                    report(id,reportedState(state, player:player),"")
                }
            }
        }
    }
}
