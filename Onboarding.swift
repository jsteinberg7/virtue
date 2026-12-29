import AppKit
import WebKit

extension App {
    func startOnboardingIfNeeded() throws -> Bool {
        #if !ONBOARDING_TEST
        if testing { return false }
        #endif
        guard JournalLibrary.needsFirstJournal(at:root) else { return false }
        #if ONBOARDING_TEST
        touchIDUnlock.fixtureCredential = { _ in onboardingBiometrics }
        #endif
        let setup = try FirstJournalSetup(app:self)
        onboarding = setup
        loadingJournal = true
        setup.present()
        return true
    }
}

// Use only bundled assets and a dedicated message handler until a storage
// choice is made. The setup page has no access to the editor or its commands.
@MainActor final class FirstJournalSetup: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
    private unowned let app: App
    private let url: URL
    private var view: WKWebView!
    private enum Source { case blank(String), document }
    private var source: Source?
    private(set) var requestBackup = false
    private(set) var requestTouchID = false
    private var requestPhone = false

    init(app:App) throws {
        guard let url = Bundle.main.url(forResource:"index", withExtension:"html", subdirectory:"Web") else {
            throw CocoaError(.fileNoSuchFile)
        }
        self.app = app
        self.url = url
        super.init()
        view = WKWebView(frame:.zero, configuration:try app.webConfiguration(handler:self))
        view.alphaValue = 0
        view.navigationDelegate = self
        view.allowsLinkPreview = false
    }

    func present() {
        let window = app.journalWindow(width:900,height:630)
        app.window = window
        window.title = "Virtue"
        window.delegate = app
        window.minSize = NSSize(width:640,height:510)
        window.contentView = view
        if !testing { window.center() }
        app.setupMenu()
        app.presentJournalWindow()
        window.makeFirstResponder(view)
        view.loadFileURL(url, allowingReadAccessTo:url.deletingLastPathComponent())
    }

    func dispose() {
        guard app.onboarding === self else { return }
        app.stopIdeaDelivery()
        view.navigationDelegate = nil
        view.configuration.userContentController.removeScriptMessageHandler(forName:"journal")
        view.stopLoading()
        app.onboarding = nil
        app.library = nil
    }

    func webView(_ webView:WKWebView, decidePolicyFor action:WKNavigationAction,
                 decisionHandler:@escaping (WKNavigationActionPolicy) -> Void) {
        decisionHandler(action.targetFrame?.isMainFrame == true && action.request.url == url ? .allow : .cancel)
    }

    func webView(_ webView:WKWebView, didFinish navigation:WKNavigation!) { show() }

    func webView(_ webView:WKWebView, didFailProvisionalNavigation navigation:WKNavigation!, withError error:Error) {
        app.alert("Couldn’t load setup. " + error.localizedDescription)
    }

    func show(error:String? = nil) {
        guard app.onboarding === self, !vault.autoLockPending else { return }
        source = nil
        var state:[String:Any] = ["protected":vault.protected, "backup":app.automaticBackupSetup.isEnabled]
        state["touchIDAvailable"] = !vault.protected && app.touchIDUnlock.canOfferEnrollment
        state["error"] = error
        view.callAsyncJavaScript("document.documentElement.dataset.appearance = appearance; window.showOnboarding(state)",
                                 arguments:["state":state,"appearance":app.appearanceChoice],in:nil,in:.page) { [weak self] result in
            guard let self, self.app.onboarding === self else { return }
            if case .failure(let error) = result { self.app.alert("Couldn’t load setup. " + error.localizedDescription); return }
            self.view.alphaValue = 1
            #if ONBOARDING_TEST
            self.app.exerciseWelcome(view:self.view)
            #endif
        }
    }

    func userContentController(_ controller:WKUserContentController, didReceive message:WKScriptMessage) {
        guard app.onboarding === self, source == nil, message.webView === view, message.frameInfo.isMainFrame,
              !vault.transitioning, !vault.autoLockPending, !app.importBusy, app.window.attachedSheet == nil,
              let data = message.body as? [String:Any], data["op"] as? String == "onboarding",
              let path = data["path"] as? String, let name = data["name"] as? String,
              let encrypt = data["encrypt"] as? Bool, let backup = data["backup"] as? Bool else { return }
        do {
            switch path {
            case "import": source = .document
            case "blank": source = .blank(try JournalLibrary(root:root,firstRun:true).validatedName(name))
            default: return
            }
            requestTouchID = encrypt && !vault.protected && data["touchID"] as? Bool == true
            requestPhone = (encrypt || vault.protected) && data["pairPhone"] as? Bool == true
            requestBackup = backup && !app.automaticBackupSetup.isEnabled
            if !requestBackup && !app.automaticBackupSetup.isEnabled { vault.forgetBackupCredential() }
            if !vault.protected {
                if encrypt { app.protectJournalLibrary(); return }
                try vault.useUnencryptedLibrary()
            }
            createOrImport()
        } catch { show(error:error.localizedDescription) }
    }

    func createOrImport() {
        guard app.onboarding === self, let source, vault.accessible else { return }
        do {
            let library = JournalLibrary(root:root,firstRun:true)
            try library.prepareFirstJournal()
            app.library = library
            switch source {
            case .blank(let name):
                try library.create(name)
                complete()
            case .document:
                app.chooseImport()
            }
        } catch { show(error:error.localizedDescription) }
    }

    func importFinished() {
        guard app.onboarding === self, !app.importBusy, !vault.autoLockPending, case .document = source else { return }
        if app.library.activeID.isEmpty { show() }
        else { complete() }
    }

    private func complete() {
        // Pair only after the journal exists. Wait for the sheet to close
        // before presenting backup setup in the editor.
        let journal = app.library.activeID
        if requestPhone, vault.protected, vault.accessible, !journal.isEmpty {
            requestPhone = false
            app.ideaReceiver.pair(for:journal, root:app.library.root, window:app.window, onboarding:true) { [weak self] in
                guard let self, self.app.onboarding === self, vault.accessible,
                      self.app.library?.activeID == journal else { return }
                self.openJournal()
            }
        } else { openJournal() }
    }

    private func openJournal() {
        app.editorDefaults.set(true,forKey:"autoBackupOfferDismissed")
        app.setupBackupOnOpen = requestBackup
        app.sessionBackups?.changed()
        dispose()
        app.reopenEditor()
    }
}
