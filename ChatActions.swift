import AppKit
import WebKit
import VirtueAgentKit

/// Each SDK turn owns its WebKit grants and mutation receipts. They expire with its editor and journal.
@MainActor
final class JournalToolBridge {
    weak var app: App?
    weak var editor: WKWebView?
    let request: String
    let journal: String
    var previousAssistant: String?
    private var completedAppend: Data?
    // Bound to this turn after native provider validation, independent of the picker.
    var allowsSandbox = false
    private var executing = false
    private var mutations: [Data:Data] = [:]
    private static let writeTools: Set<String> = [
        "run_command","set_setting","link_list_passages","append_to_entry","replace_text","set_shortcut","clear_shortcut","reset_shortcut"
    ]

    init(app: App, editor: WKWebView, request: String, journal: String) {
        self.app = app
        self.editor = editor
        self.request = request
        self.journal = journal
    }

    var current: Bool {
        guard let app, let editor else { return false }
        return !Task.isCancelled && app.reflectionTask?.isCancelled == false && app.reflectionRequestID == request &&
            app.web === editor && vault.accessible && !app.loadingJournal && app.library.activeID == journal
    }

    func execute(_ name: String, arguments: Data) async throws -> Data {
        guard current, let app, let editor else { throw CancellationError() }
        guard let args = try JSONSerialization.jsonObject(with:arguments) as? [String:Any] else {
            return try JSONSerialization.data(withJSONObject:["error":"Expected an object of tool arguments."])
        }
        if name == "run_js", !allowsSandbox {
            return Data(#"{"error":"Use a local model to run calculations."}"#.utf8)
        }
        let mutation = Self.writeTools.contains(name)
            ? try JSONSerialization.data(withJSONObject:[name,args],options:.sortedKeys) : nil
        if name == "append_to_entry", let completedAppend { return completedAppend }
        if let mutation, let earlier = mutations[mutation] { return earlier }
        guard !executing else {
            return try JSONSerialization.data(withJSONObject:["error":"Another journal tool is running."])
        }
        executing = true
        app.chatAgentAuthorizedCall = (name,args,previousAssistant)
        defer {
            executing = false
            if app.reflectionRequestID == request { app.chatAgentAuthorizedCall = nil }
        }
        let result: Data
        do {
            let value = try await app.agentScriptResult("return await window.runSDKJournalTool(request,name,args);",
                arguments:["request":request,"name":name,"args":args],editor:editor)
            guard current else { throw CancellationError() }
            if let json = value as? String {
                let encoded = Data(json.utf8)
                _ = try JSONSerialization.jsonObject(with:encoded,options:.fragmentsAllowed)
                result = encoded
            } else {
                result = try JSONSerialization.data(withJSONObject:value,options:.fragmentsAllowed)
            }
        } catch {
            guard current else { throw CancellationError() }
            let error = error as NSError
            guard error.domain == WKError.errorDomain, error.code == WKError.javaScriptExceptionOccurred.rawValue,
                  let message = error.userInfo["WKJavaScriptExceptionMessage"] as? String else { throw error }
            result = try JSONSerialization.data(withJSONObject:["error":String(message.prefix(1000))])
        }
        if name == "append_to_entry", let value = try? JSONSerialization.jsonObject(with:result) as? [String:Any],
           value["changed"] as? Bool == true,
           ChatToolRouter.draftFollowUpTarget(request:app.chatAgentQuestion ?? "", previousAssistant:previousAssistant) != nil {
            completedAppend = result
        }
        if let mutation { mutations[mutation] = result }
        return result
    }

    func stream(_ text: String) {
        guard current else { return }
        app?.sendToPage("window.streamSDKJournalAnswer(id,text)",["id":request,"text":text])
    }
}

extension App {
    func startAgentTurn(_ data: [String:Any]) {
        guard vault.accessible, !loadingJournal, let editor = web,
              let journal = data["journalId"] as? String, library.activeID == journal,
              let id = data["id"] as? String, UUID(uuidString:id) != nil, reflectionRequestID != id,
              let question = data["question"] as? String, !question.isEmpty,
              let model = data["model"] as? String, !model.isEmpty,
              let tools = data["tools"] as? [[String:Any]], !tools.isEmpty,
              let toolsJSON = try? JSONSerialization.data(withJSONObject:tools) else { return }
        if let previous = reflectionRequestID.flatMap(UUID.init(uuidString:)) {
            attachmentReviews.removeValue(forKey:previous)?.cancel()
            localRelatedSearches.removeValue(forKey:previous)?.cancel()
        }
        reflectionTask?.cancel()
        reflectionRequestID = id
        chatAgentQuestion = question
        chatAgentAuthorizedCall = nil
        let bridge = JournalToolBridge(app:self,editor:editor,request:id,journal:journal)
        let history = (data["turns"] as? [[String:String]] ?? []).compactMap { row -> JournalAgent.Turn? in
            guard let role = row["role"], ["assistant","user"].contains(role), let text = row["content"] else { return nil }
            return JournalAgent.Turn(role:role,content:text)
        }
        if let last = (data["turns"] as? [[String:String]])?.last, last["role"] == "assistant" {
            bridge.previousAssistant = last["content"]
        }
        let context = data["context"] as? String ?? ""
        reflectionTask = Task { @MainActor in
            let decision: [String:String]
            do {
                let answer = try await runAgentTurn(bridge:bridge, model:model, toolsJSON:toolsJSON,
                                                    question:question, history:history, context:context)
                decision = ["answer":answer]
            } catch {
                decision = ["error":error.localizedDescription]
            }
            guard bridge.current else { return }
            sendToPage("window.finishSDKJournalTurn(id,decision)",["id":id,"decision":decision])
            reflectionRequestID = nil
            chatAgentQuestion = nil
            chatAgentAuthorizedCall = nil
            reflectionTask = nil
        }
    }

    private func runAgentTurn(bridge: JournalToolBridge, model: String, toolsJSON: Data, question: String,
                              history: [JournalAgent.Turn], context: String) async throws -> String {
        guard bridge.current else { throw CancellationError() }
        let execute: JournalAgent.Execute = { name,args in try await bridge.execute(name,arguments:args) }
        let stream: JournalAgent.TextUpdate = { text in await bridge.stream(text) }
        func resolvedContext() async throws -> String {
            if ChatToolRouter.draftFollowUpTarget(request:question,previousAssistant:bridge.previousAssistant) != nil,
               var state = try? JSONSerialization.jsonObject(with:Data(context.utf8)) as? [String:Any],
               state["writingTarget"] != nil, state["writingTargetAmbiguous"] == nil {
                state["requestedDraft"] = true
                return String(decoding:try JSONSerialization.data(withJSONObject:state),as:UTF8.self)
            }
            guard let action = ChatToolRouter.directSettingTool(question) else { return context }
            let arguments = try JSONSerialization.data(withJSONObject:action.args)
            let data = try await bridge.execute(action.name,arguments:arguments)
            guard bridge.current else { throw CancellationError() }
            let receipt = try JSONSerialization.jsonObject(with:data)
            let state:[String:Any] = ["scope":"chat", "settingToolResult":receipt]
            return String(decoding:try JSONSerialization.data(withJSONObject:state),as:UTF8.self)
        }
        // Apple's on-device model is available through FoundationModels only.
        if model == JournalAgent.appleModel {
            bridge.allowsSandbox = true
            return try await JournalAgent.run(model:model,toolsJSON:toolsJSON,message:question,history:history,
                                              context:try await resolvedContext(),execute:execute,onText:stream)
        }
        let window: Int, description: String
        var auth: Data?
        if model.hasPrefix("opencode:") {
            guard isOpenCodeModelAuthorized(model) else {
                throw JournalVault.Issue("Connect this provider before sending it any journal content.")
            }
            if model.hasPrefix("opencode:lmstudio/") {
                guard let loaded = await Reflection.lmStudioModels()[model] else { throw OpenCodeHost.Failure("model") }
                window = loaded
                description = "LM Studio reports a loaded context window of \(loaded) tokens."
            } else {
                let credentials = try openCodePicker.credentials(for:model)
                auth = try JSONSerialization.data(withJSONObject:credentials)
                window = 32768 // optional history budget only
                description = "The model provider manages the active context window."
            }
        } else {
            // Check the actual local installation again at send time. An
            // Ollama name alone doesn't tell us whether inference is remote.
            (window,description) = try await JournalAgent.localWindow(for:model)
        }
        guard bridge.current else { throw CancellationError() }
        guard let resources = Bundle.main.resourceURL else { throw OpenCodeHost.Failure("launch") }
        bridge.allowsSandbox = auth == nil
        return try await OpenCodeHost(resources:resources).run(root:root,model:model,window:window,
            description:description,auth:auth,toolsJSON:toolsJSON,message:question,history:history,
            context:try await resolvedContext(),execute:execute,onText:stream)
    }
}
