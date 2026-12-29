import Foundation
import CryptoKit

enum DeliveryError: Error {
    case badKey, wrongFolder, unavailable, invalidText
}

struct Idea: Encodable {
    let id: String
    let createdAt: String
    let text: String

    static func canSend(_ draft: String) -> Bool {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        return !text.isEmpty && text.utf16.count <= 4000
    }

    init(_ draft: String) throws {
        let trimmed = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard Self.canSend(trimmed) else { throw DeliveryError.invalidText }
        id = UUID().uuidString.lowercased()
        createdAt = Date().ISO8601Format()
        text = trimmed
    }

    var filename: String { id + ".virtueidea" }

    static func key(from code: String) throws -> Data {
        let prefix = "virtue-ideas-v1:"
        let value = code.trimmingCharacters(in: .whitespacesAndNewlines)
        guard value.hasPrefix(prefix),
              let key = Data(base64Encoded: String(value.dropFirst(prefix.count))),
              key.count == 32 else { throw DeliveryError.badKey }
        return key
    }

    func encrypted(using key: Data) throws -> Data {
        guard key.count == 32 else { throw DeliveryError.badKey }
        let sealed = try AES.GCM.seal(JSONEncoder().encode(self), using: SymmetricKey(data:key))
        guard let data = sealed.combined else { throw DeliveryError.unavailable }
        return data
    }
}
