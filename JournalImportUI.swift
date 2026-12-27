import AppKit
import UniformTypeIdentifiers
import WebKit

private struct ImportPreview {
    var document: JournalImport
    let storage: ImportPreviewStorage?
    let journalID: String
    var newName: String?

    func commit(to library: JournalLibrary) throws {
        guard library.activeID == journalID else {
            throw JournalVault.Issue("The selected journal changed. Please retry the import.")
        }
        let media = library.root.appendingPathComponent("media")
        if document.originalHeadings != nil {
            _ = try document.commit(journal:library.journalURL(for:journalID),mediaDirectory:media)
        } else {
            guard let newName else { throw JournalVault.Issue("Name the new journal before importing.") }
            try document.commitAsNew(mediaDirectory:media) { data in
                try library.create(newName,initialEntries:data)
            }
        }
    }
}

@MainActor private final class ImportNameView: NSView, NSTextFieldDelegate {
    let name = NSTextField()
    private let feedback = NSTextField(wrappingLabelWithString:"")
    private let library: JournalLibrary
    private let actions: [NSButton]

    init(library:JournalLibrary, suggestion:String, report:NSView, actions:[NSButton]) {
        self.library = library
        self.actions = actions
        super.init(frame:NSRect(x:0,y:0,width:456,height:369))
        let label = NSTextField(labelWithString:"New journal name")
        label.font = .systemFont(ofSize:12,weight:.medium)
        label.frame = NSRect(x:0,y:351,width:454,height:18)
        name.frame = NSRect(x:0,y:320,width:456,height:27)
        name.bezelStyle = .roundedBezel
        name.setAccessibilityLabel(label.stringValue)
        name.stringValue = suggestion
        name.delegate = self
        feedback.frame = NSRect(x:0,y:291,width:456,height:26)
        feedback.font = .systemFont(ofSize:12)
        feedback.textColor = .systemRed
        report.frame.origin = .zero
        for item in [label,name,feedback,report] { addSubview(item) }
        validate()
    }

    required init?(coder:NSCoder) { nil }
    func controlTextDidChange(_ obj: Notification) { validate() }
    var choosing = false { didSet { validate() } }
    private func validate() {
        do {
            _ = try library.validatedName(name.stringValue)
            feedback.stringValue = ""
        } catch { feedback.stringValue = error.localizedDescription }
        for action in actions { action.isEnabled = !choosing && feedback.stringValue.isEmpty }
    }
}

extension App {
    enum ImportMode { case newJournal, update, verify }

    func chooseImport(mode: ImportMode = .newJournal) {
        guard vault.accessible, (!loadingJournal || (onboarding != nil && mode == .newJournal)), !importBusy, !backupBusy, window.attachedSheet == nil else { return }
        #if ONBOARDING_TEST
        if onboarding != nil { exerciseWelcomeImport(); return }
        #endif
        let panel = NSOpenPanel()
        panel.title = mode == .update ? "Update current journal" : "Import as new journal"
        panel.message = "Choose a Pages or Word document for a separate journal. Keep Pages open while Virtue prepares the preview."
        if mode == .update { panel.message = "Choose the updated document for “\(activeJournalName)”. Only newer entries will be added. Keep Pages open during export." }
        panel.prompt = "Preview Import"
        if mode == .verify {
            panel.title = "Verify Import"
            panel.message = "Choose the original Pages or Word document to compare with “\(activeJournalName)”. Keep Pages open during export. Your journal will stay unchanged."
            panel.prompt = "Compare"
        }
        panel.allowedContentTypes = ["pages", "docx"].compactMap { UTType(filenameExtension: $0) }
        panel.treatsFilePackagesAsDirectories = false
        panel.allowsMultipleSelection = false
        importBusy = true
        importCancelledForPrivacy = false
        if testing { BackgroundTestUI.prepare(panel) }
        panel.beginSheetModal(for: window) { response in
            guard response == .OK, !self.importCancelledForPrivacy, let source = panel.url else { self.importBusy = false; return }
            self.prepareImport(source, mode:mode)
        }
    }
    func cancelImportForPrivacy() {
        importCancelledForPrivacy = true
        importActivity?.cancel()
        if NSApp.modalWindow != nil { NSApp.abortModal() }
        if let sheet = window?.attachedSheet {
            sheet.alphaValue = 0
            window.endSheet(sheet, returnCode: .cancel)
        }
    }

    private var activeJournalName: String {
        library.journalsForBackup.first { $0.id == library.activeID }?.name ?? "Current journal"
    }

    func prepareImport(_ source: URL, mode: ImportMode = .newJournal) {
        guard let parser = Bundle.main.url(forResource: "importer", withExtension: "py") else {
            importBusy = false; alert("Import tools are missing. Rebuild Virtue and try again."); return
        }
        let activity = ImportActivity(source:source.lastPathComponent, destination:mode == .newJournal ? nil : activeJournalName, verifying:mode == .verify)
        importActivity = activity
        activity.present(on:window)
        let cancellation = activity.cancellation
        let report: JournalImport.Report = { [weak activity] step, detail in
            DispatchQueue.main.async { activity?.update(step, detail) }
        }
        let journalID = library.activeID
        let encryptedRoot = vault.protected ? vault.root : nil
        let destination = library!
        DispatchQueue.global(qos: .userInitiated).async {
            // Pages can export decrypted text and media before the user decides whether to import.
            var comparison: JournalImport.Comparison?
            var createdStorage: ImportPreviewStorage?
            let result = Result {
                let scratch: URL
                if let encryptedRoot { scratch = encryptedRoot }
                else {
                    let storage = try ImportPreviewStorage.create()
                    createdStorage = storage
                    scratch = storage.root
                }
                let prepared = try JournalImport.prepare(source, parser:parser, scratchParent:scratch,
                    report:report, cancelled:{ cancellation.isCancelled })
                guard mode != .newJournal else { return prepared }
                do {
                    if cancellation.isCancelled { throw CancellationError() }
                    report(.compare,"Matching dates and titles")
                    guard let saved = try destination.read(journalID) as? [JournalImport.Entry] else {
                        throw JournalVault.Issue("Use Import Journal for the first import.")
                    }
                    if mode == .verify {
                        report(.compare,"Checking saved entries and attachment files")
                        comparison = try prepared.compare(to:saved, mediaDirectory:destination.root.appendingPathComponent("media"),
                                                          cancelled:{ cancellation.isCancelled })
                        return prepared
                    }
                    return try prepared.additions(to:saved)
                } catch {
                    prepared.discard()
                    throw error
                }
            }
            let storage = createdStorage, verified = comparison
            DispatchQueue.main.async {
                switch result {
                case .success(let document):
                    let preview = ImportPreview(document: document, storage: storage, journalID: journalID)
                    guard !cancellation.isCancelled, !self.importCancelledForPrivacy, vault.accessible else { self.finishImport(preview); return }
                    self.dismissImportActivity()
                    if mode == .verify {
                        guard let verified else { self.finishImport(preview); return }
                        let result = NSAlert()
                        result.messageText = verified.headline
                        result.informativeText = "Verification left “\(self.activeJournalName)” unchanged. Keep the original document. Both imports can miss the same content."
                        var checks = ["\(verified.matched) of \(verified.total) entries matched."]
                        if !verified.sameSource {
                            checks.append("The source file differs from the recorded import or has no record.")
                        }
                        if verified.extra > 0 {
                            checks.append(verified.extra == 1 ? "One other saved entry has no matching heading."
                                : "\(verified.extra) other saved entries have no matching heading.")
                        }
                        if verified.matched < verified.total {
                            checks.append("Open Details for the differences and affected dates.")
                        }
                        let report = ImportReviewDisplay(reports:[.init(review:document.review,
                            comparison:[("Comparison", checks.joined(separator:"\n"))],extraDetails:verified.sections)],
                            mediaDirectory:document.attachments)
                        result.accessoryView = report
                        result.addButton(withTitle:"Done")
                        if testing { BackgroundTestUI.prepare(result.window) }
                        result.beginSheetModal(for:self.window) { _ in
                            report.stop()
                            self.finishImport(preview)
                        }
                    } else {
                        self.previewImport(preview)
                    }
                case .failure(let error):
                    self.finishImport(storage:storage,error:cancellation.isCancelled ? nil : error,
                                      retry:(source,mode,journalID))
                }
            }
        }
    }
    private func dismissImportActivity() {
        importActivity?.dismiss()
        importActivity = nil
    }

    private func finishImport(_ preview: ImportPreview? = nil, storage: ImportPreviewStorage? = nil, error: Error? = nil,
                              retry: (URL,ImportMode,String)? = nil) {
        importActivity?.update(.cleanup,"Removing temporary files")
        let staging = preview?.storage ?? storage
        DispatchQueue.global(qos: .userInitiated).async {
            preview?.document.discard()
            let cleanup = Result { try staging?.close() }
            DispatchQueue.main.async {
                let cancelled = self.importActivity?.cancellation.isCancelled == true
                self.dismissImportActivity()
                if case .failure(let failure) = cleanup {
                    self.importBusy = false
                    self.alert("Couldn’t close the temporary import workspace. " + failure.localizedDescription)
                } else if !self.importCancelledForPrivacy, !cancelled, let error, let retry, vault.accessible {
                    self.importFailed(error, source:retry.0, mode:retry.1, journalID:retry.2)
                } else {
                    self.importBusy = false
                    if let error, !self.importCancelledForPrivacy, !cancelled { self.alert(error.localizedDescription) }
                }
            }
        }
    }

    private func importFailed(_ error:Error, source:URL, mode:ImportMode, journalID:String) {
        let prompt = NSAlert()
        let recovery = (error as? PagesExport.ConversionError)?.recovery
        prompt.messageText = recovery == .cancelled ? "Pages export canceled" :
            recovery == .retry ? "Pages export interrupted" : "Couldn’t prepare the import"
        prompt.informativeText = error.localizedDescription + "\n\nNo entries were imported."
        prompt.addButton(withTitle:"Try Again")
        prompt.addButton(withTitle:"Choose Another File…")
        prompt.addButton(withTitle:"Cancel").keyEquivalent = "\u{1b}"
        if testing { BackgroundTestUI.prepare(prompt.window) }
        prompt.beginSheetModal(for:window) { response in
            DispatchQueue.main.async {
                guard !self.importCancelledForPrivacy, vault.accessible, self.library.activeID == journalID else {
                    self.importBusy = false
                    return
                }
                if response == .alertFirstButtonReturn {
                    self.prepareImport(source,mode:mode)
                } else {
                    self.importBusy = false
                    if response == .alertSecondButtonReturn { self.chooseImport(mode:mode) }
                }
            }
        }
    }

    private func previewImport(_ pending: ImportPreview) {
        let prepared = pending.document
        let protected = vault.protected
        let count = prepared.entries.count
        let preview = NSAlert()
        let noun = count == 1 ? "entry" : "entries"
        let additions = prepared.originalHeadings != nil
        preview.messageText = additions ? "Add \(count) new \(noun) to “\(activeJournalName)”?" : "Create a journal with \(count) \(noun)?"
        let offerProtection = !protected && onboarding == nil
        let protection = protected ? "Your library is encrypted."
            : offerProtection ? "Set a password to encrypt your entire library."
            : "Entries and attachments will be stored unencrypted on this Mac."
        preview.informativeText = (additions ? "Existing entries will stay unchanged. " : "") + protection
        let report = ImportReviewDisplay(preview:prepared)
        let action = additions ? "Add \(noun.capitalized)" : "Import"
        preview.addButton(withTitle: protected ? action : offerProtection ? "Encrypt & Import…" : "Import Unencrypted")
        preview.addButton(withTitle: "Cancel").keyEquivalent = "\u{1b}"
        if offerProtection { preview.addButton(withTitle: "Import Unencrypted") }
        let nameView = additions ? nil : ImportNameView(library:library,
            suggestion:library.suggestedImportName((prepared.review.sourceName as NSString).deletingPathExtension),
            report:report, actions:preview.buttons.enumerated().compactMap { $0.offset == 1 ? nil : $0.element })
        let destination = additions ? activeJournalName : ""
        report.previewChanged = { [weak preview, weak nameView] count, choosing in
            guard let preview else { return }
            nameView?.choosing = choosing
            let word = count == 1 ? "entry" : "entries"
            if additions {
                preview.buttons.first?.isEnabled = !choosing
                preview.buttons.first?.title = "Add " + word.capitalized
                preview.messageText = "Add \(count) new \(word) to “\(destination)”?"
            } else { preview.messageText = "Create a journal with \(count) \(word)?" }
        }
        preview.accessoryView = nameView ?? report as NSView
        if let nameView { preview.window.initialFirstResponder = nameView.name }
        if testing { BackgroundTestUI.prepare(preview.window) }
        preview.beginSheetModal(for: window) { response in
            report.stop()
            var selected = pending
            selected.document = report.draft ?? pending.document
            selected.newName = nameView?.name.stringValue
            let pending = selected
            DispatchQueue.main.async {
                guard !self.importCancelledForPrivacy, vault.accessible,
                      protected == vault.protected, self.library.activeID == pending.journalID else {
                    self.finishImport(pending); return
                }
                if response == .alertFirstButtonReturn && offerProtection {
                    self.protectForImport { ready in
                        guard ready, vault.protected, vault.needsEject, !vault.autoLockPending,
                              !self.importCancelledForPrivacy else { self.finishImport(pending); return }
                        do {
                            let destination = JournalLibrary(root: vault.root)
                            try destination.loadExisting()
                            try pending.commit(to: destination)
                            self.sessionBackups?.changed()
                            self.finishImport(pending)
                        } catch { self.finishImport(pending, error: error) }
                    }
                } else if response == .alertFirstButtonReturn || (offerProtection && response == .alertThirdButtonReturn) {
                    self.commitImport(pending)
                } else { self.finishImport(pending) }
            }
        }
    }

    func showImportReviews(_ records: [[String: Any]]) {
        guard vault.accessible, !loadingJournal, !importBusy, !backupBusy, window.attachedSheet == nil else { return }
        let history = NSAlert()
        history.messageText = "Import reviews"
        var reports = [ImportReviewDisplay.Report]()
        var unavailable = 0
        for record in records {
            guard let value = record["review"] as? [String: Any], let date = record["date"] as? Double,
                  let data = try? JSONSerialization.data(withJSONObject: value),
                  let review = try? JSONDecoder().decode(JournalImportReview.self, from: data) else {
                unavailable += 1
                continue
            }
            let dateLabel = Date(timeIntervalSince1970: date).formatted(date: .abbreviated, time: .shortened)
            let entries = record["entries"] as? [JournalImport.Entry] ?? []
            var report = ImportReviewDisplay.Report(review:review.resolvingAnnotations(in:entries),imported:"Imported " + dateLabel)
            for entry in entries {
                if let id = entry["id"] as? String { report.undatedTitles[id] = entry["undatedTitle"] as? String }
                for block in entry["blocks"] as? [JournalImport.Entry] ?? [] where block["movable"] as? Bool == true {
                    if let id = block["id"] as? String { report.movable.insert(id) }
                }
            }
            reports.append(report)
        }
        let display = ImportReviewDisplay(reports:reports,mediaDirectory:library.root.appendingPathComponent("media"),
                                          history:true,unavailable:unavailable)
        if reports.isEmpty && unavailable == 0 { history.informativeText = "This journal has no saved import reviews." }
        else { history.accessoryView = display }
        history.addButton(withTitle: "Done")
        let journal = library.activeID
        if testing { BackgroundTestUI.prepare(history.window) }
        history.beginSheetModal(for:window) { [weak self, weak editor = web] response in
            display.stop()
            guard response == .OK, let item = display.destination else { return }
            DispatchQueue.main.async {
                guard let self, let editor, self.web === editor, vault.accessible, !self.loadingJournal,
                      self.library.activeID == journal else { return }
                let script: String
                switch display.action {
                case .date: script = "return window.editUndatedEntry(entry)"
                case .move: script = "return window.chooseRecoveryDestination(entry,block)"
                case .jump: script = "return window.jumpToImportItem(entry,block)"
                }
                editor.callAsyncJavaScript(script,
                    arguments:["entry":item.entryID,"block":item.blockID as Any? ?? NSNull()],in:nil,in:.page) { result in
                    guard self.web === editor, vault.accessible, self.library.activeID == journal else { return }
                    if (try? result.get()) as? Bool != true { self.alert("This item is no longer in the journal.") }
                }
            }
        }
    }

    private func commitImport(_ pending: ImportPreview) {
        let id = pending.journalID
        let activity = ImportActivity(source:pending.document.review.sourceName,destination:pending.newName ?? activeJournalName,saving:true)
        importActivity = activity
        activity.present(on:window)
        if onboarding != nil, id.isEmpty, let destination = library {
            // No editor exists until the first journal has been published.
            DispatchQueue.global(qos:.userInitiated).async {
                let result = Result { try pending.commit(to:destination) }
                DispatchQueue.main.async {
                    do { try result.get(); self.finishImport(pending) }
                    catch { self.finishImport(pending,error:error) }
                }
            }
            return
        }
        guard let editor = web else { finishImport(pending); return }
        // Save the most recent editor revision, even when the destination is a new journal.
        editor.callAsyncJavaScript("return {id:journalId,entries:emptyJournalDraft ? null : JSON.stringify(entries),chat:window.pendingChatHistoryRecord?.() ?? null}",
                                   arguments:[:],in:nil,in:.page) { result in
            do {
                guard let value = try result.get() as? [String:Any], value["id"] as? String == id,
                      !self.importCancelledForPrivacy, self.library.activeID == id, self.web === editor,
                      vault.accessible, !self.loadingJournal else {
                    throw JournalVault.Issue("The current journal changed. Please retry the import.")
                }
                self.editorAutosave.finish()
                try self.persistPendingChat(value,journal:id)
                if let latest = value["entries"] as? String {
                    do { try self.library.writeEditorSnapshot(latest,for:id) }
                    catch {
                        self.lastSaveFailed = true
                        editor.evaluateJavaScript("saveStatus(false)")
                        throw error
                    }
                    self.lastSaveFailed = false
                    editor.evaluateJavaScript("saveStatus(true)")
                } else if !(value["entries"] is NSNull) || self.lastSaveFailed {
                    throw JournalVault.Issue("The latest edits could not be saved. Keep the journal open and try again.")
                }
                self.loadingJournal = true
                let directory = self.library.root
                DispatchQueue.global(qos:.userInitiated).async {
                    let outcome = Result {
                        let destination = JournalLibrary(root:directory)
                        try destination.loadExisting()
                        try pending.commit(to:destination)
                        return destination
                    }
                    DispatchQueue.main.async {
                        switch outcome {
                        case .failure(let error):
                            self.loadingJournal = false
                            self.finishImport(pending,error:error)
                        case .success(let destination):
                            self.library = destination
                            self.sessionBackups?.changed()
                            self.cancelChatHistoryReads()
                            self.suspendLocalAgents()
                            self.reflectionRequestID = nil
                            self.reflectionTask?.cancel()
                            self.songSearchTask?.cancel()
                            editor.loadFileURL(page, allowingReadAccessTo:root)
                            self.finishImport(pending)
                        }
                    }
                }
            } catch { self.finishImport(pending,error:error) }
        }
    }
}
