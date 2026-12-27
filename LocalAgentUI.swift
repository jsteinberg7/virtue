import AppKit
import WebKit

private struct ChatToolTurn {
    let request: String
    let call: String
    let question: String
    let draftTarget: String?
}

extension App {
    var allowsLocalAgents: Bool { editorDefaults.bool(forKey:"localAgentAccess") }

    func agentScriptResult(_ script: String, arguments: [String:Any], editor: WKWebView) async throws -> Any {
        try await withCheckedThrowingContinuation { continuation in
            editor.callAsyncJavaScript(script,arguments:arguments,in:nil,in:.page) { continuation.resume(with:$0) }
        }
    }

    func suspendLocalAgents(keepingCurrentChat: Bool = false) {
        let keep = keepingCurrentChat ? reflectionRequestID.flatMap(UUID.init(uuidString:)) : nil
        for (id,rank) in localRelatedSearches where id != keep {
            rank.cancel()
            localRelatedSearches.removeValue(forKey:id)
        }
        for (id,review) in attachmentReviews where id != keep {
            review.cancel()
            attachmentReviews.removeValue(forKey:id)
        }
        localAgentServer?.stop()
        localAgentServer = nil
    }

    func configureLocalAgents(_ enabled: Bool? = nil) {
        guard vault.accessible, !loadingJournal else { return }
        if let enabled { editorDefaults.set(enabled,forKey:"localAgentAccess") }
        var issue = ""
        #if LOCAL_AGENT_TEST
        precondition(testing && UUID(uuidString:legacyRoot.lastPathComponent) != nil)
        let directory: URL? = localAgentFixtureDirectory
        let mayListen = true
        #else
        let directory: URL? = nil
        let mayListen = !testing
        #endif
        if allowsLocalAgents && mayListen {
            do {
                let server = localAgentServer ?? LocalAgentServer(directory:directory) { [weak self] name, args, reply in
                    guard let self else { reply(LocalAgentServer.failure("closed","Virtue is closed.")); return }
                    self.performLocalAgentTool(name,args:args,reply:reply)
                }
                try server.start()
                localAgentServer = server
            } catch { issue = error.localizedDescription }
        } else { suspendLocalAgents(keepingCurrentChat:true) }
        sendToPage("setLocalAgentStatus(enabled, message)",["enabled":allowsLocalAgents,"message":issue])
    }

    func performLocalAgentTool(_ name: String, args: [String:Any], reply: @escaping (LocalAgentServer.Reply)->Void) {
        guard allowsLocalAgents, let access = localAgentServer else {
            reply(LocalAgentServer.failure("unavailable","Local agent access is off.")); return
        }
        guard !ChatToolRouter.requiresInAppRequest(name,args:args) else {
            reply(LocalAgentServer.failure("unavailable","Request this change inside Virtue.")); return
        }
        performAgentTool(name,args:args,journal:library.activeID,turn:nil,authorized:{ [weak self, weak access] in
            guard let self, let access else { return false }
            return self.allowsLocalAgents && self.localAgentServer === access
        },reply:reply)
    }

    func receiveChatAgentTool(_ data: [String:Any]) {
        guard let editor = web, let id = data["requestId"] as? String, UUID(uuidString:id) != nil,
              let call = data["callId"] as? String, UUID(uuidString:call) != nil,
              let journal = data["journalId"] as? String, let name = data["name"] as? String,
              let args = data["args"] as? [String:Any] else { return }
        func respond(_ reply: LocalAgentServer.Reply) {
            guard self.web === editor, vault.accessible, library.activeID == journal else { return }
            sendToPage("window.chatAgentToolResult(call,request,journal,reply)",["call":call,"request":id,"journal":journal,"reply":reply])
        }
        guard vault.accessible, !loadingJournal, library.activeID == journal, reflectionRequestID == id, let question = chatAgentQuestion,
              let proposed = chatAgentAuthorizedCall, proposed.name == name,
              let expected = try? JSONSerialization.data(withJSONObject:proposed.args,options:.sortedKeys),
              let actual = try? JSONSerialization.data(withJSONObject:args,options:.sortedKeys), actual == expected else {
            respond(LocalAgentServer.failure("unavailable","This tool call is no longer pending.")); return
        }
        chatAgentAuthorizedCall = nil
        let draftTarget = name == "append_to_entry"
            ? ChatToolRouter.draftFollowUpTarget(request:question,previousAssistant:proposed.previousAssistant) : nil
        let turn = ChatToolTurn(request:id,call:call,question:question,draftTarget:draftTarget)
        performAgentTool(name,args:args,journal:journal,turn:turn,authorized:{ [weak self] in
            self?.reflectionRequestID == id && self?.chatAgentQuestion == question
        },reply:respond)
    }

    private func permitsChatTool(_ name: String, args: [String:Any], turn: ChatToolTurn) async -> Bool {
        let question = turn.question
        let prefix = #"^(?:(?:hey|hi)[, ]+)?(?:(?:can|could|would|will) you (?:please )?|please )?"#
        let request = question.trimmingCharacters(in:.whitespacesAndNewlines)
            .replacingOccurrences(of:prefix,with:"",options:[.regularExpression,.caseInsensitive])
        let catalog = shortcuts.catalog
        switch name {
        case "link_list_passages":
            // The editor binds the two entries at send time and verifies the
            // request again. The model cannot override either destination.
            return args.isEmpty && question.range(of:#"\b(?:create|add|insert|make|append|link)\b"#,
                options:[.regularExpression,.caseInsensitive]) != nil
        case "append_to_entry","replace_text":
            if name == "append_to_entry", turn.draftTarget != nil { return true }
            let kind = name == "append_to_entry" ? "draft" : "edit"
            // Treat explicit append/replacement verbs as requests to write, including the
            // same negation and hypothetical protections as the existing drafting commands.
            let pattern = name == "append_to_entry"
                ? #"^(?:append\b(?!\s+(?:a |an |the )?(?:photo|image|song|file|video|link|bookmark)\b)|(?:add|insert)\s+(?=(?:["“‘']|(?:a |an |the |some |this |these )?(?:text|line|sentence|note|paragraph|passage|writing)\b)))\s*"#
                : #"^replace\s+"#
            let normalized = request.replacingOccurrences(of:pattern,with:kind == "draft" ? "write this as " : "edit this ",options:[.regularExpression,.caseInsensitive])
            return ChatToolRouter.allowsMutation(tool:kind,request:normalized)
        case "set_setting":
            guard let key = args["key"] as? String, let value = args["value"] as? String else { return false }
            return ChatToolRouter.allowsSetting(key,value:value,request:question,catalog:catalog)
        case "run_command","set_shortcut","reset_shortcut","clear_shortcut":
            guard let id = args["id"] as? String else { return false }
            if name == "run_command", ChatToolRouter.exactCommand(question,catalog:catalog) == id { return true }
            if name == "run_command", let allowed = ChatToolRouter.allowsSettingCommand(id,request:question) {
                return allowed
            }
            var plan = try? await Reflection.planAppCommand(model:"",request:request,commands:catalog)
            if plan?["id"] == nil, let last = request.last, ".!?".contains(last) {
                plan = try? await Reflection.planAppCommand(model:"",request:String(request.dropLast()),commands:catalog)
            }
            guard plan?["id"] == id else { return false }
            switch name {
            case "run_command": return plan?["action"] == "run" && ChatToolRouter.allowsMutation(tool:"commands",request:question,catalog:catalog)
            case "set_shortcut": return plan?["action"] == "setShortcut" && args["binding"] as? String == plan?["binding"]
            case "reset_shortcut": return plan?["action"] == "resetShortcut"
            default: return plan?["action"] == "clearShortcut"
            }
        default: return true
        }
    }

    private func performAgentTool(_ name: String, args: [String:Any], journal: String, turn: ChatToolTurn?,
                                  authorized: @escaping ()->Bool, reply: @escaping (LocalAgentServer.Reply)->Void) {
        guard authorized(), vault.accessible, let editor = web, library.activeID == journal, !loadingJournal, !importBusy, !backupBusy,
              window.attachedSheet == nil, NSApp.modalWindow == nil else {
            reply(LocalAgentServer.failure("unavailable","Unlock Virtue and finish any open dialog.")); return
        }
        func current() -> Bool { authorized() && vault.accessible && self.web === editor && !loadingJournal && library.activeID == journal }
        let bindings: [String:Any] = ["expected":journal,"call":turn?.call ?? "","request":turn?.request ?? "",
                                      "question":turn?.question ?? "","draftTarget":turn?.draftTarget ?? "","tool":name,"args":args]
        Task { @MainActor in
            if let turn, !(await permitsChatTool(name,args:args,turn:turn)) {
                reply(LocalAgentServer.failure("not_requested","This change was not requested for that target.")); return
            }
            guard current() else { reply(LocalAgentServer.failure("unavailable","The tool request ended.")); return }
            do {
                // This same live catalog controls arguments from both the socket and chat.
                let script = "return window.dispatchVirtueTool(tool,args,expected,request,call,question,draftTarget);"
                guard let dispatch = try await agentScriptResult(script,arguments:bindings,editor:editor) as? [String:Any] else {
                    throw JournalVault.Issue("The editor returned an invalid tool result.")
                }
                guard current() else { reply(LocalAgentServer.failure("unavailable","The tool request ended.")); return }
                if dispatch["native"] as? Bool == true {
                    performNativeAgentTool(name,args:args,journal:journal,editor:editor,chatID:turn.flatMap { UUID(uuidString:$0.request) },current:current,reply:reply)
                } else if let result = dispatch["result"] {
                    let edited = ["append_to_entry","replace_text","link_list_passages"].contains(name)
                    if edited { editorAutosave.finish() }
                    if edited && lastSaveFailed {
                        reply(LocalAgentServer.failure("save_failed","The edit is in the editor, but saving failed."))
                    } else { reply(LocalAgentServer.success(result)) }
                } else { throw JournalVault.Issue("The tool returned no result.") }
            } catch {
                let reason = (error as NSError).userInfo["WKJavaScriptExceptionMessage"] as? String ?? error.localizedDescription
                reply(LocalAgentServer.failure("tool_failed",reason))
            }
        }
    }

    private func performNativeAgentTool(_ name: String, args: [String:Any], journal: String, editor: WKWebView, chatID: UUID?,
                                        current: @escaping ()->Bool,reply: @escaping (LocalAgentServer.Reply)->Void) {
        do {
            switch name {
            case "run_js":
                let folder = Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers")
                guard let request = chatID, let code = args["code"] as? String else {
                    reply(LocalAgentServer.failure("unavailable","Use a local chat in Virtue.")); return
                }
                // Reuse review cancellation on Stop, journal switch, locking and quit.
                attachmentReviews[request] = Task { @MainActor in
                    defer { attachmentReviews.removeValue(forKey:request) }
                    do {
                        guard current(), !Task.isCancelled else { throw CancellationError() }
                        let raw = try await agentScriptResult("return window.chatSandboxEntries(request,args);",
                            arguments:["request":request.uuidString.lowercased(),"args":args],editor:editor)
                        guard current(), !Task.isCancelled, let entries = raw as? [[String:Any]] else {
                            throw CancellationError()
                        }
                        let count = entries.count
                        let data = try await JournalSandbox.run(code:code,entries:entries,
                            executable:folder.appendingPathComponent("virtue-sandbox"))
                        guard current(), !Task.isCancelled else { throw CancellationError() }
                        let output = try JSONSerialization.jsonObject(with:data) as? [String:Any]
                        guard let value = output?["result"] else {
                            reply(LocalAgentServer.failure("calculation",output?["error"] as? String ?? "Calculation failed.")); return
                        }
                        reply(LocalAgentServer.success(["result":value,"entriesAnalyzed":count]))
                    } catch {
                        let reason = (error as? JournalSandbox.Failure)?.localizedDescription ??
                            (error as NSError).userInfo["WKJavaScriptExceptionMessage"] as? String ?? "Calculation stopped."
                        reply(LocalAgentServer.failure("calculation",reason))
                    }
                }
            case "review_attachments", "review_journal", "read_entries":
                let journalReview = name != "review_attachments"
                guard let question = args["question"] as? String, !question.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty,
                      question.utf8.count <= 16_384 else { throw JournalVault.Issue("Supply a question of up to 16 KiB.") }
                let request = chatID ?? UUID()
                attachmentReviews[request] = Task { @MainActor in
                    defer { attachmentReviews.removeValue(forKey:request) }
                    do {
                        guard current(), !Task.isCancelled else { throw CancellationError() }
                        let script: String
                        switch name {
                        case "read_entries": script = "return window.chatReviewJournal(request,args);"
                        case "review_journal": script = "return window.chatReviewJournal(request);"
                        default: script = "return window.chatReviewAttachments(request);"
                        }
                        let snapshot = try await agentScriptResult(script,
                            arguments:["request":chatID?.uuidString.lowercased() ?? "","args":args],editor:editor)
                        guard current(), !Task.isCancelled else { throw CancellationError() }
                        guard let snapshot = snapshot as? [String:Any], let scope = snapshot["scope"] as? String,
                              let selectedModel = snapshot["model"] as? String,
                              let rows = snapshot["sources"] as? [[String:String]] else {
                            throw JournalVault.Issue(journalReview ? "Could not read the journal." : "There is no attached writing to review.")
                        }
                        var result: [String:Any] = journalReview ? ["entriesReviewed":rows.count] : [:]
                        func finish(_ answer: String) {
                            result[journalReview ? "answer" : "review"] = answer
                            reply(LocalAgentServer.success(result))
                        }
                        if journalReview {
                            guard scope == "journal" else { throw JournalVault.Issue("Could not read the journal.") }
                            let total = snapshot["total"] as? Int
                            if name == "read_entries" {
                                guard let total, total >= 0,
                                      let offset = snapshot["offset"] as? Int, offset >= 0, offset == (args["offset"] as? Int ?? 0),
                                      let order = snapshot["order"] as? String, order == (args["order"] as? String ?? "newest"),
                                      let count = args["count"] as? Int, count > 0, rows.count == min(count,max(0,total-offset)) else {
                                    throw JournalVault.Issue("Could not read the requested range of entries.")
                                }
                                result["total"] = total
                                result["offset"] = offset
                                result["order"] = order
                            }
                            if rows.isEmpty {
                                finish((total ?? 0) > 0 ? "There are no entries at this offset." : "The journal is empty.")
                                return
                            }
                        }
                        let excerpts = snapshot["chatExcerpts"] as? [[String:String]] ?? []
                        guard ["chat","passages","entry","journal","related"].contains(scope),
                              !rows.isEmpty || !excerpts.isEmpty else { throw JournalVault.Issue("There is no attached writing to review.") }
                        let sources = try rows.map { row -> Reflection.Source in
                            guard let id = row["entryId"], let title = row["title"], let date = row["date"],
                                  let text = row["text"] else { throw JournalVault.Issue("An attached passage could not be read.") }
                            return Reflection.Source(entryId:id,title:title,date:date,text:text)
                        }
                        if journalReview && sources.allSatisfy({ ($0.title + $0.text).trimmingCharacters(in:.whitespacesAndNewlines).isEmpty }) {
                            finish("The entries contain no written text.")
                            return
                        }
                        // An external agent can review a selection before the chat picker has ever opened.
                        // Whole-document batching stays local. The calling model receives the tool result.
                        let needsLocal = selectedModel.isEmpty && chatID == nil ||
                            selectedModel.hasPrefix("opencode:") && !selectedModel.hasPrefix(Reflection.lmStudioPrefix)
                        let model = needsLocal ? await Reflection.models().first ?? "" : selectedModel
                        guard !model.isEmpty else { throw JournalVault.Issue("Choose an available local model to review the writing.") }
                        guard current(), !Task.isCancelled else { throw CancellationError() }
                        let review = try await Reflection.reply(model:model,sources:sources,scope:scope,
                            turns:[["role":"user","content":question]],chatExcerpts:excerpts,progress:{ progress in
                                if journalReview, let chatID, current(), !Task.isCancelled {
                                    self.sendToPage("window.chatJournalReviewProgress(id,progress)",
                                                    ["id":chatID.uuidString.lowercased(),"progress":progress])
                                }
                            })
                        guard current(), !Task.isCancelled else { throw CancellationError() }
                        finish(review)
                    } catch {
                        let message = (error as NSError).userInfo["WKJavaScriptExceptionMessage"] as? String ?? error.localizedDescription
                        reply(LocalAgentServer.failure("tool_failed",message))
                    }
                }
            case "find_related":
                guard Set(args.keys).isSubset(of:["entryId","question","limit"]),
                      let anchor = args["entryId"] as? String, !anchor.isEmpty, anchor.utf8.count <= 1024,
                      let question = args["question"] as? String, !question.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty,
                      question.utf8.count <= 16_384 else { throw JournalVault.Issue("Supply an entry ID and a question of up to 16 KiB.") }
                let limit: Int
                if let raw = args["limit"] {
                    guard let number = raw as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
                          let n = number as? Int, (1...12).contains(n) else { throw JournalVault.Issue("Supply a result limit from 1 to 12.") }
                    limit = n
                } else { limit = 6 }
                let script = """
                if (journalId !== expected || journalChangePending || emptyJournalDraft || !entries.some(e => e.id === anchor))
                    throw Error('That entry is unavailable in the current journal.');
                return chatSourcesFor('related', anchor).map(({entryId,title,date,text}) => ({entryId,title,date,text}));
                """
                Task { @MainActor in
                    do {
                        guard current() else { reply(LocalAgentServer.failure("unavailable","The journal changed.")); return }
                        guard let rows = try await agentScriptResult(script,arguments:["expected":journal,"anchor":anchor],editor:editor) as? [[String:String]] else {
                            throw JournalVault.Issue("The journal could not be read.")
                        }
                        guard current() else { reply(LocalAgentServer.failure("unavailable","The journal changed.")); return }
                        let request = chatID ?? UUID()
                        let rank = Task.detached(priority:.userInitiated) {
                            let sources = try rows.map { row -> Reflection.Source in
                                guard let id = row["entryId"], let title = row["title"], let date = row["date"], let text = row["text"] else {
                                    throw JournalVault.Issue("An entry could not be read.")
                                }
                                return Reflection.Source(entryId:id,title:title,date:date,text:text)
                            }
                            return try JournalSearch.find(in:sources,anchorID:anchor,question:question,limit:limit).map { hit in
                                ["entryId":hit.entryId,"title":String(hit.title.unicodeScalars.prefix(512)),
                                 "date":String(hit.date.unicodeScalars.prefix(32)),"excerpt":String(hit.text.unicodeScalars.prefix(2048))]
                            }
                        }
                        localRelatedSearches[request] = rank
                        defer { localRelatedSearches.removeValue(forKey:request) }
                        let matches = try await rank.value
                        guard current() else { reply(LocalAgentServer.failure("unavailable","The journal changed.")); return }
                        reply(LocalAgentServer.success(["journalId":journal,"entryId":anchor,"matches":matches]))
                    } catch {
                        guard current() else { reply(LocalAgentServer.failure("unavailable","The journal changed.")); return }
                        let reason = (error as NSError).userInfo["WKJavaScriptExceptionMessage"] as? String ?? error.localizedDescription
                        reply(LocalAgentServer.failure("tool_failed",reason))
                    }
                }
            case "list_models":
                Task { @MainActor in
                    let models = await Reflection.models()
                    reply(current() ? LocalAgentServer.success(models) : LocalAgentServer.failure("unavailable","The journal changed."))
                }
            case "list_chats": reply(LocalAgentServer.success(try library.conversations(in:journal)))
            case "search_chats":
                guard let query = args["query"] as? String, !query.isEmpty else { throw JournalVault.Issue("Supply a search query.") }
                let store = library!
                Task { @MainActor in
                    do {
                        let hits = try await store.searchSavedChats(in:journal,question:query,excluding:nil)
                        reply(current() ? LocalAgentServer.success(hits) : LocalAgentServer.failure("unavailable","The journal changed."))
                    } catch { reply(LocalAgentServer.failure("tool_failed",error.localizedDescription)) }
                }
            case "read_chat":
                guard let id = args["id"] as? String else { throw JournalVault.Issue("Supply a saved chat ID.") }
                let record = try library.conversation(in:journal,id:id)
                let rows = record["messages"] as? [[String:Any]] ?? []
                let offset = min(rows.count,max(0,args["offset"] as? Int ?? 0))
                let end = min(rows.count,offset + min(100,max(1,args["limit"] as? Int ?? 20)))
                let page = rows[offset..<end].map { message in
                    message.filter { ["role","text","tools","audit","toolActivity"].contains($0.key) }
                }
                reply(LocalAgentServer.success(["id":id,"title":record["title"] ?? "", "messages":page,"total":rows.count]))
            case "set_shortcut","reset_shortcut","clear_shortcut":
                guard let id = args["id"] as? String, let row = shortcuts.catalog.first(where:{ $0["id"] == id }) else {
                    throw JournalVault.Issue("Unknown shortcut.")
                }
                let binding: String
                if name == "reset_shortcut" { binding = row["binding"] ?? "" }
                else if name == "clear_shortcut" { binding = "" }
                else if let requested = args["binding"] as? String, !requested.isEmpty { binding = requested }
                else { throw JournalVault.Issue("Supply the new keyboard shortcut.") }
                if let error = shortcuts.assign(binding:binding,to:id) { throw JournalVault.Issue(error) }
                sendToPage("setShortcutOverrides(overrides)",["overrides":shortcuts.overrides])
                reply(LocalAgentServer.success(["id":id,"binding":binding]))
            default: throw JournalVault.Issue("Unknown native tool.")
            }
        } catch { reply(LocalAgentServer.failure("tool_failed",error.localizedDescription)) }
    }
}
