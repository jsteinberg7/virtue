import CryptoKit
import Darwin
import Foundation

/// Holds the conversion, preview, and media on a temporary encrypted volume until the user chooses a destination.
final class ImportPreviewStorage {
    private let directory: URL
    private var image: URL { directory.appendingPathComponent("Preview.sparseimage") }
    private var mount: URL { directory.appendingPathComponent("Mounted", isDirectory: true) }
    var root: URL { mount.appendingPathComponent("Preview", isDirectory: true) }
    private var watcher: DiskMountWatch?
    private var device: dev_t?

    private init(in parent: URL) {
        directory = parent.appendingPathComponent("VirtuePreview-" + UUID().uuidString, isDirectory: true)
    }

    static func create(in parent: URL = FileManager.default.temporaryDirectory) throws -> ImportPreviewStorage {
        let files = FileManager.default
        let storage = ImportPreviewStorage(in: parent)
        try files.createDirectory(at: storage.directory, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        do {
            let key = SymmetricKey(size: .bits256).withUnsafeBytes { Data($0).base64EncodedString() }
            try files.createDirectory(at: storage.mount, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o500])
            try DiskImage.run(["create", "-type", "SPARSE", "-fs", "APFS", "-size", "64g", "-volname", "Virtue Import Preview",
                               "-nospotlight", "-encryption", "AES-256", "-stdinpass", storage.image.path], password: key)
            try DiskImage.run(["attach", "-private", "-nobrowse", "-noautoopen", "-owners", "on",
                               "-mountpoint", storage.mount.path, "-stdinpass", storage.image.path], password: key)
            guard let device = try storage.mountedDevice() else { throw CocoaError(.fileWriteUnknown) }
            storage.device = device
            storage.watcher = try DiskMountWatch(mount: storage.mount, disposableImage: storage.image)
            // An unexpected eject must never let a converter recreate the staging path on the host disk.
            try files.setAttributes([.posixPermissions: 0o500], ofItemAtPath: storage.directory.path)
            try files.createDirectory(at: storage.root, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
            return storage
        } catch {
            try storage.close()
            throw error
        }
    }

    private func mountedDevice() throws -> dev_t? {
        var disk = stat(), host = stat()
        if lstat(mount.path, &disk) != 0 {
            if errno == ENOENT { return nil }
            throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
        }
        guard lstat(directory.path, &host) == 0 else { throw CocoaError(.fileReadUnknown) }
        return disk.st_dev != host.st_dev ? disk.st_dev : nil
    }

    func close() throws {
        watcher?.finish()
        watcher = nil
        guard FileManager.default.fileExists(atPath: directory.path) else { return }
        // Covers setup errors before the watcher started and retries a failed eject.
        if let current = try mountedDevice() {
            guard current == device else { throw CocoaError(.fileWriteUnknown) }
            try DiskImage.run(["detach", mount.path])
        }
        guard try mountedDevice() == nil else { throw CocoaError(.fileWriteUnknown) }
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: directory.path)
        // Only unlink the backing file and remove empty directories, even after an interrupted mount.
        if rmdir(mount.path) != 0 && errno != ENOENT { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
        if unlink(image.path) != 0 && errno != ENOENT { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
        if rmdir(directory.path) != 0 && errno != ENOENT { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
    }
}
