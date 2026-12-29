import Foundation
import CryptoKit

// swiftc IdeaReceiver.swift tests/IdeaReceiverCheck.swift -o "$work/receiver-check"
@main struct IdeaReceiverCheck {
    @MainActor static func main() async throws {
        let fm = FileManager.default
        let root = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString,isDirectory:true)
        let folder = root.appendingPathComponent("Incoming",isDirectory:true)
        try fm.createDirectory(at:folder,withIntermediateDirectories:true)
        defer { try? fm.removeItem(at:root) }
        let inbox = IdeaInbox(folder:folder)
        let key = SymmetricKey(size:.bits256)
        let other = SymmetricKey(size:.bits256)
        let keyURL = IdeaInbox.keyURL(for:"personal",root:root)!
        precondition(IdeaInbox.keyURL(for:"../bad",root:root) == nil)
        try IdeaInbox.save(key,at:keyURL)
        precondition(IdeaInbox.key(at:keyURL) == key)
        precondition((try? IdeaInbox.save(other,at:keyURL)) == nil)
        let attributes = try fm.attributesOfItem(atPath:keyURL.path)
        precondition(attributes[.posixPermissions] as? Int == 0o600)
        let capture = IdeaReceiver(folder:folder)
        precondition(capture.isPaired(for:"personal",root:root) && !capture.isPaired(for:"business",root:root))
        func makeURL() -> URL {
            folder.appendingPathComponent(UUID().uuidString.lowercased() + ".virtueidea")
        }
        let when = "2026-08-08T18:12:00Z"
        func write(_ file: URL,_ text: String,using secret: SymmetricKey) throws {
            let item = IdeaInbox.Idea(id:file.deletingPathExtension().lastPathComponent,text:text,createdAt:when)
            let bytes = try AES.GCM.seal(JSONEncoder().encode(item),using:secret).combined!
            try bytes.write(to:file,options:.atomic)
        }
        let original = makeURL(), duplicate = makeURL(), wrongJournal = makeURL()
        try write(original,"Synthetic thought",using:key)
        try fm.copyItem(at:original,to:duplicate)
        try write(wrongJournal,"Another synthetic thought",using:other)
        let invalid = makeURL(), oversized = makeURL(), link = makeURL()
        try write(invalid,String(repeating:"🌻",count:2001),using:key)
        try Data(repeating:0,count:32769).write(to:oversized)
        try fm.createSymbolicLink(at:link,withDestinationURL:original)
        let unrelated = folder.appendingPathComponent("Other.virtueidea")
        try Data().write(to:unrelated)
        precondition(!inbox.candidates(after:nil).contains(unrelated))
        precondition(inbox.envelope(at:link) == nil && inbox.envelope(at:oversized) == nil)
        for candidate in [duplicate, wrongJournal, invalid] {
            let file = inbox.envelope(at:candidate)!
            precondition((try? IdeaInbox.openIdea(file,key:key)) == nil)
        }
        let previous = inbox.envelope(at:original)!
        try write(original,"Replacement",using:key)
        inbox.acknowledge(previous)
        precondition(fm.fileExists(atPath:original.path),"A replacement must not be acknowledged.")
        var received = 0
        func wait(_ ready: () -> Bool) async throws {
            for _ in 0..<300 {
                if ready() { return }
                try await Task.sleep(nanoseconds:20_000_000)
            }
            preconditionFailure("Receiver did not reach the expected state.")
        }
        capture.receive(for:"personal",root:root) { _,_,_ in preconditionFailure("Stopped session") }
        capture.stop()
        capture.receive(for:"personal",root:root) { id,text,date in
            precondition(id == original.deletingPathExtension().lastPathComponent && text == "Replacement" && date == when)
            received += 1
            throw CocoaError(.fileWriteUnknown)
        }
        try await wait { received == 1 }
        capture.stop()
        precondition(fm.fileExists(atPath:original.path),"A failed save must remain available.")
        capture.receive(for:"personal",root:root) { id,text,date in
            precondition(id == original.deletingPathExtension().lastPathComponent && text == "Replacement" && date == when)
            received += 1
        }
        try await wait { !fm.fileExists(atPath:original.path) }
        capture.stop()
        precondition(received == 2)
        for file in [unrelated,duplicate,wrongJournal,invalid,oversized] { precondition(fm.fileExists(atPath:file.path)) }
        print("PASS iPhone pairing, isolated journals, encrypted captures, replacement, cancellation, retry and acknowledgment")
    }
}
