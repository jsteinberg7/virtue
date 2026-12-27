import AppKit
import WebKit

// Compiled only into this fixture. The destination and credentials are isolated from iCloud and Keychain.
private struct FixturePassword: AutoBackupPasswords {
    func save(_ password: String, id: String) throws { precondition(password == "fixture backup") }
    func read(id: String) throws -> String { "fixture backup" }
    func remove(id: String) throws {}
}

extension App {
    private var fixtureDrive: URL { vault.control.appendingPathComponent("Fixture Drive", isDirectory: true) }

    func exerciseAutomaticQuit() {
        precondition(testing && UUID(uuidString:legacyRoot.lastPathComponent) != nil)
        do {
            let directory = fixtureDrive
            try fm.createDirectory(at:directory, withIntermediateDirectories:false)
            let mockDrive = AutoBackupDrive(suggestedRoot:directory, contains: { url in
                url == directory || url.deletingLastPathComponent().standardizedFileURL.path == directory.standardizedFileURL.path
            }, identity: { nil })
            sessionBackups = nil
            automaticBackupSetup = AutoBackupSetup(defaults:editorDefaults, passwords:FixturePassword(), drive:mockDrive)
            try automaticBackupSetup.enable(in:directory,password:"fixture backup")
            prepareWritingSessionBackups()
        } catch { fatalError("Couldn’t configure fixture: \(error)") }

        let write = """
        // Supply a deterministic local model. The composer, agent finalizer, persistence,
        // encrypted backup, and restore all use the production code paths.
        const handler = window.webkit.messageHandlers.journal;
        const bridge = Object.getPrototypeOf(handler), original = bridge.postMessage;
        let answered, timeout;
        const reply = new Promise((resolve,reject) => {
            answered = resolve;
            timeout = setTimeout(() => reject(Error('The composer did not submit the fixture turn')),5000);
        });
        bridge.postMessage = function(message) {
            if (this === handler && message.op === 'reflectModels') {
                window.reflectModels(['quit-fixture']);
                return;
            }
            if (this === handler && message.op === 'startAgentTurn') {
                if (message.model !== 'quit-fixture' || message.question !== 'hey') throw Error('Unexpected fixture turn');
                queueMicrotask(() => {
                    window.finishSDKJournalTurn(message.id,{answer:'Hello from the quit fixture.'});
                    answered();
                });
                return;
            }
            return original.call(this,message);
        };
        try {
            command('reflect');
            const input = document.querySelector('#reflection textarea');
            input.value = 'hey'; input.dispatchEvent(new Event('input'));
            document.querySelector('#reflection form').requestSubmit();
            await reply;
            input.value = 'Draft immediately before Quit'; input.dispatchEvent(new Event('input'));
            const title = section(active).querySelector('h1');
            title.focus(); getSelection().selectAllChildren(title);
            if (!document.execCommand('insertText',false,'Written immediately before Quit')) throw Error('Typing failed');
        } finally { clearTimeout(timeout); bridge.postMessage = original; }
        """
        web.callAsyncJavaScript(write, arguments:[:], in:nil, in:.page) { result in
            if case .failure(let error) = result { fatalError("Could not type: \(error)") }
            NSApp.terminate(nil)
        }
    }

    func applicationWillTerminate(_ notification: Notification) {
        do {
            let backups = fixtureDrive.appendingPathComponent("Virtue Backups")
            guard let name = sessionBackups?.engine.lastFilename, sessionBackups?.engine.needsBackup == false else {
                fatalError("The app quit before completing the backup")
            }
            let recovered = JournalLibrary(root:vault.control.appendingPathComponent("Test restore"))
            try recovered.load()
            try fm.createDirectory(at:recovered.root.appendingPathComponent("media"),withIntermediateDirectories:false)
            _ = try LibraryBackup.restore(backups.appendingPathComponent(name), into:recovered, password:"fixture backup")
            let entries = try recovered.read(recovered.activeID) as? [[String:Any]]
            guard entries?.first?["title"] as? String == "Written immediately before Quit" else {
                throw JournalVault.Issue("The final title edit was missing from the restored backup.")
            }
            let threads = try recovered.conversations(in:recovered.activeID)
            guard threads.count == 1, let id = threads.first?["id"] else { fatalError("Missing conversation after restore") }
            let chat = try recovered.conversation(in:recovered.activeID,id:id)
            let messages = chat["messages"] as? [[String:Any]]
            guard messages?.count == 2, messages?.first?["text"] as? String == "hey",
                  messages?.last?["role"] as? String == "assistant",
                  messages?.last?["text"] as? String == "Hello from the quit fixture." else {
                throw JournalVault.Issue("The restored conversation did not contain the completed fixture turn.")
            }
            guard chat["input"] as? String == "Draft immediately before Quit" else {
                throw JournalVault.Issue("The unsent draft was missing from the restored conversation.")
            }
            print("PASS actual Quit, encrypted backup and restore included the final editor edit, chat transcript, and unsent chat draft.")
        } catch {
            FileHandle.standardError.write(Data(("Replacement-Mac restore failed: " + error.localizedDescription + "\n").utf8))
            exit(1)
        }
    }
}
