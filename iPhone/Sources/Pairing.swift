import Foundation
import Security

struct Pairing: Codable {
    private let key: Data
    private let bookmark: Data

    private static var search: [String:Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: "Virtue.IdeaCapture",
         kSecAttrAccount as String: "pairing",
         kSecAttrSynchronizable as String: false]
    }

    static func current() throws -> Self? {
        var query = search
        query[kSecReturnData as String] = true
        var value: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &value)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = value as? Data else { throw DeliveryError.unavailable }
        return try JSONDecoder().decode(Self.self, from: data)
    }

    static func connect(key: Data, folder: URL) throws {
        try withFolder(folder) {
            try Pairing(key: key, bookmark: folder.bookmarkData(options: .minimalBookmark)).save()
        }
    }

    private func save() throws {
        let fields = [kSecValueData as String: try JSONEncoder().encode(self),
                      kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly] as [String:Any]
        var status = SecItemUpdate(Self.search as CFDictionary, fields as CFDictionary)
        if status == errSecItemNotFound {
            status = SecItemAdd(Self.search.merging(fields) { _, new in new } as CFDictionary, nil)
        }
        guard status == errSecSuccess else { throw DeliveryError.unavailable }
    }

    static func disconnect() throws {
        let status = SecItemDelete(search as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw DeliveryError.unavailable }
    }

    private static func withFolder(_ url: URL, perform: () throws -> Void) throws {
        guard url.startAccessingSecurityScopedResource() else { throw DeliveryError.unavailable }
        defer { url.stopAccessingSecurityScopedResource() }
        guard url.lastPathComponent == "Virtue Ideas",
              try url.resourceValues(forKeys: [.isDirectoryKey]).isDirectory == true,
              FileManager.default.isUbiquitousItem(at: url) else { throw DeliveryError.wrongFolder }
        try perform()
    }

    func deliver(_ idea: Idea) throws {
        let encrypted = try idea.encrypted(using: key)
        var stale = false
        let folder = try URL(resolvingBookmarkData: bookmark, bookmarkDataIsStale: &stale)
        try Self.withFolder(folder) {
            if stale { try Pairing(key:key, bookmark:folder.bookmarkData(options:.minimalBookmark)).save() }
            let file = folder.appendingPathComponent(idea.filename)
            var error: NSError?
            var result: Result<Void,Error>?
            NSFileCoordinator().coordinate(writingItemAt:file, options:[], error:&error) { url in
                result = Result { try encrypted.write(to:url, options:.withoutOverwriting) }
            }
            if let error { throw error }
            guard let result else { throw DeliveryError.unavailable }
            try result.get()
        }
    }
}
