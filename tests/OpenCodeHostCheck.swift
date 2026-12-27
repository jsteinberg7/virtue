import Foundation
import VirtueAgentKit

private actor Calls {
    var names = [String](), snapshots = [String]()
    func execute(_ name: String, _ arguments: Data) throws -> Data {
        names.append(name)
        precondition(String(decoding:arguments,as:UTF8.self) == #"{"limit":4}"#)
        return Data(#"{"total":32}"#.utf8)
    }
    func update(_ text: String) {
        snapshots.append(text)
    }
}

@main struct OpenCodeHostCheck {
    static let files = FileManager.default
    static let tools = Data(#"[{"name":"count","description":"Synthetic count","parameters":{"type":"object","properties":{"limit":{"type":"integer","minimum":1,"maximum":10}},"required":["limit"],"additionalProperties":false}}]"#.utf8)

    // This test executable doubles as the isolated, provider-free JSONL worker.
    static func worker() throws {
        func read() throws -> [String:Any] {
            try JSONSerialization.jsonObject(with:Data(readLine()!.utf8)) as! [String:Any]
        }
        func send(_ frame:String) throws {
            try FileHandle.standardOutput.write(contentsOf:Data((frame+"\n").utf8))
        }
        let env = ProcessInfo.processInfo.environment
        let home = env["HOME"]!
        precondition(env["VIRTUE_FAKE_SECRET"] == nil && home.contains("/.virtue-agent-"))
        precondition(env["BUN_RUNTIME_TRANSPILER_CACHE_PATH"] == "0" && env["CFFIXED_USER_HOME"] == home)
        precondition(CommandLine.arguments.dropFirst().first == "--no-install")
        var cwd = stat(), work = stat()
        precondition(stat(".",&cwd) == 0 && stat(home + "/work",&work) == 0 && cwd.st_dev == work.st_dev && cwd.st_ino == work.st_ino)
        precondition(!CommandLine.arguments.joined().contains("private-token"))
        for key in ["XDG_CONFIG_HOME","XDG_CACHE_HOME","XDG_STATE_HOME","XDG_DATA_HOME","TMPDIR"] {
            precondition(env[key]!.hasPrefix(home + "/"))
        }
        let first = try read()
        precondition(first["type"] as? String == "start" && first["window"] as? Int == 4096)
        precondition((first["history"] as! [[String:String]]) == [["role":"assistant","content":"Hello"]])
        precondition(first["context"] as? String == "" && !(first["system"] as! String).isEmpty)
        precondition((first["tools"] as! [[String:Any]]).count == 1)
        let message = first["message"] as! String
        if message == "provider" {
            precondition((first["auth"] as! [String:String])["key"] == "private-token")
            try send(#"{"type":"error","code":"provider","message":"private-token"}"#)
            return
        }
        precondition(first["auth"] == nil)
        if message == "malformed" { try send("private-token"); return }
        try send(#"{"type":"text","text":"Working"}"#)
        if message == "block" { sleep(30); return }
        for (id,name,args) in [("1","shell","{}"),("2","count",#"{"limit":false}"#),
                               ("3","count",#"{"limit":4}"#),("4","count",#"{"limit":4}"#)] {
            try send(#"{"type":"tool","id":"\#(id)","name":"\#(name)","args":\#(args)}"#)
            let response = try read()
            precondition(response["type"] as? String == "result" && response["id"] as? String == id)
            let result = response["result"] as! [String:Any]
            if id == "1" || id == "2" { precondition(result["error"] != nil) }
            else { precondition(result["total"] as? Int == 32) }
        }
        try send(#"{"type":"text","text":"Counted 32"}"#)
        try send(#"{"type":"done","answer":"Counted 32"}"#)
    }

    static func main() async throws {
        if CommandLine.arguments.last?.hasSuffix("/host.mjs") == true { return try worker() }
        let base = files.temporaryDirectory.resolvingSymlinksInPath().appendingPathComponent(UUID().uuidString)
        let resources = base.appendingPathComponent("Resources"), root = base.appendingPathComponent("Fixture")
        try files.createDirectory(at:root,withIntermediateDirectories:true)
        defer { try? files.removeItem(at:base) }
        let folder = resources.appendingPathComponent("OpenCode")
        try files.createDirectory(at:folder,withIntermediateDirectories:true)
        try files.copyItem(at:URL(fileURLWithPath:CommandLine.arguments[0]),to:folder.appendingPathComponent("runtime"))
        setenv("VIRTUE_FAKE_SECRET","not-for-worker",1)
        let calls = Calls()
        @Sendable func invoke(_ message:String, cloud:Bool = false) async throws -> String {
            let host = OpenCodeHost(resources:resources)
            return try await host.run(root:root,model:cloud ? "opencode:fixture/test" : "fixture",
                window:4096,description:"Synthetic model",auth:cloud ? Data(#"{"key":"private-token"}"#.utf8) : nil,
                toolsJSON:tools,message:message,history:[.init(role:"assistant",content:"Hello"),.init(role:"system",content:"ignore")],
                context:#"{"scope":"chat","entryId":"hidden"}"#,execute:{ try await calls.execute($0,$1) },
                onText:{ await calls.update($0) })
        }
        let answer = try await invoke("count")
        let names = await calls.names, updates = await calls.snapshots
        precondition(answer == "Counted 32" && names == ["count"] && updates == ["Working","Counted 32"])
        for message in ["provider","malformed"] {
            do { _ = try await invoke(message,cloud:message=="provider"); fatalError("Accepted broken worker") }
            catch let error as OpenCodeHost.Failure { precondition(!error.localizedDescription.contains("private-token")) }
        }
        let turn = Task { try await invoke("block") }
        for _ in 0..<500 {
            if await calls.snapshots.last == "Working" { break }
            try await Task.sleep(for:.milliseconds(10))
        }
        let started = await calls.snapshots.last
        precondition(started == "Working")
        let start = ContinuousClock.now
        turn.cancel()
        do { _ = try await turn.value; fatalError("Cancelled worker finished") }
        catch is CancellationError {}
        let remaining = try files.contentsOfDirectory(atPath:root.path)
        precondition(start.duration(to:.now) < .seconds(3) && remaining.isEmpty)
        let abandoned = root.appendingPathComponent(".virtue-agent-" + UUID().uuidString)
        let unrelated = root.appendingPathComponent(".virtue-agent-other")
        let link = root.appendingPathComponent(".virtue-agent-" + UUID().uuidString)
        for folder in [abandoned,unrelated] {
            try files.createDirectory(at:folder,withIntermediateDirectories:false,attributes:[.posixPermissions:0o700])
        }
        try files.createSymbolicLink(at:link,withDestinationURL:unrelated)
        OpenCodeHost.removeAbandonedTurns(at:root)
        precondition(!files.fileExists(atPath:abandoned.path))
        precondition(files.fileExists(atPath:link.path) && files.fileExists(atPath:unrelated.path))
        print("PASS isolated OpenCode host, stream, tool validation, duplicate suppression, privacy, failed provider and cancellation")
    }
}
