import Foundation

@main struct SavedChatSearchCheck {
    static func main() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at:root) }
        let lib = JournalLibrary(root:root)
        try lib.load()
        let marked = #"[{"id":"entry","bookmarks":[{"id":"legacy","segments":[{"raw":"old note"}]},{"id":"question","kind":"revisit","note":"What next?","resolved":true,"segments":[{"raw":"later"}]}]}]"#
        try lib.writeEditorSnapshot(marked,for:"business")
        let savedPassages = try await JournalLibrary.savedBookmarkRows(in:lib.inactiveBookmarkFiles())
        precondition(savedPassages.count == 2 && savedPassages[0]["kind"] == nil)
        precondition(savedPassages[1]["kind"] == "revisit" && savedPassages[1]["note"] == "What next?" && savedPassages[1]["resolved"] == "true")
        let original = UUID().uuidString.lowercased(), current = UUID().uuidString.lowercased()
        func save(_ id: String, _ user: String, journal: String) throws {
            _ = try lib.saveConversation(["id":id,"title":"Workshop","input":"private unsent draft",
                "messages":[["role":"user","text":user],["role":"assistant","text":"Thursday."]]],in:journal)
        }
        try save(original,"The lantern workshop meets on Thursday.",journal:"personal")
        try save(current,"We mentioned the lantern here too.",journal:"personal")
        try save(original,"Other journal lantern text.",journal:"business")
        let results = try await lib.searchSavedChats(in:"personal",question:"What did we say about the lantern in our past chats?",excluding:current)
        precondition(results.count == 1 && results[0]["id"] == original)
        let excerpt = results[0]["excerpt"] ?? ""
        precondition(excerpt.contains("meets on Thursday") && !excerpt.contains("Other journal") && !excerpt.contains("unsent"))
        let missing = try await lib.searchSavedChats(in:"personal",question:"telescope",excluding:current)
        precondition(missing.isEmpty)
        let listing = try await JournalLibrary.readChatHistory(at:root,journal:"personal",thread:nil)
        let headers = listing["threads"] as! [[String:String]]
        precondition(Set(headers.compactMap { $0["id"] }) == [original,current] && listing["unreadable"] as? Int == 0)
        let loaded = try await JournalLibrary.readChatHistory(at:root,journal:"business",thread:original)
        let record = loaded["record"] as! [String:Any]
        precondition((record["messages"] as? [[String:String]])?.first?["text"] == "Other journal lantern text.")
        do {
            _ = try await Task {
                withUnsafeCurrentTask { $0?.cancel() }
                return try await JournalLibrary.readChatHistory(at:root,journal:"personal",thread:original)
            }.value
            fatalError("A canceled history request returned private chat data")
        } catch is CancellationError {}
        print("PASS saved-chat recall, scoped background listing and load, cancellation, draft privacy and missing topic")
    }
}
