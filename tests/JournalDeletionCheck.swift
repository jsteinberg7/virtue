import Foundation

@main struct JournalDeletionCheck {
    static func main() throws {
        let fm = FileManager.default
        let root = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? fm.removeItem(at:root) }
        func file(_ path: String) -> URL { root.appendingPathComponent(path) }
        func exists(_ path: String) -> Bool { fm.fileExists(atPath:file(path).path) }
        func reject(_ action: () throws -> Void) {
            do { try action(); fatalError("Invalid journal change accepted") } catch {}
        }
        let fresh = JournalLibrary(root:root, firstRun:true)
        precondition(JournalLibrary.needsFirstJournal(at:root) && !fm.fileExists(atPath:root.path))
        try fresh.prepareFirstJournal()
        precondition(exists("Journals") && exists("media") && !exists("journals.json"))
        precondition(fresh.journalsForBackup.isEmpty && fresh.activeID.isEmpty)
        reject { try fresh.create("  ") }
        precondition(JournalLibrary.needsFirstJournal(at:root))
        let stale = JournalLibrary(root:root, firstRun:true)
        try stale.load()
        precondition(!exists("journals.json"))
        try fresh.create("  Field notes  ")
        precondition(!JournalLibrary.needsFirstJournal(at:root))
        reject { try stale.create("Other") }
        let first = JournalLibrary(root:root)
        try first.load()
        precondition(first.journalsForBackup.map(\.name) == ["Field notes"] && first.activeID == fresh.activeID)
        let blank = try first.read(first.activeID) as! [[String:Any]]
        precondition(blank.isEmpty)
        try fm.removeItem(at:root)

        let importing = JournalLibrary(root:root, firstRun:true)
        try importing.prepareFirstJournal()
        try fm.createDirectory(at:file("VirtueImport-" + UUID().uuidString),withIntermediateDirectories:false)
        try Data([1]).write(to:file("media/image.png"))
        precondition(!JournalLibrary.needsFirstJournal(at:root))
        let sample = Data(#"[{"id":"one","attachments":[{"src":"../media/image.png"}]}]"#.utf8)
        try importing.create("Personal",initialEntries:sample)
        try first.loadExisting()
        let saved = try Data(contentsOf:first.journalURL(for:first.activeID))
        precondition(first.journalsForBackup.map(\.name) == ["Personal"] && first.activeID != "personal")
        precondition(saved == sample && !exists("entries.json"))
        try fm.removeItem(at:root)

        let unsafe = JournalLibrary(root:root, firstRun:true)
        try fm.createSymbolicLink(at:root,withDestinationURL:root.appendingPathExtension("missing"))
        precondition(!JournalLibrary.needsFirstJournal(at:root))
        reject { try unsafe.prepareFirstJournal() }
        try fm.removeItem(at:root)
        try fm.createDirectory(at:root,withIntermediateDirectories:false)
        for path in ["journals.json", "entries.json", "Journals", "media"] {
            try fm.createSymbolicLink(at:file(path),withDestinationURL:file("missing"))
            precondition(!JournalLibrary.needsFirstJournal(at:root))
            reject { try unsafe.prepareFirstJournal() }
            try fm.removeItem(at:file(path))
        }
        try unsafe.prepareFirstJournal()
        try Data("[]".utf8).write(to:file("Journals/business.json"))
        precondition(!JournalLibrary.needsFirstJournal(at:root))
        reject { try unsafe.create("Other",initialEntries:sample) }
        try fm.removeItem(at:file("Journals/business.json"))
        try Data("[]".utf8).write(to:file("entries.json"))
        precondition(!JournalLibrary.needsFirstJournal(at:root))
        reject { try unsafe.create("Other") }
        precondition(!exists("journals.json"))
        print("First journal creation, import, stale setup and unsafe paths passed")

        let library = JournalLibrary(root:root)
        try library.load()
        precondition(library.activeID == "personal" && library.journalsForBackup.map(\.name) == ["Personal","Business"])
        for name in ["one.jpg","two.png","shared.mov","unrelated.wav","chart.png","other.jpg"] {
            try Data([1,2,3]).write(to:file("media/" + name))
        }
        let original = #"""
        [{"id":"one","attachments":[{"src":"../media/one.jpg"},{"photoId":"linked/L0/001"},{"src":"../media/other.jpg"}],
          "blocks":[{"type":"chart","preview":"../media/chart.png"},
                    {"type":"media","items":[{"src":"../media/two.png"},{"src":"../media/shared.mov"}]}]}]
        """#
        try library.writeEditorSnapshot(original,for:"personal")
        try library.writeEditorSnapshot(#"[{"attachments":[{"src":"../media/SHARED.mov"}]}]"#,for:"business")
        let thread = UUID().uuidString.lowercased()
        try library.saveConversation(["id":thread,"title":"Fixture","messages":[["role":"user","text":"Sample"]]],in:"personal")
        for name in ["  ", "a\nb", "a\u{2028}b", String(repeating:"x",count:81), " BUSINESS "] {
            reject { try library.rename("personal",to:name) }
        }
        reject { try library.rename("unknown",to:"New") }
        try library.rename("personal",to:"  PERSONAL  ")
        try library.loadExisting()
        precondition(library.activeID == "personal" && library.journalsForBackup.first?.name == "PERSONAL")
        let contents = try String(contentsOf:file("entries.json"),encoding:.utf8)
        let chats = try library.conversations(in:"personal")
        precondition(contents == original && chats.first?["id"] == thread)
        try library.rename("personal",to:"Personal")
        let phone = JournalLibrary(root:root)
        try phone.loadExisting()
        let ideaID = UUID().uuidString.lowercased(), otherIdea = UUID().uuidString.lowercased()
        let instant = "2026-03-15T02:00:00.123Z"
        let inserted = try phone.captureIdea(id:ideaID,text:"  Wind bells  ",createdAt:instant,in:"personal")
        try library.captureIdea(id:otherIdea,text:"Rain",createdAt:"2026-03-15T04:00:00+02:00",in:"personal")
        try library.setIdeaArchived(id:ideaID,archived:true,in:"personal")
        let duplicate = try phone.captureIdea(id:ideaID,text:"Wind bells",createdAt:instant,in:"personal")
        let unchanged = try phone.setIdeaArchived(id:ideaID,archived:true,in:"personal")
        let savedIdeas = try phone.ideas(in:"personal"), unrelated = try library.ideas(in:"business")
        precondition(inserted && !duplicate && !unchanged && unrelated.isEmpty && savedIdeas.count == 2)
        precondition(savedIdeas[0]["id"] as? String == otherIdea && savedIdeas[1]["text"] as? String == "Wind bells" &&
            savedIdeas[1]["archived"] as? Bool == true && savedIdeas[1]["createdAt"] as? String == instant)
        let catalogBytes = try JSONSerialization.data(withJSONObject:library.catalog)
        precondition(!String(decoding:catalogBytes,as:UTF8.self).contains("Wind bells"))
        reject { try phone.captureIdea(id:ideaID,text:"Unexpected",createdAt:instant,in:"personal") }
        reject { try library.setIdeaArchived(id:ideaID,archived:true,in:"business") }
        reject { try library.captureIdea(id:ideaID,text:"Valid",createdAt:instant,in:"../outside") }
        for (id,text,at) in [("unknown","Sample",instant),(ideaID,"  ",instant),(ideaID,"Hi","bad"),
                             (ideaID,"Hi","2026-02-31T00:00:00Z"),(ideaID,"Hi","2026-12-29T26:10:05Z"),
                             (ideaID,"Hi",instant + "other"),(ideaID,String(repeating:"💡",count:2001),instant)] {
            reject { try library.captureIdea(id:id,text:text,createdAt:at,in:"business") }
        }
        let businessIdeas = file("Journals/business.ideas.json")
        try fm.createSymbolicLink(at:businessIdeas,withDestinationURL:file("Journals/personal.ideas.json"))
        reject { _ = try library.ideas(in:"business") }
        reject { try library.captureIdea(id:ideaID,text:"Valid",createdAt:instant,in:"business") }
        try fm.removeItem(at:businessIdeas)
        try Data("invalid".utf8).write(to:businessIdeas)
        reject { try library.captureIdea(id:ideaID,text:"Sample",createdAt:instant,in:"business") }
        let retained = try Data(contentsOf:businessIdeas)
        precondition(retained == Data("invalid".utf8))
        try fm.removeItem(at:businessIdeas)
        try Data("key fixture".utf8).write(to:file(".virtue-ideas-personal.key"))
        try library.create("Other")
        let other = library.activeID
        try library.writeEditorSnapshot(#"[{"blocks":[{"type":"media","items":[{"src":"../media/other.jpg"}]}]}]"#,for:other)
        try library.archive(other)
        try library.rename(other,to:"  Archive  ")
        try library.loadExisting()
        precondition(library.activeID == "business" && library.journalsForBackup.contains { $0.id == other && $0.name == "Archive" && $0.isArchived })
        reject { try library.deleteArchived(other,confirmedName:"Other") }
        reject { try library.rename("business",to:"ARCHIVE") }
        reject { try library.create("archive") }
        reject { try library.deleteArchived("personal",confirmedName:"Personal") }
        try library.archive("personal")
        reject { _ = try library.ideas(in:"personal") }
        reject { try phone.setIdeaArchived(id:ideaID,archived:false,in:"personal") }
        reject { try library.deleteArchived("personal",confirmedName:"Other") }
        reject { try library.deleteArchived("../entries",confirmedName:"Personal") }
        reject { try library.deleteArchived("business",confirmedName:"Business") }
        reject { try library.create("Personal") }
        precondition(exists("entries.json") && exists("Conversations/personal/" + thread + ".chat"))
        try library.writeEditorSnapshot(#"[{"attachments":[{"src":"../media/../journals.json"}]}]"#,for:"personal")
        reject { try library.deleteArchived("personal",confirmedName:"Personal") }
        try library.writeEditorSnapshot(original,for:"personal")
        try fm.moveItem(at:file("media"),to:file("outside"))
        try fm.createSymbolicLink(at:file("media"),withDestinationURL:file("outside"))
        reject { try library.deleteArchived("personal",confirmedName:"Personal") }
        precondition(exists("outside/one.jpg") && exists("entries.json"))
        try fm.removeItem(at:file("media"))
        try fm.moveItem(at:file("outside"),to:file("media"))
        try library.deleteArchived("personal",confirmedName:"Personal")
        precondition(!exists("entries.json") && !exists("Conversations/personal"))
        reject { try phone.captureIdea(id:ideaID,text:"Wind bells",createdAt:instant,in:"personal") }
        precondition(!exists("Journals/personal.ideas.json") && !exists(".virtue-ideas-personal.key"))
        precondition(!exists("media/one.jpg") && !exists("media/two.png") && !exists("media/chart.png"))
        precondition(exists("media/other.jpg") && exists("media/shared.mov") && exists("media/unrelated.wav"))
        let reopened = JournalLibrary(root:root)
        try reopened.loadExisting()
        precondition(reopened.activeID == "business" && reopened.journalsForBackup.count == 2)
        reject { try reopened.unarchive("personal") }
        try reopened.create("Personal")
        precondition(reopened.activeID != "personal")
        let empty = try reopened.read(reopened.activeID) as! [[String:Any]]
        precondition(empty.isEmpty)
        // Simulate interruption after publishing deletion intent and before cleanup.
        let manifest = file("journals.json")
        var catalog = try JSONSerialization.jsonObject(with:Data(contentsOf:manifest)) as! [String:Any]
        var rows = catalog["journals"] as! [[String:Any]]
        rows[rows.firstIndex { $0["id"] as? String == other }!]["deleting"] = true
        catalog["journals"] = rows
        try JSONSerialization.data(withJSONObject:catalog).write(to:manifest,options:.atomic)
        try reopened.loadExisting()
        reject { try reopened.unarchive(other) }
        reject { try reopened.rename(other,to:"Renamed") }
        precondition(!reopened.journalsForBackup.contains { $0.id == other })
        try reopened.deleteArchived(other,confirmedName:"Archive")
        precondition(!exists("media/other.jpg") && !exists("Journals/" + other + ".json"))
        try reopened.archive("business")
        try reopened.deleteArchived("business",confirmedName:"Business")
        try reopened.loadExisting()
        precondition(reopened.journalsForBackup.count == 1)
        reject { try reopened.archive(reopened.activeID) }
        print("Journal renaming, permanent deletion, shared media, name reuse, interrupted cleanup and last journal protection passed")
    }
}
