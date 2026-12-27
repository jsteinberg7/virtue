import Foundation

@main
struct ImportCorrectionsCheck {
    typealias Entry = JournalImport.Entry

    static func reject(_ change: () throws -> Void) {
        do { try change(); fatalError("Invalid import correction succeeded") } catch {}
    }

    static func main() throws {
        let files = FileManager.default
        let root = files.temporaryDirectory.appendingPathComponent("virtue-preview-" + UUID().uuidString)
        defer { try? files.removeItem(at:root) }
        let media = root.appendingPathComponent("media")
        try files.createDirectory(at:media,withIntermediateDirectories:true)
        func text(_ id:String,_ value:String = "") -> Entry { ["id":id,"type":"text","text":value] }
        func entry(_ id:String,_ title:String,_ blocks:[Entry],_ day:String = "") -> Entry {
            ["id":id,"date":day,"title":title,"blocks":blocks]
        }
        func fixture(_ entries:[Entry]) -> JournalImport {
            var review = JournalImportReview(sourceName:"Demo.pages",stats:["entries":entries.count,"sourcePagesRecovered":1],
                warnings:["Exported clips placed in the undated Recovered media entry because their original positions were unavailable (1).",
                          "Entries with incomplete date headings kept under Undated for review (1).","Keep this warning."],
                limitations:[],coverage:["recoveredMedia":1,"incompleteHeadings":1])
            review.annotate(entries)
            return JournalImport(scratch:root.appendingPathComponent("preview"),entries:entries,review:review,fingerprint:"fixture")
        }
        let item:Entry = ["type":"video","src":"../media/test.mov","name":"Clip","href":"https://example.org/clip"]
        let video:Entry = ["id":"clip","type":"media","items":[item]]
        let clips = entry("clips","Recovered media",[video,text("tail")])
        let dated = entry("dated","First",[text("ordinary","First")],"2024-01-01")
        let partial = entry("partial","Walk (2/29):",[text("start","Hello"),text("end")])
        var prepared = fixture([clips,dated,partial])
        prepared.review.annotations?.append(.init(kind:"missingDrawing",entryID:"partial",blockID:"start",date:""))
        let original = prepared
        for day in ["2023-02-29","2024-02-30","2024-13-01","2024-2-9","0000-01-01","2024-01-01T00:00"] {
            reject { try prepared.setImportDate(entryID:"partial",day:day) }
        }
        reject { try prepared.setImportDate(entryID:"dated",day:"2024-02-29") }
        reject { try prepared.placeImportItem(entryID:"clips",blockID:"clip",destinationID:"partial") }
        reject { try prepared.placeImportItem(entryID:"dated",blockID:"ordinary",destinationID:"dated") }
        precondition(NSArray(array:original.entries).isEqual(to:prepared.entries))
        try prepared.setImportDate(entryID:"partial",day:"2024-02-29")
        try prepared.placeImportItem(entryID:"clips",blockID:"clip",destinationID:"partial")
        reject { try prepared.placeImportItem(entryID:"partial",blockID:"clip",destinationID:"dated") }
        let updated = prepared.entries[1], blocks = updated["blocks"] as! [Entry]
        precondition(updated["title"] as? String == "Walk" && updated["inferredDateHeading"] as? String == "Walk (2/29):")
        precondition(updated["importYearConfirmed"] as? Bool == true && updated["date"] as? String == "2024-02-29")
        precondition(blocks.compactMap { $0["id"] as? String } == ["start","clip","end"])
        precondition((blocks[1]["items"] as! [Entry])[0]["href"] as? String == item["href"] as? String)
        precondition(blocks[1]["recoveryPlaced"] as? Bool == true && prepared.stats["entries"] == 2)
        precondition(prepared.review.warnings == ["Keep this warning."])
        precondition(prepared.review.annotations?.count == 2 && prepared.review.annotations!.allSatisfy {
            $0.entryID == "partial" && $0.date == "2024-02-29" && $0.kind != "undated"
        })
        precondition(original.entries.count == 3 && original.review.annotations?.first?.entryID == "clips")
        try files.createDirectory(at:prepared.attachments,withIntermediateDirectories:true)
        try Data([1,2]).write(to:prepared.attachments.appendingPathComponent("test.mov"))
        var published = [Entry]()
        try prepared.commitAsNew(mediaDirectory:media) { data in
            published = try JSONSerialization.jsonObject(with:data) as! [Entry]
        }
        let saved = try JSONSerialization.data(withJSONObject:published[0]["importReview"]!)
        let report = try JSONDecoder().decode(JournalImportReview.self,from:saved)
        precondition(published[0]["importFingerprint"] as? String == "fixture" && published.count == 2)
        precondition(report.resolvingAnnotations(in:published).annotations == prepared.review.annotations)
        precondition(files.fileExists(atPath:media.appendingPathComponent("test.mov").path))

        let page:Entry = ["id":"page","type":"media","items":[["type":"image","src":"../media/page.png","name":"Original Pages page 18"]]]
        var pages = entry("pages","Recovered pages",[text("label","Page 18"),page,text("placeholder")])
        var plain = fixture([dated,pages])
        try plain.placeImportItem(entryID:"pages",blockID:"page",destinationID:"dated")
        precondition(plain.entries.count == 1 && plain.review.annotations?.first?.page == 18)
        let appended = plain.entries[0]["blocks"] as! [Entry]
        precondition(appended.count == 3 && appended[1]["id"] as? String == "page" && appended[2]["text"] as? String == "")
        pages["bookmarks"] = [["segments":[["fieldId":"label","start":0,"end":7]]]]
        var marked = fixture([dated,pages])
        try marked.placeImportItem(entryID:"pages",blockID:"page",destinationID:"dated")
        precondition(marked.entries.count == 2 && (marked.entries[1]["blocks"] as! [Entry])[0]["text"] as? String == "Page 18")
        var titleMark = partial
        titleMark["bookmarks"] = [["segments":[["fieldId":"title","start":0,"end":10]]]]
        var safe = fixture([titleMark])
        try safe.setImportDate(entryID:"partial",day:"2024-02-29")
        precondition(safe.entries[0]["title"] as? String == "Walk (2/29):")

        let fragment = "What Do I See? (Tuesday,"
        var weekday = entry("weekday",fragment,[text("body","Body.")])
        var manual = fixture([weekday])
        try manual.setImportDate(entryID:"weekday",day:"2026-02-03")
        precondition(manual.entries[0]["title"] as? String == "What Do I See?")
        precondition(manual.entries[0]["inferredDateHeading"] as? String == fragment)
        weekday["bookmarks"] = [["segments":[["fieldId":"title","start":0,"end":fragment.utf16.count]]]]
        var bookmarked = fixture([weekday])
        try bookmarked.setImportDate(entryID:"weekday",day:"2026-02-03")
        precondition(bookmarked.entries[0]["title"] as? String == fragment)
        precondition(bookmarked.entries[0]["date"] as? String == "2026-02-03")

        var inferred = entry("later","Evening",[text("w")],"2025-04-05")
        inferred["inferredDateHeading"] = "Evening (4/5)"
        inferred["writtenAt"] = "2025-04-05T21:18:22-05:00"
        let other = entry("other","Evening",[text("x")],"2025-04-06")
        var update = try fixture([dated,inferred,other]).additions(to:[dated])
        let headings = update.originalHeadings, required = update.requiredMedia
        reject { try update.setImportDate(entryID:"later",day:"2024-01-01") }
        reject { try update.setImportDate(entryID:"later",day:"2025-04-06") }
        try update.setImportDate(entryID:"later",day:"2026-04-05")
        precondition(update.entries[0]["writtenAt"] as? String == "2026-04-05T21:18:22-05:00")
        precondition(update.originalHeadings == headings && update.requiredMedia == required && update.stats["matchedHeadings"] == 1)
        print("Import dates, placement, review links, synthetic publish, metadata and incremental safeguards passed")
    }
}
