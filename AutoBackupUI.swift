import AppKit

private extension AutoBackupSetupIssue {
    var problem: BackupProblem { BackupProblem(message, .setup) }
}

extension App {
    /// Call after taking this library's exclusive process lease. The vault control folder
    /// stays in place when an unencrypted library is migrated or an encrypted one locks.
    func prepareWritingSessionBackups() {
        do {
            if sessionBackups == nil {
                let engine = try AutoBackup(stateDirectory: vault.control)
                let setup = automaticBackupSetup
                sessionBackups = WritingSessionBackup(engine: engine, availableLibrary: { [weak self] in
                    guard let self, vault.accessible, !self.loadingJournal, !self.lastSaveFailed,
                          !self.importBusy, !self.backupBusy, !self.changingBackupSettings, self.web != nil else { return nil }
                    return self.library.root
                }, writer: { job, root, id in
                    do {
                        try setup.withDestinationAndPassword(expectedID:id, libraryCredential:vault.backupCredential) { folder, password in
                            try job.write(libraryRoot: root, destination: folder, password: password)
                        }
                    } catch let issue as AutoBackupSetupIssue { throw issue.problem }
                }, didSave: { [weak self] in self?.backupSetupError = nil }, notify: { [weak self] in self?.publishAutoBackupStatus() })
            }
            let setup = automaticBackupSetup
            let change = try vault.pendingBackupChange()
            var cleanupIssue: BackupProblem?
            if let change, setup.isEnabled {
                do { try setup.useUpdatedLibraryPassword(previousID:change.previous, newID:change.updated) }
                catch let issue as AutoBackupSetupIssue {
                    guard setup.vaultID == change.updated else { throw issue }
                    cleanupIssue = issue.problem
                }
            }
            try sessionBackups?.configure(setup.configurationID)
            if change != nil {
                try sessionBackups?.engine.markChanged()
                try vault.completeBackupChange()
            }
            backupSetupError = cleanupIssue
        } catch { backupSetupError = .classify(error, during:.state) }
    }

    func publishAutoBackupStatus(refreshUpload: Bool = false, reveal: Bool = false) {
        guard let origin = web, vault.accessible, !loadingJournal, !vault.autoLockPending else { return }
        var latest: BackupUploadProbe.Target?
        if let configurationID = automaticBackupSetup.configurationID, sessionBackups?.engine.configurationID == configurationID,
           let filename = sessionBackups?.engine.lastFilename {
            latest = .init(configurationID:configurationID, filename:filename)
        }
        backupUploadProbe.select(latest)
        if sessionBackups?.isRunning != true, !backupBusy, !changingBackupSettings, !importBusy,
           let request = backupUploadProbe.begin(refresh:refreshUpload, reveal:reveal) {
            let setup = automaticBackupSetup
            DispatchQueue.global(qos:.utility).async { [weak self, weak origin] in
                let result: BackupUploadStatus.Report
                var archive: URL?
                do {
                    result = try setup.withDestination(expectedID: request.target.configurationID) { folder in
                        let url = folder.appendingPathComponent(request.target.filename)
                        if reveal {
                            guard BackupUploadStatus.canReveal(url) else {
                                return .init(status:.failed, problem:BackupProblem("The latest archive is unavailable. Create a new encrypted backup.", .retry))
                            }
                            archive = url
                        }
                        return BackupUploadStatus.inspect(at:url)
                    }
                } catch let issue as AutoBackupSetupIssue {
                    result = .init(status:.failed, problem:issue.problem)
                } catch {
                    result = .init(status:.failed, problem:.classify(error, during:.upload))
                }
                let itemToReveal = archive
                DispatchQueue.main.async { [weak self, weak origin] in
                    guard let self else { return }
                    guard origin != nil, self.web === origin, vault.accessible, !self.loadingJournal, !vault.autoLockPending,
                          self.automaticBackupSetup.configurationID == request.target.configurationID,
                          self.sessionBackups?.engine.configurationID == request.target.configurationID,
                          self.sessionBackups?.engine.lastFilename == request.target.filename else {
                        self.backupUploadProbe.discard(request)
                        return
                    }
                    guard self.backupUploadProbe.finish(request,result:result.status, problem:result.problem) else { return }
                    if let itemToReveal { NSWorkspace.shared.activateFileViewerSelecting([itemToReveal]) }
                    self.publishAutoBackupStatus()
                }
            }
        }
        let enabled = automaticBackupSetup.isEnabled
        let failure = backupSetupError ?? sessionBackups?.failure
        let recovery = failure ?? backupUploadProbe.problem
        let state: [String: Any] = [
            "enabled": enabled,
            "usesLibraryPassword": automaticBackupSetup.vaultID != nil,
            "offer": !enabled && !editorDefaults.bool(forKey: "autoBackupOfferDismissed"),
            "pending": enabled && sessionBackups?.engine.needsBackup == true,
            "running": sessionBackups?.isRunning == true,
            "lastSaved": sessionBackups?.engine.lastBackup.map { ISO8601DateFormatter().string(from: $0) } as Any? ?? NSNull(),
            "upload": backupUploadProbe.status.rawValue,
            "uploadWarning": backupUploadProbe.unresolvedFailure,
            "checkingUpload": backupUploadProbe.checking,
            "confirmingUpload": backupUploadProbe.confirmingFailure,
            "error": failure?.message as Any? ?? NSNull(),
            "uploadError": backupUploadProbe.problem?.message as Any? ?? NSNull(),
            "recoveryAction": recovery?.action.rawValue as Any? ?? NSNull()
        ]
        sendToPage("setAutoBackupStatus(state)", ["state": state])
    }

    func handleAutoBackup(_ action: String?, fromWelcome:Bool = false) {
        switch action {
        case "status": publishAutoBackupStatus(refreshUpload:true)
        case "reveal": publishAutoBackupStatus(refreshUpload:true, reveal:true)
        case "dismiss":
            editorDefaults.set(true, forKey: "autoBackupOfferDismissed")
            publishAutoBackupStatus()
        case "retry":
            if backupSetupError?.action == .setup { handleAutoBackup("setup"); return }
            if backupSetupError != nil { prepareWritingSessionBackups() }
            if backupUploadProbe.problem?.action == .retry, sessionBackups?.engine.needsBackup == false {
                sessionBackups?.changed()
            }
            sessionBackups?.retry()
            publishAutoBackupStatus()
        case "setup", "disable":
            guard !changingBackupSettings, !loadingJournal, !importBusy, !backupBusy,
                  vault.accessible, let origin = web, window.attachedSheet == nil else { return }
            changingBackupSettings = true
            editorDefaults.set(true, forKey: "autoBackupOfferDismissed")
            let perform = { [weak self, weak origin] in
                guard let self else { return }
                defer {
                    self.changingBackupSettings = false
                    if self.automaticBackupSetup.vaultID == nil { vault.forgetBackupCredential() }
                    if fromWelcome && !self.automaticBackupSetup.isEnabled {
                        self.editorDefaults.set(false, forKey:"autoBackupOfferDismissed")
                    }
                    self.publishAutoBackupStatus()
                }
                guard let origin, self.web === origin, vault.accessible else { return }
                let previousID = self.automaticBackupSetup.configurationID
                do {
                    if action == "setup" {
                        let setup = self.automaticBackupSetup
                        // Keep a separate-password setup intact when repairing an older library.
                        let useLibrary = vault.protected && (!setup.isEnabled || setup.vaultID != nil)
                        let id = useLibrary ? vault.touchIDIdentifier : nil
                        if useLibrary && id == nil {
                            throw AutoBackupSetupIssue("Couldn’t identify this library. Lock and unlock it, then retry setup.")
                        }
                        if fromWelcome, let id, vault.backupCredential?.id == id, !setup.isEnabled {
                            // Welcome already collected consent. No credentials cross the WebKit bridge.
                            try setup.enableForLibrary(id)
                        } else {
                            let needsUnlock = id != nil && vault.backupCredential?.id != id
                            guard try setup.configure(vaultID:id, needsUnlock:needsUnlock,
                                                      canContinue:{ self.web === origin && vault.accessible }) else {
                                self.sessionBackups?.resume()
                                return
                            }
                            if needsUnlock {
                                self.prepareWritingSessionBackups()
                                self.lockJournalLibrary()
                                return
                            }
                        }
                    } else {
                        try self.automaticBackupSetup.disable()
                    }
                    self.prepareWritingSessionBackups()
                } catch {
                    if previousID != self.automaticBackupSetup.configurationID { self.prepareWritingSessionBackups() }
                    self.backupSetupError = (error as? AutoBackupSetupIssue)?.problem ?? .classify(error, during:.setup)
                    self.sessionBackups?.resume()
                }
            }
            if let sessionBackups { sessionBackups.pause(perform) } else { perform() }
        default: break
        }
    }

    func applicationDidResignActive(_ notification: Notification) {
        sessionBackups?.setActive(false)
        touchIDUnlock.leftWindow()
    }
    func applicationDidBecomeActive(_ notification: Notification) {
        sessionBackups?.setActive(true)
        touchIDUnlock.checkForeground()
        retryPhotosOnActivation()
        receiveIdeas()
    }

    /// A normal save, import/restore barrier, or closing snapshot may observe the same edit.
    /// Revisions start at zero each time a journal's editor is loaded.
    func noteWritingRevision(_ revision: Int?) {
        if let revision {
            guard revision != savedWritingRevision else { return }
            savedWritingRevision = revision
        }
        sessionBackups?.changed()
    }
}
