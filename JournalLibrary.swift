import Foundation
import Darwin

final class JournalLibrary {
    struct Journal: Codable {
        let id: String
        var name: String
        var archived: Bool?
        var deleting: Bool?
        var isArchived: Bool { archived == true }
        var fields: [String:Any] {
            var row: [String:Any] = ["id":id, "name":name]
            if deleting == true { row["deleting"] = true }
            return row
        }
    }
    private struct Index: Codable {
        var journals = [Journal(id: "personal", name: "Personal"), Journal(id: "business", name: "Business")]
        var currentId = "personal"
    }
    let root: URL
    private var index: Index
    private var manifest: URL { root.appendingPathComponent("journals.json") }
    private var folder: URL { root.appendingPathComponent("Journals", isDirectory: true) }
    var activeID: String { index.currentId }
    var journalsForBackup: [Journal] { index.journals.filter { $0.deleting != true } }
    var catalog: [String: Any] {
        ["currentId":activeID,
         "journals":index.journals.filter { !$0.isArchived }.map(\.fields),
         "archivedJournals":index.journals.filter(\.isArchived).map(\.fields)]
    }
    init(root: URL, firstRun: Bool = false) {
        self.root = root
        index = firstRun ? Index(journals:[], currentId:"") : Index()
    }

    static func needsFirstJournal(at root: URL) -> Bool {
        isFirstJournalRoot(root, importing:false)
    }

    private static func isFirstJournalRoot(_ root: URL, importing: Bool) -> Bool {
        var info = stat()
        guard lstat(root.path,&info) == 0 else { return errno == ENOENT }
        let files = FileManager.default
        guard info.st_mode & S_IFMT == S_IFDIR,
              let names = try? files.contentsOfDirectory(atPath:root.path) else { return false }
        for name in names {
            let path = root.appendingPathComponent(name).path
            guard lstat(path,&info) == 0, info.st_mode & S_IFMT == S_IFDIR else { return false }
            // A first import stages its conversion and copies attachments before publishing.
            if importing && (name == "media" || name.hasPrefix("VirtueImport-")) { continue }
            guard name == "Journals" || name == "media",
                  (try? files.contentsOfDirectory(atPath:path).isEmpty) == true else { return false }
        }
        return true
    }

    func prepareFirstJournal() throws {
        guard index.journals.isEmpty, Self.needsFirstJournal(at:root) else {
            throw Self.issue("The library changed. Reopen Virtue before creating a journal.")
        }
        for directory in [root, folder, root.appendingPathComponent("media")] {
            try FileManager.default.createDirectory(at:directory, withIntermediateDirectories:true, attributes:[.posixPermissions:0o700])
        }
    }

    static func isValidPhotoID(_ id: String) -> Bool {
        !id.isEmpty && id.utf8.count <= 1024 && id.rangeOfCharacter(from: .controlCharacters) == nil
    }

    private static func issue(_ description: String) -> NSError {
        NSError(domain:"Virtue.Journals", code:1, userInfo:[NSLocalizedDescriptionKey:description])
    }
    private func persist(_ updated: Index) throws {
        let data = try JSONEncoder().encode(updated)
        if index.journals.isEmpty {
            // Publish a complete catalog without replacing one created during setup.
            let staged = root.appendingPathComponent(".journals-" + UUID().uuidString)
            try data.write(to:staged, options:.withoutOverwriting)
            if renamex_np(staged.path,manifest.path,UInt32(RENAME_EXCL)) != 0 {
                let error = POSIXError(POSIXErrorCode(rawValue:errno) ?? .EIO)
                try? FileManager.default.removeItem(at:staged)
                throw error
            }
        } else {
            try data.write(to:manifest, options:.atomic)
        }
        index = updated
    }
    func load() throws {
        if index.journals.isEmpty { try prepareFirstJournal(); return }
        try FileManager.default.createDirectory(at:folder, withIntermediateDirectories:true, attributes:[.posixPermissions:0o700])
        if !FileManager.default.fileExists(atPath:manifest.path) { try persist(Index()); return }
        try loadExisting()
    }
    func loadExisting() throws {
        let stored = try JSONDecoder().decode(Index.self, from:Data(contentsOf:manifest))
        let ids = stored.journals.map(\.id)
        guard Set(ids.map { $0.lowercased() }).count == ids.count,
              ids.contains("personal") || !FileManager.default.fileExists(atPath:root.appendingPathComponent("entries.json").path),
              stored.journals.allSatisfy({ $0.deleting != true || $0.isArchived }),
              stored.journals.contains(where: { $0.id == stored.currentId && !$0.isArchived }),
              ids.allSatisfy({ $0 == "personal" || $0 == "business" || UUID(uuidString:$0) != nil }) else {
            throw Self.issue("Virtue could not read the journal list.")
        }
        index = stored
    }
    func journalURL(for id: String) throws -> URL {
        guard index.journals.contains(where: { $0.id == id }) else { throw Self.issue("This journal isn’t available.") }
        return id == "personal" ? root.appendingPathComponent("entries.json") : folder.appendingPathComponent(id + ".json")
    }
    private static func readEntries(at url: URL) throws -> [[String:Any]]? {
        guard FileManager.default.fileExists(atPath:url.path) else { return nil }
        guard let entries = try JSONSerialization.jsonObject(with:Data(contentsOf:url)) as? [[String:Any]] else {
            throw issue("This journal’s entries could not be read.")
        }
        return entries
    }
    func read(_ id: String) throws -> Any {
        if let entries = try Self.readEntries(at: journalURL(for:id)) { return entries }
        if id == "personal" { return NSNull() }
        return [[String:Any]]()
    }

    struct BookmarkReference {
        let entryID, bookmarkID: String
    }
    struct BookmarkFile {
        let journalID, journalName: String
        let url: URL
    }
    func inactiveBookmarkFiles() throws -> [BookmarkFile] {
        try index.journals.filter { !$0.isArchived && $0.id != activeID }.map {
            BookmarkFile(journalID:$0.id, journalName:$0.name, url:try journalURL(for:$0.id))
        }
    }
    private static func excerpt(of mark: [String:Any]) -> String? {
        guard let segments = mark["segments"] as? [[String:Any]] else { return nil }
        let text = segments.compactMap { $0["raw"] as? String }.joined(separator:" ")
        return text.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty ? nil : text
    }
    static func savedBookmarkRows(in files: [BookmarkFile]) async throws -> [[String:String]] {
        var rows: [[String:String]] = []
        for file in files {
            try Task.checkCancellation()
            for entry in try readEntries(at: file.url) ?? [] {
                try Task.checkCancellation()
                guard let entryID = entry["id"] as? String, !entryID.isEmpty,
                      let marks = entry["bookmarks"] as? [[String:Any]] else { continue }
                for mark in marks {
                    guard let markID = mark["id"] as? String, !markID.isEmpty, let text = excerpt(of:mark) else { continue }
                    var row = ["journalId":file.journalID, "journalName":file.journalName, "entryId":entryID,
                               "title":entry["title"] as? String ?? "", "date":entry["date"] as? String ?? "",
                               "bookmarkId":markID, "excerpt":text]
                    if mark["kind"] as? String == "revisit" {
                        row["kind"] = "revisit"
                        row["note"] = mark["note"] as? String ?? ""
                        row["resolved"] = mark["resolved"] as? Bool == true ? "true" : "false"
                    }
                    rows.append(row)
                }
            }
        }
        try Task.checkCancellation()
        return rows
    }

    func select(_ id: String, bookmark: BookmarkReference? = nil) throws {
        guard index.journals.contains(where: { $0.id == id && !$0.isArchived }) else {
            throw Self.issue("This journal isn’t available.")
        }
        let contents = try read(id)
        if let bookmark {
            let entry = (contents as? [[String:Any]])?.first { $0["id"] as? String == bookmark.entryID }
            let marks = entry?["bookmarks"] as? [[String:Any]] ?? []
            guard marks.contains(where: { $0["id"] as? String == bookmark.bookmarkID && Self.excerpt(of:$0) != nil }) else {
                throw Self.issue("That bookmark is no longer available.")
            }
        }
        var updated = index
        updated.currentId = id
        try persist(updated)
    }

    // Keep the entries, media and chats in place. Publish the replacement selection
    // and the visibility change together so an interrupted archive cannot orphan either.
    func archive(_ id: String) throws {
        var updated = index
        guard let position = updated.journals.firstIndex(where: { $0.id == id && !$0.isArchived }) else {
            throw Self.issue("This journal isn’t available.")
        }
        if activeID == id {
            guard let next = updated.journals.dropFirst(position + 1).first(where: { !$0.isArchived })
                    ?? updated.journals.prefix(position).last(where: { !$0.isArchived }) else {
                throw Self.issue("Keep at least one journal open.")
            }
            _ = try read(next.id)
            updated.currentId = next.id
        }
        updated.journals[position].archived = true
        try persist(updated)
    }

    func unarchive(_ id: String) throws {
        var updated = index
        guard let position = updated.journals.firstIndex(where: { $0.id == id && $0.isArchived }) else {
            throw Self.issue("This journal isn’t archived.")
        }
        guard updated.journals[position].deleting != true else {
            throw Self.issue("Deletion was interrupted. Retry deletion to finish removing this journal.")
        }
        updated.journals[position].archived = nil
        try persist(updated)
    }

    // Decode only attachment paths, skipping text and writing-time runs in large imports.
    private struct MediaReferences: Decodable {
        struct Item: Decodable { let src: String? }
        struct Block: Decodable { let items: [Item]?; let preview: String? }
        let attachments: [Item]?
        let blocks: [Block]?
    }

    private func checkedItem(_ url: URL, kind: FileAttributeType) throws -> Bool {
        do {
            let attributes = try FileManager.default.attributesOfItem(atPath:url.path)
            guard attributes[.type] as? FileAttributeType == kind else {
                throw Self.issue("Unexpected file in the library. No files were removed.")
            }
            return true
        } catch let error as NSError where error.domain == NSCocoaErrorDomain && error.code == NSFileReadNoSuchFileError {
            return false
        }
    }

    private func mediaNames(in id: String) throws -> Set<String> {
        let file = try journalURL(for:id)
        guard try checkedItem(file, kind:.typeRegular) else { return [] }
        var names = Set<String>()
        func add(_ src: String?) throws {
            guard let src, src.hasPrefix("../media/") else { return }
            let name = String(src.dropFirst("../media/".count))
            guard !name.isEmpty, !name.hasPrefix("."), !name.contains("/"), !name.utf8.contains(0) else {
                throw Self.issue("A journal attachment has an invalid path.")
            }
            names.insert(name)
        }
        let entries = try JSONDecoder().decode([MediaReferences].self, from:Data(contentsOf:file))
        for entry in entries {
            for item in entry.attachments ?? [] { try add(item.src) }
            for block in entry.blocks ?? [] {
                try add(block.preview)
                for item in block.items ?? [] { try add(item.src) }
            }
        }
        return names
    }

    func deleteArchived(_ id: String, confirmedName: String) throws {
        guard let position = index.journals.firstIndex(where: { $0.id == id && $0.isArchived && $0.name == confirmedName }),
              id != activeID else { throw Self.issue("Only the confirmed archived journal can be deleted.") }
        let files = FileManager.default
        _ = try checkedItem(folder, kind:.typeDirectory)
        let entries = try journalURL(for:id)
        let chats = try conversationDirectory(for:id, create:false)
        let media = root.appendingPathComponent("media",isDirectory:true)
        var targets = try conversationFiles(in:id)
        targets.append(ideaFile(id))
        targets.append(root.appendingPathComponent(".virtue-ideas-\(id).key"))
        var unique = try mediaNames(in:id)
        if !unique.isEmpty, try checkedItem(media,kind:.typeDirectory) {
            // Retain shared copies even when another journal is archived or uses different filename casing.
            var shared = Set<String>()
            for row in index.journals where row.id != id {
                shared.formUnion(try mediaNames(in:row.id).map { $0.lowercased() })
            }
            unique = unique.filter { !shared.contains($0.lowercased()) }
            targets += unique.map { media.appendingPathComponent($0) }
        }
        // Remove the entry file last. If interrupted, it still lists any media left to remove.
        targets.append(entries)
        targets = try targets.filter { try checkedItem($0,kind:.typeRegular) }
        var updated = index
        updated.journals[position].deleting = true
        try persist(updated)
        do {
            for file in targets {
                do { try files.removeItem(at:file) }
                catch let error as NSError where error.domain == NSCocoaErrorDomain && error.code == NSFileNoSuchFileError { continue }
            }
            _ = rmdir(chats.path) // Never recursively remove unrelated files.
            updated.journals.remove(at:position)
            try persist(updated)
        } catch {
            throw Self.issue("Deletion was interrupted. Retry deletion in Manage journals to finish removing the files.")
        }
    }

    func validatedName(_ name: String, excluding id: String? = nil) throws -> String {
        let name = name.trimmingCharacters(in:.whitespacesAndNewlines)
        guard !name.isEmpty, name.count <= 80, name.rangeOfCharacter(from:CharacterSet.controlCharacters.union(.newlines)) == nil else {
            throw Self.issue("Use a journal name between 1 and 80 characters on one line.")
        }
        if let existing = index.journals.first(where: { $0.id != id && $0.name.caseInsensitiveCompare(name) == .orderedSame }) {
            if existing.isArchived { throw Self.issue("A journal with that name is archived. Restore it or choose a different name.") }
            throw Self.issue("There’s already a journal with that name.")
        }
        return name
    }

    func rename(_ id: String, to name: String) throws {
        var updated = index
        guard let position = updated.journals.firstIndex(where: { $0.id == id && $0.deleting != true }) else {
            throw Self.issue("This journal isn’t available.")
        }
        updated.journals[position].name = try validatedName(name, excluding:id)
        try persist(updated)
    }

    func suggestedImportName(_ filename: String) -> String {
        let cleaned = filename.components(separatedBy:CharacterSet.controlCharacters.union(.newlines))
            .joined(separator:" ").trimmingCharacters(in:.whitespacesAndNewlines)
        let base = String((cleaned.isEmpty ? "Imported journal" : cleaned).prefix(80))
        var name = base, number = 2
        while index.journals.contains(where: { $0.name.caseInsensitiveCompare(name) == .orderedSame }) {
            let suffix = " (\(number))"
            name = String(base.prefix(80 - suffix.count)) + suffix
            number += 1
        }
        return name
    }

    func create(_ name: String, initialEntries: Data? = nil) throws {
        let name = try validatedName(name)
        if index.journals.isEmpty && !Self.isFirstJournalRoot(root, importing:initialEntries != nil) {
            throw Self.issue("The library changed. Reopen Virtue before creating a journal.")
        }
        let new = Journal(id:UUID().uuidString.lowercased(), name:name)
        var updated = index
        updated.journals.append(new)
        updated.currentId = new.id
        let file = folder.appendingPathComponent(new.id + ".json")
        // A new import is only visible after its attachments and entry file are in place.
        try initialEntries?.write(to:file,options:.withoutOverwriting)
        do { try persist(updated) }
        catch {
            if initialEntries != nil { try? FileManager.default.removeItem(at:file) }
            throw error
        }
    }

    // Publish the catalog last. A failed restore cannot replace an existing journal.
    func addRecovered(_ journals: [(name:String, entries:[[String:Any]], conversations:[URL], ideas:[Idea])],
                      archivedIndices: Set<Int> = []) throws {
        guard let firstVisible = journals.indices.first(where: { !archivedIndices.contains($0) }) else {
            throw Self.issue("This backup contains no visible journals.")
        }
        var updated = index
        var copied: [URL] = []
        do {
            for (i, recovered) in journals.enumerated() {
                let base = String(recovered.name.prefix(60)) + " (restored)"
                var name = base, suffix = 2
                while updated.journals.contains(where: { $0.name.caseInsensitiveCompare(name) == .orderedSame }) {
                    name = base + " " + String(suffix)
                    suffix += 1
                }
                let journal = Journal(id: UUID().uuidString.lowercased(), name: name, archived: archivedIndices.contains(i) ? true : nil)
                let url = folder.appendingPathComponent(journal.id + ".json")
                try JSONSerialization.data(withJSONObject: recovered.entries).write(to: url, options: .withoutOverwriting)
                copied.append(url)
                if !recovered.ideas.isEmpty {
                    try Self.validateIdeas(recovered.ideas)
                    let file = ideaFile(journal.id)
                    try JSONEncoder().encode(recovered.ideas).write(to:file, options:.withoutOverwriting)
                    copied.append(file)
                }
                if !recovered.conversations.isEmpty {
                    let folder = try conversationDirectory(for:journal.id, create:true)
                    copied.append(folder)
                    for file in recovered.conversations {
                        let thread = try Self.conversationID(file.deletingPathExtension().lastPathComponent)
                        try Self.verifyConversation(at:file,id:thread)
                        try FileManager.default.copyItem(at:file, to:folder.appendingPathComponent(thread + ".chat"))
                    }
                }
                updated.journals.append(journal)
                if i == firstVisible { updated.currentId = journal.id }
            }
            try persist(updated)
        } catch {
            for file in copied { try? FileManager.default.removeItem(at: file) }
            throw error
        }
    }
}

extension JournalLibrary {
    struct Idea: Codable {
        let id, text, createdAt: String
        var archived = false

        var fields: [String:Any] {
            ["id":id, "text":text, "createdAt":createdAt, "archived":archived]
        }
        var valid: Bool {
            guard UUID(uuidString:id)?.uuidString.lowercased() == id,
                  (1...4000).contains(text.utf16.count), !text.utf8.contains(0),
                  text == text.trimmingCharacters(in:.whitespacesAndNewlines),
                  createdAt.utf8.count <= 40,
                  createdAt.range(of:#"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)\z"#, options:.regularExpression) != nil
            else { return false }
            let format = Date.ISO8601FormatStyle(includingFractionalSeconds:createdAt.contains("."))
            // The ISO parser normalizes impossible dates such as February 31.
            // Round-trip the wall time independently of its offset and subseconds.
            let wallTime = String(createdAt.prefix(19)) + "Z"
            return (try? format.parse(createdAt)) != nil &&
                (try? Date(wallTime, strategy:.iso8601).ISO8601Format()) == wallTime
        }
    }

    private static func validateIdeas(_ ideas: [Idea]) throws {
        guard ideas.allSatisfy(\.valid), Set(ideas.map(\.id)).count == ideas.count else {
            throw issue("The journal’s ideas could not be read.")
        }
    }

    // Keep idea text out of the journal catalog. Every edit reads the latest
    // file, even when a second library instance is importing a phone capture.
    private func ideaFile(_ id: String) -> URL { folder.appendingPathComponent(id + ".ideas.json") }
    private static let ideaLock = NSLock()

    func storedIdeas(in id: String) throws -> [Idea] {
        guard index.journals.contains(where:{ $0.id == id && $0.deleting != true }),
              try checkedItem(folder, kind:.typeDirectory) else {
            throw Self.issue("This journal isn’t available.")
        }
        let file = ideaFile(id)
        guard try checkedItem(file, kind:.typeRegular) else { return [] }
        let values = try JSONDecoder().decode([Idea].self, from:Data(contentsOf:file))
        try Self.validateIdeas(values)
        return values
    }

    private func checkIdeaJournal(_ id: String) throws {
        guard index.journals.contains(where:{ $0.id == id && !$0.isArchived }) else {
            throw Self.issue("This journal isn’t available.")
        }
    }

    func ideas(in id: String) throws -> [[String:Any]] {
        try checkIdeaJournal(id)
        return try storedIdeas(in:id).map(\.fields)
    }

    private func updateIdeas(in journal: String, _ update: (inout [Idea]) throws -> Bool) throws -> Bool {
        try Self.ideaLock.withLock {
            try checkIdeaJournal(journal)
            let latest = JournalLibrary(root:root)
            try latest.loadExisting()
            try latest.checkIdeaJournal(journal)
            var rows = try latest.storedIdeas(in:journal)
            guard try update(&rows) else { return false }
            try JSONEncoder().encode(rows).write(to:ideaFile(journal), options:.atomic)
            return true
        }
    }

    @discardableResult
    func captureIdea(id: String, text: String, createdAt: String, in journal: String) throws -> Bool {
        let idea = Idea(id:id, text:text.trimmingCharacters(in:.whitespacesAndNewlines), createdAt:createdAt)
        guard idea.valid else { throw Self.issue("Enter an idea of up to 4,000 characters with a valid date.") }
        return try updateIdeas(in:journal) { rows in
            if let existing = rows.first(where:{ $0.id == id }) {
                guard existing.text == idea.text, existing.createdAt == createdAt else {
                    throw Self.issue("A different idea already exists with this identifier.")
                }
                return false
            }
            rows.insert(idea,at:0)
            return true
        }
    }

    @discardableResult
    func setIdeaArchived(id: String, archived: Bool, in journal: String) throws -> Bool {
        try updateIdeas(in:journal) { rows in
            guard let index = rows.firstIndex(where:{ $0.id == id }) else {
                throw Self.issue("That idea isn’t available.")
            }
            guard rows[index].archived != archived else { return false }
            rows[index].archived = archived
            return true
        }
    }
}

extension JournalLibrary {
    private struct ChatHeader: Codable {
        let id, title, updatedAt: String
        var fields: [String:String] { ["id":id, "title":title, "updatedAt":updatedAt] }
    }
    static func conversationID(_ raw: String) throws -> String {
        guard let id = UUID(uuidString:raw) else { throw issue("That conversation is unavailable.") }
        return id.uuidString.lowercased()
    }
    private func conversationDirectory(for id: String, create: Bool) throws -> URL {
        let base = root.appendingPathComponent("Conversations",isDirectory:true)
        let folder = base.appendingPathComponent(id,isDirectory:true)
        for url in [base,folder] {
            do {
                let kind = try url.resourceValues(forKeys:[.isSymbolicLinkKey,.isDirectoryKey])
                guard kind.isSymbolicLink != true, kind.isDirectory == true else { throw Self.issue("The conversation folder is unavailable.") }
            } catch let error as NSError where error.domain == NSCocoaErrorDomain && error.code == NSFileReadNoSuchFileError {
                if create {
                    try FileManager.default.createDirectory(at:url,withIntermediateDirectories:false,attributes:[.posixPermissions:0o700])
                } else { break }
            }
        }
        return folder
    }
    func conversationFiles(in journal: String) throws -> [URL] {
        _ = try journalURL(for:journal)
        let folder = try conversationDirectory(for:journal, create:false)
        do {
            return try FileManager.default.contentsOfDirectory(at:folder,includingPropertiesForKeys:nil)
                .filter { $0.pathExtension == "chat" }
        } catch let error as NSError where error.domain == NSCocoaErrorDomain && error.code == NSFileReadNoSuchFileError { return [] }
    }
    private static let headerSize = 4096
    private static let conversationSize = 64 * 1024 * 1024
    private static func openConversation(_ url: URL) throws -> FileHandle {
        let fd = Darwin.open(url.path, O_RDONLY | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK)
        guard fd >= 0 else { throw issue("This conversation file could not be opened.") }
        let handle = FileHandle(fileDescriptor:fd, closeOnDealloc:true)
        var info = stat()
        guard fstat(fd,&info) == 0, info.st_mode & S_IFMT == S_IFREG,
              info.st_size <= conversationSize + headerSize else {
            try? handle.close()
            throw issue("This conversation file could not be read.")
        }
        return handle
    }
    // A small first line lets History list chats without decoding their transcripts.
    private static func readHeader(_ handle: FileHandle, id: String) throws -> ChatHeader {
        let prefix = try handle.read(upToCount:headerSize) ?? Data()
        guard let end = prefix.firstIndex(of:10) else { throw issue("This conversation’s header is incomplete.") }
        let header = try JSONDecoder().decode(ChatHeader.self,from:prefix.prefix(upTo:end))
        guard header.id == id else { throw issue("This conversation’s identifier does not match its file.") }
        try handle.seek(toOffset:UInt64(end + 1))
        return header
    }
    func conversationListing(in journal: String) throws -> (threads:[[String:String]], unreadable:Int) {
        var rows: [[String:String]] = [], unreadable = 0
        for file in try conversationFiles(in:journal) {
            try Task.checkCancellation()
            do {
                let id = try Self.conversationID(file.deletingPathExtension().lastPathComponent)
                let handle = try Self.openConversation(file)
                defer { try? handle.close() }
                rows.append(try Self.readHeader(handle,id:id).fields)
            } catch { unreadable += 1 }
        }
        return (rows.sorted { $0["updatedAt"]! > $1["updatedAt"]! },unreadable)
    }
    @concurrent static func readChatHistory(at root: URL, journal: String, thread: String?) async throws -> sending [String:Any] {
        try Task.checkCancellation()
        // Give the reader its own view of the manifest; the UI can switch journals or lock in parallel.
        let reader = JournalLibrary(root:root)
        try reader.loadExisting()
        let payload: [String:Any]
        if let thread { payload = ["record":try reader.conversation(in:journal,id:thread)] }
        else {
            let listing = try reader.conversationListing(in:journal)
            payload = ["threads":listing.threads,"unreadable":listing.unreadable]
        }
        try Task.checkCancellation()
        return payload
    }
    func conversations(in journal: String) throws -> [[String:String]] {
        try conversationListing(in:journal).threads
    }
    // Read one transcript at a time, only when the writer asks about another chat.
    func searchSavedChats(in journal: String, question: String, excluding current: String?) async throws -> [[String:String]] {
        let filler = Set("a an the of for about from our other older previous past saved recent last chats chat conversation conversations can could would you we i my me it what did do tell find search look up talked discuss discussed said remember before earlier and in was were with".components(separatedBy:" "))
        let terms = Set(question.lowercased().split(whereSeparator:{ !$0.isLetter && !$0.isNumber }).map(String.init)).subtracting(filler)
        var ranked: [(score:Int,index:Int,source:[String:String])] = []
        let reader = JournalLibrary(root:root)
        try reader.loadExisting()
        for (index,header) in try reader.conversations(in:journal).enumerated() {
            try Task.checkCancellation()
            guard let id = header["id"], id.lowercased() != current?.lowercased(), let title = header["title"],
                  let record = try? reader.conversation(in:journal,id:id), let messages = record["messages"] as? [[String:Any]] else { continue }
            let titleScore = terms.filter { title.localizedCaseInsensitiveContains($0) }.count * 2
            var match = 0, best = 0
            for (i,message) in messages.enumerated() {
                guard let text = message["text"] as? String else { continue }
                let score = terms.filter { text.localizedCaseInsensitiveContains($0) }.count
                if score > match { match = score; best = i }
            }
            guard !messages.isEmpty, terms.isEmpty || titleScore + match > 0 else { continue }
            let excerpt = messages[max(0,best-1)..<min(messages.count,best+3)].compactMap { message -> String? in
                guard let text = message["text"] as? String, let role = message["role"] as? String else { return nil }
                return (role == "user" ? "Writer: " : "Assistant: ") + String(text.prefix(1400))
            }.joined(separator:"\n")
            ranked.append((titleScore + match,index,["id":id,"title":title,"excerpt":excerpt]))
            if terms.isEmpty && ranked.count == 3 { break }
        }
        return ranked.sorted { $0.score != $1.score ? $0.score > $1.score : $0.index < $1.index }.prefix(3).map(\.source)
    }
    private static func validateConversation(_ record: [String:Any], id: String) throws {
        guard let raw = record["id"] as? String, try conversationID(raw) == id,
              let title = record["title"] as? String, !title.isEmpty, title.utf8.count <= 1024,
              let messages = record["messages"] as? [[String:Any]],
              messages.allSatisfy({ ($0["role"] as? String).map(["user","assistant"].contains) == true && $0["text"] is String }) else {
            throw issue("This conversation could not be saved or opened.")
        }
    }
    private static func readConversation(_ file: URL, id: String) throws -> [String:Any] {
        let handle = try openConversation(file)
        defer { try? handle.close() }
        _ = try readHeader(handle,id:id)
        guard let data = try handle.readToEnd(),
              let record = try JSONSerialization.jsonObject(with:data) as? [String:Any] else {
            throw issue("This conversation is incomplete.")
        }
        try validateConversation(record,id:id)
        return record
    }
    static func verifyConversation(at file: URL, id: String) throws {
        _ = try readConversation(file,id:id)
    }
    func conversation(in journal: String, id: String) throws -> [String:Any] {
        _ = try journalURL(for:journal)
        let id = try Self.conversationID(id)
        return try Self.readConversation(conversationDirectory(for:journal,create:false).appendingPathComponent(id + ".chat"), id:id)
    }
    @discardableResult
    func saveConversation(_ record: [String:Any], in journal: String) throws -> [String:String] {
        _ = try journalURL(for:journal)
        let id = try Self.conversationID(record["id"] as? String ?? "")
        try Self.validateConversation(record,id:id)
        let data = try JSONSerialization.data(withJSONObject:record)
        guard data.count <= Self.conversationSize else { throw Self.issue("This conversation exceeds the 64 MB limit. Start a new chat to continue.") }
        let date = ISO8601DateFormatter()
        date.formatOptions = [.withInternetDateTime,.withFractionalSeconds]
        let header = ChatHeader(id:id,title:record["title"] as! String,updatedAt:date.string(from:Date()))
        var bytes = try JSONEncoder().encode(header)
        guard bytes.count + 1 <= Self.headerSize else { throw Self.issue("The conversation title is too long.") }
        bytes.append(10)
        bytes.append(data)
        let url = try conversationDirectory(for:journal,create:true).appendingPathComponent(id + ".chat")
        try bytes.write(to:url,options:.atomic)
        return header.fields
    }
}
