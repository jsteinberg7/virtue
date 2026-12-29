import AppKit

extension App {
    private var canUseIdeas: Bool {
        vault.accessible && !vault.autoLockPending && !loadingJournal && web != nil && library != nil &&
            !importBusy && !backupBusy && !changingBackupSettings && !enablingLibraryProtection
    }

    func stopIdeaDelivery() {
        ideaRefreshTask?.cancel()
        ideaRefreshTask = nil
        ideaReceiver.stop()
    }

    func startIdeaDelivery() {
        stopIdeaDelivery()
        guard vault.accessible, !loadingJournal, !testing else { return }
        publishIdeas()
        ideaReceiver.onChange = { [weak self] in
            guard let self, self.canUseIdeas else { return }
            self.publishIdeas()
            self.receiveIdeas()
        }
        receiveIdeas()
        ideaRefreshTask = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                do { try await Task.sleep(for:.seconds(60)) } catch { return }
                self?.receiveIdeas()
            }
        }
    }

    func receiveIdeas() {
        guard !testing, canUseIdeas, vault.protected, let origin = web, let store = library else { return }
        let journal = store.activeID
        guard ideaReceiver.isPaired(for:journal, root:store.root) else { return }
        ideaReceiver.receive(for:journal, root:store.root) { [weak self, weak origin, weak store] id, text, date in
            guard let self, let store, self.canUseIdeas, self.web === origin, self.library === store,
                  store.activeID == journal, vault.protected else { throw CocoaError(.userCancelled) }
            if try store.captureIdea(id:id,text:text,createdAt:date,in:journal) {
                self.sessionBackups?.changed()
                self.publishIdeas()
            }
        }
    }

    private func publishIdeas(request:String = "", failure:String? = nil) {
        guard vault.accessible, !loadingJournal, let store = library else { return }
        let journal = store.activeID
        var state: [String:Any] = ["journalId":journal,"request":request,
            "paired":vault.protected && ideaReceiver.isPaired(for:journal,root:store.root)]
        if let failure { state["error"] = failure }
        else {
            do { state["items"] = try store.ideas(in:journal) }
            catch { state["error"] = "Couldn’t read ideas for this journal. Reopen Virtue and try again." }
        }
        sendToPage("receiveIdeaState(state)", ["state":state])
    }

    func handleIdeas(_ message:[String:Any]) {
        guard let journal = message["journalId"] as? String, journal == library?.activeID, !loadingJournal,
              let action = message["action"] as? String else { return }
        let request = message["request"] as? String ?? ""
        if action == "list" { publishIdeas(); receiveIdeas(); return }
        guard canUseIdeas else { publishIdeas(request:request, failure:"Virtue is busy. Try again in a moment."); return }
        if action == "pair" {
            guard vault.protected, window.attachedSheet == nil, !testing else {
                publishIdeas(failure:"Set a library password in Settings before pairing your iPhone.")
                return
            }
            ideaReceiver.pair(for:journal, root:library.root, window:window)
            return
        }
        guard let id = message["id"] as? String, UUID(uuidString:request) != nil else { return }
        do {
            let changed: Bool
            switch action {
            case "capture":
                guard let text = message["text"] as? String else { return }
                changed = try library.captureIdea(id:id,text:text,createdAt:Date().ISO8601Format(),in:journal)
            case "archive":
                guard let archived = message["archived"] as? Bool else { return }
                changed = try library.setIdeaArchived(id:id,archived:archived,in:journal)
            default: return
            }
            if changed { sessionBackups?.changed() }
            publishIdeas(request:request)
        } catch {
            publishIdeas(request:request, failure:"Couldn’t save the idea. Check available space and try again.")
        }
    }
}
