import AVFoundation
import Foundation

@main struct AppleSongPreviewCheck {
    @MainActor static func main() async throws {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("virtue-silent-preview-" + UUID().uuidString + ".caf")
        defer { try? FileManager.default.removeItem(at:file) }
        let format = AVAudioFormat(standardFormatWithSampleRate:8000, channels:1)!
        let buffer = AVAudioPCMBuffer(pcmFormat:format, frameCapacity:16000)!
        buffer.frameLength = 16000
        buffer.floatChannelData![0].initialize(repeating:0, count:16000)
        do {
            let writer = try AVAudioFile(forWriting:file,settings:format.settings)
            try writer.write(from:buffer)
        }
        let link = "https://music.apple.com/gb/album/synthetic/99?i=123"
        let cdn = URL(string:"https://audio-ssl.itunes.apple.com/itunes-assets/AudioPreview211/v4/test.m4a")!
        var lookups = [String](), players = [AVPlayer]()
        let preview = AppleSongPreview(lookup:{ country,id in
            lookups.append(country + "/" + id)
            return id == "123" ? cdn : nil
        }, makePlayer:{ url in
            precondition(url == cdn)
            let player = AVPlayer(url:file)
            player.isMuted = true
            players.append(player)
            return player
        })
        try await preview.play(trackID:link)
        try await Task.sleep(for:.milliseconds(250))
        precondition(preview.state() == "playing" && players.count == 1 && players[0].currentTime().seconds > 0)
        preview.pause()
        precondition(preview.state() == "paused")
        try await preview.play(trackID:link)
        precondition(preview.state() == "playing" && lookups == ["gb/123"] && players.count == 1)
        let deadline = ContinuousClock.now.advanced(by:.seconds(6))
        while preview.state() != "stopped" && ContinuousClock.now < deadline { try await Task.sleep(for:.milliseconds(50)) }
        precondition(preview.state() == "stopped", "A completed public preview must release its play state")
        try await preview.play(trackID:link)
        let outputCause = NSError(domain:NSOSStatusErrorDomain, code:2003329396)
        let outputError = NSError(domain:AVFoundationErrorDomain, code:AVError.unknown.rawValue,
                                  userInfo:[NSUnderlyingErrorKey:outputCause])
        NotificationCenter.default.post(name:AVPlayerItem.failedToPlayToEndTimeNotification, object:players[1].currentItem,
                                        userInfo:[AVPlayerItemFailedToPlayToEndTimeErrorKey:outputError])
        precondition(preview.state() == "error" && preview.playbackFailure == .output)
        preview.stop()
        precondition(players.count == 2 && players.allSatisfy { $0.currentItem == nil } && preview.state() == "stopped")
        do {
            try await preview.play(trackID:"https://music.apple.com/gb/song/456")
            preconditionFailure("Started a track without a preview")
        } catch AppleSongPreviewError.unavailable {}
        precondition(players.count == 2)
        var pending: CheckedContinuation<URL?, Never>?
        let delayed = AppleSongPreview(lookup:{ _, _ in
            await withCheckedContinuation { pending = $0 }
        }, makePlayer:{ _ in preconditionFailure("A stopped lookup must never create an audio player") })
        let waiting = Task { try await delayed.play(trackID:link) }
        while pending == nil { await Task.yield() }
        delayed.stop()
        pending?.resume(returning:cdn)
        do {
            try await waiting.value
            preconditionFailure("A stale preview should be canceled")
        } catch is CancellationError {}
        print("PASS native preview resolves storefront and ID, plays a muted synthetic stream, pauses, resumes, ends and stops")
    }
}
