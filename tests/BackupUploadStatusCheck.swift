import Foundation
import FileProvider

@main struct BackupUploadStatusCheck {
    static func main() throws {
        func classify(regular: Bool? = true, symlink: Bool? = false, ubiquitous: Bool? = true,
                      uploaded: Bool?, uploading: Bool? = false, failed: Bool = false) -> BackupUploadStatus {
            BackupUploadStatus.classify(regular:regular, symlink:symlink, ubiquitous:ubiquitous,
                                       uploaded:uploaded, uploading:uploading, uploadFailed:failed)
        }
        precondition(classify(uploaded:true) == .uploaded)
        precondition(classify(uploaded:false) == .waiting && classify(uploaded:nil) == .unknown)
        precondition(classify(uploaded:true,uploading:true) == .uploading)
        precondition(classify(uploaded:true,failed:true) == .failed)
        precondition(classify(regular:false,uploaded:true) == .unknown && classify(symlink:true,uploaded:true) == .unknown)
        precondition(classify(ubiquitous:nil,uploaded:true) == .unknown && classify(ubiquitous:false,uploaded:true) == .unknown)
        let local = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try Data("fixture".utf8).write(to:local,options:.atomic)
        defer { try? FileManager.default.removeItem(at:local) }
        precondition(BackupUploadStatus.read(at:local) == .unknown, "A regular local file cannot confirm cloud upload.")
        let archive = local.appendingPathExtension("dmg")
        let link = local.appendingPathExtension("link.dmg")
        precondition(BackupUploadStatus.inspect(at:archive).problem?.action == .retry)
        try FileManager.default.copyItem(at:local, to:archive)
        try FileManager.default.createSymbolicLink(at:link, withDestinationURL:archive)
        defer { try? FileManager.default.removeItem(at:archive); try? FileManager.default.removeItem(at:link) }
        precondition(BackupUploadStatus.canReveal(archive))
        precondition(!BackupUploadStatus.canReveal(link) && !BackupUploadStatus.canReveal(local))
        let quota = BackupProblem.classify(CocoaError(.ubiquitousFileNotUploadedDueToQuota), during:.upload)
        precondition(quota.action == .status && quota.message.contains("iCloud storage"))
        let network = NSError(domain:NSFileProviderErrorDomain, code:NSFileProviderError.serverUnreachable.rawValue)
        let wrapper = NSError(domain:"wrapped", code:1, userInfo:[NSUnderlyingErrorKey:network])
        precondition(BackupProblem.classify(wrapper, during:.upload).message.contains("internet"))
        precondition(BackupProblem.classify(POSIXError(.ENOSPC), during:.archive).action == .retry)
        precondition(BackupProblem.classify(CocoaError(.fileWriteNoPermission), during:.archive).action == .setup)
        let privateDetail = "/private/fixture/secret-name"
        for domain in ["Virtue.DiskImage", "Virtue.Backup", "Unknown"] {
            let raw = NSError(domain:domain, code:1, userInfo:[NSLocalizedDescriptionKey:privateDetail])
            let problem = BackupProblem.classify(raw, during:.archive)
            precondition(!problem.message.contains(privateDetail))
        }
        var probe = BackupUploadProbe()
        let first = BackupUploadProbe.Target(configurationID:"one",filename:"first")
        let second = BackupUploadProbe.Target(configurationID:"one",filename:"second")
        probe.select(first)
        let old = probe.begin(refresh:false,now:0)!
        precondition(probe.begin(refresh:true,now:30)==nil)
        probe.select(second)
        let current = probe.begin(refresh:false,now:32)!
        precondition(!probe.finish(old,result:.uploaded))
        precondition(probe.status == .unknown && probe.finish(current,result:.waiting))
        precondition(probe.begin(refresh:true,now:34) == nil && probe.begin(refresh:false,now:80) == nil)
        let update = probe.begin(refresh:true,now:80)!
        precondition(probe.finish(update,result:.uploaded))
        let failure = probe.begin(refresh:true,now:90)!
        precondition(probe.finish(failure,result:.failed,problem:quota) && probe.unresolvedFailure)
        precondition(probe.problem == quota)
        let immediate = probe.begin(refresh:true,reveal:true,now:91)!
        precondition(probe.finish(immediate,result:.failed,problem:quota))
        for (i,result) in [BackupUploadStatus.unknown,.waiting,.uploading].enumerated() {
            let request = probe.begin(refresh:true,now:100 + Double(i) * 10)!
            precondition(probe.checking && probe.unresolvedFailure)
            precondition(probe.finish(request,result:result))
            precondition(!probe.checking && probe.unresolvedFailure && probe.status == result && probe.problem == nil)
        }
        let stale = probe.begin(refresh:true,now:130)!
        probe.select(.init(configurationID:"one",filename:"newest"))
        precondition(probe.unresolvedFailure && !probe.finish(stale,result:.uploaded))
        let recovered = probe.begin(refresh:false,now:140)!
        precondition(probe.finish(recovered,result:.uploaded) && !probe.unresolvedFailure)
        let again = probe.begin(refresh:true,now:150)!
        precondition(probe.finish(again,result:.failed))
        probe.select(.init(configurationID:"two",filename:"second"))
        precondition(probe.status == .unknown && !probe.unresolvedFailure)
        let beforeLock = probe.begin(refresh:true,now:160)!
        probe.select(nil)
        precondition(!probe.finish(beforeLock,result:.uploaded) && probe.begin(refresh:true,now:170)==nil)
        let generic = BackupProblem("Check in Finder.", .reveal)
        probe.select(first)
        let transient = probe.begin(refresh:false,now:180)!
        precondition(probe.finish(transient,result:.failed,problem:generic))
        precondition(probe.confirmingFailure && !probe.unresolvedFailure && probe.status == .unknown && probe.problem == nil)
        let confirmed = probe.begin(refresh:true,now:186)!
        precondition(probe.finish(confirmed,result:.uploaded))
        precondition(!probe.confirmingFailure && !probe.unresolvedFailure && probe.status == .uploaded)
        let previous = probe.begin(refresh:true,now:192)!
        precondition(probe.finish(previous,result:.failed,problem:generic) && probe.confirmingFailure)
        probe.select(second)
        let next = probe.begin(refresh:false,now:193)!
        precondition(probe.finish(next,result:.failed,problem:generic) && probe.confirmingFailure && !probe.unresolvedFailure)
        let persistent = probe.begin(refresh:true,now:199)!
        precondition(probe.finish(persistent,result:.failed,problem:generic))
        precondition(!probe.confirmingFailure && probe.unresolvedFailure && probe.status == .failed && probe.problem == generic)
        print("PASS iCloud metadata classification, local-only archives, bounded checks, stale backups, configuration changes and lock")
    }
}
