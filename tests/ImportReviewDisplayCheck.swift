import AppKit

@main struct ImportReviewDisplayCheck {
    @MainActor static func main() {
        let app = NSApplication.shared
        BackgroundTestUI.configure(app)
        app.finishLaunching()
        let box = NSRect(x:0,y:0,width:456,height:290)
        let window = BackgroundTestWindow(contentRect:box,styleMask:[.titled],backing:.buffered,defer:false)
        BackgroundTestUI.show(window)
        let media: JournalImport.Entry = ["name":"Sample.mov","type":"video","src":"../media/"+UUID().uuidString+".mov"]
        let entries: [JournalImport.Entry] = [
            ["id":"normal","date":"2025-01-04","title":"Morning","inferredDateHeading":"Morning (1/4)","writtenAt":"2025-01-04T08:25:00","blocks":[["id":"body","type":"text","text":"Fixture"]]],
            ["id":"other","date":"","title":"Evening","blocks":[["id":"next","type":"text","text":"Second"]]],
            ["id":"group","date":"","title":"Recovered media","blocks":[["id":"clip","type":"media","items":[media]]]]
        ]
        var review = JournalImportReview(sourceName:"Test.pages",stats:["entries":3],warnings:[],limitations:[],coverage:["recoveredMedia":1])
        review.annotate(entries)
        let draft = JournalImport(scratch:FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString),
                                  entries:entries,review:review,fingerprint:"sample")
        let display = ImportReviewDisplay(preview:draft)
        window.contentView!.addSubview(display)
        var choosing = false, count = entries.count
        display.previewChanged = { count = $0; choosing = $1 }
        func controls(_ view:NSView) -> [NSView] {
            [view] + view.subviews.flatMap(controls)
        }
        func click(_ title:String, in view:NSView? = nil) {
            let button = controls(view ?? display).compactMap { $0 as? NSButton }.first { $0.title == title && !$0.isHiddenOrHasHiddenAncestor }
            precondition(button?.isEnabled == true,"Action unavailable: "+title)
            button!.performClick(nil)
        }
        func checkDates() {
            let visible = controls(display).filter { !$0.isHiddenOrHasHiddenAncestor }
            let buttons = visible.compactMap { ($0 as? NSButton)?.title }
            precondition(!buttons.contains("Edit date…") && buttons.filter { $0 == "Set date…" }.count == 1,
                         "Only the entry with an unresolved date needs a picker")
            precondition(!visible.contains { ($0 as? NSTextField)?.stringValue.contains("Year inferred") == true })
            let entry = display.draft!.entries[0]
            precondition(entry["date"] as? String == "2025-01-04" && entry["writtenAt"] as? String == "2025-01-04T08:25:00"
                         && entry["inferredDateHeading"] as? String == "Morning (1/4)")
        }
        checkDates()
        click("Move to…")
        precondition(choosing)
        click("Back to review")
        precondition(!choosing && count == 3)
        click("Move to…")
        click("Move to entry")
        precondition(!choosing && count == 2 && display.draft?.review.annotations?.first(where:{$0.kind == "recoveredMedia"})?.entryID == "normal")
        click("Set date…")
        click("Set date")
        precondition(!choosing && display.draft?.review.annotations?.count == 1)
        click("Details")
        click("Back to review")
        click("Undo")
        precondition(count == 2 && display.draft?.review.annotations?.count == 2)
        click("Undo")
        precondition(count == 3 && NSArray(array:display.draft!.entries).isEqual(to:entries))
        checkDates()
        display.stop()
        var drawings = review
        let marker = JournalImportReview.Annotation(kind:"missingDrawing", entryID:"normal", blockID:"body", date:"2025-01-04")
        let page = JournalImportReview.Annotation(kind:"sourcePage", entryID:"normal", blockID:"page", date:marker.date,
                                                page:17, src:"../media/" + UUID().uuidString + ".png", mediaType:"image")
        let chart = JournalImportReview.Annotation(kind:"chart",entryID:"normal",blockID:"chart",date:marker.date,
                                                 page:197,src:"../media/" + UUID().uuidString + ".png",mediaType:"image")
        let diagram = JournalImportReview.Annotation(kind:"diagram",entryID:"other",blockID:"diagram",date:marker.date,
                                                   page:198,src:"../media/" + UUID().uuidString + ".png",mediaType:"image")
        let candidate = JournalImportReview.Annotation(kind:"diagram",entryID:"normal",blockID:"candidate",date:marker.date,
                                                     page:16,src:"../media/" + UUID().uuidString + ".png",mediaType:"image")
        let paired = JournalImportReview(sourceName:"Test.pages",stats:["entries":2,"drawingFallbacks":1],
            warnings:["Word drawing placeholders left empty because no Pages image matched (1). Check the original for 2025-01-04."],
            limitations:[],coverage:["emptyDrawings":1],annotations:[diagram,chart,marker,candidate])
        let check = ImportReviewDisplay(reports:[.init(review:paired)],mediaDirectory:draft.attachments,history:true)
        window.contentView!.addSubview(check)
        let summary = controls(check).compactMap { ($0 as? NSTextField)?.stringValue }
        precondition(summary.contains("Check drawing · 2025-01-04") && summary.contains { $0.contains("Check the saved drawing for missing parts") })
        precondition(summary.contains("Drawing · Page 16 · 2025-01-04") && !summary.contains("Worth checking"))
        let pairedActions = controls(check).compactMap { $0 as? NSButton }
        precondition(pairedActions.filter { $0.title == "Go to entry" }.map(\.tag) == [0,1])
        precondition(pairedActions.filter { $0.title == "Preview" }.map(\.tag) == [1])
        click("Preview",in:check)
        click("Back to review",in:check)
        click("Details",in:check)
        let saved = controls(check).compactMap { ($0 as? NSTextField)?.stringValue }
        precondition(saved.contains("Drawing · Page 198 · 2025-01-04") && !saved.contains("Drawing · Page 16 · 2025-01-04"))
        precondition(saved.contains("Chart · Page 197 · 2025-01-04") && saved.contains(paired.warnings[0]))
        check.stop()
        check.removeFromSuperview()
        var unplaced = diagram
        unplaced.blockID = "unplaced"
        unplaced.date = ""
        var missing = chart
        missing.src = nil
        drawings.annotations = [chart,diagram,unplaced] + Array(repeating:missing,count:10) + [marker,page]
        for number in 199...209 {
            drawings.annotations?.append(.init(kind:"chart",entryID:"normal",blockID:"chart-\(number)",date:marker.date,
                                               page:number,src:"../media/" + UUID().uuidString + ".png",mediaType:"image"))
        }
        let history = ImportReviewDisplay(reports:[.init(review:drawings,movable:["unplaced"])], mediaDirectory:draft.attachments, history:true)
        window.contentView!.addSubview(history)
        let labels = controls(history).compactMap { ($0 as? NSTextField)?.stringValue }
        precondition(!labels.contains("Saved as an image") && labels.contains("Attachment unavailable"))
        precondition(labels.contains("Check drawing · 2025-01-04") && !labels.contains { $0.contains("Missing drawing") })
        precondition(labels.contains { $0.contains("Look for the drawing on page 17") })
        let buttons = controls(history).compactMap { $0 as? NSButton }
        precondition(buttons.contains { $0.title == "Move to…" && $0.tag == 0 })
        precondition(buttons.contains { $0.title == "Preview" && $0.tag == 12 })
        precondition(buttons.filter { $0.title == "Go to entry" }.suffix(2).map(\.tag) == [11,12])
        precondition(!buttons.contains { $0.title == "Show more items" })
        click("Details",in:history)
        let details = controls(history).compactMap { ($0 as? NSTextField)?.stringValue }
        precondition(details.contains("Saved images") && details.contains("Chart · Page 197 · 2025-01-04"))
        precondition(details.contains("Drawing · Page 198 · 2025-01-04"))
        let actions = controls(history).compactMap { $0 as? NSButton }
        for title in ["Preview","Go to entry"] {
            precondition(actions.filter { $0.title == title }.map(\.tag) == Array(0..<12))
        }
        click("Show more items",in:history)
        precondition(controls(history).contains { ($0 as? NSTextField)?.stringValue == "Chart · Page 209 · 2025-01-04" })
        precondition(!controls(history).contains { ($0 as? NSButton)?.title == "Show more items" })
        click("Preview",in:history)
        click("Back to details",in:history)
        click("Back to review",in:history)
        precondition(controls(history).contains { ($0 as? NSButton)?.title == "Move to…" })
        history.stop()
        print("PASS staged corrections, Undo, warning previews for same-entry drawings and pages, saved images in Details")
    }
}
