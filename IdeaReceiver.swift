import AppKit
import CoreImage.CIFilterBuiltins
import CryptoKit
import Darwin

// Only ciphertext crosses the iCloud Drive boundary. Pairing secrets stay in the
// mounted library, independent of both its password and the journal backup format.
struct IdeaInbox: Sendable {
    struct Idea: Codable {
        let id, text, createdAt: String
    }
    struct Envelope {
        let url: URL
        let data: Data
        let device: dev_t
        let inode: ino_t
    }
    let folder: URL
    static let drive = FileManager.default.homeDirectoryForCurrentUser
        .appendingPathComponent("Library/Mobile Documents/com~apple~CloudDocs", isDirectory:true)

    func prepare() throws {
        let fm = FileManager.default
        guard fm.isUbiquitousItem(at:Self.drive) || fm.ubiquityIdentityToken != nil,
              Self.directory(Self.drive) else { throw CocoaError(.fileNoSuchFile) }
        if mkdir(folder.path, 0o700) != 0 && errno != EEXIST { throw CocoaError(.fileWriteUnknown) }
        guard Self.directory(folder) else { throw CocoaError(.fileWriteUnknown) }
    }

    private static func directory(_ url: URL) -> Bool {
        var info = stat()
        return lstat(url.path,&info) == 0 && info.st_mode & S_IFMT == S_IFDIR
    }

    static func keyURL(for journal: String, root: URL) -> URL? {
        guard journal == "personal" || journal == "business" || UUID(uuidString:journal) != nil else { return nil }
        return root.appendingPathComponent(".virtue-ideas-\(journal).key")
    }

    static func key(at url: URL) -> SymmetricKey? {
        guard let file = read(url, maximum:32), file.data.count == 32 else { return nil }
        return SymmetricKey(data:file.data)
    }

    static func save(_ key: SymmetricKey, at url: URL) throws {
        let fd = open(url.path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
        guard fd >= 0 else { throw CocoaError(.fileWriteUnknown) }
        let handle = FileHandle(fileDescriptor:fd, closeOnDealloc:true)
        do {
            try key.withUnsafeBytes { try handle.write(contentsOf:$0) }
            try handle.synchronize()
            try handle.close()
        } catch {
            unlink(url.path)
            throw error
        }
    }

    private static func read(_ url: URL, maximum: Int) -> Envelope? {
        let fd = open(url.path, O_RDONLY | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC)
        guard fd >= 0 else { return nil }
        defer { close(fd) }
        var info = stat()
        guard fstat(fd,&info) == 0, info.st_mode & S_IFMT == S_IFREG, info.st_nlink == 1,
              info.st_size > 0, info.st_size <= maximum else { return nil }
        let handle = FileHandle(fileDescriptor:fd, closeOnDealloc:false)
        guard let bytes = try? handle.read(upToCount:maximum+1), bytes.count == info.st_size else { return nil }
        return Envelope(url:url,data:bytes,device:info.st_dev,inode:info.st_ino)
    }

    private static func identifier(_ url: URL) -> String? {
        let id = url.deletingPathExtension().lastPathComponent
        guard UUID(uuidString:id)?.uuidString.lowercased() == id,
              url.lastPathComponent == id + ".virtueidea" else { return nil }
        return id
    }

    // Different journals share a folder. Rotate through it so pending items for
    // another journal cannot permanently occupy a batch.
    func candidates(after cursor: String?) -> [URL] {
        guard Self.directory(folder),
              let files = FileManager.default.enumerator(at:folder, includingPropertiesForKeys:[],
                  options:[.skipsSubdirectoryDescendants,.skipsHiddenFiles]) else { return [] }
        var batch: [URL] = []
        var passed = cursor == nil
        for case let url as URL in files {
            if Task.isCancelled { break }
            if !passed { passed = url.lastPathComponent == cursor; continue }
            guard Self.identifier(url) != nil else { continue }
            batch.append(folder.appendingPathComponent(url.lastPathComponent,isDirectory:false))
            if batch.count == 32 { break }
        }
        return batch
    }

    func envelope(at url: URL) -> Envelope? {
        guard Self.identifier(url) != nil, url.deletingLastPathComponent().path == folder.path,
              Self.directory(folder) else { return nil }
        var info = stat()
        guard lstat(url.path,&info) == 0, info.st_mode & S_IFMT == S_IFREG,
              info.st_nlink == 1, info.st_size <= 32768 else { return nil }
        var error: NSError?, result: Envelope?
        NSFileCoordinator().coordinate(readingItemAt:url,options:[],error:&error) { item in
            guard !Task.isCancelled, item.path == url.path, Self.directory(folder) else { return }
            result = Self.read(item, maximum:32768)
        }
        return result
    }

    static func openIdea(_ file: Envelope, key: SymmetricKey) throws -> Idea {
        let data = try AES.GCM.open(AES.GCM.SealedBox(combined:file.data),using:key)
        let idea = try JSONDecoder().decode(Idea.self,from:data)
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime,.withFractionalSeconds]
        guard idea.id == identifier(file.url), !idea.text.isEmpty, idea.text.utf16.count <= 4000,
              idea.text == idea.text.trimmingCharacters(in:.whitespacesAndNewlines),
              formatter.date(from:idea.createdAt) != nil || ISO8601DateFormatter().date(from:idea.createdAt) != nil else {
            throw CocoaError(.fileReadCorruptFile)
        }
        return idea
    }

    func acknowledge(_ file: Envelope) {
        var error: NSError?
        NSFileCoordinator().coordinate(writingItemAt:file.url,options:.forDeleting,error:&error) { item in
            guard item.path == file.url.path, item.deletingLastPathComponent().path == folder.path,
                  Self.identifier(item) != nil, Self.directory(folder),
                  let current = Self.read(item,maximum:32768), current.device == file.device,
                  current.inode == file.inode, current.data == file.data else { return }
            // A failed removal is safe. Capturing an existing ID is idempotent.
            _ = unlink(item.path)
        }
    }
}

@MainActor final class IdeaReceiver {
    var onChange: (() -> Void)?
    private let inbox: IdeaInbox
    private var task: Task<Void,Never>?
    private var session = UUID()
    private var cursor: String?

    init(folder: URL = IdeaInbox.drive.appendingPathComponent("Virtue Ideas",isDirectory:true)) {
        inbox = IdeaInbox(folder:folder)
    }

    func stop() {
        session = UUID()
        task?.cancel()
        task = nil
        cursor = nil
    }

    func isPaired(for journal: String, root: URL) -> Bool {
        guard let url = IdeaInbox.keyURL(for:journal,root:root) else { return false }
        return IdeaInbox.key(at:url) != nil
    }

    func receive(for journal: String, root: URL, accept: @escaping @MainActor (String,String,String) throws -> Void) {
        guard task == nil, let url = IdeaInbox.keyURL(for:journal,root:root), IdeaInbox.key(at:url) != nil else { return }
        task = Task.detached(priority:.utility) { [weak self,inbox,session,cursor] in
            let batch = inbox.candidates(after:cursor)
            for item in batch {
                guard !Task.isCancelled else { return }
                guard let file = inbox.envelope(at:item) else { continue }
                let accepted = await MainActor.run { [weak self] in
                    guard self?.session == session, let key = IdeaInbox.key(at:url),
                          let idea = try? IdeaInbox.openIdea(file,key:key) else { return false }
                    do { try accept(idea.id,idea.text,idea.createdAt); return true }
                    catch { return false }
                }
                if accepted { inbox.acknowledge(file) }
            }
            await MainActor.run { [weak self] in
                guard self?.session == session else { return }
                self?.cursor = batch.count == 32 ? batch.last?.lastPathComponent : nil
                self?.task = nil
            }
        }
    }

    func pair(for journal: String, root: URL, window: NSWindow, onboarding: Bool = false,
              completion: (() -> Void)? = nil) {
        guard window.attachedSheet == nil, let url = IdeaInbox.keyURL(for:journal,root:root) else { completion?(); return }
        let ticket = session
        Task { [weak self,weak window,inbox] in
            defer { completion?() }
            #if ONBOARDING_TEST
            let ready = testing // Never touch the user's iCloud Drive in setup tests.
            #else
            let ready = await Task.detached(priority:.utility) { (try? inbox.prepare()) != nil }.value
            #endif
            guard let self, let window, self.session == ticket, window.attachedSheet == nil else { return }
            let stored = IdeaInbox.key(at:url)
            guard ready || stored != nil else {
                await self.warn("Turn on iCloud Drive, then try again in Saved → Ideas → Pair iPhone.",window:window)
                return
            }
            let key = stored ?? SymmetricKey(size:.bits256)
            let code = "virtue-ideas-v1:" + key.withUnsafeBytes { Data($0).base64EncodedString() }
            let generator = CIFilter.qrCodeGenerator()
            generator.message = Data(code.utf8)
            generator.correctionLevel = "M"
            guard let image = generator.outputImage?.transformed(by:CGAffineTransform(scaleX:6,y:6)),
                  let bitmap = CIContext().createCGImage(image,from:image.extent) else { return }
            let alert = NSAlert()
            alert.messageText = stored == nil ? "Pair your iPhone" : "iPhone capture is on"
            alert.informativeText = ready
                ? "Open Virtue Ideas on your iPhone. Scan this private code, choose the Virtue Ideas folder in iCloud Drive, then enable capture here."
                : "iCloud Drive is unavailable. Turn it on to receive ideas."
            if ready {
                let size = image.extent.size
                let view = NSImageView(frame:NSRect(x:0,y:0,width:size.width+48,height:size.height+48))
                view.wantsLayer = true
                view.layer?.backgroundColor = NSColor.white.cgColor
                view.imageScaling = .scaleNone
                view.image = NSImage(cgImage:bitmap,size:size)
                alert.accessoryView = view
            }
            alert.addButton(withTitle:stored == nil ? "Enable capture" : "Done")
            alert.addButton(withTitle:stored == nil ? (onboarding ? "Not now" : "Cancel") : "Disconnect…")
            alert.window.sharingType = .none
            #if ONBOARDING_TEST
            let result = exercisePairingSheet(alert)
            #else
            let result = await alert.beginSheetModal(for:window)
            #endif
            alert.accessoryView = nil
            guard self.session == ticket else { return }
            if stored == nil, result == .alertFirstButtonReturn {
                do { try IdeaInbox.save(key,at:url); self.onChange?() }
                catch { await self.warn("Couldn’t save the pairing. Please try again.",window:window) }
            } else if stored != nil, result == .alertSecondButtonReturn {
                let confirm = NSAlert()
                confirm.messageText = "Disconnect iPhone capture?"
                confirm.informativeText = "Any ideas still waiting in iCloud will become unreadable. Ideas already in Virtue will stay."
                confirm.addButton(withTitle:"Cancel")
                confirm.addButton(withTitle:"Disconnect").hasDestructiveAction = true
                guard await confirm.beginSheetModal(for:window) == .alertSecondButtonReturn,
                      self.session == ticket else { return }
                if unlink(url.path) == 0 { self.stop(); self.onChange?() }
                else { await self.warn("Couldn’t disconnect this device. Please try again.",window:window) }
            }
        }
    }

    private func warn(_ message: String, window: NSWindow) async {
        let alert = NSAlert()
        alert.messageText = message
        _ = await alert.beginSheetModal(for:window)
    }
}
