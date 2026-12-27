import Darwin
import Foundation

@main struct ImportPreviewStorageCheck {
    static let files = FileManager.default

    private static func writablePipes() -> Set<Int32> {
        Set((3..<getdtablesize()).filter { fd in
            var info = stat()
            return fstat(fd, &info) == 0 && (info.st_mode & S_IFMT) == S_IFIFO
                && (fcntl(fd, F_GETFL) & O_ACCMODE) == O_WRONLY
        })
    }

    static func main() throws {
        if CommandLine.arguments.count == 3, CommandLine.arguments[1] == "--child" {
            let parent = URL(fileURLWithPath: CommandLine.arguments[2], isDirectory: true)
            precondition(parent.lastPathComponent.hasPrefix("VirtuePreviewFixture-"))
            let storage = try ImportPreviewStorage.create(in: parent)
            try Data("Fictional entry".utf8).write(to: storage.root.appendingPathComponent("entry.txt"))
            print(storage.root.path); fclose(stdout)
            withExtendedLifetime(storage) { _ = sleep(60) }
            return
        }

        let fixture = files.temporaryDirectory.appendingPathComponent("VirtuePreviewFixture-" + UUID().uuidString, isDirectory: true)
        try files.createDirectory(at: fixture, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        // Leave any unexpected contents intact on failure.
        defer { _ = rmdir(fixture.path) }

        let previousPipes = writablePipes()
        let storage = try ImportPreviewStorage.create(in: fixture)
        let writers = writablePipes().subtracting(previousPipes)
        precondition(!writers.isEmpty && writers.allSatisfy { (fcntl($0, F_GETFD) & FD_CLOEXEC) != 0 })
        let mount = storage.root.deletingLastPathComponent()
        let container = mount.deletingLastPathComponent()
        let image = container.appendingPathComponent("Preview.sparseimage")
        let sample = Data("Fictional text from a protected source".utf8)
        let entry = storage.root.appendingPathComponent("entry.txt")
        try sample.write(to: entry)
        let readBack = try Data(contentsOf: entry)
        precondition(readBack == sample)
        try DiskImage.run(["detach", mount.path])
        let info = try DiskImage.run(["isencrypted", "-plist", image.path])
        let properties = try PropertyListSerialization.propertyList(from: info, format: nil) as? [String: Any]
        precondition(properties?["encrypted"] as? Bool == true)
        do {
            try files.createDirectory(at: storage.root, withIntermediateDirectories: true)
            fatalError("The preview could recreate its directories on unencrypted storage after ejection")
        } catch {}
        // An extra writer simulates an inherited descriptor that prevents pipe EOF until another process exits.
        let retained = writers.map { dup($0) }
        precondition(retained.allSatisfy { $0 >= 0 })
        let finished = DispatchGroup()
        finished.enter()
        DispatchQueue.global().async {
            defer { finished.leave() }
            do { try storage.close() } catch { fatalError("Watcher cleanup failed: \(error)") }
        }
        let result = finished.wait(timeout: .now() + 20)
        for fd in retained { _ = close(fd) }
        finished.wait()
        precondition(result == .success, "Planned ejection waited for unrelated copies of its pipe")
        try storage.close()
        precondition(!files.fileExists(atPath: container.path))

        let child = Process(), output = Pipe()
        child.executableURL = URL(fileURLWithPath: CommandLine.arguments[0])
        child.arguments = ["--child", fixture.path]
        child.standardOutput = output
        try child.run()
        guard let ready = try output.fileHandleForReading.read(upToCount: 4096),
              let path = String(data: ready, encoding: .utf8)?.trimmingCharacters(in: .newlines) else {
            fatalError("The preview child did not start")
        }
        let root = URL(fileURLWithPath: path)
        let disposable = root.deletingLastPathComponent().deletingLastPathComponent()
        precondition(disposable.deletingLastPathComponent().standardizedFileURL.path == fixture.standardizedFileURL.path)
        let heldOpen = try FileHandle(forReadingFrom: root.appendingPathComponent("entry.txt"))
        defer { try? heldOpen.close() }
        precondition(child.isRunning && kill(child.processIdentifier, SIGKILL) == 0)
        child.waitUntilExit()
        precondition(child.terminationReason == .uncaughtSignal && child.terminationStatus == SIGKILL)
        for _ in 0..<300 {
            if !files.fileExists(atPath: disposable.path) { break }
            Thread.sleep(forTimeInterval: 0.1)
        }
        precondition(!files.fileExists(atPath: disposable.path), "Force quit left the journal preview mounted or its encrypted image on disk")
        print("PASS encrypted preview storage, unexpected ejection, inherited writer during shutdown, repeat cleanup, and force-quit cleanup")
    }
}
