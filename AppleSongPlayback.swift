import Foundation
import MusicKit
import Security

enum AppleSongPlaybackError: LocalizedError {
    case unconfigured, accessDenied, subscriptionRequired, unavailable, invalidTrack, signedOut, playbackFailed

    var errorDescription: String? {
        switch self {
        case .unconfigured: return "Full Apple Music playback is unavailable in this build."
        case .accessDenied: return "Allow Virtue to access Apple Music in System Settings."
        case .subscriptionRequired: return "Playing full tracks requires an Apple Music subscription."
        case .unavailable: return "This recording is unavailable in your Apple Music catalog."
        case .invalidTrack: return "Choose an Apple Music song."
        case .signedOut: return "Sign in to Apple Music on this Mac to play full tracks."
        case .playbackFailed: return "Apple Music couldn’t play this song. Check your connection and try again."
        }
    }
}

@MainActor protocol AppleSongPlayer {
    var configured: Bool { get }
    func authorize() async -> Bool
    func hasCatalogPlayback() async throws -> Bool
    func song(id: String) async throws -> Song
    func enqueue(_ song: Song)
    func play() async throws
    func pause()
    func stop()
    var status: MusicPlayer.PlaybackStatus { get }
}

@MainActor private struct NativeAppleSongPlayer: AppleSongPlayer {
    static let configured: Bool = {
        // The MusicKit app service is associated with a team's registered bundle ID.
        // Ad hoc builds can offer previews without triggering an OS authorization prompt.
        guard let usage = Bundle.main.object(forInfoDictionaryKey:"NSAppleMusicUsageDescription") as? String,
              !usage.isEmpty else { return false }
        var process: SecCode?, code: SecStaticCode?, info: CFDictionary?
        guard SecCodeCopySelf([], &process) == errSecSuccess, let process,
              SecCodeCopyStaticCode(process, [], &code) == errSecSuccess, let code,
              SecCodeCopySigningInformation(code, SecCSFlags(rawValue:kSecCSSigningInformation), &info) == errSecSuccess,
              let team = (info as NSDictionary?)?[kSecCodeInfoTeamIdentifier] as? String else { return false }
        return !team.isEmpty
    }()
    var configured: Bool { Self.configured }
    func authorize() async -> Bool { await MusicAuthorization.request() == .authorized }
    func hasCatalogPlayback() async throws -> Bool { try await MusicSubscription.current.canPlayCatalogContent }
    func song(id: String) async throws -> Song {
        let request = MusicCatalogResourceRequest<Song>(matching: \.id, equalTo: MusicItemID(id))
        guard let song = try await request.response().items.first, song.playParameters != nil else {
            throw AppleSongPlaybackError.unavailable
        }
        return song
    }
    func enqueue(_ song: Song) {
        ApplicationMusicPlayer.shared.queue = [song]
        ApplicationMusicPlayer.shared.state.repeatMode = MusicPlayer.RepeatMode.none
    }
    func play() async throws { try await ApplicationMusicPlayer.shared.play() }
    func pause() { ApplicationMusicPlayer.shared.pause() }
    func stop() { ApplicationMusicPlayer.shared.stop() }
    var status: MusicPlayer.PlaybackStatus { ApplicationMusicPlayer.shared.state.playbackStatus }
}

@MainActor final class AppleSongPlayback {
    static var isConfigured: Bool { NativeAppleSongPlayer.configured }
    private let player: any AppleSongPlayer
    private var loadedTrack: String?
    private var request = UUID()
    private var wantsPlayback = false

    init() { player = NativeAppleSongPlayer() }
    init(player: any AppleSongPlayer) { self.player = player }

    func play(trackID: String) async throws {
        guard (1...20).contains(trackID.utf8.count), trackID.utf8.allSatisfy({ (48...57).contains($0) }) else {
            throw AppleSongPlaybackError.invalidTrack
        }
        guard player.configured else { throw AppleSongPlaybackError.unconfigured }
        if loadedTrack != trackID { stop() }
        let id = UUID()
        request = id
        wantsPlayback = true
        func checkCurrent() throws {
            guard request == id, !Task.isCancelled else { throw CancellationError() }
        }
        do {
            try checkCurrent()
            if loadedTrack != trackID || state() == "stopped" {
                let authorized = await player.authorize()
                try checkCurrent()
                guard authorized else { throw AppleSongPlaybackError.accessDenied }
                let subscribed = try await player.hasCatalogPlayback()
                try checkCurrent()
                guard subscribed else { throw AppleSongPlaybackError.subscriptionRequired }
                let song = try await player.song(id:trackID)
                try checkCurrent()
                player.enqueue(song)
                loadedTrack = trackID
            }
            try await player.play()
            // MusicKit may finish starting audio after the user has paused or locked.
            if request != id {
                if loadedTrack == nil { player.stop() }
                else if !wantsPlayback { player.pause() }
            }
            try checkCurrent()
        } catch {
            guard request == id else { throw CancellationError() }
            stop()
            if Task.isCancelled || error is CancellationError { throw CancellationError() }
            if let reason = error as? AppleSongPlaybackError { throw reason }
            switch error as? MusicTokenRequestError {
            case .developerTokenRequestFailed: throw AppleSongPlaybackError.unconfigured
            case .userNotSignedIn: throw AppleSongPlaybackError.signedOut
            case .permissionDenied, .userTokenRevoked: throw AppleSongPlaybackError.accessDenied
            default: throw AppleSongPlaybackError.playbackFailed
            }
        }
    }

    func state() -> String {
        guard loadedTrack != nil else { return "stopped" }
        switch player.status {
        case .playing, .seekingForward, .seekingBackward: return "playing"
        case .paused, .interrupted: return "paused"
        default: return "stopped"
        }
    }
    func pause() {
        request = UUID()
        wantsPlayback = false
        if loadedTrack != nil { player.pause() }
    }
    func stop() {
        request = UUID()
        wantsPlayback = false
        if loadedTrack != nil { player.stop() }
        loadedTrack = nil
    }
}
