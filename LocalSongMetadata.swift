import AVFoundation
import Foundation

enum LocalSongMetadata {
    static func read(_ url: URL, completion: @escaping ([String:String]) -> Void) {
        Task.detached(priority: .utility) {
            let tags = await readTags(from: url)
            await MainActor.run { completion(tags) }
        }
    }

    private static func readTags(from url: URL) async -> [String:String] {
        guard url.isFileURL, url.host().map({ $0.isEmpty || $0 == "localhost" }) ?? true,
              let file = try? FileManager.default.attributesOfItem(atPath: url.path),
              file[.type] as? FileAttributeType == .typeRegular,
              let size = file[.size] as? Int, (1...512 * 1_024 * 1_024).contains(size)
        else { return [:] }

        // A tagged container may reference additional media. Only inspect the selected file.
        let asset = AVURLAsset(url: url, options: [AVURLAssetReferenceRestrictionsKey: AVAssetReferenceRestrictions.forbidAll.rawValue])
        guard let tags = try? await asset.load(.metadata) else { return [:] }
        var result = [String:String]()
        for tag in tags.prefix(128) {
            switch tag.commonKey {
            case .commonKeyTitle, .commonKeyArtist:
                let key = tag.commonKey == .commonKeyTitle ? "title" : "artist"
                guard result[key] == nil, let value = try? await tag.load(.stringValue) else { continue }
                let singleLine = String(value.unicodeScalars.prefix(256)).components(separatedBy: .controlCharacters).joined(separator: " ")
                let text = singleLine.split(whereSeparator: \.isWhitespace).joined(separator: " ")
                if !text.isEmpty { result[key] = text }
            case .commonKeyArtwork where result["artwork"] == nil:
                if let data = try? await tag.load(.dataValue) {
                    result["artwork"] = SongMetadata.thumbnail(data)
                }
            default: break
            }
        }
        return result
    }
}
