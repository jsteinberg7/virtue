import AppKit

// Never connect. Exercise only the offline catalog and native navigation.
@main struct CloudPickerCheck {
    @MainActor static func main() throws {
        BackgroundTestUI.configure(NSApplication.shared)
        let data = Data(#"""
        {"chatgpt":[{"name":"Model One","id":"one"},{"name":"Model Two","id":"two"}],
         "openai":[{"name":"API Model","id":"api"}],
         "anthropic":[{"name":"Other Model","id":"other"}]}
        """#.utf8)
        let catalog = try CloudCatalog(data:data)
        let sheet = CloudModelSheet(catalog:catalog,current:nil)
        let view = sheet.panel.contentView!
        let search = view.subviews.compactMap { $0 as? NSSearchField }.first!
        let account = view.subviews.compactMap { $0 as? NSSegmentedControl }.first!
        let table = view.subviews.compactMap { $0 as? NSScrollView }.first!.documentView as! NSTableView
        let connect = view.subviews.compactMap { $0 as? NSButton }.first { $0.title == "Connect" }!
        BackgroundTestUI.show(sheet.panel)
        view.layoutSubtreeIfNeeded()
        func selected() -> String? {
            guard table.selectedRow >= 0 else { return nil }
            let cell = table.view(atColumn:0,row:table.selectedRow,makeIfNecessary:true) as? NSTableCellView
            return cell?.textField?.stringValue
        }
        func type(_ query:String) {
            search.stringValue = query
            sheet.controlTextDidChange(Notification(name:NSControl.textDidChangeNotification,object:search))
        }
        precondition(table.numberOfRows == 2 && selected() == "Model One")
        let editor = NSTextView()
        precondition(sheet.control(search,textView:editor,doCommandBy:#selector(NSResponder.moveDown(_:))))
        precondition(selected() == "Model Two")
        precondition(sheet.control(search,textView:editor,doCommandBy:#selector(NSResponder.moveUp(_:))))
        precondition(selected() == "Model One")
        type("two")
        precondition(table.numberOfRows == 1 && selected() == "Model Two")
        type("invalid")
        precondition(table.numberOfRows == 0 && !connect.isEnabled)
        account.selectedSegment = 1
        account.sendAction(account.action,to:account.target)
        precondition(search.stringValue.isEmpty && selected() == "API Model" && connect.isEnabled)
        account.selectedSegment = 2
        account.sendAction(account.action,to:account.target)
        precondition(selected() == "Other Model" && sheet.confirmed == nil)
        print("PASS native model search, keyboard navigation, no results and account switching")
    }
}
