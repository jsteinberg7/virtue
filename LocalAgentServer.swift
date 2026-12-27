import Darwin
import Foundation

/// One bounded JSON request per private connection. Only the app's main actor can authorize tools.
final class LocalAgentServer: @unchecked Sendable {
    typealias Reply = [String:Any]
    typealias Handler = @MainActor (String, [String:Any], @escaping (Reply) -> Void) -> Void

    static func success(_ value: Any) -> Reply { ["ok":true,"result":value] }
    static func failure(_ code: String, _ message: String) -> Reply { ["ok":false,"error":["code":code,"message":message]] }
    private struct Issue: LocalizedError {
        let errorDescription: String?
        init(_ message: String) { errorDescription = message }
    }
    static let requestLimit = 1024 * 1024, replyLimit = 4 * 1024 * 1024
    private let directory: URL
    private let handler: Handler
    private let control = DispatchQueue(label:"Virtue.Agent.Listener")
    private let controlKey = DispatchSpecificKey<Bool>()
    private let workers = DispatchQueue(label:"Virtue.Agent.Clients",qos:.userInitiated,attributes:.concurrent)
    private var listener: DispatchSourceRead?
    private var directoryFD: Int32 = -1, lease: Int32 = -1
    private var node = stat()
    private var clients: [ObjectIdentifier:Client] = [:]

    init(directory: URL? = nil, handler: @escaping Handler) {
        self.directory = directory ?? URL(fileURLWithPath:"/private/tmp/virtue-agent-\(geteuid())",isDirectory:true)
        self.handler = handler
        control.setSpecific(key:controlKey,value:true)
    }
    deinit { stop() }

    private func withAddress<T>(_ body: (UnsafePointer<sockaddr>,socklen_t) throws -> T) throws -> T {
        var value = sockaddr_un()
        let path = directory.appendingPathComponent("agent.sock").path.utf8CString
        guard path.count <= MemoryLayout.size(ofValue:value.sun_path), !path.dropLast().contains(0) else {
            throw Issue("The local agent socket path is too long or invalid.")
        }
        value.sun_family = sa_family_t(AF_UNIX)
        let length = MemoryLayout<sockaddr_un>.offset(of:\.sun_path)! + path.count
        value.sun_len = UInt8(length)
        withUnsafeMutableBytes(of:&value.sun_path) { destination in
            path.withUnsafeBytes { destination.copyBytes(from:$0) }
        }
        return try withUnsafePointer(to:&value) { pointer in
            try pointer.withMemoryRebound(to:sockaddr.self,capacity:1) { try body($0,socklen_t(length)) }
        }
    }

    private static func configure(_ fd: Int32) -> Bool {
        var one: Int32 = 1
        let flags = fcntl(fd,F_GETFL)
        return flags >= 0 && fcntl(fd,F_SETFL,flags | O_NONBLOCK) == 0 && fcntl(fd,F_SETFD,FD_CLOEXEC) == 0 &&
            setsockopt(fd,SOL_SOCKET,SO_NOSIGPIPE,&one,socklen_t(MemoryLayout.size(ofValue:one))) == 0
    }

    func start() throws {
        try control.sync {
            guard listener == nil else { return }
            guard mkdir(directory.path,0o700) == 0 || errno == EEXIST else { throw Issue("Couldn’t create the private local agent folder.") }
            let dir = open(directory.path,O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
            guard dir >= 0 else { throw Issue("The private local agent folder is unavailable.") }
            var published = false, bound = false, ownedNode = stat()
            defer { if !published { if bound { Self.unlinkSocket(dir,ownedNode) }; close(dir) } }
            var st = stat()
            guard fstat(dir,&st) == 0, st.st_uid == geteuid(), st.st_mode & 0o777 == 0o700 else {
                throw Issue("The local agent folder must belong to your account and have permissions 0700.")
            }
            let lock = openat(dir,"agent.lock",O_RDWR | O_CREAT | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK,0o600)
            guard lock >= 0 else { throw Issue("Couldn’t open the local agent lock.") }
            defer { if !published { close(lock) } }
            guard fstat(lock,&st) == 0, st.st_mode & S_IFMT == S_IFREG, st.st_uid == geteuid(), st.st_nlink == 1,
                  st.st_mode & 0o777 == 0o600, flock(lock,LOCK_EX | LOCK_NB) == 0 else { throw Issue("The local agent endpoint is already in use or its lock is unavailable.") }
            if fstatat(dir,"agent.sock",&st,AT_SYMLINK_NOFOLLOW) == 0 {
                guard st.st_mode & S_IFMT == S_IFSOCK, st.st_uid == geteuid(), st.st_mode & 0o777 == 0o600 else {
                    throw Issue("Another file occupies the local agent socket path.")
                }
                let probe = socket(AF_UNIX,SOCK_STREAM,0)
                guard probe >= 0 else { throw Issue("Couldn’t check the existing local agent socket.") }
                defer { close(probe) }
                guard Self.configure(probe), try withAddress({ connect(probe,$0,$1) == -1 && errno == ECONNREFUSED }) else {
                    throw Issue("Another local agent server is using this socket.")
                }
                Self.unlinkSocket(dir,st)
            } else if errno != ENOENT { throw Issue("Couldn’t inspect the local agent socket.") }
            let socketFD = socket(AF_UNIX,SOCK_STREAM,0)
            guard socketFD >= 0 else { throw Issue("Couldn’t create the local agent socket.") }
            defer { if !published { close(socketFD) } }
            guard Self.configure(socketFD), try withAddress({ Darwin.bind(socketFD,$0,$1) == 0 }),
                  fstatat(dir,"agent.sock",&ownedNode,AT_SYMLINK_NOFOLLOW) == 0 else {
                throw Issue("Couldn’t bind the local agent socket.")
            }
            bound = true
            guard fchmodat(dir,"agent.sock",0o600,0) == 0, listen(socketFD,8) == 0 else { throw Issue("Couldn’t protect or listen on the local agent socket.") }
            let source = DispatchSource.makeReadSource(fileDescriptor:socketFD,queue:control)
            source.setEventHandler { [weak self] in self?.acceptClients(socketFD) }
            source.setCancelHandler { close(socketFD) }
            listener = source; directoryFD = dir; lease = lock; node = ownedNode
            published = true
            source.resume()
        }
    }

    private static func unlinkSocket(_ dir: Int32, _ original: stat) {
        var current = stat()
        if fstatat(dir,"agent.sock",&current,AT_SYMLINK_NOFOLLOW) == 0, current.st_mode & S_IFMT == S_IFSOCK,
           current.st_dev == original.st_dev, current.st_ino == original.st_ino { _ = unlinkat(dir,"agent.sock",0) }
    }

    func stop() {
        if DispatchQueue.getSpecific(key:controlKey) == true { stopListening() }
        else { control.sync { stopListening() } }
    }

    private func stopListening() {
        guard let source = listener else { return }
        listener = nil
        source.cancel()
        for client in clients.values { client.cancel() }
        clients.removeAll()
        Self.unlinkSocket(directoryFD,node)
        close(lease); close(directoryFD); lease = -1; directoryFD = -1
    }

    static func accepts(peer: uid_t, owner: uid_t) -> Bool { peer == owner }
    private func acceptClients(_ socketFD: Int32) {
        guard listener?.handle == UInt(socketFD) else { return }
        // Yield the serial queue regularly so stop can retire pending clients even under load.
        for _ in 0..<16 {
            let fd = accept(socketFD,nil,nil)
            guard fd >= 0 else { return }
            var uid: uid_t = 0, gid: gid_t = 0
            guard Self.configure(fd), getpeereid(fd,&uid,&gid) == 0, Self.accepts(peer:uid,owner:geteuid()),
                  clients.count < 8 else { close(fd); continue }
            let client = Client(fd:fd)
            clients[ObjectIdentifier(client)] = client
            let handler = self.handler
            workers.async { [weak self] in
                Self.serve(client,handler:handler)
                self?.retire(client)
            }
        }
    }

    private func retire(_ client: Client) {
        control.async { [weak self] in self?.clients.removeValue(forKey:ObjectIdentifier(client)) }
    }

    private struct Request: @unchecked Sendable {
        let tool: String, args: [String:Any]
    }
    private static func serve(_ client: Client, handler: @escaping Handler) {
        let reply: Reply
        do {
            let frame = try client.frame()
            guard let json = try? JSONSerialization.jsonObject(with:frame) as? [String:Any],
                  let name = json["tool"] as? String, (1...64).contains(name.utf8.count),
                  name.range(of:#"^[a-z][a-z0-9_]*$"#,options:.regularExpression) != nil,
                  let args = (json["args"] ?? [:]) as? [String:Any] else { throw Issue("Send a JSON object with a tool name and an args object.") }
            let request = Request(tool:name,args:args)
            DispatchQueue.main.async { [weak client] in
                guard let client, client.canDispatch else { return }
                handler(request.tool,request.args) { [weak client] in client?.complete($0) }
            }
            reply = client.waitForReply(longReview:name == "review_journal" || name == "read_entries") ?? failure("timeout","The local request timed out.")
        } catch { reply = failure("invalid_request",error.localizedDescription) }
        guard client.isActive else { return }
        let encoded = JSONSerialization.isValidJSONObject(reply) ? try? JSONSerialization.data(withJSONObject:reply) : nil
        if let encoded, encoded.count <= replyLimit {
            client.write(encoded + Data([10]))
        } else {
            client.write(Data("{\"ok\":false,\"error\":{\"code\":\"response_too_large\",\"message\":\"Request a smaller result.\"}}\n".utf8))
        }
    }

    // fd lives through the worker and any in-progress shutdown. Only deinit closes it, preventing fd reuse races.
    private final class Client: @unchecked Sendable {
        let fd: Int32
        private let condition = NSCondition()
        private var cancelled = false, awaitingReply = true, answer: Reply?
        init(fd: Int32) { self.fd = fd }
        deinit { close(fd) }
        var isActive: Bool { condition.withLock { !cancelled } }
        var canDispatch: Bool { condition.withLock { !cancelled && awaitingReply } }
        func cancel() {
            condition.withLock {
                cancelled = true
                answer = nil
                _ = shutdown(fd,SHUT_RDWR)
                condition.broadcast()
            }
        }
        func complete(_ response: Reply) {
            condition.withLock {
                guard !cancelled, awaitingReply, answer == nil else { return }
                answer = response; condition.signal()
            }
        }
        func waitForReply(longReview: Bool) -> Reply? {
            let deadline = Date().addingTimeInterval(45)
            condition.lock()
            defer { condition.unlock() }
            while !cancelled && answer == nil {
                if longReview { condition.wait() }
                else if !condition.wait(until:deadline) { break }
            }
            awaitingReply = false
            return answer
        }

        private func ready(_ event: Int32, before deadline: Double) -> Bool {
            var item = pollfd(fd:fd,events:Int16(event),revents:0)
            while true {
                let remaining = deadline - ProcessInfo.processInfo.systemUptime
                guard remaining > 0 else { return false }
                let result = poll(&item,1,Int32(remaining*1000)+1)
                if result > 0 { return Int32(item.revents) & (event | POLLHUP) != 0 }
                if result == 0 || errno != EINTR { return false }
            }
        }
        func frame() throws -> Data {
            let deadline = ProcessInfo.processInfo.systemUptime + 5
            var frame = Data(), buffer = [UInt8](repeating:0,count:8192)
            while ready(POLLIN,before:deadline) {
                let size = buffer.withUnsafeMutableBufferPointer { recv(fd,$0.baseAddress,$0.count,0) }
                if size < 0 && [EINTR,EAGAIN].contains(errno) { continue }
                guard size > 0 else { break }
                let chunk = buffer[..<size], end = chunk.firstIndex(of:10)
                guard frame.count + (end ?? size) <= requestLimit else { throw Issue("The request exceeds 1 MiB.") }
                frame.append(contentsOf:chunk[..<(end ?? size)])
                if let end {
                    guard end == size-1 else { throw Issue("Send one request per connection.") }
                    return frame
                }
            }
            throw Issue("The request did not contain a complete JSON line.")
        }
        func write(_ data: Data) {
            let deadline = ProcessInfo.processInfo.systemUptime + 5
            data.withUnsafeBytes { bytes in
                guard let base = bytes.baseAddress else { return }
                var written = 0
                while written < bytes.count && ready(POLLOUT,before:deadline) {
                    let n = send(fd,base.advanced(by:written),bytes.count-written,0)
                    if n < 0 && [EINTR,EAGAIN].contains(errno) { continue }
                    if n <= 0 { break }
                    written += n
                }
            }
        }
    }
}
