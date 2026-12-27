import Foundation

enum MusicCatalog {
    private struct Response: Decodable {
        let results: [Track]
    }
    private struct Track: Decodable {
        let trackId: Int?
        let kind, trackName, artistName, collectionName, trackViewUrl, previewUrl: String?
    }
    private final class SearchRedirects: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                        newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
            completionHandler(request.url.map(MusicCatalog.allowsSearchURL) == true ? request : nil)
        }
    }
    static func allowsSearchURL(_ url: URL) -> Bool {
        url.scheme == "https" && url.host?.lowercased() == "itunes.apple.com" && url.user == nil && url.password == nil
            && (url.port == nil || url.port == 443)
    }
    static func previewURL(_ raw: String?) -> URL? {
        guard let raw, raw.utf8.count <= 2048, let url = URL(string: raw, encodingInvalidCharacters: false),
              let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              parts.scheme == "https", parts.host?.lowercased() == "audio-ssl.itunes.apple.com",
              parts.user == nil, parts.password == nil, parts.port == nil || parts.port == 443,
              parts.fragment == nil, parts.percentEncodedPath.range(
                of: #"^/itunes-assets/(?:AudioPreview|Music)[0-9]*/[A-Za-z0-9_./-]+\.(?:m4a|m4p|aac|mp3)\z"#,
                options: .regularExpression) != nil,
              !parts.percentEncodedPath.split(separator: "/").contains("..") else { return nil }
        return url
    }
    @MainActor private static var searchPreviews: [String: URL] = [:]
    @MainActor private static var searchExpiry = Date.distantPast
    @MainActor static func clearSearchPreviews() { searchPreviews.removeAll() }

    private static let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        return URLSession(configuration:config, delegate:SearchRedirects(), delegateQueue:nil)
    }()

    static func search(_ query: String) async throws -> [[String: String]] {
        let term = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard (2...200).contains(term.count) else { return [] }
        let country = Locale.current.region?.identifier ?? "US"
        var request = URLComponents(string: "https://itunes.apple.com/search")!
        request.queryItems = [
            URLQueryItem(name: "term", value: term),
            URLQueryItem(name: "country", value: country),
            URLQueryItem(name: "media", value: "music"),
            URLQueryItem(name: "entity", value: "song"),
            URLQueryItem(name: "limit", value: "12")
        ]
        let (data, response) = try await session.data(for: URLRequest(url: request.url!, timeoutInterval: 12))
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
        try Task.checkCancellation()
        return try await searchResults(data, country: country)
    }

    @MainActor static func searchResults(_ data: Data, country: String) throws -> [[String: String]] {
        try Task.checkCancellation()
        let tracks = try JSONDecoder().decode(Response.self, from: data).results
        searchPreviews.removeAll()
        searchExpiry = Date().addingTimeInterval(600)
        return tracks.compactMap { track in
            guard track.kind == "song", let id = track.trackId, let title = track.trackName,
                  let artist = track.artistName, let address = track.trackViewUrl,
                  let link = URL(string: address), link.scheme == "https", link.host == "music.apple.com" else { return nil }
            searchPreviews[country.lowercased() + "/" + String(id)] = previewURL(track.previewUrl)
            return ["trackId": String(id), "title": title, "artist": artist, "album": track.collectionName ?? "", "url": address]
        }
    }

    @MainActor static func preview(country: String, id: String) async throws -> URL? {
        guard country.range(of: #"^[a-zA-Z]{2}\z"#, options: .regularExpression) != nil,
              id.range(of: #"^[0-9]{1,20}\z"#, options: .regularExpression) != nil else { return nil }
        // Use a search hit on the first click. A later retry obtains a fresh CDN URL.
        if Date() < searchExpiry, let cached = searchPreviews.removeValue(forKey: country.lowercased() + "/" + id) { return cached }
        var lookup = URLComponents(string: "https://itunes.apple.com/lookup")!
        lookup.queryItems = [URLQueryItem(name: "id", value: id), URLQueryItem(name: "country", value: country),
                             URLQueryItem(name: "entity", value: "song")]
        let (data, response) = try await session.data(for: URLRequest(url: lookup.url!, timeoutInterval: 12))
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
        return try lookupPreview(data, id: id)
    }

    static func lookupPreview(_ data: Data, id: String) throws -> URL? {
        let results = try JSONDecoder().decode(Response.self, from: data).results
        let song = results.first { $0.kind == "song" && $0.trackId.map(String.init) == id }
        return previewURL(song?.previewUrl)
    }

    private static let amazonMarkets = ["com", "ca", "co.uk", "de", "fr", "it", "es", "co.jp", "com.au", "com.br", "com.mx", "in"]
    private static let amazonPlayerHosts = Set(amazonMarkets.map { "music.amazon." + $0 })
    private static let amazonRetailHosts = Set(amazonMarkets.flatMap { ["amazon." + $0, "www.amazon." + $0] })
    private static let shareHosts: Set<String> = ["open.spotify.com", "spotify.link", "spotify.app.link",
                                                  "music.apple.com", "geo.music.apple.com", "apple.co", "amzn.to", "a.co"]

    static func allowsSongLink(_ url: URL) -> Bool {
        guard url.scheme?.lowercased() == "https", url.user == nil, url.password == nil,
              url.port == nil || url.port == 443, let host = url.host?.lowercased(),
              !url.path.isEmpty, url.path != "/" else { return false }
        return shareHosts.contains(host) || amazonPlayerHosts.contains(host)
            || (amazonRetailHosts.contains(host) && url.path.hasPrefix("/music/player/"))
    }

    static func allowsPlayerFrame(_ url: URL) -> Bool {
        guard url.scheme == "https", url.user == nil, url.password == nil, url.port == nil || url.port == 443,
              let host = url.host?.lowercased() else { return false }
        if host == "embed.music.apple.com" { return true }
        return (host == "open.spotify.com" || amazonPlayerHosts.contains(host)) && url.path.hasPrefix("/embed/")
    }
}
