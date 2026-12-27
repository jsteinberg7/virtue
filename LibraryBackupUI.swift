import AppKit
import UniformTypeIdentifiers

extension App {
    func addBackupMenuItems(to menu: NSMenu) {
        menu.addItem(.separator())
        let backup = menu.addItem(withTitle:"Back Up Library…", action:#selector(backupLibrary), keyEquivalent:"")
        let restore = menu.addItem(withTitle:"Restore Library Backup…", action:#selector(restoreLibraryBackup), keyEquivalent:"")
        backup.target = self
        restore.target = self
        shortcuts.bind(backup, to:"storage-backup")
        shortcuts.bind(restore, to:"storage-restore")
    }
    private func backupPassword(creating: Bool, retry: Bool = false) -> String? {
        let prompt = NSAlert()
        prompt.messageText = creating ? "Choose a backup password" : "Unlock your backup"
        if retry {
            prompt.informativeText = LibraryBackup.PasswordRejected().localizedDescription
        } else {
            prompt.informativeText = creating ? "This password protects the backup and is required to restore it." : "Enter the password used to create this backup. Each journal will be added as a new copy."
        }
        let password = NSSecureTextField(), confirm = NSSecureTextField()
        password.placeholderString = creating ? "New password (at least \(DiskImage.minimumPasswordLength) characters)" : "Backup password"
        confirm.placeholderString = "Confirm password"
        let fields = NSStackView(views: creating ? [password,confirm] : [password])
        fields.orientation = .vertical
        fields.frame = NSRect(x:0,y:0,width:300,height:creating ? 54 : 24)
        fields.alignment = .leading
        for field in fields.arrangedSubviews { field.widthAnchor.constraint(equalToConstant:300).isActive = true }
        prompt.accessoryView = fields
        prompt.addButton(withTitle: creating ? "Back Up" : "Restore Copies")
        prompt.addButton(withTitle:"Cancel").keyEquivalent = "\u{1b}"
        prompt.window.initialFirstResponder = password
        defer { password.stringValue = ""; confirm.stringValue = "" }
        while prompt.runModal() == .alertFirstButtonReturn {
            let value = password.stringValue
            if creating, let error = DiskImage.newPasswordError(value, confirmation: confirm.stringValue) {
                prompt.informativeText = error
            } else if value.isEmpty {
                prompt.informativeText = "Enter your backup password."
            } else { return value }
        }
        return nil
    }
    private func availableForBackup() -> Bool {
        vault.accessible && web != nil && !loadingJournal && !lastSaveFailed && !importBusy && !backupBusy && window.attachedSheet == nil
    }
    @objc func backupLibrary() {
        guard availableForBackup() else { return }
        let panel = NSSavePanel()
        panel.title = "Back Up Library"
        panel.nameFieldStringValue = "Virtue Backup " + Date().formatted(.iso8601.year().month().day()) + ".dmg"
        panel.allowedContentTypes = [UTType(filenameExtension:"dmg")!]
        guard panel.runModal() == .OK, let url = panel.url, let password = backupPassword(creating:true) else { return }
        runBackupJob { try LibraryBackup.create(self.library, at:url, password:password); return "Backup saved." }
    }
    @objc func restoreLibraryBackup() {
        guard availableForBackup() else { return }
        let panel = NSOpenPanel()
        panel.title = "Restore Library Backup"
        panel.allowedContentTypes = [UTType(filenameExtension:"dmg")!]
        guard panel.runModal() == .OK, let url = panel.url else { return }
        restoreBackup(at:url)
    }
    private func restoreBackup(at url: URL, retry: Bool = false) {
        guard availableForBackup() else { return }
        let unlock: () throws -> String
        if !retry, let recovery = BackupRecovery.adjacent(to: url) {
            let prompt = NSAlert()
            prompt.messageText = "Restore “" + url.lastPathComponent + "”?"
            prompt.informativeText = "Use Touch ID or your Mac login password to unlock the recovery key. Each journal will be added as a new copy."
            prompt.addButton(withTitle: "Restore with Touch ID")
            prompt.addButton(withTitle: "Use Backup Password…")
            prompt.addButton(withTitle: "Cancel").keyEquivalent = "\u{1b}"
            switch prompt.runModal() {
            case .alertFirstButtonReturn:
                unlock = {
                    do { return try recovery.password() }
                    catch {
                        if BiometricCredential.wasCancelled(error) { throw CancellationError() }
                        throw BiometricCredential.Issue("This Mac couldn’t unlock the recovery key. Reopen the backup on the Mac that created it or choose Use Backup Password.")
                    }
                }
            case .alertSecondButtonReturn:
                guard let password = backupPassword(creating:false) else { return }
                unlock = { password }
            default: return
            }
        } else {
            guard let password = backupPassword(creating:false, retry:retry) else { return }
            unlock = { password }
        }
        guard availableForBackup() else { return }
        runBackupJob(restoring:url) {
            let count = try LibraryBackup.restore(url, into:self.library, password:unlock())
            return "Restored " + String(count) + (count == 1 ? " journal." : " journals.")
        }
    }
    private func runBackupJob(restoring image: URL? = nil, _ job: @escaping () throws -> String) {
        let restoring = image != nil
        backupBusy = true
        let progress = NSPanel(contentRect:NSRect(x:0,y:0,width:290,height:64),styleMask:.titled,backing:.buffered,defer:false)
        progress.title = restoring ? "Restoring journals…" : "Backing up library…"
        let spinner = NSProgressIndicator(frame:NSRect(x:24,y:22,width:242,height:16))
        spinner.style = .bar; spinner.isIndeterminate = true; spinner.startAnimation(nil)
        progress.contentView?.addSubview(spinner)
        window.beginSheet(progress) { response in
            guard response == .continue, let image else { return }
            // AppKit clears attachedSheet after the completion handler returns.
            DispatchQueue.main.async { self.restoreBackup(at:image, retry:true) }
        }
        let originalID = library.activeID
        let state = "return {id:journalId,revision:saveRevision,entries:emptyJournalDraft ? null : JSON.stringify(entries),chat:window.pendingChatHistoryRecord?.() ?? null}"
        web.callAsyncJavaScript(state, arguments:[:], in:nil, in:.page) { barrier in
            do {
                guard let data = try barrier.get() as? [String:Any], data["id"] as? String == originalID else {
                    throw CocoaError(.fileWriteUnknown)
                }
                self.editorAutosave.finish()
                try self.persistPendingChat(data,journal:originalID)
                if let latest = data["entries"] as? String {
                    try self.library.writeEditorSnapshot(latest,for:originalID)
                    self.noteWritingRevision(data["revision"] as? Int)
                    self.lastSaveFailed = false
                } else if !(data["entries"] is NSNull) || self.lastSaveFailed {
                    throw CocoaError(.fileWriteUnknown)
                }
            } catch {
                self.window.endSheet(progress)
                self.backupBusy = false
                self.alert("Could not save the current journal. " + error.localizedDescription)
                return
            }
            self.loadingJournal = true
            DispatchQueue.global(qos:.userInitiated).async {
                let result = Result { try job() }
                DispatchQueue.main.async {
                    self.backupBusy = false
                    self.loadingJournal = false
                    if case .failure(is LibraryBackup.PasswordRejected) = result {
                        self.window.endSheet(progress, returnCode:.continue)
                        return
                    }
                    self.window.endSheet(progress)
                    if restoring && self.library.activeID != originalID {
                        self.sessionBackups?.changed()
                        self.loadingJournal = true
                        self.reflectionTask?.cancel(); self.reflectionRequestID = nil; self.songSearchTask?.cancel()
                        self.web.loadFileURL(page, allowingReadAccessTo:root)
                    }
                    switch result {
                    case .success(let text): self.alert(text)
                    case .failure(is CancellationError): break
                    case .failure(let error): self.alert(error.localizedDescription)
                    }
                }
            }
        }
    }
}
