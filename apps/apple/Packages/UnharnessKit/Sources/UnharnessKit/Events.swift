import Foundation

// MARK: - Durable Event Payloads (16)

public struct MessageCreatedEvent: Codable, Sendable, Equatable {
    public let seq: Int
    public let ts: String
    public let messageId: String
    public let role: MessageRole
    public let origin: MessageOrigin
    public let channel: String?
    public let idempotencyKey: String?
    public let disposition: MessageDisposition?
    public let replyTo: String?
    public let optionIds: [String]?
    public let answers: [QuestionItemAnswer]?
    public let parts: [MessagePart]

    private enum CodingKeys: String, CodingKey {
        case seq, ts
        case messageId = "message_id"
        case role, origin, channel
        case idempotencyKey = "idempotency_key"
        case disposition
        case replyTo = "reply_to"
        case optionIds = "option_ids"
        case answers
        case parts
    }
}

public struct MessageUpdatedEvent: Codable, Sendable, Equatable {
    public let seq: Int
    public let ts: String
    public let messageId: String
    public let status: MessageQueueStatus

    private enum CodingKeys: String, CodingKey {
        case seq, ts
        case messageId = "message_id"
        case status
    }
}

public struct MessageDeletedEvent: Codable, Sendable, Equatable {
    public let seq: Int
    public let ts: String
    public let messageId: String

    private enum CodingKeys: String, CodingKey {
        case seq, ts
        case messageId = "message_id"
    }
}

public struct MessageFeedbackEvent: Codable, Sendable, Equatable {
    public let seq: Int
    public let ts: String
    public let messageId: String
    public let rating: Int?
    public let note: String?
    public let updatedBy: String?

    private enum CodingKeys: String, CodingKey {
        case seq, ts
        case messageId = "message_id"
        case rating, note
        case updatedBy = "updated_by"
    }
}

public struct RunStartedEvent: Codable, Sendable, Equatable {
    public let seq: Int
    public let ts: String
    public let runId: String
    public let trigger: RunTrigger
    public let model: String?

    private enum CodingKeys: String, CodingKey {
        case seq, ts
        case runId = "run_id"
        case trigger, model
    }
}

public struct ToolStartedEvent: Codable, Sendable, Equatable {
    public let seq: Int
    public let ts: String
    public let toolCallId: String
    public let name: String
    public let label: String
    public let argsPreview: String
    public let runId: String?
    public let approvalId: String?
    public let subagentId: String?

    private enum CodingKeys: String, CodingKey {
        case seq, ts
        case toolCallId = "tool_call_id"
        case name, label
        case argsPreview = "args_preview"
        case runId = "run_id"
        case approvalId = "approval_id"
        case subagentId = "subagent_id"
    }
}

public struct ToolCompletedEvent: Codable, Sendable, Equatable {
    public let seq: Int
    public let ts: String
    public let toolCallId: String
    public let status: ToolCompletedStatus
    public let summary: String
    public let runId: String?
    public let approvalId: String?
    public let artifactId: String?

    private enum CodingKeys: String, CodingKey {
        case seq, ts
        case toolCallId = "tool_call_id"
        case status, summary
        case runId = "run_id"
        case approvalId = "approval_id"
        case artifactId = "artifact_id"
    }
}

public struct SubagentStartedEvent: Codable, Sendable, Equatable {
    public let seq: Int
    public let ts: String
    public let runId: String?
    public let subagentId: String
    public let label: String
    public let tier: SubagentTier?
    public let model: String?

    private enum CodingKeys: String, CodingKey {
        case seq, ts
        case runId = "run_id"
        case subagentId = "subagent_id"
        case label, tier, model
    }
}

public struct SubagentCompletedEvent: Codable, Sendable, Equatable {
    public let seq: Int
    public let ts: String
    public let runId: String?
    public let subagentId: String
    public let status: SubagentCompletedStatus
    public let summary: String
    public let artifactId: String?

    private enum CodingKeys: String, CodingKey {
        case seq, ts
        case runId = "run_id"
        case subagentId = "subagent_id"
        case status, summary
        case artifactId = "artifact_id"
    }
}

public struct ApprovalRequestedEvent: Codable, Sendable, Equatable {
    public let seq: Int
    public let ts: String
    public let sessionId: String
    public let approvalId: String
    public let toolName: String
    public let args: [String: JSONValue]
    public let actionHash: String
    public let title: String
    public let risk: ApprovalRisk
    public let hostBadge: String?
    public let warnings: [String]
    public let provenance: ApprovalProvenance?
    public let expiresAt: String
    public let options: [ApprovalOption]
    public let runId: String?

    private enum CodingKeys: String, CodingKey {
        case seq, ts
        case sessionId = "session_id"
        case approvalId = "approval_id"
        case toolName = "tool_name"
        case args
        case actionHash = "action_hash"
        case title, risk
        case hostBadge = "host_badge"
        case warnings, provenance
        case expiresAt = "expires_at"
        case options
        case runId = "run_id"
    }

    public var request: ApprovalRequest {
        ApprovalRequest(
            sessionId: sessionId,
            approvalId: approvalId,
            toolName: toolName,
            args: args,
            actionHash: actionHash,
            title: title,
            risk: risk,
            hostBadge: hostBadge,
            warnings: warnings,
            provenance: provenance,
            expiresAt: expiresAt,
            options: options,
            runId: runId
        )
    }
}

public struct ApprovalResolvedEvent: Codable, Sendable, Equatable {
    public let seq: Int
    public let ts: String
    public let sessionId: String
    public let approvalId: String
    public let optionId: String?
    public let status: ApprovalResolutionEventStatus
    public let resolvedBy: String?
    public let resolvedAt: String

    private enum CodingKeys: String, CodingKey {
        case seq, ts
        case sessionId = "session_id"
        case approvalId = "approval_id"
        case optionId = "option_id"
        case status
        case resolvedBy = "resolved_by"
        case resolvedAt = "resolved_at"
    }
}

public struct QuestionRequestedEvent: Codable, Sendable, Equatable {
    public let seq: Int
    public let ts: String
    public let sessionId: String
    public let questionId: String
    public let prompt: String
    public let options: [QuestionOption]
    public let multiSelect: Bool?
    public let allowText: Bool
    public let questions: [QuestionItem]?
    public let expiresAt: String?
    public let runId: String?

    private enum CodingKeys: String, CodingKey {
        case seq, ts
        case sessionId = "session_id"
        case questionId = "question_id"
        case prompt, options
        case multiSelect = "multi_select"
        case allowText = "allow_text"
        case questions
        case expiresAt = "expires_at"
        case runId = "run_id"
    }

    public var request: QuestionRequest {
        QuestionRequest(
            sessionId: sessionId,
            questionId: questionId,
            prompt: prompt,
            options: options,
            multiSelect: multiSelect,
            allowText: allowText,
            questions: questions,
            expiresAt: expiresAt,
            runId: runId
        )
    }
}

public struct QuestionResolvedEvent: Codable, Sendable, Equatable {
    public let seq: Int
    public let ts: String
    public let sessionId: String
    public let questionId: String
    public let status: QuestionResolutionStatus
    public let answerMessageId: String?
    public let resolvedBy: String?

    private enum CodingKeys: String, CodingKey {
        case seq, ts
        case sessionId = "session_id"
        case questionId = "question_id"
        case status
        case answerMessageId = "answer_message_id"
        case resolvedBy = "resolved_by"
    }
}

public struct ArtifactCreatedEvent: Codable, Sendable, Equatable {
    public let seq: Int
    public let ts: String
    public let artifactId: String
    public let messageId: String?
    public let runId: String?
    public let kind: ArtifactKind
    public let title: String
    public let mimeType: String
    public let byteSize: Int
    public let inlinePreview: String?
    public let draft: ArtifactDraft?

    private enum CodingKeys: String, CodingKey {
        case seq, ts
        case artifactId = "artifact_id"
        case messageId = "message_id"
        case runId = "run_id"
        case kind, title
        case mimeType = "mime_type"
        case byteSize = "byte_size"
        case inlinePreview = "inline_preview"
        case draft
    }
}

public struct RunFinishedEvent: Codable, Sendable, Equatable {
    public let seq: Int
    public let ts: String
    public let runId: String
    public let status: RunFinishedStatus
    public let usage: RunUsage?
    public let error: String?

    private enum CodingKeys: String, CodingKey {
        case seq, ts
        case runId = "run_id"
        case status, usage, error
    }
}

public struct MarkerCreatedEvent: Codable, Sendable, Equatable {
    public let seq: Int
    public let ts: String
    public let markerId: String
    public let kind: MarkerKind
    public let label: String?

    private enum CodingKeys: String, CodingKey {
        case seq, ts
        case markerId = "marker_id"
        case kind, label
    }
}

public struct UnknownDurableEvent: Codable, Sendable, Equatable {
    public let seq: Int
    public let ts: String
    public let raw: [String: JSONValue]

    private enum CodingKeys: String, CodingKey {
        case seq, ts
    }

    public init(seq: Int, ts: String, raw: [String: JSONValue]) {
        self.seq = seq
        self.ts = ts
        self.raw = raw
    }

    public init(from decoder: any Decoder) throws {
        let rawObject = try decoder.singleValueContainer().decode([String: JSONValue].self)
        let container = try decoder.container(keyedBy: CodingKeys.self)
        self.seq = try container.decode(Int.self, forKey: .seq)
        self.ts = try container.decode(String.self, forKey: .ts)
        self.raw = rawObject
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(raw)
    }
}

// MARK: - Durable Event Envelope

public enum DurableEventEnvelope: Codable, Sendable, Equatable {
    case messageCreated(MessageCreatedEvent)
    case messageUpdated(MessageUpdatedEvent)
    case messageDeleted(MessageDeletedEvent)
    case messageFeedback(MessageFeedbackEvent)
    case runStarted(RunStartedEvent)
    case toolStarted(ToolStartedEvent)
    case toolCompleted(ToolCompletedEvent)
    case subagentStarted(SubagentStartedEvent)
    case subagentCompleted(SubagentCompletedEvent)
    case approvalRequested(ApprovalRequestedEvent)
    case approvalResolved(ApprovalResolvedEvent)
    case questionRequested(QuestionRequestedEvent)
    case questionResolved(QuestionResolvedEvent)
    case artifactCreated(ArtifactCreatedEvent)
    case runFinished(RunFinishedEvent)
    case markerCreated(MarkerCreatedEvent)
    case unknown(event: String, data: UnknownDurableEvent)

    public var eventName: String {
        switch self {
        case .messageCreated: "message.created"
        case .messageUpdated: "message.updated"
        case .messageDeleted: "message.deleted"
        case .messageFeedback: "message.feedback"
        case .runStarted: "run.started"
        case .toolStarted: "tool.started"
        case .toolCompleted: "tool.completed"
        case .subagentStarted: "subagent.started"
        case .subagentCompleted: "subagent.completed"
        case .approvalRequested: "approval.requested"
        case .approvalResolved: "approval.resolved"
        case .questionRequested: "question.requested"
        case .questionResolved: "question.resolved"
        case .artifactCreated: "artifact.created"
        case .runFinished: "run.finished"
        case .markerCreated: "marker.created"
        case .unknown(let name, _): name
        }
    }

    public var seq: Int {
        switch self {
        case .messageCreated(let e): e.seq
        case .messageUpdated(let e): e.seq
        case .messageDeleted(let e): e.seq
        case .messageFeedback(let e): e.seq
        case .runStarted(let e): e.seq
        case .toolStarted(let e): e.seq
        case .toolCompleted(let e): e.seq
        case .subagentStarted(let e): e.seq
        case .subagentCompleted(let e): e.seq
        case .approvalRequested(let e): e.seq
        case .approvalResolved(let e): e.seq
        case .questionRequested(let e): e.seq
        case .questionResolved(let e): e.seq
        case .artifactCreated(let e): e.seq
        case .runFinished(let e): e.seq
        case .markerCreated(let e): e.seq
        case .unknown(_, let e): e.seq
        }
    }

    public var ts: String {
        switch self {
        case .messageCreated(let e): e.ts
        case .messageUpdated(let e): e.ts
        case .messageDeleted(let e): e.ts
        case .messageFeedback(let e): e.ts
        case .runStarted(let e): e.ts
        case .toolStarted(let e): e.ts
        case .toolCompleted(let e): e.ts
        case .subagentStarted(let e): e.ts
        case .subagentCompleted(let e): e.ts
        case .approvalRequested(let e): e.ts
        case .approvalResolved(let e): e.ts
        case .questionRequested(let e): e.ts
        case .questionResolved(let e): e.ts
        case .artifactCreated(let e): e.ts
        case .runFinished(let e): e.ts
        case .markerCreated(let e): e.ts
        case .unknown(_, let e): e.ts
        }
    }

    private enum CodingKeys: String, CodingKey {
        case event, data
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let event = try container.decode(String.self, forKey: .event)
        switch event {
        case "message.created":
            self = .messageCreated(try container.decode(MessageCreatedEvent.self, forKey: .data))
        case "message.updated":
            self = .messageUpdated(try container.decode(MessageUpdatedEvent.self, forKey: .data))
        case "message.deleted":
            self = .messageDeleted(try container.decode(MessageDeletedEvent.self, forKey: .data))
        case "message.feedback":
            self = .messageFeedback(try container.decode(MessageFeedbackEvent.self, forKey: .data))
        case "run.started":
            self = .runStarted(try container.decode(RunStartedEvent.self, forKey: .data))
        case "tool.started":
            self = .toolStarted(try container.decode(ToolStartedEvent.self, forKey: .data))
        case "tool.completed":
            self = .toolCompleted(try container.decode(ToolCompletedEvent.self, forKey: .data))
        case "subagent.started":
            self = .subagentStarted(try container.decode(SubagentStartedEvent.self, forKey: .data))
        case "subagent.completed":
            self = .subagentCompleted(try container.decode(SubagentCompletedEvent.self, forKey: .data))
        case "approval.requested":
            self = .approvalRequested(try container.decode(ApprovalRequestedEvent.self, forKey: .data))
        case "approval.resolved":
            self = .approvalResolved(try container.decode(ApprovalResolvedEvent.self, forKey: .data))
        case "question.requested":
            self = .questionRequested(try container.decode(QuestionRequestedEvent.self, forKey: .data))
        case "question.resolved":
            self = .questionResolved(try container.decode(QuestionResolvedEvent.self, forKey: .data))
        case "artifact.created":
            self = .artifactCreated(try container.decode(ArtifactCreatedEvent.self, forKey: .data))
        case "run.finished":
            self = .runFinished(try container.decode(RunFinishedEvent.self, forKey: .data))
        case "marker.created":
            self = .markerCreated(try container.decode(MarkerCreatedEvent.self, forKey: .data))
        default:
            self = .unknown(
                event: event,
                data: try container.decode(UnknownDurableEvent.self, forKey: .data)
            )
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(eventName, forKey: .event)
        switch self {
        case .messageCreated(let e): try container.encode(e, forKey: .data)
        case .messageUpdated(let e): try container.encode(e, forKey: .data)
        case .messageDeleted(let e): try container.encode(e, forKey: .data)
        case .messageFeedback(let e): try container.encode(e, forKey: .data)
        case .runStarted(let e): try container.encode(e, forKey: .data)
        case .toolStarted(let e): try container.encode(e, forKey: .data)
        case .toolCompleted(let e): try container.encode(e, forKey: .data)
        case .subagentStarted(let e): try container.encode(e, forKey: .data)
        case .subagentCompleted(let e): try container.encode(e, forKey: .data)
        case .approvalRequested(let e): try container.encode(e, forKey: .data)
        case .approvalResolved(let e): try container.encode(e, forKey: .data)
        case .questionRequested(let e): try container.encode(e, forKey: .data)
        case .questionResolved(let e): try container.encode(e, forKey: .data)
        case .artifactCreated(let e): try container.encode(e, forKey: .data)
        case .runFinished(let e): try container.encode(e, forKey: .data)
        case .markerCreated(let e): try container.encode(e, forKey: .data)
        case .unknown(_, let e): try container.encode(e, forKey: .data)
        }
    }
}

// MARK: - Live & Control Event Payloads (18)

public struct SessionSnapshotEvent: Codable, Sendable, Equatable {
    public let epoch: String
    public let lastSeq: Int
    public let session: SessionSummary
    public let events: [DurableEventEnvelope]
    public let pendingApprovals: [ApprovalRequest]
    public let openQuestions: [QuestionRequest]
    public let activeRuns: [ActiveRun]
    public let options: [SessionOption]?
    public let plan: SessionPlan?

    private enum CodingKeys: String, CodingKey {
        case epoch
        case lastSeq = "last_seq"
        case session, events
        case pendingApprovals = "pending_approvals"
        case openQuestions = "open_questions"
        case activeRuns = "active_runs"
        case options, plan
    }
}

public struct SessionsSnapshotEvent: Codable, Sendable, Equatable {
    public let sessions: [SessionSummary]
    public let pendingApprovals: [ApprovalRequest]
    public let openQuestions: [QuestionRequest]

    public init(
        sessions: [SessionSummary],
        pendingApprovals: [ApprovalRequest],
        openQuestions: [QuestionRequest]
    ) {
        self.sessions = sessions
        self.pendingApprovals = pendingApprovals
        self.openQuestions = openQuestions
    }

    private enum CodingKeys: String, CodingKey {
        case sessions
        case pendingApprovals = "pending_approvals"
        case openQuestions = "open_questions"
    }
}

public struct SessionDeletedEvent: Codable, Sendable, Equatable {
    public let sessionId: String

    private enum CodingKeys: String, CodingKey {
        case sessionId = "session_id"
    }
}

public struct SessionOptionsUpdatedEvent: Codable, Sendable, Equatable {
    public let options: [SessionOption]
    public let changedBy: SessionOptionsChangedBy?
    public let reason: String?

    private enum CodingKeys: String, CodingKey {
        case options
        case changedBy = "changed_by"
        case reason
    }
}

public struct PlanRemovedEvent: Codable, Sendable, Equatable {
    public let planId: String?
    public let runId: String?

    private enum CodingKeys: String, CodingKey {
        case planId = "plan_id"
        case runId = "run_id"
    }
}

public struct RunWaitUpdatedEvent: Codable, Sendable, Equatable {
    public let runId: String
    public let wait: RunWait?

    private enum CodingKeys: String, CodingKey {
        case runId = "run_id"
        case wait
    }
}

public struct MessagePartialEvent: Codable, Sendable, Equatable {
    public let runId: String
    public let messageId: String
    public let parts: [MessagePart]

    private enum CodingKeys: String, CodingKey {
        case runId = "run_id"
        case messageId = "message_id"
        case parts
    }
}

public struct TextDeltaEvent: Codable, Sendable, Equatable {
    public let runId: String
    public let messageId: String
    public let delta: String

    private enum CodingKeys: String, CodingKey {
        case runId = "run_id"
        case messageId = "message_id"
        case delta
    }
}

public struct ThinkingDeltaEvent: Codable, Sendable, Equatable {
    public let runId: String
    public let messageId: String
    public let delta: String

    private enum CodingKeys: String, CodingKey {
        case runId = "run_id"
        case messageId = "message_id"
        case delta
    }
}

public struct ToolProgressEvent: Codable, Sendable, Equatable {
    public let toolCallId: String
    public let text: String
    public let runId: String?

    private enum CodingKeys: String, CodingKey {
        case toolCallId = "tool_call_id"
        case text
        case runId = "run_id"
    }
}

public struct LiveStartedEvent: Codable, Sendable, Equatable {
    public let callId: String
    public let deviceId: String
    public let transport: LiveVoiceTransport
    public let voice: String?

    private enum CodingKeys: String, CodingKey {
        case callId = "call_id"
        case deviceId = "device_id"
        case transport, voice
    }
}

public struct LiveTranscriptEvent: Codable, Sendable, Equatable {
    public let callId: String
    public let role: LiveTranscriptRole
    public let text: String
    public let finalized: Bool
    public let turnId: String

    private enum CodingKeys: String, CodingKey {
        case callId = "call_id"
        case role, text, finalized
        case turnId = "turn_id"
    }
}

public struct LiveStatusEvent: Codable, Sendable, Equatable {
    public let callId: String
    public let phase: LiveCallPhase
    public let queuedDelegations: Int
    public let activeBackgroundCount: Int
    public let muted: Bool?
    public let stagedCount: Int?

    private enum CodingKeys: String, CodingKey {
        case callId = "call_id"
        case phase
        case queuedDelegations = "queued_delegations"
        case activeBackgroundCount = "active_background_count"
        case muted
        case stagedCount = "staged_count"
    }
}

public struct LiveComposerPullEvent: Codable, Sendable, Equatable {
    public let callId: String
    public let pullId: String
    public let reason: String?

    private enum CodingKeys: String, CodingKey {
        case callId = "call_id"
        case pullId = "pull_id"
        case reason
    }
}

public struct LiveEndedEvent: Codable, Sendable, Equatable {
    public let callId: String
    public let reason: LiveCallEndReason
    public let error: String?

    private enum CodingKeys: String, CodingKey {
        case callId = "call_id"
        case reason, error
    }
}

public struct ReplayCompleteEvent: Codable, Sendable, Equatable {
    public let lastSeq: Int

    public init(lastSeq: Int) {
        self.lastSeq = lastSeq
    }

    private enum CodingKeys: String, CodingKey {
        case lastSeq = "last_seq"
    }
}

// MARK: - Stream Event Enums & Parsers

public enum SessionStreamEvent: Sendable, Equatable {
    case durable(DurableEventEnvelope)
    case sessionSnapshot(SessionSnapshotEvent)
    case sessionUpdated(SessionSummary)
    case sessionDeleted(SessionDeletedEvent)
    case sessionOptionsUpdated(SessionOptionsUpdatedEvent)
    case planUpdated(SessionPlan)
    case planRemoved(PlanRemovedEvent)
    case runWaitUpdated(RunWaitUpdatedEvent)
    case messagePartial(MessagePartialEvent)
    case textDelta(TextDeltaEvent)
    case thinkingDelta(ThinkingDeltaEvent)
    case toolProgress(ToolProgressEvent)
    case liveStarted(LiveStartedEvent)
    case liveTranscript(LiveTranscriptEvent)
    case liveStatus(LiveStatusEvent)
    case liveComposerPull(LiveComposerPullEvent)
    case liveEnded(LiveEndedEvent)
    case replayComplete(ReplayCompleteEvent)
    case unknown(event: String, data: JSONValue)

    /// Parse a session SSE event name and JSON payload.
    /// Rejects malformed known events; tolerates unknown event types and unknown fields.
    public static func decode(event: String, data: Data) throws -> SessionStreamEvent {
        let decoder = JSONDecoder()
        switch event {
        case "message.created":
            return .durable(.messageCreated(try decoder.decode(MessageCreatedEvent.self, from: data)))
        case "message.updated":
            return .durable(.messageUpdated(try decoder.decode(MessageUpdatedEvent.self, from: data)))
        case "message.deleted":
            return .durable(.messageDeleted(try decoder.decode(MessageDeletedEvent.self, from: data)))
        case "message.feedback":
            return .durable(.messageFeedback(try decoder.decode(MessageFeedbackEvent.self, from: data)))
        case "run.started":
            return .durable(.runStarted(try decoder.decode(RunStartedEvent.self, from: data)))
        case "tool.started":
            return .durable(.toolStarted(try decoder.decode(ToolStartedEvent.self, from: data)))
        case "tool.completed":
            return .durable(.toolCompleted(try decoder.decode(ToolCompletedEvent.self, from: data)))
        case "subagent.started":
            return .durable(.subagentStarted(try decoder.decode(SubagentStartedEvent.self, from: data)))
        case "subagent.completed":
            return .durable(.subagentCompleted(try decoder.decode(SubagentCompletedEvent.self, from: data)))
        case "approval.requested":
            return .durable(.approvalRequested(try decoder.decode(ApprovalRequestedEvent.self, from: data)))
        case "approval.resolved":
            return .durable(.approvalResolved(try decoder.decode(ApprovalResolvedEvent.self, from: data)))
        case "question.requested":
            return .durable(.questionRequested(try decoder.decode(QuestionRequestedEvent.self, from: data)))
        case "question.resolved":
            return .durable(.questionResolved(try decoder.decode(QuestionResolvedEvent.self, from: data)))
        case "artifact.created":
            return .durable(.artifactCreated(try decoder.decode(ArtifactCreatedEvent.self, from: data)))
        case "run.finished":
            return .durable(.runFinished(try decoder.decode(RunFinishedEvent.self, from: data)))
        case "marker.created":
            return .durable(.markerCreated(try decoder.decode(MarkerCreatedEvent.self, from: data)))
        case "session.snapshot":
            return .sessionSnapshot(try decoder.decode(SessionSnapshotEvent.self, from: data))
        case "session.updated":
            return .sessionUpdated(try decoder.decode(SessionSummary.self, from: data))
        case "session.deleted":
            return .sessionDeleted(try decoder.decode(SessionDeletedEvent.self, from: data))
        case "session.options.updated":
            return .sessionOptionsUpdated(try decoder.decode(SessionOptionsUpdatedEvent.self, from: data))
        case "plan.updated":
            return .planUpdated(try decoder.decode(SessionPlan.self, from: data))
        case "plan.removed":
            return .planRemoved(try decoder.decode(PlanRemovedEvent.self, from: data))
        case "run.wait.updated":
            return .runWaitUpdated(try decoder.decode(RunWaitUpdatedEvent.self, from: data))
        case "message.partial":
            return .messagePartial(try decoder.decode(MessagePartialEvent.self, from: data))
        case "text.delta":
            return .textDelta(try decoder.decode(TextDeltaEvent.self, from: data))
        case "thinking.delta":
            return .thinkingDelta(try decoder.decode(ThinkingDeltaEvent.self, from: data))
        case "tool.progress":
            return .toolProgress(try decoder.decode(ToolProgressEvent.self, from: data))
        case "live.started":
            return .liveStarted(try decoder.decode(LiveStartedEvent.self, from: data))
        case "live.transcript":
            return .liveTranscript(try decoder.decode(LiveTranscriptEvent.self, from: data))
        case "live.status":
            return .liveStatus(try decoder.decode(LiveStatusEvent.self, from: data))
        case "live.composer_pull":
            return .liveComposerPull(try decoder.decode(LiveComposerPullEvent.self, from: data))
        case "live.ended":
            return .liveEnded(try decoder.decode(LiveEndedEvent.self, from: data))
        case "replay.complete":
            return .replayComplete(try decoder.decode(ReplayCompleteEvent.self, from: data))
        default:
            let json = (try? decoder.decode(JSONValue.self, from: data)) ?? .null
            return .unknown(event: event, data: json)
        }
    }
}

public struct BackendApprovalResolvedPayload: Codable, Sendable, Equatable {
    public let sessionId: String
    public let approvalId: String
    public let optionId: String?
    public let status: ApprovalResolutionEventStatus
    public let resolvedBy: String?
    public let resolvedAt: String

    private enum CodingKeys: String, CodingKey {
        case sessionId = "session_id"
        case approvalId = "approval_id"
        case optionId = "option_id"
        case status
        case resolvedBy = "resolved_by"
        case resolvedAt = "resolved_at"
    }
}

public struct BackendQuestionResolvedPayload: Codable, Sendable, Equatable {
    public let sessionId: String
    public let questionId: String
    public let status: QuestionResolutionStatus
    public let answerMessageId: String?
    public let resolvedBy: String?

    private enum CodingKeys: String, CodingKey {
        case sessionId = "session_id"
        case questionId = "question_id"
        case status
        case answerMessageId = "answer_message_id"
        case resolvedBy = "resolved_by"
    }
}

public enum BackendStreamEvent: Sendable, Equatable {
    case sessionsSnapshot(SessionsSnapshotEvent)
    case sessionUpdated(SessionSummary)
    case sessionDeleted(SessionDeletedEvent)
    case approvalRequested(ApprovalRequest)
    case approvalResolved(BackendApprovalResolvedPayload)
    case questionRequested(QuestionRequest)
    case questionResolved(BackendQuestionResolvedPayload)
    case unknown(event: String, data: JSONValue)

    public static func decode(event: String, data: Data) throws -> BackendStreamEvent {
        let decoder = JSONDecoder()
        switch event {
        case "sessions.snapshot":
            return .sessionsSnapshot(try decoder.decode(SessionsSnapshotEvent.self, from: data))
        case "session.updated":
            return .sessionUpdated(try decoder.decode(SessionSummary.self, from: data))
        case "session.deleted":
            return .sessionDeleted(try decoder.decode(SessionDeletedEvent.self, from: data))
        case "approval.requested":
            return .approvalRequested(try decoder.decode(ApprovalRequest.self, from: data))
        case "approval.resolved":
            return .approvalResolved(try decoder.decode(BackendApprovalResolvedPayload.self, from: data))
        case "question.requested":
            return .questionRequested(try decoder.decode(QuestionRequest.self, from: data))
        case "question.resolved":
            return .questionResolved(try decoder.decode(BackendQuestionResolvedPayload.self, from: data))
        default:
            let json = (try? decoder.decode(JSONValue.self, from: data)) ?? .null
            return .unknown(event: event, data: json)
        }
    }
}
