import AppKit

struct CloudCatalog {
    enum Account: String, CaseIterable {
        case chatgpt, openai, anthropic

        var title: String {
            switch self {
            case .chatgpt: return "ChatGPT"
            case .openai: return "OpenAI API"
            case .anthropic: return "Anthropic API"
            }
        }

        var provider: String { self == .anthropic ? "anthropic" : "openai" }
        var credentialType: String { self == .chatgpt ? "oauth" : "key" }
    }

    struct Choice {
        let account: Account
        let model: String
        let name: String
    }

    private struct Record: Decodable { let id, name: String }
    private let buckets: [String:[Record]]

    init(data: Data) throws {
        buckets = try JSONDecoder().decode([String:[Record]].self,from:data)
    }

    func choices(for account: Account, matching query: String) -> [Choice] {
        func normalized(_ text: String) -> String { text.lowercased().filter { $0.isLetter || $0.isNumber } }
        let term = normalized(query)
        return (buckets[account.rawValue] ?? []).compactMap { record in
            guard let model = OpenCodeAuth.cloudModel(provider:account.provider,id:record.id),
                  !record.name.isEmpty, term.isEmpty || normalized(record.name).contains(term) else { return nil }
            return Choice(account:account,model:model,name:record.name)
        }
    }
}

/// Only the native sheet can grant cloud access for this unlocked journal.
@MainActor
final class OpenCodePicker {
    private var localIDs = Set<String>()
    private var approvedCloud: CloudCatalog.Choice?
    private var sheet: CloudModelSheet?

    func reset() {
        localIDs.removeAll()
        approvedCloud = nil
        let previous = sheet
        sheet = nil
        previous?.cancel()
    }

    func updateLocalModels(_ models: [String]) {
        localIDs = Set(models.filter { $0.hasPrefix("opencode:lmstudio/") })
    }

    func useLocal() { approvedCloud = nil }

    func allows(_ model: String) -> Bool {
        approvedCloud?.model == model || localIDs.contains(model)
    }

    func credentials(for model: String) throws -> [String:Any] {
        guard let choice = approvedCloud, choice.model == model else { throw OpenCodeAuth.Failure.unavailable }
        return try OpenCodeAuth.credentials(for:model, requiring:choice.account.credentialType)
    }

    func connect(in window: NSWindow, completion: @escaping (String?,String?,String?) -> Void) {
        guard sheet == nil else { return }
        guard let url = Bundle.main.url(forResource:"models",withExtension:"json",subdirectory:"OpenCode"),
              let data = try? Data(contentsOf:url), let catalog = try? CloudCatalog(data:data) else {
            completion(nil,"The model list is missing. Reinstall Virtue.",nil)
            return
        }
        let picker = CloudModelSheet(catalog:catalog, current:approvedCloud)
        sheet = picker
        window.beginSheet(picker.panel) { [weak self, weak picker] response in
            guard let self, let picker, self.sheet === picker else { return }
            self.sheet = nil
            guard response == .OK, let choice = picker.confirmed else { return }
            self.approvedCloud = choice
            completion(choice.model,nil,choice.name)
        }
    }
}

@MainActor
final class CloudModelSheet: NSObject, NSTableViewDelegate, NSTableViewDataSource, NSSearchFieldDelegate {
    let panel = NSPanel(contentRect:NSRect(x:0,y:0,width:400,height:402),styleMask:[.titled,.fullSizeContentView],backing:.buffered,defer:false)
    private let catalog: CloudCatalog
    private let providers = NSSegmentedControl(labels:CloudCatalog.Account.allCases.map(\.title),
                                                trackingMode:.selectOne,target:nil,action:nil)
    private let search = NSSearchField()
    private let table = NSTableView()
    private let empty = NSTextField(labelWithString:"No matching models")
    private let notice = NSTextField(wrappingLabelWithString:"")
    private let submit = NSButton(title:"Connect",target:nil,action:nil)
    private var choices: [CloudCatalog.Choice] = []
    private(set) var confirmed: CloudCatalog.Choice?
    private var account: CloudCatalog.Account { CloudCatalog.Account.allCases[providers.selectedSegment] }

    init(catalog: CloudCatalog, current: CloudCatalog.Choice?) {
        self.catalog = catalog
        super.init()
        panel.isRestorable = false
        panel.title = "Choose a cloud model"
        panel.titleVisibility = .hidden
        let content = panel.contentView!
        func add(_ view:NSView, _ y:CGFloat, _ height:CGFloat, x:CGFloat = 22, width:CGFloat = 356) {
            view.frame = NSRect(x:x,y:y,width:width,height:height)
            content.addSubview(view)
        }
        let title = NSTextField(labelWithString:panel.title)
        title.font = .systemFont(ofSize:16,weight:.semibold)
        add(title,357,23)
        providers.segmentDistribution = .fillEqually
        providers.target = self
        providers.action = #selector(switchProvider)
        providers.selectedSegment = CloudCatalog.Account.allCases.firstIndex(of:current?.account ?? .chatgpt)!
        providers.setAccessibilityLabel("Provider")
        add(providers,316,28)
        search.placeholderString = "Search models"
        search.setAccessibilityLabel("Search models")
        search.delegate = self
        add(search,278,26)
        panel.initialFirstResponder = search

        let scroll = NSScrollView()
        scroll.hasVerticalScroller = true
        scroll.drawsBackground = false
        add(scroll,112,156,x:16,width:368)
        table.headerView = nil
        table.style = .inset
        table.backgroundColor = .clear
        table.rowHeight = 29
        table.intercellSpacing = NSSize(width:0,height:2)
        table.columnAutoresizingStyle = .lastColumnOnlyAutoresizingStyle
        table.addTableColumn(NSTableColumn(identifier:.init("Model")))
        table.delegate = self
        table.dataSource = self
        table.allowsEmptySelection = false
        table.target = self
        table.doubleAction = #selector(connect)
        table.setAccessibilityLabel("Models")
        table.frame = scroll.contentView.bounds
        scroll.documentView = table
        empty.alignment = .center
        empty.textColor = .secondaryLabelColor
        add(empty,181,20)
        notice.font = .systemFont(ofSize:12)
        notice.textColor = .secondaryLabelColor
        add(notice,56,48)
        let dismiss = NSButton(title:"Cancel",target:self,action:#selector(cancel))
        dismiss.keyEquivalent = "\u{1b}"
        submit.keyEquivalent = "\r"
        submit.target = self
        submit.action = #selector(connect)
        add(dismiss,18,28,x:188,width:90)
        add(submit,18,28,x:286,width:92)
        refresh(selecting:current?.model)
    }

    private func refresh(selecting model: String? = nil) {
        choices = catalog.choices(for:account,matching:search.stringValue)
        table.reloadData()
        empty.isHidden = !choices.isEmpty
        submit.isEnabled = !choices.isEmpty
        if !choices.isEmpty { select(choices.firstIndex { $0.model == model } ?? 0) }
        let provider = account == .anthropic ? "Anthropic" : "OpenAI"
        notice.stringValue = "\(provider) receives your chat history and any journal content used to answer." +
            (account == .chatgpt ? "" : " API charges may apply.")
        notice.textColor = .secondaryLabelColor
    }

    private func select(_ row: Int) {
        guard choices.indices.contains(row) else { return }
        table.selectRowIndexes(IndexSet(integer:row),byExtendingSelection:false)
        table.scrollRowToVisible(row)
    }

    @objc private func switchProvider() {
        search.stringValue = ""
        refresh()
        panel.makeFirstResponder(search)
    }

    func numberOfRows(in tableView: NSTableView) -> Int { choices.count }

    func tableView(_ tableView: NSTableView, viewFor tableColumn: NSTableColumn?, row: Int) -> NSView? {
        let cell = NSTableCellView()
        let name = NSTextField(labelWithString:choices[row].name)
        name.translatesAutoresizingMaskIntoConstraints = false
        cell.addSubview(name)
        cell.textField = name
        NSLayoutConstraint.activate([
            name.leadingAnchor.constraint(equalTo:cell.leadingAnchor),
            name.trailingAnchor.constraint(equalTo:cell.trailingAnchor),
            name.centerYAnchor.constraint(equalTo:cell.centerYAnchor)
        ])
        return cell
    }

    func controlTextDidChange(_ notification: Notification) { refresh() }

    func control(_ control:NSControl, textView:NSTextView, doCommandBy command:Selector) -> Bool {
        switch command {
        case #selector(NSResponder.moveDown(_:)): select(table.selectedRow+1)
        case #selector(NSResponder.moveUp(_:)): select(table.selectedRow-1)
        case #selector(NSResponder.insertNewline(_:)): connect()
        case #selector(NSResponder.cancelOperation(_:)): cancel()
        default: return false
        }
        return true
    }

    @objc func cancel() { panel.sheetParent?.endSheet(panel,returnCode:.cancel) }

    @objc private func connect() {
        guard let parent = panel.sheetParent, choices.indices.contains(table.selectedRow) else { return }
        let choice = choices[table.selectedRow]
        do {
            _ = try OpenCodeAuth.credentials(for:choice.model, requiring:choice.account.credentialType)
            confirmed = choice
            parent.endSheet(panel,returnCode:.OK)
        } catch {
            notice.stringValue = error.localizedDescription
            notice.textColor = .systemRed
        }
    }
}
