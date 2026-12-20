import Foundation

/// Unpadded Base64url (RFC 4648 §5) encoding and decoding used by USP push previews and keys.
public enum Base64URL: Sendable {
    public static func encode(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    public static func decode(_ string: String) -> Data? {
        guard !string.isEmpty else { return nil }
        for scalar in string.unicodeScalars {
            let valid =
                (scalar.value >= 0x41 && scalar.value <= 0x5A) || // A-Z
                (scalar.value >= 0x61 && scalar.value <= 0x7A) || // a-z
                (scalar.value >= 0x30 && scalar.value <= 0x39) || // 0-9
                scalar.value == 0x2D || // -
                scalar.value == 0x5F    // _
            if !valid {
                return nil
            }
        }
        var base64 = string
            .replacingOccurrences(of: "-", with: "+")
            .replacingOccurrences(of: "_", with: "/")
        let remainder = base64.count % 4
        if remainder == 1 {
            return nil
        } else if remainder > 0 {
            base64.append(String(repeating: "=", count: 4 - remainder))
        }
        return Data(base64Encoded: base64)
    }
}
