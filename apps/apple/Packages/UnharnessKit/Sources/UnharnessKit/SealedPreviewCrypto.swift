import CryptoKit
import Foundation

public enum SealedPreviewError: Error, Sendable, Equatable {
    case invalidKeyLength(Int)
    case invalidNonceLength(Int)
    case plaintextTooLarge(Int)
}

/// Per-device AES-256-GCM sealed push preview encryption and decryption (`docs/protocol.md` §9).
///
/// Ciphertext is authenticated with RFC 8785 JCS of the `PushDoorbell` without `sealed`
/// as associated data (AAD), preventing splicing across sessions, targets, or backends.
public enum SealedPreviewCrypto: Sendable {
    public static let keyByteCount = 32
    public static let nonceByteCount = 12
    public static let tagByteCount = 16
    public static let maxPlaintextBytes = 1024

    /// Compute UTF-8 `JCS(doorbell without sealed)` associated data from a `PushDoorbell`.
    public static func buildDoorbellAAD(_ doorbell: PushDoorbell) throws -> Data {
        let json = try JSONValue.fromEncodable(doorbell)
        guard var object = json.objectValue else {
            return Data("{}".utf8)
        }
        object.removeValue(forKey: "sealed")
        let canonical = try JCS.canonicalize(.object(object))
        return Data(canonical.utf8)
    }

    /// Compute UTF-8 `JCS(doorbell without sealed)` associated data from raw doorbell JSON,
    /// preserving any unknown forward-compatible fields present on the wire.
    public static func buildDoorbellAAD(rawDoorbell: [String: JSONValue]) throws -> Data {
        var withoutSealed = rawDoorbell
        withoutSealed.removeValue(forKey: "sealed")
        let canonical = try JCS.canonicalize(.object(withoutSealed))
        return Data(canonical.utf8)
    }

    /// Generate a fresh 256-bit random AES-256-GCM key and its unpadded base64url registration form.
    public static func generateKey() -> (key: SymmetricKey, base64URL: String) {
        let key = SymmetricKey(size: .bits256)
        let encoded = key.withUnsafeBytes { bytes in
            Base64URL.encode(Data(bytes))
        }
        return (key, encoded)
    }

    /// Import a 32-byte unpadded base64url key as a `SymmetricKey`.
    public static func importKey(base64URL: String) throws -> SymmetricKey {
        guard let raw = Base64URL.decode(base64URL) else {
            throw SealedPreviewError.invalidKeyLength(0)
        }
        guard raw.count == keyByteCount else {
            throw SealedPreviewError.invalidKeyLength(raw.count)
        }
        return SymmetricKey(data: raw)
    }

    /// Seal a `{ title, body }` preview (<= 1 KiB UTF-8 JSON) under AES-256-GCM with doorbell AAD.
    public static func seal(
        key: SymmetricKey,
        doorbell: PushDoorbell,
        plaintext: SealedPreviewPlaintext,
        nonce: Data? = nil
    ) throws -> SealedPreview {
        guard key.bitCount == keyByteCount * 8 else {
            throw SealedPreviewError.invalidKeyLength(key.bitCount / 8)
        }

        let payloadJSON = try JCS.canonicalize(
            .object([
                "body": .string(plaintext.body),
                "title": .string(plaintext.title),
            ])
        )
        let plaintextData = Data(payloadJSON.utf8)
        guard plaintextData.count <= maxPlaintextBytes else {
            throw SealedPreviewError.plaintextTooLarge(plaintextData.count)
        }

        let gcmNonce: AES.GCM.Nonce
        if let nonce {
            guard nonce.count == nonceByteCount else {
                throw SealedPreviewError.invalidNonceLength(nonce.count)
            }
            gcmNonce = try AES.GCM.Nonce(data: nonce)
        } else {
            gcmNonce = AES.GCM.Nonce()
        }

        let aad = try buildDoorbellAAD(doorbell)
        let sealedBox = try AES.GCM.seal(plaintextData, using: key, nonce: gcmNonce, authenticating: aad)

        // Wire format matches WebCrypto AES-GCM: ciphertext || 16-byte tag, base64url unpadded.
        var combinedCiphertext = Data(capacity: sealedBox.ciphertext.count + sealedBox.tag.count)
        combinedCiphertext.append(sealedBox.ciphertext)
        combinedCiphertext.append(sealedBox.tag)

        return SealedPreview(
            nonce: Base64URL.encode(Data(gcmNonce)),
            ciphertext: Base64URL.encode(combinedCiphertext)
        )
    }

    /// Open and authenticate a sealed preview from a `PushDoorbell`.
    /// Fails closed (returns `nil`) on missing `sealed`, wrong key, tampered ciphertext/tag,
    /// AAD/doorbell mismatch, or invalid JSON payload.
    public static func open(
        key: SymmetricKey,
        doorbell: PushDoorbell
    ) -> SealedPreviewPlaintext? {
        guard let sealed = doorbell.sealed else { return nil }
        guard let aad = try? buildDoorbellAAD(doorbell) else { return nil }
        return open(key: key, sealed: sealed, aad: aad)
    }

    /// Open and authenticate a sealed preview from raw doorbell JSON bytes (preserving any
    /// unknown fields in the doorbell AAD).
    public static func open(
        key: SymmetricKey,
        rawDoorbellData: Data
    ) -> SealedPreviewPlaintext? {
        guard let rawObject = try? JSONDecoder().decode([String: JSONValue].self, from: rawDoorbellData),
              let doorbell = try? JSONDecoder().decode(PushDoorbell.self, from: rawDoorbellData),
              let sealed = doorbell.sealed,
              let aad = try? buildDoorbellAAD(rawDoorbell: rawObject) else {
            return nil
        }
        return open(key: key, sealed: sealed, aad: aad)
    }

    private static func open(
        key: SymmetricKey,
        sealed: SealedPreview,
        aad: Data
    ) -> SealedPreviewPlaintext? {
        guard key.bitCount == keyByteCount * 8,
              let nonceData = Base64URL.decode(sealed.nonce),
              nonceData.count == nonceByteCount,
              let combined = Base64URL.decode(sealed.ciphertext),
              combined.count >= tagByteCount else {
            return nil
        }

        let ciphertextLength = combined.count - tagByteCount
        let ciphertext = combined.prefix(ciphertextLength)
        let tag = combined.suffix(tagByteCount)

        do {
            let gcmNonce = try AES.GCM.Nonce(data: nonceData)
            let box = try AES.GCM.SealedBox(nonce: gcmNonce, ciphertext: ciphertext, tag: tag)
            let decrypted = try AES.GCM.open(box, using: key, authenticating: aad)
            return try JSONDecoder().decode(SealedPreviewPlaintext.self, from: decrypted)
        } catch {
            return nil
        }
    }
}
