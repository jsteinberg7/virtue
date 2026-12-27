import Foundation

@main
struct MusicPrivacyCheck {
    @MainActor static func main() async throws {
        precondition(MusicCatalog.allowsSearchURL(URL(string:"https://itunes.apple.com/search")!))
        precondition(!MusicCatalog.allowsSearchURL(URL(string:"https://example.org/search")!))
        precondition(!MusicCatalog.allowsSearchURL(URL(string:"http://itunes.apple.com/search")!))
        let cdn = "https://audio-ssl.itunes.apple.com/itunes-assets/AudioPreview211/v4/ab/example.plus.aac.p.m4a"
        let catalog = try JSONSerialization.data(withJSONObject:["results":[
            ["trackId":123, "kind":"song", "trackName":"Synthetic song", "artistName":"Synthetic artist",
             "trackViewUrl":"https://music.apple.com/us/song/123", "previewUrl":cdn],
            ["trackId":456, "kind":"song", "trackName":"No sample", "artistName":"Synthetic artist",
             "trackViewUrl":"https://music.apple.com/us/song/456"]]])
        let rows = try MusicCatalog.searchResults(catalog, country:"US")
        let cached = try await MusicCatalog.preview(country:"us", id:"123")
        let matched = try MusicCatalog.lookupPreview(catalog, id:"123")
        let missing = try MusicCatalog.lookupPreview(catalog, id:"456")
        precondition(rows.count == 2 && cached?.absoluteString == cdn && matched == cached && missing == nil)
        precondition(rows.allSatisfy { $0["previewUrl"] == nil }, "Do not save preview URLs in journals")
        for bad in [cdn.replacingOccurrences(of:"https:",with:"http:"),
                    cdn.replacingOccurrences(of:"itunes.apple.com",with:"itunes.apple.com.example.org"),
                    cdn.replacingOccurrences(of:"audio-ssl.",with:"token@audio-ssl."),
                    cdn.replacingOccurrences(of:"/AudioPreview211/",with:"/Other/"),
                    cdn.replacingOccurrences(of:"/ab/",with:"/../"),
                    cdn.replacingOccurrences(of:".m4a",with:".html")] {
            precondition(MusicCatalog.previewURL(bad) == nil)
        }
        precondition(MusicCatalog.allowsPlayerFrame(URL(string:"https://open.spotify.com/embed/track/123")!))
        precondition(!MusicCatalog.allowsPlayerFrame(URL(string:"https://open.spotify.com/search")!))
        precondition(!MusicCatalog.allowsPlayerFrame(URL(string:"https://example.org/embed/track/123")!))
        for raw in ["https://amzn.to/song", "https://music.amazon.co.uk/albums/TEST",
                    "https://www.amazon.com/music/player/tracks/TEST", "https://spotify.link/track",
                    "https://open.spotify.com/track/123", "https://music.apple.com/us/song/123"] {
            precondition(MusicCatalog.allowsSongLink(URL(string:raw)!))
        }
        for raw in ["https://spotify.link/", "https://www.amazon.com/shop/item", "http://music.apple.com/us/song/123",
                    "https://open.spotify.com.example.org/track/123", "https://someone@open.spotify.com/track/123",
                    "https://open.spotify.com:999/track/123", "file:///music/test.mp3"] {
            precondition(!MusicCatalog.allowsSongLink(URL(string:raw)!))
        }
        print("PASS music search redirects and embedded playback origins")
    }
}
