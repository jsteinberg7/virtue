import Foundation
import CoreFoundation

enum LibraryBackup {
    struct PasswordRejected: LocalizedError {
        var errorDescription: String? { "That password couldn’t unlock this backup. Try the password used when the backup was created." }
    }

    private static let fm = FileManager.default
    private struct Journal: Codable {
        let id, name: String
        let conversations: [String]?
        let archived: Bool?
        let ideas: [JournalLibrary.Idea]?
    }
    private struct Contents: Codable { let version: Int; let journals: [Journal] }
    private static let manifest = "Virtue Backup.json"
    private static func issue(_ text: String) -> NSError {
        NSError(domain: "Virtue.Backup", code: 1, userInfo: [NSLocalizedDescriptionKey: text])
    }
    private static func checked(_ url: URL, directory: Bool = false) throws -> URL {
        let kind = try url.resourceValues(forKeys: [.isSymbolicLinkKey,.isDirectoryKey,.isRegularFileKey])
        guard kind.isSymbolicLink != true, (directory ? kind.isDirectory : kind.isRegularFile) == true else {
            throw issue("The backup contains an unexpected file.")
        }
        return url
    }
    private static func mediaFilename(_ path:String) throws -> String {
        guard path.hasPrefix("../media/") else { throw issue("A journal attachment has an invalid path.") }
        let name = String(path.dropFirst(9))
        guard !name.isEmpty, !name.contains("/"), !name.hasPrefix("."), !name.utf8.contains(0) else {
            throw issue("A journal attachment has an invalid filename.")
        }
        return name
    }
    private static func validateTimeBreak(_ block: [String:Any]) throws {
        guard let id = block["id"] as? String, UUID(uuidString:id) != nil,
              let at = block["at"] as? String, at.utf8.count <= 25,
              at.range(of:#"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)\z"#, options:.regularExpression) != nil
        else { throw issue("A time break has invalid data.") }
        // Check the original wall time so impossible dates cannot silently roll over.
        let wallTime = String(at.prefix(19)) + "Z"
        guard (try? Date(wallTime, strategy:.iso8601).ISO8601Format()) == wallTime else {
            throw issue("A time break has an invalid date.")
        }
    }
    private static func validateReference(_ block: [String:Any]) throws {
        // Entry and field IDs survive restore. A deleted target is still a valid link.
        guard let id = block["id"] as? String, !id.isEmpty,
              let target = block["target"], EditorSnapshots.validReference(target) else {
            throw issue("A journal reference has invalid data.")
        }
    }
    private static func chartBlock(_ block: [String:Any], remap: (String) throws -> String) throws -> [String:Any] {
        func numbers(_ value: Any?) -> Bool {
            guard let array = value as? [Any] else { return false }
            return array.allSatisfy { item in
                if item is NSNull { return true }
                guard let number = item as? NSNumber else { return false }
                return CFGetTypeID(number) != CFBooleanGetTypeID() && number.doubleValue.isFinite
            }
        }
        guard let id = block["id"] as? String, !id.isEmpty,
              let kind = block["chartType"] as? String, !kind.isEmpty,
              block["title"] == nil || block["title"] is String,
              block["legend"] == nil || (block["legend"] as? NSNumber).map({ CFGetTypeID($0) == CFBooleanGetTypeID() }) == true,
              block["grouping"] == nil || block["grouping"] is String,
              let series = block["series"] as? [[String:Any]], series.allSatisfy({ item in
                  ["name","chartType","grouping"].allSatisfy { item[$0] == nil || item[$0] is String }
                      && item["labels"] is [String] && numbers(item["values"])
                      && ["xValues","bubbleSizes"].allSatisfy { item[$0] == nil || numbers(item[$0]) }
              }) else { throw issue("A chart has invalid data.") }
        var copy = block
        if let preview = block["preview"] {
            guard let path = preview as? String, !path.contains("\\"), !path.unicodeScalars.contains(where:CharacterSet.controlCharacters.contains)
            else { throw issue("A chart preview has an invalid path.") }
            copy["preview"] = try remap(path)
        }
        return copy
    }
    private static func entryAttachments(_ value: Any, remap: (String) throws -> String) throws -> [[String:Any]] {
        guard let attachments = value as? [[String:Any]] else { throw issue("An entry’s attachments could not be read.") }
        return try attachments.map { item in
            guard let type = item["type"] as? String else { throw issue("An entry attachment has no media type.") }
            if type == "song" {
                guard let id = item["id"] as? String, !id.isEmpty, item["src"] == nil, item["photoId"] == nil,
                      let raw = item["url"] as? String, let url = URL(string:raw, encodingInvalidCharacters:false),
                      MusicCatalog.allowsSongLink(url),
                      ["title","artist","trackId","playerUrl"].allSatisfy({ item[$0] == nil || item[$0] is String }) else {
                    throw issue("An attached song has an invalid music link or metadata.")
                }
                if let player = item["playerUrl"] as? String, !player.isEmpty {
                    guard let url = URL(string:player, encodingInvalidCharacters:false), MusicCatalog.allowsSongLink(url) else {
                        throw issue("An attached song has an invalid player link.")
                    }
                }
                return item
            }
            if let reference = item["photoId"] {
                guard let id = reference as? String, JournalLibrary.isValidPhotoID(id),
                      item["src"] == nil, type == "image" || type == "video" else {
                    throw issue("An Apple Photos attachment has an invalid reference.")
                }
                return item
            }
            guard ["image","video","audio"].contains(type), let path = item["src"] as? String else {
                throw issue("An entry attachment has no valid media source.")
            }
            var copy = item
            copy["src"] = try remap(path)
            return copy
        }
    }
    private static func stageMedia(_ source: URL, at target: URL, cancellation: BackupCancellation?) throws {
        guard let cancellation else { try fm.copyItem(at:source, to:target); return }
        try cancellation.check()
        // The stage is inside the library. APFS can clone even a large movie immediately.
        if clonefile(source.path, target.path, 0) == 0 { return }
        let input = try FileHandle(forReadingFrom:source)
        defer { try? input.close() }
        guard !fm.fileExists(atPath:target.path),
              fm.createFile(atPath:target.path, contents:nil, attributes:[.posixPermissions:0o600]) else {
            throw CocoaError(.fileWriteUnknown)
        }
        let output = try FileHandle(forWritingTo:target)
        defer { try? output.close() }
        while true {
            try cancellation.check()
            guard let data = try input.read(upToCount:1024 * 1024), !data.isEmpty else { break }
            try output.write(contentsOf:data)
        }
        try output.close()
    }

    static func create(_ library: JournalLibrary, at destination: URL, password: String, cancellation: BackupCancellation? = nil) throws {
        try cancellation?.check()
        if let error = DiskImage.newPasswordError(password) { throw issue(error) }
        let stage = library.root.appendingPathComponent(".virtue-backup-" + UUID().uuidString)
        try fm.createDirectory(at: stage, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        defer { try? fm.removeItem(at: stage) }
        let media = try checked(library.root.appendingPathComponent("media"), directory:true)
        let copied = stage.appendingPathComponent("media")
        try fm.createDirectory(at:copied, withIntermediateDirectories:false)
        var copiedPaths = [String:String]()
        func copyMedia(_ path:String) throws -> String {
            if let prior = copiedPaths[path] { return prior }
            let filename:String, file:URL
            if ["photos/coast.jpg","photos/shore.jpg"].contains(path) {
                filename = UUID().uuidString + ".jpg"
                file = try checked(library.root.appendingPathComponent("Web").appendingPathComponent(path))
            } else {
                filename = try mediaFilename(path)
                file = try checked(media.appendingPathComponent(filename))
            }
            try stageMedia(file, at:copied.appendingPathComponent(filename), cancellation:cancellation)
            let archived = "../media/" + filename
            copiedPaths[path] = archived
            return archived
        }
        var archiveVersion = 1
        let journals = try library.journalsForBackup.map { row -> Journal in
            try cancellation?.check()
            let id = row.id
            if row.isArchived { archiveVersion = max(archiveVersion,6) }
            let source = try library.read(id)
            let entries = source is NSNull ? [] : source as? [[String:Any]]
            guard var entries else { throw issue("A journal could not be read.") }
            for e in entries.indices {
                try cancellation?.check()
                if let attachments = entries[e]["attachments"] {
                    let archived = try entryAttachments(attachments, remap:copyMedia)
                    entries[e]["attachments"] = archived
                    if archived.contains(where: { $0["type"] as? String == "song" }) { archiveVersion = max(archiveVersion,3) }
                    else if !archived.isEmpty { archiveVersion = max(archiveVersion, 2) }
                }
                guard var blocks = entries[e]["blocks"] as? [[String:Any]] else { throw issue("An entry could not be read.") }
                for b in blocks.indices {
                    if blocks[b]["type"] as? String == "timeBreak" {
                        try validateTimeBreak(blocks[b])
                        archiveVersion = max(archiveVersion,9)
                        continue
                    }
                    if blocks[b]["type"] as? String == "reference" {
                        try validateReference(blocks[b])
                        archiveVersion = max(archiveVersion,7)
                        continue
                    }
                    if blocks[b]["type"] as? String == "chart" {
                        blocks[b] = try chartBlock(blocks[b], remap:copyMedia)
                        archiveVersion = max(archiveVersion,5)
                        continue
                    }
                    guard blocks[b]["type"] as? String == "media" else { continue }
                    guard var items = blocks[b]["items"] as? [[String:Any]] else { throw issue("An attachment could not be read.") }
                    for i in items.indices {
                        guard let path = items[i]["src"] as? String else { throw issue("An attachment has no path.") }
                        items[i]["src"] = try copyMedia(path)
                    }
                    blocks[b]["items"] = items
                }
                entries[e]["blocks"] = blocks
            }
            try JSONSerialization.data(withJSONObject: entries).write(to: stage.appendingPathComponent(id + ".json"))
            let chats = try library.conversationFiles(in:id)
            var ids: [String] = []
            if !chats.isEmpty {
                archiveVersion = max(archiveVersion,4)
                let directory = stage.appendingPathComponent(id + ".chats",isDirectory:true)
                try fm.createDirectory(at:directory,withIntermediateDirectories:false)
                for file in chats {
                    try cancellation?.check()
                    let thread = try JournalLibrary.conversationID(file.deletingPathExtension().lastPathComponent)
                    let staged = directory.appendingPathComponent(thread + ".chat")
                    try stageMedia(checked(file),at:staged,cancellation:cancellation)
                    try JournalLibrary.verifyConversation(at:staged,id:thread)
                    ids.append(thread)
                }
            }
            let ideas = try library.storedIdeas(in:id)
            if !ideas.isEmpty { archiveVersion = max(archiveVersion,8) }
            return Journal(id:id, name:row.name, conversations:ids.isEmpty ? nil : ids, archived:row.archived,
                           ideas:ideas.isEmpty ? nil : ideas)
        }
        try JSONEncoder().encode(Contents(version:archiveVersion, journals:journals)).write(to: stage.appendingPathComponent(manifest))
        let temp = destination.deletingLastPathComponent().appendingPathComponent(".virtue-" + UUID().uuidString + ".dmg")
        defer { try? fm.removeItem(at:temp) }
        try DiskImage.run(["create","-quiet","-nospotlight","-fs","HFS+","-volname","Virtue Backup",
                           "-format","UDZO","-srcfolder",stage.path,"-encryption","AES-256","-stdinpass",temp.path],
                          password:password, cancellation:cancellation)
        try cancellation?.check()
        if fm.fileExists(atPath:destination.path) { _ = try fm.replaceItemAt(destination, withItemAt:temp) }
        else { try fm.moveItem(at:temp, to:destination) }
    }

    // Read and validate everything before registering any journal in the active library.
    static func recover(from mounted: URL, into library: JournalLibrary) throws -> Int {
        let catalog = try JSONDecoder().decode(Contents.self, from:Data(contentsOf:try checked(mounted.appendingPathComponent(manifest))))
        let archived = Set(catalog.journals.indices.filter { catalog.journals[$0].archived == true })
        guard (1...9).contains(catalog.version), catalog.journals.count > archived.count,
              archived.isEmpty || catalog.version >= 6,
              Set(catalog.journals.map(\.id)).count == catalog.journals.count else { throw issue("Choose a supported Virtue library backup.") }
        let media = try checked(mounted.appendingPathComponent("media"), directory:true)
        let target = library.root.appendingPathComponent("media")
        var renamed: [String:String] = [:], copied: [URL] = []
        func mediaPath(_ old: String) throws -> String {
            if ["photos/coast.jpg","photos/shore.jpg"].contains(old) { return old }
            let name = try mediaFilename(old)
            if let existing = renamed[old] { return existing }
            let file = try checked(media.appendingPathComponent(name))
            let ext = String(file.pathExtension.prefix(16))
            let newName = UUID().uuidString + (ext.isEmpty ? "" : "." + ext)
            let destination = target.appendingPathComponent(newName)
            try fm.copyItem(at:file, to:destination)
            copied.append(destination)
            let relative = "../media/" + newName
            renamed[old] = relative
            return relative
        }
        do {
            let recovered = try catalog.journals.map { row -> (name:String, entries:[[String:Any]], conversations:[URL], ideas:[JournalLibrary.Idea]) in
                guard row.id == "personal" || row.id == "business" || UUID(uuidString:row.id) != nil,
                      !row.name.isEmpty else { throw issue("The backup journal list is invalid.") }
                let file = try checked(mounted.appendingPathComponent(row.id + ".json"))
                guard var entries = try JSONSerialization.jsonObject(with:Data(contentsOf:file)) as? [[String:Any]] else {
                    throw issue("A backup journal could not be read.")
                }
                for index in entries.indices {
                    guard entries[index]["id"] is String, entries[index]["title"] is String, entries[index]["date"] is String,
                          var blocks = entries[index]["blocks"] as? [[String:Any]] else { throw issue("A backup entry is incomplete.") }
                    if let attachments = entries[index]["attachments"] {
                        entries[index]["attachments"] = try entryAttachments(attachments, remap:mediaPath)
                    }
                    for b in blocks.indices {
                        guard let kind = blocks[b]["type"] as? String, blocks[b]["id"] is String else { throw issue("A backup block is incomplete.") }
                        if kind == "text", blocks[b]["text"] is String { continue }
                        if kind == "song", blocks[b]["url"] is String { continue }
                        if kind == "timeBreak", catalog.version >= 9 {
                            try validateTimeBreak(blocks[b])
                            continue
                        }
                        if kind == "reference", catalog.version >= 7 {
                            try validateReference(blocks[b])
                            continue
                        }
                        if kind == "chart" {
                            blocks[b] = try chartBlock(blocks[b], remap:mediaPath)
                            continue
                        }
                        guard kind == "media", var items = blocks[b]["items"] as? [[String:Any]] else { throw issue("Unknown backup block.") }
                        for i in items.indices {
                            guard let src = items[i]["src"] as? String, let type = items[i]["type"] as? String,
                                  ["image","audio","video"].contains(type) else { throw issue("Invalid backup attachment.") }
                            items[i]["src"] = try mediaPath(src)
                        }
                        blocks[b]["items"] = items
                    }
                    entries[index]["blocks"] = blocks
                }
                var chats: [URL] = []
                if let ids = row.conversations {
                    guard catalog.version >= 4, Set(ids).count == ids.count else { throw issue("The backup conversation list is invalid.") }
                    let directory = try checked(mounted.appendingPathComponent(row.id + ".chats"),directory:true)
                    chats = try ids.map { raw in
                        let id = try JournalLibrary.conversationID(raw)
                        return try checked(directory.appendingPathComponent(id + ".chat"))
                    }
                }
                guard catalog.version >= 8 || row.ideas == nil else { throw issue("The backup idea list is invalid.") }
                return (row.name, entries, chats, row.ideas ?? [])
            }
            try library.addRecovered(recovered, archivedIndices:archived)
            return recovered.count
        } catch {
            for file in copied { try? fm.removeItem(at:file) }
            throw error
        }
    }

    static func restore(_ image: URL, into library: JournalLibrary, password: String) throws -> Int {
        let mount = fm.temporaryDirectory.appendingPathComponent("virtue-backup-" + UUID().uuidString)
        try fm.createDirectory(at:mount, withIntermediateDirectories:false, attributes:[.posixPermissions:0o700])
        defer { _ = rmdir(mount.path) }
        do {
            try DiskImage.run(["attach","-readonly","-private","-nobrowse","-noautoopen","-mountpoint",mount.path,"-stdinpass",image.path], password:password)
        } catch let error as NSError where error.domain == "Virtue.DiskImage" &&
                error.localizedDescription.hasSuffix(" - " + String(cString: strerror(EAUTH))) {
            // hdiutil uses the same exit code for a bad password and an unreadable image.
            throw PasswordRejected()
        }
        let watcher:DiskMountWatch
        do { watcher = try DiskMountWatch(mount:mount) }
        catch { try DiskImage.run(["detach",mount.path]); throw error }
        defer { watcher.finish() }
        let result = Result { try recover(from:mount, into:library) }
        do { try DiskImage.run(["detach",mount.path]) }
        catch { throw issue("Eject the Virtue Backup disk in Disk Utility. " + (result.isSuccess ? "The restored journals have been saved." : "The restore did not finish.")) }
        return try result.get()
    }
}

private extension Result {
    var isSuccess: Bool { if case .success = self { return true }; return false }
}
