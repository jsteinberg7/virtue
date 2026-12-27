import CryptoKit
import Foundation
import LocalAuthentication
import Security

@main struct BiometricCredentialCheck {
    final class Device: BiometricDevice {
        var permitsFingerprint = true, enrollment = 1, count = 0
        var afterSeal: (() -> Void)?
        private var keys = [Data:(P256.KeyAgreement.PrivateKey,Int)]()
        func availabilityIssue() -> String? { nil }
        func authenticate(_ context: LAContext, reason: String) throws {
            count += 1
            precondition(context.localizedFallbackTitle == "" && context.touchIDAuthenticationAllowableReuseDuration == 0)
            guard permitsFingerprint else { throw LAError(.userCancel) }
        }
        func protect(_ password: Data, context: LAContext, info: Data) throws -> BiometricEnvelope {
            let key = P256.KeyAgreement.PrivateKey(), id = Data(UUID().uuidString.utf8)
            keys[id] = (key,enrollment)
            let sealed = try BiometricEnvelope.seal(password,for:key.publicKey,representation:id,info:info)
            afterSeal?()
            return sealed
        }
        func recover(_ envelope: BiometricEnvelope, context: LAContext, info: Data) throws -> Data {
            guard let (key,original) = keys[envelope.wrappedPrivateKey], original == enrollment else { throw LAError(.authenticationFailed) }
            return try envelope.open(with:key,info:info)
        }
    }

    static func fails(_ body: () throws -> Void) -> Error {
        do { try body(); fatalError("Expected failure") } catch { return error }
    }

    static func checkRecoveryPackage(_ dir: URL) throws {
        let device = Device()
        let image = dir.appendingPathComponent("Synthetic.dmg")
        let file = dir.appendingPathComponent("Recovery Password.virtuekey")
        precondition(BackupRecovery.adjacent(to: image) == nil)
        let password = UUID().uuidString
        let info = Data("com.local.virtue.recovery-password.hpke.v1/2026-12-11".utf8)
        let envelope = try device.protect(Data(password.utf8), context: LAContext(), info: info)
        let package: [String: Any] = [
            "version": 1, "key": envelope.wrappedPrivateKey.base64EncodedString(),
            "encapsulation": envelope.encapsulatedKey.base64EncodedString(),
            "sealed": envelope.ciphertext.base64EncodedString()
        ]
        try JSONSerialization.data(withJSONObject: package).write(to: file)
        guard let recovery = BackupRecovery.adjacent(to: image) else { fatalError("Missing recovery envelope") }
        let recovered = try recovery.password(using: device)
        precondition(recovered == password)
        _ = fails { _ = try recovery.password(using: Device()) }
        let other = dir.appendingPathComponent("other")
        try FileManager.default.moveItem(at: file, to: other)
        try FileManager.default.createSymbolicLink(at: file, withDestinationURL: other)
        precondition(BackupRecovery.adjacent(to: image) == nil)
        try FileManager.default.removeItem(at: file)
        try Data(repeating: 1, count: 32769).write(to: file)
        precondition(BackupRecovery.adjacent(to: image) == nil)
    }

    static func main() throws {
        if CommandLine.arguments.contains("--hardware-probe") {
            try hardwareProbe()
            return
        }
        let files = FileManager.default, dir = files.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try files.createDirectory(at:dir,withIntermediateDirectories:false,attributes:[.posixPermissions:0o700])
        defer { try? files.removeItem(at:dir) }
        let recoveryDir = dir.appendingPathComponent("recovery")
        try files.createDirectory(at: recoveryDir, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        try checkRecoveryPackage(recoveryDir)
        try files.removeItem(at: recoveryDir)
        let id = UUID(), otherID = UUID(), device = Device()
        func store(_ vault: UUID = id) -> BiometricCredential { BiometricCredential(controlDirectory:dir,vaultID:vault,device:device) }
        let password = "synthetic library password", first = store()
        precondition(!first.isEnabled && first.availabilityIssue() == nil)
        try first.enable(password:password)
        let file = dir.appendingPathComponent("TouchID-" + id.uuidString.lowercased() + ".json")
        let other = dir.appendingPathComponent("TouchID-" + otherID.uuidString.lowercased() + ".json")
        let original = try Data(contentsOf:file)
        precondition(!original.contains(Data(password.utf8)) && !original.contains(Data(Data(password.utf8).base64EncodedString().utf8)))
        let attrs = try files.attributesOfItem(atPath:file.path)
        precondition((attrs[.posixPermissions] as? NSNumber)?.intValue == 0o600)
        let excluded = try file.resourceValues(forKeys:[.isExcludedFromBackupKey]).isExcludedFromBackup
        precondition(excluded == true && first.isEnabled && !store(otherID).isEnabled)
        let unlocked = try store().unlockPassword()
        precondition(unlocked == password && device.count == 2)

        device.permitsFingerprint = false
        let denial = fails { _ = try store().unlockPassword() }
        precondition(BiometricCredential.wasCancelled(denial))
        _ = fails { try store().enable(password:"changed") }
        device.permitsFingerprint = true
        device.enrollment += 1
        _ = fails { _ = try store().unlockPassword() }
        device.enrollment -= 1
        _ = fails { _ = try BiometricCredential(controlDirectory:dir,vaultID:id,device:Device()).unlockPassword() }
        try files.copyItem(at:file,to:other)
        _ = fails { _ = try store(otherID).unlockPassword() }

        let json = try JSONDecoder().decode(BiometricEnvelope.self,from:original)
        var flipped = json.ciphertext
        flipped[0] ^= 1
        let invalid = BiometricEnvelope(version:1,wrappedPrivateKey:json.wrappedPrivateKey,encapsulatedKey:json.encapsulatedKey,ciphertext:flipped)
        try JSONEncoder().encode(invalid).write(to:file)
        _ = fails { _ = try store().unlockPassword() }
        try original.write(to:file)
        let stale = store()
        device.afterSeal = { stale.cancel() }
        let cancellation = fails { try stale.enable(password:"wrong candidate") }
        device.afterSeal = nil
        precondition(BiometricCredential.wasCancelled(cancellation))
        let preserved = try Data(contentsOf:file)
        precondition(preserved == original)
        _ = fails { _ = try stale.unlockPassword() }
        let before = device.count, cancelledBeforeStart = store()
        cancelledBeforeStart.cancel()
        _ = fails { try cancelledBeforeStart.enable(password:password) }
        precondition(device.count == before)
        try store().disable()
        precondition(!store().isEnabled)
        try files.createSymbolicLink(at:file,withDestinationURL:other)
        _ = fails { _ = try store().unlockPassword() }
        try store().disable()
        precondition(files.fileExists(atPath:other.path))
        try files.linkItem(at:other,to:file)
        _ = fails { _ = try store().unlockPassword() }
        try store().disable()
        try store().disable()
        let remaining = try files.contentsOfDirectory(atPath:dir.path)
        precondition(remaining == [other.lastPathComponent])
        print("PASS biometric-only gate, hardware-bound envelope model, vault isolation, HPKE authentication, enrollment changes, cancellation, atomic replacement, permissions, backup exclusion, symlinks/hardlinks and removal")
    }

    static func hardwareProbe() throws {
        // A throwaway Secure Enclave key and a synthetic string only. Every context
        // disallows UI and no credential is persisted to the user's vault or Keychain.
        let device = TouchIDDevice()
        guard device.availabilityIssue() == nil else { print("SKIP Touch ID unavailable"); return }
        let noUI = LAContext()
        noUI.interactionNotAllowed = true
        defer { noUI.invalidate() }
        let info = Data(UUID().uuidString.utf8)
        let envelope = try device.protect(Data("synthetic probe".utf8),context:noUI,info:info)
        let cold = LAContext()
        cold.interactionNotAllowed = true
        cold.touchIDAuthenticationAllowableReuseDuration = 0
        defer { cold.invalidate() }
        let denied = fails { _ = try device.recover(envelope,context:cold,info:info) } as NSError
        // Prove that this ad-hoc executable can use a restored SEP key with the same
        // HPKE cipher. Only this throwaway control key lacks biometric requirements.
        guard let access = SecAccessControlCreateWithFlags(nil,kSecAttrAccessibleWhenUnlockedThisDeviceOnly,[.privateKeyUsage],nil) else {
            fatalError("Could not create synthetic control ACL")
        }
        let control = try SecureEnclave.P256.KeyAgreement.PrivateKey(accessControl:access,authenticationContext:cold)
        let sample = Data("unrestricted synthetic control".utf8)
        let sealed = try BiometricEnvelope.seal(sample,for:control.publicKey,representation:control.dataRepresentation,info:info)
        let restored = try SecureEnclave.P256.KeyAgreement.PrivateKey(dataRepresentation:sealed.wrappedPrivateKey,authenticationContext:cold)
        let clear = try sealed.open(with:restored,info:info)
        precondition(clear == sample)
        print("Protected operation refused with " + denied.domain + " (" + String(denied.code) + ").")
        print("PASS synthetic device-bound HPKE envelope created by ad-hoc process; unprompted decrypt rejected by Secure Enclave")
    }
}
