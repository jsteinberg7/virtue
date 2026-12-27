import Foundation

// Launch and cancellation share the lock so a worker cannot start hdiutil after a lock request.
final class BackupCancellation: @unchecked Sendable {
    private let lock = NSLock()
    private var cancelled = false
    private var child: Process?

    func check() throws {
        lock.lock()
        defer { lock.unlock() }
        if cancelled { throw CancellationError() }
    }

    func cancel() {
        lock.lock()
        cancelled = true
        let process = child
        lock.unlock()
        if let process, process.isRunning { process.terminate() }
    }

    fileprivate func launch(_ process: Process) throws {
        lock.lock()
        defer { lock.unlock() }
        if cancelled { throw CancellationError() }
        try process.run()
        child = process
    }

    fileprivate func finished() {
        lock.lock()
        child = nil
        lock.unlock()
    }
}

enum DiskImage {
    static let minimumPasswordLength = 4

    static func newPasswordError(_ password: String, confirmation: String? = nil, maximumBytes: Int = 1024) -> String? {
        if password.count < minimumPasswordLength { return "Use at least \(minimumPasswordLength) characters." }
        if password.utf8.count > maximumBytes { return "Use a password of up to \(maximumBytes) UTF-8 bytes." }
        if password.utf8.contains(0) { return "The password contains a null character." }
        if let confirmation, !password.utf8.elementsEqual(confirmation.utf8) { return "The passwords don’t match." }
        return nil
    }

    @discardableResult
    static func run(_ arguments: [String], password: String? = nil, newPassword: String? = nil, cancellation: BackupCancellation? = nil) throws -> Data {
        try cancellation?.check()
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/hdiutil")
        process.arguments = arguments
        let input = Pipe(), output = Pipe()
        process.standardInput = input
        process.standardOutput = output
        // An unlinked stderr file avoids blocking on two full pipes or leaving paths in a log.
        let errorURL = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        guard FileManager.default.createFile(atPath: errorURL.path, contents: nil, attributes: [.posixPermissions: 0o600]) else {
            throw CocoaError(.fileWriteUnknown)
        }
        let errors = try FileHandle(forUpdating: errorURL)
        defer { try? errors.close() }
        try FileManager.default.removeItem(at: errorURL)
        process.standardError = errors
        let inputs = [password, newPassword].compactMap { $0 }
        for password in inputs where password.isEmpty || password.utf8.count > 1024 || password.utf8.contains(0) {
            throw NSError(domain: "Virtue.DiskImage", code: 1, userInfo: [NSLocalizedDescriptionKey: "Enter a password of up to 1,024 bytes."])
        }
        guard fcntl(input.fileHandleForWriting.fileDescriptor, F_SETNOSIGPIPE, 1) == 0 else {
            throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
        }
        if let cancellation { try cancellation.launch(process) }
        else { try process.run() }
        defer { cancellation?.finished() }
        do {
            for password in inputs { try input.fileHandleForWriting.write(contentsOf: Data(password.utf8) + Data([0])) }
            try input.fileHandleForWriting.close()
        } catch {
            try? input.fileHandleForWriting.close()
            if process.isRunning { process.terminate() }
            process.waitUntilExit()
            try cancellation?.check()
            throw error
        }
        let data = output.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        try cancellation?.check()
        guard process.terminationStatus == 0 else {
            try errors.seek(toOffset: 0)
            let detail = String(decoding: try errors.read(upToCount: 2000) ?? Data(), as: UTF8.self)
                .trimmingCharacters(in: .whitespacesAndNewlines)
            throw NSError(domain: "Virtue.DiskImage", code: Int(process.terminationStatus),
                          userInfo: [NSLocalizedDescriptionKey: detail.isEmpty ? "macOS couldn’t finish the disk image operation." : detail])
        }
        return data
    }
}

// The child receives EOF when Virtue exits, including a crash. Only eject the
// volume that occupied this exact mount point when the watcher started.
final class DiskMountWatch {
    private let input: FileHandle
    private let completion: FileHandle
    private let watcher: Process
    init(mount: URL, lease: Int32? = nil, disposableImage: URL? = nil) throws {
        var device = stat()
        guard stat(mount.path, &device) == 0 else { throw CocoaError(.fileReadUnknown) }
        let pipe = Pipe(), done = Pipe(), child = Process()
        for handle in [pipe.fileHandleForReading, pipe.fileHandleForWriting, done.fileHandleForReading, done.fileHandleForWriting] {
            let fd = handle.fileDescriptor, flags = fcntl(fd, F_GETFD)
            guard flags >= 0, fcntl(fd, F_SETFD, flags | FD_CLOEXEC) == 0 else {
                throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
            }
        }
        guard fcntl(pipe.fileHandleForWriting.fileDescriptor, F_SETNOSIGPIPE, 1) == 0 else {
            throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
        }
        child.executableURL = URL(fileURLWithPath:"/bin/sh")
        let script = """
        IFS= read -r ignored
        attempts=0
        while [ "$(/usr/bin/stat -f %d "$1" 2>/dev/null)" = "$2" ]; do
            /usr/bin/hdiutil detach "$1" >/dev/null 2>&1 && break
            if [ "$#" -eq 3 ]; then
                [ "$(/usr/bin/stat -f %d "$1" 2>/dev/null)" = "$2" ] &&
                    /usr/bin/hdiutil detach -force "$1" >/dev/null 2>&1 || exit 1
                break
            fi
            attempts=$((attempts+1))
            [ "$attempts" -ge 5 ] && exit 1
            /bin/sleep 1
        done
        if [ "$#" -eq 3 ]; then
            parent=${1%/*}
            if [ -e "$1" ]; then
                [ "$(/usr/bin/stat -f %d "$1")" = "$(/usr/bin/stat -f %d "$parent")" ] || exit 1
            fi
            /bin/chmod 700 "$parent" || exit 1
            if [ -e "$1" ]; then /bin/rmdir "$1" || exit 1; fi
            /bin/rm -f "$3" && /bin/rmdir "$parent"
        fi
        """
        child.arguments = ["-c",script,"virtue-volume",mount.path,String(device.st_dev)]
        if let disposableImage { child.arguments?.append(disposableImage.path) }
        child.standardInput = pipe.fileHandleForReading
        child.standardOutput = lease.map { FileHandle(fileDescriptor:$0,closeOnDealloc:false) } ?? FileHandle.nullDevice
        child.standardError = done.fileHandleForWriting
        try child.run()
        try? pipe.fileHandleForReading.close()
        try? done.fileHandleForWriting.close()
        input = pipe.fileHandleForWriting
        completion = done.fileHandleForReading
        watcher = child
    }
    func finish() {
        // An ordinary close can proceed even if another process still holds a duplicate writer.
        // EOF on app exit remains the crash signal.
        try? input.write(contentsOf: Data([0x0a]))
        try? input.close()
        // The kernel closes the child's stderr at exit. Waiting here also works while
        // AppKit is inside its termination loop, regardless of Foundation's run-loop mode.
        _ = try? completion.readToEnd()
        try? completion.close()
    }
    deinit { try? input.close() }
}
