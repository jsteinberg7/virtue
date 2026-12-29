import AppKit
import WebKit
import LocalAuthentication

let onboardingBiometrics = EnrollmentFixture()

final class EnrollmentFixture: TouchIDCredentialAccess, @unchecked Sendable {
    private let lock = NSLock()
    private var enrolled = false, attempts = 0
    var isEnabled: Bool { lock.withLock { enrolled } }
    var calls: Int { lock.withLock { attempts } }
    func availabilityIssue() -> String? { nil }
    func enable(password:String) throws {
        precondition(!Thread.isMainThread && password == "fern")
        try lock.withLock {
            attempts += 1
            precondition(attempts == 1)
            if importing { throw LAError(.userCancel) }
            enrolled = true
        }
    }
    func unlockPassword() throws -> String { preconditionFailure("Unexpected biometric unlock") }
    func disable() throws { preconditionFailure("Unexpected biometric disable") }
    func cancel() {}
}


private let importing = CommandLine.arguments.contains("--first-import")
private let encrypted = CommandLine.arguments.contains("--encrypted")
private let sharedBackup = encrypted && !importing
private var cancelledBackup = false
private var cancelled = false
private var presentations = 0
private var pairingSheets = 0

// Showing a QR sheet on an invisible test window can activate the app.
// Exercise the actual content and both responses without presenting it.
@MainActor func exercisePairingSheet(_ alert: NSAlert) -> NSApplication.ModalResponse {
    precondition(testing && encrypted && vault.protected && vault.accessible)
    precondition(alert.buttons.map(\.title) == ["Enable capture","Not now"])
    precondition((alert.accessoryView as? NSImageView)?.image != nil)
    pairingSheets += 1
    return importing ? .alertSecondButtonReturn : .alertFirstButtonReturn
}
private var passwordPrompts = 0

private struct NoKeychain: AutoBackupPasswords {
    func save(_ password: String, id: String) throws { preconditionFailure("Unexpected Keychain save") }
    func read(id: String) throws -> String { preconditionFailure("Unexpected Keychain read") }
    func remove(id: String) throws { preconditionFailure("Unexpected Keychain removal") }
}

private func controls(_ window: NSWindow) -> [NSView] {
    func collect(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(collect) }
    return collect(window.contentView!)
}

extension App {
    private var fixtureDrive: URL { vault.control.appendingPathComponent("Fixture Drive", isDirectory:true) }

    private func installFixtureDrive() {
        let directory = fixtureDrive
        try! fm.createDirectory(at:directory, withIntermediateDirectories:false)
        let drive = AutoBackupDrive(suggestedRoot:directory, contains:{ url in
            url == directory || url.deletingLastPathComponent().standardizedFileURL.path == directory.standardizedFileURL.path
        }, identity:{ nil })
        // The launch-time writer captured the original setup. Rebuild it before opting in.
        sessionBackups = nil
        automaticBackupSetup = AutoBackupSetup(defaults:editorDefaults, passwords:NoKeychain(), drive:drive)
        prepareWritingSessionBackups()
    }

    func exerciseWelcome(view: WKWebView) {
        precondition(testing && UUID(uuidString:legacyRoot.lastPathComponent) != nil)
        precondition(legacyRoot.deletingLastPathComponent().standardizedFileURL.path == fm.temporaryDirectory.standardizedFileURL.path)
        precondition(JournalLibrary.needsFirstJournal(at:root) && vault.protected == (encrypted && cancelled))
        presentations += 1
        precondition(presentations == (cancelled ? 2 : 1))
        if sharedBackup { installFixtureDrive() }
        if (!importing || encrypted) && !cancelled {
            let timer = Timer(timeInterval:0.05, repeats:true) { timer in
                guard let dialog = NSApp.modalWindow else { return }
                passwordPrompts += 1
                precondition(passwordPrompts == 1, "Encrypted setup asked for a second password")
                let fields = controls(dialog)
                precondition(fields.compactMap { $0 as? NSSecureTextField }.count == 2)
                if !sharedBackup { timer.invalidate() }
                if encrypted {
                    fields.compactMap { $0 as? NSSecureTextField }.forEach { $0.stringValue = "fern" }
                } else { cancelled = true }
                let title = encrypted ? "Encrypt Library" : "Cancel"
                fields.compactMap { $0 as? NSButton }.first { $0.title == title }!.performClick(nil)
            }
            RunLoop.main.add(timer, forMode:.modalPanel)
        }
        if encrypted && cancelled {
            let timer = Timer(timeInterval:0.05, repeats:true) { timer in
                guard let modal = NSApp.modalWindow else { return }
                let buttons = controls(modal).compactMap { $0 as? NSButton }
                precondition(buttons.contains { $0.title == "Turn On" })
                timer.invalidate()
                cancelledBackup = true
                buttons.first { $0.title == "Cancel" }!.performClick(nil)
            }
            RunLoop.main.add(timer, forMode:.modalPanel)
        }
        let script = """
        if (!journalDialog.open || journalId || entries.length || el('journal-form').inert)
            throw Error('Expected interactive setup with no open journal');
        const intro = el('journal-intro'), paths = el('journal-paths');
        if (!retry) {
            if (intro.hidden || !paths.hidden || !el('journal-privacy').hidden)
                throw Error('Expected welcome before journal setup');
            el('journal-start').click();
            if (!intro.hidden || paths.hidden)
                throw Error('Get started should reveal the journal choices');
            el(importing ? 'journal-import' : 'journal-blank').click();
            if (!importing) {
                el('journal-name').value = 'Test';
                el('journal-continue').click();
            }
        }
        function answer(step, yes) {
            const privacy = el('journal-privacy');
            if (!intro.hidden || !paths.hidden || privacy.hidden || privacy.dataset.step !== step)
                throw Error('Expected ' + step + ', got ' + privacy.dataset.step);
            el(yes ? 'journal-yes' : 'journal-no').click();
        }
        // A blank journal first exercises cancellation at the password prompt.
        const encrypt = secure || (!importing && !retry);
        if (!(secure && retry)) {
            answer('encrypt', encrypt);
            if (encrypt) answer('touchID', secure);
        }
        answer('backup', secure && (retry || !importing));
        if (encrypt) answer('pairPhone', secure);
        if (!el('journal-form').inert) throw Error('Expected setup after the final choice');
        """
        view.callAsyncJavaScript(script, arguments:["importing":importing, "retry":cancelled, "secure":encrypted], in:nil, in:.page) {
            if case .failure(let error) = $0 { fatalError("Setup failed: \(error)") }
        }
    }

    func exerciseWelcomeImport() {
        precondition(importing && vault.protected == encrypted)
        importBusy = true
        prepareImport(Bundle.main.bundleURL.deletingLastPathComponent().appendingPathComponent("Harbor.docx"))
        Timer.scheduledTimer(withTimeInterval:0.05, repeats:true) { timer in
            guard let sheet = self.window.attachedSheet else { return }
            let buttons = controls(sheet).compactMap { $0 as? NSButton }
            precondition(!buttons.contains { $0.title == "Try Again" }, "DOCX conversion failed")
            guard let submit = buttons.first(where: { $0.title == (encrypted ? "Import" : "Import Unencrypted") }) else { return }
            precondition(!buttons.contains { $0.title == "Encrypt & Import…" })
            timer.invalidate()
            func action(_ label:String) -> NSButton {
                controls(sheet).compactMap { $0 as? NSButton }.first { $0.title == label }!
            }
            action("Set date…").performClick(nil)
            precondition(!submit.isEnabled)
            action("Back to review").performClick(nil)
            precondition(submit.isEnabled)
            action("Set date…").performClick(nil)
            let field = controls(sheet).compactMap { $0 as? NSDatePicker }.first { $0.datePickerStyle == .textFieldAndStepper }!
            field.dateValue = Calendar(identifier:.gregorian).date(from:DateComponents(year:2026,month:2,day:10))!
            field.sendAction(field.action,to:field.target)
            action("Set date").performClick(nil)
            precondition(submit.isEnabled && !action("Undo").isHidden)
            if cancelled { submit.performClick(nil) }
            else {
                cancelled = true
                buttons.first { $0.title == "Cancel" }!.performClick(nil)
            }
        }
    }

    func exerciseWelcomeEditor() {
        precondition(vault.protected == encrypted && vault.accessible)
        precondition(pairingSheets == (encrypted ? 1 : 0))
        precondition(ideaReceiver.isPaired(for:library.activeID, root:root) == (encrypted && !importing))
        precondition(onboardingBiometrics.calls == (encrypted ? 1 : 0))
        precondition(onboardingBiometrics.isEnabled == (encrypted && !importing))
        if sharedBackup {
            precondition(!cancelled && presentations == 1 && passwordPrompts == 1 && automaticBackupSetup.isEnabled)
            precondition(vault.touchIDIdentifier != nil && automaticBackupSetup.vaultID == vault.touchIDIdentifier)
        } else {
            precondition(cancelled && presentations == 2)
            precondition(cancelledBackup == encrypted && !automaticBackupSetup.isEnabled)
            precondition(editorDefaults.bool(forKey:"autoBackupOfferDismissed") != encrypted)
        }
        let saved = JournalLibrary(root:root)
        try! saved.loadExisting()
        precondition(saved.activeID == library.activeID && saved.journalsForBackup.map(\.name) == [importing ? "Harbor" : "Test"])
        let entries = try! saved.read(saved.activeID) as! [[String:Any]]
        precondition(entries.count == (importing ? 2 : 0))
        if importing {
            precondition(entries[0]["title"] as? String == "Lighthouse" && entries[1]["date"] as? String == "2026-02-10")
        }
        let check = """
        return !journalDialog.open && journalId === id && entries.length === (importing ? 2 : 1) &&
            (importing ? !emptyJournalDraft && entries[0].title === 'Lighthouse' : emptyJournalDraft);
        """
        web.callAsyncJavaScript(check, arguments:["id":saved.activeID, "importing":importing], in:nil, in:.page) {
            precondition((try! $0.get()) as? Bool == true, "Editor did not open the first journal")
            if sharedBackup {
                self.verifyFirstBackup()
                return
            }
            if encrypted {
                precondition(!fm.fileExists(atPath:legacyRoot.path))
                self.lockJournalLibrary()
                Timer.scheduledTimer(withTimeInterval:0.1,repeats:true) { timer in
                    guard !vault.transitioning && !vault.needsEject else { return }
                    timer.invalidate()
                    try! vault.unlock(password:"fern")
                    let reopened = JournalLibrary(root:root)
                    try! reopened.loadExisting()
                    precondition(reopened.activeID == saved.activeID)
                    try! vault.detach()
                    try! fm.removeItem(at:vault.control)
                    print("PASS encrypted import, retry, canceled backup setup, lock and reopen")
                    exit(0)
                }
                return
            }
            try! fm.removeItem(at:legacyRoot)
            try! fm.removeItem(at:vault.control)
            print(importing ? "PASS first import after preview cancellation" : "PASS first blank journal after password cancellation")
            exit(0)
        }
    }

    private func verifyFirstBackup() {
        let deadline = Date().addingTimeInterval(60)
        Timer.scheduledTimer(withTimeInterval:0.1, repeats:true) { timer in
            precondition(Date() < deadline, "The first automatic backup or lock timed out")
            precondition(self.backupSetupError == nil && self.sessionBackups?.failure == nil)
            guard let filename = self.sessionBackups?.engine.lastFilename else { return }
            if vault.transitioning { return }
            if vault.sessionOpen {
                self.lockJournalLibrary()
                return
            }
            guard !vault.needsEject else { return }
            timer.invalidate()
            precondition(vault.backupCredential == nil)
            let archive = self.fixtureDrive.appendingPathComponent("Virtue Backups").appendingPathComponent(filename)
            let restored = JournalLibrary(root:vault.control.appendingPathComponent("Restore"), firstRun:true)
            try! restored.prepareFirstJournal()
            let count = try! LibraryBackup.restore(archive, into:restored, password:"fern")
            precondition(count == 1 && restored.journalsForBackup.map(\.name) == ["Test (restored)"])
            try! fm.removeItem(at:vault.control)
            print("PASS one password prompt, automatic backup, lock, and restore using the library password")
            exit(0)
        }
    }
}
