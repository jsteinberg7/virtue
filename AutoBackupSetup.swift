import AppKit
import LocalAuthentication
import Security

struct AutoBackupSetupIssue: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

protocol AutoBackupPasswords {
    func save(_ password: String, id: String) throws
    func read(id: String) throws -> String
    func remove(id: String) throws
}

// Only backups with a separate password use Keychain. Each such setup creates
// a fresh item so a pending backup can never borrow another setup's key.
private struct AutoBackupKeychain: AutoBackupPasswords {
    // An upgrade can preserve the exact service for existing Keychain items.
    // Newly configured backups always receive a new ID and the Virtue service.
    let previousServices: [String:String]
    func service(for id:String) -> String {
        if UUID(uuidString:id) != nil, let previous = previousServices[id],
           previous.hasSuffix(".automatic-backup") { return previous }
        return "com.local.virtue.automatic-backup"
    }
    private func query(_ id: String) -> [CFString:Any] {
        [kSecClass:kSecClassGenericPassword, kSecAttrService:service(for:id),
         kSecAttrAccount:id, kSecAttrSynchronizable:false]
    }
    private func check(_ status: OSStatus) throws {
        guard status != errSecSuccess else { return }
        if status == errSecItemNotFound {
            throw AutoBackupSetupIssue("The saved backup password is missing. Set up automatic backups again using your backup password.")
        }
        if [errSecInteractionNotAllowed, errSecAuthFailed, errSecUserCanceled].contains(status) {
            throw AutoBackupSetupIssue("Unlock your login keychain and retry. If access is still denied, set up automatic backups again.")
        }
        throw AutoBackupSetupIssue("Keychain couldn’t access the backup password (\(status)).")
    }
    func save(_ password: String, id: String) throws {
        var item = query(id)
        item[kSecAttrLabel] = "Virtue automatic journal backups"
        item[kSecValueData] = Data(password.utf8)
        try check(SecItemAdd(item as CFDictionary, nil))
    }
    func read(id: String) throws -> String {
        var request = query(id)
        let context = LAContext()
        context.interactionNotAllowed = true
        request[kSecUseAuthenticationContext] = context
        request[kSecReturnData] = true
        request[kSecMatchLimit] = kSecMatchLimitOne
        var result: CFTypeRef?
        try check(SecItemCopyMatching(request as CFDictionary, &result))
        guard let data = result as? Data, let password = String(data:data, encoding:.utf8), !password.isEmpty else {
            throw AutoBackupSetupIssue("The saved backup password could not be read. Set up automatic backups again.")
        }
        return password
    }
    func remove(id: String) throws {
        let status = SecItemDelete(query(id) as CFDictionary)
        if status != errSecItemNotFound { try check(status) }
    }
}

struct AutoBackupDrive {
    let suggestedRoot: URL
    let contains: (URL) -> Bool
    let identity: () -> NSObject?

    static var system: AutoBackupDrive {
        let files = FileManager.default
        let root = files.homeDirectoryForCurrentUser.appendingPathComponent("Library/Mobile Documents/com~apple~CloudDocs", isDirectory:true)
        return AutoBackupDrive(suggestedRoot:root, contains:{ folder in
            let canonical = folder.resolvingSymlinksInPath().standardizedFileURL
            // File Provider metadata also recognizes a nonstandard location selected in Finder.
            func recognized(_ url: URL) -> Bool {
                files.isUbiquitousItem(at:url) ||
                    (url.path == root.standardizedFileURL.path && files.ubiquityIdentityToken != nil)
            }
            if recognized(canonical) { return true }
            // A just-created backups directory can precede its File Provider metadata.
            // Accept only this exact child of an already recognized Drive directory.
            guard canonical.lastPathComponent == "Virtue Backups" else { return false }
            let parent = canonical.deletingLastPathComponent()
            var itemInfo = stat(), parentInfo = stat()
            return recognized(parent) && stat(canonical.path,&itemInfo) == 0 &&
                stat(parent.path,&parentInfo) == 0 && itemInfo.st_dev == parentInfo.st_dev
        }, identity:{ files.ubiquityIdentityToken as? NSObject })
    }
}

final class AutoBackupSetup {
    private struct Configuration: Codable {
        let id: String
        let bookmark: Data
        let folderNumber: UInt64
        let identity: Data?
        // Absent on existing Keychain-backed backups. Never persist the library password.
        var vaultID: UUID?
    }
    private struct State: Codable {
        var current: Configuration?
        var retired: [String] = []
        mutating func replace(with next: Configuration?) {
            if let old = current, old.vaultID == nil { retired.append(old.id) }
            current = next
        }
    }
    private let defaults: UserDefaults
    private let passwords: AutoBackupPasswords
    private let drive: AutoBackupDrive
    private let preference = "Virtue.AutomaticBackup.Configuration.v1"
    private let folderName = "Virtue Backups"
    private let files = FileManager.default

    convenience init(defaults: UserDefaults = .standard) {
        let previous = defaults.dictionary(forKey:"Virtue.PreviousBackupServices") as? [String:String] ?? [:]
        self.init(defaults:defaults, passwords:AutoBackupKeychain(previousServices:previous), drive:.system)
    }
    init(defaults: UserDefaults, passwords: AutoBackupPasswords, drive: AutoBackupDrive) {
        self.defaults = defaults
        self.passwords = passwords
        self.drive = drive
    }
    private var state: State {
        guard let data = defaults.data(forKey:preference), let state = try? PropertyListDecoder().decode(State.self, from:data) else { return State() }
        return state
    }
    private func save(_ state: State) throws {
        defaults.set(try PropertyListEncoder().encode(state), forKey:preference)
    }
    var configurationID: String? { state.current?.id }
    var vaultID: UUID? { state.current?.vaultID }
    var isEnabled: Bool { configurationID != nil }

    private func checkFolder(_ url: URL) throws -> UInt64 {
        guard url.isFileURL, drive.contains(url),
              let attributes = try? files.attributesOfItem(atPath:url.path), attributes[.type] as? FileAttributeType == .typeDirectory,
              let number = attributes[.systemFileNumber] as? NSNumber else {
            throw AutoBackupSetupIssue("The backup folder is unavailable. Turn on iCloud Drive or choose an available folder in iCloud Drive.")
        }
        return number.uint64Value
    }
    private func archivedIdentity() throws -> Data? {
        guard let token = drive.identity(), let coding = type(of:token) as? NSSecureCoding.Type, coding.supportsSecureCoding else { return nil }
        return try NSKeyedArchiver.archivedData(withRootObject:token, requiringSecureCoding:true)
    }
    private func checkIdentity(_ data: Data?) throws {
        guard let data else { return }
        guard let current = drive.identity(),
              let old = try? NSKeyedUnarchiver.unarchivedObject(ofClasses:[current.classForKeyedArchiver ?? current.classForCoder,
                      NSData.self, NSString.self, NSNumber.self, NSUUID.self], from:data) as? NSObject,
              current.isEqual(old) else {
            throw AutoBackupSetupIssue("The iCloud account has changed or is unavailable. Sign in to the original account or set up backups again.")
        }
    }

    // Only explicit setup, password changes and disable gestures may change Keychain.
    func enable(in parent: URL, password: String) throws {
        if let problem = DiskImage.newPasswordError(password) { throw AutoBackupSetupIssue(problem) }
        try enable(in:parent, using:.separate(password))
    }
    func enableForLibrary(_ vaultID: UUID) throws {
        try enable(in:drive.suggestedRoot, using:.library(vaultID))
    }
    private enum Protection {
        case separate(String)
        case library(UUID)
    }
    private func enable(in parent: URL, using protection: Protection) throws {
        let scoped = parent.startAccessingSecurityScopedResource()
        defer { if scoped { parent.stopAccessingSecurityScopedResource() } }
        _ = try checkFolder(parent)
        let account = try archivedIdentity()
        let folder = parent.lastPathComponent == folderName ? parent : parent.appendingPathComponent(folderName, isDirectory:true)
        if !files.fileExists(atPath:folder.path) {
            try files.createDirectory(at:folder, withIntermediateDirectories:false, attributes:[.posixPermissions:0o700])
        }
        let number = try checkFolder(folder)
        let bookmark = try folder.bookmarkData(options:[], includingResourceValuesForKeys:nil, relativeTo:nil)
        let vaultID: UUID?
        switch protection {
        case .library(let id): vaultID = id
        case .separate: vaultID = nil
        }
        let next = Configuration(id:UUID().uuidString, bookmark:bookmark, folderNumber:number, identity:account, vaultID:vaultID)
        var saved = state
        saved.replace(with:next)
        let data = try PropertyListEncoder().encode(saved)
        try checkIdentity(account)
        if case .separate(let password) = protection { try passwords.save(password, id:next.id) }
        defaults.set(data, forKey:preference)
        try? forgetRetired(in:saved)
    }

    // The caller drains backup writers first. Keep the configuration ID so the
    // same archive history and retention policy apply after the password change.
    func useUpdatedLibraryPassword(previousID: UUID, newID: UUID) throws {
        var saved = state
        guard var current = saved.current else { return }
        guard current.vaultID == nil || current.vaultID == previousID || current.vaultID == newID else {
            throw AutoBackupSetupIssue("Automatic backups are linked to a different library.")
        }
        if current.vaultID != newID {
            current.vaultID = newID
            saved.replace(with:current)
            try save(saved)
        }
        try forgetRetired(in:saved)
    }

    private func forgetRetired(in saved: State) throws {
        guard !saved.retired.isEmpty else { return }
        var remaining = [String]()
        let activePasswordID = saved.current?.vaultID == nil ? saved.current?.id : nil
        for id in saved.retired where id != activePasswordID {
            do { try passwords.remove(id:id) } catch { remaining.append(id) }
        }
        try save(State(current:saved.current, retired:remaining))
        if !remaining.isEmpty {
            throw AutoBackupSetupIssue("Keychain still holds a previous backup password. Unlock your login keychain to finish removing it.")
        }
    }
    func disable() throws {
        var saved = state
        saved.replace(with:nil)
        try save(saved)
        try forgetRetired(in:saved)
    }

    func withDestination<T>(expectedID: String, _ work: (URL) throws -> T) throws -> T {
        try withConfiguration(expectedID:expectedID) { folder, _ in try work(folder) }
    }

    private func withConfiguration<T>(expectedID: String, _ work: (URL, Configuration) throws -> T) throws -> T {
        guard let config = state.current, config.id == expectedID else { throw AutoBackupSetupIssue("Automatic backup settings changed.") }
        try checkIdentity(config.identity)
        var stale = false
        guard let folder = try? URL(resolvingBookmarkData:config.bookmark, options:[.withoutUI,.withoutMounting], relativeTo:nil, bookmarkDataIsStale:&stale) else {
            throw AutoBackupSetupIssue("The iCloud backup folder could not be found. Choose the folder again in Settings.")
        }
        let scoped = folder.startAccessingSecurityScopedResource()
        defer { if scoped { folder.stopAccessingSecurityScopedResource() } }
        guard try checkFolder(folder) == config.folderNumber else {
            throw AutoBackupSetupIssue("The iCloud backup folder has been replaced. Choose the folder again in Settings.")
        }
        guard configurationID == expectedID else { throw AutoBackupSetupIssue("Automatic backup settings changed.") }
        return try work(folder, config)
    }

    func withDestinationAndPassword<T>(expectedID: String, libraryCredential: (id: UUID, password: String)? = nil,
                                       _ work: (URL,String) throws -> T) throws -> T {
        try withConfiguration(expectedID:expectedID) { folder, config in
            let password: String
            if let id = config.vaultID {
                guard let credential = libraryCredential, credential.id == id, DiskImage.newPasswordError(credential.password) == nil else {
                    throw AutoBackupSetupIssue("Unlock the library used for these backups or set up backups again for this library.")
                }
                password = credential.password
            } else {
                password = try passwords.read(id:expectedID)
            }
            guard configurationID == expectedID else { throw AutoBackupSetupIssue("Automatic backup settings changed.") }
            return try work(folder, password)
        }
    }

    @MainActor func configure(vaultID: UUID? = nil, needsUnlock: Bool = false, canContinue: () -> Bool = { true }) throws -> Bool {
        var parent = drive.suggestedRoot
        let prompt = NSAlert()
        prompt.messageText = isEnabled ? "Set up automatic backups again" : "Back up automatically to iCloud Drive"
        let password = NSSecureTextField(), confirmation = NSSecureTextField()
        password.placeholderString = "Backup password"
        confirmation.placeholderString = "Confirm backup password"
        password.setAccessibilityLabel("Backup password")
        confirmation.setAccessibilityLabel("Confirm backup password")
        let destination = NSTextField(labelWithString:"")
        destination.lineBreakMode = .byTruncatingMiddle
        destination.font = .systemFont(ofSize:NSFont.smallSystemFontSize)
        let fields = NSStackView(views:[destination])
        if vaultID == nil {
            fields.addArrangedSubview(password)
            fields.addArrangedSubview(confirmation)
        }
        fields.orientation = .vertical
        fields.alignment = .leading
        fields.frame = NSRect(x:0,y:0,width:330,height:vaultID == nil ? 84 : 22)
        for field in fields.views { field.widthAnchor.constraint(equalToConstant:330).isActive = true }
        prompt.accessoryView = fields
        prompt.addButton(withTitle:isEnabled ? "Save" : "Turn On")
        prompt.addButton(withTitle:"Cancel").keyEquivalent = "\u{1b}"
        prompt.addButton(withTitle:"Choose Folder…")
        if vaultID == nil { prompt.window.initialFirstResponder = password }
        func updateDestination() {
            let folder = parent.lastPathComponent == folderName ? parent : parent.appendingPathComponent(folderName)
            destination.stringValue = parent == drive.suggestedRoot ? "iCloud Drive / \(folderName)" : folder.path
            destination.toolTip = folder.path
        }
        updateDestination()
        var copy = vaultID == nil
            ? "Choose a password to restore your journals and copied media on another Mac. It can match your journal password. Virtue saves it in this Mac’s Keychain for automatic backups. Keep a copy you can access elsewhere."
            : "Virtue will encrypt backups with your library password. Keep it somewhere you can access if you lose this Mac. You’ll need it to restore your journals and copied media."
        if needsUnlock { copy += " Virtue will lock your library. Unlock it to start backups." }
        if isEnabled { copy += " Earlier backups keep their original password." }
        prompt.informativeText = copy
        defer { password.stringValue = ""; confirmation.stringValue = "" }
        #if ONBOARDING_TEST
        prompt.layout()
        BackgroundTestUI.show(prompt.window)
        #endif
        while canContinue() {
            switch prompt.runModal() {
            case .alertFirstButtonReturn:
                guard canContinue() else { return false }
                if vaultID == nil, let error = DiskImage.newPasswordError(password.stringValue, confirmation:confirmation.stringValue) {
                    prompt.informativeText = error
                    continue
                }
                if (try? checkFolder(parent)) == nil {
                    prompt.informativeText = "Turn on iCloud Drive in System Settings, or use Choose Folder to select your iCloud Drive folder."
                    continue
                }
                if let vaultID { try enable(in:parent, using:.library(vaultID)) }
                else { try enable(in:parent, password:password.stringValue) }
                return true
            case .alertThirdButtonReturn:
                let panel = NSOpenPanel()
                panel.title = "Choose an iCloud Drive folder"
                panel.prompt = "Choose"
                panel.message = "Virtue will store its encrypted archives in a Virtue Backups folder here."
                panel.canChooseDirectories = true
                panel.canChooseFiles = false
                panel.allowsMultipleSelection = false
                panel.canCreateDirectories = true
                panel.directoryURL = parent
                if panel.runModal() == .OK, let selected = panel.url {
                    if (try? checkFolder(selected)) != nil {
                        parent = selected
                        updateDestination()
                        prompt.informativeText = copy
                    } else { prompt.informativeText = "Choose a folder in iCloud Drive. You can find it in the Finder sidebar." }
                }
            default: return false
            }
        }
        return false
    }
}
