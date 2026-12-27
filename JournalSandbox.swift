import Darwin
import Foundation
import os

enum JournalSandbox {
    enum Failure: LocalizedError {
        case codeLimit, entryLimit, timeout, worker

        var errorDescription:String? {
            switch self {
            case .codeLimit: return "Shorten the script to 16 KiB or less."
            case .entryLimit: return "Select fewer entries to fit the 8 MiB analysis limit."
            case .timeout: return "The analysis took too long. Try a simpler script or fewer entries."
            case .worker: return "The analysis could not be completed."
            }
        }
    }

    @concurrent static func run(code:String, entries:sending [[String:Any]], executable:URL) async throws -> Data {
        try Task.checkCancellation()
        guard code.utf8.count <= 16 * 1024 else { throw Failure.codeLimit }
        guard JSONSerialization.isValidJSONObject(entries),
              let rows = try? JSONSerialization.data(withJSONObject:entries,options:.withoutEscapingSlashes),
              let script = try? JSONSerialization.data(withJSONObject:code,options:[.fragmentsAllowed,.withoutEscapingSlashes])
        else { throw Failure.worker }
        guard rows.count <= 8 * 1024 * 1024 else { throw Failure.entryLimit }
        var request = Data(#"{"code":"#.utf8)
        request.append(script)
        request.append(Data(#","entries":"#.utf8))
        request.append(rows)
        request.append(Data("}".utf8))

        // One background queue owns the PID and both pipes until waitpid reaps
        // the worker. Cancellation never races a signal against a reused PID.
        let cancelled = OSAllocatedUnfairLock(initialState:false)
        return try await withTaskCancellationHandler {
            try Task.checkCancellation()
            let response:Data = try await withCheckedThrowingContinuation { done in
                DispatchQueue.global(qos:.userInitiated).async { [request] in
                    done.resume(with:Result {
                        try exchange(request,executable:executable,cancelled:cancelled)
                    })
                }
            }
            try Task.checkCancellation()
            guard !response.contains(0), String(data:response,encoding:.utf8) != nil,
                  let object = try? JSONSerialization.jsonObject(with:response) as? [String:Any],
                  object.count == 1, object["result"] != nil || object["error"] is String
            else { throw Failure.worker }
            return response
        } onCancel: {
            cancelled.withLock { $0 = true }
        }
    }

    private static func spawn(_ executable:URL, input:Int32, output:Int32) throws -> pid_t {
        var actions:posix_spawn_file_actions_t?, attributes:posix_spawnattr_t?
        guard posix_spawn_file_actions_init(&actions) == 0 else { throw Failure.worker }
        defer { posix_spawn_file_actions_destroy(&actions) }
        guard posix_spawnattr_init(&attributes) == 0 else { throw Failure.worker }
        defer { posix_spawnattr_destroy(&attributes) }
        guard posix_spawnattr_setflags(&attributes,Int16(POSIX_SPAWN_CLOEXEC_DEFAULT)) == 0,
              posix_spawn_file_actions_addchdir(&actions,"/") == 0,
              posix_spawn_file_actions_adddup2(&actions,input,STDIN_FILENO) == 0,
              posix_spawn_file_actions_adddup2(&actions,output,STDOUT_FILENO) == 0,
              posix_spawn_file_actions_addopen(&actions,STDERR_FILENO,"/dev/null",O_WRONLY,0) == 0,
              let name = strdup("journal-sandbox") else { throw Failure.worker }
        defer { free(name) }
        var pid:pid_t = 0
        guard posix_spawn(&pid,executable.path,&actions,&attributes,[name,nil],[nil]) == 0 else { throw Failure.worker }
        return pid
    }

    private static func exchange(_ request:Data, executable:URL, cancelled:OSAllocatedUnfairLock<Bool>) throws -> Data {
        let input = Pipe(), output = Pipe()
        let writer = input.fileHandleForWriting, reader = output.fileHandleForReading
        defer { try? writer.close(); try? reader.close() }
        guard fcntl(writer.fileDescriptor,F_SETNOSIGPIPE,1) == 0,
              fcntl(writer.fileDescriptor,F_SETFL,O_NONBLOCK) == 0,
              fcntl(reader.fileDescriptor,F_SETFL,O_NONBLOCK) == 0 else { throw Failure.worker }
        if cancelled.withLock({ $0 }) { throw CancellationError() }
        let deadline = ContinuousClock.now + .seconds(4)
        let pid = try spawn(executable,input:input.fileHandleForReading.fileDescriptor,
                            output:output.fileHandleForWriting.fileDescriptor)
        var reaped = false, status:Int32 = 0
        defer {
            if !reaped {
                kill(pid,SIGKILL)
                while waitpid(pid,&status,0) == -1 && errno == EINTR {}
            }
        }
        try? input.fileHandleForReading.close()
        try? output.fileHandleForWriting.close()

        // Drive both ends together. A worker can fill stdout or stop reading
        // stdin at any time, even before receiving the entire request.
        var pipes = [pollfd(fd:writer.fileDescriptor,events:Int16(POLLOUT),revents:0),
                     pollfd(fd:reader.fileDescriptor,events:Int16(POLLIN),revents:0)]
        var offset = 0, response = Data(), buffer = [UInt8](repeating:0,count:16384)
        while true {
            if cancelled.withLock({ $0 }) { throw CancellationError() }
            guard ContinuousClock.now < deadline else { throw Failure.timeout }
            if pipes[1].fd == -1 {
                let result = waitpid(pid,&status,WNOHANG)
                if result == pid {
                    reaped = true
                    guard status == 0 && offset == request.count else { throw Failure.worker }
                    return response
                }
                if result == -1 && errno != EINTR {
                    reaped = errno == ECHILD
                    throw Failure.worker
                }
            }
            let ready = poll(&pipes,2,20)
            if ready < 0 && errno == EINTR { continue }
            guard ready >= 0 else { throw Failure.worker }
            if pipes[0].revents != 0 {
                let count = request.withUnsafeBytes {
                    write(pipes[0].fd,$0.baseAddress! + offset,request.count - offset)
                }
                if count > 0 {
                    offset += count
                    if offset == request.count {
                        try? writer.close()
                        pipes[0].fd = -1
                    }
                } else if errno != EAGAIN && errno != EINTR { throw Failure.worker }
            }
            if pipes[1].revents != 0 {
                let count = read(pipes[1].fd,&buffer,buffer.count)
                if count > 0 {
                    guard response.count + count <= 64 * 1024 else { throw Failure.worker }
                    response.append(contentsOf:buffer.prefix(count))
                } else if count == 0 {
                    pipes[1].fd = -1
                } else if errno != EAGAIN && errno != EINTR { throw Failure.worker }
            }
        }
    }
}
