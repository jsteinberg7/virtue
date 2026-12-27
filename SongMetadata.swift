import Foundation
import ImageIO

enum SongMetadata {
    enum Track: Equatable {
        case amazon(market: String, asin: String)
        case spotify(id: String)
        case apple(country: String, id: String)

        var shareURL: URL {
            switch self {
            case let .amazon(market, asin): return URL(string: "https://music.amazon.\(market)/tracks/\(asin)")!
            case let .spotify(id): return URL(string: "https://open.spotify.com/track/\(id)")!
            case let .apple(country, id): return URL(string: "https://music.apple.com/\(country)/song/\(id)")!
            }
        }

        var metadataURL: URL {
            if case let .amazon(market, asin) = self {
                return URL(string: "https://music.amazon.\(market)/embed/\(asin)/")!
            }
            return shareURL
        }

        init?(_ url: URL) {
            guard url.absoluteString.utf8.count <= 2048, MusicCatalog.allowsSongLink(url),
                  let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
                  let host = parts.host?.lowercased() else { return nil }
            var path = parts.percentEncodedPath.split(separator: "/").map(String.init)
            func parameter(_ key: String) -> String? { parts.queryItems?.first { $0.name == key }?.value }
            if host == "open.spotify.com" {
                if path.first?.matches(#"^intl-[a-z-]{2,12}\z"#) == true { path.removeFirst() }
                if path.first == "embed" { path.removeFirst() }
                guard path.count == 2, path[0] == "track", path[1].matches(#"^[a-zA-Z0-9]{22}\z"#) else { return nil }
                self = .spotify(id: path[1])
            } else if host == "music.apple.com" || host == "geo.music.apple.com" {
                guard (3...4).contains(path.count), path[0].matches(#"^[a-z]{2}\z"#),
                      let last = path.last, last.matches(#"^[0-9]{1,20}\z"#) else { return nil }
                let id = path[1] == "song" ? last : parameter("i")
                guard ["song", "album"].contains(path[1]), let id, id.matches(#"^[0-9]{1,20}\z"#) else { return nil }
                self = .apple(country: path[0], id: id)
            } else {
                guard let range = host.range(of: "amazon."), ["", "music.", "www."].contains(String(host[..<range.lowerBound])) else { return nil }
                if path.starts(with: ["music", "player"]) { path.removeFirst(2) }
                guard path.count == 2, ["album","albums","track","tracks","song","songs","embed"].contains(path[0]),
                      path[1].matches(#"^[a-zA-Z0-9]{10}\z"#) else { return nil }
                let id = parameter("trackAsin") ?? (path[0].hasPrefix("album") ? nil : path[1])
                guard let id, id.matches(#"^[a-zA-Z0-9]{10}\z"#) else { return nil }
                self = .amazon(market: String(host[range.upperBound...]), asin: id.uppercased())
            }
        }

        func artworkURL(_ value: String) -> URL? {
            guard value.utf8.count <= 2048, let url = URL(string: value),
                  var parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
                  parts.scheme == "https", parts.user == nil, parts.password == nil, parts.port == nil || parts.port == 443,
                  let host = parts.host?.lowercased() else { return nil }
            switch self {
            case .amazon:
                guard ["m.media-amazon.com", "images-na.ssl-images-amazon.com", "images-eu.ssl-images-amazon.com"].contains(host),
                      parts.percentEncodedPath.matches(#"^/images/I/[A-Za-z0-9+%._-]+\.(?:jpg|jpeg|png|webp)\z"#) else { return nil }
            case .spotify:
                guard host == "i.scdn.co", parts.percentEncodedPath.matches(#"^/image/[a-fA-F0-9]{40,64}\z"#) else { return nil }
            case .apple:
                guard host.matches(#"^is[0-9]{1,2}-ssl\.mzstatic\.com\z"#), parts.percentEncodedPath.hasPrefix("/image/thumb/") else { return nil }
            }
            parts.query = nil
            parts.fragment = nil
            return parts.url
        }
    }

    private final class NoRedirects: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                        newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
            completionHandler(nil)
        }
    }

    private static let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.httpCookieStorage = nil
        config.urlCache = nil
        config.urlCredentialStorage = nil
        config.timeoutIntervalForResource = 12
        return URLSession(configuration: config, delegate: NoRedirects(), delegateQueue: nil)
    }()

    // Only resolve documented share hosts and simple share tokens. A redirect can initiate a
    // metadata request only after Track validates it and rebuilds a fresh provider URL.
    static func shortShareURL(_ url: URL) -> URL? {
        guard url.absoluteString.utf8.count <= 2048, MusicCatalog.allowsSongLink(url),
              var parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              let host = parts.host?.lowercased(),
              ["a.co", "amzn.to", "apple.co", "spotify.link", "spotify.app.link"].contains(host),
              parts.percentEncodedPath.matches(#"^/(?:d/)?[A-Za-z0-9_-]{1,96}/?\z"#) else { return nil }
        parts.query = nil
        parts.fragment = nil
        return parts.url
    }

    static func resolve(_ url: URL) async -> Track? {
        if let track = Track(url) { return track }
        guard let short = shortShareURL(url) else { return nil }
        var request = URLRequest(url: short, timeoutInterval: 6)
        request.httpMethod = "HEAD"
        guard let (_, response) = try? await session.data(for: request),
              let redirect = response as? HTTPURLResponse, (300..<400).contains(redirect.statusCode),
              let location = redirect.value(forHTTPHeaderField: "Location"), let target = URL(string: location) else { return nil }
        return Track(target)
    }

    private static func download(_ url: URL, accept: String, limit: Int, appleRedirect: Track? = nil) async throws -> Data {
        var request = URLRequest(url: url, timeoutInterval: 8)
        request.setValue(accept, forHTTPHeaderField: "Accept")
        request.setValue("en-US,en;q=0.8", forHTTPHeaderField: "Accept-Language")
        let (stream, response) = try await session.bytes(for: request)
        defer { stream.task.cancel() }
        guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        // Apple redirects /song/ID to /song/slug/ID. Follow only the same track, once.
        if let original = appleRedirect, case .apple = original, (300..<400).contains(http.statusCode),
           let location = http.value(forHTTPHeaderField: "Location"),
           let redirect = URL(string: location, relativeTo: url)?.absoluteURL,
           redirect.host == "music.apple.com", Track(redirect) == original,
           var clean = URLComponents(url: redirect, resolvingAgainstBaseURL: false) {
            clean.query = nil
            clean.fragment = nil
            if let target = clean.url { return try await download(target, accept: accept, limit: limit) }
        }
        guard http.statusCode == 200, response.expectedContentLength <= limit else { throw URLError(.badServerResponse) }
        let mime = (response.mimeType ?? "").lowercased()
        guard accept == "text/html" ? mime == "text/html" : mime.hasPrefix("image/") else { throw URLError(.cannotDecodeContentData) }
        var data = Data()
        for try await byte in stream {
            guard data.count < limit else { throw URLError(.dataLengthExceedsMaximum) }
            data.append(byte)
        }
        return data
    }

    struct Details {
        var title: String?
        var artist: String?
        var cover: URL?
    }

    static func parse(_ data: Data, for track: Track) -> Details? {
        guard data.count <= 512 * 1024, let html = String(data: data, encoding: .utf8),
              html.range(of: "<!ENTITY", options: .caseInsensitive) == nil,
              let doc = try? XMLDocument(xmlString: html, options: [.documentTidyHTML, .nodeLoadExternalEntitiesNever]) else { return nil }
        func values(_ path: String) -> [String] {
            ((try? doc.nodes(forXPath: path)) ?? []).compactMap { $0.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines) }
                .filter { !$0.isEmpty }
        }
        func meta(_ property: String) -> String? { values("//meta[@property='\(property)' or @name='\(property)']/@content").first }
        var details = Details()
        switch track {
        case .amazon:
            details.title = values("//a[starts-with(@aria-label,'song, ')]").first
            details.artist = values("//a[starts-with(@aria-label,'artist, ')]").first
            details.cover = values("//img[@alt='Cover Art' or @aria-label='Cover Art']/@src").first.flatMap(track.artworkURL)
        case .spotify:
            guard meta("og:type") == "music.song" else { return nil }
            details.title = meta("og:title")
            details.artist = meta("music:musician_description")
            details.cover = meta("og:image").flatMap(track.artworkURL)
        case .apple:
            guard meta("og:type") == "music.song" else { return nil }
            if let json = values("//script[@type='application/ld+json' and @id='schema:song']").first,
               let composition = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any] {
                let recording = (composition["audio"] as? [String: Any]) ?? composition
                details.title = recording["name"] as? String
                if let artists = recording["byArtist"] as? [[String: Any]] {
                    details.artist = artists.compactMap { $0["name"] as? String }.joined(separator: ", ")
                }
            }
            details.title = details.title ?? meta("og:title")
            details.cover = (meta("twitter:image") ?? meta("og:image")).flatMap(track.artworkURL)
        }
        func credit(_ value: String?) -> String? {
            guard let value else { return nil }
            let trimmed = String(value.unicodeScalars.filter { !CharacterSet.controlCharacters.contains($0) })
                .trimmingCharacters(in: .whitespacesAndNewlines)
            return trimmed.isEmpty ? nil : String(trimmed.prefix(240))
        }
        details.title = credit(details.title)
        details.artist = credit(details.artist)
        return details.title == nil ? nil : details
    }

    static func thumbnail(_ data: Data) -> String? {
        guard !data.isEmpty, data.count <= 8 * 1024 * 1024,
              let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
              let type = CGImageSourceGetType(source) as String?,
              ["public.jpeg","public.png","public.heic","public.heif","org.webmproject.webp","com.compuserve.gif"].contains(type),
              let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = properties[kCGImagePropertyPixelWidth] as? Int,
              let height = properties[kCGImagePropertyPixelHeight] as? Int,
              (1...16384).contains(width), (1...16384).contains(height), width * height <= 32_000_000 else { return nil }
        let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true,
                                        kCGImageSourceCreateThumbnailWithTransform: true,
                                        kCGImageSourceThumbnailMaxPixelSize: 192]
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
        let bytes = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(bytes, "public.jpeg" as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: 0.76] as CFDictionary)
        guard CGImageDestinationFinalize(destination), bytes.length <= 48 * 1024 else { return nil }
        return (bytes as Data).base64EncodedString()
    }

    @discardableResult
    static func lookup(url: URL, completion: @escaping @MainActor ([String: String]) -> Void) -> Task<Void, Never> {
        let fetch = Task.detached(priority: .utility) {
            var result: [String: String] = [:]
            if let track = await resolve(url),
               let html = try? await download(track.metadataURL, accept: "text/html", limit: 512 * 1024, appleRedirect: track),
               let details = parse(html, for: track) {
                result["title"] = details.title
                result["artist"] = details.artist
                if shortShareURL(url) != nil { result["playerUrl"] = track.shareURL.absoluteString }
                if !Task.isCancelled, let cover = details.cover,
                   let bytes = try? await download(cover, accept: "image/*", limit: 4 * 1024 * 1024) {
                    result["artwork"] = thumbnail(bytes)
                }
            }
            return result
        }
        // Share resolution, redirects, and artwork share one deadline. Keep any credits
        // already read when the image request expires.
        return Task {
            let deadline = Task {
                try await Task.sleep(nanoseconds: 9_000_000_000)
                fetch.cancel()
            }
            let result = await withTaskCancellationHandler(operation: { await fetch.value }, onCancel: { fetch.cancel() })
            deadline.cancel()
            await MainActor.run { completion(result) }
        }
    }
}

private extension String {
    func matches(_ pattern: String) -> Bool { range(of: pattern, options: .regularExpression) != nil }
}
