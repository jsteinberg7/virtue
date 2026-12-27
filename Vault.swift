import Foundation
import Darwin
import CryptoKit

final class JournalVault {
    static let maximumPasswordBytes = 512
    private let files = FileManager.default
    let legacy: URL
    let control: URL
    private var lease: Int32 = -1
    private var mountWatcher: DiskMountWatch?
    // Only a verified mount may supply a password for automatic snapshots.
    // Backup workers drain before detach, including the final save on quit.
    private(set) var backupCredential: (id: UUID, password: String)?
    func forgetBackupCredential() { backupCredential = nil }
    var sessionOpen = false
    var transitioning = false
    var autoLockPending = false
    var lockCheckScheduled = false
    private var unencryptedChoice: URL { control.appendingPathComponent("Continue unencrypted") }
    var choseUnencrypted: Bool { exists(unencryptedChoice) }
    private var image: URL { control.appendingPathComponent("Library.sparsebundle") }
    private var rotating: URL { control.appendingPathComponent("Rotating.sparsebundle") }
    private var preparing: URL { control.appendingPathComponent("Preparing.sparsebundle") }
    private var mount: URL { control.appendingPathComponent("Mounted", isDirectory: true) }
    private var enabledMarker: URL { control.appendingPathComponent("Enabled") }
    private var migration: URL { control.appendingPathComponent("Migration") }
    private var verifiedRetirement: URL { control.appendingPathComponent("Retirement verified") }
    private var retired: URL { control.appendingPathComponent("Verified original pending removal") }
    private var encryptedRoot: URL { mount.appendingPathComponent("Library", isDirectory: true) }

    init(legacy: URL) {
        self.legacy = legacy
        control = legacy.deletingLastPathComponent().appendingPathComponent(legacy.lastPathComponent + ".vault", isDirectory: true)
    }
    deinit {
        mountWatcher?.finish()
        if lease >= 0 { close(lease) }
    }
    var protected: Bool { exists(image) || exists(enabledMarker) }
    // Bind local biometric enrollment to the image itself, even when a different
    // encrypted library later occupies the same path. Reading this never mounts it.
    var touchIDIdentifier: UUID? { identifier(of:image) }
    private func identifier(of image:URL) -> UUID? {
        var imageInfo = stat()
        guard lease >= 0, lstat(image.path, &imageInfo) == 0,
              (imageInfo.st_mode & S_IFMT) == S_IFDIR, imageInfo.st_uid == geteuid(),
              let volume = try? image.resourceValues(forKeys: [.volumeUUIDStringKey]).volumeUUIDString
        else { return nil }
        let created = imageInfo.st_birthtimespec
        let identity = "\(volume):\(imageInfo.st_ino):\(created.tv_sec):\(created.tv_nsec)"
        return SHA256.hash(data: Data(identity.utf8)).withUnsafeBytes {
            UUID(uuid: $0.loadUnaligned(as: uuid_t.self))
        }
    }
    var canSnapshot: Bool { sessionOpen && !transitioning && (!protected || isMounted) }
    var accessible: Bool { canSnapshot && !autoLockPending }
    var needsEject: Bool { lease >= 0 && isMounted }
    var root: URL { protected ? encryptedRoot : legacy }
    private func exists(_ url: URL) -> Bool { files.fileExists(atPath: url.path) }
    private var isMounted: Bool {
        var child = stat(), parent = stat()
        return stat(mount.path, &child) == 0 && stat(control.path, &parent) == 0 && child.st_dev != parent.st_dev
    }
    struct Issue: LocalizedError {
        let errorDescription: String?
        init(_ text: String) { errorDescription = text }
    }

    func begin(preview: Bool = false) throws {
        try files.createDirectory(at: control, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let handle = open(control.appendingPathComponent("Session.lock").path, O_CREAT | O_RDWR | O_CLOEXEC | O_NOFOLLOW, 0o600)
        guard handle >= 0 else { throw Issue("Virtue could not open the library’s session lock.") }
        guard flock(handle, LOCK_EX | LOCK_NB) == 0 else {
            close(handle)
            throw Issue("Another copy of Virtue is using this library. Quit that copy first.")
        }
        lease = handle
        // A crashed process may have left its volume mounted. Demand fresh authentication on relaunch.
        if protected || exists(preparing) || exists(rotating) || isMounted { try detach() }
        if exists(rotating) && !exists(image) { throw Issue("Virtue found an interrupted password change. Keep the encrypted library folder for recovery.") }
        sessionOpen = !protected && (preview || choseUnencrypted)
    }

    func useUnencryptedLibrary() throws {
        guard lease >= 0, !protected else { throw Issue("The protected library requires its password.") }
        try Data().write(to: unencryptedChoice, options: .atomic)
        sessionOpen = true
    }

    private func attachedDevices() throws -> [String] {
        let data = try DiskImage.run(["info", "-plist"])
        guard let plist = try PropertyListSerialization.propertyList(from: data, format: nil) as? [String:Any],
              let images = plist["images"] as? [[String:Any]] else { throw Issue("macOS could not verify the library’s mount state.") }
        let owned = Set([image, preparing, rotating].map { $0.resolvingSymlinksInPath().path })
        return images.compactMap { entry in
            guard let path = entry["image-path"] as? String, owned.contains(URL(fileURLWithPath:path).resolvingSymlinksInPath().path),
                  let entities = entry["system-entities"] as? [[String:Any]] else { return nil }
            return entities.compactMap { $0["dev-entry"] as? String }.first
        }
    }

    func detach() throws {
        forgetBackupCredential()
        guard lease >= 0 else { return }
        for device in try attachedDevices() {
            do {
                try DiskImage.run(["detach", device])
            } catch let error as NSError where error.domain == "Virtue.DiskImage" &&
                    error.localizedDescription.hasSuffix(" - " + String(cString: strerror(EBUSY))) {
                // WebKit releases file descriptors asynchronously. Recheck ownership
                // before retrying, since macOS may have reassigned the device name.
                Thread.sleep(forTimeInterval: 0.35)
                if try attachedDevices().contains(device) {
                    try DiskImage.run(["detach", device])
                }
            }
        }
        guard !isMounted else { throw Issue("The encrypted volume is still mounted. Close files open on it and try locking again.") }
        mountWatcher?.finish()
        mountWatcher = nil
    }

    private func attach(_ bundle: URL, password: String) throws {
        try files.createDirectory(at: mount, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        guard !isMounted, try files.contentsOfDirectory(atPath: mount.path).isEmpty else {
            throw Issue("The library mount folder is in use. Close files open on it and try again.")
        }
        _ = try DiskImage.run(["attach", "-stdinpass", "-nobrowse", "-noautoopen", "-owners", "on",
                               "-mountpoint", mount.path, bundle.path], password: password)
        guard isMounted else { throw Issue("macOS did not mount the encrypted library.") }
        mountWatcher = try DiskMountWatch(mount: mount, lease: lease)
        var destination = mount
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try destination.setResourceValues(values)
    }

    private func checkSource() throws {
        let keys: [URLResourceKey] = [.isDirectoryKey, .isRegularFileKey, .isSymbolicLinkKey]
        func check(_ item: URL) throws {
            let info = try item.resourceValues(forKeys: Set(keys))
            guard info.isSymbolicLink != true else { throw Issue("The Virtue data folder contains a symbolic link. Move the link out before enabling protection.") }
            if info.isDirectory == true {
                for child in try files.contentsOfDirectory(at: item, includingPropertiesForKeys: keys) { try check(child) }
            } else if info.isRegularFile != true { throw Issue("The Virtue data folder contains an unsupported file.") }
        }
        try check(legacy)
    }

    func enable(password: String, forBackups: Bool = false) throws {
        guard lease >= 0, !protected, !exists(retired), !exists(verifiedRetirement) else { throw Issue("The journal library is unavailable for migration.") }
        if let error = DiskImage.newPasswordError(password, maximumBytes: Self.maximumPasswordBytes) { throw Issue(error) }
        let hasOriginal = exists(legacy)
        if hasOriginal { try checkSource() }
        do {
            if exists(preparing) {
                try detach()
                try files.removeItem(at: preparing)
            }
            _ = try DiskImage.run(["create", "-type", "SPARSEBUNDLE", "-fs", "APFS", "-size", "256g", "-volname", "Virtue",
                                   "-nospotlight", "-encryption", "AES-256", "-stdinpass", preparing.path], password: password)
            try attach(preparing, password: password)
            if hasOriginal {
                try files.copyItem(at: legacy, to: encryptedRoot)
                guard files.contentsEqual(atPath: legacy.path, andPath: encryptedRoot.path) else {
                    throw Issue("The encrypted copy did not match the original. Virtue kept your original library.")
                }
            } else {
                try files.createDirectory(at: encryptedRoot, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
            }
            try detach()
            if hasOriginal { try Data().write(to: migration, options: .atomic) }
            else if exists(migration) { try files.removeItem(at: migration) }
            // Publish the completed, unmounted image atomically before retiring the plaintext source.
            try files.moveItem(at: preparing, to: image)
            try unlock(password: password, forBackups:forBackups)
        } catch {
            try detach()
            throw error
        }
    }

    // Store identities only. If Virtue quits just after the swap, finish
    // linking automatic backups before the next editor session can start.
    private var backupChange: URL { control.appendingPathComponent("Backup password transition") }
    struct PasswordTransition: Codable {
        let previous: UUID
        let updated: UUID
    }
    func pendingBackupChange() throws -> PasswordTransition? {
        guard exists(backupChange) else { return nil }
        let change = try JSONDecoder().decode(PasswordTransition.self, from:Data(contentsOf:backupChange))
        guard change.updated == touchIDIdentifier else {
            if change.previous == touchIDIdentifier { try completeBackupChange() }
            return nil
        }
        return change
    }
    func completeBackupChange() throws { try files.removeItem(at:backupChange) }

    // Only change a detached, encrypted copy. A crash on either side of the
    // atomic swap leaves a verified library at the normal location.
    func changePassword(from current: String, to next: String, forBackups: Bool) throws {
        guard !sessionOpen, let original = touchIDIdentifier, !exists(migration), !exists(rotating) else {
            throw Issue("Unlock the library again before changing its password.")
        }
        guard !current.isEmpty, current.utf8.count <= Self.maximumPasswordBytes, !current.utf8.contains(0) else {
            throw Issue("Enter your current password.")
        }
        if let error = DiskImage.newPasswordError(next, maximumBytes: Self.maximumPasswordBytes) { throw Issue(error) }
        guard !current.utf8.elementsEqual(next.utf8) else { throw Issue("Choose a different password.") }
        try detach()
        do {
            try files.copyItem(at:image, to:rotating)
            do {
                try DiskImage.run(["chpass", rotating.path, "-oldstdinpass", "-newstdinpass"],
                                  password:current, newPassword:next)
            } catch {
                throw Issue("Password unchanged. Check your current password and try again.")
            }
            try attach(rotating, password:next)
            guard exists(encryptedRoot) else { throw Issue("The new password could not be verified.") }
            try detach()
            if forBackups {
                guard let updated = identifier(of:rotating), updated != original else {
                    throw Issue("Couldn’t identify the new library for automatic backups.")
                }
                let change = PasswordTransition(previous:original, updated:updated)
                try JSONEncoder().encode(change).write(to:backupChange, options:.atomic)
            }
            guard renamex_np(image.path, rotating.path, UInt32(RENAME_SWAP)) == 0 else {
                throw POSIXError(POSIXErrorCode(rawValue:errno) ?? .EIO)
            }
        } catch {
            try detach()
            if exists(rotating) { try files.removeItem(at:rotating) }
            throw error
        }
        do {
            try unlock(password:next, forBackups:forBackups)
        } catch {
            throw Issue("Password changed. Unlock with your new password to finish. " + error.localizedDescription)
        }
    }

    func unlock(password: String, forBackups: Bool = false) throws {
        guard lease >= 0, exists(image) else { throw Issue("The encrypted library image is missing. Restore it from a backup to unlock.") }
        guard !password.isEmpty, password.utf8.count <= Self.maximumPasswordBytes, !password.utf8.contains(0) else { throw Issue("Enter your library password.") }
        try detach()
        do {
            try attach(image, password: password)
            guard exists(encryptedRoot) else { throw Issue("The encrypted volume does not contain a Virtue library.") }
            // Discard an interrupted staging copy or the old bundle only
            // after authenticating and checking the published library.
            if exists(rotating) { try files.removeItem(at:rotating) }
            if !exists(enabledMarker) { try Data().write(to: enabledMarker, options: .atomic) }
            if exists(migration) {
                if exists(legacy) {
                    guard !exists(retired), !exists(verifiedRetirement), files.contentsEqual(atPath: legacy.path, andPath: encryptedRoot.path) else {
                        throw Issue("The original library changed during migration. Both copies were kept. Move the original data folder to a safe location before unlocking again.")
                    }
                    try files.moveItem(at: legacy, to: retired)
                }
                if exists(retired) {
                    // Recheck after the rename in case another process changed the original just before it moved.
                    if !exists(verifiedRetirement) {
                        guard files.contentsEqual(atPath: retired.path, andPath: encryptedRoot.path) else {
                            if !exists(legacy) { try files.moveItem(at: retired, to: legacy) }
                            throw Issue("The original library changed during migration. Both copies were kept.")
                        }
                        try Data().write(to: verifiedRetirement, options: .atomic)
                    }
                    try files.removeItem(at: retired)
                }
                if exists(verifiedRetirement) { try files.removeItem(at: verifiedRetirement) }
                try files.removeItem(at: migration)
            }
            if exists(unencryptedChoice) { try files.removeItem(at: unencryptedChoice) }
            if forBackups, let id = touchIDIdentifier { backupCredential = (id,password) }
        } catch {
            try detach()
            throw error
        }
    }
}
