import CryptoKit
import Darwin
import Foundation
import LocalAuthentication
import Security

struct BiometricEnvelope: Codable {
    let version: Int
    let wrappedPrivateKey, encapsulatedKey, ciphertext: Data

    static func seal(_ password: Data, for key: P256.KeyAgreement.PublicKey, representation: Data,
                     info: Data) throws -> Self {
        var sender = try HPKE.Sender(recipientKey:key,ciphersuite:.P256_SHA256_AES_GCM_256,info:info)
        return try Self(version:1,wrappedPrivateKey:representation,encapsulatedKey:sender.encapsulatedKey,
                        ciphertext:sender.seal(password))
    }

    func open<K: HPKEDiffieHellmanPrivateKey>(with key: K, info: Data) throws -> Data {
        var recipient = try HPKE.Recipient(privateKey:key,ciphersuite:.P256_SHA256_AES_GCM_256,
                                           info:info,encapsulatedKey:encapsulatedKey)
        return try recipient.open(ciphertext)
    }
}

protocol BiometricDevice {
    func availabilityIssue() -> String?
    func authenticate(_ context: LAContext, reason: String) throws
    func protect(_ password: Data, context: LAContext, info: Data) throws -> BiometricEnvelope
    func recover(_ envelope: BiometricEnvelope, context: LAContext, info: Data) throws -> Data
}

struct TouchIDDevice: BiometricDevice {
    func availabilityIssue() -> String? {
        guard SecureEnclave.isAvailable else { return "This Mac’s Secure Enclave is unavailable." }
        let context = LAContext()
        guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics,error:nil), context.biometryType == .touchID else {
            return "Touch ID is unavailable. Check Touch ID in System Settings or use your library password."
        }
        return nil
    }

    func authenticate(_ context: LAContext, reason: String) throws {
        var error: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics,error:&error), context.biometryType == .touchID else {
            throw error ?? BiometricCredential.Issue("Touch ID is unavailable. Use your library password.")
        }
        context.localizedReason = reason
        // Callers run enrollment and unlock on their worker queue. LA completes on its own queue.
        let result = AuthResult()
        context.evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics,localizedReason:reason) { ok, error in
            result.finish(ok,error)
        }
        try result.wait()
    }

    private final class AuthResult: @unchecked Sendable {
        // DispatchSemaphore publishes the single reply from LocalAuthentication to the waiting worker.
        let ready = DispatchSemaphore(value:0)
        private var result: Result<Void,Error> = .failure(LAError(.appCancel))
        func finish(_ ok: Bool, _ error: Error?) {
            result = ok ? .success(()) : .failure(error ?? BiometricCredential.Issue("Touch ID did not verify your fingerprint."))
            ready.signal()
        }
        func wait() throws {
            ready.wait()
            try result.get()
        }
    }

    func protect(_ password: Data, context: LAContext, info: Data) throws -> BiometricEnvelope {
        var error: Unmanaged<CFError>?
        guard let acl = SecAccessControlCreateWithFlags(nil,kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
                                                        [.privateKeyUsage,.biometryCurrentSet],&error) else {
            throw error?.takeRetainedValue() as Error? ?? BiometricCredential.Issue("Touch ID protection is unavailable.")
        }
        let key = try SecureEnclave.P256.KeyAgreement.PrivateKey(accessControl:acl,authenticationContext:context)
        return try BiometricEnvelope.seal(password,for:key.publicKey,representation:key.dataRepresentation,info:info)
    }

    func recover(_ envelope: BiometricEnvelope, context: LAContext, info: Data) throws -> Data {
        let key = try SecureEnclave.P256.KeyAgreement.PrivateKey(dataRepresentation:envelope.wrappedPrivateKey,
                                                               authenticationContext:context)
        return try envelope.open(with:key,info:info)
    }
}

// A separate instance per UI gesture keeps cancellation terminal, even if the worker hasn't started.
// Only the Secure Enclave's opaque key representation and authenticated ciphertext are persisted.
final class BiometricCredential: @unchecked Sendable {
    struct Issue: LocalizedError {
        let message: String
        init(_ message: String) { self.message = message }
        var errorDescription: String? { message }
    }

    private let directory: URL, name: String, info: Data, device: BiometricDevice
    private let lock = NSLock()
    private var current: LAContext?, cancelled = false
    private static let maxEnvelope = 64 * 1024

    convenience init(controlDirectory: URL, vaultID: UUID) {
        self.init(controlDirectory:controlDirectory,vaultID:vaultID,device:TouchIDDevice())
    }
    init(controlDirectory: URL, vaultID: UUID, device: BiometricDevice) {
        directory = controlDirectory
        let id = vaultID.uuidString.lowercased()
        name = "TouchID-" + id + ".json"
        info = Data(("Virtue vault unlock v1/" + id).utf8)
        self.device = device
    }

    func availabilityIssue() -> String? { device.availabilityIssue() }

    private func withDirectory<T>(_ work: (Int32) throws -> T) throws -> T {
        let fd = open(directory.path,O_RDONLY | O_NOFOLLOW | O_DIRECTORY | O_CLOEXEC)
        guard fd >= 0 else { throw Issue("The local vault folder is unavailable.") }
        defer { close(fd) }
        var st = stat()
        guard fstat(fd,&st) == 0, st.st_uid == geteuid(), st.st_mode & 0o077 == 0 else {
            throw Issue("Touch ID needs a vault folder private to this Mac account.")
        }
        return try work(fd)
    }

    var isEnabled: Bool {
        (try? withDirectory { dir in
            var st = stat()
            return fstatat(dir,name,&st,AT_SYMLINK_NOFOLLOW) == 0 && st.st_mode & S_IFMT == S_IFREG
        }) == true
    }

    static func wasCancelled(_ error: Error) -> Bool {
        let e = error as NSError
        if e.domain == NSOSStatusErrorDomain { return e.code == Int(errSecUserCanceled) }
        return e.domain == LAError.errorDomain && [LAError.Code.userCancel,.appCancel,.systemCancel,.userFallback,.invalidContext].contains { $0.rawValue == e.code }
    }

    private func begin() throws -> LAContext {
        try lock.withLock {
            guard !cancelled else { throw LAError(.appCancel) }
            guard current == nil else { throw Issue("A Touch ID request is already in progress.") }
            let context = LAContext()
            context.localizedFallbackTitle = ""
            context.touchIDAuthenticationAllowableReuseDuration = 0
            current = context
            return context
        }
    }

    private func finish(_ context: LAContext) {
        lock.withLock { if current === context { current = nil } }
        context.invalidate()
    }
    func cancel() {
        let old = lock.withLock {
            cancelled = true
            let old = current
            current = nil
            return old
        }
        old?.invalidate()
    }
    private func assertActive(_ context: LAContext) throws {
        guard !cancelled, current === context else { throw LAError(.appCancel) }
    }

    func enable(password: String) throws {
        guard !password.isEmpty, password.utf8.count <= 512, !password.utf8.contains(0) else { throw Issue("Enter your library password.") }
        let context = try begin()
        defer { finish(context) }
        try device.authenticate(context,reason:"Enable Touch ID for your Virtue library.")
        var bytes = Data(password.utf8)
        defer { bytes.resetBytes(in:0..<bytes.count) }
        let envelope = try device.protect(bytes,context:context,info:info)
        var verified = try device.recover(envelope,context:context,info:info)
        defer { verified.resetBytes(in:0..<verified.count) }
        guard verified == bytes else { throw Issue("The Secure Enclave could not verify this credential.") }
        let encoded = try JSONEncoder().encode(envelope)
        try lock.withLock {
            try assertActive(context)
            try write(encoded)
        }
    }

    func unlockPassword() throws -> String {
        let context = try begin()
        defer { finish(context) }
        let encoded = try read()
        guard let envelope = try? JSONDecoder().decode(BiometricEnvelope.self,from:encoded), envelope.version == 1 else {
            throw Issue("The Touch ID credential could not be read. Use your library password.")
        }
        try device.authenticate(context,reason:"Unlock your Virtue library.")
        var clear = try device.recover(envelope,context:context,info:info)
        defer { clear.resetBytes(in:0..<clear.count) }
        return try lock.withLock {
            try assertActive(context)
            guard !clear.isEmpty, clear.count <= 512, !clear.contains(0), let password = String(data:clear,encoding:.utf8) else {
                throw Issue("The Touch ID credential could not be opened. Use your library password.")
            }
            return password
        }
    }

    func disable() throws {
        cancel()
        try withDirectory { dir in
            if unlinkat(dir,name,0) != 0 && errno != ENOENT { throw Issue("The Touch ID credential could not be removed.") }
        }
    }

    private func read() throws -> Data {
        try withDirectory { dir in
            let fd = openat(dir,name,O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC)
            guard fd >= 0 else { throw Issue("The Touch ID credential is unavailable. Use your library password.") }
            defer { close(fd) }
            var st = stat()
            guard fstat(fd,&st) == 0, st.st_mode & S_IFMT == S_IFREG, st.st_nlink == 1,
                  st.st_uid == geteuid(), st.st_mode & 0o077 == 0, st.st_size > 0, st.st_size <= Self.maxEnvelope else {
                throw Issue("The local Touch ID credential is invalid.")
            }
            let handle = FileHandle(fileDescriptor:fd,closeOnDealloc:false)
            guard let data = try handle.read(upToCount:Self.maxEnvelope+1), data.count == st.st_size else { throw Issue("The Touch ID credential changed. Try again.") }
            return data
        }
    }

    private func write(_ data: Data) throws {
        guard !data.isEmpty, data.count <= Self.maxEnvelope else { throw Issue("The Touch ID credential is invalid.") }
        try withDirectory { dir in
            let temp = ".TouchID-" + UUID().uuidString
            let fd = openat(dir,temp,O_CREAT | O_EXCL | O_WRONLY | O_NOFOLLOW | O_CLOEXEC,0o600)
            guard fd >= 0 else { throw Issue("The Touch ID credential could not be saved.") }
            defer { close(fd); unlinkat(dir,temp,0) }
            try FileHandle(fileDescriptor:fd,closeOnDealloc:false).write(contentsOf:data)
            var tempURL = directory.appendingPathComponent(temp)
            var attributes = URLResourceValues()
            attributes.isExcludedFromBackup = true
            try tempURL.setResourceValues(attributes)
            guard fsync(fd) == 0, renameat(dir,temp,dir,name) == 0 else { throw Issue("The Touch ID credential could not be saved.") }
        }
    }
}
