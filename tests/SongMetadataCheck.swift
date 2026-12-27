import Foundation
import ImageIO

@main struct SongMetadataCheck {
    typealias Track = SongMetadata.Track

    static func main() async {
        if CommandLine.arguments.contains("--live") {
            let samples = [
                ("Amazon Music", "https://music.amazon.com/tracks/B073HN1Q35", "Clair de lune"),
                ("Spotify", "https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT", "Never Gonna Give You Up"),
                ("Apple Music", "https://music.apple.com/us/song/1446567594", "Never Gonna Give You Up")
            ]
            for (service, url, title) in samples {
                let result: [String: String] = await withCheckedContinuation { continuation in
                    SongMetadata.lookup(url: URL(string: url)!) { continuation.resume(returning: $0) }
                }
                let art = result["artwork"].flatMap { Data(base64Encoded: $0) }
                print("\(service): \(result["title"] ?? "missing title") / \(result["artist"] ?? "missing artist"); \(art?.count ?? 0) JPEG bytes")
                precondition(result["title"] == title && result["artist"]?.isEmpty == false && art?.starts(with: [0xff,0xd8]) == true)
            }
            return
        }
        func track(_ url: String) -> Track? { Track(URL(string: url)!) }
        let amazon = Track.amazon(market: "co.uk", asin: "B073HN1Q35")
        let apple = Track.apple(country: "us", id: "1446567594")
        let spotify = Track.spotify(id: "4cOdK2wGLETKBW3PvgPWqT")
        precondition(track("https://www.amazon.co.uk/music/player/albums/B000000001?trackAsin=b073hn1q35&tag=private") == amazon)
        precondition(amazon.metadataURL.absoluteString == "https://music.amazon.co.uk/embed/B073HN1Q35/")
        precondition(track("https://music.apple.com/us/album/slug/123?i=1446567594&tracking=private") == apple)
        precondition(track("https://open.spotify.com/intl-de/track/4cOdK2wGLETKBW3PvgPWqT?si=private") == spotify)
        for url in ["http://music.amazon.com/tracks/B073HN1Q35", "https://guest@music.amazon.com/tracks/B073HN1Q35",
                    "https://music.amazon.com:999/tracks/B073HN1Q35", "https://music.amazon.com.host.test/tracks/B073HN1Q35",
                    "https://music.amazon.com/albums/B000000001", "https://music.amazon.com/tracks/B073HN1Q35?trackAsin=bad",
                    "https://open.spotify.com/artist/4cOdK2wGLETKBW3PvgPWqT", "https://music.apple.com/us/album/title/123",
                    "https://a.co/d/test", "file:///private/test", "https://127.0.0.1/tracks/B073HN1Q35"] {
            precondition(track(url) == nil, url)
        }
        precondition(SongMetadata.shortShareURL(URL(string: "https://a.co/d/Test12?private=1")!)?.absoluteString == "https://a.co/d/Test12")
        precondition(SongMetadata.shortShareURL(URL(string: "https://a.co/redirect/to/other")!) == nil)
        let art = "https://m.media-amazon.com/images/I/cover._SY240_.jpg"
        let html = """
            <html><head><script>fake data</script></head><body>
            <img class="trackingPixel" src="https://other.test/pixel" alt="">
            <img alt="Cover Art" src="\(art)?tag=unused">
            <a aria-label="song, Sample">Sample &amp; Light</a>
            <a aria-label="artist, First Artist">First &amp; Second</a>
            <audio src="https://other.test/preview.mp3"></audio></body></html>
            """
        let metadata = SongMetadata.parse(Data(html.utf8), for: amazon)
        precondition(metadata?.title == "Sample & Light" && metadata?.artist == "First & Second" && metadata?.cover?.absoluteString == art)
        let unavailable = "<html><body><h1>Sign in</h1><img src='https://other.test/logo'></body></html>"
        precondition(SongMetadata.parse(Data(unavailable.utf8), for: amazon) == nil)
        precondition(SongMetadata.parse(Data(repeating: 0x20, count: 512 * 1024 + 1), for: apple) == nil)
        precondition(SongMetadata.parse(Data("<!DOCTYPE test [<!ENTITY txt 'test'>]>".utf8), for: spotify) == nil)
        for bad in ["https://other.test/images/I/a.jpg", "http://m.media-amazon.com/images/I/a.jpg",
                    "https://user@m.media-amazon.com/images/I/a.jpg", "https://m.media-amazon.com/track?id=123",
                    "https://m.media-amazon.com:301/images/I/a.jpg"] { precondition(amazon.artworkURL(bad) == nil) }
        let url = "https://i.scdn.co/image/ab67616d0000b273baf89eb11ec7c657805d2da0"
        let openGraph = """
            <html><head><meta property="og:type" content="music.song"><meta property="og:title" content="Moon">
            <meta property="music:musician_description" content="Cat"><meta property="og:image" content="\(url)">
            </head></html>
            """
        let s = SongMetadata.parse(Data(openGraph.utf8), for: spotify)
        precondition(s?.title == "Moon" && s?.artist == "Cat" && s?.cover?.absoluteString == url)
        let appleArt = "https://is1-ssl.mzstatic.com/image/thumb/Music/path/600x600.jpg"
        let applePage = """
            <html><head><meta property="og:type" content="music.song"><meta name="twitter:image" content="\(appleArt)">
            <script type="application/ld+json" id="schema:song">{"audio":{"name":"Road","byArtist":[{"name":"One"},{"name":"Two"}]}}</script>
            </head></html>
            """
        let a = SongMetadata.parse(Data(applePage.utf8), for: apple)
        precondition(a?.title == "Road" && a?.artist == "One, Two" && a?.cover?.absoluteString == appleArt)
        let pixels = CGContext(data: nil, width: 450, height: 300, bitsPerComponent: 8, bytesPerRow: 450 * 4,
                               space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
        let original = NSMutableData()
        let encoder = CGImageDestinationCreateWithData(original, "public.jpeg" as CFString, 1, nil)!
        CGImageDestinationAddImage(encoder, pixels.makeImage()!, [kCGImagePropertyExifDictionary: [kCGImagePropertyExifUserComment: "private camera note"]] as CFDictionary)
        precondition(CGImageDestinationFinalize(encoder))
        let base64 = SongMetadata.thumbnail(original as Data)!
        let bytes = Data(base64Encoded: base64)!
        precondition(bytes.count < 48 * 1024 && bytes.starts(with: [0xff,0xd8]))
        precondition(bytes.range(of: Data("private camera note".utf8)) == nil)
        let thumb = CGImageSourceCreateWithData(bytes as CFData, nil)!
        let properties = CGImageSourceCopyPropertiesAtIndex(thumb, 0, nil)! as! [CFString: Any]
        precondition(properties[kCGImagePropertyPixelWidth] as? Int == 192 && properties[kCGImagePropertyPixelHeight] as? Int == 128)
        precondition(SongMetadata.thumbnail(Data("bad".utf8)) == nil)
        precondition(SongMetadata.thumbnail(Data(repeating: 0, count: 8 * 1024 * 1024 + 1)) == nil)
        print("Song lookup fixtures passed (URLs, Amazon / Apple / Spotify credits, safe thumbnail encoding).")
    }
}
