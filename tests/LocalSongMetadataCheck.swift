import Foundation

@main
struct LocalSongMetadataCheck {
    // A synthetic ID3v2.3 tag followed by silent, 128 kb/s MPEG-1 Layer III frames.
    private static func mp3(title: String?, artist: String?, image: Data?) -> Data {
        var tags = Data()
        func frame(_ identifier: String, _ value: Data) {
            tags.append(contentsOf: identifier.utf8)
            tags.append(contentsOf: [24,16,8,0].map { UInt8(truncatingIfNeeded: value.count >> $0) })
            tags.append(contentsOf: [0,0])
            tags.append(value)
        }
        if let title { frame("TIT2", Data([0]) + Data(title.utf8)) }
        if let artist { frame("TPE1", Data([0]) + Data(artist.utf8)) }
        if let image { frame("APIC", Data([0]) + Data("image/png".utf8) + Data([0,3,0]) + image) }
        var file = Data("ID3".utf8) + Data([3,0,0])
        file.append(contentsOf: [21,14,7,0].map { UInt8((tags.count >> $0) & 0x7f) })
        file.append(tags)
        for _ in 0..<12 {
            file.append(contentsOf: [0xff,0xfb,0x90,0x00])
            file.append(Data(repeating: 0, count: 413))
        }
        return file
    }

    private static func read(_ url: URL) async -> [String:String] {
        await withCheckedContinuation { continuation in
            LocalSongMetadata.read(url) { tags in
                MainActor.preconditionIsolated()
                continuation.resume(returning: tags)
            }
        }
    }

    static func main() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: directory) }
        let file = directory.appendingPathComponent("unrelated-file-name.mp3")
        let cover = Data(base64Encoded: "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAHUlEQVR4nGNQ9ogiCTGMaqCJhgmLAkhCoxpoogEAH3ojkHM4d/EAAAAASUVORK5CYII=")!
        try mp3(title: "  Moonrise  ", artist: "The Test Quartet", image: cover).write(to: file)
        let tags = await read(file)
        precondition(tags["title"] == "Moonrise" && tags["artist"] == "The Test Quartet", "Expected embedded track tags")
        guard let encoded = tags["artwork"], let jpeg = Data(base64Encoded: encoded) else { fatalError("Missing album artwork") }
        precondition(jpeg.starts(with: [0xff,0xd8,0xff]) && jpeg != cover, "Expected a local JPEG thumbnail")

        try mp3(title: String(repeating: "x", count: 700), artist: nil, image: Data([0])).write(to: file)
        let partial = await read(file)
        precondition(partial == ["title":String(repeating: "x", count: 256)], "Keep valid text even with an unreadable cover")
        try mp3(title: nil, artist: nil, image: nil).write(to: file)
        let untagged = await read(file)
        precondition(untagged.isEmpty)
        let remote = await read(URL(string: "https://example.invalid/audio.mp3")!)
        let networkFile = await read(URL(string: "file://example.invalid/recording.mp3")!)
        let missing = await read(directory.appendingPathComponent("missing.m4a"))
        precondition(remote.isEmpty && networkFile.isEmpty && missing.isEmpty)
        try mp3(title: "Large recording", artist: nil, image: nil).write(to: file)
        let sparse = try FileHandle(forWritingTo: file)
        try sparse.truncate(atOffset: 513 * 1_024 * 1_024)
        try sparse.close()
        let oversized = await read(file)
        precondition(oversized.isEmpty)
        print("PASS local audio tags, embedded cover, bounded partial metadata, and offline fallback")
    }
}
