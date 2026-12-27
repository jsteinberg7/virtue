import Foundation

@main
struct EntryMediaCheck {
    static func main() throws {
        let files = FileManager.default
        let scratch = files.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let media = scratch.appendingPathComponent("media")
        try files.createDirectory(at: media, withIntermediateDirectories: true)
        defer { try? files.removeItem(at: scratch) }
        let file = scratch.appendingPathComponent("original.png")
        let alias = scratch.appendingPathComponent("linked.png")
        let missing = scratch.appendingPathComponent("missing.jpg")
        let bytes = Data(base64Encoded: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=")!
        try bytes.write(to: file)
        try files.createSymbolicLink(at: alias, withDestinationURL: file)
        do {
            _ = try EntryMedia.copyFiles([alias, missing], to: media)
            fatalError("Missing file accepted")
        } catch {}
        let leftovers = try files.contentsOfDirectory(atPath: media.path)
        precondition(leftovers.isEmpty, "A failed batch left copied media behind")
        let items = try EntryMedia.copyFiles([alias, file], to: media)
        precondition(items.count == 2 && items[0]["src"] != items[1]["src"] && items[0]["name"] == "linked.png")
        for item in items {
            guard item["type"] == "image", let src = item["src"], src.hasPrefix("../media/") else { fatalError("Incorrect copied media") }
            let copy = media.appendingPathComponent(String(src.dropFirst("../media/".count)))
            let kind = try copy.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey])
            let copiedBytes = try Data(contentsOf: copy)
            precondition(kind.isRegularFile == true && kind.isSymbolicLink == false && copiedBytes == bytes)
        }

        let png = "data:image/png;base64," + bytes.base64EncodedString()
        let drawing = try EntryMedia.saveDrawing(png,to:media)
        let drawingURL = media.appendingPathComponent(String(drawing["src"]!.dropFirst("../media/".count)))
        let written = try Data(contentsOf:drawingURL)
        precondition(drawing["type"] == "image" && drawing["name"] == "Drawing" && written == bytes)
        for invalid in ["file:///tmp/other.png","data:image/png;base64,SGVsbG8=",String(png.prefix(50)),png + "!"] {
            do {
                _ = try EntryMedia.saveDrawing(invalid,to:media)
                fatalError("Invalid drawing accepted")
            } catch {}
        }
        let contents = try files.contentsOfDirectory(atPath:media.path)
        precondition(contents.count == 3)
        let entries: [[String:Any]] = [
            ["id":"first", "attachments":[["type":"image", "photoId":"selected/L0/001"],
                                          ["type":"audio", "photoId":"invalid-audio"],
                                          ["type":"image", "photoId":"mixed", "src":"../media/test.png"]]],
            ["id":"second", "attachments":items, "blocks":[["id":"art","type":"media","items":[drawing]]]], ["id":"legacy"]
        ]
        precondition(EntryMedia.photoIDs(in: entries) == ["first":Set(["selected/L0/001"])])
        let library = JournalLibrary(root:scratch)
        try library.load()
        let snapshot = String(decoding:try JSONSerialization.data(withJSONObject:entries),as:UTF8.self)
        let persisted = try library.writeEditorSnapshot(snapshot,for:"personal")
        precondition(EntryMedia.photoIDs(in:persisted) == EntryMedia.photoIDs(in:entries))
        for invalid in ["[", "{}", "[true]"] {
            do {
                try library.writeEditorSnapshot(invalid,for:"personal")
                fatalError("Malformed editor snapshot replaced the journal")
            } catch {}
        }
        let reopened = try library.read("personal") as! NSArray
        precondition(reopened.isEqual(to:entries))
        print("PASS media copy, failed-batch cleanup, and entry-scoped Photos references")
    }
}
