import AppKit
import AVKit
import ImageIO

/// A review's path comes from the imported journal. Only open files named by
/// the importer, in the staging or library directory supplied by native code.
@MainActor final class ImportMediaPreview: NSView {
    private let directory: URL
    private let path, kind: String
    private let expanded: Bool
    private let image = NSImageView()
    private var zoom: NSScrollView?
    private let message = NSTextField(labelWithString:"Preview unavailable")
    private var load: Task<Void, Never>?
    private var generator: AVAssetImageGenerator?
    private var playerView: AVPlayerView?
    private var failure: NSKeyValueObservation?

    init(mediaDirectory: URL, path: String, kind: String, expanded: Bool = false) {
        self.directory = mediaDirectory
        self.path = path
        self.kind = kind
        self.expanded = expanded
        super.init(frame:.zero)
        wantsLayer = true
        layer?.cornerRadius = 6
        layer?.masksToBounds = true
        image.frame = bounds
        image.autoresizingMask = [.width, .height]
        image.isEditable = false
        image.imageScaling = .scaleProportionallyUpOrDown
        addSubview(image)
        if expanded {
            message.translatesAutoresizingMaskIntoConstraints = false
            message.textColor = .secondaryLabelColor
            message.font = .systemFont(ofSize:12)
            message.isHidden = true
            addSubview(message)
            NSLayoutConstraint.activate([
                message.centerXAnchor.constraint(equalTo:centerXAnchor),
                message.centerYAnchor.constraint(equalTo:centerYAnchor)
            ])
        }
    }

    required init?(coder:NSCoder) { nil }

    override func draw(_ dirtyRect: NSRect) {
        NSColor.quaternaryLabelColor.setFill()
        dirtyRect.fill()
    }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        stop()
        guard window != nil else { return }
        symbol(kind == "video" ? "film" : kind == "audio" ? "waveform" : "photo",
               label:kind == "video" ? "Video" : kind == "audio" ? "Audio" : "Image")
        let directory = directory, path = path, kind = kind, expanded = expanded
        load = Task { [weak self] in
            let file = await Self.localFile(in:directory, path:path, kind:kind)
            guard !Task.isCancelled else { return }
            guard let url = file else { self?.unavailable(); return }
            if kind == "image" || kind == "photo" {
                let pixels = await Self.thumbnail(url, maximum:expanded ? 1600 : 240)
                guard !Task.isCancelled else { return }
                if let pixels { self?.show(pixels) } else { self?.unavailable() }
                return
            }
            if !expanded && kind == "audio" { return }
            // A movie can contain references to other local or remote files.
            let asset = AVURLAsset(url:url, options:[AVURLAssetReferenceRestrictionsKey: AVAssetReferenceRestrictions.forbidAll.rawValue])
            if expanded {
                let playable = try? await asset.load(.isPlayable)
                guard !Task.isCancelled else { return }
                if playable == true { self?.playbackControls(for:asset) } else { self?.unavailable() }
            } else {
                let still = AVAssetImageGenerator(asset:asset)
                still.appliesPreferredTrackTransform = true
                still.maximumSize = CGSize(width:240,height:240)
                self?.generator = still
                let frame = try? await still.image(at:.zero)
                guard !Task.isCancelled else { return }
                self?.generator = nil
                if let frame { self?.show(frame.image) } else { self?.unavailable() }
            }
        }
    }

    func stop() {
        load?.cancel()
        load = nil
        generator?.cancelAllCGImageGeneration()
        generator = nil
        failure = nil
        playerView?.player?.pause()
        playerView?.player?.replaceCurrentItem(with:nil)
        playerView?.player = nil
        playerView?.removeFromSuperview()
        playerView = nil
        (zoom?.documentView as? NSButton)?.image = nil
        zoom?.documentView = nil
        zoom?.removeFromSuperview()
        zoom = nil
        message.isHidden = true
        image.image = nil
        image.isHidden = false
        toolTip = nil
    }

    private func show(_ pixels: CGImage) {
        let bitmap = NSImage(cgImage:pixels, size:.zero)
        guard expanded else {
            image.imageScaling = .scaleProportionallyUpOrDown
            image.image = bitmap
            return
        }
        image.isHidden = true
        let scroll = NSScrollView(frame:bounds)
        scroll.drawsBackground = false
        scroll.autoresizingMask = [.width,.height]
        scroll.hasVerticalScroller = true
        scroll.hasHorizontalScroller = true
        scroll.autohidesScrollers = true
        scroll.scrollerStyle = .overlay
        let button = ZoomButton(frame:NSRect(origin:.zero,size:scroll.contentSize))
        button.image = bitmap
        button.imageScaling = .scaleProportionallyUpOrDown
        button.bezelStyle = .regularSquare
        button.isBordered = false
        button.imagePosition = .imageOnly
        button.target = button
        button.action = #selector(ZoomButton.toggleZoom)
        button.updateHint()
        scroll.documentView = button
        zoom = scroll
        addSubview(scroll)
    }

    private func symbol(_ name:String, label:String) {
        image.image = NSImage(systemSymbolName:name, accessibilityDescription:label)
        image.imageScaling = .scaleProportionallyDown
        image.setAccessibilityLabel(label)
    }

    private func unavailable() {
        stop()
        if expanded { image.isHidden = true; message.isHidden = false }
        else { symbol("exclamationmark.triangle", label:"Preview unavailable") }
        toolTip = "Preview unavailable"
    }

    private func playbackControls(for asset:AVURLAsset) {
        let view = AVPlayerView(frame:bounds)
        view.autoresizingMask = [.width,.height]
        view.controlsStyle = .inline
        view.allowsPictureInPicturePlayback = false
        view.showsFullScreenToggleButton = false
        view.showsSharingServiceButton = false
        view.updatesNowPlayingInfoCenter = false
        view.allowsVideoFrameAnalysis = false
        let item = AVPlayerItem(asset:asset)
        let player = AVPlayer(playerItem:item)
        player.allowsExternalPlayback = false
        view.player = player
        playerView = view
        image.isHidden = true
        addSubview(view)
        failure = item.observe(\.status, options:[.initial,.new]) { [weak self] item, _ in
            if item.status == .failed {
                Task { @MainActor in
                    if self?.playerView?.player?.currentItem === item { self?.unavailable() }
                }
            }
        }
    }

    nonisolated private static func localFile(in directory:URL, path:String, kind:String) async -> URL? {
        guard !Task.isCancelled, path.utf8.count < 80, !path.contains("\0") else { return nil }
        let name = (path as NSString).lastPathComponent as NSString
        let ext = name.pathExtension.lowercased()
        guard directory.isFileURL, directory.host().map({ $0 == "localhost" || $0.isEmpty }) ?? true,
              path == "../media/" + (name as String), UUID(uuidString:name.deletingPathExtension) != nil else { return nil }
        switch kind {
        case "image","photo": guard ["jpg","jpeg","png","gif","webp","avif","heic","heif","bmp","tif","tiff"].contains(ext) else { return nil }
        case "video": guard ["mov","mp4","m4v","webm"].contains(ext) else { return nil }
        case "audio": guard ["mp3","wav","aac","m4a","aif","aiff","flac","ogg"].contains(ext) else { return nil }
        default: return nil
        }
        let url = directory.appendingPathComponent(name as String)
        var parent = stat(), file = stat()
        guard lstat(directory.path,&parent) == 0, parent.st_mode & S_IFMT == S_IFDIR,
              lstat(url.path,&file) == 0, file.st_mode & S_IFMT == S_IFREG,
              file.st_size > 0, file.st_size <= 512 * 1024 * 1024 else { return nil }
        return url
    }

    nonisolated private static func thumbnail(_ url:URL, maximum:Int) async -> CGImage? {
        guard !Task.isCancelled, let source = CGImageSourceCreateWithURL(url as CFURL,nil) else { return nil }
        return CGImageSourceCreateThumbnailAtIndex(source, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways:true,
            kCGImageSourceCreateThumbnailWithTransform:true,
            kCGImageSourceShouldCacheImmediately:true,
            kCGImageSourceThumbnailMaxPixelSize:maximum
        ] as CFDictionary)
    }
}


// Use a native button so keyboard navigation and VoiceOver can also enlarge a page.
@MainActor private final class ZoomButton: NSButton {
    private var enlarged = false

    func updateHint() {
        let action = enlarged ? "Fit image" : "Zoom in"
        toolTip = action
        setAccessibilityLabel(action)
        window?.invalidateCursorRects(for:self)
    }

    override func resetCursorRects() {
        addCursorRect(visibleRect, cursor:enlarged ? .zoomOut : .zoomIn)
    }

    @objc func toggleZoom() {
        guard let scroll = enclosingScrollView, let image, image.size.width > 0, image.size.height > 0 else { return }
        let viewport = scroll.contentSize
        var point = NSPoint(x:bounds.midX,y:bounds.midY)
        if let event = window?.currentEvent, event.type == .leftMouseUp {
            point = convert(event.locationInWindow, from:nil)
        }
        let fit = min(viewport.width/image.size.width, viewport.height/image.size.height)
        guard fit > 0 else { return }
        enlarged.toggle()
        // Grow the page itself, not the empty margins beside a portrait page.
        let scale = enlarged ? min(fit * 5, max(1,fit * 2)) : fit
        let size = NSSize(width:max(viewport.width,image.size.width * scale),
                          height:max(viewport.height,image.size.height * scale))
        setFrameSize(size)
        let origin = NSPoint(x:(point.x - viewport.width/2) * scale/fit + (size.width - viewport.width)/2,
                             y:(point.y - viewport.height/2) * scale/fit + (size.height - viewport.height)/2)
        self.scroll(enlarged ? NSPoint(x:min(max(0,origin.x),size.width-viewport.width),
                                      y:min(max(0,origin.y),size.height-viewport.height)) : .zero)
        updateHint()
    }
}
