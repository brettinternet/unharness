import Foundation
import SwiftData

// MARK: - SwiftData Offline Models

public enum OutboundMessageStatus: String, Codable, Sendable, Equatable {
    case pending
    case failed
}

@Model
public final class QueuedOutboundMessage {
    @Attribute(.unique) public var idempotencyKey: String
    public var backendId: String
    public var sessionId: String
    public var text: String
    public var attachmentsData: Data?
    public var modeRaw: String?
    public var replyTo: String?
    public var optionIds: [String]?
    public var answersData: Data?
    public var createdAt: Date
    public var statusRaw: String
    public var lastError: String?
    public var retryCount: Int

    public init(
        idempotencyKey: String,
        backendId: String,
        sessionId: String,
        text: String,
        attachmentsData: Data? = nil,
        modeRaw: String? = nil,
        replyTo: String? = nil,
        optionIds: [String]? = nil,
        answersData: Data? = nil,
        createdAt: Date = Date(),
        statusRaw: String = OutboundMessageStatus.pending.rawValue,
        lastError: String? = nil,
        retryCount: Int = 0
    ) {
        self.idempotencyKey = idempotencyKey
        self.backendId = backendId
        self.sessionId = sessionId
        self.text = text
        self.attachmentsData = attachmentsData
        self.modeRaw = modeRaw
        self.replyTo = replyTo
        self.optionIds = optionIds
        self.answersData = answersData
        self.createdAt = createdAt
        self.statusRaw = statusRaw
        self.lastError = lastError
        self.retryCount = retryCount
    }
}

@Model
public final class CachedDraft {
    @Attribute(.unique) public var cacheKey: String
    public var backendId: String
    public var sessionId: String
    public var text: String
    public var attachmentsData: Data?
    public var updatedAt: Date

    public init(
        backendId: String,
        sessionId: String,
        text: String,
        attachmentsData: Data? = nil,
        updatedAt: Date = Date()
    ) {
        self.cacheKey = "\(backendId):\(sessionId)"
        self.backendId = backendId
        self.sessionId = sessionId
        self.text = text
        self.attachmentsData = attachmentsData
        self.updatedAt = updatedAt
    }
}

// MARK: - Sendable Value Snapshots

public struct QueuedOutboundMessageSnapshot: Sendable, Equatable {
    public let idempotencyKey: String
    public let backendId: String
    public let sessionId: String
    public let text: String
    public let attachments: [Attachment]
    public let mode: BusyMode?
    public let replyTo: String?
    public let optionIds: [String]?
    public let answers: [QuestionItemAnswer]?
    public let createdAt: Date
    public let status: OutboundMessageStatus
    public let lastError: String?
    public let retryCount: Int

    public func toSendMessageRequest(clientContext: ClientContext? = nil) -> SendMessageRequest {
        SendMessageRequest(
            idempotencyKey: idempotencyKey,
            text: text.isEmpty ? nil : text,
            attachments: attachments.isEmpty ? nil : attachments,
            mode: mode,
            replyTo: replyTo,
            optionIds: optionIds,
            answers: answers,
            clientContext: clientContext
        )
    }
}

public struct CachedDraftSnapshot: Sendable, Equatable {
    public let backendId: String
    public let sessionId: String
    public let text: String
    public let attachments: [Attachment]
    public let updatedAt: Date
}

public enum OutboundDeliveryOutcome: Sendable, Equatable {
    case delivered
    case transientFailure(String)
    case permanentFailure(String)
    case unauthorized
}

public struct ReplaySummary: Sendable, Equatable {
    public let deliveredKeys: [String]
    public let retainedKeys: [String]
    public let failedKeys: [String]
    public let stoppedForUnauthorized: Bool
}

// MARK: - Actor-Isolated SwiftData Offline Queue

/// Swift 6 `@ModelActor` offline cache storing composer drafts and outbound messages in SwiftData
/// and replaying queued messages in FIFO order with preserved UUIDv7 `idempotency_key`s on reconnect.
@ModelActor
public actor OfflineQueueStore {
    /// Create a configured SwiftData `ModelContainer` for `UnharnessKit` offline persistence.
    public static func makeContainer(inMemory: Bool = false) throws -> ModelContainer {
        let schema = Schema([QueuedOutboundMessage.self, CachedDraft.self])
        let configuration = ModelConfiguration(schema: schema, isStoredInMemoryOnly: inMemory)
        return try ModelContainer(for: schema, configurations: [configuration])
    }

    // MARK: Drafts

    @discardableResult
    public func saveDraft(
        backendId: String,
        sessionId: String,
        text: String,
        attachments: [Attachment] = []
    ) throws -> CachedDraftSnapshot {
        let key = "\(backendId):\(sessionId)"
        let encodedAttachments: Data? = attachments.isEmpty ? nil : try JSONEncoder().encode(attachments)
        let now = Date()

        let descriptor = FetchDescriptor<CachedDraft>(
            predicate: #Predicate { $0.cacheKey == key }
        )
        if let existing = try modelContext.fetch(descriptor).first {
            existing.text = text
            existing.attachmentsData = encodedAttachments
            existing.updatedAt = now
        } else {
            let draft = CachedDraft(
                backendId: backendId,
                sessionId: sessionId,
                text: text,
                attachmentsData: encodedAttachments,
                updatedAt: now
            )
            modelContext.insert(draft)
        }
        try modelContext.save()

        return CachedDraftSnapshot(
            backendId: backendId,
            sessionId: sessionId,
            text: text,
            attachments: attachments,
            updatedAt: now
        )
    }

    public func loadDraft(backendId: String, sessionId: String) throws -> CachedDraftSnapshot? {
        let key = "\(backendId):\(sessionId)"
        let descriptor = FetchDescriptor<CachedDraft>(
            predicate: #Predicate { $0.cacheKey == key }
        )
        guard let draft = try modelContext.fetch(descriptor).first else {
            return nil
        }
        let attachments: [Attachment]
        if let data = draft.attachmentsData {
            attachments = (try? JSONDecoder().decode([Attachment].self, from: data)) ?? []
        } else {
            attachments = []
        }
        return CachedDraftSnapshot(
            backendId: draft.backendId,
            sessionId: draft.sessionId,
            text: draft.text,
            attachments: attachments,
            updatedAt: draft.updatedAt
        )
    }

    public func clearDraft(backendId: String, sessionId: String) throws {
        let key = "\(backendId):\(sessionId)"
        let descriptor = FetchDescriptor<CachedDraft>(
            predicate: #Predicate { $0.cacheKey == key }
        )
        for draft in try modelContext.fetch(descriptor) {
            modelContext.delete(draft)
        }
        try modelContext.save()
    }

    // MARK: Outbound Queue

    @discardableResult
    public func enqueueMessage(
        backendId: String,
        sessionId: String,
        text: String,
        attachments: [Attachment] = [],
        mode: BusyMode? = nil,
        replyTo: String? = nil,
        optionIds: [String]? = nil,
        answers: [QuestionItemAnswer]? = nil,
        clearDraft: Bool = true
    ) throws -> QueuedOutboundMessageSnapshot {
        let idempotencyKey = UUIDv7.generate()
        let encodedAttachments: Data? = attachments.isEmpty ? nil : try JSONEncoder().encode(attachments)
        let record = QueuedOutboundMessage(
            idempotencyKey: idempotencyKey,
            backendId: backendId,
            sessionId: sessionId,
            text: text,
            attachmentsData: encodedAttachments,
            modeRaw: mode?.rawValue,
            replyTo: replyTo,
            optionIds: optionIds,
            answersData: try answers.map { try JSONEncoder().encode($0) }
        )
        modelContext.insert(record)
        if clearDraft {
            let key = "\(backendId):\(sessionId)"
            let draftDescriptor = FetchDescriptor<CachedDraft>(
                predicate: #Predicate { $0.cacheKey == key }
            )
            for draft in try modelContext.fetch(draftDescriptor) {
                modelContext.delete(draft)
            }
        }
        try modelContext.save()
        return snapshot(from: record)
    }

    public func pendingMessages(backendId: String) throws -> [QueuedOutboundMessageSnapshot] {
        let pendingRaw = OutboundMessageStatus.pending.rawValue
        let descriptor = FetchDescriptor<QueuedOutboundMessage>(
            predicate: #Predicate { $0.backendId == backendId && $0.statusRaw == pendingRaw }
        )
        return try modelContext.fetch(descriptor)
            .map(snapshot(from:))
            .sorted { $0.idempotencyKey < $1.idempotencyKey }
    }

    public func allMessages(backendId: String) throws -> [QueuedOutboundMessageSnapshot] {
        let descriptor = FetchDescriptor<QueuedOutboundMessage>(
            predicate: #Predicate { $0.backendId == backendId }
        )
        return try modelContext.fetch(descriptor)
            .map(snapshot(from:))
            .sorted { $0.idempotencyKey < $1.idempotencyKey }
    }

    /// Replay all pending outbound messages for `backendId` in FIFO order using their preserved
    /// UUIDv7 `idempotency_key`s.
    public func replayPending(
        backendId: String,
        using deliver: @Sendable (QueuedOutboundMessageSnapshot) async -> OutboundDeliveryOutcome
    ) async throws -> ReplaySummary {
        let queue = try pendingMessages(backendId: backendId)
        var deliveredKeys: [String] = []
        var retainedKeys: [String] = []
        var failedKeys: [String] = []
        var stoppedForUnauthorized = false

        for item in queue {
            let outcome = await deliver(item)
            let key = item.idempotencyKey
            let descriptor = FetchDescriptor<QueuedOutboundMessage>(
                predicate: #Predicate { $0.idempotencyKey == key }
            )
            guard let record = try modelContext.fetch(descriptor).first else {
                continue
            }

            switch outcome {
            case .delivered:
                modelContext.delete(record)
                deliveredKeys.append(key)
            case .transientFailure(let reason):
                record.retryCount += 1
                record.lastError = reason
                retainedKeys.append(key)
            case .permanentFailure(let reason):
                record.statusRaw = OutboundMessageStatus.failed.rawValue
                record.lastError = reason
                failedKeys.append(key)
            case .unauthorized:
                retainedKeys.append(key)
                stoppedForUnauthorized = true
            }
            try modelContext.save()

            if stoppedForUnauthorized {
                break
            }
        }

        return ReplaySummary(
            deliveredKeys: deliveredKeys,
            retainedKeys: retainedKeys,
            failedKeys: failedKeys,
            stoppedForUnauthorized: stoppedForUnauthorized
        )
    }

    private func snapshot(from record: QueuedOutboundMessage) -> QueuedOutboundMessageSnapshot {
        let attachments: [Attachment]
        if let data = record.attachmentsData {
            attachments = (try? JSONDecoder().decode([Attachment].self, from: data)) ?? []
        } else {
            attachments = []
        }
        return QueuedOutboundMessageSnapshot(
            idempotencyKey: record.idempotencyKey,
            backendId: record.backendId,
            sessionId: record.sessionId,
            text: record.text,
            attachments: attachments,
            mode: record.modeRaw.map { BusyMode(openRawValue: $0) },
            replyTo: record.replyTo,
            optionIds: record.optionIds,
            answers: record.answersData.flatMap { try? JSONDecoder().decode([QuestionItemAnswer].self, from: $0) },
            createdAt: record.createdAt,
            status: OutboundMessageStatus(rawValue: record.statusRaw) ?? .pending,
            lastError: record.lastError,
            retryCount: record.retryCount
        )
    }
}
