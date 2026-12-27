import AppKit
import ImageIO
import UniformTypeIdentifiers

@MainActor
final class MediaFilePicker {
    private(set) var panel: NSOpenPanel?
    private var audioOnly = false

    // Creating the system file browser starts a view service. Preparation is triggered
    // by intent on a file button, never by opening a journal or starting to write.
    @discardableResult func prepare(audioOnly: Bool = false) -> NSOpenPanel {
        if let panel, self.audioOnly == audioOnly { return panel }
        let prepared = panel ?? NSOpenPanel()
        prepared.allowedContentTypes = audioOnly ? [.audio] : [.image, .movie, .audio]
        prepared.allowsMultipleSelection = !audioOnly
        self.audioOnly = audioOnly
        panel = prepared
        return prepared
    }

    func choose(in window: NSWindow, audioOnly: Bool = false, completion: @escaping ([URL]) -> Void) {
        let panel = prepare(audioOnly:audioOnly)
        panel.beginSheetModal(for: window) { result in completion(result == .OK ? panel.urls : []) }
    }

    func clear() { panel = nil }
}

enum EntryMedia {
    // A sketch is a single bounded PNG, written directly into the open
    // library. The Web view supplies neither a filename nor a destination.
    static func saveDrawing(_ png: String, to directory: URL) throws -> [String:String] {
        let prefix = "data:image/png;base64,"
        guard png.utf8.count <= 12 << 20, png.hasPrefix(prefix),
              let bytes = Data(base64Encoded:String(png.dropFirst(prefix.count))),
              let source = CGImageSourceCreateWithData(bytes as CFData,nil),
              CGImageSourceGetType(source) as String? == UTType.png.identifier,
              CGImageSourceGetCount(source) == 1,
              let props = CGImageSourceCopyPropertiesAtIndex(source,0,nil) as? [CFString:Any],
              let width = props[kCGImagePropertyPixelWidth] as? Int, (1...2048).contains(width),
              let height = props[kCGImagePropertyPixelHeight] as? Int, (1...2048).contains(height),
              CGImageSourceCreateImageAtIndex(source,0,nil) != nil,
              CGImageSourceGetStatusAtIndex(source,0) == .statusComplete else {
            throw CocoaError(.fileReadCorruptFile)
        }
        let file = UUID().uuidString + ".png"
        try bytes.write(to:directory.appendingPathComponent(file),options:.atomic)
        return ["type":"image", "name":"Drawing", "src":"../media/" + file]
    }

    static func copyFiles(_ urls: [URL], to directory: URL) throws -> [[String:String]] {
        let files = FileManager.default
        var items = [[String:String]]()
        var destinations = [URL]()
        do {
            for source in urls {
                guard source.isFileURL else { continue }
                let file = source.resolvingSymlinksInPath()
                let values = try file.resourceValues(forKeys: [.contentTypeKey, .isRegularFileKey])
                guard values.isRegularFile == true, let type = values.contentType else { continue }
                let kind: String
                if type.conforms(to: .image) { kind = "image" }
                else if type.conforms(to: .movie) { kind = "video" }
                else if type.conforms(to: .audio) { kind = "audio" }
                else { continue }
                let ext = type.preferredFilenameExtension ?? file.pathExtension
                let name = UUID().uuidString + (ext.isEmpty ? "" : "." + ext)
                let destination = directory.appendingPathComponent(name)
                destinations.append(destination)
                try files.copyItem(at: file, to: destination)
                items.append(["type":kind, "src":"../media/" + name, "name":source.lastPathComponent])
            }
            guard !items.isEmpty else {
                throw NSError(domain: "Virtue.Media", code: 1, userInfo: [NSLocalizedDescriptionKey:"Choose a photo, video, or audio file."])
            }
            return items
        } catch {
            for destination in destinations { try? files.removeItem(at: destination) }
            throw error
        }
    }

    static func photoIDs(in entries: [[String:Any]]) -> [String:Set<String>] {
        var result = [String:Set<String>]()
        for entry in entries {
            guard let entryID = entry["id"] as? String, let items = entry["attachments"] as? [[String:Any]] else { continue }
            for item in items {
                guard item["src"] == nil, let kind = item["type"] as? String, kind == "image" || kind == "video",
                      let id = item["photoId"] as? String, JournalLibrary.isValidPhotoID(id) else { continue }
                result[entryID, default: []].insert(id)
            }
        }
        return result
    }
}
