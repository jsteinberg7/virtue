import AppKit
import AVKit
import Photos

@main
struct PhotosLibraryCheck {
    @MainActor static func main() throws {
        let names = try PhotosLibrary.references(
            for: [("B/L0/001", "Movie.mov"), ("A/L0/001", "Pictures/Coast.jpg"), ("B/L0/001", nil), ("C/L0/001", nil)],
            details: ["A/L0/001": ("image", nil), "B/L0/001": ("video", nil), "C/L0/001": ("image", nil)])
        precondition(names == [
            ["photoId": "B/L0/001", "type": "video", "name": "Movie.mov"],
            ["photoId": "A/L0/001", "type": "image", "name": "Coast.jpg"],
            ["photoId": "C/L0/001", "type": "image", "name": "Photo"]
        ])
        do {
            _ = try PhotosLibrary.references(for: [("A", nil), ("B", nil)], details: ["A": ("image", nil)])
            fatalError("A partial selection must not silently discard a missing asset")
        } catch { precondition(error.localizedDescription.contains("unavailable")) }

        let app = NSApplication.shared
        BackgroundTestUI.configure(app)
        app.finishLaunching()
        let parent = BackgroundTestWindow(contentRect: NSRect(x: -4000, y: -4000, width: 700, height: 620),
                              styleMask: [.titled], backing: .buffered, defer: false)
        BackgroundTestUI.show(parent)
        let photoId = "A/L0/001"
        var auth: ((PHAuthorizationStatus) -> Void)?
        var load: ((Result<PhotosLibrary.Preview, Error>) -> Void)?
        var loads = 0, cancellations = 0
        let library = PhotosLibrary(requestAccess: { reply in auth = reply }, loadPreview: { identifier, size, reply in
            precondition(identifier == photoId && size.width > 0)
            loads += 1
            load = reply
            return { cancellations += 1 }
        })
        func settle() { RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.12)) }
        func descendants(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(descendants) }
        func views() -> [NSView] { parent.attachedSheet?.contentView.map(descendants) ?? [] }

        var selected: Result<[[String: String]], Error>?
        library.choose(in: parent) { selected = $0 }
        auth?(.denied)
        guard case .failure(let denial) = selected else { fatalError("Denied library access reported success") }
        precondition(denial.localizedDescription.contains("System Settings") && loads == 0)
        selected = nil
        library.choose(in: parent) { selected = $0 }
        let delayedAuth = auth
        library.cancel()
        delayedAuth?(.authorized)
        let cancelledSelection = try selected?.get()
        precondition(cancelledSelection == [] && parent.attachedSheet == nil && loads == 0)

        var closed: Result<Void, Error>?
        library.preview(id: photoId, in: parent) { closed = $0 }
        auth?(.limited)
        settle()
        precondition(parent.attachedSheet != nil && loads == 1 && closed == nil)
        precondition(parent.attachedSheet?.alphaValue == 0 && !app.isActive,
                     "The Photos preview sheet must stay in the background")
        let staleLoad = load
        library.cancel()
        settle()
        try closed!.get()
        precondition(cancellations == 1 && parent.attachedSheet == nil)

        closed = nil
        library.preview(id: photoId, in: parent) { closed = $0 }
        auth?(.authorized)
        settle()
        let image = NSImage(size: NSSize(width: 80, height: 60))
        staleLoad?(.success(.image(image)))
        precondition(views().compactMap { $0 as? NSImageView }.isEmpty)
        load?(.success(.image(image)))
        precondition(views().compactMap { $0 as? NSImageView }.contains { $0.image === image })
        let done = views().compactMap { $0 as? NSButton }.first { $0.title == "Done" }!
        done.performClick(nil)
        settle()
        try closed!.get()
        precondition(parent.attachedSheet == nil && cancellations == 2)

        closed = nil
        library.preview(id: photoId, in: parent) { closed = $0 }
        auth?(.authorized)
        settle()
        let item = AVPlayerItem(asset: AVMutableComposition())
        load?(.success(.video(item)))
        let movie = views().compactMap { $0 as? AVPlayerView }.first!
        precondition(movie.player?.currentItem === item && !movie.allowsPictureInPicturePlayback && !movie.updatesNowPlayingInfoCenter)
        library.cancel()
        settle()
        precondition(movie.player?.currentItem == nil && parent.attachedSheet == nil && cancellations == 3)

        closed = nil
        library.preview(id: photoId, in: parent) { closed = $0 }
        auth?(.authorized)
        load?(.failure(CocoaError(.fileNoSuchFile)))
        settle()
        guard case .failure = closed else { fatalError("A missing original reported success") }
        precondition(parent.attachedSheet == nil && cancellations == 4)
        var permission = PHAuthorizationStatus.notDetermined
        var thumbnailLoads = [(Data?) -> Void](), thumbnailStops = 0
        let thumbnails = PhotoThumbnails(authorization:{ permission }, load:{ id, reply in
            precondition(id == photoId)
            thumbnailLoads.append(reply)
            return { thumbnailStops += 1 }
        })
        var thumbnailsReturned = [Data?]()
        let token = UUID()
        let receive: (Data?) -> Void = { thumbnailsReturned.append($0) }
        thumbnails.request(photoId, token:token, allowed:[photoId], finished:receive)
        permission = .limited
        thumbnails.request(photoId, token:token, allowed:[], finished:receive)
        precondition(thumbnailLoads.isEmpty && thumbnailsReturned.count == 2 && thumbnailsReturned.allSatisfy { $0 == nil })
        for _ in 0..<4 { thumbnails.request(photoId, token:UUID(), allowed:[photoId], finished:receive) }
        thumbnails.request(photoId,token:UUID(),allowed:[photoId],using:{ _, _ in
            fatalError("Grid and header thumbnails must share the four-request limit")
        },finished:receive)
        precondition(thumbnailLoads.count == 4 && thumbnailsReturned.count == 3)
        let bytes = Data([1,2])
        thumbnailLoads[0](bytes)
        permission = .denied
        thumbnailLoads[1](bytes)
        precondition(thumbnailsReturned.suffix(2).elementsEqual([bytes,nil]))
        thumbnails.cancelAll()
        let beforeStale = thumbnailsReturned.count
        thumbnailLoads[2](bytes)
        precondition(thumbnailStops == 2 && thumbnailsReturned.count == beforeStale)
        let oversized = NSImage(size:NSSize(width:1600,height:1000), flipped:false) { rect in
            NSColor.white.setFill(); rect.fill(); return true
        }
        let jpeg = photoJPEG(oversized,rendition:.thumbnail)!
        let bitmap = NSBitmapImageRep(data:jpeg)!
        precondition(jpeg.starts(with:[0xff,0xd8]) && jpeg.count <= 96*1024 && bitmap.pixelsWide == 320 && bitmap.pixelsHigh == 200)
        permission = .authorized
        let abandoned = UUID()
        thumbnails.request(photoId,token:abandoned,allowed:[photoId],finished:receive)
        let count = thumbnailsReturned.count
        thumbnails.cancel(abandoned)
        thumbnailLoads.last?(bytes)
        precondition(thumbnailStops == 3 && thumbnailsReturned.count == count)
        checkGalleryRequests()
        checkSameDaySuggestions()
        for (width,height,targetWidth,targetHeight) in [(3600,900,2560,640),(900,3600,640,2560),(96,64,96,64)] {
            checkGalleryJPEG(width:width,height:height,targetWidth:targetWidth,targetHeight:targetHeight)
        }
        parent.orderOut(nil)
        print("Photos references, same-day suggestions, permission changes, cancellation, thumbnail bounds and gallery image quality passed")
    }

    @MainActor private static func checkSameDaySuggestions() {
        let zone = TimeZone(identifier:"America/Los_Angeles")!
        precondition(SameDayPhotoSuggestions.dayInterval("2026-03-08",timeZone:zone)?.duration == 23*3600)
        precondition(SameDayPhotoSuggestions.dayInterval("2026-11-01",timeZone:zone)?.duration == 25*3600)
        for invalid in ["2026-02-30","2026-13-01","2026-3-8","0000-01-01","2026-01-01T00:00:00"] {
            precondition(SameDayPhotoSuggestions.dayInterval(invalid,timeZone:zone) == nil)
        }
        let day = SameDayPhotoSuggestions.dayInterval("2026-03-08")!
        let fetch = SameDayPhotoSuggestions.fetchOptions(day,excluding:["attached"],screenshots:false,limit:6)
        let fallback = SameDayPhotoSuggestions.fetchOptions(day,excluding:[],screenshots:true,limit:2)
        let screenshot = Int(PHAssetMediaSubtype.photoScreenshot.rawValue)
        func asset(_ id:String, _ date:Date, _ subtypes:Int = 0, favorite:Bool = false) -> NSDictionary {
            ["localIdentifier":id,"creationDate":date,"mediaSubtypes":subtypes,"favorite":favorite]
        }
        precondition(fetch.fetchLimit == 6 && !fetch.includeHiddenAssets && fallback.fetchLimit == 2)
        precondition(fetch.predicate!.evaluate(with:asset("first",day.start)) &&
                     !fetch.predicate!.evaluate(with:asset("yesterday",day.start.addingTimeInterval(-1))) &&
                     !fetch.predicate!.evaluate(with:asset("tomorrow",day.end)) &&
                     !fetch.predicate!.evaluate(with:asset("attached",day.start)) &&
                     !fetch.predicate!.evaluate(with:asset("screen",day.start,screenshot)) &&
                     fallback.predicate!.evaluate(with:asset("screen",day.start,screenshot)))
        let ordered = ([asset("regular",day.start),asset("starred",day.end.addingTimeInterval(-1),favorite:true)] as NSArray)
            .sortedArray(using:fetch.sortDescriptors!) as! [NSDictionary]
        precondition(ordered.first?["localIdentifier"] as? String == "starred")

        var auth = PHAuthorizationStatus.notDetermined, lookups = 0, cancellations = 0
        var requests: [String:(Data?) -> Void] = [:], replies: [[[String:String]]] = []
        let photos = PhotoThumbnails(authorization:{ auth },timeoutSeconds:1,load:{ id, finish in
            requests[id] = finish
            return { cancellations += 1 }
        })
        let candidates = ["A","B","C","D","E","F"].map { SameDayPhotoSuggestions.Candidate(id:$0,date:day.start) }
        let provider = SameDayPhotoSuggestions(find:{ interval, excluded in
            precondition(interval == day && excluded == ["B"])
            lookups += 1
            return candidates
        },visible:{ ids in ids.subtracting(["F"]) },thumbnails:photos)
        func request() { provider.request(day:"2026-03-08",excluding:["B"]) { replies.append($0) } }
        func waitFor(_ ready: () -> Bool) {
            let end = Date(timeIntervalSinceNow:3)
            while !ready() && Date() < end { RunLoop.main.run(until:Date(timeIntervalSinceNow:0.005)) }
            precondition(ready(),"Timed out waiting for fixture Photos callbacks")
        }
        request()
        precondition(replies == [[]] && lookups == 0 && requests.isEmpty,"An opt-in feature cannot prompt for Photos permission")
        auth = .limited
        request()
        waitFor { requests.count == 3 }
        precondition(Set(requests.keys) == ["A","C","D"])
        let stale = requests
        provider.cancel()
        stale.values.forEach { $0(Data([1])) }
        precondition(cancellations == 3 && replies == [[]])
        requests.removeAll()
        request()
        waitFor { requests.count == 3 }
        requests["D"]?(nil)   // Cloud-only or missing photos have no local preview.
        requests["C"]?(Data(repeating:0,count:96*1024+1))
        requests["A"]?(Data([1,2]))
        waitFor { requests["E"] != nil && requests["F"] != nil }
        requests["F"]?(Data([3])) // Removed from limited access before the result is delivered.
        requests["E"]?(Data([4]))
        waitFor { replies.count == 2 }
        let rows = replies[1]
        precondition(rows.map { $0["photoId"] } == ["A","E"] && rows[0]["thumbnail"] == Data([1,2]).base64EncodedString() &&
                     rows[0]["name"]?.hasPrefix("Photo · ") == true)
        requests.removeAll()
        request()
        waitFor { requests.count == 3 }
        auth = .denied
        for reply in Array(requests.values) { reply(Data([5])) }
        waitFor { replies.count == 3 }
        precondition(replies.last == [],"Permission revocation suppresses the whole batch")
    }

    @MainActor private static func checkGalleryRequests() {
        let id = "Gallery/L0/001", token = UUID(), bytes = Data([0x12,0x34])
        var permission = PHAuthorizationStatus.notDetermined
        var activeLoads: [(Data?) -> Void] = [], results: [Data?] = [], cancellations = 0
        let requests = PhotoThumbnails(authorization:{ permission },timeoutSeconds:0.03) { requested, reply in
            precondition(requested == id)
            activeLoads.append(reply)
            return { cancellations += 1 }
        }
        func request(allowed: Set<String> = [id]) {
            requests.request(id,token:token,allowed:allowed) { results.append($0) }
        }
        request()
        permission = .authorized
        request(allowed:[])
        precondition(results.count == 2 && results.allSatisfy { $0 == nil } && activeLoads.isEmpty)

        permission = .limited
        request()
        requests.cancelAll()
        precondition(cancellations == 1 && results.count == 3 && results[2] == nil)
        request()
        activeLoads[0](bytes)
        precondition(results.count == 3, "A late image from the canceled request must not complete a newer request with the same token")
        activeLoads[1](bytes)
        activeLoads[1](nil)
        precondition(results.count == 4 && results[3] == bytes)

        request()
        permission = .denied
        activeLoads[2](bytes)
        precondition(results.count == 5 && results[4] == nil, "Recheck Photos access before delivering image bytes")
        permission = .authorized
        request()
        let deadline = Date(timeIntervalSinceNow:2)
        while results.count == 5 && Date() < deadline { RunLoop.main.run(until:Date(timeIntervalSinceNow:0.01)) }
        precondition(results.count == 6 && results[5] == nil && cancellations == 2, "A gallery timeout must unblock the caller and cancel the loader")
        activeLoads[3](bytes)
        precondition(results.count == 6, "An iCloud response arriving after timeout cannot replace the current gallery photo")
    }

    @MainActor private static func checkGalleryJPEG(width: Int, height: Int, targetWidth: Int, targetHeight: Int) {
        let context = CGContext(data:nil,width:width,height:height,bitsPerComponent:8,bytesPerRow:width*4,
                                space:CGColorSpace(name:CGColorSpace.sRGB)!,bitmapInfo:CGImageAlphaInfo.noneSkipLast.rawValue)!
        context.setFillColor(red:1,green:0,blue:0,alpha:1)
        context.fill(CGRect(x:0,y:0,width:width,height:height))
        context.setFillColor(red:0,green:0,blue:1,alpha:1)
        context.fill(CGRect(x:width/2,y:0,width:width/2,height:height))
        let original = NSImage(cgImage:context.makeImage()!,size:.zero)
        let gridJPEG = photoJPEG(original,rendition:.grid)!
        let grid = NSBitmapImageRep(data:gridJPEG)!
        let side = min(768,width,height)
        precondition(gridJPEG.count <= 1024*1024 && grid.pixelsWide == side && grid.pixelsHigh == side,
                     "Grid previews should fill a Retina tile without upscaling small images")
        let gridLeft = grid.colorAt(x:side/4,y:side/2)!.usingColorSpace(.sRGB)!
        let gridRight = grid.colorAt(x:3*side/4,y:side/2)!.usingColorSpace(.sRGB)!
        precondition(gridLeft.redComponent > 0.9 && gridRight.blueComponent > 0.9,
                     "The grid should sample the center of wide photos")
        let jpeg = photoJPEG(original,rendition:.gallery)!
        precondition(jpeg.starts(with:[0xff,0xd8]) && jpeg.count <= 8*1024*1024)
        let decoded = NSBitmapImageRep(data:jpeg)!
        precondition(decoded.pixelsWide == targetWidth && decoded.pixelsHigh == targetHeight &&
                     decoded.pixelsWide*height == decoded.pixelsHigh*width, "Aspect fit must preserve the complete photo without upscaling")
        let left = decoded.colorAt(x:targetWidth/4,y:targetHeight/2)!.usingColorSpace(.sRGB)!
        let right = decoded.colorAt(x:3*targetWidth/4,y:targetHeight/2)!.usingColorSpace(.sRGB)!
        precondition(left.redComponent > 0.9 && left.blueComponent < 0.1 && right.blueComponent > 0.9 && right.redComponent < 0.1,
                     "The full-size gallery payload must decode with content from both sides of the photo")
    }
}
