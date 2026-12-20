import CryptoKit
import Foundation
import LocalAuthentication
import Security

public enum ApprovalSigningError: Error, Sendable, Equatable {
    case secureEnclaveUnavailable
    case accessControlCreationFailed
    case actionHashMismatch
}

/// Canonical approval decision payload signed by ML-DSA-65 (FIPS 204) to bind a hardware-backed
/// signature to the exact `approval_id`, chosen `option_id`, and verified `action_hash`.
public struct ApprovalSigningPayload: Codable, Sendable, Equatable {
    public let approvalId: String
    public let optionId: String
    public let actionHash: String
    public let deviceId: String

    public init(approvalId: String, optionId: String, actionHash: String, deviceId: String) {
        self.approvalId = approvalId
        self.optionId = optionId
        self.actionHash = actionHash
        self.deviceId = deviceId
    }

    private enum CodingKeys: String, CodingKey {
        case approvalId = "approval_id"
        case optionId = "option_id"
        case actionHash = "action_hash"
        case deviceId = "device_id"
    }

    /// RFC 8785 canonical UTF-8 bytes of the approval decision.
    public func canonicalBytes() throws -> Data {
        let canonical = try JCS.canonicalize(
            .object([
                "action_hash": .string(actionHash),
                "approval_id": .string(approvalId),
                "device_id": .string(deviceId),
                "option_id": .string(optionId),
            ])
        )
        return Data(canonical.utf8)
    }
}

public struct SignedApprovalResolution: Sendable, Equatable {
    public let payload: ApprovalSigningPayload
    public let signature: Data
    public let publicKey: Data

    public init(payload: ApprovalSigningPayload, signature: Data, publicKey: Data) {
        self.payload = payload
        self.signature = signature
        self.publicKey = publicKey
    }
}

/// Protocol abstracting FIPS 204 ML-DSA-65 approval signers (`SecureEnclave.MLDSA65` on hardware
/// and `CryptoKit.MLDSA65` for software test doubles).
public protocol ApprovalSigningKey: Sendable {
    var publicKeyRepresentation: Data { get }
    func sign(_ data: Data, context: Data) throws -> Data
}

/// Domain-separated FIPS 204 ML-DSA-65 approval signing & verification helpers.
public enum ApprovalSignature: Sendable {
    /// FIPS 204 context string isolating USP approval signatures from any other ML-DSA-65 use.
    public static let domainContext = Data("usp/1/approval-resolution".utf8)

    /// Recompute and verify `request.actionHash` from the rendered `toolName` and `args`,
    /// then sign the canonical approval resolution payload with the given ML-DSA-65 key.
    public static func signResolution(
        request: ApprovalRequest,
        optionId: String,
        deviceId: String,
        using signer: any ApprovalSigningKey
    ) throws -> SignedApprovalResolution {
        guard try request.verifyActionHash() else {
            throw ApprovalSigningError.actionHashMismatch
        }
        let payload = ApprovalSigningPayload(
            approvalId: request.approvalId,
            optionId: optionId,
            actionHash: request.actionHash,
            deviceId: deviceId
        )
        let message = try payload.canonicalBytes()
        let signature = try signer.sign(message, context: domainContext)
        return SignedApprovalResolution(
            payload: payload,
            signature: signature,
            publicKey: signer.publicKeyRepresentation
        )
    }

    /// Verify an ML-DSA-65 `SignedApprovalResolution` against the expected public key bytes.
    public static func verify(
        _ signed: SignedApprovalResolution,
        expectedPublicKey: Data? = nil,
        context: Data = domainContext
    ) -> Bool {
        let keyBytes = expectedPublicKey ?? signed.publicKey
        guard let publicKey = try? MLDSA65.PublicKey(rawRepresentation: keyBytes),
              let message = try? signed.payload.canonicalBytes() else {
            return false
        }
        return publicKey.isValidSignature(signed.signature, for: message, context: context)
    }
}

/// Hardware-backed post-quantum approval signer using Apple's `SecureEnclave.MLDSA65`.
public struct SecureEnclaveApprovalSigner: ApprovalSigningKey, Sendable {
    public let privateKey: SecureEnclave.MLDSA65.PrivateKey

    public var publicKeyRepresentation: Data {
        privateKey.publicKey.rawRepresentation
    }

    public var dataRepresentation: Data {
        privateKey.dataRepresentation
    }

    public static var isAvailable: Bool {
        SecureEnclave.isAvailable
    }

    /// Create a new hardware `SecureEnclave.MLDSA65` key.
    ///
    /// - Parameters:
    ///   - requireBiometryCurrentSet: When `true`, binds key use to `.biometryCurrentSet`
    ///     (Face ID / Touch ID) as specified in `docs/security.md`.
    ///   - authenticationContext: Optional pre-evaluated `LAContext`.
    public init(
        requireBiometryCurrentSet: Bool = true,
        authenticationContext: LAContext? = nil
    ) throws {
        guard SecureEnclave.isAvailable else {
            throw ApprovalSigningError.secureEnclaveUnavailable
        }
        let flags: SecAccessControlCreateFlags = requireBiometryCurrentSet
            ? [.privateKeyUsage, .biometryCurrentSet]
            : [.privateKeyUsage]
        var cfError: Unmanaged<CFError>?
        guard let accessControl = SecAccessControlCreateWithFlags(
            kCFAllocatorDefault,
            kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
            flags,
            &cfError
        ) else {
            throw ApprovalSigningError.accessControlCreationFailed
        }
        self.privateKey = try SecureEnclave.MLDSA65.PrivateKey(
            accessControl: accessControl,
            authenticationContext: authenticationContext
        )
    }

    /// Restore an existing `SecureEnclave.MLDSA65` key from its opaque Keychain/data representation.
    public init(dataRepresentation: Data, authenticationContext: LAContext? = nil) throws {
        guard SecureEnclave.isAvailable else {
            throw ApprovalSigningError.secureEnclaveUnavailable
        }
        self.privateKey = try SecureEnclave.MLDSA65.PrivateKey(
            dataRepresentation: dataRepresentation,
            authenticationContext: authenticationContext
        )
    }

    public func sign(_ data: Data, context: Data) throws -> Data {
        try privateKey.signature(for: data, context: context)
    }
}

/// Software FIPS 204 `CryptoKit.MLDSA65` signer for unit tests and environments without a Secure Enclave.
public struct SoftwareMLDSA65ApprovalSigner: ApprovalSigningKey, Sendable {
    public let privateKey: MLDSA65.PrivateKey

    public var publicKeyRepresentation: Data {
        privateKey.publicKey.rawRepresentation
    }

    public init() throws {
        self.privateKey = try MLDSA65.PrivateKey()
    }

    public init(seedRepresentation: Data) throws {
        self.privateKey = try MLDSA65.PrivateKey(seedRepresentation: seedRepresentation, publicKey: nil)
    }

    public func sign(_ data: Data, context: Data) throws -> Data {
        try privateKey.signature(for: data, context: context)
    }
}
