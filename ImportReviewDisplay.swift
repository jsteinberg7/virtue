import AppKit

/// The review and its previews stay inside the import sheet. Closing the sheet
/// must release any staged media before the temporary volume is unmounted.
@MainActor final class ImportReviewDisplay: NSView {
    typealias Item = JournalImportReview.Annotation
    struct Report {
        let review: JournalImportReview
        var imported: String? = nil
        var movable: Set<String> = []
        var undatedTitles: [String:String] = [:]
        var comparison: [(String,String)] = []
        var extraDetails: [(String,String)] = []

        func canMove(_ item:Item) -> Bool {
            item.src != nil && item.blockID.map(movable.contains) == true
        }

        func isSavedImage(_ item:Item) -> Bool {
            (item.kind == "chart" || item.kind == "diagram") && !item.date.isEmpty &&
                item.mediaType == "image" && item.src?.isEmpty == false && !canMove(item)
        }
    }

    private final class Document: NSView {
        override var isFlipped: Bool { true }
    }

    private var reports: [Report]
    private(set) var draft: JournalImport?
    private var previous: [JournalImport] = []
    private var choice: ImportChoiceView?
    private let undoButton = NSButton(title:"Undo",target:nil,action:nil)
    var previewChanged: ((Int,Bool) -> Void)?
    private var correctionError: String?

    private let directory: URL
    private let unavailable: Int
    private let scroll = NSScrollView()
    private let body = Document()
    private let caption = NSTextField(labelWithString:"")
    private let toggle = NSButton(title:"Details",target:nil,action:nil)
    private var expanded: ImportMediaPreview?
    private var items = [Item]()
    private var limits = [Int:Int]()
    private var detailLimits = [Int:Int]()
    private var savedOffset = NSPoint.zero
    private var showingDetails = false
    private var top: CGFloat = 0
    private var width: CGFloat { body.frame.width - 24 }
    private let canJump: Bool
    enum Action { case jump, date, move }
    private(set) var destination: Item?
    private(set) var action: Action = .jump
    private var actions = [Action]()

    init(reports:[Report], mediaDirectory:URL, history:Bool = false, unavailable:Int = 0) {
        self.reports = reports
        directory = mediaDirectory
        self.unavailable = unavailable
        canJump = history
        super.init(frame:NSRect(x:0,y:0,width:456,height:290))
        toggle.target = self
        toggle.action = #selector(toggleReviewDetails)
        toggle.bezelStyle = .accessoryBarAction
        toggle.controlSize = .small
        toggle.frame = NSRect(x:364,y:264,width:92,height:24)
        toggle.autoresizingMask = [.minYMargin]
        addSubview(toggle)
        caption.frame = NSRect(x:2,y:266,width:354,height:19)
        caption.autoresizingMask = [.minYMargin]
        caption.font = .systemFont(ofSize:12,weight:.medium)
        caption.textColor = .secondaryLabelColor
        caption.lineBreakMode = .byTruncatingMiddle
        addSubview(caption)
        scroll.frame = NSRect(x:0,y:0,width:bounds.width,height:256)
        scroll.autoresizingMask = [.height]
        scroll.hasVerticalScroller = true
        scroll.autohidesScrollers = true
        scroll.drawsBackground = false
        scroll.wantsLayer = true
        scroll.layer?.cornerRadius = 10
        scroll.layer?.masksToBounds = true
        body.frame.size.width = scroll.contentSize.width
        body.setAccessibilityLabel("Import review")
        scroll.documentView = body
        addSubview(scroll)
        render()
    }

    convenience init(preview:JournalImport) {
        self.init(reports:[Self.previewReport(preview)],mediaDirectory:preview.attachments)
        draft = preview
        undoButton.bezelStyle = .accessoryBarAction
        undoButton.controlSize = .small
        undoButton.target = self
        undoButton.action = #selector(undoCorrection)
        undoButton.frame = NSRect(x:292,y:264,width:68,height:24)
        undoButton.autoresizingMask = [.minYMargin]
        undoButton.toolTip = "Undo last import change"
        undoButton.isHidden = true
        addSubview(undoButton)
        render()
    }

    required init?(coder:NSCoder) { nil }

    // Derived for this sheet only. No additional titles or excerpts are persisted.
    private static func previewReport(_ document:JournalImport) -> Report {
        let entries = document.entries
        var titles = [String:String](), movable = Set<String>()
        let groups = ["Recovered media","Recovered pages","Recovered drawings","Recovered charts"]
        for entry in entries {
            guard let id = entry["id"] as? String, entry["date"] as? String == "",
                  let title = entry["title"] as? String else { continue }
            if groups.contains(title) {
                for block in entry["blocks"] as? [JournalImport.Entry] ?? [] {
                    if let key = block["id"] as? String, block["type"] as? String == "media",
                       (block["items"] as? [JournalImport.Entry])?.count == 1 { movable.insert(key) }
                }
            } else {
                titles[id] = title
            }
        }
        var sample = entries.prefix(4).map { entry in
            let title = entry["title"] as? String ?? ""
            let day = entry["date"] as? String ?? ""
            return day + "   " + title.prefix(60)
        }
        if entries.count > sample.count { sample.append("…") }
        return Report(review:document.review,movable:movable,undatedTitles:titles,
                      extraDetails:[("Entry preview",sample.joined(separator:"\n"))])
    }

    @objc private func chooseCorrection(_ sender:NSButton) {
        guard let draft, choice == nil else { return }
        let item = items[sender.tag]
        let isDate = actions[sender.tag] == .date
        let picker = ImportChoiceView(frame:scroll.frame,item:item,entries:draft.entries) { [weak self] value in
            guard let self, var updated = self.draft, self.choice != nil else { return }
            do {
                if isDate { try updated.setImportDate(entryID:item.entryID, day:value) }
                else if let block = item.blockID {
                    try updated.placeImportItem(entryID:item.entryID,blockID:block,destinationID:value)
                } else { return }
                self.previous.append(draft)
                self.draft = updated
                self.correctionError = nil
            } catch { self.correctionError = error.localizedDescription }
            self.refreshDraft()
        }
        choice = picker
        scroll.isHidden = true
        header(isDate ? "Choose entry date" : "Move to end of entry",button:"Back to review")
        previewChanged?(draft.entries.count,true)
        addSubview(picker)
        picker.focus()
    }

    @objc private func undoCorrection() {
        guard let last = previous.popLast() else { return }
        draft = last
        correctionError = nil
        refreshDraft()
    }

    private func refreshDraft() {
        guard let draft else { return }
        let offset = scroll.contentView.bounds.origin
        choice?.removeFromSuperview()
        choice = nil
        scroll.isHidden = false
        reports = [Self.previewReport(draft)]
        previewChanged?(draft.entries.count,false)
        render(offset:correctionError == nil ? offset : .zero)
        window?.makeFirstResponder(toggle)
    }

    func stop() {
        expanded?.stop()
        for case let thumbnail as ImportMediaPreview in body.subviews { thumbnail.stop() }
    }

    private func header(_ text:String, button:String) {
        undoButton.isHidden = previous.isEmpty || button != "Details"
        caption.frame.size.width = undoButton.isHidden ? 354 : 280
        caption.stringValue = text
        caption.toolTip = text
        toggle.title = button
    }

    @objc private func toggleReviewDetails() {
        if choice != nil { refreshDraft(); return }
        if let expanded {
            expanded.stop()
            expanded.removeFromSuperview()
            self.expanded = nil
            scroll.isHidden = false
            header(source,button:showingDetails ? "Back to review" : "Details")
            return
        }
        if !showingDetails { savedOffset = scroll.contentView.bounds.origin }
        showingDetails.toggle()
        render(offset:showingDetails ? .zero : savedOffset)
    }

    private var source:String {
        reports.count == 1 ? reports[0].review.sourceName : "\(reports.count) imports"
    }

    private func render(offset:NSPoint = .zero) {
        stop()
        body.subviews = []
        items.removeAll()
        actions.removeAll()
        header(source,button:showingDetails ? "Back to review" : "Details")
        top = 4
        if let correctionError { section("Couldn’t apply change",correctionError) }
        for (index,report) in reports.enumerated() {
            if let date = report.imported {
                section(report.review.sourceName, date)
            }
            let review = report.review
            let groups = review.annotationGroups.filter { group in
                group.allSatisfy(report.isSavedImage) == showingDetails
            }
            let summary = showingDetails ? [] : review.summarySections
            if showingDetails {
                for (label,detail) in report.extraDetails + review.sections where !detail.isEmpty {
                    section(label,detail)
                }
                if !groups.isEmpty { section("Saved images") }
            } else {
                for (label,detail) in report.comparison { section(label,detail) }
                if let (label,detail) = summary.first { section(label,detail) }
            }
            let start = items.count
            var remaining = (showingDetails ? detailLimits : limits)[index,default:12]
            for group in groups {
                if remaining == 0 { break }
                let previews = group.drop(while: { $0.kind == "missingDrawing" })
                // If the page would end on a warning, include its first preview.
                if !previews.isEmpty && previews.startIndex == remaining { remaining += 1 }
                for item in group.prefix(remaining) {
                    row(item, report:report, previews:previews)
                    remaining -= 1
                }
            }
            if !groups.isEmpty { top += 6 }
            if groups.reduce(0, { $0 + $1.count }) > items.count - start {
                let more = NSButton(title:"Show more items",target:self,action:#selector(moreItems(_:)))
                more.tag = index
                more.controlSize = .small
                more.frame = NSRect(x:10,y:top,width:132,height:24)
                body.addSubview(more)
                top += 32
            }
            for (label,detail) in summary.dropFirst() { section(label,detail) }
        }
        if unavailable > 0 {
            section("Review unavailable",unavailable == 1 ? "One import has no saved report." : "\(unavailable) imports have no saved report.")
        }
        body.frame.size.height = top + 4
        body.scroll(offset)
    }

    @objc private func moreItems(_ sender:NSButton) {
        if showingDetails { detailLimits[sender.tag,default:12] += 12 }
        else { limits[sender.tag,default:12] += 12 }
        render(offset:scroll.contentView.bounds.origin)
    }

    private func section(_ label:String, _ detail:String = "") {
        let title = NSTextField(labelWithString:label)
        title.font = .systemFont(ofSize:13,weight:.semibold)
        title.lineBreakMode = .byTruncatingMiddle
        title.frame = NSRect(x:12,y:top,width:width,height:18)
        body.addSubview(title)
        if detail.isEmpty { top += 24; return }
        let copy = NSTextField(wrappingLabelWithString:detail)
        copy.font = .systemFont(ofSize:13)
        copy.textColor = .secondaryLabelColor
        copy.isSelectable = true
        let size = copy.cell?.cellSize(forBounds:NSRect(x:0,y:0,width:width,height:100_000))
        copy.frame = NSRect(x:12,y:top+21,width:width,height:ceil(size?.height ?? 18)+2)
        body.addSubview(copy)
        top = copy.frame.maxY + 12
    }

    private func labels(_ item:Item, previews:ArraySlice<Item> = []) -> (String,String) {
        let page = item.page.map { "Page \($0)" }
        let when = item.date.isEmpty ? "" : " · " + item.date
        switch item.kind {
        case "recoveredMedia":
            let file = item.name.flatMap { $0.isEmpty ? nil : $0 } ?? (item.mediaType == "audio" ? "Audio clip" : "Video")
            return (file,item.date.isEmpty ? "Recovered media · Original position unknown" : "Placed in entry" + when)
        case "sourcePage": return ((page ?? "Source page") + when,"Full page saved as an image")
        case "missingDrawing":
            guard let first = previews.first else { return ("Missing drawing?" + when,"Check this entry in the original document.") }
            if previews.contains(where: { $0.kind == "diagram" }) {
                let what = previews.count == 1 ? "drawing" : "images"
                return ("Check drawing" + when,"No separate image matched. Check the saved \(what) for missing parts.")
            }
            let whereToLook = previews.count == 1 ? (first.page.map { "page \($0)" } ?? "the saved page") : "the saved pages"
            return ("Check drawing" + when,"No separate image matched. Look for the drawing on \(whereToLook).")
        case "reviewHeading":
            return ("Check title" + when,"Long heading · Check where the writing begins.")
        case "undated": return ("Undated entry","The heading didn’t provide a complete date.")
        default:
            let label = item.kind == "chart" ? "Chart" : "Drawing"
            return (label + (page.map { " · " + $0 } ?? "") + when,
                    item.date.isEmpty ? "Saved separately · Original position unknown" : "Saved as an image")
        }
    }

    private func row(_ item:Item, report:Report, previews:ArraySlice<Item>) {
        let index = items.count
        items.append(item)
        let movable = report.canMove(item)
        let isDate = item.kind == "undated"
        actions.append(isDate ? .date : movable ? .move : .jump)
        var (title,detail) = labels(item,previews:previews)
        if isDate {
            if let heading = report.undatedTitles[item.entryID], !heading.isEmpty { title = heading }
            if draft != nil || canJump { detail = "Undated · Choose a date to place this entry." }
        }
        let y = top
        let background = NSBox()
        background.boxType = .custom
        background.borderWidth = 0
        background.cornerRadius = 8
        background.fillColor = .quaternarySystemFill
        background.frame = NSRect(x:5,y:y,width:body.frame.width-10,height:66)
        body.addSubview(background)
        let thumb = NSRect(x:13,y:y+8,width:70,height:50)
        let media = item.kind != "missingDrawing" && item.kind != "reviewHeading" && !isDate
        if let path = item.src, let kind = item.mediaType, media {
            let preview = ImportMediaPreview(mediaDirectory:directory,path:path,kind:kind)
            preview.frame = thumb
            body.addSubview(preview)
            let button = NSButton(title:"",target:self,action:#selector(previewItem(_:)))
            button.isBordered = false
            button.tag = index
            button.frame = thumb
            button.toolTip = "Preview " + title
            button.setAccessibilityLabel("Preview " + title)
            body.addSubview(button)
        } else {
            let symbol = isDate ? "calendar.badge.exclamationmark" : item.kind == "reviewHeading" ? "textformat.size" : "exclamationmark.triangle"
            let icon = NSImageView()
            icon.image = NSImage(systemSymbolName:symbol,accessibilityDescription:nil)
            icon.contentTintColor = .secondaryLabelColor
            icon.frame = thumb
            body.addSubview(icon)
        }

        var right = body.frame.width - 12
        func action(_ text:String, _ selector:Selector) {
            let button = NSButton(title:text,target:self,action:selector)
            button.tag = index
            button.controlSize = .small
            button.sizeToFit()
            right -= button.frame.width
            button.setFrameOrigin(NSPoint(x:right,y:y+33-button.frame.height/2))
            button.setAccessibilityLabel(text + " · " + title)
            body.addSubview(button)
            right -= 6
        }
        if draft != nil && (movable || isDate) {
            action(movable ? "Move to…" : "Set date…",#selector(chooseCorrection(_:)))
        } else if canJump && !item.entryID.isEmpty {
            let label = actions[index] == .date ? "Set date…" : movable ? "Move to…" : "Go to entry"
            action(label,#selector(jump(_:)))
        }
        if item.src != nil && item.mediaType != nil { action("Preview",#selector(previewItem(_:))) }
        let name = NSTextField(labelWithString:title)
        name.font = .systemFont(ofSize:13,weight:.medium)
        name.frame = NSRect(x:92,y:y+7,width:right-94,height:18)
        name.lineBreakMode = .byTruncatingMiddle
        name.toolTip = title
        body.addSubview(name)
        let note = NSTextField(wrappingLabelWithString:media && item.src == nil ? "Attachment unavailable" : detail)
        note.textColor = .secondaryLabelColor
        note.font = .systemFont(ofSize:11)
        note.frame = NSRect(x:92,y:y+27,width:right-94,height:34)
        body.addSubview(note)
        top += 72
    }

    @objc private func previewItem(_ sender:NSButton) {
        let item = items[sender.tag]
        guard let path = item.src, let type = item.mediaType else { return }
        let view = ImportMediaPreview(mediaDirectory:directory,path:path,kind:type,expanded:true)
        header(labels(item).0,button:showingDetails ? "Back to details" : "Back to review")
        scroll.isHidden = true
        view.frame = scroll.frame
        view.autoresizingMask = [.height]
        addSubview(view)
        expanded = view
        window?.makeFirstResponder(toggle)
    }

    @objc private func jump(_ sender:NSButton) {
        guard canJump, let sheet = window, let parent = sheet.sheetParent else { return }
        destination = items[sender.tag]
        action = actions[sender.tag]
        parent.endSheet(sheet,returnCode:.OK)
    }
}
