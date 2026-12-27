import Foundation

@main struct EditorSnapshotsCheck {
    @MainActor static func main() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at:root,withIntermediateDirectories:true)
        defer { try? FileManager.default.removeItem(at:root) }
        let library = JournalLibrary(root:root)
        try library.load()
        let url = try library.journalURL(for:"personal")
        let queue = EditorAutosave()
        let snapshot = #"[{"id":"a","date":"2026-01-01","blocks":[{"text":"🌊 \" \n"}],"attachments":[{"type":"image","photoId":"asset/L0/001"}]}]"#
        var completions=0
        for n in 0..<20 {
            queue.submit("[{\"id\":\"\(n)\"}]",to:url) { _ in fatalError("Stale save completion") }
        }
        queue.submit(snapshot,to:url) { result in
            precondition(result?.days == ["a":"2026-01-01"])
            precondition(result?.photos == ["a":["asset/L0/001"]])
            completions += 1
        }
        queue.finish()
        let bytes = try Data(contentsOf:url)
        precondition(bytes == Data(snapshot.utf8) && completions == 1)
        // A failed write must not replace the last good snapshot.
        for invalid in ["[1]", "{}", "not JSON", "[{\"a\":\"\\uDEAD\"}]"] {
            queue.submit(invalid,to:url) { index in
                precondition(index == nil)
                completions += 1
            }
            queue.finish()
            let latest = try Data(contentsOf:url)
            precondition(bytes == latest)
        }
        await withCheckedContinuation { continuation in
            queue.submit(snapshot,to:root) { result in
                precondition(result == nil)
                continuation.resume()
            }
        }
        await withCheckedContinuation { continuation in
            queue.submit("[]",to:url) { result in
                precondition(result?.days.isEmpty == true)
                continuation.resume()
            }
        }
        queue.finish()
        let saved = try Data(contentsOf:url)
        precondition(saved == Data("[]".utf8) && completions == 5)
        print("PASS Rust snapshots, ordered save barrier, failure retention, retry and scoped Photos index")
    }
}
