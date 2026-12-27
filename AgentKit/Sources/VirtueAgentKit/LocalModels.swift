import AnyLanguageModel
import Foundation
import HTTPTypes
import HTTPTypesFoundation

struct AgentIssue: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

// The SDK's URLSession transport installs its own task delegate. Supply the
// redirect policy on this actual task so journal text cannot follow a redirect.
struct LoopbackTransport: HTTPTransport {
    static func contextError(_ message: String) -> LanguageModelSession.GenerationError? {
        let text = message.lowercased()
        guard text.contains("input is too long") || text.contains("prompt too long") ||
                (text.contains("context") && (text.contains("exceed") || text.contains("too long"))) else { return nil }
        return .exceededContextWindowSize(.init(debugDescription:"Ollama's available context was exceeded."))
    }

    func send<Return>(request: HTTPRequest, body: Data?, timeout: Duration?,
                      responseHandler: (HTTPResponse,HTTPResponseBody) async throws -> Return) async throws -> Return {
        guard var outgoing = URLRequest(httpRequest:request), outgoing.url == LocalModels.base.appendingPathComponent("api/chat") else {
            throw AgentIssue("The local model requested an unavailable endpoint.")
        }
        outgoing.httpBody = body
        outgoing.timeoutInterval = 180
        let (bytes,response) = try await LocalModels.session.bytes(for:outgoing, delegate:NoRedirect())
        defer { bytes.task.cancel() }
        guard let http = response as? HTTPURLResponse, let headers = http.httpResponse else {
            throw AgentIssue("Ollama returned an unreadable chat response.")
        }
        guard (200..<300).contains(http.statusCode) else {
            if [400,413,500].contains(http.statusCode) {
                var data = Data()
                for try await byte in bytes.prefix(4096) { data.append(byte) }
                if let error = (try? JSONSerialization.jsonObject(with:data) as? [String:Any])?["error"] as? String,
                   let contextError = Self.contextError(error) {
                    throw contextError
                }
            }
            throw AgentIssue("Ollama rejected the chat request. Check the selected model and its available context.")
        }
        let chunks = bytes.lines.map { Data(($0+"\n").utf8) }
        return try await withTaskCancellationHandler {
            do {
                return try await responseHandler(headers,HTTPResponseBody(chunks))
            } catch {
                // Ollama can also report a context error in a 200 stream after it sends headers.
                let description = String(describing:error)
                if description.hasPrefix("Ollama:"), let contextError = Self.contextError(description) { throw contextError }
                throw error
            }
        } onCancel: { bytes.task.cancel() }
    }
}

enum LocalModels {
    static let apple = "Apple · On Device"
    static let base = URL(string: "http://127.0.0.1:11434")!
    static let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.connectionProxyDictionary = [:]
        configuration.urlCache = nil
        configuration.httpCookieStorage = nil
        configuration.urlCredentialStorage = nil
        configuration.httpShouldSetCookies = false
        return URLSession(configuration: configuration, delegate: NoRedirect(), delegateQueue: nil)
    }()

    struct Configuration {
        let provider: any LanguageModel
        // Budget for optional prompt material. A cold Ollama runner has no reported allocation yet.
        let window: Int
        let options: GenerationOptions
        var ollamaWindowDescription: String?

        var windowDescription: String {
            ollamaWindowDescription ?? "Your context window for this chat is \(window) tokens."
        }
    }

    static func metadata(_ path: String, model: String? = nil) async throws -> [String:Any] {
        var request = URLRequest(url: base.appendingPathComponent("api/" + path), timeoutInterval: 5)
        if let model {
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(["model":model])
        }
        let (data, response) = try await session.data(for: request, delegate:NoRedirect())
        try Task.checkCancellation()
        guard (response as? HTTPURLResponse)?.statusCode == 200,
              let json = try JSONSerialization.jsonObject(with: data) as? [String:Any] else {
            throw AgentIssue("Ollama could not check its installed models.")
        }
        return json
    }

    static func installed() async throws -> [String] {
        let tags = try await metadata("tags")
        return (tags["models"] as? [[String:Any]] ?? []).compactMap { $0["name"] as? String }
    }

    static func loadedWindow(for id: String, in processes: [String:Any]) -> Int? {
        func tagged(_ name: String) -> String {
            name.split(separator:"/").last?.contains(":") == true ? name : name + ":latest"
        }
        for process in processes["models"] as? [[String:Any]] ?? [] {
            let names = [process["name"],process["model"]].compactMap { $0 as? String }
            if names.contains(where:{ tagged($0) == tagged(id) }),
               let length = process["context_length"] as? Int, (1...Int(Int32.max)).contains(length) { return length }
        }
        return nil
    }

    private static var chatOptions: GenerationOptions {
        var options = GenerationOptions(temperature: 0)
        // The SDK defaults to eight rounds. The tool runtime handles cancellation and repeated calls.
        options.maximumToolRounds = .max
        return options
    }

    static func configuration(_ id: String, installed: [String], loadedWindow: Int? = nil) async throws -> Configuration {
        if id == apple {
            guard #available(macOS 26, *), SystemLanguageModel.default.isAvailable else {
                throw AgentIssue("Enable Apple Intelligence in System Settings or select a local Ollama model.")
            }
            return Configuration(provider: SystemLanguageModel.default, window: SystemLanguageModel.default.contextSize, options: chatOptions)
        }
        guard id.utf8.count <= 240, !id.lowercased().contains("cloud"), installed.contains(id) else {
            throw AgentIssue("Choose an installed local Ollama model.")
        }
        let info = try await metadata("show", model: id)
        return try ollamaConfiguration(id,info:info,loadedWindow:loadedWindow)
    }

    static func ollamaConfiguration(_ id: String, info: [String:Any], loadedWindow: Int?) throws -> Configuration {
        guard (info["remote_host"] as? String ?? "").isEmpty, (info["remote_model"] as? String ?? "").isEmpty,
              let capabilities = info["capabilities"] as? [String], capabilities.contains("completion"), capabilities.contains("tools"),
              let metadata = info["model_info"] as? [String:Any], let architecture = metadata["general.architecture"] as? String,
              let capacity = metadata[architecture+".context_length"] as? Int, (2048...Int(Int32.max)).contains(capacity),
              let details = info["details"] as? [String:Any], let format = details["format"] as? String,
              ["gguf","safetensors"].contains(format.lowercased()) else {
            throw AgentIssue("Choose a local model that supports tool calling. Check the installed model in Ollama.")
        }
        var options = chatOptions
        var settings: OllamaLanguageModel.CustomGenerationOptions = ["seed":.int(42),"truncate":.bool(false)]
        if let levels = (info["thinking"] as? [String:Any])?["values"] as? [String], let first = levels.first {
            settings["think"] = .string(levels.contains("low") ? "low" : first)
        } else if capabilities.contains("thinking") || architecture.lowercased().hasPrefix("qwen") {
            settings["think"] = .bool(false)
        }
        options[custom:OllamaLanguageModel.self] = settings
        let description = loadedWindow.map { "Ollama reports a loaded context window of \($0) tokens. The model advertises a capacity of \(capacity) tokens." }
            ?? "The model advertises a capacity of \(capacity) tokens. Ollama has not reported the active window for this chat."
        return Configuration(provider: OllamaLanguageModel(baseURL:base, model:id, responseStartTimeout:.seconds(180), transport:LoopbackTransport()),
                             window:loadedWindow ?? min(capacity,4096), options:options, ollamaWindowDescription:description)
    }
}
