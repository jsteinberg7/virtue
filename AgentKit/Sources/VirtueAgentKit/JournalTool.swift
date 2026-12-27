import AnyLanguageModel
import Foundation

struct JournalTool: Tool {
    struct Definition: Decodable {
        let name: String
        let description: String
        let parameters: Schema
    }

    struct Schema: Codable, Sendable {
        struct Field: Codable, Sendable {
            let type: String
            let description: String?
            let minimum, maximum: Int?
            let `enum`: [String]?
        }
        let type: String
        let additionalProperties: Bool
        let properties: [String:Field]
        let required: [String]

        func validate(_ arguments: Data) throws -> Data {
            guard arguments.count <= 64_000,
                  var object = try? JSONSerialization.jsonObject(with:arguments) as? [String:Any] else {
                throw AgentIssue("Return a JSON object containing the tool arguments.")
            }
            guard Set(object.keys).isSubset(of: Set(properties.keys)) else { throw AgentIssue("Use only properties listed in the tool schema.") }
            for key in required where object[key] == nil { throw AgentIssue("The required argument '\(key)' is missing.") }
            for (key,value) in object {
                if value is NSNull && !required.contains(key) { object.removeValue(forKey:key); continue }
                let field = properties[key]!
                let valid: Bool
                switch field.type {
                case "string": valid = (value as? String).map { field.enum?.contains($0) ?? true } ?? false
                case "boolean": valid = (value as? NSNumber).map { CFGetTypeID($0) == CFBooleanGetTypeID() } ?? false
                case "integer":
                    valid = (value as? NSNumber).map {
                        let n = $0.doubleValue
                        return CFGetTypeID($0) != CFBooleanGetTypeID() && n.isFinite && n.rounded() == n &&
                            abs(n) <= 9_007_199_254_740_991 && n >= (field.minimum.map(Double.init) ?? -.infinity) &&
                            n <= (field.maximum.map(Double.init) ?? .infinity)
                    } ?? false
                default: valid = false
                }
                guard valid else { throw AgentIssue("Check the type, range and permitted values for '\(key)'.") }
            }
            return try JSONSerialization.data(withJSONObject:object,options:[.sortedKeys,.withoutEscapingSlashes])
        }
    }

    let name: String
    let description: String
    let parameters: GenerationSchema
    let schema: Schema
    let runtime: ToolRuntime

    init(definition: Definition, runtime: ToolRuntime) throws {
        let schema = definition.parameters
        guard !definition.name.isEmpty, definition.name.utf8.count <= 80,
              schema.type == "object", !schema.additionalProperties, Set(schema.required).isSubset(of:Set(schema.properties.keys)),
              schema.properties.values.allSatisfy({ ["integer","string","boolean"].contains($0.type) }) else {
            throw AgentIssue("Virtue supplied an unsupported tool schema.")
        }
        self.name = definition.name
        self.description = definition.description
        self.schema = schema
        self.parameters = try JSONDecoder().decode(GenerationSchema.self,from:JSONEncoder().encode(schema))
        self.runtime = runtime
    }

    func call(arguments: GeneratedContent) async throws -> String {
        try await runtime.call(tool:self, raw:Data(arguments.jsonString.utf8))
    }
}

actor ToolRuntime: ToolExecutionDelegate {
    typealias Execute = @Sendable (String,Data) async throws -> Data
    private let execute: Execute
    private var stopped = false
    private var successes = 0
    private var exhaustedPages = Set<Data>()
    private var previousSuccesses: Int?
    private var pendingCalls = 0
    private var stalledRounds = 0
    private(set) var stalled = false
    private var jobs: [String:Task<String,Error>] = [:]
    private var lastJob: Task<String,Error>?
    private var receipts: [(label:String,value:String)] = []

    init(execute: @escaping Execute) { self.execute = execute }

    func stop() {
        stopped = true
        for job in jobs.values { job.cancel() }
    }

    // The Apple provider reports parallel calls separately. Compare progress only
    // between completed rounds, so a batch of simultaneous reads counts together.
    func didGenerateToolCalls(_ calls: [Transcript.ToolCall], in session: LanguageModelSession) {
        if pendingCalls == 0 {
            stalledRounds = previousSuccesses == successes ? stalledRounds + 1 : 0
            previousSuccesses = successes
        }
        pendingCalls += calls.count
    }

    func toolCallDecision(for call: Transcript.ToolCall, in session: LanguageModelSession) -> ToolExecutionDecision {
        if stalledRounds >= 3 { stalled = true }
        return stopped || stalled ? .stop : .execute
    }

    func didExecuteToolCall(_ call: Transcript.ToolCall, output: Transcript.ToolOutput, in session: LanguageModelSession) {
        pendingCalls -= 1
    }

    func completedResults(budget: Int) -> String? {
        guard !stopped, !receipts.isEmpty, budget > 80 else { return nil }
        var remaining = budget - 64
        let share = max(256, remaining / receipts.count)
        var lines: [String] = []
        for receipt in receipts.reversed() {
            let prefix = receipt.label + " "
            let value = JournalAgent.excerpt(receipt.value,limit:min(share,remaining)-prefix.utf8.count)
            guard !value.isEmpty else { break }
            lines.append(prefix + value)
            remaining -= prefix.utf8.count + value.utf8.count + 1
        }
        guard !lines.isEmpty else { return nil }
        if lines.count < receipts.count { lines.append("Earlier tool results omitted: \(receipts.count - lines.count).") }
        return lines.reversed().joined(separator:"\n")
    }

    // A different offset beyond the end of the same result set yields no new evidence.
    private func madeProgress(tool: String, arguments: Data, result: Any) throws -> Bool {
        guard let page = result as? [String:Any], page["nextOffset"] is NSNull,
              ["items","matches","messages","blocks","findings"].contains(where:{ (page[$0] as? [Any])?.isEmpty == true }),
              var filters = try JSONSerialization.jsonObject(with:arguments) as? [String:Any] else { return true }
        filters.removeValue(forKey:"offset")
        filters.removeValue(forKey:"limit")
        let query = try JSONSerialization.data(withJSONObject:[tool,filters],options:.sortedKeys)
        return exhaustedPages.insert(query).inserted
    }

    func call(tool: JournalTool, raw: Data) async throws -> String {
        try Task.checkCancellation()
        guard !stopped else { throw CancellationError() }
        let arguments: Data
        do {
            arguments = try tool.schema.validate(raw)
        } catch let issue as AgentIssue {
            return String(decoding:try JSONEncoder().encode(["error":issue.message]),as:UTF8.self)
        }
        let key = tool.name + " " + String(decoding:arguments,as:UTF8.self)
        if let prior = jobs[key] { return try await prior.value }
        // A verification read must observe the change, even in the same turn.
        // Keep mutation receipts intact so a repeated action is still safe.
        if ["set_setting","run_command","set_shortcut","clear_shortcut","reset_shortcut"].contains(tool.name) {
            jobs = jobs.filter { key,_ in
                !key.hasPrefix("get_settings ") && !key.hasPrefix("get_shortcuts ") && !key.hasPrefix("list_commands ")
            }
        }
        // SDKs may issue several calls together. Chain effects in order and reuse a
        // duplicate's receipt, including while its first execution is still in flight.
        let previous = lastJob
        let execute = self.execute
        let job = Task {
            if let previous { _ = try await previous.value }
            try Task.checkCancellation()
            let result = try await execute(tool.name,arguments)
            try Task.checkCancellation()
            guard result.count <= 4 * 1024 * 1024, let value = try? JSONSerialization.jsonObject(with:result,options:.fragmentsAllowed) else {
                throw AgentIssue("The journal tool returned an unreadable or oversized result.")
            }
            let output = String(decoding:result,as:UTF8.self)
            let success = (value as? [String:Any])?["error"] == nil
            if success, try madeProgress(tool:tool.name,arguments:arguments,result:value) { successes += 1 }
            let status = success ? "Result:" : "Error:"
            receipts.append((tool.name+" "+status,output))
            return output
        }
        jobs[key] = job
        lastJob = job
        return try await withTaskCancellationHandler { try await job.value } onCancel: { job.cancel() }
    }
}
