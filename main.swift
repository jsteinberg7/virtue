import AppKit
import WebKit
import UniformTypeIdentifiers

let fm = FileManager.default
let testingReflection = CommandLine.arguments.contains("--reflection-smoke-test")
let testing = testingReflection || CommandLine.arguments.contains("--smoke-test")
let legacyRoot = testing ? fm.temporaryDirectory.appendingPathComponent(UUID().uuidString) : fm.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("Virtue")
let vault = JournalVault(legacy: legacyRoot)
var root: URL { vault.root }
var page: URL { root.appendingPathComponent("Web/index.html") }
func jsLiteral(_ value: Any) throws -> String {
    String(decoding: try JSONSerialization.data(withJSONObject: value, options: .fragmentsAllowed), as: UTF8.self)
}

final class JournalView: WKWebView {
    let editHistory = EditorUndoManager()
    var onDrop: (([URL], NSPoint) -> Void)?
    private func files(_ info: NSDraggingInfo) -> [URL] {
        info.draggingPasteboard.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL] ?? []
    }
    override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
        files(sender).isEmpty ? super.draggingEntered(sender) : .copy
    }
    override func draggingUpdated(_ sender: NSDraggingInfo) -> NSDragOperation {
        files(sender).isEmpty ? super.draggingUpdated(sender) : .copy
    }
    override func prepareForDragOperation(_ sender: NSDraggingInfo) -> Bool {
        files(sender).isEmpty ? super.prepareForDragOperation(sender) : true
    }
    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        let urls = files(sender)
        guard !urls.isEmpty else { return super.performDragOperation(sender) }
        var point = convert(sender.draggingLocation, from: nil)
        if !isFlipped { point.y = bounds.height - point.y }
        onDrop?(urls, point)
        return true
    }
}

final class App: NSObject, NSApplicationDelegate, WKScriptMessageHandler, WKNavigationDelegate {
    var window: NSWindow!
    var web: JournalView!
    var onboarding: FirstJournalSetup?
    let ideaReceiver = IdeaReceiver()
    var ideaRefreshTask: Task<Void,Never>?
    var setupBackupOnOpen = false
    var importBusy = false {
        didSet {
            if oldValue && !importBusy, let setup = onboarding {
                DispatchQueue.main.async { setup.importFinished() }
            }
        }
    }
    var importActivity: ImportActivity?
    var importCancelledForPrivacy = false
    var backupBusy = false
    var enablingLibraryProtection = false
    var indentMenuItem: NSMenuItem?
    var minimapMenuItem: NSMenuItem?
    var appearanceItems: [NSMenuItem] = []
    var appearanceChoice = "system"
    private static let zoomSteps = [75, 80, 90, 100, 110, 125, 150, 175, 200]
    private static let minimapWidths = 45...360
    var shortcuts: KeyboardShortcuts!
    private(set) var drawingOpen = false
    let openCodePicker = OpenCodePicker()
    func isOpenCodeModelAuthorized(_ model: String) -> Bool {
        vault.accessible && !loadingJournal && openCodePicker.allows(model)
    }
    let editorDefaults = testing ? UserDefaults(suiteName: "Virtue.ZoomFixture." + legacyRoot.lastPathComponent)! : .standard
    lazy var automaticBackupSetup = AutoBackupSetup(defaults: editorDefaults)
    lazy var touchIDUnlock = TouchIDUnlockUI(app: self)
    var sessionBackups: WritingSessionBackup?
    var failedChatSaves: Set<String> = []
    private var chatHistoryReads: [String:Task<Void,Never>] = [:]
    private var chatHistoryRevision = 0
    var backupUploadProbe = BackupUploadProbe()
    var localAgentServer: LocalAgentServer?
    var localRelatedSearches: [UUID:Task<[[String:String]],Error>] = [:]
    var backupSetupError: BackupProblem?
    var changingBackupSettings = false
    var savedWritingRevision = 0
    private var zoomPercent: Int {
        let saved = editorDefaults.integer(forKey: "editorZoomPercent")
        return Self.zoomSteps.contains(saved) ? saved : 100
    }
    private var paragraphIndentEnabled: Bool {
        testing || (UserDefaults.standard.object(forKey:"paragraphIndent") as? Bool ?? true)
    }
    private var bookmarkTask: Task<Void, Never>?
    private var bookmarkRequestID: String?
    private var pendingBookmark: (navigation: WKNavigation, journalID: String, target: JournalLibrary.BookmarkReference)?
    var attachmentReviews: [UUID:Task<Void,Never>] = [:]
    var reflectionTask: Task<Void, Never>?
    var reflectionRequestID: String?
    var chatAgentQuestion: String?
    var chatAgentAuthorizedCall: (name:String,args:[String:Any],previousAssistant:String?)?
    var songSearchTask: Task<Void, Never>?
    private var songMetadataTasks: [String:Task<Void,Never>] = [:]
    let photosLibrary = PhotosLibrary()
    private let photoSuggestions = SameDayPhotoSuggestions()
    private var suggestionSession: (request:String, journal:String, entry:String, options:[String:String])?
    private var suggestionsEnabled: Bool {
        editorDefaults.object(forKey:"photoSuggestionsEnabled") as? Bool ?? true
    }
    private let photoThumbnails = PhotoThumbnails()
    private let galleryImages = PhotoThumbnails(timeoutSeconds:90, load:LocalPhotoImage.gallery)
    private var galleryRequest: String?
    private let mediaFilePicker = MediaFilePicker()
    private var mediaGeneration = UUID()
    lazy var songPlayback = SongPlaybackController(apple:AppleSongPlayback(), spotify:SpotifySongPlayback(), preview:AppleSongPreview())
    private var entryPhotoIDs: [String:Set<String>] = [:]
    private var entryDays: [String:String] = [:]
    var library: JournalLibrary!
    var loadingJournal = true
    let editorAutosave = EditorAutosave()
    var lastSaveFailed = false
    var focusRequested = false
    var focusOwnsFullscreen = false
    var changingFullscreen = false
    var presentationBeforeFocus: NSApplication.PresentationOptions?
    func applicationDidFinishLaunching(_ notification: Notification) {
        if testing {
            #if PROTECTED_IMPORT_TEST
            let timeout: TimeInterval = 360
            #else
            let timeout: TimeInterval = testingReflection ? 600 : 140
            #endif
            DispatchQueue.main.asyncAfter(deadline:.now() + timeout) {
                FileHandle.standardError.write(Data("Virtue timed out in the sample library.\n".utf8))
                exit(1)
            }
        }
        do {
            guard let resources = Bundle.main.resourceURL else { throw CocoaError(.fileNoSuchFile) }
            shortcuts = try KeyboardShortcuts(catalogURL: resources.appendingPathComponent("Web/shortcuts.json"), defaults: editorDefaults)
        } catch {
            alert("Virtue couldn’t load its keyboard shortcuts. " + error.localizedDescription)
            NSApp.terminate(nil)
            return
        }
        let saved = testing ? nil : UserDefaults.standard.string(forKey:"appearance")
        applyAppearance(saved ?? "system")
        launchWithVault()
    }
    func webConfiguration(handler: WKScriptMessageHandler) throws -> WKWebViewConfiguration {
        let config = WKWebViewConfiguration()
        config.writingToolsBehavior = .none
        config.websiteDataStore = .nonPersistent()
        let bindings = "window.virtueShortcutCatalog = " + (try jsLiteral(shortcuts.catalog))
            + "; window.virtueShortcutOverrides = " + (try jsLiteral(shortcuts.overrides))
            + "; window.virtueAppleMusicAvailable = " + String(AppleSongPlayback.isConfigured)
        config.userContentController.addScriptMessageHandler(ReferenceBridge(), contentWorld:.page, name:"references")
        config.userContentController.addUserScript(WKUserScript(source: bindings, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        config.userContentController.add(handler, name: "journal")
        return config
    }
    func openJournalWindow() throws {
        loadingJournal = true
        lastSaveFailed = false
        OpenCodeHost.removeAbandonedTurns(at:root)
        library = JournalLibrary(root:root)
        try fm.createDirectory(at: root, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        try library.load()
        try fm.createDirectory(at: root.appendingPathComponent("media"), withIntermediateDirectories: true)
        guard let resources = Bundle.main.resourceURL else { throw CocoaError(.fileNoSuchFile) }
        let assets = resources.appendingPathComponent("Web").standardizedFileURL
        guard let paths = fm.enumerator(atPath: assets.path) else { throw CocoaError(.fileReadNoSuchFile) }
        for case let path as String in paths {
            let file = assets.appendingPathComponent(path)
            guard try file.resourceValues(forKeys:[.isRegularFileKey]).isRegularFile == true else { continue }
            let dest = root.appendingPathComponent("Web").appendingPathComponent(path)
            try fm.createDirectory(at:dest.deletingLastPathComponent(), withIntermediateDirectories:true)
            try Data(contentsOf:file).write(to:dest, options:.atomic)
        }
        guard fm.isReadableFile(atPath:page.path) else { throw CocoaError(.fileReadNoSuchFile) }
        let config = try webConfiguration(handler:self)
        web = JournalView(frame: .zero, configuration: config)
        web.pageZoom = CGFloat(zoomPercent) / 100
        web.setValue(false, forKey: "drawsBackground")
        web.navigationDelegate = self
        web.allowsLinkPreview = false
        web.registerForDraggedTypes([.fileURL])
        web.onDrop = { [weak self] urls, point in self?.attach(urls, point: point) }
        // A fullscreen callback from the old lock window cannot settle this one.
        changingFullscreen = false
        window = journalWindow(width:1060,height:760)
        window.title = "Virtue"
        window.delegate = self
        if !testing { window.collectionBehavior.insert(.fullScreenPrimary) }
        window.minSize = NSSize(width: 660,height: 470)
        window.appearance = nil
        window.backgroundColor = .windowBackgroundColor
        window.contentView = web
        if !testing { window.center() }
        menu()
        presentJournalWindow()
        if testing { window.makeFirstResponder(web) }
        web.loadFileURL(page, allowingReadAccessTo: root)
    }
    func journalWindow(width: CGFloat, height: CGFloat) -> NSWindow {
        let rect = NSRect(x:0,y:0,width:width,height:height)
        let style: NSWindow.StyleMask = [.titled,.closable,.miniaturizable,.resizable]
        if testing { return BackgroundTestWindow(contentRect:rect,styleMask:style,backing:.buffered,defer:false) }
        return NSWindow(contentRect:rect,styleMask:style,backing:.buffered,defer:false)
    }
    func presentJournalWindow() {
        if testing {
            BackgroundTestUI.show(window)
        } else {
            window.makeKeyAndOrderFront(nil)
            NSApp.activate(ignoringOtherApps: true)
        }
    }
    func menu() {
        let bar = NSMenu()
        func group(_ title: String) -> NSMenu {
            let item = NSMenuItem(); bar.addItem(item); item.submenu = NSMenu(title: title); return item.submenu!
        }
        shortcuts.menuItems.removeAll()
        func shortcut(_ menu: NSMenu, _ title: String, _ command: String) {
            let item = menu.addItem(withTitle: title, action: #selector(runCommand(_:)), keyEquivalent: "")
            item.representedObject = command
            item.target = self
            shortcuts.bind(item, to: command)
        }
        let appMenu = group("Virtue")
        shortcut(appMenu, "Settings…", "settings")
        shortcut(appMenu, "Keyboard Shortcuts…", "keyboard-shortcuts")
        appMenu.addItem(.separator())
        shortcuts.bind(appMenu.addItem(withTitle: "Quit Virtue", action: #selector(NSApplication.terminate(_:)), keyEquivalent: ""), to: "quit")
        let file = group("File")
        shortcut(file, "New Entry", "new")
        shortcut(file, "New Zen Entry", "newFocus")
        shortcut(file, "Delete Entry…", "delete-entry")
        shortcut(file, "Switch Journal…", "journals")
        shortcut(file, "New Journal…", "newJournal")
        shortcut(file, "Import as New Journal…", "import")
        shortcut(file, "Import New Entries into Current Journal…", "import-new")
        shortcut(file, "Verify Import…", "verify-import")
        shortcut(file, "Import Reviews…", "import-reviews")
        shortcut(file, "Insert Inline Media…", "media")
        shortcut(file, "Draw…", "drawing")
        shortcut(file, "Insert Entry Reference…", "reference")
        shortcut(file, "Copy Entry or Passage Link", "copy-reference")
        shortcut(file, "Entry Photos and Files…", "entry-attachments")
        shortcut(file, "Add Song…", "song")
        addVaultMenuItems(to: file)
        addBackupMenuItems(to: file)
        file.addItem(.separator())
        shortcuts.bind(file.addItem(withTitle: "Close Window", action: #selector(NSWindow.performClose(_:)), keyEquivalent: ""), to: "closeWindow")
        let edit = group("Edit")
        for (title, id) in [("Undo","undo"),("Redo","redo"),("Cut","cut"),("Copy","copy"),("Paste","paste"),("Select All","selectAll")] {
            let item = edit.addItem(withTitle: title, action: NSSelectorFromString(id + ":"), keyEquivalent: "")
            if id == "selectAll" {
                item.action = #selector(selectEntryOrField(_:))
                item.target = self
            }
            shortcuts.bind(item, to: id)
        }
        shortcut(edit, "Select Line", "select-line")
        shortcut(edit, "Find…", "find")
        shortcut(edit, "Find in Entry", "findEntry")
        shortcut(edit, "Find in Journal", "globalFind")
        shortcut(edit, "Next Match", "next")
        shortcut(edit, "Previous Match", "prev")
        let format = group("Format")
        shortcut(format, "Bold", "bold")
        shortcut(format, "Italic", "italic")
        shortcut(format, "Add or Edit Link…", "link")
        shortcut(format, "Block Quote", "quote")
        shortcut(format, "Insert Table", "table")
        let view = group("View")
        shortcut(view, "Zen Mode", "focus")
        for (title, action) in [("Zoom In", "in"), ("Zoom Out", "out"), ("Actual Size", "reset")] {
            let item = view.addItem(withTitle: title, action: #selector(zoomFromMenu(_:)), keyEquivalent: "")
            item.representedObject = action
            item.target = self
            shortcuts.bind(item, to: "zoom-" + action)
        }
        view.addItem(.separator())
        shortcut(view, "Word Count…", "counts")
        shortcut(view, "Indent First Line of Paragraphs", "paragraphIndent")
        indentMenuItem = view.items.last
        indentMenuItem?.state = paragraphIndentEnabled ? .on : .off
        shortcut(view, "Show Writing Times", "writingTimes")
        shortcut(view, "Show Minimap", "minimap")
        minimapMenuItem = view.items.last
        minimapMenuItem?.state = editorDefaults.bool(forKey:"minimap") ? .on : .off
        addAppearanceMenu(to:view)
        let go = group("Go")
        shortcut(go, "Command Palette…", "palette")
        shortcut(go, "Show All Commands", "paletteAll")
        shortcut(go, "Go to Entry…", "jump")
        shortcut(go, "Open Chat", "reflect")
        shortcut(go, "Highlight Selection", "bookmark")
        shortcut(go, "Revisit Selection…", "revisit")
        shortcut(go, "Show Saved…", "bookmarks")
        shortcut(go, "Capture Idea…", "ideas")
        NSApp.mainMenu = bar
    }
    @objc private func zoomFromMenu(_ item: NSMenuItem) {
        if let action = item.representedObject as? String { adjustZoom(action) }
    }
    func adjustZoom(_ action: String, percent: Int? = nil) {
        guard vault.accessible, web != nil else { return }
        let current = zoomPercent
        let next: Int
        switch action {
        case "in": next = Self.zoomSteps.first { $0 > current } ?? current
        case "out": next = Self.zoomSteps.last { $0 < current } ?? current
        case "reset": next = 100
        case "set":
            guard let percent, Self.zoomSteps.contains(percent) else { return }
            next = percent
        default: return
        }
        if next != current { editorDefaults.set(next, forKey: "editorZoomPercent") }
        applyEditorZoom()
    }
    private func applyEditorZoom() {
        let percent = zoomPercent
        let scale = CGFloat(percent) / 100
        if web.pageZoom != scale {
            // Queue capture, layout change and restoration on the same web view.
            web.evaluateJavaScript("captureJournalZoom()")
            web.pageZoom = scale
        }
        sendToPage("setZoomPercent(percent, canZoomOut, canZoomIn)",
                   ["percent":percent, "canZoomOut":percent > Self.zoomSteps[0], "canZoomIn":percent < Self.zoomSteps[Self.zoomSteps.count - 1]])
    }
    func addAppearanceMenu(to menu:NSMenu) {
        let item = NSMenuItem(title:"Appearance", action:nil, keyEquivalent:"")
        let choices = NSMenu(title:"Appearance")
        appearanceItems = ["system","light","dark"].map { name in
            let option = choices.addItem(withTitle:name.capitalized, action:#selector(chooseAppearance(_:)), keyEquivalent:"")
            option.target = self
            option.representedObject = name
            shortcuts.bind(option, to: "appearance-" + name)
            option.state = name == appearanceChoice ? .on : .off
            return option
        }
        item.submenu = choices
        menu.addItem(item)
    }
    @objc func chooseAppearance(_ item:NSMenuItem) {
        if let value = item.representedObject as? String { applyAppearance(value) }
    }
    func applyAppearance(_ choice:String) {
        guard ["system","light","dark"].contains(choice) else { return }
        appearanceChoice = choice
        if !testing { UserDefaults.standard.set(choice, forKey:"appearance") }
        switch choice {
        case "light": NSApp.appearance = NSAppearance(named:.aqua)
        case "dark": NSApp.appearance = NSAppearance(named:.darkAqua)
        default: NSApp.appearance = nil
        }
        for item in appearanceItems { item.state = (item.representedObject as? String) == choice ? .on : .off }
        if web != nil { sendToPage("document.documentElement.dataset.appearance = choice; window.refreshSettings?.()", ["choice": choice]) }
    }
    // A first responder inside WKWebView otherwise limits Select All to one editable block.
    @objc func selectEntryOrField(_ sender: NSMenuItem) {
        let selectAll = NSSelectorFromString("selectAll:")
        guard let web, vault.accessible, !loadingJournal, NSApp.keyWindow === window,
              let responder = window.firstResponder as? NSView, responder.isDescendant(of:web) || responder === web else {
            NSApp.sendAction(selectAll,to:nil,from:sender)
            return
        }
        web.evaluateJavaScript("selectCurrentEntry()") { [weak self, weak web] handled, _ in
            guard handled as? Bool != true, let self, let web, self.web === web,
                  NSApp.keyWindow === self.window, self.window.firstResponder === responder else { return }
            NSApp.sendAction(selectAll,to:nil,from:sender)
        }
    }

    @objc func runCommand(_ sender: NSMenuItem) {
        guard vault.accessible, web != nil, let cmd = sender.representedObject as? String, window.attachedSheet == nil else { return }
        web.callAsyncJavaScript("command(cmd)", arguments: ["cmd": cmd], in: nil, in: .page) { _ in }
    }
    func sendToPage(_ script: String, _ arguments: [String: Any]) {
        guard vault.accessible, web != nil else { return }
        web.callAsyncJavaScript(script, arguments: arguments, in: nil, in: .page) { _ in }
    }
    private func handleShortcut(_ data: [String:Any]) {
        guard !loadingJournal, window.attachedSheet == nil, let action = data["action"] as? String, let id = data["id"] as? String else { return }
        if action == "invoke" {
            guard ["undo", "redo", "cut", "copy", "paste", "selectAll", "closeWindow", "quit"].contains(id),
                  let item = shortcuts.menuItems[id], let selector = item.action else { return }
            if drawingOpen && (id == "undo" || id == "redo") { drawingHistory(item); return }
            // Web and local-agent invocations belong to this editor even when its window is in the background.
            let target = id == "undo" || id == "redo" ? window : item.target
            NSApp.sendAction(selector, to: target, from: item)
            return
        }
        shortcuts.edit(action, id: id, window: window, onResult: { [weak self] id, message in
            guard let self else { return }
            sendToPage("shortcutRecordingResult(id, message, recording)", ["id":id, "message":message, "recording":shortcuts.isRecording])
        }, onChange: { [weak self] in
            guard let self else { return }
            sendToPage("setShortcutOverrides(overrides)", ["overrides":shortcuts.overrides])
        })
    }
    private func cancelBookmarkList() {
        bookmarkTask?.cancel()
        bookmarkTask = nil
        bookmarkRequestID = nil
    }
    func clearBookmarkRequests() {
        cancelBookmarkList()
        pendingBookmark = nil
    }
    private func listBookmarks(_ request: [String:Any]) {
        guard !loadingJournal, let journalID = request["journalId"] as? String, journalID == library.activeID,
              let id = request["id"] as? String, UUID(uuidString:id) != nil else { return }
        clearBookmarkRequests()
        do {
            let files = try library.inactiveBookmarkFiles()
            bookmarkRequestID = id
            bookmarkTask = Task { @MainActor [weak origin = web] in
                let rows: [[String:String]], errorText: String
                do {
                    rows = try await JournalLibrary.savedBookmarkRows(in:files)
                    errorText = ""
                } catch {
                    rows = []
                    errorText = "Couldn’t read bookmarks from the other journals."
                }
                guard !Task.isCancelled, vault.accessible, let origin, origin === web, !loadingJournal,
                      bookmarkRequestID == id, library.activeID == journalID else { return }
                bookmarkTask = nil
                bookmarkRequestID = nil
                sendToPage("receiveLibraryBookmarks(id, rows, errorText)", ["id":id, "rows":rows, "errorText":errorText])
            }
        } catch {
            sendToPage("receiveLibraryBookmarks(id, [], errorText)", ["id":id, "errorText":error.localizedDescription])
        }
    }
    func persistPendingChat(_ snapshot: [String:Any], journal: String) throws {
        if let record = snapshot["chat"] as? [String:Any] {
            try library.saveConversation(record,in:journal)
            chatHistoryRevision += 1
            if let id = record["id"] as? String { failedChatSaves.remove(id) }
            sessionBackups?.changed()
        }
        guard failedChatSaves.isEmpty else { throw JournalVault.Issue("The latest conversation could not be saved.") }
    }
    private func prepareChatForJournalChange(_ data: [String:Any]) -> Bool {
        guard !loadingJournal, data["chat"] as? [String:Any] == nil || data["fromJournalId"] as? String == library.activeID else { return false }
        do { try persistPendingChat(data,journal:library.activeID); return true }
        catch { sendToPage("journalError(message)",["message":error.localizedDescription]); return false }
    }
    func cancelChatHistoryReads() {
        for task in chatHistoryReads.values { task.cancel() }
        chatHistoryReads.removeAll()
    }
    private func readChatHistory(journal: String, request: String, action: String, id: String) {
        guard chatHistoryReads[request] == nil else { return }
        let directory = library.root
        chatHistoryReads[request] = Task { @MainActor [weak self, weak origin = web] in
            guard let self else { return }
            defer { if !Task.isCancelled { chatHistoryReads.removeValue(forKey:request) } }
            while !Task.isCancelled && vault.accessible && origin != nil && origin === web && !loadingJournal && library.activeID == journal {
                let revision = chatHistoryRevision
                var response: [String:Any] = ["requestId":request,"journalId":journal,"action":action,"id":id,"ok":true]
                do {
                    let payload = try await JournalLibrary.readChatHistory(at:directory,journal:journal,thread:action == "list" ? nil : id)
                    response.merge(payload) { _,value in value }
                } catch {
                    response["ok"] = false
                    response["error"] = error.localizedDescription
                }
                guard !Task.isCancelled, vault.accessible, origin != nil, origin === web, !loadingJournal, library.activeID == journal else { return }
                // A completed save must not be replaced by an older list or transcript read.
                if revision != chatHistoryRevision { continue }
                sendToPage("window.receiveChatHistory?.(response)",["response":response])
                return
            }
        }
    }
    private func handleChatHistory(_ data: [String:Any]) {
        guard !loadingJournal, let journal = data["journalId"] as? String, journal == library.activeID,
              let request = data["requestId"] as? String, UUID(uuidString:request) != nil,
              let action = data["action"] as? String else { return }
        var response: [String:Any] = ["requestId":request,"journalId":journal,"action":action,"ok":true]
        do {
            let id = data["id"] as? String ?? ""
            response["id"] = id
            switch action {
            case "list","load":
                readChatHistory(journal:journal,request:request,action:action,id:id)
                return
            case "save":
                guard let record = data["record"] as? [String:Any],
                      let recordID = record["id"] as? String,
                      try JournalLibrary.conversationID(recordID) == JournalLibrary.conversationID(id) else {
                    throw JournalVault.Issue("Could not identify this conversation.")
                }
                let header = try library.saveConversation(record,in:journal)
                chatHistoryRevision += 1
                response["updatedAt"] = header["updatedAt"]
                sessionBackups?.changed()
                failedChatSaves.remove(id)
            default: return
            }
        } catch {
            if action == "save", let id = data["id"] as? String { failedChatSaves.insert(id) }
            response["ok"] = false
            response["error"] = error.localizedDescription
        }
        sendToPage("window.receiveChatHistory?.(response)",["response":response])
    }
    func alert(_ message: String) {
        #if VAULT_UI_TEST
        if takeExpectedVaultSaveAlert(message) { return }
        #elseif LOCAL_AGENT_TEST
        if takeExpectedAgentSaveAlert(message) { return }
        #elseif PROTECTED_IMPORT_TEST
        if takeExpectedImportAlert(message) { return }
        #endif
        if testing {
            FileHandle.standardError.write(Data(("Virtue test failed: " + message + "\n").utf8))
            exit(1)
        }
        let a = NSAlert(); a.messageText = "Virtue"; a.informativeText = message; a.runModal()
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
    func windowWillReturnUndoManager(_ sender: NSWindow) -> UndoManager? {
        sender === window ? web?.editHistory : nil
    }
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard vault.accessible, webView === web, let url = action.request.url, let target = action.targetFrame else {
            decisionHandler(.cancel); return
        }
        let allowed = target.isMainFrame ? url.isFileURL && url.resolvingSymlinksInPath().standardizedFileURL.path == page.resolvingSymlinksInPath().standardizedFileURL.path
                                         : MusicCatalog.allowsPlayerFrame(url) || url.absoluteString == "about:blank"
        decisionHandler(allowed ? .allow : .cancel)
    }
    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        guard webView === web else { return }
        web.editHistory.removeAllActions()
        resetEntryMedia()
        shortcuts.cancelRecording()
        cancelBookmarkList()
        if let pendingBookmark, pendingBookmark.navigation !== navigation { self.pendingBookmark = nil }
    }
    func webView(_ webView:WKWebView, didFailProvisionalNavigation navigation:WKNavigation!, withError error:Error) {
        self.webView(webView, didFail:navigation, withError:error)
    }
    func webView(_ webView:WKWebView, didFail navigation:WKNavigation!, withError error:Error) {
        guard webView === web else { return }
        if pendingBookmark?.navigation === navigation { pendingBookmark = nil }
        guard vault.accessible, (error as NSError).code != NSURLErrorCancelled else { return }
        alert("Couldn’t open the editor. " + error.localizedDescription)
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard vault.accessible, webView === web else { return }
        let destination = pendingBookmark
        pendingBookmark = nil
        savedWritingRevision = 0
        do {
            let stored = try library.read(library.activeID)
            updateEntryMediaIndex(stored as? [[String:Any]] ?? [])
            let state: Any = stored is NSNull && !testing ? [[String:Any]]() as Any : stored
            let prefs: Any = testing ? NSNull() : (UserDefaults.standard.dictionary(forKey: "countPreferences") as Any? ?? NSNull())
            let resumeFocus = !testing && UserDefaults.standard.bool(forKey:"launchInFocus")
            let minimap = editorDefaults.bool(forKey:"minimap")
            let width = editorDefaults.integer(forKey:"minimapWidth")
            let order = editorDefaults.string(forKey:"timelineOrder") == "newest" ? "newest" : "oldest"
            var initJS = "document.documentElement.dataset.appearance=" + (try jsLiteral(appearanceChoice)) + ";setMinimapEnabled(" + String(minimap) + ");setStorageProtection(" + String(vault.protected) + ");setParagraphIndent(" + String(paragraphIndentEnabled) + ");setCountPreferences(" + (try jsLiteral(prefs)) + ");setTimelineOrder(" + (try jsLiteral(order)) + ")"
            initJS += "; setMinimapWidth(" + (Self.minimapWidths.contains(width) ? String(width) : "null") + ")"
            let preferredSidebar = editorDefaults.integer(forKey: "sidebarWidth")
            let sidebarWidth = (160...420).contains(preferredSidebar) ? String(preferredSidebar) : "null"
            let sidebarCollapsed = editorDefaults.bool(forKey: "sidebarCollapsed")
            let chatWidth = editorDefaults.integer(forKey:"chatPanelWidth")
            initJS += "; window.setChatPanelWidth?.(" + ((280...720).contains(chatWidth) ? String(chatWidth) : "null") + ")"
            initJS += "; window.setSidebarLayout?.(" + sidebarWidth + "," + String(sidebarCollapsed) + ")"
            initJS += "; loadJournal(" + (try jsLiteral(library.catalog)) + "," + (try jsLiteral(state)) + ")" + (resumeFocus ? "; enterJournalFocus()" : "")
            if let destination, destination.navigation === navigation, destination.journalID == library.activeID {
                initJS += "; jumpToStoredBookmark(" + (try jsLiteral(destination.target.entryID)) + "," + (try jsLiteral(destination.target.bookmarkID)) + ")"
            }
            initJS += "; setPhotoSuggestionsEnabled(" + String(suggestionsEnabled) + ")"
            initJS += "; setEntryPlayersEnabled(" + String(editorDefaults.bool(forKey:"entrySongPlayers")) + ")"
            initJS += "; setShortcutOverrides(" + (try jsLiteral(shortcuts.overrides)) + ")"
            loadingJournal = false
            applyEditorZoom()
            web.evaluateJavaScript(initJS) { _, error in
                if let error { self.alert(error.localizedDescription); return }
                self.publishAutoBackupStatus()
                self.startIdeaDelivery()
                self.touchIDUnlock.editorReady()
                self.configureLocalAgents()
                self.sessionBackups?.resume()
                if self.setupBackupOnOpen, self.web === webView, vault.accessible {
                    self.setupBackupOnOpen = false
                    self.handleAutoBackup("setup", fromWelcome:true)
                }
                #if ONBOARDING_TEST
                self.exerciseWelcomeEditor()
                #elseif VAULT_UI_TEST
                self.exerciseVaultEditor()
                #elseif LOCAL_AGENT_TEST
                self.exerciseLocalAgentAPI()
                #elseif SESSION_QUIT_TEST
                self.exerciseAutomaticQuit()
                #elseif PROTECTED_IMPORT_TEST
                self.exerciseProtectedImport()
                #else
                if testingReflection {
                    self.testReflection()
                } else if testing {
                    self.web.evaluateJavaScript("smokeTest()") { value, e in
                        print(e?.localizedDescription ?? String(describing: value))
                        exit(e == nil && value as? String == "PASS" ? 0 : 1)
                    }
                }
                #endif
            }
        } catch { alert("Could not load saved entries. " + error.localizedDescription) }
    }
    func changeJournal(bookmark: JournalLibrary.BookmarkReference? = nil, catalogChange: String? = nil, _ change: () throws -> Void) {
        guard !loadingJournal else { return }
        editorAutosave.finish()
        do {
            guard !importBusy, !backupBusy, window.attachedSheet == nil, !lastSaveFailed else {
                let message = lastSaveFailed ? "The current entry couldn’t be saved. Keep the journal open and try saving again." : "Finish the open dialog before switching journals."
                sendToPage("journalError(message)", ["message":message]); return
            }
            clearBookmarkRequests()
            let previous = library.activeID
            try change()
            if let catalogChange, previous == library.activeID {
                sendToPage("journalCatalogUpdated(state, changedID)", ["state":library.catalog, "changedID":catalogChange])
                return
            }
            stopIdeaDelivery()
            cancelChatHistoryReads()
            suspendLocalAgents()
            loadingJournal = true
            reflectionRequestID = nil
            chatAgentQuestion = nil
            chatAgentAuthorizedCall = nil
            reflectionTask?.cancel()
            songSearchTask?.cancel()
            let navigation = web.loadFileURL(page, allowingReadAccessTo:root)
            if let bookmark, let navigation { pendingBookmark = (navigation, library.activeID, bookmark) }
        } catch {
            sendToPage("journalError(message)", ["message":error.localizedDescription])
        }
    }
    // A completed chat turn can request a native workflow. Credentials, file paths
    // and consent always come from the person at the Mac.
    func handleSensitiveSetting(_ data: [String:Any]) {
        guard data.count == 3, data["op"] as? String == "sensitiveSetting",
              let id = data["id"] as? String, let journal = data["journalId"] as? String,
              let origin = web else { return }
        func ready() -> Bool {
            vault.accessible && web === origin && !loadingJournal && library.activeID == journal &&
                !importBusy && !backupBusy && !changingBackupSettings && !touchIDUnlock.isBusy &&
                window.attachedSheet == nil && NSApp.modalWindow == nil
        }
        func confirm(_ title: String, _ detail: String, _ action: String) -> Bool {
            let prompt = NSAlert()
            prompt.messageText = title
            prompt.informativeText = detail
            prompt.addButton(withTitle:"Cancel")
            prompt.addButton(withTitle:action)
            if testing { prompt.layout(); BackgroundTestUI.show(prompt.window) }
            return prompt.runModal() == .alertSecondButtonReturn && ready()
        }
        guard ready() else { return }
        switch id {
        case "automatic-backups-on":
            if !automaticBackupSetup.isEnabled { handleAutoBackup("setup") }
        case "automatic-backups-off":
            guard let configuration = automaticBackupSetup.configurationID,
                  confirm("Turn off automatic iCloud backups?",
                          "Virtue will stop backing up new writing. Existing backups will stay in iCloud Drive.", "Turn Off"),
                  automaticBackupSetup.configurationID == configuration else { return }
            handleAutoBackup("disable")
        case "local-agent-on":
            guard !allowsLocalAgents,
                  confirm("Allow local agents?", "Agents on this Mac account will be able to read and edit your unlocked journal.", "Allow") else { return }
            configureLocalAgents(true)
        case "local-agent-off":
            if allowsLocalAgents { configureLocalAgents(false) }
        case "touch-id-enable":
            if !touchIDUnlock.lockStatus.enabled { handleTouchID("setup") }
        case "touch-id-disable":
            guard touchIDUnlock.lockStatus.enabled,
                  confirm("Turn off Touch ID?", "You’ll need your library password to unlock your journals on this Mac.", "Turn Off") else { return }
            handleTouchID("disable")
        case "storage-protect": protectJournalLibrary()
        case "storage-change-password": changeJournalPassword()
        case "storage-lock": lockJournalLibrary()
        case "storage-backup": backupLibrary()
        case "storage-restore": restoreLibraryBackup()
        default: break
        }
    }
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard vault.accessible, message.webView === web, message.frameInfo.isMainFrame, let data = message.body as? [String:Any] else { return }
        switch data["op"] as? String {
        case "copyReference":
            guard !loadingJournal, data["journalId"] as? String == library.activeID,
                  let token = data["token"] as? String, UUID(uuidString:token) != nil else { return }
            // A random token only. The target stays in this editor session.
            let board = NSPasteboard.general
            board.clearContents()
            let copied = board.setString("virtue://reference/" + token, forType:.string)
            sendToPage("referenceCopied(token,copied)", ["token":token,"copied":copied])
        case "drawingMode":
            guard !loadingJournal, data["journalId"] as? String == library.activeID,
                  let open = data["open"] as? Bool else { return }
            setDrawingMode(open)
        case "structuralUndoBoundary":
            if !loadingJournal, data["journalId"] as? String == library.activeID { web.editHistory.separateNextEdit = true }
        case "ideas": handleIdeas(data)
        case "listBookmarks": listBookmarks(data)
        case "chatHistory": handleChatHistory(data)
        case "cancelBookmarks":
            if let id = data["id"] as? String, id == bookmarkRequestID, data["journalId"] as? String == library.activeID { clearBookmarkRequests() }
        case "switchJournal":
            guard let id = data["id"] as? String, prepareChatForJournalChange(data) else { return }
            if data["bookmark"] != nil {
                guard data["fromJournalId"] as? String == library.activeID, id != library.activeID,
                      let mark = data["bookmark"] as? [String:String], let entryID = mark["entryId"], !entryID.isEmpty,
                      let markID = mark["bookmarkId"], !markID.isEmpty else { return }
                let target = JournalLibrary.BookmarkReference(entryID:entryID, bookmarkID:markID)
                changeJournal(bookmark:target) { try library.select(id, bookmark:target) }
            } else { changeJournal { try library.select(id) } }
        case "archiveJournal", "unarchiveJournal", "deleteJournal", "renameJournal":
            guard let id = data["id"] as? String, data["fromJournalId"] as? String == library.activeID else {
                sendToPage("journalError(message)", ["message":"The active journal changed. Try again."])
                return
            }
            guard prepareChatForJournalChange(data) else { return }
            changeJournal(catalogChange:id) {
                switch data["op"] as? String {
                case "renameJournal":
                    try library.rename(id, to:data["name"] as? String ?? "")
                case "deleteJournal":
                    guard sessionBackups?.isRunning != true else {
                        throw JournalVault.Issue("Wait for the current backup to finish, then retry deletion.")
                    }
                    guard let name = data["confirmedName"] as? String else {
                        throw JournalVault.Issue("Confirm the journal name before deleting it.")
                    }
                    do { try library.deleteArchived(id, confirmedName:name) }
                    catch {
                        sendToPage("journalCatalogUpdated(state, changedID)", ["state":library.catalog, "changedID":id])
                        throw error
                    }
                case "archiveJournal": try library.archive(id)
                default: try library.unarchive(id)
                }
                sessionBackups?.changed()
            }
        case "newJournal":
            guard prepareChatForJournalChange(data) else { return }
            if let name = data["name"] as? String { changeJournal { try library.create(name); sessionBackups?.changed() } }
        case "focusMode":
            if let enabled = data["enabled"] as? Bool { requestFocus(enabled) }
        case "autoBackup": handleAutoBackup(data["action"] as? String)
        case "sensitiveSetting": handleSensitiveSetting(data)
        case "touchID": handleTouchID(data["action"] as? String)
        case "localAgentSettings":
            if let enabled = data["enabled"] as? Bool { configureLocalAgents(enabled) }
        case "storageAction":
            switch data["action"] as? String {
            case "protect": protectJournalLibrary()
            case "changePassword": changeJournalPassword()
            case "lock": lockJournalLibrary()
            case "backup": backupLibrary()
            case "restore": restoreLibraryBackup()
            default: break
            }
        case "appearance":
            if let choice = data["choice"] as? String { applyAppearance(choice) }
        case "shortcut": handleShortcut(data)
        case "zoom":
            if let action = data["action"] as? String { adjustZoom(action, percent:data["percent"] as? Int) }
        case "photoSuggestionsEnabled":
            guard let enabled = data["enabled"] as? Bool else { return }
            editorDefaults.set(enabled, forKey:"photoSuggestionsEnabled")
            if !enabled { cancelPhotoSuggestions() }
        case "entrySongPlayers":
            if let enabled = data["enabled"] as? Bool { editorDefaults.set(enabled,forKey:"entrySongPlayers") }
        case "timelineOrder":
            if let order = data["order"] as? String, ["oldest", "newest"].contains(order) {
                editorDefaults.set(order, forKey:"timelineOrder")
            }
        case "minimap":
            if let enabled = data["enabled"] as? Bool {
                editorDefaults.set(enabled, forKey:"minimap")
                minimapMenuItem?.state = enabled ? .on : .off
            }
        case "chatPanelWidth":
            if data["width"] is NSNull { editorDefaults.removeObject(forKey:"chatPanelWidth") }
            else if let width = data["width"] as? Int, (280...720).contains(width) { editorDefaults.set(width,forKey:"chatPanelWidth") }
        case "sidebarLayout":
            guard let collapsed = data["collapsed"] as? Bool else { return }
            if data["width"] is NSNull { editorDefaults.removeObject(forKey: "sidebarWidth") }
            else if let width = data["width"] as? Int, (160...420).contains(width) {
                editorDefaults.set(width, forKey: "sidebarWidth")
            } else { return }
            editorDefaults.set(collapsed, forKey: "sidebarCollapsed")
        case "minimapWidth":
            if data["width"] is NSNull {
                editorDefaults.removeObject(forKey:"minimapWidth")
            } else if let width = data["width"] as? Int, Self.minimapWidths.contains(width) {
                editorDefaults.set(width, forKey:"minimapWidth")
            }
        case "paragraphIndent":
            if let enabled = data["enabled"] as? Bool {
                if !testing { UserDefaults.standard.set(enabled, forKey:"paragraphIndent") }
                indentMenuItem?.state = enabled ? .on : .off
            }
        case "countPreferences":
            guard !testing, let prefs = data["preferences"] as? [String: Any], let scope = prefs["scope"] as? String,
                  ["entry", "journal"].contains(scope), let words = prefs["words"] as? Bool, let pages = prefs["pages"] as? Bool else { return }
            UserDefaults.standard.set(["words":words,"pages":pages,"scope":scope,"wpm":(prefs["wpm"] as? Bool) ?? true], forKey:"countPreferences")
        case "musicSearch":
            guard let id = data["id"] as? String, let query = data["query"] as? String else { return }
            songSearchTask?.cancel()
            songSearchTask = Task { @MainActor in
                do {
                    let tracks = try await MusicCatalog.search(query)
                    guard !Task.isCancelled else { return }
                    sendToPage("musicSearchResult(id, tracks, '')", ["id":id, "tracks":tracks])
                } catch {
                    guard !Task.isCancelled else { return }
                    sendToPage("musicSearchResult(id, [], message)", ["id":id, "message":"Couldn’t reach Apple Music. Try again or paste a music link."])
                }
            }
        case "save":
            guard let id = data["journalId"] as? String, let snapshot = data["snapshot"] as? String,
                  id == library.activeID, !loadingJournal else { return }
            let revision = data["revision"] as? Int
            guard let url = try? library.journalURL(for:id) else {
                editorAutosave.finish()
                lastSaveFailed = true
                sendToPage("saveStatus(false, revision, id)", ["revision":data["revision"] ?? NSNull(),"id":id])
                return
            }
            editorAutosave.submit(snapshot, to:url) { [weak self, weak editor = web] index in
                guard let self, let editor, self.web === editor, self.library?.activeID == id else { return }
                self.lastSaveFailed = index == nil
                if let index {
                    self.entryPhotoIDs = index.photos
                    self.entryDays = index.days
                    self.noteWritingRevision(revision)
                }
                if vault.accessible {
                    self.sendToPage("saveStatus(ok, revision, id)", ["ok":index != nil,"revision":revision as Any? ?? NSNull(),"id":id])
                }
            }
        case "importReviews":
            if data["journalId"] as? String == library.activeID, let records = data["records"] as? [[String: Any]] {
                showImportReviews(records)
            }
        case "import", "importNew", "verifyImport":
            if !loadingJournal, data["journalId"] as? String == library.activeID {
                let action = data["op"] as? String
                chooseImport(mode:action == "verifyImport" ? .verify : action == "importNew" ? .update : .newJournal)
            }
        case "reflectModels":
            let generation = mediaGeneration
            Task { @MainActor in
                let models = await Reflection.models()
                guard vault.accessible, !loadingJournal, generation == mediaGeneration else { return }
                openCodePicker.updateLocalModels(models)
                sendToPage("reflectModels(models, preferred)", ["models":models,"preferred":editorDefaults.string(forKey:"preferredChatModel") ?? ""])
            }
        case "connectChatModel":
            guard !loadingJournal, !testing, !importBusy, !backupBusy, window.attachedSheet == nil,
                  data["journalId"] as? String == library.activeID else { return }
            openCodePicker.connect(in:window) { [weak self] model, error, label in
                self?.sendToPage("connectedChatModel(model, error, label)", ["model":model ?? "", "error":error ?? "", "label":label ?? ""])
            }
        case "preferredChatModel":
            guard !loadingJournal, data["journalId"] as? String == library.activeID else { return }
            openCodePicker.useLocal()
            if let name = data["model"] as? String, !name.isEmpty, name.utf8.count <= 240,
               !name.hasPrefix("opencode:") || openCodePicker.allows(name) {
                editorDefaults.set(name,forKey:"preferredChatModel")
            }
        case "startAgentTurn": startAgentTurn(data)
        case "chatAgentTool": receiveChatAgentTool(data)
        case "cancelReflect":
            if let id = data["id"] as? String, id == reflectionRequestID {
                if let request = UUID(uuidString:id) {
                    localRelatedSearches.removeValue(forKey:request)?.cancel()
                    attachmentReviews.removeValue(forKey:request)?.cancel()
                }
                reflectionRequestID = nil
                chatAgentQuestion = nil
                chatAgentAuthorizedCall = nil
                reflectionTask?.cancel()
            }
        case "cancelPhotoSuggestions":
            if let session = suggestionSession, data["journalId"] as? String == session.journal,
               data["requestId"] as? String == session.request { cancelPhotoSuggestions() }
        case "suggestEntryPhotos", "attachSuggestedPhoto":
            handlePhotoSuggestions(data)
        case "cancelEntryPhotoThumbnail":
            if data["journalId"] as? String == library.activeID, let request = data["requestId"] as? String,
               let token = UUID(uuidString:request) { photoThumbnails.cancel(token) }
        case "cancelGalleryPhoto":
            if let id = data["requestId"] as? String, galleryRequest == id {
                galleryRequest = nil
                galleryImages.cancelAll()
            }
        case "saveDrawing", "chooseEntryAttachments", "previewEntryPhoto", "entryPhotoThumbnail", "galleryPhoto", "songMetadata":
            editorAutosave.finish()
            handleEntryMedia(data)
        case "songPlayback":
            guard !loadingJournal, let journal = data["journalId"] as? String, journal == library.activeID,
                  let action = data["action"] as? String else { return }
            if action == "stop" { songPlayback.stop(); return }
            guard let id = data["id"] as? String, UUID(uuidString:id) != nil,
                  let raw = data["url"] as? String, raw.utf8.count <= 2048,
                  let url = URL(string:raw, encodingInvalidCharacters:false) else { return }
            let generation = mediaGeneration
            let reply: SongPlaybackController.Report = { [weak self] request, state, message in
                guard let self, vault.accessible, !self.loadingJournal, generation == self.mediaGeneration,
                      self.library?.activeID == journal else { return }
                self.sendToPage("songPlaybackResult(id, state, message)", ["id":request,"state":state,"message":message])
            }
            if testing { reply(id,"error","Full playback is unavailable in the test library."); return }
            songPlayback.handle(action:action, id:id, url:url, previewOnly:data["mode"] as? String == "preview", report:reply)
        case "prepareMediaFiles":
            if canChooseMedia { mediaFilePicker.prepare(audioOnly:data["source"] as? String == "songFile") }
        case "choose":
            guard canChooseMedia else {
                sendToPage("finishOpeningMediaFiles()", [:])
                return
            }
            let generation = mediaGeneration
            chooseMediaFiles { urls in
                if self.mediaGeneration == generation && !urls.isEmpty { self.attach(urls, point:nil) }
            }
            sendToPage("finishOpeningMediaFiles()", [:])
        case "openLink", "song":
            let isSong = data["op"] as? String == "song"
            guard let raw = data["url"] as? String, let url = URL(string: raw),
                  let scheme = url.scheme?.lowercased(), scheme == "https" || (!isSong && scheme == "http"),
                  let host = url.host, !host.isEmpty, url.user == nil, url.password == nil,
                  !isSong || MusicCatalog.allowsSongLink(url) else { return }
            NSWorkspace.shared.open(url)
        default: break
        }
    }
    private var canChooseMedia: Bool {
        vault.accessible && !loadingJournal && !importBusy && !backupBusy && window.attachedSheet == nil
    }
    func retryPhotosOnActivation() {
        guard vault.accessible, !loadingJournal, !entryPhotoIDs.isEmpty, photoThumbnails.hasAccess else { return }
        sendToPage("resumePhotoPreviews()", [:])
    }
    private func updateEntryMediaIndex(_ entries: [[String:Any]]) {
        let index = EditorSnapshots.Index(entries)
        entryPhotoIDs = index.photos
        entryDays = index.days
    }

    func cancelPhotoSuggestions() {
        suggestionSession = nil
        photoSuggestions.cancel()
    }

    private func handlePhotoSuggestions(_ message: [String:Any]) {
        guard vault.accessible, !loadingJournal, let editor = web,
              let journal = message["journalId"] as? String, journal == library.activeID,
              let entry = message["entryId"] as? String, !entry.isEmpty,
              let request = message["requestId"] as? String, UUID(uuidString:request) != nil else { return }
        func isCurrent() -> Bool {
            guard let session = suggestionSession else { return false }
            return session.request == request && session.entry == entry && session.journal == journal &&
                vault.accessible && !loadingJournal && library.activeID == journal && web === editor && suggestionsEnabled
        }

        if message["op"] as? String == "suggestEntryPhotos" {
            guard !testing, canChooseMedia, suggestionsEnabled, let day = message["day"] as? String,
                  let interval = SameDayPhotoSuggestions.dayInterval(day) else { return }
            // A new draft can open its photo panel before the first autosave.
            let matchesEntry = entryDays[entry].map { $0 == day } ??
                (UUID(uuidString:entry) != nil && interval.start <= Date() && Date() < interval.end)
            guard matchesEntry else { return }
            cancelPhotoSuggestions()
            suggestionSession = (request,journal,entry,[:])
            photoSuggestions.request(day:day, excluding:entryPhotoIDs[entry] ?? []) { [weak self] rows in
                guard let self, isCurrent() else { return }
                for row in rows {
                    if let id = row["photoId"], let name = row["name"] { self.suggestionSession?.options[id] = name }
                }
                self.sendToPage("finishPhotoSuggestions(id, rows)", ["id":request,"rows":rows])
            }
            return
        }

        guard let choice = message["choiceId"] as? String, UUID(uuidString:choice) != nil else { return }
        func finish(_ items: [[String:String]], _ error: String) {
            sendToPage("finishEntryAttachments(id, items, error)", ["id":choice, "items":items, "error":error])
        }
        guard !testing, canChooseMedia, isCurrent(), let id = message["photoId"] as? String,
              let name = suggestionSession?.options.removeValue(forKey:id) else {
            finish([], "This suggestion is no longer available.")
            return
        }
        Task { @MainActor in
            let accessible = await SameDayPhotoSuggestions.canLink(id)
            guard isCurrent() else { return }
            guard accessible, canChooseMedia else { finish([], "This photo is no longer available. Reopen Photos to try again."); return }
            entryPhotoIDs[entry, default:[]].insert(id)
            finish([["photoId":id, "name":name, "type":"image"]], "")
        }
    }

    // While drawing, standard menu shortcuts belong to the canvas.
    private func setDrawingMode(_ open: Bool) {
        guard drawingOpen != open else { return }
        drawingOpen = open
        for id in ["undo","redo"] {
            guard let item = shortcuts.menuItems[id] else { continue }
            item.target = open ? self : nil
            item.action = open ? #selector(drawingHistory(_:)) : NSSelectorFromString(id + ":")
        }
    }
    @objc private func drawingHistory(_ sender:NSMenuItem) {
        guard drawingOpen else { return }
        sendToPage(sender === shortcuts.menuItems["undo"] ? "VirtueDrawing.undo()" : "VirtueDrawing.redo()", [:])
    }
    func resetEntryMedia() {
        openCodePicker.reset()
        setDrawingMode(false)
        cancelPhotoSuggestions()
        mediaGeneration = UUID()
        songSearchTask?.cancel()
        MusicCatalog.clearSearchPreviews()
        songPlayback.stop()
        songMetadataTasks.values.forEach { $0.cancel() }
        songMetadataTasks.removeAll()
        entryPhotoIDs.removeAll()
        entryDays.removeAll()
        galleryRequest = nil
        galleryImages.cancelAll()
        photoThumbnails.cancelAll()
        mediaFilePicker.clear()
        photosLibrary.cancel()
    }
    private func chooseMediaFiles(_ completion: @escaping ([URL]) -> Void) {
        mediaFilePicker.choose(in:window, completion:completion)
    }
    private func handleEntryMedia(_ data: [String:Any]) {
        guard !loadingJournal, let editor = web, let journal = data["journalId"] as? String, journal == library.activeID,
              let entry = data["entryId"] as? String, !entry.isEmpty,
              let request = data["requestId"] as? String, UUID(uuidString: request) != nil else { return }
        let generation = mediaGeneration
        func isCurrent() -> Bool {
            vault.accessible && !loadingJournal && web === editor && generation == mediaGeneration && library.activeID == journal
        }
        let busy = "Finish the open dialog and try again."
        if data["op"] as? String == "saveDrawing" {
            var item: [String:String] = [:]
            if drawingOpen, canChooseMedia, let png = data["png"] as? String {
                item = (try? EntryMedia.saveDrawing(png, to:root.appendingPathComponent("media"))) ?? [:]
            }
            sendToPage("finishDrawing(id, item)", ["id":request,"item":item])
            return
        }
        if data["op"] as? String == "songMetadata" {
            guard let raw = data["url"] as? String, raw.utf8.count <= 4096,
                  let url = URL(string:raw, encodingInvalidCharacters:false), MusicCatalog.allowsSongLink(url) else {
                sendToPage("finishSongMetadata(id, {})", ["id":request])
                return
            }
            guard songMetadataTasks[request] == nil else { return }
            songMetadataTasks[request] = SongMetadata.lookup(url:url) { details in
                guard isCurrent() else { return }
                self.songMetadataTasks[request] = nil
                self.sendToPage("finishSongMetadata(id, details)", ["id":request, "details":details])
            }
            return
        }
        if data["op"] as? String == "galleryPhoto" {
            guard let token = UUID(uuidString:request), let id = data["photoId"] as? String, isCurrent(), galleryRequest != request else { return }
            galleryRequest = request
            galleryImages.cancelAll()
            func deliver(_ bytes: Data?, error: String) {
                guard isCurrent(), self.galleryRequest == request else { return }
                self.galleryRequest = nil
                let image = self.entryPhotoIDs[entry]?.contains(id) == true ? bytes.map { "data:image/jpeg;base64," + $0.base64EncodedString() } : nil
                self.sendToPage("receiveGalleryPhoto(id,image,error)", ["id":request,"image":image as Any? ?? NSNull(),"error":image == nil ? error : ""])
            }
            guard entryPhotoIDs[entry]?.contains(id) == true else {
                deliver(nil,error:"This photo is unavailable in this entry.")
                return
            }
            PhotosLibrary.requestPhotosAccess { [weak self] permission in
                guard let self, isCurrent(), self.galleryRequest == request else { return }
                guard permission == .authorized || permission == .limited else {
                    deliver(nil,error:"Allow Virtue to access Photos in System Settings to view this photo.")
                    return
                }
                self.galleryImages.request(id,token:token,allowed:self.entryPhotoIDs[entry] ?? []) { bytes in
                    deliver(bytes,error:"Photos couldn’t load this image. Check that it is available in your Photos library and try again.")
                }
            }
            return
        }
        if data["op"] as? String == "entryPhotoThumbnail" {
            guard let token = UUID(uuidString:request), let id = data["photoId"] as? String, isCurrent() else { return }
            let allowed = entryPhotoIDs[entry] ?? []
            let grid = data["grid"] as? Bool == true
            photoThumbnails.request(id, token:token, allowed:allowed, using:grid ? LocalPhotoImage.grid : nil) { [weak self] bytes in
                guard let self, isCurrent() else { return }
                let value = self.entryPhotoIDs[entry]?.contains(id) == true ? bytes?.base64EncodedString() : nil
                self.sendToPage("finishEntryPhotoThumbnail(id, data)", ["id":request,"data":value as Any? ?? NSNull()])
            }
            return
        }
        if data["op"] as? String == "previewEntryPhoto" {
            func didPreview(_ error: String = "") {
                if isCurrent() { sendToPage("finishEntryPhotoPreview(id, error)", ["id":request, "error":error]) }
            }
            guard canChooseMedia else { didPreview(busy); return }
            guard let id = data["photoId"] as? String, entryPhotoIDs[entry]?.contains(id) == true else {
                didPreview("This Photos item is unavailable for this entry.")
                return
            }
            photosLibrary.preview(id: id, in: window) { result in
                if case .failure(let error) = result { didPreview(error.localizedDescription) }
                else { didPreview() }
            }
            return
        }
        func didChoose(_ result: Result<[[String:String]],Error>) {
            guard isCurrent() else { return }
            let items: [[String:String]], errorText: String
            switch result {
            case .success(let selected):
                items = selected
                errorText = ""
                for item in selected {
                    if let id = item["photoId"] { entryPhotoIDs[entry, default: []].insert(id) }
                }
            case .failure(let error):
                items = []
                errorText = error.localizedDescription
            }
            let callback = data["source"] as? String == "songFile" ? "finishSongFile(id, items, error)" : "finishEntryAttachments(id, items, error)"
            sendToPage(callback, ["id":request, "items":items, "error":errorText])
        }
        guard canChooseMedia else { didChoose(.failure(JournalVault.Issue(busy))); return }
        switch data["source"] as? String {
        case "photos": photosLibrary.choose(in: window, completion: didChoose)
        case "files","songFile":
            let songFile = data["source"] as? String == "songFile"
            mediaFilePicker.choose(in:window,audioOnly:songFile) { urls in
                guard isCurrent() else { return }
                let directory = root.appendingPathComponent("media")
                let result = Result { urls.isEmpty ? [] : try EntryMedia.copyFiles(urls, to:directory) }
                guard songFile, case .success(let items) = result, let file = items.first,
                      file["type"] == "audio", let src = file["src"] else { didChoose(result); return }
                let copiedFile = directory.appendingPathComponent((src as NSString).lastPathComponent)
                LocalSongMetadata.read(copiedFile) { details in
                    didChoose(.success([file.merging(details) { original, _ in original }]))
                }
            }
        default: didChoose(.failure(JournalVault.Issue("Choose Photos or Files.")))
        }
    }
    func attach(_ urls: [URL], point: NSPoint?) {
        guard vault.accessible, !loadingJournal, !importBusy, !backupBusy, !drawingOpen else { return }
        do {
            let items = try EntryMedia.copyFiles(urls, to: root.appendingPathComponent("media"))
            let position = point.map { "[\($0.x),\($0.y)]" } ?? "null"
            web.evaluateJavaScript("insertMedia(" + (try jsLiteral(items)) + "," + position + ")")
        } catch { alert(error.localizedDescription) }
    }
}
let app = NSApplication.shared
let delegate = App()
if testing { MainActor.assumeIsolated { BackgroundTestUI.configure(app) } }
else { app.setActivationPolicy(.regular) }
app.delegate = delegate
app.run()
