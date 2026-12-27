import Foundation
import VirtueCore

extension JournalLibrary {
    // Keep path resolution in the open, authenticated library. The editor can
    // supply a journal ID and JSON, never a path for the native writer.
    @discardableResult
    func writeEditorSnapshot(_ json: String, for id: String) throws -> [[String:Any]] {
        try EditorSnapshots.write(json, to:journalURL(for:id))
    }
}

enum EditorSnapshots {
    static func validReference(_ anchor: Any) -> Bool {
        guard let data = try? JSONSerialization.data(withJSONObject:["op":"validate", "anchor":anchor]) else { return false }
        return referenceRequest(data) == Data("true".utf8)
    }

    static func referenceRequest(_ data: Data) -> Data? {
        data.withUnsafeBytes { bytes in
            guard let result = virtue_reference_request(bytes.bindMemory(to:UInt8.self).baseAddress, bytes.count) else { return nil }
            defer { virtue_free_index(result) }
            return Data(bytes:result, count:strlen(result))
        }
    }

    // The byte span is borrowed only for the synchronous call. Rust persists
    // the original bytes and returns just the metadata needed by Photos.
    static func write(_ snapshot: String, to url: URL) throws -> [[String:Any]] {
        var json = snapshot
        var index: UnsafeMutablePointer<CChar>?
        let status = url.withUnsafeFileSystemRepresentation { path -> Int32 in
            guard let path else { return 3 }
            return json.withUTF8 { bytes in
                virtue_write_snapshot(bytes.baseAddress, bytes.count, path, strlen(path), &index)
            }
        }
        guard status == 0, let index else { throw CocoaError(.fileWriteUnknown) }
        defer { virtue_free_index(index) }
        let data = Data(bytesNoCopy:index, count:strlen(index), deallocator:.none)
        guard let rows = try JSONSerialization.jsonObject(with:data) as? [[String:Any]] else {
            throw CocoaError(.fileReadCorruptFile)
        }
        return rows
    }

    struct Index: Sendable {
        let photos: [String:Set<String>]
        var days = [String:String]()
        init(_ rows: [[String:Any]]) {
            photos = EntryMedia.photoIDs(in:rows)
            for row in rows {
                if let id = row["id"] as? String, let day = row["date"] as? String { days[id] = day }
            }
        }
    }
}

// Autosaves are ordered. A journal switch, explicit snapshot, agent edit or
// vault transition can synchronously drain the writer without a main-queue
// round trip. Only the latest revision may update the UI and photo index.
@MainActor final class EditorAutosave {
    private let queue = DispatchQueue(label:"com.local.virtue.editor-saves", qos:.userInitiated)
    private var pending: (() -> Void)?
    private var generation = 0
    private final class Job: @unchecked Sendable {
        // The only reader waits for the writer to leave the group.
        let group = DispatchGroup()
        var result: EditorSnapshots.Index?
    }

    func submit(_ json: String, to url: URL, completion: @escaping (EditorSnapshots.Index?) -> Void) {
        generation += 1
        let token = generation, job = Job()
        job.group.enter()
        pending = {
            job.group.wait()
            completion(job.result)
        }
        queue.async { [weak self] in
            job.result = try? autoreleasepool { try EditorSnapshots.Index(EditorSnapshots.write(json,to:url)) }
            job.group.leave()
            DispatchQueue.main.async {
                if self?.generation == token { self?.finish() }
            }
        }
    }

    func finish() {
        let apply = pending
        pending = nil
        apply?()
    }
}
