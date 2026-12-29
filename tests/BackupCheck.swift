import Foundation

@main
struct BackupCheck {
    static func checkJournalArchive(in source: JournalLibrary, restoringInto destination: JournalLibrary,
                                    image: URL, password: String, thread: String, photo: Data) throws {
        func ids(_ library: JournalLibrary, archived: Bool = false) -> [String] {
            let rows = library.catalog[archived ? "archivedJournals" : "journals"] as! [[String:String]]
            return rows.map { $0["id"]! }
        }
        let ideaID = UUID().uuidString.lowercased()
        try source.captureIdea(id:ideaID,text:"What makes a trail inviting?",createdAt:"2026-01-02T03:04:05.123Z",in:"personal")
        try source.setIdeaArchived(id:ideaID,archived:true,in:"personal")
        let pending = UUID().uuidString.lowercased()
        try source.captureIdea(id:pending,text:"A walk by the harbor",createdAt:"2026-01-02T03:04:05Z",in:"business")
        let ideaQuote: [String:Any] = ["id":"quote","type":"text","text":"What makes a trail inviting?","quote":true,"ideaId":ideaID]
        var records = try source.read("personal") as! [[String:Any]]
        records[0]["blocks"] = (records[0]["blocks"] as! [[String:Any]]) + [ideaQuote]
        try JSONSerialization.data(withJSONObject:records).write(to:source.journalURL(for:"personal"))
        try source.create("Third")
        let third = source.activeID
        try source.archive(third)
        precondition(source.activeID == "business")
        try source.archive("personal")
        let reopened = JournalLibrary(root:source.root)
        try reopened.loadExisting()
        precondition(ids(reopened) == ["business"] && ids(reopened, archived:true) == ["personal",third])
        let bookmarks = try reopened.inactiveBookmarkFiles()
        precondition(bookmarks.isEmpty)
        do { try reopened.archive("business"); fatalError("Archived the last visible journal") } catch {}
        do { try reopened.select("personal"); fatalError("Selected an archived journal") } catch {}
        do { try reopened.archive("personal"); fatalError("Archived a journal twice") } catch {}
        do { try reopened.create("PERSONAL"); fatalError("Reused an archived name") }
        catch { precondition(error.localizedDescription.contains("archived")) }
        try reopened.unarchive(third)
        let thirdFile = try reopened.journalURL(for:third)
        try Data("invalid".utf8).write(to:thirdFile)
        do { try reopened.archive("business"); fatalError("Switched to an unreadable journal") } catch {}
        try reopened.loadExisting()
        precondition(reopened.activeID == "business" && ids(reopened) == ["business",third])
        try FileManager.default.removeItem(at:thirdFile)
        try reopened.archive("business")
        precondition(reopened.activeID == third)
        try reopened.unarchive("business")
        precondition(reopened.activeID == third && ids(reopened) == ["business",third])

        try LibraryBackup.create(reopened, at:image, password:password)
        let count = try LibraryBackup.restore(image, into:destination, password:password)
        precondition(count == 3 && ids(destination).count == 4 && ids(destination, archived:true).count == 1)
        let active = destination.activeID
        precondition(active == ids(destination)[2], "Restore must select the first visible copy")
        let pendingIdeas = try destination.ideas(in:active)
        precondition(pendingIdeas.count == 1 && pendingIdeas[0]["id"] as? String == pending && pendingIdeas[0]["archived"] as? Bool == false)
        let hidden = ids(destination, archived:true)[0]
        try destination.unarchive(hidden)
        precondition(destination.activeID == active && ids(destination)[2] == hidden)
        try destination.select(hidden)
        let restoredIdeas = try destination.ideas(in:hidden)
        guard restoredIdeas.count == 1, restoredIdeas[0]["archived"] as? Bool == true,
              restoredIdeas[0]["id"] as? String == ideaID,
              let restoredRecords = try destination.read(hidden) as? [[String:Any]],
              let blocks = restoredRecords.first?["blocks"] as? [[String:Any]],
              let quote = blocks.last, NSDictionary(dictionary:quote).isEqual(to:ideaQuote) else {
            fatalError("Restoring an archived journal changed an idea or its quote link")
        }
        let restored = try destination.conversation(in:hidden, id:thread)
        guard restored["id"] as? String == thread,
              let entries = try destination.read(hidden) as? [[String:Any]],
              let attachments = entries.first?["attachments"] as? [[String:Any]],
              let path = attachments[3]["src"] as? String,
              try Data(contentsOf:destination.root.appendingPathComponent(String(path.dropFirst(3)))) == photo else {
            fatalError("An archived journal lost its writing, chats or media")
        }
        try source.loadExisting()
        try source.unarchive("personal")
        precondition(ids(source) == ["personal","business",third])
    }

    static func main() throws {
        let files = FileManager.default
        let scratch = files.temporaryDirectory.appendingPathComponent("virtue-backup-test-" + UUID().uuidString)
        try files.createDirectory(at:scratch, withIntermediateDirectories:false, attributes:[.posixPermissions:0o700])
        defer { try? files.removeItem(at:scratch) }
        func library(_ name:String) throws -> JournalLibrary {
            let root = scratch.appendingPathComponent(name)
            let result = JournalLibrary(root:root)
            try result.load()
            try files.createDirectory(at:root.appendingPathComponent("media"), withIntermediateDirectories:false)
            return result
        }
        let original = try library("source"), recovered = try library("destination")
        let bytes = Data("synthetic attachment".utf8)
        try bytes.write(to:original.root.appendingPathComponent("media/test.png"))
        try bytes.write(to:original.root.appendingPathComponent("media/removed.png"))
        let titleOnly = Data("synthetic title attachment".utf8)
        try titleOnly.write(to:original.root.appendingPathComponent("media/title.mov"))
        let audioBytes = Data([0, 0x66, 0x74, 0x79, 0x70, 0xff])
        try audioBytes.write(to:original.root.appendingPathComponent("media/local-track.m4a"))
        let time = "2026-12-06T23:05:00-08:00"
        let photo = ["type":"image","name":"Photo in Apple Photos","photoId":"fixture-asset/L0/001"]
        let video = ["type":"video","name":"Video in Apple Photos","photoId":"fixture-asset/L1/002"]
        let artwork = "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAABP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AO//Z" // One-pixel fixture JPEG.
        let song = ["id":"entry-song", "type":"song", "title":"Fixture track", "artist":"Fixture artist",
                    "url":"https://amzn.to/fixture", "playerUrl":"https://music.apple.com/us/song/123", "trackId":"123", "artwork":artwork]
        let localSong: [String:Any] = ["id":"entry-local-song","type":"audio","name":"Evening walk.m4a",
            "title":"Evening walk","artist":"Studio trio","artwork":artwork,"soundtrack":true,"src":"../media/local-track.m4a"]
        let thumbnailURL = "https://www.youtube.com/watch?v=abcdefghijk"
        let savedMarks: [[String:Any]] = [
            ["id":"original","segments":[["fieldId":"p","start":0,"end":6,"raw":"Parent"]]],
            ["id":"question","kind":"revisit","note":"Which seed comes next?","resolved":true,
             "segments":[["fieldId":"child","start":0,"end":5,"raw":"Child"]]]
        ]
        let entry: [String:Any] = ["bookmarks":savedMarks, "id":"test-entry", "title":"Fixture", "date":"2026-12-06", "writtenAt":time,
            "attachments":[photo,video,["type":"video","name":"Title movie","src":"../media/title.mov"],
                           ["type":"image","name":"Shared with inline","src":"../media/test.png"], song, localSong], "blocks":[
            ["id":"p","type":"text","text":"Parent item","bulletDepth":1],
            ["id":"child","type":"text","text":"Child item","bulletDepth":2],
            ["id":"m","type":"media","items":[["type":"image","name":"test.png","src":"../media/test.png","href":thumbnailURL]]],
            song.merging(["id":"inline-song"]) { _, new in new }]]
        try JSONSerialization.data(withJSONObject:[entry]).write(to:original.journalURL(for:"personal"))
        var photosOnly = entry
        photosOnly["attachments"] = [photo]
        try JSONSerialization.data(withJSONObject:[photosOnly]).write(to:original.journalURL(for:"business"))
        let image = scratch.appendingPathComponent("library.dmg")
        let password = UUID().uuidString
        try LibraryBackup.create(original, at:image, password:password)
        let originalCatalog = NSDictionary(dictionary:recovered.catalog)
        do {
            _ = try LibraryBackup.restore(image, into:recovered, password:"incorrect")
            fatalError("Opened backup with wrong password")
        } catch let error as LibraryBackup.PasswordRejected {
            precondition(error.localizedDescription.contains("password") && !error.localizedDescription.contains("hdiutil"))
        }
        do {
            _ = try LibraryBackup.restore(scratch.appendingPathComponent("missing.dmg"), into:recovered, password:password)
            fatalError("Opened a missing backup")
        } catch is LibraryBackup.PasswordRejected {
            fatalError("A missing backup incorrectly prompted for another password")
        } catch {}
        let recoveredMedia = try files.contentsOfDirectory(atPath:recovered.root.appendingPathComponent("media").path)
        precondition(originalCatalog.isEqual(to:recovered.catalog) && recoveredMedia.isEmpty, "A failed unlock changed the library")
        let mounted = scratch.appendingPathComponent("review")
        try files.createDirectory(at:mounted, withIntermediateDirectories:false)
        func archiveContents(_ image:URL, _ password:String) throws -> ([String], Int?) {
            try DiskImage.run(["attach","-readonly","-private","-nobrowse","-noautoopen","-mountpoint",mounted.path,"-stdinpass",image.path], password:password)
            let result = Result { () throws -> ([String], Int?) in
                let names = try files.contentsOfDirectory(atPath:mounted.appendingPathComponent("media").path)
                let contents = try JSONSerialization.jsonObject(with:Data(contentsOf:mounted.appendingPathComponent("Virtue Backup.json"))) as? [String:Any]
                return (names,contents?["version"] as? Int)
            }
            try DiskImage.run(["detach",mounted.path])
            return try result.get()
        }
        let (names,version) = try archiveContents(image,password)
        precondition(Set(names) == ["test.png","title.mov","local-track.m4a"], "Backup must copy each used file once and store references without files")
        precondition(version == 3, "Later media-only entries must preserve the song archive version")
        let firstArchive = try Data(contentsOf:image)
        do {
            try LibraryBackup.create(original, at:image, password:"abc")
            fatalError("Three characters protected a new backup")
        } catch {}
        let afterShortPassword = try Data(contentsOf:image)
        precondition(afterShortPassword == firstArchive, "A rejected password replaced the previous backup")
        let shortImage = scratch.appendingPathComponent("four-letter.dmg")
        let thread = UUID().uuidString.lowercased()
        let chat: [String:Any] = ["version":1,"id":thread,"title":"Morning walk",
            "messages":[["role":"user","text":"Where did I go?"],["role":"assistant","text":"The harbor."]],
            "input":"A follow-up draft","scope":"entry","entryId":"test-entry"]
        try original.saveConversation(chat,in:"personal")
        let reopenedLibrary = JournalLibrary(root:original.root)
        try reopenedLibrary.loadExisting()
        let threads = try reopenedLibrary.conversations(in:"personal")
        let other = try reopenedLibrary.conversations(in:"business")
        precondition(threads.count == 1 && threads[0]["id"] == thread && other.isEmpty)
        do { _ = try original.conversation(in:"business",id:thread); fatalError("Conversation crossed journal boundaries") } catch {}
        do { _ = try original.conversation(in:"personal",id:"../entries"); fatalError("Accepted invalid conversation identifier") } catch {}
        var broken = chat
        broken["messages"] = [["role":"user","missing":"text"]]
        do { try original.saveConversation(broken,in:"personal"); fatalError("Overwrote a chat with invalid messages") } catch {}
        let reloaded = try original.conversation(in:"personal",id:thread.uppercased())
        precondition(NSDictionary(dictionary:chat).isEqual(to:reloaded))
        let badID = UUID().uuidString.lowercased()
        let damaged = original.root.appendingPathComponent("Conversations/personal/" + badID + ".chat")
        try Data("incomplete synthetic chat".utf8).write(to:damaged)
        let partial = try original.conversationListing(in:"personal")
        precondition(partial.unreadable == 1 && partial.threads.map { $0["id"] } == [thread])
        do {
            try LibraryBackup.create(original,at:image,password:password)
            fatalError("An unreadable conversation displaced a restorable backup")
        } catch {}
        let retained = try Data(contentsOf:image)
        precondition(retained == firstArchive)
        try files.removeItem(at:damaged)
        let chartBytes = Data("synthetic cropped chart".utf8)
        try chartBytes.write(to:original.root.appendingPathComponent("media/chart.png"))
        let chart: [String:Any] = ["type":"chart","id":"charted","chartType":"bubble","title":"Tides","legend":true,
            "series":[["name":"Inlet","labels":["A","A","B"],"values":[3,NSNull(),-2],"xValues":[10,20,30],"bubbleSizes":[6,7,8]]],
            "preview":"../media/chart.png"]
        var uncropped = chart
        uncropped["id"] = "data-only"
        uncropped.removeValue(forKey:"preview")
        var shared = chart
        shared["id"] = "shared-preview"
        shared["preview"] = "../media/test.png"
        var chartEntry = entry
        chartEntry["blocks"] = (entry["blocks"] as! [[String:Any]]) + [chart,uncropped,shared]
        try JSONSerialization.data(withJSONObject:[chartEntry]).write(to:original.journalURL(for:"personal"))
        try LibraryBackup.create(original, at:shortImage, password:"fern")
        let (chartFiles,chartVersion) = try archiveContents(shortImage,"fern")
        precondition(chartVersion == 5 && Set(chartFiles) == Set(names + ["chart.png"]), "A chart backup includes a single copy of every referenced preview and advertises version 5")
        let shortDestination = try library("four-letter-restore")
        let shortCount = try LibraryBackup.restore(shortImage, into:shortDestination, password:"fern")
        precondition(shortCount == 2)
        let shortEntries = try shortDestination.read(shortDestination.activeID) as? [[String:Any]]
        precondition(shortEntries?.first?["title"] as? String == "Fixture")
        guard let chartBlocks = shortEntries?.first?["blocks"] as? [[String:Any]],
              let restoredChart = chartBlocks.first(where: { $0["id"] as? String == "charted" }),
              let chartPath = restoredChart["preview"] as? String, chartPath.hasPrefix("../media/"), chartPath != "../media/chart.png",
              let dataOnly = chartBlocks.first(where: { $0["id"] as? String == "data-only" }),
              let sharedChart = chartBlocks.first(where: { $0["id"] as? String == "shared-preview" }),
              let sharedItem = (chartBlocks[2]["items"] as? [[String:Any]])?.first?["src"] as? String,
              sharedChart["preview"] as? String == sharedItem else { fatalError("Chart previews were not restored and remapped") }
        let expectedChart = chart.merging(["preview":chartPath]) { _, new in new }
        let restoredBytes = try Data(contentsOf:shortDestination.root.appendingPathComponent(String(chartPath.dropFirst(3))))
        precondition(restoredBytes == chartBytes && NSDictionary(dictionary:restoredChart).isEqual(to:expectedChart)
            && NSDictionary(dictionary:dataOnly).isEqual(to:uncropped), "Restored chart values, labels, or image bytes changed")
        let restoredChat = try shortDestination.conversation(in:shortDestination.activeID,id:thread)
        precondition(NSDictionary(dictionary:chat).isEqual(to:restoredChat))
        let preexisting = try shortDestination.conversations(in:"personal")
        precondition(preexisting.isEmpty)
        try checkJournalArchive(in:original, restoringInto:library("archived-restore"),
                                image:scratch.appendingPathComponent("archived.dmg"), password:password,
                                thread:thread, photo:bytes)
        let links = try library("linked-source")
        try links.archive("business")
        // Same "ferry" excerpt as the Rust on-disk format fixture.
        let segment: [String:Any] = ["fieldId":"p","start":1,"end":6,"fingerprint":"d2e97e5ca55b25c7"]
        let references: [[String:Any]] = [
            ["id":"whole","type":"reference","target":["entryId":"earlier","segments":[]]],
            ["id":"excerpt","type":"reference","target":["entryId":"earlier","segments":[segment]]],
            ["id":"unavailable","type":"reference","target":["entryId":"deleted","segments":[]]]
        ]
        let earlier: [String:Any] = ["id":"earlier","title":"Earlier","date":"2026-12-04",
            "blocks":[["id":"p","type":"text","text":"(ferry)"]]]
        var later: [String:Any] = ["id":"later","title":"Later","date":"2026-12-05","blocks":references]
        let linkedFile = try links.journalURL(for:"personal")
        try JSONSerialization.data(withJSONObject:[earlier,later]).write(to:linkedFile)
        let linkedImage = scratch.appendingPathComponent("links.dmg")
        try LibraryBackup.create(links,at:linkedImage,password:password)
        let (linkFiles,linkVersion) = try archiveContents(linkedImage,password)
        precondition(linkVersion == 7 && linkFiles.isEmpty, "A later archived journal must not downgrade reference support")
        let restoredLinks = try library("linked-destination")
        _ = try LibraryBackup.restore(linkedImage,into:restoredLinks,password:password)
        let linkedEntries = try restoredLinks.read(restoredLinks.activeID) as? NSArray
        precondition(restoredLinks.activeID != "personal" && linkedEntries?.isEqual(to:[earlier,later]) == true,
                     "Restoring with a new journal ID must preserve local links, even after a target was deleted")
        let timeBreak = ["id":UUID().uuidString,"type":"timeBreak","at":"2026-03-04T12:45:04-04:00"]
        let utcBreak = ["id":UUID().uuidString,"type":"timeBreak","at":"2026-03-04T18:45:04Z"]
        later["blocks"] = [references[0],timeBreak,references[1],utcBreak,references[2]]
        let snapshot = try JSONSerialization.data(withJSONObject:[earlier,later])
        try links.writeEditorSnapshot(String(decoding:snapshot,as:UTF8.self),for:"personal")
        try LibraryBackup.create(links,at:linkedImage,password:password)
        let (_,breakVersion) = try archiveContents(linkedImage,password)
        precondition(breakVersion == 9)
        _ = try LibraryBackup.restore(linkedImage,into:restoredLinks,password:password)
        let timedEntries = try restoredLinks.read(restoredLinks.activeID) as? NSArray
        precondition(timedEntries?.isEqual(to:[earlier,later]) == true, "Snapshot or backup changed a time break")
        let invalidReference: [String:Any] = ["id":"broken","type":"reference",
            "target":["entryId":"earlier","segments":[segment.merging(["end":0]) { _, new in new }]]]
        later["blocks"] = [invalidReference]
        try JSONSerialization.data(withJSONObject:[earlier,later]).write(to:linkedFile)
        do {
            try LibraryBackup.create(links,at:image,password:password)
            fatalError("An invalid excerpt displaced a restorable backup")
        } catch {}
        let afterBadLink = try Data(contentsOf:image)
        precondition(afterBadLink == firstArchive)
        try files.removeItem(at:original.root.appendingPathComponent("media/test.png"))
        do {
            try LibraryBackup.create(original, at:image, password:password)
            fatalError("Backup accepted a missing attachment")
        } catch {}
        let preserved = try Data(contentsOf:image)
        precondition(preserved == firstArchive, "Failed export overwrote the existing backup")
        let count = try LibraryBackup.restore(image, into:recovered, password:password)
        guard count == 2, recovered.activeID != "personal",
              let reopened = try recovered.read(recovered.activeID) as? [[String:Any]], reopened.count == 1,
              (reopened[0]["bookmarks"] as? NSArray)?.isEqual(to:savedMarks) == true,
              reopened[0]["writtenAt"] as? String == time, let blocks = reopened[0]["blocks"] as? [[String:Any]],
              blocks.count == 4, blocks[3]["artwork"] as? String == artwork, blocks[0]["bulletDepth"] as? Int == 1, blocks[1]["bulletDepth"] as? Int == 2,
              let items = blocks[2]["items"] as? [[String:Any]], let path = items.first?["src"] as? String,
              items.first?["href"] as? String == thumbnailURL,
              let attachments = reopened[0]["attachments"] as? [[String:Any]], attachments.count == 6,
              attachments[0] as? [String:String] == photo, attachments[1] as? [String:String] == video,
              attachments[3]["src"] as? String == path, attachments[4] as? [String:String] == song,
              let titlePath = attachments[2]["src"] as? String, titlePath.hasPrefix("../media/"), titlePath != "../media/title.mov",
              try Data(contentsOf:recovered.root.appendingPathComponent(String(titlePath.dropFirst(3)))) == titleOnly,
              path.hasPrefix("../media/"), path != "../media/test.png",
              try Data(contentsOf:recovered.root.appendingPathComponent(String(path.dropFirst(3)))) == bytes,
              try recovered.read("personal") is NSNull else { fatalError("Restored journals or attachments differ") }
        guard let audioPath = attachments[5]["src"] as? String, audioPath.hasPrefix("../media/"),
              audioPath != localSong["src"] as? String else { fatalError("Local song path was not remapped") }
        let expectedSong = localSong.merging(["src":audioPath]) { _, restoredPath in restoredPath }
        precondition(NSDictionary(dictionary:attachments[5]).isEqual(to:expectedSong), "Local song metadata changed")
        let restoredAudio = try Data(contentsOf:recovered.root.appendingPathComponent(String(audioPath.dropFirst(3))))
        precondition(restoredAudio == audioBytes, "Local song bytes changed during encrypted backup or restore")
        let fixture = scratch.appendingPathComponent("unpacked")
        let fixtureMedia = fixture.appendingPathComponent("media")
        try files.createDirectory(at:fixtureMedia, withIntermediateDirectories:true)
        try titleOnly.write(to:fixtureMedia.appendingPathComponent("title.mov"))
        let catalog: [String:Any] = ["version":1,"journals":[["id":"personal","name":"Legacy fixture"]]]
        try JSONSerialization.data(withJSONObject:catalog).write(to:fixture.appendingPathComponent("Virtue Backup.json"))
        var legacyEntry = entry
        legacyEntry.removeValue(forKey:"attachments")
        legacyEntry["blocks"] = [["id":"p","type":"text","text":"A test paragraph."]]
        let fixtureEntry = fixture.appendingPathComponent("personal.json")
        try JSONSerialization.data(withJSONObject:[legacyEntry]).write(to:fixtureEntry)
        let legacy = try library("legacy-destination")
        let legacyCount = try LibraryBackup.recover(from:fixture, into:legacy)
        precondition(legacyCount == 1, "A v1 archive with no title media must remain readable")
        var mediaCatalog = catalog
        mediaCatalog["version"] = 2
        try JSONSerialization.data(withJSONObject:mediaCatalog).write(to:fixture.appendingPathComponent("Virtue Backup.json"))
        var oldMedia = legacyEntry
        oldMedia["attachments"] = [photo]
        try JSONSerialization.data(withJSONObject:[oldMedia]).write(to:fixtureEntry)
        let mediaCount = try LibraryBackup.recover(from:fixture, into:legacy)
        let oldEntries = try legacy.read(legacy.activeID) as? [[String:Any]]
        precondition(mediaCount == 1 && oldEntries?.first?["attachments"] as? [[String:String]] == [photo])
        let invalid = try library("invalid-destination")
        let malformed: [[String:Any]] = [
            ["type":"image","photoId":"opaque","src":"../media/title.mov"],
            ["type":"image","photoId":""], ["type":"image","photoId":"bad\nidentifier"],
            ["type":"audio","photoId":"opaque"], ["type":"image","src":"../media/../other.jpg"],
            song.merging(["url":"file:///private/test.mp3"]) { _, new in new },
            song.merging(["playerUrl":"https://example.org/track"]) { _, new in new },
            song.merging(["photoId":"ambiguous"]) { _, new in new },
            song.merging(["src":"../media/title.mov"]) { _, new in new }]
        for bad in malformed {
            var invalidEntry = legacyEntry
            invalidEntry["attachments"] = [["type":"video","src":"../media/title.mov"], bad]
            try JSONSerialization.data(withJSONObject:[invalidEntry]).write(to:fixtureEntry)
            do {
                _ = try LibraryBackup.recover(from:fixture, into:invalid)
                fatalError("Restore accepted an invalid title attachment")
            } catch {}
            let staged = try files.contentsOfDirectory(atPath:invalid.root.appendingPathComponent("media").path)
            precondition(staged.isEmpty && invalid.activeID == "personal", "Failed restore leaked a partial file or journal")
        }
        let chatCatalog: [String:Any] = ["version":4,"journals":[["id":"personal","name":"Legacy chat","conversations":[thread]]]]
        try JSONSerialization.data(withJSONObject:chatCatalog).write(to:fixture.appendingPathComponent("Virtue Backup.json"))
        try JSONSerialization.data(withJSONObject:[legacyEntry]).write(to:fixtureEntry)
        let chatDir = fixture.appendingPathComponent("personal.chats")
        try files.createDirectory(at:chatDir, withIntermediateDirectories:false)
        try files.copyItem(at:original.root.appendingPathComponent("Conversations/personal/"+thread+".chat"),to:chatDir.appendingPathComponent(thread+".chat"))
        let legacyChatCount = try LibraryBackup.recover(from:fixture, into:legacy)
        let oldThread = try legacy.conversation(in:legacy.activeID,id:thread)
        precondition(legacyChatCount == 1 && NSDictionary(dictionary:chat).isEqual(to:oldThread))
        let chartCatalog: [String:Any] = ["version":5,"journals":[["id":"personal","name":"Chart fixture"]]]
        try JSONSerialization.data(withJSONObject:chartCatalog).write(to:fixture.appendingPathComponent("Virtue Backup.json"))
        for bad in [["preview":"../media/../title.mov"],["preview":"https://example.org/p.png"],["preview":"../media/missing.png"],
                    ["series":[["labels":["A"],"values":[true]]]],["series":[["labels":["A"],"values":["3"]]]]] as [[String:Any]] {
            var invalidChartEntry = legacyEntry
            invalidChartEntry["attachments"] = [["type":"video","src":"../media/title.mov"]]
            invalidChartEntry["blocks"] = [uncropped.merging(bad) { _, new in new }]
            try JSONSerialization.data(withJSONObject:[invalidChartEntry]).write(to:fixtureEntry)
            do {
                _ = try LibraryBackup.recover(from:fixture, into:invalid)
                fatalError("Restore accepted an invalid chart")
            } catch {}
            let staged = try files.contentsOfDirectory(atPath:invalid.root.appendingPathComponent("media").path)
            precondition(staged.isEmpty && invalid.activeID == "personal", "Invalid chart restore left partial media or journals")
        }
        var linkedCatalog = catalog
        linkedCatalog["version"] = 7
        try JSONSerialization.data(withJSONObject:linkedCatalog).write(to:fixture.appendingPathComponent("Virtue Backup.json"))
        let rawCopy: [String:Any] = ["id":"copy","type":"reference",
            "target":["entryId":"earlier","segments":[segment.merging(["raw":"ferry"]) { _, new in new }]]]
        for bad in [invalidReference, rawCopy, ["id":"missing","type":"reference"], ["id":"","type":"reference","target":references[0]["target"]!]] {
            later["attachments"] = [["type":"video","src":"../media/title.mov"]]
            later["blocks"] = [bad]
            try JSONSerialization.data(withJSONObject:[earlier,later]).write(to:fixtureEntry)
            do {
                _ = try LibraryBackup.recover(from:fixture, into:invalid)
                fatalError("Restore accepted an invalid reference")
            } catch {}
            let staged = try files.contentsOfDirectory(atPath:invalid.root.appendingPathComponent("media").path)
            precondition(staged.isEmpty && invalid.activeID == "personal", "Invalid reference restore left partial media or journals")
        }
        linkedCatalog["version"] = 9
        try JSONSerialization.data(withJSONObject:linkedCatalog).write(to:fixture.appendingPathComponent("Virtue Backup.json"))
        for bad in ["2026-02-31T12:45:04Z","2026-03-04T12:45:04+04:65","2026-03-04T12:45:04"] {
            later["blocks"] = [timeBreak.merging(["at":bad]) { _, value in value }]
            try JSONSerialization.data(withJSONObject:[later]).write(to:fixtureEntry)
            do { _ = try LibraryBackup.recover(from:fixture,into:invalid); fatalError("Invalid time break restored") } catch {}
        }
        try JSONSerialization.data(withJSONObject:[legacyEntry]).write(to:fixtureEntry)
        let idea: [String:Any] = ["id":thread,"text":"Sample","createdAt":"2026-12-06T23:05:00Z","archived":false]
        for rows in [[idea,idea],[idea.merging(["text":" "]) { _,value in value }]] {
            let damagedCatalog: [String:Any] = ["version":8,"journals":[["id":"personal","name":"Synthetic","ideas":rows]]]
            try JSONSerialization.data(withJSONObject:damagedCatalog).write(to:fixture.appendingPathComponent("Virtue Backup.json"))
            do { _ = try LibraryBackup.recover(from:fixture,into:invalid); fatalError("Invalid ideas restored") } catch {}
            let remaining = try files.contentsOfDirectory(atPath:invalid.root.appendingPathComponent("Journals").path)
            precondition(remaining.isEmpty && invalid.activeID == "personal","Rejected ideas left a partial restore")
        }
        print("PASS reversible journal archive, encrypted backups, charts, references, ideas, time breaks, saved conversations, songs, Photos, v1–v9 compatibility and atomic restore")
    }
}
