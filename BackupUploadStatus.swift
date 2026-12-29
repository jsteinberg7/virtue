import Foundation
import FileProvider

// Only send these controlled messages to WebKit. System and disk-image errors
// may carry private file paths, archive names, or raw command output.
struct BackupProblem: Error, Equatable {
    enum Action: String { case setup, retry, reveal, status }
    enum Stage { case setup, state, archive, upload }
    let message: String
    let action: Action

    init(_ message: String, _ action: Action) {
        self.message = message
        self.action = action
    }

    static func classify(_ error: Error, during stage: Stage) -> Self {
        if let known = error as? Self { return known }
        let action: Action = stage == .upload ? .status : stage == .setup ? .setup : .retry
        var cause = error as NSError
        for _ in 0..<5 {
            switch (cause.domain, cause.code) {
            case (NSCocoaErrorDomain, CocoaError.ubiquitousFileNotUploadedDueToQuota.rawValue),
                 (NSFileProviderErrorDomain, NSFileProviderError.insufficientQuota.rawValue):
                return Self("iCloud storage is full. Free up space in iCloud, then try again.", action)
            case (NSCocoaErrorDomain, CocoaError.fileWriteOutOfSpace.rawValue),
                 (NSPOSIXErrorDomain, Int(ENOSPC)):
                return Self("Free up space on this Mac, then try again.", action)
            case (NSFileProviderErrorDomain, NSFileProviderError.notAuthenticated.rawValue):
                return Self("Sign in to iCloud in System Settings and turn on iCloud Drive.", action)
            case (NSFileProviderErrorDomain, NSFileProviderError.serverUnreachable.rawValue),
                 (NSCocoaErrorDomain, CocoaError.ubiquitousFileUbiquityServerNotAvailable.rawValue),
                 (NSURLErrorDomain, NSURLErrorNotConnectedToInternet),
                 (NSURLErrorDomain, NSURLErrorNetworkConnectionLost):
                return Self("Check your internet connection, then try again.", action)
            case (NSCocoaErrorDomain, CocoaError.fileWriteNoPermission.rawValue),
                 (NSCocoaErrorDomain, CocoaError.fileReadNoPermission.rawValue),
                 (NSPOSIXErrorDomain, Int(EACCES)), (NSPOSIXErrorDomain, Int(EPERM)):
                if stage == .setup || stage == .archive {
                    return Self("Check folder permissions and choose a writable iCloud Drive folder.", .setup)
                }
            case (NSCocoaErrorDomain, CocoaError.fileReadNoSuchFile.rawValue),
                 (NSCocoaErrorDomain, CocoaError.fileNoSuchFile.rawValue),
                 (NSFileProviderErrorDomain, NSFileProviderError.noSuchItem.rawValue),
                 (NSPOSIXErrorDomain, Int(ENOENT)):
                if stage == .upload {
                    return Self("The latest archive is missing. Create a new encrypted backup.", .retry)
                }
            case ("Virtue.DiskImage", _):
                return Self("macOS couldn’t create the encrypted archive. Check available disk space and retry.", .retry)
            case ("Virtue.Backup", _), ("Virtue.Journals", _):
                return Self("Virtue couldn’t read part of your library. Check that your journals and attachments open, then retry.", .retry)
            default: break
            }
            guard let underlying = cause.userInfo[NSUnderlyingErrorKey] as? NSError else { break }
            cause = underlying
        }
        switch stage {
        case .setup: return Self("Choose a backup folder in iCloud Drive and try setup again.", .setup)
        case .state: return Self("Virtue couldn’t update backup settings on this Mac. Check disk space and retry.", .retry)
        case .archive: return Self("Virtue couldn’t save the encrypted archive. Check iCloud Drive in Finder, then retry.", .retry)
        case .upload: return Self("Check the archive’s iCloud status in Finder for details.", .reveal)
        }
    }
}

enum BackupUploadStatus: String {
    case unknown, waiting, uploading, uploaded, failed

    static func classify(regular: Bool?, symlink: Bool?, ubiquitous: Bool?, uploaded: Bool?,
                         uploading: Bool?, uploadFailed: Bool) -> Self {
        guard regular == true, symlink == false, ubiquitous == true else { return .unknown }
        if uploadFailed { return .failed }
        if uploading == true { return .uploading }
        if uploaded == true { return .uploaded }
        return uploaded == false ? .waiting : .unknown
    }

    static func read(at archive: URL) -> Self { inspect(at:archive).status }

    struct Report {
        let status: BackupUploadStatus
        let problem: BackupProblem?
    }

    static func canReveal(_ archive: URL) -> Bool {
        guard archive.isFileURL, archive.pathExtension == "dmg",
              let values = try? archive.resourceValues(forKeys:[.isRegularFileKey, .isSymbolicLinkKey])
        else { return false }
        return values.isRegularFile == true && values.isSymbolicLink == false
    }

    static func inspect(at archive: URL) -> Report {
        // Request fresh File Provider metadata for the single owned filename. Opening the
        // disk image could download an evicted archive just to check its upload status.
        let url = URL(fileURLWithPath: archive.path)
        let keys: Set<URLResourceKey> = [.isRegularFileKey, .isSymbolicLinkKey, .isUbiquitousItemKey,
            .ubiquitousItemIsUploadedKey, .ubiquitousItemIsUploadingKey, .ubiquitousItemUploadingErrorKey]
        let values: URLResourceValues
        do { values = try url.resourceValues(forKeys: keys) }
        catch {
            let issue = BackupProblem.classify(error, during:.upload)
            // A failed probe alone cannot establish an upload failure.
            return issue.action == .retry ? Report(status:.failed, problem:issue) : Report(status:.unknown, problem:nil)
        }
        let status = classify(regular: values.isRegularFile, symlink: values.isSymbolicLink,
                        ubiquitous: values.isUbiquitousItem, uploaded: values.ubiquitousItemIsUploaded,
                        uploading: values.ubiquitousItemIsUploading, uploadFailed: values.ubiquitousItemUploadingError != nil)
        let problem = values.ubiquitousItemUploadingError.map { BackupProblem.classify($0, during:.upload) }
        return Report(status:status, problem:status == .failed ? problem : nil)
    }
}

// The app drives this on its main queue. An old lookup must never update a new
// archive, a different backup configuration, or an editor reopened after locking.
struct BackupUploadProbe {
    struct Target: Equatable { let configurationID, filename: String }
    struct Request: Equatable { let target: Target; let id = UUID() }
    private var target: Target?
    private var pending: Request?
    private var checkedAt: TimeInterval?
    private(set) var status = BackupUploadStatus.unknown
    private(set) var confirmingFailure = false
    private(set) var unresolvedFailure = false
    private(set) var problem: BackupProblem?
    var checking: Bool { pending != nil }

    mutating func select(_ candidate: Target?) {
        if candidate != target {
            // A newer local archive alone doesn't establish that uploads recovered.
            let keepWarning = unresolvedFailure && candidate?.configurationID == target?.configurationID
            self = Self()
            target = candidate
            unresolvedFailure = keepWarning
        }
    }

    mutating func begin(refresh: Bool, reveal: Bool = false, now: TimeInterval = ProcessInfo.processInfo.systemUptime) -> Request? {
        guard let target, pending == nil || reveal else { return nil }
        if !reveal, let checkedAt, !refresh || now - checkedAt < 5 { return nil }
        let job = Request(target: target)
        pending = job
        checkedAt = now
        return job
    }

    mutating func finish(_ job: Request, result: BackupUploadStatus, problem: BackupProblem? = nil) -> Bool {
        guard pending == job else { return false }
        pending = nil
        // A newly written file can briefly report a generic upload error.
        // Require a second reading for this archive. Surface actionable errors immediately.
        if result == .failed, problem?.action == .reveal, !confirmingFailure, !unresolvedFailure {
            confirmingFailure = true
            status = .unknown
            self.problem = nil
            return true
        }
        confirmingFailure = false
        status = result
        self.problem = result == .failed ? problem : nil
        if result == .failed { unresolvedFailure = true }
        if result == .uploaded { unresolvedFailure = false }
        return true
    }

    mutating func discard(_ job: Request) {
        if pending == job { pending = nil; checkedAt = nil }
    }
}
