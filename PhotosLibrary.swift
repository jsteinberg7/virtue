import AppKit
import AVKit
import Photos
import PhotosUI

@MainActor
final class PhotosLibrary: NSObject, PHPickerViewControllerDelegate {
    enum Preview {
        case image(NSImage)
        case video(AVPlayerItem)
    }

    typealias RequestAccess = (@escaping (PHAuthorizationStatus) -> Void) -> Void
    typealias LoadPreview = (String, CGSize, @escaping (Result<Preview, Error>) -> Void) -> () -> Void
    private let requestAccess: RequestAccess
    private let loadPreview: LoadPreview
    private var session: UUID?
    private var sheet: NSWindow?
    private weak var picker: PHPickerViewController?
    private var cancelLoad: (() -> Void)?
    private var player: AVPlayer?
    private var selectionResult: ((Result<[[String: String]], Error>) -> Void)?
    private var previewResult: ((Result<Void, Error>) -> Void)?

    override convenience init() {
        self.init(requestAccess: Self.requestPhotosAccess, loadPreview: Self.loadAsset)
    }

    init(requestAccess: @escaping RequestAccess, loadPreview: @escaping LoadPreview) {
        self.requestAccess = requestAccess
        self.loadPreview = loadPreview
    }

    private static func issue(_ message: String) -> NSError {
        NSError(domain: "Virtue.Photos", code: 1, userInfo: [NSLocalizedDescriptionKey: message])
    }

    private static let unavailable = "This item is unavailable in your current Photos library. It may have been deleted, or Virtue’s Photos access may have changed."

    static func requestPhotosAccess(_ reply: @escaping (PHAuthorizationStatus) -> Void) {
        let status = PHPhotoLibrary.authorizationStatus(for: .readWrite)
        if status == .notDetermined {
            PHPhotoLibrary.requestAuthorization(for: .readWrite) { value in
                DispatchQueue.main.async { reply(value) }
            }
        } else {
            reply(status)
        }
    }

    private func begin(in window: NSWindow, failure: (Error) -> Void) -> UUID? {
        guard session == nil, window.attachedSheet == nil else {
            failure(Self.issue("Close the current sheet before opening Photos."))
            return nil
        }
        let token = UUID()
        session = token
        return token
    }

    private func withAccess(_ token: UUID, action: @escaping () -> Void) {
        requestAccess { [weak self] status in
            guard let self, self.session == token else { return }
            guard status == .authorized || status == .limited else {
                self.finish(error: Self.issue("Allow Virtue to access Photos in System Settings → Privacy & Security → Photos, or attach a copy from Files."))
                return
            }
            action()
        }
    }

    func choose(in window: NSWindow, completion: @escaping (Result<[[String: String]], Error>) -> Void) {
        guard let token = begin(in: window, failure: { completion(.failure($0)) }) else { return }
        selectionResult = completion
        withAccess(token) { [weak self, weak window] in
            guard let self, let window else { self?.cancel(); return }
            guard window.attachedSheet == nil else { self.cancel(); return }
            var options = PHPickerConfiguration(photoLibrary: .shared())
            options.filter = .any(of: [.images, .videos])
            options.selection = .ordered
            options.selectionLimit = 0
            let picker = PHPickerViewController(configuration: options)
            picker.delegate = self
            self.picker = picker
            let sheet = NSWindow(contentViewController: picker)
            sheet.setContentSize(NSSize(width: 720, height: 500))
            self.present(sheet, in: window, token: token)
        }
    }

    func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
        guard picker === self.picker, session != nil else { return }
        guard !results.isEmpty else { cancel(); return }
        let selection = results.map { ($0.assetIdentifier ?? "", $0.itemProvider.suggestedName) }
        do {
            let ids = selection.map { $0.0 }
            guard ids.allSatisfy(JournalLibrary.isValidPhotoID) else { throw Self.issue(Self.unavailable) }
            let assets = PHAsset.fetchAssets(withLocalIdentifiers: ids, options: nil)
            var details: [String: (type: String, date: Date?)] = [:]
            assets.enumerateObjects { asset, _, _ in
                guard asset.mediaType == .image || asset.mediaType == .video else { return }
                details[asset.localIdentifier] = (asset.mediaType == .video ? "video" : "image", asset.creationDate)
            }
            let references = try Self.references(for: selection, details: details)
            let completion = selectionResult
            clear()
            completion?(.success(references))
        } catch {
            finish(error: error)
        }
    }

    static func references(for selection: [(String, String?)], details: [String: (type: String, date: Date?)]) throws -> [[String: String]] {
        var seen = Set<String>()
        return try selection.compactMap { identifier, suggestedName in
            guard JournalLibrary.isValidPhotoID(identifier), let detail = details[identifier] else { throw issue(unavailable) }
            guard seen.insert(identifier).inserted else { return nil }
            let generic = detail.type == "video" ? "Video" : "Photo"
            let filename = (suggestedName as NSString?)?.lastPathComponent.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let fallback = detail.date.map { generic + " · " + $0.formatted(date: .abbreviated, time: .shortened) } ?? generic
            let name = filename.isEmpty ? fallback : String(filename.prefix(200))
            return ["type": detail.type, "photoId": identifier, "name": name]
        }
    }

    private func present(_ sheet: NSWindow, in window: NSWindow, token: UUID) {
        sheet.isRestorable = false
        sheet.isReleasedWhenClosed = false
        self.sheet = sheet
        window.beginSheet(sheet) { [weak self] _ in
            if self?.session == token { self?.cancel() }
        }
    }

    func preview(id: String, in window: NSWindow, completion: @escaping (Result<Void, Error>) -> Void) {
        guard JournalLibrary.isValidPhotoID(id) else { completion(.failure(Self.issue(Self.unavailable))); return }
        guard let token = begin(in: window, failure: { completion(.failure($0)) }) else { return }
        previewResult = completion
        withAccess(token) { [weak self, weak window] in
            guard let self, let window else { self?.cancel(); return }
            guard window.attachedSheet == nil else { self.cancel(); return }
            let sheet = NSPanel(contentRect: NSRect(x: 0, y: 0, width: min(760, window.frame.width), height: min(540, window.frame.height)),
                                styleMask: [.titled, .resizable], backing: .buffered, defer: false)
            sheet.title = "Photos"
            guard let content = sheet.contentView else { self.finish(error: Self.issue("The Photos preview could not open.")); return }
            let done = NSButton(title: "Done", target: self, action: #selector(self.closePreview))
            done.keyEquivalent = "\u{1b}"
            let indicator = NSProgressIndicator()
            indicator.style = .spinning
            indicator.startAnimation(nil)
            let container = NSView()
            for view in [container, done] { view.translatesAutoresizingMaskIntoConstraints = false; content.addSubview(view) }
            indicator.translatesAutoresizingMaskIntoConstraints = false
            container.addSubview(indicator)
            NSLayoutConstraint.activate([
                container.leadingAnchor.constraint(equalTo: content.leadingAnchor, constant: 12),
                container.trailingAnchor.constraint(equalTo: content.trailingAnchor, constant: -12),
                container.topAnchor.constraint(equalTo: content.topAnchor, constant: 12),
                container.bottomAnchor.constraint(equalTo: done.topAnchor, constant: -8),
                done.trailingAnchor.constraint(equalTo: content.trailingAnchor, constant: -12),
                done.bottomAnchor.constraint(equalTo: content.bottomAnchor, constant: -10),
                indicator.centerXAnchor.constraint(equalTo: container.centerXAnchor),
                indicator.centerYAnchor.constraint(equalTo: container.centerYAnchor)
            ])
            self.present(sheet, in: window, token: token)
            let scale = max(1, window.backingScaleFactor)
            let target = CGSize(width: sheet.frame.width * scale, height: sheet.frame.height * scale)
            let stop = self.loadPreview(id, target) { [weak self, weak container] result in
                guard let self, self.session == token, let container else { return }
                indicator.removeFromSuperview()
                switch result {
                case .failure(let error): self.finish(error: error)
                case .success(let preview):
                    let view: NSView
                    switch preview {
                    case .image(let image):
                        let imageView = NSImageView(image: image)
                        imageView.imageScaling = .scaleProportionallyUpOrDown
                        view = imageView
                    case .video(let item):
                        let movie = AVPlayerView()
                        movie.controlsStyle = .inline
                        movie.allowsPictureInPicturePlayback = false
                        movie.showsFullScreenToggleButton = false
                        movie.showsSharingServiceButton = false
                        movie.updatesNowPlayingInfoCenter = false
                        let player = AVPlayer(playerItem: item)
                        player.allowsExternalPlayback = false
                        self.player = player
                        movie.player = player
                        view = movie
                    }
                    view.frame = container.bounds
                    view.autoresizingMask = [.width, .height]
                    container.addSubview(view)
                }
            }
            if self.session == token { self.cancelLoad = stop } else { stop() }
        }
    }

    private static func loadAsset(id: String, size: CGSize, completion: @escaping (Result<Preview, Error>) -> Void) -> () -> Void {
        guard let asset = PHAsset.fetchAssets(withLocalIdentifiers: [id], options: nil).firstObject else {
            completion(.failure(issue(unavailable)))
            return {}
        }
        let manager = PHImageManager.default()
        let failure = issue("Photos couldn’t load this item. If it’s stored in iCloud, check your connection and try again.")
        let request: PHImageRequestID
        if asset.mediaType == .video {
            let options = PHVideoRequestOptions()
            options.isNetworkAccessAllowed = true
            request = manager.requestPlayerItem(forVideo: asset, options: options) { item, _ in
                DispatchQueue.main.async { completion(item.map { .success(.video($0)) } ?? .failure(failure)) }
            }
        } else if asset.mediaType == .image {
            let options = PHImageRequestOptions()
            options.deliveryMode = .highQualityFormat
            options.isNetworkAccessAllowed = true
            request = manager.requestImage(for: asset, targetSize: size, contentMode: .aspectFit, options: options) { image, info in
                if (info?[PHImageResultIsDegradedKey] as? Bool) == true { return }
                DispatchQueue.main.async { completion(image.map { .success(.image($0)) } ?? .failure(failure)) }
            }
        } else {
            completion(.failure(issue(unavailable)))
            return {}
        }
        return { manager.cancelImageRequest(request) }
    }

    @objc private func closePreview() { cancel() }

    func cancel() {
        let selection = selectionResult, preview = previewResult
        clear()
        selection?(.success([]))
        preview?(.success(()))
    }

    private func finish(error: Error) {
        let selection = selectionResult, preview = previewResult
        clear()
        selection?(.failure(error))
        preview?(.failure(error))
    }

    private func clear() {
        session = nil
        selectionResult = nil
        previewResult = nil
        cancelLoad?()
        cancelLoad = nil
        player?.pause()
        player?.replaceCurrentItem(with: nil)
        player = nil
        picker?.delegate = nil
        picker = nil
        if let sheet {
            sheet.sheetParent?.endSheet(sheet, returnCode: .cancel)
            sheet.orderOut(nil)
            sheet.contentViewController = nil
            sheet.contentView = nil
        }
        sheet = nil
    }
}

// Only authorized references are eligible. PhotoKit can supply thumbnails for
// optimized-storage libraries whose originals live in iCloud.
@MainActor
final class PhotoThumbnails {
    typealias Loader = (String, @escaping (Data?) -> Void) -> () -> Void
    private final class Job {
        let finished: (Data?) -> Void
        var cancel: (() -> Void)?
        var timeout: DispatchWorkItem?
        init(_ finished: @escaping (Data?) -> Void) { self.finished = finished }
    }
    private let authorization: () -> PHAuthorizationStatus
    private let load: Loader
    private let timeoutSeconds: TimeInterval
    private var active = [UUID:Job]()
    init(authorization: @escaping () -> PHAuthorizationStatus = { PHPhotoLibrary.authorizationStatus(for:.readWrite) },
         timeoutSeconds: TimeInterval = 30, load: @escaping Loader = LocalPhotoImage.thumbnail) {
        self.authorization = authorization
        self.load = load
        self.timeoutSeconds = timeoutSeconds
    }
    var hasAccess: Bool {
        let status = authorization()
        return status == .authorized || status == .limited
    }
    func request(_ id: String, token: UUID, allowed: Set<String>, using loader: Loader? = nil, finished: @escaping (Data?) -> Void) {
        guard allowed.contains(id), JournalLibrary.isValidPhotoID(id), active.count < 4,
              active[token] == nil, hasAccess else { finished(nil); return }
        let job = Job(finished)
        active[token] = job
        let timeout = DispatchWorkItem { [weak self, weak job] in
            guard let self, let job, self.active[token] === job else { return }
            self.active.removeValue(forKey:token)
            job.cancel?()
            job.finished(nil)
        }
        job.timeout = timeout
        DispatchQueue.main.asyncAfter(deadline:.now()+timeoutSeconds, execute:timeout)
        let cancel = (loader ?? load)(id) { [weak self, weak job] data in
            guard let self, let job, self.active[token] === job else { return }
            self.active.removeValue(forKey:token)
            job.timeout?.cancel()
            job.finished(self.hasAccess ? data : nil)
        }
        if active[token] === job { job.cancel = cancel }
    }
    func cancel(_ token: UUID) {
        guard let job = active.removeValue(forKey:token) else { return }
        job.timeout?.cancel()
        job.cancel?()
    }
    func cancelAll() {
        let pending = active.values
        active.removeAll()
        for job in pending { job.timeout?.cancel(); job.cancel?(); job.finished(nil) }
    }
}

enum PhotoRendition {
    case thumbnail, suggestion, grid, gallery

    var size: CGSize {
        switch self {
        case .thumbnail, .suggestion: return CGSize(width:320,height:240)
        case .grid: return CGSize(width:768,height:768)
        case .gallery: return CGSize(width:2560,height:2560)
        }
    }

    var highQuality: Bool { self == .grid || self == .gallery }

    var byteLimit: Int {
        switch self {
        case .thumbnail, .suggestion: return 96 * 1024
        case .grid: return 1024 * 1024
        case .gallery: return 8 * 1024 * 1024
        }
    }
}

final class LocalPhotoImage: @unchecked Sendable {
    private static let worker = DispatchQueue(label:"Virtue.Photos.images", qos:.userInitiated)
    private var request: PHImageRequestID?
    private var finished = false

    static func thumbnail(_ id: String, completion: @escaping (Data?) -> Void) -> () -> Void {
        start(id, rendition:.thumbnail, completion:completion)
    }

    static func grid(_ id: String, completion: @escaping (Data?) -> Void) -> () -> Void {
        start(id, rendition:.grid, completion:completion)
    }

    static func suggestion(_ id: String, completion: @escaping (Data?) -> Void) -> () -> Void {
        start(id, rendition:.suggestion, completion:completion)
    }

    static func gallery(_ id: String, completion: @escaping (Data?) -> Void) -> () -> Void {
        start(id, rendition:.gallery, completion:completion)
    }

    private static func start(_ id: String, rendition: PhotoRendition, completion: @escaping (Data?) -> Void) -> () -> Void {
        let task = LocalPhotoImage()
        let localOnly = rendition == .suggestion
        worker.async {
            let access = PHPhotoLibrary.authorizationStatus(for:.readWrite)
            guard access == .authorized || access == .limited,
                  let asset = PHAsset.fetchAssets(withLocalIdentifiers:[id], options:nil).firstObject,
                  asset.mediaType == .image || (rendition != .gallery && !localOnly && asset.mediaType == .video),
                  !localOnly || !asset.isHidden else {
                DispatchQueue.main.async { completion(nil) }
                return
            }
            let options = PHImageRequestOptions()
            options.isNetworkAccessAllowed = !localOnly
            options.deliveryMode = localOnly ? .fastFormat : (rendition.highQuality ? .highQualityFormat : .opportunistic)
            options.resizeMode = .exact
            task.request = PHImageManager.default().requestImage(for:asset, targetSize:rendition.size,
                contentMode:rendition == .grid ? .aspectFill : .aspectFit, options:options) { image, info in
                if !localOnly, info?[PHImageResultIsDegradedKey] as? Bool == true,
                   rendition.highQuality || image == nil, info?[PHImageErrorKey] == nil,
                   info?[PHImageCancelledKey] as? Bool != true { return }
                worker.async {
                    guard !task.finished else { return }
                    task.finished = true
                    let data = image.flatMap { photoJPEG($0, rendition:rendition) }
                    DispatchQueue.main.async { completion(data) }
                }
            }
        }
        return {
            worker.async {
                guard !task.finished else { return }
                task.finished = true
                if let request = task.request { PHImageManager.default().cancelImageRequest(request) }
            }
        }
    }
}

// Redraw into a new bitmap to bound the payload even when Photos supplies a
// larger cached image, and exclude original file metadata from the WebView.
func photoJPEG(_ image: NSImage, rendition: PhotoRendition) -> Data? {
    guard var source = image.cgImage(forProposedRect:nil, context:nil, hints:nil), source.width > 0, source.height > 0 else { return nil }
    // Photos can return an uncropped cached bitmap. Crop before scaling so a
    // panorama or portrait still has enough pixels to fill a square grid tile.
    if rendition == .grid, source.width != source.height {
        let side = min(source.width,source.height)
        let rect = CGRect(x:(source.width-side)/2,y:(source.height-side)/2,width:side,height:side)
        guard let cropped = source.cropping(to:rect) else { return nil }
        source = cropped
    }
    let maxSize = rendition.size
    let scale = min(1, maxSize.width / Double(source.width), maxSize.height / Double(source.height))
    let width = max(1,Int(Double(source.width) * scale)), height = max(1,Int(Double(source.height) * scale))
    guard let space = CGColorSpace(name:CGColorSpace.sRGB),
          let context = CGContext(data:nil, width:width, height:height, bitsPerComponent:8, bytesPerRow:width*4,
                                  space:space, bitmapInfo:CGImageAlphaInfo.noneSkipLast.rawValue) else { return nil }
    context.interpolationQuality = rendition.highQuality ? .high : .medium
    context.draw(source, in:CGRect(x:0,y:0,width:width,height:height))
    guard let small = context.makeImage(), let data = NSBitmapImageRep(cgImage:small).representation(using:.jpeg, properties:[.compressionFactor:rendition.highQuality ? 0.86 : 0.7]),
          data.count <= rendition.byteLimit else { return nil }
    return data
}

// PhotoKit fetches metadata on this actor. Only thumbnails for the day's shortlist are decoded.
private actor SameDayPhotoAssets {
    static let shared = SameDayPhotoAssets()

    static func authorized() -> Bool {
        let status = PHPhotoLibrary.authorizationStatus(for:.readWrite)
        return status == .limited || status == .authorized
    }

    func candidates(on day: DateInterval, excluding: Set<String>) -> [SameDayPhotoSuggestions.Candidate] {
        var candidates: [SameDayPhotoSuggestions.Candidate] = []
        for screenshots in [false,true] {
            guard !Task.isCancelled, Self.authorized(), candidates.count < 6 else { break }
            let options = SameDayPhotoSuggestions.fetchOptions(day,excluding:excluding,screenshots:screenshots,
                                                              limit:6-candidates.count)
            let assets = PHAsset.fetchAssets(with:.image,options:options)
            assets.enumerateObjects { asset, _, stop in
                if Task.isCancelled { stop.pointee = true; return }
                guard !asset.isHidden, let date = asset.creationDate, date >= day.start, date < day.end,
                      !excluding.contains(asset.localIdentifier) else { return }
                candidates.append(.init(id:asset.localIdentifier,date:date))
            }
        }
        return candidates
    }

    func visibleImages(_ ids: Set<String>) -> Set<String> {
        guard !Task.isCancelled, !ids.isEmpty, Self.authorized() else { return [] }
        let options = PHFetchOptions()
        options.includeHiddenAssets = false
        let found = PHAsset.fetchAssets(withLocalIdentifiers:Array(ids),options:options)
        var visible = Set<String>()
        found.enumerateObjects { asset, _, _ in
            if asset.mediaType == .image && !asset.isHidden { visible.insert(asset.localIdentifier) }
        }
        return Self.authorized() ? visible : []
    }
}

@MainActor
final class SameDayPhotoSuggestions {
    struct Candidate: Sendable {
        let id: String
        let date: Date
    }
    typealias Find = (DateInterval, Set<String>) async -> [Candidate]
    typealias Visible = (Set<String>) async -> Set<String>

    private let find: Find
    private let visible: Visible
    private let thumbnails: PhotoThumbnails
    private var task: Task<Void,Never>?

    convenience init() {
        self.init(find:{ await SameDayPhotoAssets.shared.candidates(on:$0,excluding:$1) },
                  visible:{ await SameDayPhotoAssets.shared.visibleImages($0) },
                  thumbnails:PhotoThumbnails(timeoutSeconds:2,load:LocalPhotoImage.suggestion))
    }

    init(find: @escaping Find, visible: @escaping Visible, thumbnails: PhotoThumbnails) {
        self.find = find
        self.visible = visible
        self.thumbnails = thumbnails
    }

    nonisolated static func dayInterval(_ key: String, timeZone: TimeZone = .current) -> DateInterval? {
        let parts = key.split(separator:"-",omittingEmptySubsequences:false)
        guard parts.map(\.count) == [4,2,2], parts.allSatisfy({ $0.utf8.allSatisfy { (48...57).contains($0) } }),
              let year = Int(parts[0]), year > 0, let month = Int(parts[1]), let day = Int(parts[2]) else { return nil }
        var calendar = Calendar(identifier:.gregorian)
        calendar.timeZone = timeZone
        let components = DateComponents(year:year,month:month,day:day,hour:12)
        guard let noon = calendar.date(from:components),
              calendar.dateComponents([.year,.month,.day],from:noon) == DateComponents(year:year,month:month,day:day) else { return nil }
        return calendar.dateInterval(of:.day,for:noon)
    }

    nonisolated static func fetchOptions(_ day: DateInterval, excluding: Set<String>, screenshots: Bool, limit: Int) -> PHFetchOptions {
        let options = PHFetchOptions()
        let mask = Int(PHAssetMediaSubtype.photoScreenshot.rawValue)
        var filters = [NSPredicate(format:"creationDate >= %@ AND creationDate < %@",day.start as NSDate,day.end as NSDate),
                       NSPredicate(format:screenshots ? "(mediaSubtypes & %d) != 0" : "(mediaSubtypes & %d) == 0",mask)]
        if !excluding.isEmpty { filters.append(NSPredicate(format:"NOT (localIdentifier IN %@)",Array(excluding))) }
        options.predicate = NSCompoundPredicate(andPredicateWithSubpredicates:filters)
        options.sortDescriptors = [NSSortDescriptor(key:"favorite",ascending:false),NSSortDescriptor(key:"creationDate",ascending:true)]
        options.includeHiddenAssets = false
        options.wantsIncrementalChangeDetails = false
        options.fetchLimit = limit
        return options
    }

    nonisolated static func canLink(_ photoID: String) async -> Bool {
        guard JournalLibrary.isValidPhotoID(photoID) else { return false }
        return await SameDayPhotoAssets.shared.visibleImages([photoID]).contains(photoID)
    }

    func cancel() {
        task?.cancel()
        task = nil
        thumbnails.cancelAll()
    }

    func request(day: String, excluding: Set<String>, completion: @escaping ([[String:String]]) -> Void) {
        cancel()
        guard let interval = Self.dayInterval(day), thumbnails.hasAccess else { completion([]); return }
        task = Task { [find,visible,thumbnails] in
            let found = await find(interval,excluding)
            guard !Task.isCancelled else { return }
            var seen = excluding
            let candidates = found.prefix(6).filter {
                JournalLibrary.isValidPhotoID($0.id) && $0.date >= interval.start && $0.date < interval.end &&
                    seen.insert($0.id).inserted
            }
            var previews = [Int:Data]()
            // PhotoThumbnails limits concurrency. Two small batches also bound the wait for cloud-only images.
            for start in stride(from:0,to:candidates.count,by:3) {
                guard !Task.isCancelled else { return }
                guard thumbnails.hasAccess else { completion([]); return }
                await withTaskGroup(of:(Int,Data?).self) { group in
                    for index in start..<min(start+3,candidates.count) {
                        let id = candidates[index].id
                        group.addTask { @MainActor in
                            guard !Task.isCancelled else { return (index,nil) }
                            let bytes: Data? = await withCheckedContinuation { continuation in
                                thumbnails.request(id,token:UUID(),allowed:[id]) { continuation.resume(returning:$0) }
                            }
                            return (index,bytes)
                        }
                    }
                    for await (index,bytes) in group {
                        if let bytes, !bytes.isEmpty, bytes.count <= 96*1024 { previews[index] = bytes }
                    }
                }
            }
            guard !Task.isCancelled else { return }
            // Limited access can change without the authorization status itself changing.
            let allowed = await visible(Set(previews.keys.map { candidates[$0].id }))
            guard !Task.isCancelled else { return }
            guard thumbnails.hasAccess else { completion([]); return }
            let rows: [[String:String]] = candidates.enumerated().compactMap { index, photo in
                guard allowed.contains(photo.id), let bytes = previews[index] else { return nil }
                return ["photoId":photo.id,"name":"Photo · " + photo.date.formatted(date:.abbreviated,time:.shortened),
                        "thumbnail":bytes.base64EncodedString()]
            }
            completion(rows)
        }
    }
}
