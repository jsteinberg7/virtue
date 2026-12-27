import AppKit

protocol TouchIDCredentialAccess: AnyObject, Sendable {
    var isEnabled: Bool { get }
    func availabilityIssue() -> String?
    func enable(password: String) throws
    func unlockPassword() throws -> String
    func disable() throws
    func cancel()
}

extension BiometricCredential: TouchIDCredentialAccess {}

@MainActor final class TouchIDUnlockUI {
    private unowned let app: App
    private let worker = DispatchQueue(label:"Virtue.TouchID",qos:.userInitiated)
    // Give every gesture its own cancellable context, including work still queued on the worker.
    private var active: TouchIDCredentialAccess?
    private var settingsMessage: String?
    private var returnToSettings = false
    private var pendingEnrollment: (() -> Void)?
    private var foregroundCheck: DispatchWorkItem?
    private enum AutomaticPrompt { case none, whenFrontmost, afterLeaving }
    private var automaticPrompt: AutomaticPrompt = .none
    private var privacyResumes: Set<Notification.Name> = []
    #if VAULT_UI_TEST || ONBOARDING_TEST
    var fixtureCredential: ((UUID) -> TouchIDCredentialAccess)?
    var fixtureWindowIsFrontmost: (() -> Bool)?
    #endif

    init(app: App) { self.app = app }
    var isBusy: Bool { active != nil }

    private var sessionIsUnlocked: Bool {
        #if VAULT_UI_TEST
        if fixtureCredential != nil { return true }
        #endif
        // Launch can happen after the screen-lock or fast-user-switch notification was sent.
        guard let session = CGSessionCopyCurrentDictionary() as? [String:Any] else { return false }
        return session[kCGSessionOnConsoleKey as String] as? Bool == true
            && session["CGSSessionScreenIsLocked"] as? Bool != true
    }

    private var windowIsFrontmost: Bool {
        #if VAULT_UI_TEST
        if let fixtureWindowIsFrontmost { return fixtureWindowIsFrontmost() }
        #endif
        guard !testing, let window = app.window else { return false }
        return NSApp.isActive && !NSApp.isHidden && window.isKeyWindow && window.isVisible
            && !window.isMiniaturized && window.isOnActiveSpace
    }

    func prepareForLaunch() {
        automaticPrompt = .whenFrontmost
        checkForeground()
    }

    func finishedLock(forPrivacy: Bool) {
        // Lock Library is an instruction to stay locked, even with the user's finger on the sensor.
        automaticPrompt = forPrivacy || (!app.changingFullscreen && !windowIsFrontmost) ? .whenFrontmost : .afterLeaving
        checkForeground()
    }

    func leftWindow() {
        foregroundCheck?.cancel()
        foregroundCheck = nil
        if automaticPrompt == .afterLeaving && !app.changingFullscreen { automaticPrompt = .whenFrontmost }
    }

    func waitForPrivacyResume(_ notification: Notification.Name) {
        privacyResumes.insert(notification)
        automaticPrompt = .whenFrontmost
    }

    func privacyResumed(_ notification: Notification.Name) {
        privacyResumes.remove(notification)
        checkForeground()
    }

    func checkForeground() {
        // AppKit sends transient key/active events as Zen changes Spaces.
        // Coalesce them, then check the *current* window before asking macOS.
        foregroundCheck?.cancel()
        foregroundCheck = nil
        guard !app.changingFullscreen, automaticPrompt == .whenFrontmost || pendingEnrollment != nil else { return }
        let check = DispatchWorkItem { [weak self] in
            guard let self else { return }
            self.foregroundCheck = nil
            guard !self.app.changingFullscreen, self.privacyResumes.isEmpty,
                  self.windowIsFrontmost, self.sessionIsUnlocked else { return }
            if let enroll = self.pendingEnrollment {
                guard self.app.web != nil, !self.app.loadingJournal, vault.accessible else { return }
                self.pendingEnrollment = nil
                enroll()
            } else if self.automaticPrompt == .whenFrontmost && self.canUnlock {
                self.unlock()
            }
        }
        foregroundCheck = check
        DispatchQueue.main.asyncAfter(deadline:.now()+0.15, execute:check)
    }

    private func credential(for id: UUID) -> TouchIDCredentialAccess? {
        #if VAULT_UI_TEST || ONBOARDING_TEST
        if let fixtureCredential { return fixtureCredential(id) }
        #endif
        guard !testing else { return nil }
        return BiometricCredential(controlDirectory:vault.control,vaultID:id)
    }

    var canOfferEnrollment: Bool {
        #if VAULT_UI_TEST || ONBOARDING_TEST
        return fixtureCredential != nil
        #else
        return !testing && TouchIDDevice().availabilityIssue() == nil
        #endif
    }

    // A successful first mount has already verified this password. Keep it
    // entirely native and use the same cancellable credential as Settings.
    func enrollDuringSetup(_ setup: FirstJournalSetup, password: String) {
        guard app.onboarding === setup, vault.protected, vault.accessible else { return }
        func fallback() {
            app.alert("Touch ID couldn’t be enabled. Use your library password and try again in Settings.")
        }
        guard !isBusy, let id = vault.touchIDIdentifier, let service = credential(for:id),
              service.availabilityIssue() == nil else {
            fallback()
            setup.createOrImport()
            return
        }
        start(service)
        worker.async {
            let result = Result { try service.enable(password:password) }
            DispatchQueue.main.async {
                guard self.finish(service), self.app.onboarding === setup, vault.accessible,
                      vault.touchIDIdentifier == id else { return }
                if case .failure(let error) = result, !BiometricCredential.wasCancelled(error) { fallback() }
                setup.createOrImport()
            }
        }
    }

    func updatePassword(previousID: UUID, password: String?) {
        guard let old = credential(for:previousID), old.isEnabled else { return }
        do { try old.disable() }
        catch {
            if password != nil { app.alert("Password changed. The old Touch ID credential couldn’t be removed.") }
        }
        guard let password, !vault.autoLockPending, !isBusy, let id = vault.touchIDIdentifier,
              let service = credential(for:id) else { return }
        start(service)
        queueEnrollment(service, id:id, password:password, afterPasswordChange:true)
    }

    // Password verification replaces the editor window. Starting LocalAuthentication
    // before the replacement is on screen can interrupt the system prompt.
    private func queueEnrollment(_ service:TouchIDCredentialAccess, id:UUID, password:String, afterPasswordChange:Bool) {
        pendingEnrollment = { [weak self] in
            guard let self, self.active === service, vault.touchIDIdentifier == id else { return }
            self.worker.async {
                let result = Result { try service.enable(password:password) }
                DispatchQueue.main.async {
                    guard self.finish(service), vault.accessible, vault.touchIDIdentifier == id else { return }
                    if case .failure(let error) = result {
                        if afterPasswordChange {
                            self.app.alert("Password changed. Touch ID is off. You can turn it back on in Settings.")
                        } else if !BiometricCredential.wasCancelled(error) {
                            self.settingsMessage = error.localizedDescription
                        }
                    }
                    self.publish()
                }
            }
        }
    }

    var lockStatus: (enabled: Bool, available: Bool) {
        guard let id = vault.touchIDIdentifier, let service = credential(for:id), service.isEnabled else { return (false,false) }
        return (true,service.availabilityIssue() == nil)
    }

    private func publish() {
        guard vault.accessible else { return }
        let service = vault.touchIDIdentifier.flatMap { credential(for:$0) }
        let issue = service?.availabilityIssue()
        var state: [String:Any] = ["protected":vault.protected,"enabled":service?.isEnabled ?? false,
                                   "available":service != nil && issue == nil,"busy":isBusy]
        if let message = settingsMessage ?? issue { state["message"] = message }
        app.sendToPage("window.setTouchIDStatus?.(state)",["state":state])
    }

    func editorReady() {
        checkForeground()
        if returnToSettings && vault.accessible {
            returnToSettings = false
            app.sendToPage("showSetting('Touch ID')",[:])
        }
        publish()
    }

    /// Sleep, lock, quit, or choosing the password immediately disowns late authentication results.
    @discardableResult func cancel() -> Bool {
        foregroundCheck?.cancel()
        foregroundCheck = nil
        pendingEnrollment = nil
        automaticPrompt = .none
        returnToSettings = false
        guard let request = active else { return false }
        active = nil
        settingsMessage = nil
        request.cancel()
        return true
    }

    private func start(_ service: TouchIDCredentialAccess) {
        active = service
        settingsMessage = nil
    }

    private func finish(_ service: TouchIDCredentialAccess) -> Bool {
        guard service === active else { return false }
        active = nil
        return true
    }

    func settings(_ action: String?) {
        guard action == "enable" || action == "disable" else {
            if action == "status" { publish() }
            return
        }
        guard !isBusy, vault.accessible, vault.protected, let id = vault.touchIDIdentifier, let service = credential(for:id),
              !app.loadingJournal, !app.importBusy, !app.backupBusy, let origin = app.web,
              app.window.attachedSheet == nil, NSApp.modalWindow == nil else { publish(); return }
        let enabling = action == "enable"
        guard enabling != service.isEnabled else { publish(); return }
        if enabling, let issue = service.availabilityIssue() { settingsMessage = issue; publish(); return }
        start(service)
        publish()
        let password = enabling ? app.touchIDEnrollmentPassword() : nil
        guard service === active, vault.accessible, vault.touchIDIdentifier == id, app.web === origin,
              !enabling || password != nil else {
            if finish(service) { publish() }
            return
        }
        if let password {
            // A successful fresh mount is proof of the entered password. A mounted image cannot
            // independently verify it. The regular vault snapshot and detach path preserves edits.
            app.reopenForTouchIDEnrollment(password,stillCurrent:{ self.active === service && vault.touchIDIdentifier == id }) { verified in
                guard self.active === service else { return }
                if verified {
                    self.returnToSettings = true
                    self.queueEnrollment(service, id:id, password:password, afterPasswordChange:false)
                } else {
                    _ = self.finish(service)
                    self.publish()
                }
            }
        } else {
            worker.async {
                let result = Result { try service.disable() }
                DispatchQueue.main.async {
                    guard self.finish(service), vault.accessible, vault.touchIDIdentifier == id else { return }
                    if case .failure(let error) = result { self.settingsMessage = error.localizedDescription }
                    self.publish()
                }
            }
        }
    }

    private var canUnlock: Bool {
        !isBusy && !vault.transitioning && !vault.autoLockPending && !vault.sessionOpen && app.web == nil
            && !vault.needsEject && vault.protected && app.window?.attachedSheet == nil && NSApp.modalWindow == nil
    }

    func unlock() {
        guard canUnlock, privacyResumes.isEmpty else { return }
        if app.changingFullscreen { automaticPrompt = .whenFrontmost; return }
        automaticPrompt = .none
        guard let id = vault.touchIDIdentifier, let service = credential(for:id), service.isEnabled else { return }
        if let issue = service.availabilityIssue() {
            app.updateTouchIDLockScreen(issue)
            return
        }
        start(service)
        app.updateTouchIDLockScreen()
        worker.async {
            let result = Result { try service.unlockPassword() }
            DispatchQueue.main.async {
                guard self.finish(service), !vault.transitioning, !vault.autoLockPending, !vault.sessionOpen,
                      self.app.web == nil, vault.touchIDIdentifier == id, !vault.needsEject else { return }
                switch result {
                case .success(let password):
                    if self.sessionIsUnlocked { self.app.openVaultWithPassword(password) }
                    else { self.app.updateTouchIDLockScreen() }
                case .failure(let error):
                    self.app.updateTouchIDLockScreen(BiometricCredential.wasCancelled(error) ? nil : error.localizedDescription)
                }
            }
        }
    }
}

extension App {
    func handleTouchID(_ action: String?) {
        guard action == "setup" else { touchIDUnlock.settings(action); return }
        guard vault.accessible, !loadingJournal, !touchIDUnlock.isBusy else { return }
        if !vault.protected || touchIDUnlock.lockStatus.enabled || !touchIDUnlock.canOfferEnrollment {
            sendToPage("showSetting('Touch ID')",[:])
            return
        }
        touchIDUnlock.settings("enable")
    }
    @objc func unlockLibraryWithTouchID() { touchIDUnlock.unlock() }
}
