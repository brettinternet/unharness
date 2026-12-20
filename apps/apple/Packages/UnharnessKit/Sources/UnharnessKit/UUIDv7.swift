import Foundation
import Security

/// RFC 9562 UUIDv7 generator suitable for USP `idempotency_key` values.
///
/// Maintains sub-millisecond monotonicity within the current process using a lock-protected
/// 12-bit sequence counter.
public enum UUIDv7: Sendable {
    private final class State: @unchecked Sendable {
        private let lock = NSLock()
        private var lastTimestampMs: UInt64 = 0
        private var lastSeq: UInt16 = 0

        func nextTimestampAndSeq(nowMs: UInt64, randomSeq: UInt16) -> (UInt64, UInt16) {
            lock.lock()
            defer { lock.unlock() }
            var ts = nowMs
            if ts <= lastTimestampMs {
                lastSeq = (lastSeq &+ 1) & 0x0FFF
                if lastSeq == 0 {
                    ts = lastTimestampMs &+ 1
                } else {
                    ts = lastTimestampMs
                }
            } else {
                lastSeq = randomSeq & 0x0FFF
            }
            lastTimestampMs = ts
            return (ts, lastSeq)
        }
    }

    private static let state = State()

    /// Generate a lowercase RFC 9562 UUIDv7 string (`xxxxxxxx-xxxx-7xxx-yxxx-xxxxxxxxxxxx`).
    public static func generate(now: Date = Date()) -> String {
        var bytes = [UInt8](repeating: 0, count: 16)
        let status = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        if status != errSecSuccess {
            var rng = SystemRandomNumberGenerator()
            for i in 0..<bytes.count {
                bytes[i] = UInt8.random(in: 0...255, using: &rng)
            }
        }

        let nowMs = UInt64(max(0, now.timeIntervalSince1970 * 1000.0))
        let randomSeq = (UInt16(bytes[6] & 0x0F) << 8) | UInt16(bytes[7])
        let (ts, seq) = state.nextTimestampAndSeq(nowMs: nowMs, randomSeq: randomSeq)

        // 48-bit big-endian Unix timestamp in milliseconds
        bytes[0] = UInt8((ts >> 40) & 0xFF)
        bytes[1] = UInt8((ts >> 32) & 0xFF)
        bytes[2] = UInt8((ts >> 24) & 0xFF)
        bytes[3] = UInt8((ts >> 16) & 0xFF)
        bytes[4] = UInt8((ts >> 8) & 0xFF)
        bytes[5] = UInt8(ts & 0xFF)

        // Version 7 (0111) + 12-bit monotonic sequence
        bytes[6] = 0x70 | UInt8((seq >> 8) & 0x0F)
        bytes[7] = UInt8(seq & 0xFF)

        // RFC 4122 / 9562 variant (10xx)
        bytes[8] = (bytes[8] & 0x3F) | 0x80

        return formatUUID(bytes)
    }

    /// Validate that a string is a canonical RFC 9562 UUIDv7.
    public static func isValid(_ value: String) -> Bool {
        let chars = Array(value.utf8)
        guard chars.count == 36 else { return false }
        guard chars[8] == 0x2D, chars[13] == 0x2D, chars[18] == 0x2D, chars[23] == 0x2D else {
            return false
        }
        // Version nibble must be '7'
        guard chars[14] == 0x37 else { return false }
        // Variant nibble must be 8, 9, a, b (case-insensitive)
        let variant = chars[19]
        let validVariant =
            variant == 0x38 || variant == 0x39 ||
            variant == 0x61 || variant == 0x62 ||
            variant == 0x41 || variant == 0x42
        guard validVariant else { return false }

        for (index, byte) in chars.enumerated() {
            if index == 8 || index == 13 || index == 18 || index == 23 { continue }
            let isHex =
                (byte >= 0x30 && byte <= 0x39) ||
                (byte >= 0x61 && byte <= 0x66) ||
                (byte >= 0x41 && byte <= 0x46)
            if !isHex { return false }
        }
        return true
    }

    private static func formatUUID(_ bytes: [UInt8]) -> String {
        let hex = bytes.map { String(format: "%02x", $0) }
        return "\(hex[0])\(hex[1])\(hex[2])\(hex[3])-\(hex[4])\(hex[5])-\(hex[6])\(hex[7])-\(hex[8])\(hex[9])-\(hex[10])\(hex[11])\(hex[12])\(hex[13])\(hex[14])\(hex[15])"
    }
}
