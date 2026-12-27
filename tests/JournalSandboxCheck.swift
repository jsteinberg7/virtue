import Darwin
import Foundation

@main struct JournalSandboxCheck {
    // This executable doubles as the worker. No journal or scripting runtime needed.
    static func worker() throws {
        guard CommandLine.arguments.count == 1, getenv("VIRTUE_FAKE_SECRET") == nil,
              getenv("PATH") == nil, FileManager.default.currentDirectoryPath == "/",
              fcntl(150, F_GETFD) == -1 else { exit(1) }
        let input = FileHandle.standardInput
        var data = try input.read(upToCount:4096) ?? Data()
        let prefix = String(decoding:data,as:UTF8.self)
        if prefix.contains("stall") { sleep(30); exit(1) }
        if prefix.contains("early") { exit(1) }
        if prefix.contains("flood") {
            try FileHandle.standardOutput.write(contentsOf:Data(repeating:32,count:200_000))
            sleep(30)
            exit(1)
        }
        data.append(try input.readToEnd() ?? Data())
        let request = try JSONSerialization.jsonObject(with:data) as! [String:Any]
        let entries = request["entries"] as! [[String:Any]]
        let output: String
        switch request["code"] as! String {
        case "close": close(STDOUT_FILENO); sleep(30); exit(1)
        case "ok":
            guard entries.first?["text"] as? String == "Test 🐥" else { exit(1) }
            output = #"{"result":{"count":1}}"#
        case "error": output = #"{"error":"Invalid script"}"#
        case "both": output = #"{"result":null,"error":"oops"}"#
        case "bad error": output = #"{"error":1}"#
        case "extra": output = #"{"result":1}{"result":2}"#
        case "invalid":
            try FileHandle.standardError.write(contentsOf:Data("private-token".utf8))
            output = "private-token"
        case "large": output = #"{"result":null}"# + String(repeating:" ",count:65536 - 15)
        case "over": output = #"{"result":null}"# + String(repeating:" ",count:65536 - 14)
        default: output = #"{"result":null}"#
        }
        try FileHandle.standardOutput.write(contentsOf:Data(output.utf8))
    }

    @MainActor static func main() async throws {
        if CommandLine.arguments[0] == "journal-sandbox" { return try worker() }
        let executable = URL(fileURLWithPath:CommandLine.arguments[0])
        setenv("VIRTUE_FAKE_SECRET","private-token",1)
        let fd = open("/dev/null", O_RDONLY)
        precondition(fd >= 0 && dup2(fd,150) == 150)
        defer { close(fd); close(150) }

        func invoke(_ code:String, text:String = "Test 🐥") async throws -> String {
            let output = try await JournalSandbox.run(code:code,entries:[["text":text]],executable:executable)
            return String(decoding:output,as:UTF8.self)
        }
        func reject(_ code:String, text:String = "Test 🐥", expected:JournalSandbox.Failure) async throws {
            do { _ = try await invoke(code,text:text); fatalError("Accepted invalid response or input") }
            catch let error as JournalSandbox.Failure {
                precondition(error == expected && !error.localizedDescription.contains("private-token"))
            }
        }

        let result = try await invoke("ok")
        precondition(result == #"{"result":{"count":1}}"#)
        let error = try await invoke("error")
        precondition(error == #"{"error":"Invalid script"}"#)
        let large = try await invoke("large",text:String(repeating:"x",count:8 * 1024 * 1024 - 13))
        precondition(large.utf8.count == 65536)
        for code in ["invalid","both","bad error","extra","over"] {
            try await reject(code,expected:.worker)
        }
        try await reject(String(repeating:"🐥",count:4097),expected:.codeLimit)
        try await reject("ok",text:String(repeating:"x",count:8 * 1024 * 1024),expected:.entryLimit)
        for code in ["early","flood"] {
            try await reject(code,text:String(repeating:code,count:200_000),expected:.worker)
        }

        let blocked = String(repeating:"stall",count:200_000)
        for code in ["stall","close"] {
            let start = ContinuousClock.now
            let task = Task { try await invoke(code,text:code == "stall" ? blocked : "") }
            try await Task.sleep(for:.milliseconds(250))
            task.cancel()
            do { _ = try await task.value; fatalError("Cancelled worker returned") }
            catch is CancellationError {}
            precondition(start.duration(to:.now) < .seconds(2))
        }

        let beforeTimeout = ContinuousClock.now
        try await reject("stall",text:blocked,expected:.timeout)
        let elapsed = beforeTimeout.duration(to:.now)
        precondition(elapsed >= .seconds(3) && elapsed < .seconds(6))
        var status:Int32 = 0
        precondition(waitpid(-1,&status,WNOHANG) == -1 && errno == ECHILD)
        print("PASS journal worker isolation, JSON limits, blocked pipes, cancellation, timeout and cleanup")
    }
}
