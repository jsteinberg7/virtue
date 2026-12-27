import AppKit
import WebKit

let localAgentFixturePassword = "synthetic local journal"
let localAgentFixtureDirectory = URL(fileURLWithPath:"/private/tmp/virtue-agent-fixture-" + legacyRoot.lastPathComponent,isDirectory:true)

private var testingAgentSaveFailure = false, sawAgentSaveFailure = false

func takeExpectedAgentSaveAlert(_ message: String) -> Bool {
    guard testingAgentSaveFailure && message.hasPrefix("Virtue couldn’t save your latest changes.") else { return false }
    sawAgentSaveFailure = true
    return true
}

private func fixtureCall(_ name: String, _ args: [String:Any] = [:], expecting success: Bool = true) async throws -> [String:Any] {
    let input = try JSONSerialization.data(withJSONObject:args)
    let executable = Bundle.main.resourceURL!.appendingPathComponent("virtue")
    let response = try await Task.detached { () -> Data in
        let process = Process(), output = Pipe(), stdin = Pipe()
        process.executableURL = executable
        process.arguments = ["--socket",localAgentFixtureDirectory.appendingPathComponent("agent.sock").path,name,"--stdin"]
        process.standardInput = stdin
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        try process.run()
        try stdin.fileHandleForWriting.write(contentsOf:input)
        try stdin.fileHandleForWriting.close()
        let bytes = output.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        return bytes
    }.value
    guard let reply = try JSONSerialization.jsonObject(with:response) as? [String:Any], reply["ok"] as? Bool == success else {
        let message = String(decoding:response.prefix(600),as:UTF8.self)
        throw JournalVault.Issue("Unexpected synthetic CLI reply for " + name + " · " + message)
    }
    return (reply[success ? "result" : "error"] as? [String:Any]) ?? [:]
}

extension App {
    // Exercise the real page ↔ app bridge without a model or an external socket.
    // Only the selected turn and write target are supplied by this fixture.
    private func exerciseChatToolBridge() async throws {
        let journal = library.activeID
        func call(_ tool: String, _ args: [String:Any], _ question: String, expectSuccess: Bool = true,
                  authorizedArgs: [String:Any]? = nil, previousAssistant: String? = nil) async throws -> [String:Any] {
            let id = UUID().uuidString
            reflectionRequestID = id
            chatAgentQuestion = question
            chatAgentAuthorizedCall = (tool,authorizedArgs ?? args,previousAssistant)
            defer { reflectionRequestID = nil; chatAgentQuestion = nil; chatAgentAuthorizedCall = nil }
            let script = """
            const wasCurrent=window.isCurrentChatAgentTurn, wasTarget=window.chatAgentWriteTarget;
            const oldCountContext=window.chatCountContext;
            window.chatCountContext=token=>token===request ? {currentEntry:active} : null;
            window.isCurrentChatAgentTurn=token=>token===request;
            window.chatAgentWriteTarget=()=>({entryId:active,segments:[]});
            try {
                const result=await window.runChatAgentTool(tool,args,journal,request);
                if (tool==='append_to_entry') {
                    let replay;
                    try { await window.runChatAgentTool(tool,args,journal,request); } catch (error) { replay=error.code; }
                    if (replay!=='unavailable') throw Error('A consumed chat tool grant could be replayed.');
                }
                return {ok:true,result};
            } catch(error) { return {ok:false,code:error.code || '',message:error.message}; }
            finally { window.chatCountContext=oldCountContext; window.isCurrentChatAgentTurn=wasCurrent; window.chatAgentWriteTarget=wasTarget; }
            """
            let response = try await agentScriptResult(script,arguments:["tool":tool,"args":args,"journal":journal,"request":id],editor:web)
            guard let result = response as? [String:Any], result["ok"] as? Bool == expectSuccess else {
                throw JournalVault.Issue("Unexpected result for synthetic in-app tool " + tool + ": " + String(describing:response))
            }
            return result
        }
        let active = try await call("current_journal",[:],"Which entry is open?")
        guard let row = active["result"] as? [String:Any], let target = row["entryId"] as? String else {
            throw JournalVault.Issue("The chat tool could not read its current entry.")
        }
        _ = try await call("link_list_passages",[:],"Read my previous entry.",expectSuccess:false)
        _ = try await call("link_list_passages",["entryId":target],"Create ten passage links in my new entry.",expectSuccess:false)
        let chats = try await call("list_chats",[:],"List my saved conversations.")
        precondition(chats["result"] is [[String:Any]])
        let line = "In-app bridge: synthetic inkblot."
        let added = try await call("append_to_entry",["entryId":target,"text":line],"Append this line to the open entry: " + line)
        precondition((added["result"] as? [String:Any])?["changed"] as? Bool == true)
        let request = "Turn on light mode."
        _ = try await call("run_command",["id":"appearance-light"],request)
        _ = try await call("set_setting",["key":"wpm","value":"true"],"Can u turn on WPM?")
        _ = try await call("set_setting",["key":"wpm","value":"false"],"Turn on WPM",expectSuccess:false)
        let prefs = try await call("get_settings",[:],"What's my typing speed setting?")
        precondition((prefs["result"] as? [String:Any])?["wpm"] as? Bool == true)
        _ = try await call("set_setting",["key":"localAgent","value":"true"],"Read the last entry.",expectSuccess:false)
        _ = try await call("run_command",["id":"storage-change-password"],"How do I change my password?",expectSuccess:false)
        let queued = try await call("run_command",["id":"storage-change-password"],"Change my password.")
        precondition((queued["result"] as? [String:Any])?["queued"] as? Bool == true)
        let unrelated = try await call("run_command",["id":"cut"],request,expectSuccess:false)
        precondition(unrelated["code"] as? String == "not_requested")
        _ = try await call("set_shortcut",["id":"focus","binding":"Control+Alt+Shift+U"],"Bind Zen mode to Control+Alt+Shift+U.")
        _ = try await call("clear_shortcut",["id":"focus"],"Clear the shortcut for Zen mode")
        _ = try await call("reset_shortcut",["id":"focus"],"Reset the shortcut for Zen mode")
        _ = try await call("set_shortcut",["id":"undo","binding":"Control+Alt+Shift+U"],"Bind Zen mode to Control+Alt+Shift+U",expectSuccess:false)
        _ = try await call("append_to_entry",["entryId":target,"text":"Do not append this."],"Read this entry",expectSuccess:false)
        _ = try await call("append_to_entry",["entryId":"unrelated","text":"Wrong entry."],"Append a line to the current entry.",expectSuccess:false)
        _ = try await call("replace_text",["entryId":target,"oldText":"inkblot","newText":"forged"],"Replace the word needle with needlework in this entry.",expectSuccess:false)
        let followUp = "Can you do 3 for me as part of this entry from your prev msg"
        _ = try await call("append_to_entry",["text":"Pending."],followUp,expectSuccess:false)
        _ = try await call("append_to_entry",["text":"A draft paragraph."],followUp,
                           previousAssistant:"1. Read.\n2. Pause.\n3. Reflect: Write a draft about the ferry.")
        let changedCall = try await call("run_command",["id":"cut"],"Cut",expectSuccess:false,authorizedArgs:["id":"copy"])
        precondition(changedCall["code"] as? String == "unavailable")
        precondition(localAgentServer == nil && !editorDefaults.bool(forKey:"localAgentAccess"))
    }

    /// Exercise the SDK boundary directly, keeping the production native grants and page dispatcher.
    private func exerciseSDKToolBridge() async throws {
        let id = UUID().uuidString.lowercased(), journal = library.activeID
        let line = "Synthetic SDK grant replay check."
        let target = try await agentScriptResult("""
        const previous = {run:window.runSDKJournalTool,current:window.isCurrentChatAgentTurn,target:window.chatAgentWriteTarget,
            local:window.isLocalChatAgentTurn,context:window.chatCountContext};
        window.restoreSDKFixture = () => {
            window.runSDKJournalTool=previous.run;
            window.isCurrentChatAgentTurn=previous.current;
            window.chatAgentWriteTarget=previous.target;
            window.isLocalChatAgentTurn=previous.local;
            window.chatCountContext=previous.context;
            delete window.restoreSDKFixture;
        };
        window.isCurrentChatAgentTurn=token=>token===request;
        window.isLocalChatAgentTurn=window.isCurrentChatAgentTurn;
        window.chatCountContext=()=>({currentEntry:active});
        window.chatAgentWriteTarget=()=>({entryId:active,segments:[]});
        window.runSDKJournalTool=async(token,tool,args)=>JSON.stringify(await window.runChatAgentTool(tool,args,journalId,token));
        return active;
        """,arguments:["request":id],editor:web)
        guard let target = target as? String else { throw JournalVault.Issue("Missing synthetic write target.") }
        chatAgentQuestion = "Append this exact sentence to the open entry: " + line
        reflectionRequestID = id
        reflectionTask = Task {}
        defer { chatAgentAuthorizedCall = nil; chatAgentQuestion = nil; reflectionRequestID = nil; reflectionTask = nil }
        let bridge = JournalToolBridge(app:self,editor:web,request:id,journal:journal)
        let script = Data(#"{"code":"return [entries.length,typeof process,typeof fetch,typeof window,typeof host]"}"#.utf8)
        let forbidden = try await bridge.execute("run_js",arguments:script)
        guard (try JSONSerialization.jsonObject(with:forbidden) as? [String:String])?["error"] != nil else {
            throw JournalVault.Issue("Sandbox ran without a local model grant.")
        }
        bridge.allowsSandbox = true
        let calculated = try await bridge.execute("run_js",arguments:script)
        guard let object = try JSONSerialization.jsonObject(with:calculated) as? [String:Any],
              object["entriesAnalyzed"] as? Int == 1, let values = object["result"] as? [Any],
              values.count == 5, values.first as? Int == 1, values.dropFirst().allSatisfy({ $0 as? String == "undefined" }) else {
            throw JournalVault.Issue("Sandbox integration failed.")
        }
        let args = try JSONSerialization.data(withJSONObject:["entryId":target,"text":line])
        let first = try await bridge.execute("append_to_entry",arguments:args)
        let second = try await bridge.execute("append_to_entry",arguments:args)
        guard first == second, (try JSONSerialization.jsonObject(with:first) as? [String:Any])?["changed"] as? Bool == true else {
            throw JournalVault.Issue("The SDK bridge did not retain its original mutation receipt.")
        }
        let denied = try await bridge.execute("run_command",arguments:Data(#"{"id":"cut"}"#.utf8))
        guard (try JSONSerialization.jsonObject(with:denied) as? [String:String])?["error"]?.isEmpty == false,
              chatAgentAuthorizedCall == nil else { throw JournalVault.Issue("An unrequested SDK change retained a grant.") }
        reflectionRequestID = nil
        do {
            _ = try await bridge.execute("append_to_entry",arguments:args)
            throw JournalVault.Issue("A stopped SDK turn reused a mutation receipt.")
        } catch is CancellationError {}
        let count = try await agentScriptResult("""
        window.restoreSDKFixture();
        return entries.find(e=>e.id===target).blocks.filter(b=>b.text===line).length;
        """,arguments:["target":target,"line":line],editor:web)
        guard count as? Int == 1 else { throw JournalVault.Issue("A repeated SDK tool call wrote twice.") }
    }

    // This test drives the same packaged executable, Settings checkbox and vault lock as a real session.
    func exerciseLocalAgentAPI() {
        precondition(testing && vault.accessible && vault.protected && UUID(uuidString:legacyRoot.lastPathComponent) != nil)
        Task { @MainActor in
            do {
                precondition(localAgentServer == nil && !editorDefaults.bool(forKey:"localAgentAccess"))
                let before = try await fixtureCall("list-tools",expecting:false)
                precondition(before["code"] as? String == "unavailable")
                try await exerciseChatToolBridge()
                try await exerciseSDKToolBridge()
                try await withCheckedThrowingContinuation { (resume:CheckedContinuation<Void,Error>) in
                    web.callAsyncJavaScript("""
                    showSetting('local agents');
                    const checkbox=el('local-agent-enabled');
                    if (checkbox.checked || !checkbox.isConnected) throw Error('Unexpected initial agent consent');
                    checkbox.click(); closeSettings();
                    """,arguments:[:],in:nil,in:.page) { resume.resume(with:$0.map { _ in () }) }
                }
                for _ in 0..<60 where localAgentServer == nil { try await Task.sleep(nanoseconds:50_000_000) }
                precondition(localAgentServer != nil && editorDefaults.bool(forKey:"localAgentAccess"))
                let list = try await fixtureCall("list-tools")
                let tools = Set((list["tools"] as? [[String:Any]] ?? []).compactMap { $0["name"] as? String })
                let access = try await fixtureCall("set_setting",["key":"localAgent","value":"false"],expecting:false)
                let lock = try await fixtureCall("run_command",["id":"storage-lock"],expecting:false)
                precondition(access["code"] as? String == "unavailable" && lock["code"] as? String == "unavailable")
                precondition(tools.isSuperset(of:["link_list_passages","get_settings","set_setting","journal_overview","grep_journal","read_entry","read_entries","append_to_entry","replace_text","set_shortcut","search_chats","find_related","read_current_chat","review_attachments"]))
                _ = try await agentScriptResult("getSelection().removeAllRanges(); return true;",arguments:[:],editor:web)
                let missing = try await fixtureCall("review_attachments",["question":"Review the selected writing."],expecting:false)
                precondition(missing["code"] as? String == "tool_failed" && (missing["message"] as? String)?.contains("Select some journal text") == true)
                let journal = try await fixtureCall("current_journal")
                let rows = try await fixtureCall("list_entries",["limit":2])
                // Exercise the native range receipt without requiring a running local model.
                let total = rows["total"] as! Int
                let pastEnd = try await fixtureCall("read-entries",["count":5,"offset":total+1,"question":"What changed?"])
                precondition(pastEnd["entriesReviewed"] as? Int == 0 && pastEnd["total"] as? Int == total &&
                             pastEnd["offset"] as? Int == total+1 && pastEnd["order"] as? String == "newest" &&
                             (pastEnd["answer"] as? String)?.contains("offset") == true)
                let invalidCount = try await fixtureCall("read_entries",["count":0,"question":"What changed?"],expecting:false)
                precondition(invalidCount["code"] as? String == "tool_failed")
                let overview = try await fixtureCall("journal-overview",["limit":1])
                precondition(overview["journalId"] as? String == library.activeID &&
                    overview["totalEntries"] as? Int == rows["total"] as? Int &&
                    (overview["titles"] as? [[String:Any]])?.count == 1)
                guard journal["journalId"] as? String == library.activeID,
                      let id = (rows["items"] as? [[String:Any]])?.first?["id"] as? String else {
                    throw JournalVault.Issue("The CLI could not locate a sample entry.")
                }
                let line = "CLI fixture: remembered buying pears. Irisprobe, IRISPROBE, irisprobes.", final = line.replacingOccurrences(of:"pears",with:"apples")
                let added = try await fixtureCall("append_to_entry",["entryId":id,"text":line])
                guard let block = added["blockId"] as? String, added["changed"] as? Bool == true else {
                    throw JournalVault.Issue("The packaged CLI failed to append a paragraph.")
                }
                let counted = try await fixtureCall("search_journal",["query":"irisprobe","wholeWord":true,"offset":1,"limit":1])
                let hit = (counted["matches"] as? [[String:Any]])?.first
                precondition(counted["total"] as? Int == 2 && hit?["matched"] as? String == "IRISPROBE" && hit?["blockId"] as? String == block)
                let grep = try await fixtureCall("grep_journal",["pattern":#"\birisprobes?\b"#,"entryId":id,"limit":1])
                let firstHit = (grep["matches"] as? [[String:Any]])?.first
                precondition(grep["total"] as? Int == 3 && grep["nextOffset"] as? Int == 1 &&
                             firstHit?["blockId"] as? String == block && firstHit?["entryId"] as? String == id)
                let replaced = try await fixtureCall("replace_text",["entryId":id,"blockId":block,"oldText":"pears","newText":"apples"])
                precondition(replaced["changed"] as? Bool == true)
                let read = try await fixtureCall("read_entry",["entryId":id])
                precondition((read["blocks"] as? [[String:Any]])?.last?["text"] as? String == final)
                guard let other = (rows["items"] as? [[String:Any]])?.last?["id"] as? String, other != id else {
                    throw JournalVault.Issue("The ranked search fixture needs two sample entries.")
                }
                let unpublished = "Cerulean orchard observatory at dawn."
                try await withCheckedThrowingContinuation { (continuation:CheckedContinuation<Void,Error>) in
                    web.callAsyncJavaScript("""
                    const target = entries.find(e => e.id === entryId);
                    target.blocks.push(paragraph(line)); refresh(target);
                    // This is a CLI read test. The packaged chat smoke exercises actual model turns.
                    restoreChatHistoryRecord({messages:[{role:'user',label:'You',text:'hello'},
                        {role:'assistant',label:'Fixture model',text:'Good morning.'}],input:'unsubmitted private draft'});
                    """,arguments:["entryId":other,"line":unpublished],in:nil,in:.page) { result in
                        continuation.resume(with:result.map { _ in () })
                    }
                }
                let ranked = try await fixtureCall("find-related",["entryId":id,"question":"Cerulean orchard observatory","limit":1])
                let hits = ranked["matches"] as? [[String:String]]
                precondition(hits?.count==1 && hits?.first?["entryId"]==other && hits?.first?["excerpt"]?.contains(unpublished)==true)
                let bad = try await fixtureCall("find_related",["entryId":"absent","question":"Compare them."],expecting:false)
                precondition(bad["code"] as? String=="tool_failed")
                let oversized = try await fixtureCall("find_related",["entryId":id,"question":"Compare them.","limit":13],expecting:false)
                precondition(oversized["code"] as? String=="tool_failed")
                let visible = try await fixtureCall("read_current_chat",["offset":0,"limit":1])
                guard visible["total"] as? Int==2 && visible["nextOffset"] as? Int==1 &&
                    (visible["messages"] as? [[String:Any]])?.first?["text"] as? String=="hello" else {
                    throw JournalVault.Issue("The CLI failed to page the synthetic chat independently of its unsent draft.")
                }
                let binding = "Control+Alt+Shift+Y"
                let rebound = try await fixtureCall("set_shortcut",["id":"focus","binding":binding])
                let shortcutsRead = try await fixtureCall("get_shortcuts",["id":"focus"])
                precondition(rebound["binding"] as? String == binding && shortcuts.overrides["focus"] == binding &&
                             (shortcutsRead["shortcuts"] as? [[String:Any]])?.first?["binding"] as? String == binding)
                let conflict = try await fixtureCall("set_shortcut",["id":"focus","binding":"Meta+P"],expecting:false)
                precondition(conflict["code"] as? String == "tool_failed" && shortcuts.overrides["focus"] == binding)
                let file = try library.journalURL(for:library.activeID)
                func saved() -> Bool {
                    guard let data = try? Data(contentsOf:file),
                          let rows = try? JSONSerialization.jsonObject(with:data) as? [[String:Any]],
                          let entry = rows.first(where:{$0["id"] as? String == id}) else { return false }
                    return (entry["blocks"] as? [[String:Any]])?.contains { $0["id"] as? String == block && $0["text"] as? String == final } == true
                }
                precondition(saved(),"The write was reported before reaching the journal file")
                // An ordinary failed lock leaves the editor open and restores its explicit opt-in.
                let preserved = file.deletingLastPathComponent().appendingPathComponent("Fixture original journal")
                try fm.moveItem(at:file,to:preserved)
                try fm.createDirectory(at:file,withIntermediateDirectories:false)
                testingAgentSaveFailure = true
                lockJournalLibrary()
                precondition(localAgentServer == nil)
                for _ in 0..<80 where !sawAgentSaveFailure { try await Task.sleep(nanoseconds:50_000_000) }
                testingAgentSaveFailure = false
                precondition(sawAgentSaveFailure && vault.accessible && lastSaveFailed && localAgentServer != nil)
                _ = try await fixtureCall("list-tools")
                try fm.removeItem(at:file)
                try fm.moveItem(at:preserved,to:file)
                // Hold the eject barrier open: the privacy event must drop the socket immediately.
                backupBusy = true
                privacyEvent(Notification(name:.init("synthetic-local-agent-screen-lock")))
                precondition(localAgentServer == nil && vault.autoLockPending && vault.needsEject)
                let during = try await fixtureCall("read_entry",["entryId":id],expecting:false)
                precondition(during["code"] as? String == "unavailable")
                backupBusy = false
                for _ in 0..<280 where !(!vault.transitioning && web == nil && !vault.needsEject) {
                    try await Task.sleep(nanoseconds:50_000_000)
                }
                precondition(!vault.sessionOpen && !vault.needsEject && self.web == nil && !fm.fileExists(atPath:file.path))
                let denied = try await fixtureCall("read_entry",["entryId":id],expecting:false)
                precondition(denied["code"] as? String == "unavailable" && !vault.sessionOpen && !vault.needsEject)
                try await Task.detached { try vault.unlock(password:localAgentFixturePassword) }.value
                precondition(saved(),"The CLI edits did not survive locking and reopening the encrypted volume")
                try await Task.detached { try vault.detach() }.value
                try fm.removeItem(at:vault.control)
                try fm.removeItem(at:localAgentFixtureDirectory)
                editorDefaults.removePersistentDomain(forName:"Virtue.ZoomFixture." + legacyRoot.lastPathComponent)
                print("PASS in-app tool execution with CLI off, exact user targets and single-use grants; packaged CLI discovery, editing, search, shortcuts, encrypted saves, failed lock recovery, privacy revocation and reopen")
                exit(0)
            } catch {
                try? vault.detach()
                FileHandle.standardError.write(Data(("FAIL packaged agent fixture: " + error.localizedDescription + "\n").utf8))
                exit(1)
            }
        }
    }
}
