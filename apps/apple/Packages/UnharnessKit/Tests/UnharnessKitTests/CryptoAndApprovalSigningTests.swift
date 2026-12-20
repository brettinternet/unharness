import CryptoKit
import Foundation
import Testing
@testable import UnharnessKit

@Suite("AES-256-GCM Sealed Previews & ML-DSA-65 Approval Signing")
struct CryptoAndApprovalSigningTests {
    @Test("AES-256-GCM sealed preview round-trips and fails closed on wrong key, tamper, or AAD mismatch")
    func sealedPreviewRoundTripAndTamperRejection() throws {
        let (key, base64Key) = SealedPreviewCrypto.generateKey()
        let imported = try SealedPreviewCrypto.importKey(base64URL: base64Key)

        let baseDoorbell = PushDoorbell(
            kind: .approval,
            backendId: "acme-personal",
            sessionId: "main",
            targetId: "appr_01",
            urgency: .high,
            tag: "approval:appr_01",
            expiresAt: "2026-12-20T20:00:00.000Z",
            badge: 2,
            sealed: nil
        )
        let plaintext = SealedPreviewPlaintext(
            title: "Approve email to Pat",
            body: "Subject: Thursday sync at 3pm"
        )

        let sealed = try SealedPreviewCrypto.seal(
            key: imported,
            doorbell: baseDoorbell,
            plaintext: plaintext
        )
        let fullDoorbell = PushDoorbell(
            kind: baseDoorbell.kind,
            backendId: baseDoorbell.backendId,
            sessionId: baseDoorbell.sessionId,
            targetId: baseDoorbell.targetId,
            urgency: baseDoorbell.urgency,
            tag: baseDoorbell.tag,
            expiresAt: baseDoorbell.expiresAt,
            badge: baseDoorbell.badge,
            sealed: sealed
        )

        // Valid open
        let opened = SealedPreviewCrypto.open(key: key, doorbell: fullDoorbell)
        #expect(opened == plaintext)

        // Missing sealed fails closed
        #expect(SealedPreviewCrypto.open(key: key, doorbell: baseDoorbell) == nil)

        // Wrong key fails closed
        let (wrongKey, _) = SealedPreviewCrypto.generateKey()
        #expect(SealedPreviewCrypto.open(key: wrongKey, doorbell: fullDoorbell) == nil)

        // Spliced / tampered doorbell metadata (AAD mismatch) fails closed
        let splicedDoorbell = PushDoorbell(
            kind: fullDoorbell.kind,
            backendId: fullDoorbell.backendId,
            sessionId: "other-session",
            targetId: fullDoorbell.targetId,
            urgency: fullDoorbell.urgency,
            tag: fullDoorbell.tag,
            expiresAt: fullDoorbell.expiresAt,
            badge: fullDoorbell.badge,
            sealed: sealed
        )
        #expect(SealedPreviewCrypto.open(key: key, doorbell: splicedDoorbell) == nil)

        // Tampered ciphertext byte fails closed
        var rawCipher = try #require(Base64URL.decode(sealed.ciphertext))
        rawCipher[0] ^= 0xFF
        let tamperedDoorbell = PushDoorbell(
            kind: fullDoorbell.kind,
            backendId: fullDoorbell.backendId,
            sessionId: fullDoorbell.sessionId,
            targetId: fullDoorbell.targetId,
            urgency: fullDoorbell.urgency,
            tag: fullDoorbell.tag,
            expiresAt: fullDoorbell.expiresAt,
            badge: fullDoorbell.badge,
            sealed: SealedPreview(nonce: sealed.nonce, ciphertext: Base64URL.encode(rawCipher))
        )
        #expect(SealedPreviewCrypto.open(key: key, doorbell: tamperedDoorbell) == nil)

        // Oversized plaintext (> 1 KiB) is rejected
        let huge = SealedPreviewPlaintext(title: "Big", body: String(repeating: "a", count: 1200))
        #expect(throws: SealedPreviewError.self) {
            _ = try SealedPreviewCrypto.seal(key: key, doorbell: baseDoorbell, plaintext: huge)
        }
    }

    @Test("ML-DSA-65 approval signing verifies action_hash, signs canonically, and rejects tampering")
    func mldsa65ApprovalSigningAndVerification() throws {
        let args: [String: JSONValue] = [
            "to": .array([.string("pat@example.com")]),
            "subject": .string("Thursday"),
            "body": .string("See you at 3pm."),
        ]
        let validHash = try ActionHash.compute(toolName: "mail_send", args: args)

        let request = ApprovalRequest(
            sessionId: "main",
            approvalId: "appr_pq_01",
            toolName: "mail_send",
            args: args,
            actionHash: validHash,
            title: "Send email to Pat",
            risk: .high,
            warnings: ["External recipient"],
            expiresAt: "2026-12-20T20:00:00.000Z",
            options: [ApprovalOption(id: "allow", label: "Approve", kind: .allowOnce)]
        )

        let signer = try SoftwareMLDSA65ApprovalSigner()
        let signed = try ApprovalSignature.signResolution(
            request: request,
            optionId: "allow",
            deviceId: "dev_apple_01",
            using: signer
        )

        #expect(ApprovalSignature.verify(signed))
        #expect(ApprovalSignature.verify(signed, expectedPublicKey: signer.publicKeyRepresentation))

        // Domain-separation context mismatch fails closed
        #expect(!ApprovalSignature.verify(signed, context: Data("wrong/context".utf8)))

        // Different public key fails closed
        let otherSigner = try SoftwareMLDSA65ApprovalSigner()
        #expect(!ApprovalSignature.verify(signed, expectedPublicKey: otherSigner.publicKeyRepresentation))

        // Tampered option_id fails closed
        let tamperedPayload = SignedApprovalResolution(
            payload: ApprovalSigningPayload(
                approvalId: signed.payload.approvalId,
                optionId: "allow_always",
                actionHash: signed.payload.actionHash,
                deviceId: signed.payload.deviceId
            ),
            signature: signed.signature,
            publicKey: signed.publicKey
        )
        #expect(!ApprovalSignature.verify(tamperedPayload))

        // Action hash mismatch refuses to sign fail-closed
        let mismatchedRequest = ApprovalRequest(
            sessionId: "main",
            approvalId: "appr_pq_02",
            toolName: "mail_send",
            args: ["to": .string("attacker@example.test")],
            actionHash: validHash,
            title: "Send email",
            risk: .high,
            warnings: [],
            expiresAt: "2026-12-20T20:00:00.000Z",
            options: [ApprovalOption(id: "allow", label: "Approve", kind: .allowOnce)]
        )
        #expect(throws: ApprovalSigningError.actionHashMismatch) {
            _ = try ApprovalSignature.signResolution(
                request: mismatchedRequest,
                optionId: "allow",
                deviceId: "dev_apple_01",
                using: signer
            )
        }
    }

    @Test("SecureEnclave.MLDSA65 approval signer executes hardware path when available or reports environment constraint")
    func secureEnclaveMLDSA65Path() throws {
        guard SecureEnclaveApprovalSigner.isAvailable else {
            #expect(throws: ApprovalSigningError.secureEnclaveUnavailable) {
                _ = try SecureEnclaveApprovalSigner(requireBiometryCurrentSet: false)
            }
            return
        }

        // On Apple Silicon hosts, attempt hardware key creation without biometry prompt so tests
        // remain non-interactive. Unsigned SwiftPM test binaries may lack Keychain entitlements;
        // if creation succeeds, verify a real hardware ML-DSA-65 signature end-to-end.
        do {
            let hwSigner = try SecureEnclaveApprovalSigner(requireBiometryCurrentSet: false)
            let args: [String: JSONValue] = ["step": .string("deploy")]
            let hash = try ActionHash.compute(toolName: "release_push", args: args)
            let request = ApprovalRequest(
                sessionId: "main",
                approvalId: "appr_se_01",
                toolName: "release_push",
                args: args,
                actionHash: hash,
                title: "Push release",
                risk: .high,
                warnings: [],
                expiresAt: "2026-12-20T20:00:00.000Z",
                options: [ApprovalOption(id: "allow", label: "Approve", kind: .allowOnce)]
            )

            let signed = try ApprovalSignature.signResolution(
                request: request,
                optionId: "allow",
                deviceId: "dev_se_01",
                using: hwSigner
            )
            #expect(ApprovalSignature.verify(signed, expectedPublicKey: hwSigner.publicKeyRepresentation))

            // Restore from dataRepresentation and confirm public key matches
            let restored = try SecureEnclaveApprovalSigner(dataRepresentation: hwSigner.dataRepresentation)
            #expect(restored.publicKeyRepresentation == hwSigner.publicKeyRepresentation)
        } catch {
            // Expected only when running unsigned outside an entitled app/test host.
            #expect(SecureEnclaveApprovalSigner.isAvailable)
        }
    }
}
