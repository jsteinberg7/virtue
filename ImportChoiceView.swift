import AppKit

/// Stays in the review sheet. Search retains title and date metadata only.
@MainActor final class ImportChoiceView: NSView, NSSearchFieldDelegate, NSTableViewDataSource, NSTableViewDelegate {
    private struct Target {
        let id, date, title, dateLabel, searchable: String
    }
    private let choose: (String) -> Void
    private let settingDate: Bool
    private let confirm = NSButton()
    private let calendar = NSDatePicker()
    private let field = NSDatePicker()
    private let search = NSSearchField()
    private let table = NSTableView()
    private let empty = NSTextField(labelWithString:"")
    private var targets = [Target]()
    private var filtered = [Target]()

    init(frame:NSRect, item:JournalImportReview.Annotation, entries:[JournalImport.Entry], choose:@escaping(String) -> Void) {
        self.choose = choose
        settingDate = item.kind == "undated"
        super.init(frame:frame)
        confirm.title = settingDate ? "Set date" : "Move to entry"
        confirm.bezelStyle = .rounded
        confirm.target = self
        confirm.action = #selector(submit)
        confirm.sizeToFit()
        addSubview(confirm)
        if settingDate {
            let entry = entries.first { ($0["id"] as? String) == item.entryID }
            setupCalendar(title:entry?["title"] as? String ?? "")
        } else {
            setupList(entries:entries, excluding:item.entryID)
        }
    }

    required init?(coder:NSCoder) { nil }
    func focus() { window?.makeFirstResponder(settingDate ? field : search) }

    // Use the same civil calendar for editing and serialization. Converting the
    // timestamp to UTC would move some users' selected dates by a day.
    private let gregorian = Calendar(identifier:.gregorian)
    private func setupCalendar(title:String) {
        let selection = Date()
        calendar.datePickerStyle = .clockAndCalendar
        field.datePickerStyle = .textFieldAndStepper
        for control in [calendar,field] {
            control.datePickerElements = [.yearMonthDay]
            control.calendar = gregorian
            control.dateValue = selection
            control.target = self
            control.action = #selector(dateChanged(_:))
            control.setAccessibilityLabel("Entry date")
            control.sizeToFit()
            addSubview(control)
        }
        let heading = NSTextField(labelWithString:title.isEmpty ? "Entry date" : title)
        heading.font = .systemFont(ofSize:14,weight:.semibold)
        heading.toolTip = heading.stringValue
        heading.lineBreakMode = .byTruncatingTail
        addSubview(heading)
        let left = (bounds.width - calendar.frame.width - 36 - 168)/2
        let x = left + calendar.frame.width + 36
        calendar.setFrameOrigin(NSPoint(x:left,y:bounds.midY-calendar.frame.height/2))
        heading.frame = NSRect(x:x,y:bounds.midY+28,width:bounds.width-x-10,height:21)
        field.setFrameOrigin(NSPoint(x:x,y:bounds.midY-10))
        confirm.setFrameOrigin(NSPoint(x:x-6,y:bounds.midY-58))
    }

    @objc private func dateChanged(_ sender:NSDatePicker) {
        let other = sender === calendar ? field : calendar
        other.dateValue = sender.dateValue
    }

    private func setupList(entries:[JournalImport.Entry], excluding current:String) {
        let format = DateFormatter()
        format.locale = Locale(identifier:"en_US_POSIX")
        format.calendar = gregorian
        format.dateFormat = "yyyy-MM-dd"
        targets = entries.compactMap { entry -> Target? in
            guard let id = entry["id"] as? String, !id.isEmpty, id != current,
                  let raw = entry["date"] as? String, raw.count == 10, let date = format.date(from:raw) else { return nil }
            let title = (entry["title"] as? String ?? "").trimmingCharacters(in:.whitespacesAndNewlines)
            let label = date.formatted(date:.abbreviated,time:.omitted)
            let keywords = [title, raw, label, date.formatted(date:.numeric,time:.omitted),
                            date.formatted(date:.long,time:.omitted)].joined(separator:" ")
            return Target(id:id,date:raw,title:title.isEmpty ? "Untitled" : title,dateLabel:label,searchable:keywords)
        }.sorted { $0.date > $1.date }

        search.frame = NSRect(x:4,y:bounds.height-30,width:bounds.width-8,height:26)
        search.placeholderString = "Search by title or date"
        search.setAccessibilityLabel("Find destination entry")
        search.maximumRecents = 0
        search.delegate = self
        search.autoresizingMask = [.width,.minYMargin]
        addSubview(search)
        confirm.setFrameOrigin(NSPoint(x:bounds.width-confirm.frame.width,y:0))
        confirm.autoresizingMask = [.minXMargin]

        let scroll = NSScrollView(frame:NSRect(x:2,y:36,width:bounds.width-4,height:bounds.height-73))
        scroll.hasVerticalScroller = true
        scroll.autohidesScrollers = true
        scroll.drawsBackground = false
        scroll.autoresizingMask = [.width,.height]
        table.headerView = nil
        table.backgroundColor = .clear
        table.style = .inset
        table.rowHeight = 28
        table.setAccessibilityLabel("Dated entries")
        let column = NSTableColumn(identifier:NSUserInterfaceItemIdentifier("entry"))
        column.width = scroll.contentSize.width
        column.resizingMask = .autoresizingMask
        table.addTableColumn(column)
        table.columnAutoresizingStyle = .uniformColumnAutoresizingStyle
        table.delegate = self
        table.dataSource = self
        table.target = self
        table.doubleAction = #selector(submit)
        scroll.documentView = table
        addSubview(scroll)
        empty.frame = NSRect(x:4,y:bounds.midY-9,width:bounds.width-8,height:18)
        empty.alignment = .center
        empty.textColor = .secondaryLabelColor
        empty.autoresizingMask = [.width,.minYMargin,.maxYMargin]
        addSubview(empty)
        filter()
    }

    func controlTextDidChange(_ notification:Notification) { filter() }

    private func filter() {
        let words = search.stringValue.split(whereSeparator:\.isWhitespace)
        filtered = words.isEmpty ? targets : targets.filter { target in
            words.allSatisfy { target.searchable.localizedStandardContains(String($0)) }
        }
        table.reloadData()
        empty.stringValue = targets.isEmpty ? "Set a date on a journal entry first." : "No matching entries"
        empty.isHidden = !filtered.isEmpty
        confirm.isEnabled = !filtered.isEmpty
        if !filtered.isEmpty { select(0) }
    }

    func numberOfRows(in tableView:NSTableView) -> Int { filtered.count }
    func tableView(_ tableView:NSTableView, viewFor column:NSTableColumn?, row:Int) -> NSView? {
        let target = filtered[row]
        let id = NSUserInterfaceItemIdentifier("destination")
        let cell = tableView.makeView(withIdentifier:id,owner:nil) as? DestinationCell ?? DestinationCell()
        cell.identifier = id
        cell.name.stringValue = target.title
        cell.name.toolTip = target.title
        cell.day.stringValue = target.dateLabel
        return cell
    }

    func tableViewSelectionDidChange(_ notification:Notification) {
        confirm.isEnabled = filtered.indices.contains(table.selectedRow)
    }

    private func select(_ index:Int) {
        guard filtered.indices.contains(index) else { return }
        table.selectRowIndexes(IndexSet(integer:index),byExtendingSelection:false)
        table.scrollRowToVisible(index)
    }

    func control(_ control:NSControl, textView:NSTextView, doCommandBy command:Selector) -> Bool {
        switch command {
        case #selector(moveUp(_:)): select(table.selectedRow-1)
        case #selector(moveDown(_:)): select(table.selectedRow+1)
        case #selector(insertNewline(_:)): submit()
        default: return false
        }
        return true
    }

    @objc private func submit() {
        guard confirm.isEnabled else { return }
        if settingDate {
            let date = gregorian.dateComponents([.year,.month,.day],from:field.dateValue)
            guard let year = date.year, (1...9999).contains(year), let month = date.month, let day = date.day else { return }
            choose(String(format:"%04d-%02d-%02d",year,month,day))
        } else if filtered.indices.contains(table.selectedRow) {
            choose(filtered[table.selectedRow].id)
        }
    }

    private final class DestinationCell: NSTableCellView {
        let name = NSTextField(labelWithString:"")
        let day = NSTextField(labelWithString:"")
        init() {
            super.init(frame:NSRect(x:0,y:0,width:400,height:28))
            name.lineBreakMode = .byTruncatingTail
            name.frame = NSRect(x:4,y:5,width:274,height:18)
            name.autoresizingMask = [.width]
            day.font = .systemFont(ofSize:12)
            day.textColor = .secondaryLabelColor
            day.alignment = .right
            day.frame = NSRect(x:280,y:5,width:116,height:18)
            day.autoresizingMask = [.minXMargin]
            addSubview(name)
            addSubview(day)
        }
        required init?(coder:NSCoder) { nil }
    }
}
