// Run on macOS with the Mac receiver and the iPhone encoder. No iCloud or device needed.
import Foundation
import CryptoKit

@main struct DeliveryCheck {
    static func main() throws {
        let key = SymmetricKey(size:.bits256)
        let code = "virtue-ideas-v1:" + key.withUnsafeBytes { Data($0).base64EncodedString() }
        let raw = try Idea.key(from:code)
        precondition((try? Idea.key(from:"virtue-ideas-v1:AAAA")) == nil)
        precondition((try? Idea.key(from:"unrecognized:" + raw.base64EncodedString())) == nil)
        precondition((try? Idea("  \n ")) == nil)
        precondition(!Idea.canSend(String(repeating:"🌻",count:2001)))
        let source = String(repeating:"🌻",count:2000)
        let idea = try Idea("\n " + source + " ")
        let encrypted = try idea.encrypted(using:raw)
        let again = try idea.encrypted(using:raw)
        precondition(encrypted != again && encrypted.range(of: Data(source.utf8)) == nil)

        let fm = FileManager.default
        let root = fm.temporaryDirectory.appending(path:UUID().uuidString,directoryHint:.isDirectory)
        try fm.createDirectory(at:root,withIntermediateDirectories:false)
        defer { try? fm.removeItem(at:root) }
        let file = root.appendingPathComponent(idea.filename)
        try encrypted.write(to:file,options:.withoutOverwriting)
        let inbox = IdeaInbox(folder:root)
        guard let envelope = inbox.envelope(at:file) else { fatalError("Receiver did not find the sealed file.") }
        let decoded = try IdeaInbox.openIdea(envelope,key:key)
        precondition(decoded.id == idea.id && decoded.createdAt == idea.createdAt && decoded.text == source)
        precondition((try? IdeaInbox.openIdea(envelope,key:SymmetricKey(size:.bits256))) == nil)
        print("PASS iPhone capture → Mac receiver, trimming, Unicode boundaries, pairing and encryption")
    }
}
