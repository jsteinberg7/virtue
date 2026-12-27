import AVFoundation
import Foundation

enum AppleSongPreviewError: LocalizedError {
    case unavailable, network, output, failed

    var errorDescription: String? {
        switch self {
        case .unavailable: return "Apple doesn’t offer a preview for this recording in its storefront."
        case .network: return "Couldn’t reach the Apple Music preview. Check your connection and try again."
        case .output: return "macOS couldn’t start preview playback. Check Sound output in System Settings and try again."
        case .failed: return "The preview couldn’t play on this Mac. Try again or open the track in Apple Music."
        }
    }
}

@MainActor final class AppleSongPreview: SongPlaybackBackend {
    typealias Lookup = (String, String) async throws -> URL?
    private let lookup: Lookup
    private let makePlayer: (URL) -> AVPlayer
    private var player: AVPlayer?
    private var loadedTrack: String?
    private var request = UUID()
    private var lastPosition = 0.0
    private var lastAdvance = ContinuousClock.now
    private var failureObserver: NSObjectProtocol?
    private(set) var playbackFailure: AppleSongPreviewError?

    init(lookup: @escaping Lookup = MusicCatalog.preview, makePlayer: @escaping (URL) -> AVPlayer = { AVPlayer(url: $0) }) {
        self.lookup = lookup
        self.makePlayer = makePlayer
    }

    func play(trackID: String) async throws {
        let reload = loadedTrack != trackID || ["stopped", "error"].contains(state())
        if reload { stop() }
        let token = UUID()
        request = token
        func checkCurrent() throws {
            guard request == token, !Task.isCancelled else { throw CancellationError() }
        }
        if reload {
            guard let link = URL(string:trackID), case let .apple(country, id) = await SongMetadata.resolve(link) else {
                throw AppleSongPreviewError.unavailable
            }
            try checkCurrent()
            let address: URL?
            do { address = try await lookup(country, id) } catch { throw AppleSongPreviewError.network }
            try checkCurrent()
            guard let address = MusicCatalog.previewURL(address?.absoluteString) else { throw AppleSongPreviewError.unavailable }
            let stream = makePlayer(address)
            stream.allowsExternalPlayback = false
            stream.actionAtItemEnd = .pause
            player = stream
            loadedTrack = trackID
            if let item = stream.currentItem {
                failureObserver = NotificationCenter.default.addObserver(forName: AVPlayerItem.failedToPlayToEndTimeNotification,
                    object:item, queue:.main) { [weak self, weak item] note in
                    MainActor.assumeIsolated {
                        guard let item, self?.player?.currentItem === item else { return }
                        self?.playbackFailure = Self.reason(for:note.userInfo?[AVPlayerItemFailedToPlayToEndTimeErrorKey] as? NSError)
                    }
                }
            }
        }
        guard let stream = player else { throw AppleSongPreviewError.unavailable }
        let position = stream.currentTime().seconds
        stream.play()
        // A streaming item can report a duration and rate before its media clock moves.
        let deadline = ContinuousClock.now.advanced(by: .seconds(15))
        while stream.timeControlStatus != .playing || !(stream.currentTime().seconds > (position.isFinite ? position : 0)) {
            try checkCurrent()
            if let playbackFailure { throw playbackFailure }
            if stream.currentItem?.status == .failed || stream.status == .failed {
                throw Self.reason(for:(stream.currentItem?.error ?? stream.error) as NSError?)
            }
            guard .now < deadline else { throw AppleSongPreviewError.failed }
            try await Task.sleep(for: .milliseconds(50))
        }
        lastPosition = stream.currentTime().seconds
        lastAdvance = .now
    }

    func pause() {
        request = UUID()
        player?.pause()
    }

    func stop() {
        request = UUID()
        if let failureObserver { NotificationCenter.default.removeObserver(failureObserver) }
        failureObserver = nil
        playbackFailure = nil
        player?.pause()
        player?.replaceCurrentItem(with: nil)
        player = nil
        loadedTrack = nil
    }

    func state() -> String {
        guard let player, let item = player.currentItem else { return "stopped" }
        if item.status == .failed || player.status == .failed {
            playbackFailure = playbackFailure ?? Self.reason(for:(item.error ?? player.error) as NSError?)
        }
        if playbackFailure != nil { return "error" }
        if player.timeControlStatus == .paused {
            let end = item.duration.seconds
            if end.isFinite && end > 0 && item.currentTime().seconds >= end - 0.05 { return "stopped" }
            return "paused"
        }
        let now = item.currentTime().seconds
        if now > lastPosition {
            lastPosition = now
            lastAdvance = .now
        } else if ContinuousClock.now - lastAdvance > .seconds(15) {
            return "error"
        }
        return "playing"
    }

    private static func reason(for error: NSError?) -> AppleSongPreviewError {
        guard let error else { return .failed }
        if error.domain == NSURLErrorDomain { return .network }
        let cause = error.userInfo[NSUnderlyingErrorKey] as? NSError
        // AVFoundation reports Core Audio's output-start failure as -11800 / 'what'.
        if error.domain == AVFoundationErrorDomain && error.code == AVError.unknown.rawValue,
           cause?.domain == NSOSStatusErrorDomain && cause?.code == 2003329396 { return .output }
        if cause?.domain == NSURLErrorDomain { return .network }
        return .failed
    }
}
