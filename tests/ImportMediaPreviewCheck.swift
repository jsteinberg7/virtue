import AppKit
import AVKit

@main struct ImportMediaPreviewCheck {
    @MainActor static func main() throws {
        let app = NSApplication.shared
        BackgroundTestUI.configure(app)
        app.finishLaunching()
        let panel = BackgroundTestWindow(contentRect:NSRect(x:0,y:0,width:380,height:180),
                                         styleMask:[.titled], backing:.buffered, defer:false)
        BackgroundTestUI.show(panel)
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at:directory, withIntermediateDirectories:false)
        defer { try? FileManager.default.removeItem(at:directory) }

        func preview(_ name:String, _ kind:String, expanded:Bool = false) -> ImportMediaPreview {
            let view = ImportMediaPreview(mediaDirectory:directory, path:"../media/" + name, kind:kind, expanded:expanded)
            view.frame = panel.contentView!.bounds
            panel.contentView!.addSubview(view)
            return view
        }
        func wait(_ description:String, _ condition:() -> Bool) {
            let deadline = Date().addingTimeInterval(6)
            while !condition() && Date() < deadline { RunLoop.main.run(until:Date(timeIntervalSinceNow:0.02)) }
            precondition(condition(), description)
        }
        let photo = UUID().uuidString + ".png"
        let png = Data(base64Encoded:"iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAHUlEQVR4nGNQ9ogiCTGMaqCJhgmLAkhCoxpoogEAH3ojkHM4d/EAAAAASUVORK5CYII=")!
        try png.write(to:directory.appendingPathComponent(photo))
        for expanded in [false,true] {
            let view = preview(photo,"image",expanded:expanded)
            let image = view.subviews.compactMap { $0 as? NSImageView }.first!
            func scroll() -> NSScrollView? { view.subviews.compactMap { $0 as? NSScrollView }.first }
            if expanded {
                wait("A full page should offer zoom") { scroll()?.documentView is NSButton }
                let button = scroll()!.documentView as! NSButton
                let size = button.frame.size
                button.performClick(nil)
                precondition(button.frame.height > size.height && button.toolTip == "Fit image")
                button.performClick(nil)
                precondition(button.frame.size == size && button.toolTip == "Zoom in")
            } else {
                wait("A thumbnail should decode from the local file") { image.image?.size == NSSize(width:16,height:16) }
            }
            view.removeFromSuperview()
            precondition(image.image == nil && scroll() == nil)
        }
        let link = UUID().uuidString + ".png"
        try FileManager.default.createSymbolicLink(at:directory.appendingPathComponent(link),
                                                    withDestinationURL:directory.appendingPathComponent(photo))
        for name in [link,"../" + directory.lastPathComponent + "/" + photo, UUID().uuidString + ".png"] {
            let view = preview(name,"image",expanded:true)
            wait("Missing or disallowed media has a readable fallback") {
                view.subviews.contains { $0 is NSTextField && !$0.isHidden }
            }
            view.removeFromSuperview()
        }
        let sound = UUID().uuidString + ".aif"
        let format = AVAudioFormat(standardFormatWithSampleRate:8000,channels:1)!
        let buffer = AVAudioPCMBuffer(pcmFormat:format,frameCapacity:8000)!
        buffer.frameLength = 8000
        buffer.floatChannelData![0].initialize(repeating:0,count:8000)
        do {
            let file = try AVAudioFile(forWriting:directory.appendingPathComponent(sound),
                                       settings:[AVFormatIDKey:kAudioFormatLinearPCM, AVSampleRateKey:8000,
                                                 AVNumberOfChannelsKey:1, AVLinearPCMBitDepthKey:16, AVLinearPCMIsBigEndianKey:true])
            try file.write(from:buffer)
        }
        let clip = preview(sound,"audio",expanded:true)
        func controls() -> AVPlayerView? { clip.subviews.compactMap { $0 as? AVPlayerView }.first }
        wait("Local audio should be playable") { controls()?.player?.currentItem?.status == .readyToPlay }
        let player = controls()!.player!
        precondition(player.rate == 0 && !player.allowsExternalPlayback && !controls()!.updatesNowPlayingInfoCenter)
        clip.stop()
        precondition(player.currentItem == nil && controls() == nil)
        let cancelled = preview(sound,"audio",expanded:true)
        cancelled.stop()
        RunLoop.main.run(until:Date(timeIntervalSinceNow:0.12))
        precondition(!cancelled.subviews.contains { $0 is AVPlayerView })
        print("PASS background image and audio review, file boundaries, fallback, playback and cancellation")
    }
}
