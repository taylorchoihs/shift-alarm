import Foundation
import Security

/// the login token; readable after first unlock so the background refresh can use it
enum Keychain { // `base` is never mutated
    private nonisolated(unsafe) static let base: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "commute-alarm", kSecAttrAccount as String: "token"]
    static var token: String? {
        get {
            var q = base; q[kSecReturnData as String] = true
            var out: CFTypeRef?
            guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let d = out as? Data else { return nil }
            return String(data: d, encoding: .utf8)
        }
        set {
            SecItemDelete(base as CFDictionary)
            guard let newValue else { return }
            var q = base
            q[kSecValueData as String] = Data(newValue.utf8)
            q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
            SecItemAdd(q as CFDictionary, nil)
        }
    }
}
