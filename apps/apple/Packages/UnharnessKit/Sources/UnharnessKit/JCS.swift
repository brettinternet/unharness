import CryptoKit
import Foundation

public enum JCSError: Error, Sendable, Equatable {
    case nonFiniteNumber(Double)
    case emptyToolName
}

/// RFC 8785 JSON Canonicalization Scheme (JCS).
public enum JCS: Sendable {
    /// Serialize a `JSONValue` per RFC 8785.
    ///
    /// - Object keys are sorted by UTF-16 code unit order (RFC 8785 §3.2.3).
    /// - Numbers follow ECMAScript `Number::toString` (RFC 8785 §3.2.2.3) and reject non-finite values.
    /// - Strings escape control characters, `"` and `\` per RFC 8785 §3.2.2.2.
    public static func canonicalize(_ value: JSONValue) throws -> String {
        var output = ""
        try write(value, to: &output)
        return output
    }

    /// Parse raw JSON data and serialize it per RFC 8785.
    public static func canonicalize(jsonData: Data) throws -> String {
        let decoded = try JSONDecoder().decode(JSONValue.self, from: jsonData)
        return try canonicalize(decoded)
    }

    private static func write(_ value: JSONValue, to output: inout String) throws {
        switch value {
        case .null:
            output.append("null")
        case .bool(let flag):
            output.append(flag ? "true" : "false")
        case .number(let number):
            try output.append(formatNumber(number))
        case .string(let str):
            writeEscapedString(str, to: &output)
        case .array(let items):
            output.append("[")
            for (index, item) in items.enumerated() {
                if index > 0 { output.append(",") }
                try write(item, to: &output)
            }
            output.append("]")
        case .object(let dict):
            let sortedKeys = dict.keys.sorted { lhs, rhs in
                lhs.utf16.lexicographicallyPrecedes(rhs.utf16)
            }
            output.append("{")
            for (index, key) in sortedKeys.enumerated() {
                if index > 0 { output.append(",") }
                writeEscapedString(key, to: &output)
                output.append(":")
                try write(dict[key]!, to: &output)
            }
            output.append("}")
        }
    }

    /// RFC 8785 §3.2.2.2 string escaping (matches ECMAScript `JSON.stringify`).
    private static func writeEscapedString(_ string: String, to output: inout String) {
        output.append("\"")
        for scalar in string.unicodeScalars {
            switch scalar.value {
            case 0x08:
                output.append("\\b")
            case 0x09:
                output.append("\\t")
            case 0x0A:
                output.append("\\n")
            case 0x0C:
                output.append("\\f")
            case 0x0D:
                output.append("\\r")
            case 0x22:
                output.append("\\\"")
            case 0x5C:
                output.append("\\\\")
            case 0x00..<0x20:
                let hex = String(scalar.value, radix: 16, uppercase: false)
                output.append("\\u")
                if hex.count < 4 {
                    output.append(String(repeating: "0", count: 4 - hex.count))
                }
                output.append(hex)
            default:
                output.unicodeScalars.append(scalar)
            }
        }
        output.append("\"")
    }

    /// RFC 8785 §3.2.2.3 / ECMAScript `Number::toString` (ES2015+) formatting for IEEE 754 doubles.
    private static func formatNumber(_ value: Double) throws -> String {
        guard value.isFinite else {
            throw JCSError.nonFiniteNumber(value)
        }
        if value == 0 {
            return "0"
        }
        if value < 0 {
            return "-" + (try formatNumber(-value))
        }

        // Swift's `Double.description` produces the exact shortest round-trip decimal representation.
        // Normalize its mantissa/exponent into ECMAScript Number::toString rules.
        let desc = value.description
        let (digits, decimalExponent) = parseDecimalDescription(desc)
        // `digits` has no leading or trailing zeros; value = 0.<digits> * 10^n
        // where n = decimalExponent + digits.count.
        let k = digits.count
        let n = decimalExponent + k

        if k <= n && n <= 21 {
            return digits + String(repeating: "0", count: n - k)
        } else if 0 < n && n <= 21 {
            let splitIndex = digits.index(digits.startIndex, offsetBy: n)
            return "\(digits[..<splitIndex]).\(digits[splitIndex...])"
        } else if -6 < n && n <= 0 {
            return "0." + String(repeating: "0", count: -n) + digits
        } else {
            let exp = n - 1
            let sign = exp >= 0 ? "+" : "-"
            let absExp = String(abs(exp))
            if k == 1 {
                return "\(digits)e\(sign)\(absExp)"
            } else {
                let secondIndex = digits.index(after: digits.startIndex)
                return "\(digits[digits.startIndex]).\(digits[secondIndex...])e\(sign)\(absExp)"
            }
        }
    }

    /// Parse a positive finite `Double.description` string (e.g. `"333333333.3333333"`, `"1e+30"`, `"1e-07"`)
    /// into significant decimal digits (stripped of leading/trailing zeros) and base-10 exponent `e`
    /// such that `value = Int(digits) * 10^e`.
    private static func parseDecimalDescription(_ raw: String) -> (digits: String, exponent: Int) {
        let lower = raw.lowercased()
        let mantissaPart: Substring
        var exp = 0
        if let eIndex = lower.firstIndex(of: "e") {
            mantissaPart = lower[..<eIndex]
            let expPart = lower[lower.index(after: eIndex)...]
            exp = Int(expPart) ?? 0
        } else {
            mantissaPart = lower[...]
        }

        var rawDigits = ""
        if let dotIndex = mantissaPart.firstIndex(of: ".") {
            let intPart = mantissaPart[..<dotIndex]
            let fracPart = mantissaPart[mantissaPart.index(after: dotIndex)...]
            rawDigits.reserveCapacity(intPart.count + fracPart.count)
            rawDigits.append(contentsOf: intPart)
            rawDigits.append(contentsOf: fracPart)
            exp -= fracPart.count
        } else {
            rawDigits.append(contentsOf: mantissaPart)
        }

        // Strip leading zeros
        var start = rawDigits.startIndex
        while start < rawDigits.endIndex && rawDigits[start] == "0" {
            start = rawDigits.index(after: start)
        }
        // Strip trailing zeros, adjusting exponent
        var end = rawDigits.endIndex
        while end > start {
            let prev = rawDigits.index(before: end)
            if rawDigits[prev] == "0" {
                end = prev
                exp += 1
            } else {
                break
            }
        }

        if start == end {
            return ("0", 0)
        }
        return (String(rawDigits[start..<end]), exp)
    }
}

/// USP content-bound approval hash computation and constant-time verification:
/// `"sha256:" + hex(SHA-256(UTF8(toolName) || 0x00 || UTF8(JCS(args))))`.
public enum ActionHash: Sendable {
    public static func compute(toolName: String, args: JSONValue) throws -> String {
        guard !toolName.isEmpty else {
            throw JCSError.emptyToolName
        }
        let canonicalArgs = try JCS.canonicalize(args)
        var payload = Data()
        payload.reserveCapacity(toolName.utf8.count + 1 + canonicalArgs.utf8.count)
        payload.append(contentsOf: toolName.utf8)
        payload.append(0x00)
        payload.append(contentsOf: canonicalArgs.utf8)

        let digest = SHA256.hash(data: payload)
        return "sha256:" + digest.map { String(format: "%02x", $0) }.joined()
    }

    public static func compute(toolName: String, args: [String: JSONValue]) throws -> String {
        try compute(toolName: toolName, args: .object(args))
    }

    public static func verify(toolName: String, args: JSONValue, expectedHash: String) throws -> Bool {
        let computed = try compute(toolName: toolName, args: args)
        return constantTimeEqual(computed, expectedHash)
    }

    public static func verify(
        toolName: String,
        args: [String: JSONValue],
        expectedHash: String
    ) throws -> Bool {
        try verify(toolName: toolName, args: .object(args), expectedHash: expectedHash)
    }

    /// Constant-time UTF-8 byte comparison for fixed-format hashes.
    public static func constantTimeEqual(_ lhs: String, _ rhs: String) -> Bool {
        let lhsBytes = Array(lhs.utf8)
        let rhsBytes = Array(rhs.utf8)
        guard lhsBytes.count == rhsBytes.count else {
            return false
        }
        var diff: UInt8 = 0
        for index in 0..<lhsBytes.count {
            diff |= lhsBytes[index] ^ rhsBytes[index]
        }
        return diff == 0
    }
}
