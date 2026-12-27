import Darwin
import Foundation
import LocalAuthentication

// Version 1 recovery packages keep the Secure Enclave envelope beside the disk image.
// The original recovery helper used these field names and this exact HPKE info string.
struct BackupRecovery: Codable {
    let version: Int
    let key: Data
    let encapsulation: Data
    let sealed: Data
    static let info = Data("com.local.virtue.recovery-password.hpke.v1/2026-12-11".utf8)

    static func adjacent(to image: URL) -> Self? {
        let directory = image.deletingLastPathComponent()
        let dir = open(directory.path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        guard dir >= 0 else { return nil }
        defer { close(dir) }
        var st = stat()
        guard fstat(dir, &st) == 0, st.st_uid == geteuid(), st.st_mode & 0o022 == 0 else { return nil }
        let fd = openat(dir, "Recovery Password.virtuekey", O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC)
        guard fd >= 0 else { return nil }
        defer { close(fd) }
        guard fstat(fd, &st) == 0, st.st_mode & S_IFMT == S_IFREG, st.st_uid == geteuid(),
              st.st_size > 0, st.st_size <= 32768 else { return nil }
        let file = FileHandle(fileDescriptor: fd, closeOnDealloc: false)
        guard let data = try? file.read(upToCount: Int(st.st_size)), data.count == st.st_size,
              let package = try? JSONDecoder().decode(Self.self, from: data),
              package.version == 1, !package.key.isEmpty, package.encapsulation.count == 65,
              (32...528).contains(package.sealed.count) else { return nil }
        return package
    }

    func password(using device: BiometricDevice = TouchIDDevice()) throws -> String {
        let auth = LAContext()
        defer { auth.invalidate() }
        auth.localizedReason = "Unlock the selected Virtue backup and restore it as a copy."
        let envelope = BiometricEnvelope(version: version, wrappedPrivateKey: key,
                                         encapsulatedKey: encapsulation, ciphertext: sealed)
        var bytes = try device.recover(envelope, context: auth, info: Self.info)
        defer { bytes.resetBytes(in: 0..<bytes.count) }
        guard (16...512).contains(bytes.count), bytes.allSatisfy({ (33...126).contains($0) }) else {
            throw CocoaError(.fileReadCorruptFile)
        }
        return String(decoding: bytes, as: UTF8.self)
    }
}
