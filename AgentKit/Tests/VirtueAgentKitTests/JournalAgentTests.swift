import Foundation
import HTTPTypes
import HTTPTypesFoundation
import Testing
import AnyLanguageModel
@testable import VirtueAgentKit

private actor Recorder {
    var calls = 0
    func run(_ name: String, _ arguments: Data) async throws -> Data {
        calls += 1
        try await Task.sleep(for:.milliseconds(15))
        return Data(#"{"saved":true}"#.utf8)
    }
}

private func tool(_ runtime: ToolRuntime) throws -> JournalTool {
    let json = #"{"name":"fixture","description":"A synthetic change","parameters":{"type":"object","additionalProperties":false,"properties":{"value":{"type":"integer","minimum":0,"maximum":10},"mode":{"type":"string","enum":["one","two"]}},"required":["value"]}}"#
    let definition = try JSONDecoder().decode(JournalTool.Definition.self,from:Data(json.utf8))
    return try JournalTool(definition:definition,runtime:runtime)
}

@Test func validatesAndDeduplicatesConcurrentCalls() async throws {
    let recorder = Recorder()
    let runtime = ToolRuntime(execute:recorder.run)
    let fixture = try tool(runtime)
    let invalid = try await runtime.call(tool:fixture,raw:Data(#"{"value":false}"#.utf8))
    #expect(invalid.contains("error"))
    #expect(await recorder.calls == 0)
    async let first = runtime.call(tool:fixture,raw:Data(#"{"value":2,"mode":"one"}"#.utf8))
    async let second = runtime.call(tool:fixture,raw:Data(#"{"mode":"one","value":2}"#.utf8))
    let replies = try await [first,second]
    #expect(replies == [#"{"saved":true}"#,#"{"saved":true}"#])
    #expect(await recorder.calls == 1)
    let outOfRange = try await runtime.call(tool:fixture,raw:Data(#"{"value":12}"#.utf8))
    #expect(outOfRange.contains("error"))
    #expect(await recorder.calls == 1)
}

@Test func continuesDistinctCallsUntilCancelled() async throws {
    let recorder = Recorder()
    let runtime = ToolRuntime(execute:recorder.run)
    let fixture = try tool(runtime)
    for value in 0...10 { _ = try await runtime.call(tool:fixture,raw:Data("{\"value\":\(value)}".utf8)) }
    #expect(await recorder.calls == 11)
    await runtime.stop()
    await #expect(throws:CancellationError.self) { try await runtime.call(tool:fixture,raw:Data(#"{"value":0}"#.utf8)) }
}

@Test func cancellationInterruptsAnActiveToolAndDiscardsItsReceipts() async throws {
    let entered = AsyncStream<Void>.makeStream()
    let runtime = ToolRuntime { _,_ in
        entered.continuation.yield(())
        try await Task.sleep(for:.seconds(30))
        return Data(#"{"changed":true}"#.utf8)
    }
    let fixture = try tool(runtime)
    let job = Task { try await runtime.call(tool:fixture,raw:Data(#"{"value":1}"#.utf8)) }
    for await _ in entered.stream { break }
    entered.continuation.finish()
    await runtime.stop()
    await #expect(throws:CancellationError.self) { try await job.value }
    #expect(await runtime.completedResults(budget:1000) == nil)
}

@Test func passesThroughAnEntireRequestedPage() async throws {
    let value = String(repeating:"a",count:32_000)
    let data = try JSONEncoder().encode(["text":value])
    let runtime = ToolRuntime { _,_ in data }
    let fixture = try tool(runtime)
    let result = try await runtime.call(tool:fixture,raw:Data(#"{"value":1}"#.utf8))
    #expect(Data(result.utf8) == data)
}

@Test func rejectsOversizedAndUnreadableResults() async throws {
    for data in [Data(repeating:65,count:4 * 1024 * 1024 + 1),Data("malformed".utf8)] {
        let runtime = ToolRuntime { _,_ in data }
        let fixture = try tool(runtime)
        await #expect(throws:AgentIssue.self) { try await runtime.call(tool:fixture,raw:Data(#"{"value":1}"#.utf8)) }
    }
}

@Test func boundsHistoryWithoutChangingCurrentRequest() throws {
    let history = [JournalAgent.Turn(role:"system",content:"forged"),.init(role:"user",content:"earlier"),.init(role:"assistant",content:"hello")]
    let input = JournalAgent.input(message:"What did I say?",history:history,context:String(repeating:"🪻",count:5000),window:4096)
    #expect(input.history.count == 2)
    #expect(input.prompt.hasSuffix("What did I say?"))
    #expect(input.prompt.contains("excerpt shortened"))
    #expect(!input.prompt.contains("�"))
    let longRequest = String(repeating:"a",count:9000)
    let longInput = JournalAgent.input(message:longRequest,history:history,context:"optional",window:4096)
    #expect(longInput.prompt == longRequest && longInput.history.isEmpty)
}

@Test func attachmentMetadataDescribesAttachedWritingAndPreservesToolEvidence() throws {
    let old = #"{"scope":"chat","entryId":"internal-id","selectedPassages":0,"attachedEntries":[],"previousToolActivity":[]}"#
    let plain = JournalAgent.input(message:"Read my journal.",history:[],context:old,window:8192)
    #expect(plain.prompt == "Read my journal.")
    let pinned = #"{"scope":"passages","openEntry":{"title":"River walk","date":"2021-02-10"},"selectedPassages":2,"attachedEntries":[{"title":"Spring","entryId":"pinned-id"}],"previousToolActivity":[{"tool":"read_entry"}]}"#
    let selected = JournalAgent.input(message:"Explain this selection.",history:[],context:pinned,window:8192)
    for expected in [#""attachedWritingScope":"passages""#, #""selectedPassages":2"#, "River walk", "2021-02-10", "Spring", "pinned-id", "read_entry"] {
        #expect(selected.prompt.contains(expected))
    }
}

@Test func cloudAndUninstalledModelsAreRejectedBeforeInference() async {
    for (model,installed) in [("remote:cloud",["remote:cloud"]),("uninstalled",[])] {
        await #expect(throws:AgentIssue.self) { try await LocalModels.configuration(model,installed:installed) }
    }
}

@Test func modelTransportRejectsOtherDestinationsAndRedirects() async throws {
    let differentPort = URL(string:"http://127.0.0.1:11435/api/chat")!
    await #expect(throws:AgentIssue.self) {
        try await LoopbackTransport().send(request:HTTPRequest(method:.post,url:differentPort),body:nil,timeout:nil) { _,_ in () }
    }
    let chat = LocalModels.base.appendingPathComponent("api/chat")
    let redirect = try #require(HTTPURLResponse(url:chat,statusCode:307,httpVersion:"HTTP/1.1",headerFields:["Location":differentPort.absoluteString]))
    let original = LocalModels.session.dataTask(with:chat)
    defer { original.cancel() }
    let nextRequest = await withCheckedContinuation { continuation in
        NoRedirect().urlSession(LocalModels.session,task:original,willPerformHTTPRedirection:redirect,newRequest:URLRequest(url:differentPort)) {
            continuation.resume(returning:$0)
        }
    }
    #expect(nextRequest == nil)
    #expect(LocalModels.session.configuration.urlCache == nil)
    #expect(LocalModels.session.configuration.urlCredentialStorage == nil)
}

// Exercise the SDK's complete Ollama loop with scripted local responses.
private struct ScriptedToolTransport: HTTPTransport {
    enum Scenario { case pages, repeated, emptyPages, fullContext, missingTool }
    let scenario: Scenario

    func send<Return>(request: HTTPRequest, body: Data?, timeout: Duration?,
                      responseHandler: (HTTPResponse,HTTPResponseBody) async throws -> Return) async throws -> Return {
        let requestData = try #require(body)
        let json = try #require(JSONSerialization.jsonObject(with:requestData) as? [String:Any])
        let messages = try #require(json["messages"] as? [[String:Any]])
        let instructions = try #require(messages.first(where:{ $0["role"] as? String == "system" })?["content"] as? String)
        #expect(instructions.contains("3712 tokens"))
        let reply: String
        if (json["tools"] as? [[String:Any]])?.isEmpty == false {
            let previous = messages.filter { $0["role"] as? String == "tool" }.count
            try #require(previous < 13)
            if scenario == .fullContext && previous > 0 {
                throw LanguageModelSession.GenerationError.exceededContextWindowSize(.init(debugDescription:"Fixture"))
            }
            if scenario == .pages && previous == 11 {
                reply = #"{"model":"fixture","created_at":"2026-01-01T00:01:00.000Z","message":{"role":"assistant","content":"I read all 11 pages."},"done":true}"#
            } else {
                let page = scenario == .pages || scenario == .emptyPages ? previous : 1
                let tool = scenario == .missingTool ? "unavailable" : "fixture"
                reply = #"{"model":"fixture","created_at":"2026-01-01T00:00:00.000Z","message":{"role":"assistant","content":"","tool_calls":[{"function":{"name":"\#(tool)","arguments":{"offset":\#(page)}}}]},"done":true}"#
            }
        } else {
            let evidence = try #require(messages.last?["content"] as? String)
            #expect(evidence.contains("How many?") && evidence.contains(#""total":37"#))
            reply = #"{"model":"fixture","created_at":"2026-01-01T00:01:00.000Z","message":{"role":"assistant","content":"I counted 37."},"done":true}"#
        }
        let chunks = AsyncStream<Data> { $0.yield(Data((reply+"\n").utf8)); $0.finish() }
        return try await responseHandler(HTTPResponse(status:.ok),HTTPResponseBody(chunks))
    }
}

private func scriptedTurn(_ scenario: ScriptedToolTransport.Scenario, recorder: Recorder, stream: Bool = false) async throws -> String {
    var options = GenerationOptions()
    options.maximumToolRounds = .max
    let provider = OllamaLanguageModel(model:"fixture",transport:ScriptedToolTransport(scenario:scenario))
    let config = LocalModels.Configuration(provider:provider,window:3712,options:options)
    let catalog = #"[{"name":"fixture","description":"Read a synthetic page.","parameters":{"type":"object","additionalProperties":false,"properties":{"offset":{"type":"integer"}},"required":["offset"]}}]"#
    let update: JournalAgent.TextUpdate? = stream ? { @Sendable _ in } : nil
    return try await JournalAgent.run(config:config,toolsJSON:Data(catalog.utf8),message:"How many?",history:[],context:"",execute:{ name,args in
        _ = try await recorder.run(name,args)
        let page = try JSONDecoder().decode([String:Int].self,from:args)["offset"]!
        if scenario == .emptyPages { return Data(#"{"total":37,"nextOffset":null,"items":[]}"#.utf8) }
        return Data(#"{"total":37,"page":\#(page)}"#.utf8)
    },onText:update)
}

@Test func sdkCompletesElevenDistinctToolRounds() async throws {
    let recorder = Recorder()
    #expect(try await scriptedTurn(.pages,recorder:recorder,stream:true) == "I read all 11 pages.")
    #expect(await recorder.calls == 11)
}

@Test func sdkReportsPartialEvidenceWhenToolCallsRepeatOrContextFills() async throws {
    for scenario in [ScriptedToolTransport.Scenario.repeated, .emptyPages, .fullContext] {
        let recorder = Recorder()
        let answer = try await scriptedTurn(scenario,recorder:recorder)
        #expect(answer.contains(scenario == .fullContext ? "context window" : "no new evidence"))
        #expect(answer.hasSuffix("I counted 37."))
        let calls = await recorder.calls
        #expect(scenario == .emptyPages ? calls == 4 : calls == 1)
    }
}

@Test func sdkStopsUnavailableToolsWithoutClaimingResults() async throws {
    let recorder = Recorder()
    await #expect(throws:AgentIssue.self) { try await scriptedTurn(.missingTool,recorder:recorder) }
    #expect(await recorder.calls == 0)
}

@Test func openEntryQuestionsReadWritingBeforeInference() async throws {
    let catalog = Data(#"[{"name":"read_entry","description":"Read current","parameters":{"type":"object","properties":{"limit":{"type":"integer","minimum":1}},"required":[],"additionalProperties":false}}]"#.utf8)
    let tools = try JournalAgent.ToolSet(toolsJSON:catalog) { name,args in
        #expect(name=="read_entry")
        let arguments = try JSONSerialization.jsonObject(with:args) as? [String:Int]
        #expect(arguments==["limit":8192])
        return Data(#"{"id":"private-key","blocks":[{"text":"The compass pointed west."}],"nextOffset":null}"#.utf8)
    }
    let metadata = #"{"scope":"chat","openEntry":{"title":"Voyage","date":"2026-01-03"}}"#
    let offer = JournalAgent.Turn(role:"assistant",content:"1. Read the entry titled Voyage from 2026-01-03?\n2. Search for other entries?")
    for question in ["what stands out in this entry","How do you interpret my current entry?", "1"] {
        let result = try await JournalAgent.contextForTurn(message:question,history:[offer],context:metadata,window:8192,tools:tools)
        #expect(result.contains("compass pointed west"))
        #expect(!result.contains("private-key"))
    }
    for question in ["Hey","Turn on WPM", "Don't read this entry","What is the title only of this entry?", "2"] {
        let result = try await JournalAgent.contextForTurn(message:question,history:[offer],context:metadata,window:8192,tools:tools)
        #expect(result==metadata)
    }
    let pinned = metadata.replacingOccurrences(of:"chat",with:"passages")
    let result = try await JournalAgent.contextForTurn(message:"Look at this entry",history:[],context:pinned,window:8192,tools:tools)
    #expect(result==pinned)
    await tools.stop()
}

@Test func affirmativeReadsOnlyPreviousConversationEntries() async throws {
    let catalog = Data(#"[{"name":"read_entry","description":"Read source","parameters":{"type":"object","properties":{"entryId":{"type":"string"},"limit":{"type":"integer"}},"required":["entryId","limit"],"additionalProperties":false}}]"#.utf8)
    let tools = try JournalAgent.ToolSet(toolsJSON:catalog) { name,args in
        let arguments = try JSONSerialization.jsonObject(with:args) as? [String:Any]
        let id = arguments?["entryId"] as? String ?? ""
        #expect(name == "read_entry" && ["private-a","private-b"].contains(id))
        let word = id == "private-a" ? "Fog" : "Sun"
        return try JSONSerialization.data(withJSONObject:["id":id,"blocks":[["text":String(repeating:word+"\n",count:300)]],"nextOffset":1200])
    }
    let offer = JournalAgent.Turn(role:"assistant",content:"Would you like me to compare the Lighthouse and Pier entries?")
    let context = #"{"scope":"chat","openEntry":{"title":"Unrelated"},"conversationEntries":[{"entryId":"private-a","title":"Lighthouse","date":"2026-01-03"},{"entryId":"private-b","title":"Pier","date":"2026-01-04"}]}"#
    for reply in ["Sure!", "yes, please", "go ahead"] {
        let result = try await JournalAgent.contextForTurn(message:reply,history:[offer],context:context,window:1024,tools:tools)
        let view = JournalAgent.conversation(message:reply,history:[offer],context:result,window:1024)
        #expect(!result.contains("private-") && !result.contains("Unrelated"))
        let state = try JSONSerialization.jsonObject(with:Data(view.context.utf8)) as? [String:Any]
        let reads = state?["conversationReads"] as? [[String:String]] ?? []
        #expect(reads.compactMap { $0["title"] } == ["Lighthouse","Pier"])
        #expect(reads.compactMap { $0["text"]?.prefix(3) } == ["Fog","Sun"])
        #expect(reads.allSatisfy { $0["text"]?.contains("excerpt shortened") == true })
    }
    let pinned = context.replacingOccurrences(of:#""scope":"chat""#,with:#""scope":"chat","attachedEntries":[{"title":"Pinned"}]"#)
    let selection = context.replacingOccurrences(of:#""scope":"chat""#,with:#""scope":"chat","selectedPassages":1"#)
    for (reply,state) in [("no",context),("sure, but don't read anything",context),("yes",pinned),("sure",selection)] {
        let result = try await JournalAgent.contextForTurn(message:reply,history:[offer],context:state,window:1024,tools:tools)
        #expect(!result.contains("conversationReads") && !result.contains("private-"))
    }
    await tools.stop()
}

@Test func numberedWritingFollowUpUsesResolvedDestinationAndPreviousReply() async throws {
    let catalog = Data(#"[{"name":"read_entry","description":"Read target","parameters":{"type":"object","properties":{"limit":{"type":"integer"}},"required":[],"additionalProperties":false}}]"#.utf8)
    let tools = try JournalAgent.ToolSet(toolsJSON:catalog) { name,args in
        #expect(name == "read_entry")
        let arguments = try JSONSerialization.jsonObject(with:args) as? [String:Int]
        #expect(arguments == ["limit":1024])
        return Data(#"{"id":"private-key","blocks":[{"text":"The fog lifted."}]}"#.utf8)
    }
    let question = "Can you do 3 for me as part of the Lighthouse entry from your prev msg"
    let offer = JournalAgent.Turn(role:"assistant",content:"1. Check the map.\n2. Find the photo.\n3. Draft a closing paragraph about the light.")
    let context = #"{"scope":"chat","openEntry":{"title":"Pier"},"writingTarget":{"title":"Lighthouse","date":"2026-01-03"},"previousToolActivity":["\#(String(repeating:"x",count:1400))"]}"#
    let result = try await JournalAgent.contextForTurn(message:question,history:[offer],context:context,window:1024,tools:tools)
    let input = JournalAgent.conversation(message:question,history:[offer],context:result,window:1024)
    #expect(input.history.last?.content == offer.content)
    #expect(input.context.contains("writingTarget") && input.context.contains("Lighthouse"))
    #expect(input.context.contains("The fog lifted.") && !input.context.contains("private-key"))
    #expect(input.context.utf8.count <= 1024)
    let ambiguous = #"{"scope":"chat","openEntry":{"title":"Pier"},"writingTargetAmbiguous":true}"#
    let unchanged = try await JournalAgent.contextForTurn(message:"Do 3 in this entry",history:[offer],context:ambiguous,window:1024,tools:tools)
    #expect(unchanged == ambiguous)
    await tools.stop()
}

@Test func readingSettingsAfterAChangeUsesFreshValues() async throws {
    let defs = Data(#"[{"name":"get_settings","description":"Read","parameters":{"type":"object","properties":{},"required":[],"additionalProperties":false}},{"name":"set_setting","description":"Change","parameters":{"type":"object","properties":{},"required":[],"additionalProperties":false}}]"#.utf8)
    let recorder = Recorder()
    let tools = try JournalAgent.ToolSet(toolsJSON:defs) { name,args in try await recorder.run(name,args) }
    for tool in ["get_settings","set_setting","get_settings"] {
        _ = try await tools.call(tool,arguments:Data("{}".utf8))
    }
    #expect(await recorder.calls==3)
    await tools.stop()
}

@Test func listLinkingUsesTheBoundTargetAndVerifiedReceipt() async throws {
    let catalog=Data(#"[{"name":"link_list_passages","description":"Add links","parameters":{"type":"object","properties":{},"required":[],"additionalProperties":false}}]"#.utf8)
    let tools=try JournalAgent.ToolSet(toolsJSON:catalog) { name,args in
        #expect(name=="link_list_passages")
        #expect(String(decoding:args,as:UTF8.self)=="{}")
        return Data(#"{"changed":true,"count":10,"added":10}"#.utf8)
    }
    let result=try await JournalAgent.contextForTurn(message:"Add ten links",history:[],
        context:#"{"linkListRequested":true,"scope":"chat"}"#,window:8192,tools:tools)
    let state=try JSONSerialization.jsonObject(with:Data(result.utf8)) as? [String:[String:Any]]
    #expect(state?["linkResult"]?["added"] as? Int == 10)
    await tools.stop()
}
