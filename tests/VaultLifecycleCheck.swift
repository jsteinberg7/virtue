import AppKit
import LocalAuthentication
import WebKit

private let fixturePassword = "fern"
private let changedPassword = "maple grove"
private let launchFixture = CommandLine.arguments.contains("--touch-id-launch-fixture")
private var fixtureFrontmost = true
private var didUnlockLaunchFixture = false
private var zoomSuite: String { "Virtue.ZoomFixture." + legacyRoot.lastPathComponent }
private var phase = 0
private var afterWrongEnrollment: (() -> Void)?
private var afterFailedClose: (() -> Void)?
private var expectedFinalEntries: NSArray?
private var savedMinimapWidth = 0
private var verifyMinimapWidth: String {
    """
    const map = el('minimap');
    const renderedLimit = Number(el('minimap-resizer').getAttribute('aria-valuemax'));
    if (map.hidden || map.style.width !== '\(savedMinimapWidth)px' ||
        Math.abs(map.getBoundingClientRect().width - Math.min(\(savedMinimapWidth),renderedLimit)) > 1)
        throw Error('The reopened journal lost its minimap width');
    """
}
private func checkpoint(_ message: String) { FileHandle.standardError.write(Data((message + "\n").utf8)) }

func takeExpectedVaultSaveAlert(_ message: String) -> Bool {
    if let check = afterWrongEnrollment {
        precondition(!message.isEmpty && !vault.needsEject && !vault.sessionOpen, "A wrong enrollment password must leave the image locked")
        afterWrongEnrollment = nil
        DispatchQueue.main.async(execute:check)
        return true
    }
    guard let check = afterFailedClose, message.hasPrefix("Virtue couldn’t save your latest changes.") else { return false }
    afterFailedClose = nil
    DispatchQueue.main.async(execute: check)
    return true
}

// Isolate enrollment state and every hardware prompt from the real Mac. The synthetic
// stale read deliberately succeeds after cancellation to exercise the UI's second guard.
private final class FixtureTouchIDState: @unchecked Sendable {
    private let lock = NSLock()
    private let expectedPassword: String
    init(_ expectedPassword: String) { self.expectedPassword = expectedPassword }
    private var password: String?
    private var enrollments = 0, reads = 0
    var stats: (enabled:Bool,enrollments:Int,reads:Int) { lock.withLock { (password != nil,enrollments,reads) } }
    var delayNext = false
    var cancelNext = false
    var available = true
    let resume = DispatchSemaphore(value:0)
    func save(_ value: String) {
        precondition(value == expectedPassword)
        lock.withLock { password = value; enrollments += 1 }
    }
    func read() -> String {
        let value = lock.withLock { reads += 1; return password! }
        return value
    }
    func remove() { lock.withLock { password = nil } }
}

private final class FixtureTouchIDAccess: TouchIDCredentialAccess {
    let shared: FixtureTouchIDState, delayed: Bool, shouldCancel: Bool
    init(_ shared: FixtureTouchIDState) {
        self.shared = shared
        delayed = shared.delayNext
        shouldCancel = shared.cancelNext
    }
    var isEnabled: Bool { shared.stats.enabled }
    func availabilityIssue() -> String? { shared.available ? nil : "Synthetic Touch ID lockout" }
    func enable(password: String) throws { shared.save(password) }
    func unlockPassword() throws -> String {
        let password = shared.read()
        if delayed { precondition(shared.resume.wait(timeout:.now()+8) == .success) }
        if shouldCancel { throw LAError(.userCancel) }
        return password
    }
    func disable() throws { shared.remove() }
    func cancel() { if delayed { shared.resume.signal() } }
}

private let fixtureTouchID = FixtureTouchIDState(fixturePassword)
private let changedTouchID = FixtureTouchIDState(changedPassword)
private enum TouchIDPhase { case initial, passwordFallback, enrolled, biometricUnlock, manualUnlock, passwordChanged(UUID), changedUnlock, finished }
private var touchIDPhase = TouchIDPhase.initial

extension App {
    private func useFixtureCredential(_ id: UUID) {
        touchIDUnlock.fixtureWindowIsFrontmost = { fixtureFrontmost }
        touchIDUnlock.fixtureCredential = { requested in
            precondition(requested == id)
            return FixtureTouchIDAccess(fixtureTouchID)
        }
    }

    func prepareTouchIDLaunchFixtureIfRequested() throws {
        guard launchFixture else { return }
        precondition(testing && UUID(uuidString:legacyRoot.lastPathComponent) != nil
                     && legacyRoot.deletingLastPathComponent().standardizedFileURL == fm.temporaryDirectory.standardizedFileURL)
        let seed = JournalVault(legacy:legacyRoot)
        try seed.begin()
        try seed.enable(password:fixturePassword)
        try seed.detach()
        useFixtureCredential(seed.touchIDIdentifier!)
        fixtureTouchID.save(fixturePassword)
        fixtureTouchID.cancelNext = true
    }

    private func fixtureActivation(_ active: Bool) {
        fixtureFrontmost = active
        if active { applicationDidBecomeActive(Notification(name:NSApplication.didBecomeActiveNotification)) }
        else { applicationDidResignActive(Notification(name:NSApplication.didResignActiveNotification)) }
    }

    private func descendants(_ view: NSView) -> [NSView] {
        [view] + view.subviews.flatMap { descendants($0) }
    }

    private func clickWithPassword(_ title: String, fields expected: Int, password: String = fixturePassword) {
        guard let content = window.contentView,
              let button = descendants(content).compactMap({ $0 as? NSButton }).first(where: { $0.title == title }) else {
            fatalError("Missing native button: " + title)
        }
        checkpoint("Clicking " + title)
        fillPasswordDialog(Array(repeating:password,count:expected),submit:expected == 2 ? "Encrypt Library" : "Unlock")
        button.performClick(nil)
    }

    private func fillPasswordDialog(_ values: [String], submit title: String) {
        let fill = Timer(timeInterval:0.05,repeats:true) { timer in
            guard let prompt = NSApp.modalWindow?.contentView else { return }
            let fields = self.descendants(prompt).compactMap { $0 as? NSSecureTextField }
            guard fields.count == values.count else { return }
            timer.invalidate()
            if values.count == 3 {
                precondition(fields[0].placeholderString == "Current password" &&
                             fields[1].placeholderString?.hasPrefix("New password") == true &&
                             fields[2].placeholderString == "Confirm new password")
            }
            for (field,value) in zip(fields,values) { field.stringValue = value }
            guard let button = self.descendants(prompt).compactMap({$0 as? NSButton}).first(where:{$0.title == title}) else {
                fatalError("Missing password submit button")
            }
            button.performClick(nil)
        }
        RunLoop.main.add(fill,forMode:.common)
        RunLoop.main.add(fill,forMode:.modalPanel)
    }

    func exerciseProtectionChoice() {
        precondition(testing && UUID(uuidString:legacyRoot.lastPathComponent) != nil && legacyRoot.path.hasPrefix(fm.temporaryDirectory.path))
        if launchFixture {
            waitForTouchID({ fixtureTouchID.stats.reads == 1 && !self.touchIDUnlock.isBusy }) {
                precondition(self.web == nil && !vault.needsEject && !vault.sessionOpen)
                self.fixtureActivation(false)
                self.fixtureActivation(true)
                self.updateTouchIDLockScreen()
                DispatchQueue.main.asyncAfter(deadline:.now()+0.2) {
                    precondition(fixtureTouchID.stats.reads == 1 && self.web == nil, "Cancelling must not start another prompt")
                    let buttons = self.descendants(self.window.contentView!).compactMap { $0 as? NSButton }
                    precondition(buttons.contains { $0.title == "Use Password…" && $0.isEnabled })
                    guard let retry = buttons.first(where:{ $0.title == "Unlock with Touch ID" && $0.isEnabled }) else {
                        fatalError("Missing Touch ID retry")
                    }
                    fixtureTouchID.cancelNext = false
                    retry.performClick(nil)
                }
            }
            return
        }
        precondition(web == nil && !vault.accessible && !fm.fileExists(atPath:legacyRoot.path))
        DispatchQueue.main.asyncAfter(deadline:.now()+20) {
            checkpoint("Fixture state: phase=\(phase), accessible=\(vault.accessible), transitioning=\(vault.transitioning), waitingForLock=\(vault.autoLockPending), loading=\(self.loadingJournal), page=\(self.web?.url?.lastPathComponent ?? "none")")
        }
        // The real disk image is created, mounted, and ejected several times during the check.
        DispatchQueue.main.asyncAfter(deadline:.now()+180) { fatalError("Vault lifecycle check timed out in phase \(phase)") }
        clickWithPassword("Set Password…", fields:2)
    }

    private func exerciseSavedBookmarks() throws {
        let testEntry: [String:Any] = [
            "id":"meeting", "date":"2026-12-01", "title":"Work meeting",
            "blocks":[["id":"notes", "type":"text", "text":"prefix kept words private remainder"]],
            "bookmarks":[["id":"saved-words", "segments":[["fieldId":"notes", "start":7, "end":17, "raw":"kept words"]]]]
        ]
        try JSONSerialization.data(withJSONObject:[testEntry]).write(to:library.journalURL(for:"business"), options:.atomic)
        do {
            try library.select("business", bookmark:.init(entryID:"meeting", bookmarkID:"deleted-mark"))
            fatalError("A stale bookmark changed the active journal")
        } catch { precondition(library.activeID == "personal") }
        let check = """
        openBookmarks();
        el('bookmark-scope').value = 'all';
        el('bookmark-scope').dispatchEvent(new Event('change'));
        for (let i = 0; i < 100 && bookmarkRequest; i++) await new Promise(r => setTimeout(r, 40));
        const row = otherBookmarks[0];
        if (otherBookmarks.length !== 1 || row.journalId !== 'business' || row.journalName !== 'Business' ||
            row.entryId !== 'meeting' || row.bookmarkId !== 'saved-words' || row.excerpt !== 'kept words' ||
            Object.keys(row).sort().join() !== 'bookmarkId,date,entryId,excerpt,journalId,journalName,title' ||
            JSON.stringify(otherBookmarks).includes('private remainder')) throw Error('Incorrect native bookmark results');
        if (chatSourcesFor('journal',entries[0].id).some(s=>s.text.includes('kept words'))) throw Error('Cross-journal chat source');
        const title = section(entries[0].id).querySelector('h1');
        title.innerText = 'Edit before bookmark jump';
        title.dispatchEvent(new Event('input'));
        const target = [...document.querySelectorAll('.bookmark-go')].find(b=>b.textContent.includes('kept words'));
        if (!target) throw Error('Missing remote bookmark button');
        target.click();
        """
        web.callAsyncJavaScript(check, arguments:[:], in:nil, in:.page) { result in
            if case .failure(let error) = result { fatalError(String(describing:error)) }
        }
    }

    private func checkZoom(_ percent: Int) {
        precondition(Int((web.pageZoom * 100).rounded()) == percent, "Unexpected editor scale at \(percent)%")
    }

    private var zoomMenu: NSMenu {
        guard let menu = NSApp.mainMenu?.items.compactMap(\.submenu).first(where: { $0.title == "View" }) else {
            fatalError("Missing native View menu")
        }
        return menu
    }

    private func editZoomShortcut(_ action: String, then next: @escaping () throws -> Void) {
        let script = """
        openSettings(); el('settings-shortcuts').click();
        const row = el('shortcut-list').querySelector('[data-action="zoom-in"]');
        row.querySelector('button[data-action="' + action + '"]').click();
        for (let i=0; i<100 && pendingShortcut; i++) await new Promise(r=>setTimeout(r,25));
        if (pendingShortcut || shortcutBinding('zoom-in') !== expected) throw Error('Shortcut edit did not reach the native app');
        el('shortcut-close').click(); closeSettings();
        """
        let clear = action == "clear"
        web.callAsyncJavaScript(script,arguments:["action":action,"expected":clear ? "" : "Meta+Plus"],in:nil,in:.page) { result in
            do {
                _ = try result.get()
                let key = self.zoomMenu.item(withTitle:"Zoom In")?.keyEquivalent
                precondition(clear ? key == "" : (key == "+" || key == "="), "Native menu missed the shortcut edit")
                try next()
            } catch { fatalError(String(describing:error)) }
        }
    }

    // Check the actual ordering of the native zoom and its two WebKit calls.
    private func exerciseReadingPosition() {
        let prepare = """
        const field = node('div','prose');
        field.id = 'zoom-fixture';
        field.textContent = 'Morning light on the trail. '.repeat(1200);
        section(active).append(field);
        field.scrollIntoView({block:'center'});
        const box = el('stream').getBoundingClientRect();
        window.zoomLine = document.caretRangeFromPoint(box.left + box.width/2,box.top + box.height/2);
        if (!field.contains(zoomLine.startContainer)) throw Error('Missing zoom fixture text');
        """
        web.callAsyncJavaScript(prepare,arguments:[:],in:nil,in:.page) { result in
            if case .failure(let error) = result { fatalError(String(describing:error)) }
            self.adjustZoom("in")
            self.adjustZoom("in")
            self.adjustZoom("in")
            let verify = """
            const box = el('stream').getBoundingClientRect(), line = zoomLine.getBoundingClientRect();
            if (Math.abs(line.top + line.height/2 - box.top - box.height/2)>32)
                throw Error('Native zoom lost the reading position');
            delete window.zoomLine;
            el('zoom-fixture').remove();
            scrollToEntry(active);
            """
            self.web.callAsyncJavaScript(verify,arguments:[:],in:nil,in:.page) { result in
                if case .failure(let error) = result { fatalError(String(describing:error)) }
                self.adjustZoom("reset")
                self.exerciseZoom()
            }
        }
    }

    private func exerciseZoom() {
        let menu = zoomMenu
        func choose(_ title: String, keys: String) {
            let index = menu.indexOfItem(withTitle:title)
            guard index >= 0, let item = menu.item(at:index), keys.contains(item.keyEquivalent),
                  !item.keyEquivalent.isEmpty, item.keyEquivalentModifierMask.contains(.command) else {
                fatalError("Missing native shortcut for " + title)
            }
            menu.performActionForItem(at:index)
        }
        checkZoom(100)
        adjustZoom("set", percent:125); checkZoom(125)
        adjustZoom("set", percent:130); checkZoom(125)
        adjustZoom("set"); checkZoom(125)
        adjustZoom("reset")
        choose("Zoom In", keys:"+="); checkZoom(110)
        choose("Zoom Out", keys:"-"); checkZoom(100)
        for _ in 0..<10 { adjustZoom("out") }
        checkZoom(75)
        for _ in 0..<10 { adjustZoom("in") }
        checkZoom(200)

        let checkLayout = """
        openSettings();
        const fits = element => { const rect = element.getBoundingClientRect(); return rect.left >= -1 && rect.right <= innerWidth+1; };
        if (!fits(el('settings')) || ![...document.querySelectorAll('.actions button')].every(fits) ||
            document.querySelector('.prose').getBoundingClientRect().width <= 240) throw Error('Clipped editor at 200%');
        """
        web.callAsyncJavaScript(checkLayout,arguments:[:],in:nil,in:.page) { result in
            do { _ = try result.get() } catch { fatalError(String(describing:error)) }
            choose("Actual Size", keys:"0"); self.checkZoom(100)
            let click = """
            el('zoom-in').click();
            for (let i=0; i<100 && el('zoom-reset').textContent !== '110%'; i++) await new Promise(r=>setTimeout(r,25));
            if (el('zoom-reset').textContent !== '110%') throw Error('Settings zoom did not reach the native editor');
            const order = el('settings-timeline-order');
            if (order.value !== 'oldest') throw Error('Unexpected timeline order in fresh profile');
            order.value = 'newest'; order.dispatchEvent(new Event('change'));
            closeSettings();
            if (el('minimap').hidden) command('minimap');
            const map = el('minimap'), handle = el('minimap-resizer');
            const before = map.getBoundingClientRect().width;
            handle.focus();
            for (let i=0; i<2; i++) {
                handle.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft',bubbles:true,cancelable:true}));
            }
            const after = map.getBoundingClientRect().width;
            if (after <= before) throw Error('The keyboard did not widen the minimap');
            return Math.round(after);
            """
            self.web.callAsyncJavaScript(click,arguments:[:],in:nil,in:.page) { result in
                do {
                    let renderedWidth = try result.get() as? Int
                    self.checkZoom(110)
                    let preferences = UserDefaults(suiteName:zoomSuite)!
                    precondition(preferences.integer(forKey:"editorZoomPercent") == 110, "The selected zoom must persist on this Mac")
                    precondition(preferences.string(forKey:"timelineOrder") == "newest", "Timeline order must persist in native preferences")
                    savedMinimapWidth = preferences.integer(forKey:"minimapWidth")
                    precondition(savedMinimapWidth >= 45 && abs((renderedWidth ?? 0) - savedMinimapWidth) <= 1,
                                 "Native preferences must contain the width chosen with the divider")
                    self.editZoomShortcut("clear") { try self.exerciseSavedBookmarks() }
                } catch { fatalError(String(describing:error)) }
            }
        }
    }

    private func waitForTouchID(_ condition: @escaping () -> Bool, line: Int = #line,
                                deadline: DispatchTime = .now()+40, then next: @escaping () -> Void) {
        if condition() { next(); return }
        precondition(DispatchTime.now() < deadline, "Touch ID fixture timed out at line \(line), reads \(fixtureTouchID.stats.reads)")
        DispatchQueue.main.asyncAfter(deadline:.now()+0.05) { self.waitForTouchID(condition,line:line,deadline:deadline,then:next) }
    }

    private func requestSetting(_ id: String) {
        handleSensitiveSetting(["op":"sensitiveSetting","id":id,"journalId":library.activeID])
    }

    private func exerciseSettingConsent() {
        precondition(testing && !allowsLocalAgents && !automaticBackupSetup.isEnabled)
        requestSetting("automatic-backups-off")
        precondition(!editorDefaults.bool(forKey:"autoBackupOfferDismissed"))
        fillPasswordDialog([],submit:"Cancel")
        requestSetting("local-agent-on")
        precondition(!allowsLocalAgents)
        fillPasswordDialog([],submit:"Allow")
        requestSetting("local-agent-on")
        precondition(allowsLocalAgents && localAgentServer == nil)
        requestSetting("local-agent-on")
        handleSensitiveSetting(["op":"sensitiveSetting","id":"local-agent-off","journalId":"other"])
        handleSensitiveSetting(["op":"sensitiveSetting","id":"local-agent-off","journalId":library.activeID,"confirmed":true])
        precondition(allowsLocalAgents, "Stale or malformed requests must be ignored")
        requestSetting("local-agent-off")
        precondition(!allowsLocalAgents)
    }

    private func exerciseTouchIDFixture() -> Bool {
        switch touchIDPhase {
        case .initial:
            useFixtureCredential(vault.touchIDIdentifier!)
            exerciseSettingConsent()
            touchIDPhase = .passwordFallback
            web.evaluateJavaScript("entries[0].title='Saved before Touch ID'; emptyJournalDraft=false") { _,error in
                precondition(error == nil)
                afterWrongEnrollment = {
                    precondition(fixtureTouchID.stats.enrollments == 0 && fixtureTouchID.stats.reads == 0 && !self.touchIDUnlock.isBusy)
                    self.clickWithPassword("Unlock…",fields:1)
                }
                self.fillPasswordDialog(["wrong-fixture-password"],submit:"Continue")
                self.requestSetting("touch-id-enable")
            }
        case .passwordFallback:
            touchIDPhase = .enrolled
            web.evaluateJavaScript("entries[0].title") { value,error in
                precondition(error == nil && value as? String == "Saved before Touch ID","Enrollment lost a pending edit")
                self.fillPasswordDialog([fixturePassword],submit:"Continue")
                self.web.callAsyncJavaScript("""
                    showSetting('Touch ID');
                    const button = el('touch-id-action');
                    for (let i=0;i<100 && (!button.dataset.action || button.disabled);i++) await new Promise(r=>setTimeout(r,30));
                    if (button.dataset.action !== 'enable') throw Error('Native Touch ID availability did not reach Settings');
                    button.click();
                    """,arguments:[:],in:nil,in:.page) { result in
                    if case .failure(let error) = result, self.web != nil && !vault.transitioning { fatalError(error.localizedDescription) }
                }
            }
        case .enrolled:
            touchIDPhase = .biometricUnlock
            waitForTouchID({ !self.touchIDUnlock.isBusy && fixtureTouchID.stats.enabled }) {
                precondition(fixtureTouchID.stats.enrollments == 1)
                self.web.callAsyncJavaScript("""
                    const button = el('touch-id-action');
                    for (let i=0;i<100 && (!el('settings').open || button.dataset.action !== 'disable');i++) await new Promise(r=>setTimeout(r,30));
                    if (!el('settings').open || button.dataset.action !== 'disable') throw Error('Enrollment did not return to its Settings row');
                    closeSettings();
                    """,arguments:[:],in:nil,in:.page) { result in
                    do { _ = try result.get() } catch { fatalError(error.localizedDescription) }
                    self.requestSetting("storage-lock")
                }
                self.waitForTouchID({ self.web == nil && !vault.transitioning && !vault.needsEject }) {
                    let buttons = self.descendants(self.window.contentView!).compactMap { ($0 as? NSButton)?.title }
                    precondition(buttons.contains("Unlock with Touch ID") && buttons.contains("Use Password…") && fixtureTouchID.stats.reads == 0)
                    fixtureTouchID.delayNext = true
                    self.fixtureActivation(false)
                    self.windowWillExitFullScreen(Notification(name:NSWindow.willExitFullScreenNotification, object:self.window))
                    self.fixtureActivation(true)
                    self.fixtureActivation(true)
                    DispatchQueue.main.asyncAfter(deadline:.now()+0.35) {
                        precondition(fixtureTouchID.stats.reads == 0, "Touch ID must wait while Zen changes Spaces")
                        self.windowDidExitFullScreen(Notification(name:NSWindow.didExitFullScreenNotification, object:self.window))
                        self.fixtureActivation(false)
                        DispatchQueue.main.asyncAfter(deadline:.now()+0.3) {
                            precondition(fixtureTouchID.stats.reads == 0, "A transient key window must not prompt")
                            self.fixtureActivation(true)
                            self.fixtureActivation(true)
                        }
                    }
                    self.waitForTouchID({ fixtureTouchID.stats.reads == 1 }) {
                        self.unlockLibraryWithTouchID()
                        self.privacyEvent(Notification(name:NSWorkspace.willSleepNotification))
                        self.privacyEvent(Notification(name:NSWorkspace.sessionDidResignActiveNotification))
                        self.fixtureActivation(false)
                        precondition(!self.touchIDUnlock.isBusy)
                        DispatchQueue.main.asyncAfter(deadline:.now()+0.2) {
                            precondition(self.web == nil && !vault.transitioning && !vault.needsEject && fixtureTouchID.stats.reads == 1)
                            fixtureTouchID.delayNext = false
                            self.resumeAfterPrivacy(Notification(name:NSWorkspace.didWakeNotification))
                            self.fixtureActivation(true)
                            DispatchQueue.main.asyncAfter(deadline:.now()+0.15) {
                                precondition(fixtureTouchID.stats.reads == 1, "Waking the Mac must not prompt on a switched-out session")
                                self.fixtureActivation(false)
                                self.resumeAfterPrivacy(Notification(name:NSWorkspace.sessionDidBecomeActiveNotification))
                                DispatchQueue.main.asyncAfter(deadline:.now()+0.15) {
                                    precondition(fixtureTouchID.stats.reads == 1, "Resuming the session in the background must not prompt")
                                    self.fixtureActivation(true)
                                }
                            }
                        }
                    }
                }
            }
        case .biometricUnlock:
            touchIDPhase = .manualUnlock
            precondition(fixtureTouchID.stats.reads == 2 && vault.accessible)
            lockJournalLibrary()
            waitForTouchID({ self.web == nil && !vault.transitioning && !vault.needsEject }) {
                fixtureTouchID.available = false
                self.fixtureActivation(false)
                self.fixtureActivation(true)
                DispatchQueue.main.asyncAfter(deadline:.now()+0.2) {
                    precondition(fixtureTouchID.stats.reads == 2, "Unavailable hardware must not prompt")
                    fixtureTouchID.available = true
                    fixtureTouchID.delayNext = true
                    self.updateTouchIDLockScreen()
                    self.unlockLibraryWithTouchID()
                    self.waitForTouchID({ fixtureTouchID.stats.reads == 3 }) {
                        self.clickWithPassword("Use Password…",fields:1)
                        fixtureTouchID.delayNext = false
                    }
                }
            }
        case .manualUnlock:
            precondition(fixtureTouchID.stats.reads == 3 && !touchIDUnlock.isBusy && vault.accessible)
            let oldID = vault.touchIDIdentifier!
            touchIDPhase = .passwordChanged(oldID)
            touchIDUnlock.fixtureCredential = { requested in
                if requested == oldID { return FixtureTouchIDAccess(fixtureTouchID) }
                precondition(requested == vault.touchIDIdentifier)
                return FixtureTouchIDAccess(changedTouchID)
            }
            fillPasswordDialog([fixturePassword,changedPassword,changedPassword],submit:"Change Password")
            web.callAsyncJavaScript("""
                entries[0].title = 'Pending before password change'; emptyJournalDraft = false;
                showSetting('change password');
                el('settings-change-password').click();
                """,arguments:[:],in:nil,in:.page) { result in
                if case .failure(let error) = result, self.web != nil && !vault.transitioning { fatalError(error.localizedDescription) }
            }
        case .passwordChanged(let oldID):
            precondition(vault.accessible && vault.touchIDIdentifier != nil && vault.touchIDIdentifier != oldID)
            touchIDPhase = .changedUnlock
            windowWillEnterFullScreen(Notification(name:NSWindow.willEnterFullScreenNotification, object:window))
            fixtureActivation(false)
            fixtureActivation(true)
            DispatchQueue.main.asyncAfter(deadline:.now()+0.35) {
                precondition(changedTouchID.stats.enrollments == 0, "Re-enrollment must wait for the Zen editor to settle")
                self.windowDidFailToEnterFullScreen(self.window)
                self.fixtureActivation(true)
            }
            waitForTouchID({ !self.touchIDUnlock.isBusy && changedTouchID.stats.enabled }) {
                precondition(!fixtureTouchID.stats.enabled && changedTouchID.stats.enrollments == 1)
                self.lockJournalLibrary()
                self.waitForTouchID({ self.web == nil && !vault.transitioning && !vault.needsEject }) {
                    self.unlockLibraryWithTouchID()
                }
            }
        case .changedUnlock:
            touchIDPhase = .finished
            precondition(changedTouchID.stats.reads == 1 && vault.accessible)
            requestSetting("touch-id-enable")
            fillPasswordDialog([],submit:"Cancel")
            requestSetting("touch-id-disable")
            precondition(changedTouchID.stats.enabled && !touchIDUnlock.isBusy)
            fillPasswordDialog([],submit:"Turn Off")
            requestSetting("touch-id-disable")
            waitForTouchID({ !self.touchIDUnlock.isBusy && !changedTouchID.stats.enabled }) {
                self.web.evaluateJavaScript("entries[0].title") { value,error in
                    precondition(error == nil && value as? String == "Pending before password change", "Password change lost a pending edit")
                    checkpoint("PASS native Touch ID opt-in, automatic return, intentional lock, background wake, cancellation, password fallback, password change, Zen transition gating, re-enrollment and disable")
                    self.exerciseVaultEditor()
                }
            }
        case .finished: return false
        }
        return true
    }

    func exerciseVaultEditor() {
        if launchFixture {
            precondition(vault.accessible && fixtureTouchID.stats.reads == 2 && !touchIDUnlock.isBusy)
            didUnlockLaunchFixture = true
            RunLoop.main.perform { NSApp.terminate(nil) }
            return
        }
        if exerciseTouchIDFixture() { return }
        phase += 1
        checkpoint("Loaded encrypted editor (phase \(phase))")
        precondition(vault.protected && vault.accessible)
        if phase == 1 {
            exerciseReadingPosition()
        } else if phase == 2 {
            checkZoom(110)
            precondition(zoomMenu.item(withTitle:"Zoom In")?.keyEquivalent == "")
            // Leave a live decoder reading a file on the mounted synthetic volume.
            let wav = vault.root.appendingPathComponent("media/lock-test.wav")
            var audio = Data(base64Encoded: "UklGRmQfAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YUAfAAA=")!
            audio.append(Data(repeating: 128, count: 8000))
            try! audio.write(to: wav)
            let beforeLock = verifyMinimapWidth + """
            if (getTimelineOrder() !== 'newest') throw Error('Changing journals lost the timeline order');
            if (shortcutBinding('zoom-in') !== '') throw Error('Journal switch lost the cleared shortcut');
            if (journalId !== 'business' || active !== 'meeting' || getSelection().toString() !== 'kept words')
                throw Error('The cross-journal jump missed the exact passage');
            entries[0].title = 'Pending before screen lock'; emptyJournalDraft = false;
            const audio = document.createElement('audio');
            document.body.append(audio);
            await new Promise((resolve, reject) => {
                audio.onloadedmetadata = () => resolve();
                audio.onerror = () => reject(Error('Could not load synthetic audio'));
                audio.preload = 'metadata';
                audio.src = '../media/lock-test.wav';
            });
            """
            web.callAsyncJavaScript(beforeLock, arguments: [:], in: nil, in: .page) { result in
                if case .failure(let error) = result { fatalError(error.localizedDescription) }
                self.backupBusy = true
                self.privacyEvent(Notification(name:Notification.Name("synthetic-screen-lock")))
                precondition(!vault.accessible && self.web.isHidden)
                self.backupBusy = false
                func awaitLock() {
                    if self.web != nil || vault.transitioning || vault.autoLockPending {
                        DispatchQueue.main.asyncAfter(deadline:.now()+0.2) { awaitLock() }
                    } else {
                        checkpoint("Auto-lock ejected the library")
                        precondition(!fm.fileExists(atPath:vault.root.path))
                        self.clickWithPassword("Unlock…", fields:1, password:changedPassword)
                    }
                }
                awaitLock()
            }
        } else {
            precondition(phase == 3)
            checkZoom(110)
            precondition(zoomMenu.item(withTitle:"Zoom In")?.keyEquivalent == "")
            // The responsive default should follow the current viewport when the divider is reset.
            for _ in 0..<4 { adjustZoom("out") }
            checkZoom(75)
            editZoomShortcut("reset") { try self.exerciseFailedChatOnlyClose() }
        }
    }

    private func exerciseFailedChatOnlyClose() throws {
        let editor = web!
        let base = library.root.appendingPathComponent("Conversations",isDirectory:true)
        try fm.createDirectory(at:base,withIntermediateDirectories:true,attributes:[.posixPermissions:0o700])
        let blocked = base.appendingPathComponent("business")
        try Data("Synthetic write failure".utf8).write(to:blocked,options:.withoutOverwriting)
        let text = "Unsent draft in an empty journal"
        let writeDraft = """
        emptyJournalDraft = true; openReflect();
        const box = el('reflection').querySelector('textarea');
        box.value = text; box.dispatchEvent(new Event('input'));
        if (pendingChatHistoryRecord()?.input !== text) throw Error('Missing dirty chat');
        """
        editor.callAsyncJavaScript(writeDraft,arguments:["text":text],in:nil,in:.page) { result in
            if case .failure(let error) = result { fatalError(String(describing:error)) }
            afterFailedClose = {
                precondition(self.web === editor && !self.lastSaveFailed && vault.accessible,
                             "A failed chat save incorrectly marked the empty journal as unsaved")
                do { try fm.removeItem(at:blocked) } catch { fatalError(error.localizedDescription) }
                let retry = """
                const box = el('reflection').querySelector('textarea'), bar = el('reflection').querySelector('.chat-history-error');
                if (bar.hidden || box.value !== text) throw Error('Missing chat recovery or draft');
                bar.querySelector('button').click();
                for (let i=0; i<100 && pendingChatHistoryRecord(); i++) await new Promise(r=>setTimeout(r,25));
                if (pendingChatHistoryRecord()) throw Error('Chat retry did not finish');
                emptyJournalDraft = false;
                el('reflection').querySelector('[aria-label="Close chat"]').click();
                """
                editor.callAsyncJavaScript(retry,arguments:["text":text],in:nil,in:.page) { result in
                    if case .failure(let error) = result { fatalError(String(describing:error)) }
                    do {
                        let rows = try self.library.conversations(in:"business")
                        guard rows.count==1, let id=rows.first?["id"] else { fatalError("Missing saved chat") }
                        let restored = try self.library.conversation(in:"business",id:id)
                        precondition(restored["input"] as? String == text)
                        try self.exerciseFailedClose()
                    } catch { fatalError(error.localizedDescription) }
                }
            }
            self.window.performClose(nil)
        }
    }

    private func exerciseFailedClose() throws {
        let editor = web!
        let file = try library.journalURL(for:"business")
        let previous = file.deletingLastPathComponent().appendingPathComponent("previous.json")
        let savedBytes = try Data(contentsOf:file)
        // A directory at the file destination reliably rejects atomic writes on any filesystem.
        try fm.moveItem(at:file, to:previous)
        try fm.createDirectory(at:file, withIntermediateDirectories:false)
        let edit = """
        \(verifyMinimapWidth)
        if (getTimelineOrder() !== 'newest') throw Error('Unlocking lost the timeline order');
        // Measure the stylesheet's automatic width in this reopened window at its current zoom.
        const customWidth = map.style.width;
        map.style.removeProperty('width');
        const automaticWidth = map.getBoundingClientRect().width;
        map.style.width = customWidth;
        el('minimap-resizer').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));
        if (map.style.width !== '' || Math.abs(map.getBoundingClientRect().width - automaticWidth) > 1)
            throw Error('Reset did not restore the automatic minimap width');
        if (entries[0].title !== 'Pending before screen lock') throw Error('Lost last edit');
        const title = section(active).querySelector('h1');
        title.innerText = 'Pending before quit';
        title.dispatchEvent(new Event('input'));
        return JSON.stringify(entries);
        """
        editor.callAsyncJavaScript(edit, arguments:[:], in:nil, in:.page) { result in
            do {
                guard let json = try result.get() as? String,
                      let snapshot = try JSONSerialization.jsonObject(with:Data(json.utf8)) as? NSArray else {
                    fatalError("Could not capture the pending fixture edit")
                }
                precondition(UserDefaults(suiteName:zoomSuite)?.object(forKey:"minimapWidth") == nil,
                             "Reset must remove the custom minimap width")
                expectedFinalEntries = snapshot
            } catch {
                let exception = (error as NSError).userInfo["WKJavaScriptExceptionMessage"] as? String
                fatalError(exception ?? error.localizedDescription)
            }
            var closeReturned = false, destinationRepaired = false
            func retryFromMainLoop() {
                guard closeReturned && destinationRepaired else { return }
                // A second native Quit must be a separate user event, after AppKit
                // unwinds the first terminateLater request and its cancellation.
                RunLoop.main.perform(inModes:[.default]) {
                    checkpoint("Close declined with the edit intact; retrying via Quit")
                    NSApp.terminate(nil)
                }
            }
            afterFailedClose = {
                precondition(self.window.isVisible && self.window.contentView === editor && self.web === editor)
                precondition(vault.accessible && self.lastSaveFailed)
                editor.evaluateJavaScript("entries[0].title === 'Pending before quit' && !el('focus-save-error').hidden") { value, error in
                    precondition(error == nil && value as? Bool == true, "Failed close lost the edit or hid its save error")
                    do {
                        let original = try Data(contentsOf:previous)
                        precondition(original == savedBytes)
                        try fm.removeItem(at:file)
                        try fm.moveItem(at:previous, to:file)
                    } catch { fatalError(error.localizedDescription) }
                    destinationRepaired = true
                    retryFromMainLoop()
                }
            }
            checkpoint("Closing with an unwritable destination and a pending edit")
            self.window.performClose(nil)
            closeReturned = true
            retryFromMainLoop()
        }
    }

    func applicationWillTerminate(_ notification:Notification) {
        guard testing else { return }
        do {
            if launchFixture {
                precondition(didUnlockLaunchFixture && !vault.accessible && !vault.needsEject)
                try fm.removeItem(at:vault.control)
                UserDefaults(suiteName:zoomSuite)?.removePersistentDomain(forName:zoomSuite)
                print("PASS automatic Touch ID on protected launch, cancellation without reprompt, manual retry and secure close")
                return
            }
            precondition(phase == 3 && !vault.accessible && !fm.fileExists(atPath:vault.root.path))
            try vault.unlock(password:changedPassword)
            let previous = try Data(contentsOf:vault.root.appendingPathComponent("entries.json"))
            let personal = try JSONSerialization.jsonObject(with:previous) as? [[String:Any]]
            precondition(personal?.first?["title"] as? String == "Edit before bookmark jump")
            let data = try Data(contentsOf:vault.root.appendingPathComponent("Journals/business.json"))
            let entries = try JSONSerialization.jsonObject(with:data) as? NSArray
            precondition(expectedFinalEntries != nil && entries == expectedFinalEntries)
            try vault.detach()
            let fixture = legacyRoot.deletingLastPathComponent().appendingPathComponent(legacyRoot.lastPathComponent + ".vault")
            try fm.removeItem(at:fixture)
            UserDefaults(suiteName:zoomSuite)?.removePersistentDomain(forName:zoomSuite)
            print("PASS native zoom, shortcuts, minimap width persistence and reset; password dialogs, cross-journal bookmarks, deferred screen lock, unlock, failed close and durable quit")
        } catch { print(error.localizedDescription); exit(1) }
    }
}
