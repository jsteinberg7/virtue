import AppKit
import WebKit

private let workspacePrivacyResumes = [
    NSWorkspace.willSleepNotification: NSWorkspace.didWakeNotification,
    NSWorkspace.screensDidSleepNotification: NSWorkspace.screensDidWakeNotification,
    NSWorkspace.sessionDidResignActiveNotification: NSWorkspace.sessionDidBecomeActiveNotification
]
private let screenLocked = Notification.Name("com.apple.screenIsLocked")
private let screenUnlocked = Notification.Name("com.apple.screenIsUnlocked")

extension App {
    func launchWithVault() {
        do {
            #if LOCAL_AGENT_TEST
            precondition(testing && UUID(uuidString:legacyRoot.lastPathComponent) != nil && legacyRoot.path.hasPrefix(fm.temporaryDirectory.path))
            try vault.begin()
            try vault.enable(password:localAgentFixturePassword)
            vault.sessionOpen = true
            #elseif ONBOARDING_TEST
            precondition(testing && UUID(uuidString:legacyRoot.lastPathComponent) != nil && legacyRoot.path.hasPrefix(fm.temporaryDirectory.path))
            try vault.begin()
            #elseif VAULT_UI_TEST
            precondition(testing && UUID(uuidString: legacyRoot.lastPathComponent) != nil)
            try prepareTouchIDLaunchFixtureIfRequested()
            try vault.begin()
            #else
            try vault.begin(preview: testing)
            #endif
            prepareWritingSessionBackups()
            if !testing { observePrivacyEvents() }
            if !vault.protected, try startOnboardingIfNeeded() { return }
            if vault.accessible { try openJournalWindow() }
            else if vault.protected {
                showVaultScreen(bringForward:false)
                if testing { presentJournalWindow() }
                else { window.makeKeyAndOrderFront(nil) }
                touchIDUnlock.prepareForLaunch()
            }
            else { showVaultScreen("Protect your journal library", setup: true) }
            #if VAULT_UI_TEST
            DispatchQueue.main.async { self.exerciseProtectionChoice() }
            #endif
        } catch {
            if vault.needsEject {
                showVaultScreen("Library is still mounted", retryLock: true)
                alert(error.localizedDescription)
            } else {
                alert(error.localizedDescription)
                NSApp.terminate(nil)
            }
        }
    }

    func addVaultMenuItems(to file: NSMenu) {
        file.addItem(.separator())
        if vault.protected {
            let item = file.addItem(withTitle: "Lock Library", action: #selector(lockJournalLibrary), keyEquivalent: "")
            shortcuts.bind(item, to: "storage-lock")
            item.target = self
        } else {
            let item = file.addItem(withTitle: "Password Protect Library…", action: #selector(protectJournalLibrary), keyEquivalent: "")
            shortcuts.bind(item, to: "storage-protect")
            item.target = self
        }
    }

    private func showVaultScreen(_ status: String = "Library locked", busy: Bool = false, retryLock: Bool = false,
                                 setup: Bool = false, note: String? = nil, bringForward: Bool = true) {
        if window == nil {
            window = journalWindow(width:660,height:470)
            if !testing { window.center() }
        }
        window.isReleasedWhenClosed = false
        window.title = "Virtue"
        window.delegate = self
        window.appearance = nil
        window.backgroundColor = .windowBackgroundColor
        let view = VaultScreen(status:status,working:busy || touchIDUnlock.isBusy)
        if !busy && setup {
            view.addNote("A password encrypts your entries, journal names, and media on this Mac.")
            let protect = NSButton(title: "Set Password…", target: self, action: #selector(protectJournalLibrary))
            protect.keyEquivalent = "\r"
            view.addButton(protect,symbol:"lock.fill")
            view.addButton(NSButton(title:"Continue Unencrypted",target:self,action:#selector(chooseUnencrypted)),
                           symbol:"lock.open",secondary:true)
        } else if !busy {
            let touch = retryLock ? (enabled:false,available:false) : touchIDUnlock.lockStatus
            if touch.available {
                let unlock = NSButton(title:touchIDUnlock.isBusy ? "Waiting for Touch ID…" : "Unlock with Touch ID",
                                      target:self,action:#selector(unlockLibraryWithTouchID))
                unlock.isEnabled = !touchIDUnlock.isBusy
                unlock.keyEquivalent = "\r"
                view.addButton(unlock,symbol:"touchid")
            }
            let button = NSButton(title:retryLock ? "Retry Lock" : touch.enabled ? "Use Password…" : "Unlock…",target:self,
                                  action:retryLock ? #selector(retryVaultLock) : #selector(unlockJournalLibrary))
            button.bezelStyle = .rounded
            if !touch.available { button.keyEquivalent = "\r" }
            view.addButton(button,symbol:retryLock ? "lock.rotation" : "key",secondary:touch.available)
            if let message = note ?? (touch.enabled && !touch.available ? "Touch ID is unavailable. Use your library password." : nil) {
                view.addNote(message)
            }
        }
        setupMenu()
        window.contentView = view
        if !testing { window.alphaValue = 1 }
        if bringForward && !vault.autoLockPending {
            presentJournalWindow()
        }
    }

    func setupMenu() {
        let bar = NSMenu()
        let item = NSMenuItem()
        let actions = NSMenu(title: "Virtue")
        bar.addItem(item)
        item.submenu = actions
        shortcuts.cancelRecording()
        shortcuts.menuItems.removeAll()
        shortcuts.bind(actions.addItem(withTitle: "Quit Virtue", action: #selector(NSApplication.terminate(_:)), keyEquivalent: ""), to: "quit")
        if onboarding != nil {
            let edit = NSMenu(title:"Edit")
            bar.addItem(NSMenuItem())
            bar.items.last?.submenu = edit
            edit.addItem(withTitle:"Cut",action:#selector(NSText.cut(_:)),keyEquivalent:"x")
            edit.addItem(withTitle:"Copy",action:#selector(NSText.copy(_:)),keyEquivalent:"c")
            edit.addItem(withTitle:"Paste",action:#selector(NSText.paste(_:)),keyEquivalent:"v")
            edit.addItem(withTitle:"Select All",action:#selector(NSText.selectAll(_:)),keyEquivalent:"a")
        }
        NSApp.mainMenu = bar
    }

    @objc private func chooseUnencrypted() {
        guard !vault.transitioning, !vault.protected, web == nil else { return }
        do { try vault.useUnencryptedLibrary(); reopenEditor() }
        catch { alert(error.localizedDescription) }
    }

    private func observePrivacyEvents() {
        let workspace = NSWorkspace.shared.notificationCenter
        for (pause,resume) in workspacePrivacyResumes {
            workspace.addObserver(self, selector: #selector(privacyEvent(_:)), name: pause, object: nil)
            workspace.addObserver(self, selector: #selector(resumeAfterPrivacy(_:)), name: resume, object: nil)
        }
        let distributed = DistributedNotificationCenter.default()
        distributed.addObserver(self, selector:#selector(privacyEvent(_:)), name:screenLocked, object:nil)
        distributed.addObserver(self, selector:#selector(resumeAfterPrivacy(_:)), name:screenUnlocked, object:nil)
    }

    @objc func resumeAfterPrivacy(_ event: Notification) {
        touchIDUnlock.privacyResumed(event.name)
        if vault.accessible && [NSWorkspace.didWakeNotification, NSWorkspace.sessionDidBecomeActiveNotification].contains(event.name) {
            sessionBackups?.resume()
        }
    }

    func windowDidBecomeKey(_ notification: Notification) { touchIDUnlock.checkForeground() }
    func windowDidMiniaturize(_ notification: Notification) { touchIDUnlock.leftWindow() }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        touchIDUnlock.leftWindow()
        touchIDUnlock.checkForeground()
        return true
    }

    @objc func privacyEvent(_ event: Notification) {
        let cancelledTouchID = touchIDUnlock.cancel()
        sessionBackups?.pause {}
        if importBusy { cancelImportForPrivacy() }
        if onboarding != nil, NSApp.modalWindow != nil { NSApp.abortModal() }
        guard vault.protected || (enablingLibraryProtection && vault.transitioning) else { return }
        if let resume = workspacePrivacyResumes[event.name] ?? (event.name == screenLocked ? screenUnlocked : nil) {
            touchIDUnlock.waitForPrivacyResume(resume)
        }
        suspendLocalAgents()
        guard vault.sessionOpen || vault.transitioning else {
            if NSApp.modalWindow != nil { NSApp.abortModal() }
            if cancelledTouchID { updateTouchIDLockScreen() }
            return
        }
        vault.autoLockPending = true
        photosLibrary.cancel()
        web?.isHidden = true
        window?.alphaValue = 0
        continueAutoLock()
    }

    private func continueAutoLock() {
        guard vault.autoLockPending, !vault.lockCheckScheduled else { return }
        if let sheet = window?.attachedSheet {
            sheet.alphaValue = 0
            window.endSheet(sheet, returnCode: .cancel)
        }
        if NSApp.modalWindow != nil { NSApp.abortModal() }
        if vault.transitioning || importBusy || backupBusy {
            vault.lockCheckScheduled = true
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) {
                vault.lockCheckScheduled = false
                self.continueAutoLock()
            }
        } else if let setup = onboarding {
            setup.dispose()
            vault.sessionOpen = false
            vault.transitioning = true
            showVaultScreen("Locking…", busy:true)
            finishVaultLock()
        } else if loadingJournal && vault.sessionOpen {
            vault.transitioning = true
            let lock = {
                self.releaseEditor {
                    self.showVaultScreen("Locking…", busy: true)
                    self.finishVaultLock()
                }
            }
            if let backups = sessionBackups { backups.pause(lock) } else { lock() }
        } else if vault.sessionOpen, web != nil {
            lockJournalLibrary()
        }
    }

    func reopenEditor() {
        if vault.protected && vault.autoLockPending {
            vault.sessionOpen = false
            vault.transitioning = true
            finishVaultLock()
            return
        }
        do {
            vault.sessionOpen = true
            let previousWindow = window
            if try !startOnboardingIfNeeded() { try openJournalWindow() }
            if let previousWindow, previousWindow !== window {
                previousWindow.delegate = nil
                previousWindow.isReleasedWhenClosed = false
                previousWindow.close()
            }
        } catch {
            vault.sessionOpen = false
            if vault.protected { finishVaultLock() }
            alert(error.localizedDescription)
        }
    }

    private func releaseEditor(then completion: @escaping () -> Void) {
        guard let editor = web else { completion(); return }
        // A media decoder can outlive its view and hold the encrypted volume open.
        // Only unload after saving. A stalled renderer must never prevent a lock.
        var finished = false
        let finish = {
            guard !finished else { return }
            finished = true
            self.discardEditor()
            completion()
        }
        editor.callAsyncJavaScript("return window.releaseEditorMedia?.()", arguments: [:], in: nil, in: .page) { _ in
            finish()
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 1, execute: finish)
    }

    private func discardEditor() {
        editorAutosave.finish()
        suspendLocalAgents()
        backupUploadProbe.select(nil)
        stopIdeaDelivery()
        clearBookmarkRequests()
        cancelChatHistoryReads()
        resetEntryMedia()
        vault.sessionOpen = false
        loadingJournal = true
        reflectionRequestID = nil
        chatAgentQuestion = nil
        chatAgentAuthorizedCall = nil
        reflectionTask?.cancel()
        reflectionTask = nil
        songSearchTask?.cancel()
        songSearchTask = nil
        focusRequested = false
        if let previous = presentationBeforeFocus { NSApp.presentationOptions = previous; presentationBeforeFocus = nil }
        if focusOwnsFullscreen, !changingFullscreen, window.styleMask.contains(.fullScreen) { window.toggleFullScreen(nil) }
        focusOwnsFullscreen = false
        web?.onDrop = nil
        web?.stopLoading()
        web?.navigationDelegate = nil
        web?.configuration.userContentController.removeScriptMessageHandler(forName: "journal")
        web?.removeFromSuperview()
        web = nil
        library = nil
    }

    // Capture the latest DOM-backed editor state before taking its WebKit process out of service.
    // Hiding it first prevents keystrokes or journal switches after the captured revision.
    private func freezeEditor(_ label: String, forImport: Bool = false, backingUpOnQuit: Bool = false,
                              enrollingTouchID: Bool = false, then completion: @escaping (Bool) -> Void) {
        guard !vault.transitioning, vault.canSnapshot, let editor = web, !loadingJournal,
              importBusy == forImport, !backupBusy, window.attachedSheet == nil else {
            alert("Finish the current operation before closing the library.")
            completion(false)
            return
        }
        if !enrollingTouchID { touchIDUnlock.cancel() }
        cancelPhotoSuggestions()
        suspendLocalAgents()
        stopIdeaDelivery()
        clearBookmarkRequests()
        cancelChatHistoryReads()
        editorAutosave.finish()
        vault.transitioning = true
        window.makeFirstResponder(nil)
        showVaultScreen(label, busy: true)
        editor.callAsyncJavaScript("closeBookmarks(); cancelPhotoSuggestions(); return {id: journalId, revision: saveRevision, entries: emptyJournalDraft ? null : JSON.stringify(entries), chat: window.pendingChatHistoryRecord?.() ?? null}",
                                   arguments: [:], in: nil, in: .page) { result in
            var editorSaved = false
            do {
                let value = try result.get()
                guard let state = value as? [String:Any], let id = state["id"] as? String,
                      self.library.activeID == id else { throw JournalVault.Issue("Could not save the journal before closing it.") }
                if let snapshot = state["entries"] as? String {
                    try self.library.writeEditorSnapshot(snapshot, for:id)
                    self.noteWritingRevision(state["revision"] as? Int)
                    self.lastSaveFailed = false
                } else if !(state["entries"] is NSNull) || self.lastSaveFailed {
                    throw JournalVault.Issue("The latest changes could not be saved. Keep the library open and try again.")
                }
                editorSaved = true
                try self.persistPendingChat(state,journal:id)
                let release = {
                    self.releaseEditor {
                        if let stopping = self.songPlayback.pendingStop {
                            Task {
                                await stopping.value
                                if backingUpOnQuit { await self.songPlayback.settleBeforeQuit() }
                                completion(true)
                            }
                        } else { completion(true) }
                    }
                }
                if let backups = self.sessionBackups {
                    if backingUpOnQuit {
                        backups.finishSession(root: self.library.root, mayContinue: { !vault.autoLockPending }, done: release)
                    } else { backups.pause(release) }
                } else { release() }
            } catch {
                vault.transitioning = false
                if vault.autoLockPending && vault.protected {
                    self.showVaultScreen("The latest changes could not be saved", retryLock: true)
                } else {
                    vault.autoLockPending = false
                    editor.isHidden = false
                    if !testing { self.window.alphaValue = 1 }
                    self.window.contentView = editor
                    self.window.makeFirstResponder(editor)
                    self.menu()
                }
                if !editorSaved {
                    self.lastSaveFailed = true
                    editor.evaluateJavaScript("saveStatus(false)")
                }
                if vault.accessible {
                    self.startIdeaDelivery()
                    self.configureLocalAgents()
                    editor.callAsyncJavaScript("window.resumeChatHistoryAfterFreeze?.(chatFailed); resumePhotoPreviews(true)",
                        arguments:["chatFailed":editorSaved],in:nil,in:.page) { _ in }
                }
                self.alert("Virtue couldn’t save your latest changes. Your journal is still open.\n\n" + error.localizedDescription)
                completion(false)
            }
        }
    }

    func touchIDEnrollmentPassword() -> String? { passwordDialog(setup:false, forTouchID:true) }

    private func passwordDialog(setup: Bool, importing: Bool = false, forTouchID: Bool = false) -> String? {
        let dialog = NSAlert()
        dialog.messageText = forTouchID ? "Turn on Touch ID" : (setup ? "Password protect your library" : "Unlock your library")
        if setup {
            let details: String
            if importing {
                details = "This password protects the import, all your existing Virtue journals, and their attachments. Virtue verifies the encrypted copy before removing the old library folder. Your source document keeps its current password settings."
            } else {
                details = fm.fileExists(atPath: legacyRoot.path)
                    ? "Virtue will encrypt the current library, verify the copy, and remove the original Virtue data folder. Existing backups, source documents and system snapshots keep their current protection."
                    : "Your journal names, entries and media will be stored in an encrypted library on this Mac."
            }
            dialog.informativeText = details + " Store this password somewhere safe. It cannot be recovered."
        } else if forTouchID {
            dialog.informativeText = "Virtue will save your changes and reopen this library to verify the password. Then confirm with Touch ID. Keep your library password for recovery."
        } else { dialog.informativeText = "Enter the password you chose for this library." }
        dialog.addButton(withTitle: importing ? "Encrypt & Import" : (setup ? "Encrypt Library" : forTouchID ? "Continue" : "Unlock"))
        dialog.addButton(withTitle: "Cancel").keyEquivalent = "\u{1b}"
        let first = NSSecureTextField(frame: NSRect(x: 0, y: setup ? 34 : 0, width: 320, height: 26))
        first.placeholderString = setup ? "New password (at least \(DiskImage.minimumPasswordLength) characters)" : "Password"
        let confirm = NSSecureTextField(frame: NSRect(x: 0, y: 0, width: 320, height: 26))
        confirm.placeholderString = "Confirm password"
        let fields = NSView(frame: NSRect(x: 0, y: 0, width: 320, height: setup ? 60 : 26))
        fields.addSubview(first)
        if setup { fields.addSubview(confirm); first.nextKeyView = confirm }
        dialog.accessoryView = fields
        dialog.window.initialFirstResponder = first
        if testing {
            dialog.layout()
            BackgroundTestUI.show(dialog.window)
        }
        defer { first.stringValue = ""; confirm.stringValue = "" }
        while !(importing && importCancelledForPrivacy) && dialog.runModal() == .alertFirstButtonReturn {
            let value = first.stringValue
            if !setup { return value }
            guard let error = DiskImage.newPasswordError(value, confirmation: confirm.stringValue, maximumBytes: JournalVault.maximumPasswordBytes)
            else { return value }
            alert(error)
        }
        return nil
    }

    func changeJournalPassword() {
        guard vault.accessible, let oldID = vault.touchIDIdentifier, !touchIDUnlock.isBusy,
              !loadingJournal, !importBusy, !backupBusy, !changingBackupSettings,
              let origin = web, window.attachedSheet == nil, NSApp.modalWindow == nil else { return }
        let backups = automaticBackupSetup.isEnabled
        if let linked = automaticBackupSetup.vaultID, linked != oldID {
            alert("Automatic backups are linked to a different library. Set them up again in Settings before changing your password.")
            return
        }
        let dialog = NSAlert()
        dialog.messageText = "Change library password"
        dialog.informativeText = backups
            ? "Your new password will also protect future automatic backups. Keep your old passwords for earlier backups."
            : "This changes the password for all journals in this library. Earlier backups keep their original passwords."
        dialog.addButton(withTitle:"Change Password")
        dialog.addButton(withTitle:"Cancel").keyEquivalent = "\u{1b}"
        let fields = NSView(frame:NSRect(x:0, y:0, width:320, height:94))
        func field(_ label:String, _ y:CGFloat) -> NSSecureTextField {
            let input = NSSecureTextField(frame:NSRect(x:0, y:y, width:320, height:26))
            input.placeholderString = label
            input.setAccessibilityLabel(label)
            fields.addSubview(input)
            return input
        }
        let current = field("Current password", 68)
        let next = field("New password (at least \(DiskImage.minimumPasswordLength) characters)", 34)
        let confirm = field("Confirm new password", 0)
        current.nextKeyView = next
        next.nextKeyView = confirm
        dialog.accessoryView = fields
        dialog.window.initialFirstResponder = current
        if testing { dialog.layout(); BackgroundTestUI.show(dialog.window) }
        defer { current.stringValue = ""; next.stringValue = ""; confirm.stringValue = "" }
        while vault.accessible, web === origin, dialog.runModal() == .alertFirstButtonReturn {
            guard vault.accessible, web === origin, oldID == vault.touchIDIdentifier,
                  !changingBackupSettings, !touchIDUnlock.isBusy else { return }
            let old = current.stringValue, new = next.stringValue
            guard !old.isEmpty else { alert("Enter your current password."); continue }
            if let error = DiskImage.newPasswordError(new, confirmation:confirm.stringValue, maximumBytes:JournalVault.maximumPasswordBytes) {
                alert(error)
                continue
            }
            guard !old.utf8.elementsEqual(new.utf8) else { alert("Choose a different password."); continue }
            freezeEditor("Changing password…") { saved in
                guard saved else { return }
                guard !vault.autoLockPending else { self.finishVaultLock(); return }
                self.openEncryptedLibrary(beforeReopen:{ ready in
                    // The image identity changes at the atomic swap, even if a
                    // privacy lock arrived or reopening the editor must wait.
                    guard let id = vault.touchIDIdentifier, id != oldID else { return }
                    if backups {
                        self.prepareWritingSessionBackups()
                        if let problem = self.backupSetupError, ready {
                            self.alert("Password changed. Check automatic backups in Settings. " + problem.message)
                        }
                    }
                    self.touchIDUnlock.updatePassword(previousID:oldID, password:ready ? new : nil)
                }) {
                    try vault.changePassword(from:old, to:new, forBackups:backups)
                }
            }
            return
        }
    }

    @objc func protectJournalLibrary() {
        enableLibraryProtection()
    }

    // The importer writes to the mounted vault before the replacement editor reads its first entry.
    func protectForImport(then completion: @escaping (Bool) -> Void) {
        guard importBusy, !importCancelledForPrivacy, web != nil, !loadingJournal, vault.accessible else {
            completion(false)
            return
        }
        enableLibraryProtection(forImport: completion)
    }

    private func enableLibraryProtection(forImport completion: ((Bool) -> Void)? = nil) {
        let importing = completion != nil
        guard !vault.transitioning, !vault.protected, !backupBusy, importBusy == importing, window.attachedSheet == nil,
              let password = passwordDialog(setup: true, importing: importing), !(importing && importCancelledForPrivacy) else {
            completion?(false)
            onboarding?.show()
            return
        }
        enablingLibraryProtection = true
        let forBackups = onboarding?.requestBackup == true
        let encrypt = {
            self.openEncryptedLibrary(beforeReopen:completion, enrollmentPassword:self.onboarding?.requestTouchID == true ? password : nil) {
                try vault.enable(password:password, forBackups:forBackups)
            }
        }
        if web == nil {
            vault.transitioning = true
            if onboarding == nil { showVaultScreen("Encrypting your library…", busy: true) }
            encrypt()
            return
        }
        freezeEditor("Encrypting your library…", forImport: importing) { saved in
            if saved { encrypt() }
            else {
                self.enablingLibraryProtection = false
                completion?(false)
            }
        }
    }

    func reopenForTouchIDEnrollment(_ password: String, stillCurrent: @escaping () -> Bool,
                                    then completion: @escaping (Bool) -> Void) {
        freezeEditor("Saving your library…",enrollingTouchID:true) { saved in
            guard saved else { completion(false); return }
            guard stillCurrent(), !vault.autoLockPending else {
                completion(false)
                self.finishVaultLock()
                return
            }
            self.showVaultScreen("Verifying library password…",busy:true)
            let forBackups = self.automaticBackupSetup.vaultID != nil
            self.openEncryptedLibrary(beforeReopen:completion) { try vault.unlock(password:password, forBackups:forBackups) }
        }
    }

    func updateTouchIDLockScreen(_ note: String? = nil) {
        guard vault.protected, !vault.transitioning, !vault.autoLockPending, !vault.sessionOpen, web == nil, !vault.needsEject else { return }
        showVaultScreen(note:note,bringForward:false)
    }

    @objc private func unlockJournalLibrary() {
        guard !vault.transitioning, !vault.autoLockPending, vault.protected, !vault.sessionOpen, web == nil, NSApp.modalWindow == nil else { return }
        if touchIDUnlock.cancel() { updateTouchIDLockScreen() }
        guard let password = passwordDialog(setup:false) else { return }
        openVaultWithPassword(password)
    }

    func openVaultWithPassword(_ password: String) {
        guard !vault.transitioning, !vault.autoLockPending, vault.protected, !vault.sessionOpen, !vault.needsEject, web == nil else { return }
        vault.transitioning = true
        showVaultScreen("Unlocking…", busy:true)
        let forBackups = automaticBackupSetup.vaultID != nil
        openEncryptedLibrary { try vault.unlock(password:password, forBackups:forBackups) }
    }

    private func openEncryptedLibrary(beforeReopen: ((Bool) -> Void)? = nil, enrollmentPassword:String? = nil, _ action: @escaping () throws -> Void) {
        DispatchQueue.global(qos: .userInitiated).async {
            let result = Result { try action() }
            DispatchQueue.main.async {
                vault.transitioning = false
                self.enablingLibraryProtection = false
                if let setup = self.onboarding {
                    if case .success = result, vault.protected, vault.needsEject, !vault.autoLockPending {
                        vault.sessionOpen = true
                        if let enrollmentPassword {
                            self.touchIDUnlock.enrollDuringSetup(setup,password:enrollmentPassword)
                        } else { setup.createOrImport() }
                        return
                    }
                    if case .failure(let error) = result, !vault.protected, !vault.needsEject {
                        vault.autoLockPending = false
                        if !testing { self.window.alphaValue = 1 }
                        setup.show(error:error.localizedDescription)
                        return
                    }
                    setup.dispose()
                }
                switch result {
                case .success:
                    beforeReopen?(vault.protected && vault.needsEject && !vault.autoLockPending && (!self.importBusy || !self.importCancelledForPrivacy))
                    self.reopenEditor()
                case .failure(let error):
                    if !vault.needsEject { vault.autoLockPending = false }
                    if vault.needsEject { self.showVaultScreen("Library is still mounted", retryLock: true) }
                    else if vault.protected { self.showVaultScreen() }
                    else if vault.choseUnencrypted || testing { self.reopenEditor() }
                    else { self.showVaultScreen("Protect your journal library", setup: true) }
                    beforeReopen?(false)
                    self.alert(error.localizedDescription)
                }
            }
        }
    }

    @objc func lockJournalLibrary() {
        guard vault.protected, vault.canSnapshot, !vault.transitioning else { return }
        freezeEditor("Locking…") { if $0 { self.finishVaultLock() } }
    }

    @objc private func retryVaultLock() {
        guard !vault.transitioning else { return }
        if vault.sessionOpen, web != nil { lockJournalLibrary(); return }
        vault.transitioning = true
        showVaultScreen("Locking…", busy: true)
        finishVaultLock()
    }

    private func finishVaultLock(then completion: ((Bool) -> Void)? = nil) {
        DispatchQueue.global(qos: .userInitiated).async {
            let result = Result { try vault.detach() }
            DispatchQueue.main.async {
                vault.transitioning = false
                switch result {
                case .success:
                    let privacyLock = vault.autoLockPending
                    if completion == nil {
                        if vault.protected { self.showVaultScreen(bringForward:false) }
                        else if vault.choseUnencrypted || testing { self.reopenEditor() }
                        else { self.showVaultScreen("Protect your journal library", setup: true) }
                    }
                    vault.autoLockPending = false
                    if completion == nil && vault.protected { self.touchIDUnlock.finishedLock(forPrivacy:privacyLock) }
                    completion?(true)
                case .failure(let error):
                    self.showVaultScreen("Library is still mounted", retryLock: true)
                    self.alert("Close anything using the encrypted volume, then retry. " + error.localizedDescription)
                    completion?(false)
                }
            }
        }
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        if sender === window { NSApp.terminate(nil); return false }
        return true
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        touchIDUnlock.cancel()
        guard !vault.transitioning, !vault.autoLockPending, !importBusy, !backupBusy, window?.attachedSheet == nil else { return .terminateCancel }
        if drawingOpen {
            alert("Insert or discard your drawing before quitting.")
            return .terminateCancel
        }
        if vault.sessionOpen && web != nil {
            guard vault.canSnapshot else {
                alert("The library volume is unavailable. Keep the editor open to preserve unsaved changes.")
                return .terminateCancel
            }
            if loadingJournal { return .terminateCancel }
            freezeEditor("Closing library…", backingUpOnQuit: true) { saved in
                if !saved { sender.reply(toApplicationShouldTerminate: false) }
                else if vault.protected { self.finishVaultLock { sender.reply(toApplicationShouldTerminate: $0) } }
                else { sender.reply(toApplicationShouldTerminate: true) }
            }
            return .terminateLater
        }
        if (vault.protected || vault.needsEject) && window != nil {
            vault.transitioning = true
            finishVaultLock { sender.reply(toApplicationShouldTerminate: $0) }
            return .terminateLater
        }
        return .terminateNow
    }
}
