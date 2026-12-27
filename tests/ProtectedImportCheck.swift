import AppKit
import AVKit
import WebKit

private let password = "fern"
private let fixtureFolder = Bundle.main.bundleURL.deletingLastPathComponent()
private let document = fixtureFolder.appendingPathComponent("Harbor.docx")
private var started = false
private var expectingMigrationFailure = false
private var sawMigrationFailure = false

func takeExpectedImportAlert(_ message: String) -> Bool {
    guard expectingMigrationFailure && message.contains("symbolic link") else { return false }
    expectingMigrationFailure = false
    sawMigrationFailure = true
    return true
}

private func descendants(_ window: NSWindow?) -> [NSView] {
    func views(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(views) }
    return window?.contentView.map(views) ?? []
}

private func button(_ title: String, in window: NSWindow?) -> NSButton? {
    descendants(window).compactMap { $0 as? NSButton }.first { $0.title == title }
}

extension App {
    func exerciseProtectedImport() {
        guard !started else { return }
        started = true
        precondition(testing && UUID(uuidString: legacyRoot.lastPathComponent) != nil)
        precondition(legacyRoot.deletingLastPathComponent().standardizedFileURL.path == fm.temporaryDirectory.standardizedFileURL.path)
        Task { @MainActor in
            do { try await self.runProtectedImportCheck() }
            catch { fatalError("Protected import failed: \(error)") }
        }
    }

    private func waitUntil(_ label: String, _ condition: () -> Bool) async throws {
        let timeout = Date().addingTimeInterval(150)
        while !condition() {
            guard Date() < timeout else { throw JournalVault.Issue("Timed out waiting for " + label) }
            try await Task.sleep(nanoseconds: 40_000_000)
        }
    }

    private func waitForEditor() async throws {
        try await waitUntil("the editor to finish") {
            !self.importBusy && !self.loadingJournal && vault.accessible && self.web != nil && self.window.attachedSheet == nil
        }
    }

    private func checkReport(in sheet: NSWindow) -> (summary:String, details:String) {
        let display = descendants(sheet).compactMap { $0 as? ImportReviewDisplay }.first!
        func copy() -> String {
            descendants(sheet).compactMap { ($0 as? NSTextField)?.stringValue }.joined(separator:"\n")
        }
        let summary = copy()
        precondition(!summary.isEmpty && !display.isHidden)
        precondition(!summary.contains("Entry preview") && !summary.contains("What to check in the original"))
        button("Details",in:sheet)!.performClick(nil)
        let details = copy()
        precondition(details.contains("Skipped or changed") && details.contains("What to check in the original"))
        button("Back to review",in:sheet)!.performClick(nil)
        precondition(copy() == summary)
        return (summary, details)
    }

    private func showPreview(_ source: URL = document) async throws -> NSWindow {
        try await waitForEditor()
        importBusy = true
        prepareImport(source)
        precondition(importActivity != nil && button("Cancel",in:importActivity?.panel) != nil)
        let primary = vault.protected ? "Import" : "Encrypt & Import…"
        try await waitUntil("the \(primary) preview") { button(primary, in:self.window.attachedSheet) != nil }
        let sheet = window.attachedSheet!
        let report = checkReport(in:sheet)
        precondition(descendants(sheet).contains { ($0 as? NSTextField)?.stringValue == source.lastPathComponent })
        precondition(report.details.contains("Entry preview"))
        let name = descendants(sheet).compactMap { $0 as? NSTextField }.first { $0.isEditable }!
        let suggestion = library.suggestedImportName(source.deletingPathExtension().lastPathComponent)
        precondition(name.stringValue == suggestion && importActivity == nil)
        let defaultButton = button(primary, in:sheet)!
        precondition(defaultButton.keyEquivalent == "\r" || sheet.defaultButtonCell === defaultButton.cell,
                     "The protected action must be the default")
        precondition((button("Import Unencrypted", in:sheet) != nil) == !vault.protected)
        return sheet
    }

    private func checkReviews(_ filenames: [String]) async throws {
        guard let item = shortcuts.menuItems["import-reviews"] else { throw JournalVault.Issue("Missing Import Reviews menu item") }
        runCommand(item)
        try await waitUntil("the import history sheet") { button("Done", in: self.window.attachedSheet) != nil }
        let sheet = window.attachedSheet!
        let report = checkReport(in:sheet)
        precondition(filenames.allSatisfy { report.summary.contains($0) && report.details.contains($0) })
        precondition(!report.details.contains("Entry preview"))
        button("Done", in: sheet)!.performClick(nil)
        try await waitForEditor()
    }

    private func checkRecoveryRows() async throws {
        // Fixture-only, in the encrypted test library. Use a real, locally generated audio file.
        let filename = UUID().uuidString + ".wav"
        let url = library.root.appendingPathComponent("media").appendingPathComponent(filename)
        defer { try? fm.removeItem(at:url) }
        try Data(contentsOf:fixtureFolder.appendingPathComponent("Preview.wav")).write(to:url)
        let first = try (library.read(library.activeID) as! [[String:Any]])[0]
        let entryID = first["id"] as! String
        let blockID = (first["blocks"] as! [[String:Any]]).first { $0["type"] as? String == "text" }!["id"] as! String
        let review = JournalImportReview(sourceName:"Preview.pages",stats:["entries":2],warnings:[],limitations:["Compare the original."],
            coverage:["recoveredMedia":1],annotations:[
                .init(kind:"missingDrawing",entryID:entryID,blockID:blockID,date:"2026-02-03"),
                .init(kind:"recoveredMedia",entryID:"clips",blockID:"clip",date:"",
                      src:"../media/original.wav",mediaType:"audio",name:"Sound.wav")])
        let metadata:[[String:Any]] = [
            ["id":"clips","date":"","blocks":[["id":"clip","type":"media","movable":true,
                "items":[["type":"audio","name":"Sound.wav","src":"../media/" + filename]]]]],
            ["id":entryID,"date":"2026-02-03","blocks":[["id":blockID,"type":"text"]]]]
        showImportReviews([["review":try JSONSerialization.jsonObject(with:JSONEncoder().encode(review)),
                            "date":1.0, "entries":metadata]])
        try await waitUntil("recovered media card") { button("Preview",in:self.window.attachedSheet) != nil }
        let sheet = window.attachedSheet!
        let report = checkReport(in:sheet)
        precondition(report.summary.contains("Sound.wav") && report.summary.contains("Missing drawing"))
        precondition(button("Move to…",in:sheet) != nil)
        let preview = button("Preview",in:sheet)!
        precondition(preview.visibleRect.width > 10 && preview.visibleRect.height > 10)
        preview.performClick(nil)
        try await waitUntil("a playable recovered clip") {
            descendants(sheet).contains { $0 is AVPlayerView }
        }
        button("Back to review",in:sheet)!.performClick(nil)
        precondition(!descendants(sheet).contains { $0 is AVPlayerView })
        let jump = descendants(sheet).compactMap { $0 as? NSButton }.first { $0.title == "Go to entry" && $0.tag == 1 }!
        jump.performClick(nil)
        try await waitForEditor()
        try await Task.sleep(nanoseconds:200_000_000)
        let result = try await web.evaluateJavaScript("document.activeElement.dataset.field")
        precondition(result as? String == blockID)
        print("PASS recovered clip card, inline player, back, missing drawing jump")
    }

    private func checkVerifyImport() async throws {
        try await waitForEditor()
        guard let item = shortcuts.menuItems["verify-import"], item.menu?.title == "File", item.title == "Verify Import…" else {
            throw JournalVault.Issue("Missing File > Verify Import menu item")
        }
        struct SavedFile: Equatable {
            let bytes: Data
            let modified: Date?
        }
        func snapshot() throws -> [URL:SavedFile] {
            var paths = [document, library.root.appendingPathComponent("journals.json"), try library.journalURL(for:"personal")]
            for folder in ["Journals", "media"] {
                paths += try fm.contentsOfDirectory(at:library.root.appendingPathComponent(folder), includingPropertiesForKeys:nil)
            }
            var files = [URL:SavedFile]()
            for path in paths {
                let modified = try path.resourceValues(forKeys:[.contentModificationDateKey]).contentModificationDate
                files[path] = SavedFile(bytes:try Data(contentsOf:path), modified:modified)
            }
            return files
        }
        let active = library.activeID, journals = library.journalsForBackup.map(\.id)
        let before = try snapshot()
        importBusy = true
        prepareImport(document, mode:.verify)
        try await waitUntil("the verification report") { button("Done", in:self.window.attachedSheet) != nil }
        let sheet = window.attachedSheet!
        let views = descendants(sheet)
        let actions = views.compactMap { $0 as? NSButton }.filter { !$0.title.isEmpty }
        precondition(Set(actions.map(\.title)) == ["Done","Details"], "Verification must stay read-only")
        let labels = views.compactMap { ($0 as? NSTextField)?.stringValue }
        let report = checkReport(in:sheet)
        precondition(labels.contains("Saved entries match the fresh import"))
        precondition(labels.contains(document.lastPathComponent) && report.summary.contains("1 of 1 entries matched"))
        precondition(report.details.contains("What this verifies"))
        let text = (labels + [report.summary, report.details]).joined(separator:"\n")
        precondition(!text.contains("Synthetic journal entry") && !text.contains("photo.png") && !text.contains("Entry preview"))
        button("Done",in:sheet)!.performClick(nil)
        try await waitForEditor()
        let after = try snapshot()
        precondition(before == after, "Verification changed the source, saved journal files or attachments")
        precondition(library.activeID == active && library.journalsForBackup.map(\.id) == journals)
    }

    private func chooseEncryption(in preview: NSWindow, cancel: Bool = false) async throws {
        var answered = false
        let timer = Timer(timeInterval:0.05, repeats:true) { timer in
            let modal = NSApp.modalWindow
            let fields = descendants(modal).compactMap { $0 as? NSSecureTextField }
            guard fields.count == 2, let action = button(cancel ? "Cancel" : "Encrypt & Import", in:modal) else { return }
            timer.invalidate()
            if !cancel { fields.forEach { $0.stringValue = password } }
            answered = true
            action.performClick(nil)
        }
        RunLoop.main.add(timer, forMode:.common)
        RunLoop.main.add(timer, forMode:.modalPanel)
        defer { timer.invalidate() }
        button("Encrypt & Import…", in:preview)!.performClick(nil)
        try await waitUntil("the native password dialog") { answered }
    }

    private func titles(_ journal: JournalLibrary, _ id: String) throws -> [String] {
        let entries = try journal.read(id) as? [[String:Any]] ?? []
        return entries.compactMap { $0["title"] as? String }
    }

    private func checkNoPrivateImport(expectedBusiness: [String]) throws {
        let actual = try titles(library, "business")
        let media = try fm.contentsOfDirectory(atPath:legacyRoot.appendingPathComponent("media").path)
        precondition(!vault.protected && actual == expectedBusiness && media.isEmpty, "Canceled or failed protection committed an import")
    }

    private func checkEncryptedImport(_ journal: JournalLibrary) throws {
        let personal = try titles(journal, "personal"), business = try titles(journal, "business")
        precondition(journal.activeID != "business" && personal == ["Personal fixture"])
        let imported = try titles(journal,journal.activeID)
        let previousID = journal.journalsForBackup.first { $0.name == "Public copy" }!.id
        let previous = try titles(journal,previousID)
        precondition(previous == ["Public"] && imported == ["Harbor"] && business == ["Pending business edit"])
        precondition(journal.journalsForBackup.count == 4 && journal.suggestedImportName("Harbor") == "Harbor (2)")
        let media = try fm.contentsOfDirectory(at:journal.root.appendingPathComponent("media"), includingPropertiesForKeys:nil)
        guard media.count == 1, try Data(contentsOf:media[0]) == Data([137,80,78,71,13,10,26,10]) else {
            throw JournalVault.Issue("Encrypted import lost its photo")
        }
    }

    private func runProtectedImportCheck() async throws {
        let original = try Data(contentsOf:document)
        precondition(!vault.protected && library.activeID == "personal")
        for (id, title) in [("personal","Personal fixture"),("business","Business fixture")] {
            let entry: [String:Any] = ["id":id, "title":title, "date":"2026-01-10",
                                      "blocks":[["id":"paragraph","type":"text","text":"Existing entry"]]]
            try JSONSerialization.data(withJSONObject:[entry]).write(to:library.journalURL(for:id))
        }
        changeJournal { try library.select("business") }

        try await waitForEditor()
        importBusy = true
        prepareImport(document)
        button("Cancel",in:importActivity!.panel)!.performClick(nil)
        try await waitForEditor()
        precondition(library.journalsForBackup.count == 2 && library.activeID == "business")
        let retryFile = fixtureFolder.appendingPathComponent("Retry.docx")
        try Data("invalid".utf8).write(to:retryFile)
        importBusy = true
        prepareImport(retryFile)
        try await waitUntil("retry after a failed import") { button("Try Again",in:self.window.attachedSheet) != nil }
        try original.write(to:retryFile)
        button("Try Again",in:window.attachedSheet)!.performClick(nil)
        try await waitUntil("the retried preview") { button("Import Unencrypted",in:self.window.attachedSheet) != nil }
        button("Cancel",in:window.attachedSheet)!.performClick(nil)
        try await waitForEditor()
        precondition(library.journalsForBackup.count == 2 && library.activeID == "business")
        var sheet = try await showPreview()
        try await chooseEncryption(in:sheet, cancel:true)
        try await waitForEditor()
        try checkNoPrivateImport(expectedBusiness:["Business fixture"])

        sheet = try await showPreview(fixtureFolder.appendingPathComponent("Public.docx"))
        let name = descendants(sheet).compactMap { $0 as? NSTextField }.first { $0.isEditable }!
        name.stringValue = "Business"
        NotificationCenter.default.post(name:NSControl.textDidChangeNotification,object:name)
        precondition(!button("Import Unencrypted",in:sheet)!.isEnabled && !button("Encrypt & Import…",in:sheet)!.isEnabled)
        name.stringValue = "Public copy"
        NotificationCenter.default.post(name:NSControl.textDidChangeNotification,object:name)
        button("Import Unencrypted", in:sheet)!.performClick(nil)
        try await waitForEditor()
        precondition(library.journalsForBackup.last?.name == "Public copy" && library.activeID != "business")
        try await checkReviews(["Public.docx"])
        try checkNoPrivateImport(expectedBusiness:["Business fixture"])
        changeJournal { try library.select("business") }

        sheet = try await showPreview()
        // A synthetic symlink makes the real migration refuse this temporary library.
        let link = legacyRoot.appendingPathComponent("fixture-link")
        try fm.createSymbolicLink(at:link, withDestinationURL:document)
        expectingMigrationFailure = true
        try await chooseEncryption(in:sheet)
        try await waitUntil("the migration error") { sawMigrationFailure }
        try await waitForEditor()
        try checkNoPrivateImport(expectedBusiness:["Business fixture"])
        try fm.removeItem(at:link)

        sheet = try await showPreview()
        // Keep an edit in the active WebView to exercise the migration's final save.
        let edit = """
            const existing = entries.find(e=>e.id==='business');
            existing.title = 'Pending business edit';
            section(existing.id).querySelector('h1').innerText = existing.title;
            emptyJournalDraft = false;
            """
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void,Error>) in
            web.callAsyncJavaScript(edit, arguments:[:], in:nil, in:.page) { result in
                continuation.resume(with:result.map { _ in () })
            }
        }
        try await chooseEncryption(in:sheet)
        try await waitForEditor()
        precondition(vault.protected && !fm.fileExists(atPath:legacyRoot.path))
        try checkEncryptedImport(library)
        try await checkReviews(["Harbor.docx"])
        try await checkRecoveryRows()
        try await checkVerifyImport()
        let after = try Data(contentsOf:document)
        precondition(after == original, "The source document changed")

        sheet = try await showPreview()
        precondition(button("Encrypt & Import…", in:sheet) == nil)
        button("Cancel", in:sheet)!.performClick(nil)
        try await waitForEditor()
        lockJournalLibrary()
        try await waitUntil("the library to lock and eject") {
            self.web == nil && !vault.transitioning && !vault.accessible && !vault.needsEject
        }
        precondition(!fm.fileExists(atPath:vault.root.path))
        try vault.unlock(password:password)
        let reopened = JournalLibrary(root:vault.root)
        try reopened.load()
        try checkEncryptedImport(reopened)
        try vault.detach()
        let control = legacyRoot.deletingLastPathComponent().appendingPathComponent(legacyRoot.lastPathComponent + ".vault")
        try fm.removeItem(at:control)
        print("PASS native protected import, password cancellation, explicit unencrypted import, migration failure, pending edits, journal selection, read-only verification, attachment and encrypted reopen")
        exit(0)
    }
}
