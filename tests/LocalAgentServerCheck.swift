import Darwin
import Foundation

// Driver for local-agent-cli-check.py. Never start the fixture at Virtue's real socket.
@MainActor private final class Fixture {
    let directory: URL
    var locked = false, pending = 0
    init(_ directory: URL) { self.directory = directory }
    lazy var server: LocalAgentServer = LocalAgentServer(directory:directory) { [weak self] tool,args,done in
        guard let self else { return }
        func success(_ value: Any) { done(LocalAgentServer.success(value)) }
        switch tool {
        case "list_tools": success(["tools":["echo"]])
        case "lock_fixture": locked = true; success(true)
        case "unlock_fixture": locked = false; success(true)
        case "hold_fixture":
            pending += 1
            DispatchQueue.main.asyncAfter(deadline:.now()+2) { self.pending -= 1; success("private late result") }
        case "pending_fixture": success(pending)
        case "cycle_fixture":
            server.stop()
            do { try server.start() } catch { fatalError("Could not restart the fixture endpoint") }
        case "stop_fixture":
            success(true)
            DispatchQueue.main.asyncAfter(deadline:.now()+0.15) { self.server.stop(); exit(0) }
        case "oversized_fixture": success(String(repeating:"a",count:LocalAgentServer.replyLimit+1))
        case "double_fixture": success("first"); success("second")
        case "echo":
            if locked { done(LocalAgentServer.failure("locked","Unlock the library in Virtue.")) }
            else { success(args) }
        default: done(LocalAgentServer.failure("unknown_tool","Unknown tool."))
        }
    }
}

@main enum LocalAgentServerCheck {
    @MainActor static func main() throws {
        guard CommandLine.arguments.count == 2 else { exit(2) }
        let directory = URL(fileURLWithPath:CommandLine.arguments[1],isDirectory:true)
        precondition(directory.path.hasPrefix("/private/tmp/virtue-agent-test-"))
        precondition(!LocalAgentServer.accepts(peer:502,owner:501) && LocalAgentServer.accepts(peer:501,owner:501))
        let fixture = Fixture(directory)
        do { try fixture.server.start(); try fixture.server.start() }
        catch { FileHandle.standardError.write(Data("Fixture listener refused to start.\n".utf8)); exit(1) }
        print("READY"); fflush(stdout)
        withExtendedLifetime(fixture) { dispatchMain() }
    }
}
