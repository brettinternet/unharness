import Foundation
import SwiftData
import Testing
@testable import UnharnessKit

@Suite("Offline SwiftData Cache & UUIDv7 Idempotent Replay")
struct OfflineQueueTests {
    @Test("UUIDv7 generates valid, strictly monotonic RFC 9562 keys")
    func uuidV7Monotonicity() {
        var keys: [String] = []
        for _ in 0..<250 {
            let key = UUIDv7.generate()
            #expect(UUIDv7.isValid(key))
            keys.append(key)
        }
        for index in 1..<keys.count {
            #expect(keys[index - 1] < keys[index], "UUIDv7 keys must be strictly monotonic")
        }
    }

    @Test("SwiftData offline cache persists drafts and replays queued messages with preserved UUIDv7 keys")
    func draftsAndReconnectReplay() async throws {
        let container = try OfflineQueueStore.makeContainer(inMemory: true)
        let store = OfflineQueueStore(modelContainer: container)

        // 1. Save, update, and load draft
        let attachment = Attachment(name: "note.txt", mimeType: "text/plain", data: "aGVsbG8=")
        _ = try await store.saveDraft(
            backendId: "acme",
            sessionId: "main",
            text: "Draft 1",
            attachments: [attachment]
        )
        _ = try await store.saveDraft(
            backendId: "acme",
            sessionId: "main",
            text: "Draft 2",
            attachments: [attachment]
        )
        let loadedDraft = try await store.loadDraft(backendId: "acme", sessionId: "main")
        #expect(loadedDraft?.text == "Draft 2")
        #expect(loadedDraft?.attachments == [attachment])

        // 2. Enqueue two outbound messages while offline (first clears draft)
        let first = try await store.enqueueMessage(
            backendId: "acme",
            sessionId: "main",
            text: "First offline message",
            mode: .steer
        )
        let second = try await store.enqueueMessage(
            backendId: "acme",
            sessionId: "main",
            text: "Second offline message",
            mode: .followUp
        )

        #expect(UUIDv7.isValid(first.idempotencyKey))
        #expect(UUIDv7.isValid(second.idempotencyKey))
        #expect(first.idempotencyKey < second.idempotencyKey)
        #expect(try await store.loadDraft(backendId: "acme", sessionId: "main") == nil)

        // 3. First reconnect: first delivers, second hits a transient network error
        actor AttemptRecorder {
            var deliveredKeys: [String] = []
            func record(_ key: String) { deliveredKeys.append(key) }
            func snapshot() -> [String] { deliveredKeys }
        }
        let recorder = AttemptRecorder()
        let firstKey = first.idempotencyKey
        let secondKey = second.idempotencyKey

        let summary1 = try await store.replayPending(backendId: "acme") { item in
            await recorder.record(item.idempotencyKey)
            if item.idempotencyKey == firstKey {
                return .delivered
            }
            return .transientFailure("offline")
        }

        #expect(summary1.deliveredKeys == [firstKey])
        #expect(summary1.retainedKeys == [secondKey])
        #expect(summary1.failedKeys.isEmpty)
        #expect(!summary1.stoppedForUnauthorized)

        let remainingAfterFirst = try await store.pendingMessages(backendId: "acme")
        #expect(remainingAfterFirst.count == 1)
        #expect(remainingAfterFirst[0].idempotencyKey == secondKey)
        #expect(remainingAfterFirst[0].retryCount == 1)

        // 4. Second reconnect: replays second with the EXACT SAME UUIDv7 idempotency key
        let summary2 = try await store.replayPending(backendId: "acme") { item in
            await recorder.record(item.idempotencyKey)
            let req = item.toSendMessageRequest()
            #expect(req.idempotencyKey == secondKey)
            #expect(req.text == "Second offline message")
            #expect(req.mode == .followUp)
            return .delivered
        }

        #expect(summary2.deliveredKeys == [secondKey])
        #expect(try await store.pendingMessages(backendId: "acme").isEmpty)
        #expect(await recorder.snapshot() == [firstKey, secondKey, secondKey])
    }

    @Test("Permanent 4xx marks message failed; 401 unauthorized pauses replay without losing queue")
    func permanentAndUnauthorizedOutcomes() async throws {
        let container = try OfflineQueueStore.makeContainer(inMemory: true)
        let store = OfflineQueueStore(modelContainer: container)

        let bad = try await store.enqueueMessage(backendId: "acme", sessionId: "main", text: "Too large")
        let queued = try await store.enqueueMessage(backendId: "acme", sessionId: "main", text: "Valid")
        let badKey = bad.idempotencyKey
        let queuedKey = queued.idempotencyKey

        let summary = try await store.replayPending(backendId: "acme") { item in
            if item.idempotencyKey == badKey {
                return .permanentFailure("payload_too_large")
            }
            return .unauthorized
        }

        #expect(summary.failedKeys == [badKey])
        #expect(summary.retainedKeys == [queuedKey])
        #expect(summary.stoppedForUnauthorized)

        let pending = try await store.pendingMessages(backendId: "acme")
        #expect(pending.map(\.idempotencyKey) == [queuedKey])

        let all = try await store.allMessages(backendId: "acme")
        let failedItem = all.first(where: { $0.idempotencyKey == badKey })
        #expect(failedItem?.status == .failed)
        #expect(failedItem?.lastError == "payload_too_large")
    }
}
