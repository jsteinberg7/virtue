import AppKit

@main struct ImportChoiceCheck {
    @MainActor static func main() {
        let app = NSApplication.shared
        BackgroundTestUI.configure(app)
        app.finishLaunching()
        let box = NSRect(x:0,y:0,width:456,height:226)
        let window = BackgroundTestWindow(contentRect:box,styleMask:[.titled],backing:.buffered,defer:false)
        BackgroundTestUI.show(window)
        let entries: [JournalImport.Entry] = [
            ["id":"a","title":"Café walk","date":"2024-03-18","blocks":[["text":"Never match this"]]],
            ["id":"b","title":"Spring walk","date":"2025-03-18"],
            ["id":"c","title":"Undated","date":""],
            ["id":"d","title":"Photo album","date":"2026-03-01"]
        ]
        var values = [String]()
        let target = JournalImportReview.Annotation(kind:"diagram",entryID:"d",date:"2026-03-01")
        let move = ImportChoiceView(frame:box,item:target,entries:entries) { values.append($0) }
        window.contentView!.addSubview(move)
        move.focus()
        let table = (move.subviews.compactMap { $0 as? NSScrollView }.first!.documentView as! NSTableView)
        let search = move.subviews.compactMap { $0 as? NSSearchField }.first!
        let confirm = move.subviews.compactMap { $0 as? NSButton }.first!
        func query(_ value:String) {
            search.stringValue = value
            move.controlTextDidChange(Notification(name:NSControl.textDidChangeNotification,object:search))
        }
        precondition(table.numberOfRows == 2 && table.selectedRow == 0 && values.isEmpty)
        query("Never match this")
        precondition(!confirm.isEnabled && table.numberOfRows == 0)
        query("cafe 2024")
        precondition(confirm.isEnabled && table.numberOfRows == 1)
        confirm.performClick(nil)
        precondition(values == ["a"])
        query("2025-03-18")
        precondition(table.numberOfRows == 1)
        confirm.performClick(nil)
        precondition(values == ["a","b"])
        query("walk")
        let editor = NSTextView()
        _ = move.control(search,textView:editor,doCommandBy:#selector(NSResponder.moveDown(_:)))
        _ = move.control(search,textView:editor,doCommandBy:#selector(NSResponder.insertNewline(_:)))
        precondition(values.last == "a")
        move.removeFromSuperview()

        let undated = JournalImportReview.Annotation(kind:"undated",entryID:"c",date:"")
        let dates = ImportChoiceView(frame:box,item:undated,entries:entries) { values.append($0) }
        window.contentView!.addSubview(dates)
        dates.focus()
        let controls = dates.subviews.compactMap { $0 as? NSDatePicker }
        let calendar = controls.first { $0.datePickerStyle == .clockAndCalendar }!
        let field = controls.first { $0.datePickerStyle == .textFieldAndStepper }!
        let save = dates.subviews.compactMap { $0 as? NSButton }.first!
        precondition(calendar.frame.maxX < field.frame.minX && field.frame.minY > save.frame.maxY)
        for picker in controls {
            picker.dateValue = Calendar(identifier:.gregorian).date(from:DateComponents(year:2024,month:2,day:29))!
            picker.sendAction(picker.action,to:picker.target)
            precondition(calendar.dateValue == field.dateValue)
        }
        precondition(values.count == 3)
        save.performClick(nil)
        precondition(values.last == "2024-02-29")
        dates.removeFromSuperview()
        let noTargets = ImportChoiceView(frame:box,item:target,entries:[entries[2]]) { _ in fatalError() }
        precondition(noTargets.subviews.compactMap { $0 as? NSTextField }.contains { !$0.isHidden && $0.stringValue.contains("Set a date") })
        print("PASS no destinations, title and date search, source exclusion, keyboard selection, calendar and leap day")
    }
}
