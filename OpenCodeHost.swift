import Foundation
import VirtueAgentKit

/// A dedicated OpenCode host for one chat turn. The journal owns history.
/// All request data, credentials, and tool responses travel over private pipes.
struct OpenCodeHost: Sendable {
    struct Failure: LocalizedError {
        let message: String
        var errorDescription: String? { message }
        init(_ code: String? = nil) {
            switch code {
            case "exit": message = "The chat service stopped unexpectedly. Restart Virtue and try again."
            case "launch": message = "Couldn’t start the bundled OpenCode service. Reinstall the latest Virtue build."
            case "context": message = "The model reached its context window. Try a shorter request or another model."
            case "auth": message = "Sign in again through OpenCode, then reconnect the model."
            case "model", "unsupported": message = "Choose an available model that supports tool calls."
            case "timeout": message = "OpenCode timed out waiting for the model. Check the provider and try again."
            case "stalled": message = "The model stopped after several tool rounds returned no new evidence."
            case "provider": message = "The model couldn’t finish this turn. Check the provider or try another model."
            default: message = "OpenCode couldn’t finish this turn. Try again or choose a different model."
            }
        }
    }

    private static let prefix = ".virtue-agent-"

    // Called only on editor startup, with Virtue holding the library lease.
    // A force-quit may have left an unfinished turn behind.
    static func removeAbandonedTurns(at root:URL) {
        let files = FileManager.default
        guard let names = try? files.contentsOfDirectory(atPath:root.path) else { return }
        for name in names where name.hasPrefix(prefix) {
            let directory = root.appendingPathComponent(name,isDirectory:true)
            var info = stat()
            guard UUID(uuidString:String(name.dropFirst(prefix.count))) != nil,
                  lstat(directory.path,&info) == 0, info.st_mode & S_IFMT == S_IFDIR,
                  info.st_uid == getuid(), info.st_mode & 0o077 == 0 else { continue }
            try? files.removeItem(at:directory)
        }
    }

    let runtime, script: URL

    init(resources: URL) {
        runtime = resources.appendingPathComponent("OpenCode/runtime")
        script = resources.appendingPathComponent("OpenCode/host.mjs")
    }

    func run(root:URL, model:String, window:Int, description:String, auth:Data?,
             toolsJSON:Data, message:String, history:[JournalAgent.Turn], context:String,
             execute:@escaping JournalAgent.Execute, onText:@escaping JournalAgent.TextUpdate) async throws -> String {
        try Task.checkCancellation()
        let tools = try JournalAgent.ToolSet(toolsJSON:toolsJSON,execute:execute)
        let grounded = try await JournalAgent.contextForTurn(message:message,history:history,context:context,window:window,tools:tools)
        let input = JournalAgent.conversation(message:message,history:history,context:grounded,window:window)
        var first: [String:Any] = [
            "type":"start", "model":model, "message":message, "window":window,
            "system":JournalAgent.instructions(windowDescription:description,grounded:grounded),
            "context":input.context, "history":input.history.map { ["role":$0.role,"content":$0.content] },
            "tools":try JSONSerialization.jsonObject(with:toolsJSON)
        ]
        if let auth {
            guard model.hasPrefix("opencode:"), !model.hasPrefix("opencode:lmstudio/"),
                  let credentials = try? JSONSerialization.jsonObject(with:auth) as? [String:Any] else {
                throw Failure("auth")
            }
            first["auth"] = credentials
        }
        let start = try JSONSerialization.data(withJSONObject:first,options:.withoutEscapingSlashes)
        let connection: Connection
        do {
            try Task.checkCancellation()
            connection = try Connection(root:root,host:self)
        } catch {
            try Task.checkCancellation()
            throw Failure("launch")
        }
        return try await withTaskCancellationHandler {
            do {
                let answer = try await exchange(connection,first:start,tools:tools,onText:onText)
                await connection.close()
                await tools.stop()
                return answer
            } catch {
                connection.interrupt()
                await connection.close()
                await tools.stop()
                try Task.checkCancellation()
                // Do not surface raw provider errors, paths, or JSON fragments.
                throw error as? Failure ?? Failure()
            }
        } onCancel: {
            connection.interrupt()
            Task { await tools.stop() }
        }
    }

    private func exchange(_ connection:Connection, first:Data, tools:JournalAgent.ToolSet,
                          onText:JournalAgent.TextUpdate) async throws -> String {
        try await connection.write(first)
        var requests = Set<String>()
        while true {
            let line = try await connection.next()
            try Task.checkCancellation()
            guard let event = try JSONSerialization.jsonObject(with:line) as? [String:Any] else { throw Failure() }
            switch event["type"] as? String {
            case "text":
                guard let text = event["text"] as? String else { throw Failure() }
                await onText(text)
            case "tool":
                guard let id = event["id"] as? String, !id.isEmpty, id.utf8.count <= 256, requests.insert(id).inserted,
                      let name = event["name"] as? String, let args = event["args"] as? [String:Any] else { throw Failure() }
                let result = try await tools.call(name,arguments:JSONSerialization.data(withJSONObject:args))
                try Task.checkCancellation()
                let value = try JSONSerialization.jsonObject(with:result,options:.fragmentsAllowed)
                let reply: [String:Any] = ["type":"result","id":id,"result":value]
                try await connection.write(JSONSerialization.data(withJSONObject:reply,options:.withoutEscapingSlashes))
            case "done":
                guard let text = event["answer"] as? String,
                      !text.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty else { throw Failure() }
                return text
            case "error": throw Failure(event["code"] as? String)
            default: throw Failure()
            }
        }
    }

    /// Blocking pipe work stays off the main actor and cooperative executor.
    /// Only the serial queue owns the line buffer. Cancellation may kill the
    /// dedicated process from any thread, unblocking either pipe.
    private final class Connection: @unchecked Sendable {
        let child = Process(), input = Pipe(), output = Pipe()
        let scratch: URL
        let queue = DispatchQueue(label:"com.local.virtue.opencodeturn",qos:.userInitiated)
        private var buffer = Data()

        init(root:URL, host:OpenCodeHost) throws {
            let files = FileManager.default
            scratch = root.appendingPathComponent(OpenCodeHost.prefix + UUID().uuidString,isDirectory:true)
            let attributes: [FileAttributeKey:Any] = [.posixPermissions:0o700]
            try files.createDirectory(at:scratch,withIntermediateDirectories:false,attributes:attributes)
            do {
                var directory = scratch, values = URLResourceValues()
                values.isExcludedFromBackup = true
                try? directory.setResourceValues(values)
                let work = scratch.appendingPathComponent("work",isDirectory:true)
                try files.createDirectory(at:work,withIntermediateDirectories:false,attributes:attributes)
                var env = ["HOME":scratch.path,"CFFIXED_USER_HOME":scratch.path,
                           "PATH":"/usr/bin:/bin","LANG":"en_US.UTF-8","NO_COLOR":"1","BUN_RUNTIME_TRANSPILER_CACHE_PATH":"0"]
                for key in ["TMPDIR","XDG_CONFIG_HOME","XDG_DATA_HOME","XDG_CACHE_HOME","XDG_STATE_HOME","XDG_RUNTIME_DIR"] {
                    let directory = scratch.appendingPathComponent(key,isDirectory:true)
                    try files.createDirectory(at:directory,withIntermediateDirectories:false,attributes:attributes)
                    env[key] = directory.path
                }
                child.environment = env
                child.currentDirectoryURL = work
                child.executableURL = host.runtime
                child.arguments = ["--no-install",host.script.path]
                child.standardInput = input
                child.standardOutput = output
                child.standardError = FileHandle.nullDevice
                guard fcntl(input.fileHandleForWriting.fileDescriptor,F_SETNOSIGPIPE,1) == 0 else { throw Failure() }
                try child.run()
            } catch {
                try? files.removeItem(at:scratch)
                throw error
            }
        }

        func interrupt() {
            // The child may hold files on a volume that is about to be locked.
            if child.isRunning { kill(child.processIdentifier,SIGKILL) }
        }

        func close() async {
            await withCheckedContinuation { completed in
                queue.async { [self] in
                    try? input.fileHandleForWriting.close()
                    try? output.fileHandleForReading.close()
                    if child.isRunning {
                        DispatchQueue.global().asyncAfter(deadline:.now()+0.35) { self.interrupt() }
                        child.waitUntilExit()
                    }
                    try? FileManager.default.removeItem(at:scratch)
                    completed.resume()
                }
            }
        }

        func write(_ json:Data) async throws {
            try Task.checkCancellation()
            try await withCheckedThrowingContinuation { (done:CheckedContinuation<Void,Error>) in
                queue.async { [self] in
                    done.resume(with:Result { try input.fileHandleForWriting.write(contentsOf:json + Data([10])) })
                }
            }
        }

        func next() async throws -> Data {
            try Task.checkCancellation()
            return try await withCheckedThrowingContinuation { done in
                queue.async { [self] in done.resume(with:Result { try readLine() }) }
            }
        }

        private func readLine() throws -> Data {
            let handle = output.fileHandleForReading
            var offset = buffer.startIndex
            while true {
                if let end = buffer[offset...].firstIndex(of:10) {
                    let line = Data(buffer[..<end])
                    buffer.removeSubrange(...end)
                    return line
                }
                guard buffer.count <= 8 << 20 else { throw Failure() }
                var descriptor = pollfd(fd:handle.fileDescriptor,events:Int16(POLLIN),revents:0)
                let ready = poll(&descriptor,1,300_000)
                if ready < 0 && errno == EINTR { continue }
                guard ready > 0 else { throw Failure("timeout") }
                // FileHandle.read(upToCount:) can wait for a full buffer,
                // deadlocking a worker awaiting its first tool response.
                var chunk = Data(count:64*1024)
                let bytes = chunk.withUnsafeMutableBytes { Darwin.read(handle.fileDescriptor,$0.baseAddress,$0.count) }
                if bytes < 0 && errno == EINTR { continue }
                guard bytes > 0 else { throw Failure("exit") }
                offset = buffer.endIndex
                buffer.append(chunk.prefix(bytes))
            }
        }
    }
}
