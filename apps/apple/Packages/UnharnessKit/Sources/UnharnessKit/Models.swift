import Foundation

// MARK: - Forward-Compatible Open Enum Helper

/// Protocol for USP string enums that preserve unknown future values instead of failing decoding.
public protocol OpenStringEnum: RawRepresentable, Codable, Sendable, Equatable, Hashable where RawValue == String {
    init(openRawValue: String)
}

extension OpenStringEnum {
    public init(rawValue: String) {
        self.init(openRawValue: rawValue)
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.singleValueContainer()
        let raw = try container.decode(String.self)
        self.init(openRawValue: raw)
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}

// MARK: - Protocol Constants & Event IDs

public enum USPConstants: Sendable {
    public static let protocolVersion = "usp/1"
    public static let basePath = "/usp/v1"
    public static let handoffArtifactMimeType = "application/vnd.unharness.handoff+json"
}

public struct EventID: Sendable, Equatable, Hashable {
    public let epoch: String
    public let seq: Int

    public init(epoch: String, seq: Int) {
        self.epoch = epoch
        self.seq = seq
    }

    public var formatted: String {
        "\(epoch):\(seq)"
    }

    public static func format(epoch: String, seq: Int) -> String {
        "\(epoch):\(seq)"
    }

    public static func parse(_ raw: String) -> EventID? {
        guard let colonIndex = raw.firstIndex(of: ":") else { return nil }
        let epochPart = String(raw[..<colonIndex])
        let seqPart = String(raw[raw.index(after: colonIndex)...])
        guard !epochPart.isEmpty,
              !epochPart.contains(where: { $0.isWhitespace }),
              !seqPart.isEmpty,
              seqPart.allSatisfy({ $0.isASCII && $0.isNumber }),
              let seq = Int(seqPart),
              seq >= 0 else {
            return nil
        }
        return EventID(epoch: epochPart, seq: seq)
    }
}

// MARK: - Open Enums

public enum Scope: OpenStringEnum {
    case read, send, approve, admin
    case unknown(String)

    public init(openRawValue: String) {
        switch openRawValue {
        case "read": self = .read
        case "send": self = .send
        case "approve": self = .approve
        case "admin": self = .admin
        default: self = .unknown(openRawValue)
        }
    }

    public var rawValue: String {
        switch self {
        case .read: "read"
        case .send: "send"
        case .approve: "approve"
        case .admin: "admin"
        case .unknown(let v): v
        }
    }
}

public enum BusyMode: OpenStringEnum {
    case steer
    case followUp
    case unknown(String)

    public init(openRawValue: String) {
        switch openRawValue {
        case "steer": self = .steer
        case "follow_up": self = .followUp
        default: self = .unknown(openRawValue)
        }
    }

    public var rawValue: String {
        switch self {
        case .steer: "steer"
        case .followUp: "follow_up"
        case .unknown(let v): v
        }
    }
}

public enum ErrorCode: OpenStringEnum {
    case unauthorized, forbidden, notFound, invalidRequest, pairingInvalid
    case runActive, questionClosed, capabilityUnsupported, payloadTooLarge
    case unsupportedMediaType, rateLimited
    case unknown(String)

    public init(openRawValue: String) {
        switch openRawValue {
        case "unauthorized": self = .unauthorized
        case "forbidden": self = .forbidden
        case "not_found": self = .notFound
        case "invalid_request": self = .invalidRequest
        case "pairing_invalid": self = .pairingInvalid
        case "run_active": self = .runActive
        case "question_closed": self = .questionClosed
        case "capability_unsupported": self = .capabilityUnsupported
        case "payload_too_large": self = .payloadTooLarge
        case "unsupported_media_type": self = .unsupportedMediaType
        case "rate_limited": self = .rateLimited
        default: self = .unknown(openRawValue)
        }
    }

    public var rawValue: String {
        switch self {
        case .unauthorized: "unauthorized"
        case .forbidden: "forbidden"
        case .notFound: "not_found"
        case .invalidRequest: "invalid_request"
        case .pairingInvalid: "pairing_invalid"
        case .runActive: "run_active"
        case .questionClosed: "question_closed"
        case .capabilityUnsupported: "capability_unsupported"
        case .payloadTooLarge: "payload_too_large"
        case .unsupportedMediaType: "unsupported_media_type"
        case .rateLimited: "rate_limited"
        case .unknown(let v): v
        }
    }
}

public enum SessionStatus: OpenStringEnum {
    case idle, working, waiting, error
    case unknown(String)

    public init(openRawValue: String) {
        switch openRawValue {
        case "idle": self = .idle
        case "working": self = .working
        case "waiting": self = .waiting
        case "error": self = .error
        default: self = .unknown(openRawValue)
        }
    }

    public var rawValue: String {
        switch self {
        case .idle: "idle"
        case .working: "working"
        case .waiting: "waiting"
        case .error: "error"
        case .unknown(let v): v
        }
    }
}

public enum ApprovalRisk: OpenStringEnum {
    case normal, high
    case unknown(String)

    public init(openRawValue: String) {
        switch openRawValue {
        case "normal": self = .normal
        case "high": self = .high
        default: self = .unknown(openRawValue)
        }
    }

    public var rawValue: String {
        switch self {
        case .normal: "normal"
        case .high: "high"
        case .unknown(let v): v
        }
    }
}

public enum ApprovalOptionKind: OpenStringEnum {
    case allowOnce, allowAlways, rejectOnce, rejectAlways
    case unknown(String)

    public init(openRawValue: String) {
        switch openRawValue {
        case "allow_once": self = .allowOnce
        case "allow_always": self = .allowAlways
        case "reject_once": self = .rejectOnce
        case "reject_always": self = .rejectAlways
        default: self = .unknown(openRawValue)
        }
    }

    public var rawValue: String {
        switch self {
        case .allowOnce: "allow_once"
        case .allowAlways: "allow_always"
        case .rejectOnce: "reject_once"
        case .rejectAlways: "reject_always"
        case .unknown(let v): v
        }
    }
}

public enum ApprovalProvenanceIntegrity: OpenStringEnum {
    case trusted, untrusted
    case unknown(String)

    public init(openRawValue: String) {
        switch openRawValue {
        case "trusted": self = .trusted
        case "untrusted": self = .untrusted
        default: self = .unknown(openRawValue)
        }
    }

    public var rawValue: String {
        switch self {
        case .trusted: "trusted"
        case .untrusted: "untrusted"
        case .unknown(let v): v
        }
    }
}

public enum ApprovalProvenanceConfidentiality: OpenStringEnum {
    case `public`, `private`, restricted
    case unknown(String)

    public init(openRawValue: String) {
        switch openRawValue {
        case "public": self = .public
        case "private": self = .private
        case "restricted": self = .restricted
        default: self = .unknown(openRawValue)
        }
    }

    public var rawValue: String {
        switch self {
        case .public: "public"
        case .private: "private"
        case .restricted: "restricted"
        case .unknown(let v): v
        }
    }
}

public enum ApprovalProvenanceScope: OpenStringEnum {
    case turn, session
    case unknown(String)

    public init(openRawValue: String) {
        switch openRawValue {
        case "turn": self = .turn
        case "session": self = .session
        default: self = .unknown(openRawValue)
        }
    }

    public var rawValue: String {
        switch self {
        case .turn: "turn"
        case .session: "session"
        case .unknown(let v): v
        }
    }
}

public enum ApprovalResolutionEventStatus: OpenStringEnum {
    case resolved, expired, withdrawn
    case unknown(String)

    public init(openRawValue: String) {
        switch openRawValue {
        case "resolved": self = .resolved
        case "expired": self = .expired
        case "withdrawn": self = .withdrawn
        default: self = .unknown(openRawValue)
        }
    }

    public var rawValue: String {
        switch self {
        case .resolved: "resolved"
        case .expired: "expired"
        case .withdrawn: "withdrawn"
        case .unknown(let v): v
        }
    }
}

public enum QuestionResolutionStatus: OpenStringEnum {
    case answered, expired, withdrawn
    case unknown(String)

    public init(openRawValue: String) {
        switch openRawValue {
        case "answered": self = .answered
        case "expired": self = .expired
        case "withdrawn": self = .withdrawn
        default: self = .unknown(openRawValue)
        }
    }

    public var rawValue: String {
        switch self {
        case .answered: "answered"
        case .expired: "expired"
        case .withdrawn: "withdrawn"
        case .unknown(let v): v
        }
    }
}

public enum ArtifactKind: OpenStringEnum {
    case markdown, html, svg, diff, image, json, text, draft, card, handoff
    case unknown(String)

    public init(openRawValue: String) {
        switch openRawValue {
        case "markdown": self = .markdown
        case "html": self = .html
        case "svg": self = .svg
        case "diff": self = .diff
        case "image": self = .image
        case "json": self = .json
        case "text": self = .text
        case "draft": self = .draft
        case "card": self = .card
        case "handoff": self = .handoff
        default: self = .unknown(openRawValue)
        }
    }

    public var rawValue: String {
        switch self {
        case .markdown: "markdown"
        case .html: "html"
        case .svg: "svg"
        case .diff: "diff"
        case .image: "image"
        case .json: "json"
        case .text: "text"
        case .draft: "draft"
        case .card: "card"
        case .handoff: "handoff"
        case .unknown(let v): v
        }
    }
}

public enum ArtifactDraftChannel: OpenStringEnum {
    case email, sms, other
    case unknown(String)

    public init(openRawValue: String) {
        switch openRawValue {
        case "email": self = .email
        case "sms": self = .sms
        case "other": self = .other
        default: self = .unknown(openRawValue)
        }
    }

    public var rawValue: String {
        switch self {
        case .email: "email"
        case .sms: "sms"
        case .other: "other"
        case .unknown(let v): v
        }
    }
}

public enum MessageRole: OpenStringEnum {
    case user, assistant, system
    case unknown(String)

    public init(openRawValue: String) {
        switch openRawValue {
        case "user": self = .user
        case "assistant": self = .assistant
        case "system": self = .system
        default: self = .unknown(openRawValue)
        }
    }

    public var rawValue: String {
        switch self {
        case .user: "user"
        case .assistant: "assistant"
        case .system: "system"
        case .unknown(let v): v
        }
    }
}

public enum MessageOrigin: OpenStringEnum {
    case user, schedule, proactive
    case unknown(String)

    public init(openRawValue: String) {
        switch openRawValue {
        case "user": self = .user
        case "schedule": self = .schedule
        case "proactive": self = .proactive
        default: self = .unknown(openRawValue)
        }
    }

    public var rawValue: String {
        switch self {
        case .user: "user"
        case .schedule: "schedule"
        case .proactive: "proactive"
        case .unknown(let v): v
        }
    }
}

public enum MessageDisposition: OpenStringEnum {
    case started, steered, queued, handled
    case unknown(String)

    public init(openRawValue: String) {
        switch openRawValue {
        case "started": self = .started
        case "steered": self = .steered
        case "queued": self = .queued
        case "handled": self = .handled
        default: self = .unknown(openRawValue)
        }
    }

    public var rawValue: String {
        switch self {
        case .started: "started"
        case .steered: "steered"
        case .queued: "queued"
        case .handled: "handled"
        case .unknown(let v): v
        }
    }
}

public enum MessageQueueStatus: OpenStringEnum {
    case started, canceled
    case unknown(String)

    public init(openRawValue: String) {
        switch openRawValue {
        case "started": self = .started
        case "canceled": self = .canceled
        default: self = .unknown(openRawValue)
        }
    }

    public var rawValue: String {
        switch self {
        case .started: "started"
        case .canceled: "canceled"
        case .unknown(let v): v
        }
    }
}

public enum RunTrigger: OpenStringEnum {
    case user, schedule, event
    case unknown(String)

    public init(openRawValue: String) {
        switch openRawValue {
        case "user": self = .user
        case "schedule": self = .schedule
        case "event": self = .event
        default: self = .unknown(openRawValue)
        }
    }

    public var rawValue: String {
        switch self {
        case .user: "user"
        case .schedule: "schedule"
        case .event: "event"
        case .unknown(let v): v
        }
    }
}

public enum ToolCompletedStatus: OpenStringEnum {
    case ok, error, denied, canceled
    case unknown(String)

    public init(openRawValue: String) {
        switch openRawValue {
        case "ok": self = .ok
        case "error": self = .error
        case "denied": self = .denied
        case "canceled": self = .canceled
        default: self = .unknown(openRawValue)
        }
    }

    public var rawValue: String {
        switch self {
        case .ok: "ok"
        case .error: "error"
        case .denied: "denied"
        case .canceled: "canceled"
        case .unknown(let v): v
        }
    }
}

public enum SubagentTier: OpenStringEnum {
    case fast, deep
    case unknown(String)

    public init(openRawValue: String) {
        switch openRawValue {
        case "fast": self = .fast
        case "deep": self = .deep
        default: self = .unknown(openRawValue)
        }
    }

    public var rawValue: String {
        switch self {
        case .fast: "fast"
        case .deep: "deep"
        case .unknown(let v): v
        }
    }
}

public enum SubagentCompletedStatus: OpenStringEnum {
    case ok, error, canceled
    case unknown(String)

    public init(openRawValue: String) {
        switch openRawValue {
        case "ok": self = .ok
        case "error": self = .error
        case "canceled": self = .canceled
        default: self = .unknown(openRawValue)
        }
    }

    public var rawValue: String {
        switch self {
        case .ok: "ok"
        case .error: "error"
        case .canceled: "canceled"
        case .unknown(let v): v
        }
    }
}

public enum RunFinishedStatus: OpenStringEnum {
    case completed, stopped, failed
    case unknown(String)

    public init(openRawValue: String) {
        switch openRawValue {
        case "completed": self = .completed
        case "stopped": self = .stopped
        case "failed": self = .failed
        default: self = .unknown(openRawValue)
        }
    }

    public var rawValue: String {
        switch self {
        case .completed: "completed"
        case .stopped: "stopped"
        case .failed: "failed"
        case .unknown(let v): v
        }
    }
}

public enum MarkerKind: OpenStringEnum {
    case contextReset, contextCompacted
    case unknown(String)

    public init(openRawValue: String) {
        switch openRawValue {
        case "context_reset": self = .contextReset
        case "context_compacted": self = .contextCompacted
        default: self = .unknown(openRawValue)
        }
    }

    public var rawValue: String {
        switch self {
        case .contextReset: "context_reset"
        case .contextCompacted: "context_compacted"
        case .unknown(let v): v
        }
    }
}

public enum SessionContextKind: OpenStringEnum {
    case cwd, repo, branch, host, other
    case unknown(String)

    public init(openRawValue: String) {
        switch openRawValue {
        case "cwd": self = .cwd
        case "repo": self = .repo
        case "branch": self = .branch
        case "host": self = .host
        case "other": self = .other
        default: self = .unknown(openRawValue)
        }
    }

    public var rawValue: String {
        switch self {
        case .cwd: "cwd"
        case .repo: "repo"
        case .branch: "branch"
        case .host: "host"
        case .other: "other"
        case .unknown(let v): v
        }
    }
}

public enum SessionOptionCategory: OpenStringEnum {
    case model, mode, effort, speed, other
    case unknown(String)

    public init(openRawValue: String) {
        switch openRawValue {
        case "model": self = .model
        case "mode": self = .mode
        case "effort": self = .effort
        case "speed": self = .speed
        case "other": self = .other
        default: self = .unknown(openRawValue)
        }
    }

    public var rawValue: String {
        switch self {
        case .model: "model"
        case .mode: "mode"
        case .effort: "effort"
        case .speed: "speed"
        case .other: "other"
        case .unknown(let v): v
        }
    }
}

public enum SessionOptionsChangedBy: OpenStringEnum {
    case user, backend
    case unknown(String)

    public init(openRawValue: String) {
        switch openRawValue {
        case "user": self = .user
        case "backend": self = .backend
        default: self = .unknown(openRawValue)
        }
    }

    public var rawValue: String {
        switch self {
        case .user: "user"
        case .backend: "backend"
        case .unknown(let v): v
        }
    }
}

public enum PlanEntryStatus: OpenStringEnum {
    case pending, inProgress, completed, canceled
    case unknown(String)

    public init(openRawValue: String) {
        switch openRawValue {
        case "pending": self = .pending
        case "in_progress": self = .inProgress
        case "completed": self = .completed
        case "canceled": self = .canceled
        default: self = .unknown(openRawValue)
        }
    }

    public var rawValue: String {
        switch self {
        case .pending: "pending"
        case .inProgress: "in_progress"
        case .completed: "completed"
        case .canceled: "canceled"
        case .unknown(let v): v
        }
    }
}

public enum PlanEntryPriority: OpenStringEnum {
    case low, medium, high
    case unknown(String)

    public init(openRawValue: String) {
        switch openRawValue {
        case "low": self = .low
        case "medium": self = .medium
        case "high": self = .high
        default: self = .unknown(openRawValue)
        }
    }

    public var rawValue: String {
        switch self {
        case .low: "low"
        case .medium: "medium"
        case .high: "high"
        case .unknown(let v): v
        }
    }
}

public enum RunWaitKind: OpenStringEnum {
    case rateLimit, quotaReset, retryBackoff
    case unknown(String)

    public init(openRawValue: String) {
        switch openRawValue {
        case "rate_limit": self = .rateLimit
        case "quota_reset": self = .quotaReset
        case "retry_backoff": self = .retryBackoff
        default: self = .unknown(openRawValue)
        }
    }

    public var rawValue: String {
        switch self {
        case .rateLimit: "rate_limit"
        case .quotaReset: "quota_reset"
        case .retryBackoff: "retry_backoff"
        case .unknown(let v): v
        }
    }
}

public enum SessionErrorKind: OpenStringEnum {
    case authRequired, agentCrashed, quotaExceeded, unavailable, other
    case unknown(String)

    public init(openRawValue: String) {
        switch openRawValue {
        case "auth_required": self = .authRequired
        case "agent_crashed": self = .agentCrashed
        case "quota_exceeded": self = .quotaExceeded
        case "unavailable": self = .unavailable
        case "other": self = .other
        default: self = .unknown(openRawValue)
        }
    }

    public var rawValue: String {
        switch self {
        case .authRequired: "auth_required"
        case .agentCrashed: "agent_crashed"
        case .quotaExceeded: "quota_exceeded"
        case .unavailable: "unavailable"
        case .other: "other"
        case .unknown(let v): v
        }
    }
}

public enum LiveVoiceTransport: OpenStringEnum {
    case webrtc, websocket
    case unknown(String)

    public init(openRawValue: String) {
        switch openRawValue {
        case "webrtc": self = .webrtc
        case "websocket": self = .websocket
        default: self = .unknown(openRawValue)
        }
    }

    public var rawValue: String {
        switch self {
        case .webrtc: "webrtc"
        case .websocket: "websocket"
        case .unknown(let v): v
        }
    }
}

public enum LiveCallPhase: OpenStringEnum {
    case connecting, listening, thinking, speaking, delegating, paused
    case unknown(String)

    public init(openRawValue: String) {
        switch openRawValue {
        case "connecting": self = .connecting
        case "listening": self = .listening
        case "thinking": self = .thinking
        case "speaking": self = .speaking
        case "delegating": self = .delegating
        case "paused": self = .paused
        default: self = .unknown(openRawValue)
        }
    }

    public var rawValue: String {
        switch self {
        case .connecting: "connecting"
        case .listening: "listening"
        case .thinking: "thinking"
        case .speaking: "speaking"
        case .delegating: "delegating"
        case .paused: "paused"
        case .unknown(let v): v
        }
    }
}

public enum LiveCallEndReason: OpenStringEnum {
    case ended, transferred, idleTimeout, maxDuration, disconnected, error
    case unknown(String)

    public init(openRawValue: String) {
        switch openRawValue {
        case "ended": self = .ended
        case "transferred": self = .transferred
        case "idle_timeout": self = .idleTimeout
        case "max_duration": self = .maxDuration
        case "disconnected": self = .disconnected
        case "error": self = .error
        default: self = .unknown(openRawValue)
        }
    }

    public var rawValue: String {
        switch self {
        case .ended: "ended"
        case .transferred: "transferred"
        case .idleTimeout: "idle_timeout"
        case .maxDuration: "max_duration"
        case .disconnected: "disconnected"
        case .error: "error"
        case .unknown(let v): v
        }
    }
}

public enum LiveTranscriptRole: OpenStringEnum {
    case user, assistant
    case unknown(String)

    public init(openRawValue: String) {
        switch openRawValue {
        case "user": self = .user
        case "assistant": self = .assistant
        default: self = .unknown(openRawValue)
        }
    }

    public var rawValue: String {
        switch self {
        case .user: "user"
        case .assistant: "assistant"
        case .unknown(let v): v
        }
    }
}

public enum PushDoorbellKind: OpenStringEnum {
    case approval, question, message
    case unknown(String)

    public init(openRawValue: String) {
        switch openRawValue {
        case "approval": self = .approval
        case "question": self = .question
        case "message": self = .message
        default: self = .unknown(openRawValue)
        }
    }

    public var rawValue: String {
        switch self {
        case .approval: "approval"
        case .question: "question"
        case .message: "message"
        case .unknown(let v): v
        }
    }
}

public enum PushUrgency: OpenStringEnum {
    case low, normal, high
    case unknown(String)

    public init(openRawValue: String) {
        switch openRawValue {
        case "low": self = .low
        case "normal": self = .normal
        case "high": self = .high
        default: self = .unknown(openRawValue)
        }
    }

    public var rawValue: String {
        switch self {
        case .low: "low"
        case .normal: "normal"
        case .high: "high"
        case .unknown(let v): v
        }
    }
}

public enum RunTraceSpanStatus: OpenStringEnum {
    case ok, error, budgetExceeded, denied, canceled
    case unknown(String)

    public init(openRawValue: String) {
        switch openRawValue {
        case "ok": self = .ok
        case "error": self = .error
        case "budget_exceeded": self = .budgetExceeded
        case "denied": self = .denied
        case "canceled": self = .canceled
        default: self = .unknown(openRawValue)
        }
    }

    public var rawValue: String {
        switch self {
        case .ok: "ok"
        case .error: "error"
        case .budgetExceeded: "budget_exceeded"
        case .denied: "denied"
        case .canceled: "canceled"
        case .unknown(let v): v
        }
    }
}

// MARK: - Message Parts & Attachments

public enum MessagePart: Codable, Sendable, Equatable {
    case text(String)
    case thinking(String)
    case artifact(artifactId: String)
    case unknown(type: String, raw: [String: JSONValue])

    private enum CodingKeys: String, CodingKey {
        case type
        case text
        case artifactId = "artifact_id"
    }

    public init(from decoder: any Decoder) throws {
        let rawObject = try decoder.singleValueContainer().decode([String: JSONValue].self)
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let type = try container.decode(String.self, forKey: .type)
        switch type {
        case "text":
            let text = try container.decode(String.self, forKey: .text)
            self = .text(text)
        case "thinking":
            let text = try container.decode(String.self, forKey: .text)
            self = .thinking(text)
        case "artifact":
            let artifactId = try container.decode(String.self, forKey: .artifactId)
            self = .artifact(artifactId: artifactId)
        default:
            self = .unknown(type: type, raw: rawObject)
        }
    }

    public func encode(to encoder: any Encoder) throws {
        switch self {
        case .text(let text):
            var container = encoder.container(keyedBy: CodingKeys.self)
            try container.encode("text", forKey: .type)
            try container.encode(text, forKey: .text)
        case .thinking(let text):
            var container = encoder.container(keyedBy: CodingKeys.self)
            try container.encode("thinking", forKey: .type)
            try container.encode(text, forKey: .text)
        case .artifact(let artifactId):
            var container = encoder.container(keyedBy: CodingKeys.self)
            try container.encode("artifact", forKey: .type)
            try container.encode(artifactId, forKey: .artifactId)
        case .unknown(_, let raw):
            var container = encoder.singleValueContainer()
            try container.encode(raw)
        }
    }
}

public struct Attachment: Codable, Sendable, Equatable {
    public let name: String
    public let mimeType: String
    public let data: String

    public init(name: String, mimeType: String, data: String) {
        self.name = name
        self.mimeType = mimeType
        self.data = data
    }

    private enum CodingKeys: String, CodingKey {
        case name
        case mimeType = "mime_type"
        case data
    }
}

public struct ClientContext: Codable, Sendable, Equatable {
    public let device: String?
    public let input: String?
    public let timezone: String?

    public init(device: String? = nil, input: String? = nil, timezone: String? = nil) {
        self.device = device
        self.input = input
        self.timezone = timezone
    }
}

public struct SendMessageRequest: Codable, Sendable, Equatable {
    public let idempotencyKey: String
    public let text: String?
    public let attachments: [Attachment]?
    public let mode: BusyMode?
    public let replyTo: String?
    public let optionIds: [String]?
    public let answers: [QuestionItemAnswer]?
    public let clientContext: ClientContext?

    public init(
        idempotencyKey: String,
        text: String? = nil,
        attachments: [Attachment]? = nil,
        mode: BusyMode? = nil,
        replyTo: String? = nil,
        optionIds: [String]? = nil,
        answers: [QuestionItemAnswer]? = nil,
        clientContext: ClientContext? = nil
    ) {
        self.idempotencyKey = idempotencyKey
        self.text = text
        self.attachments = attachments
        self.mode = mode
        self.replyTo = replyTo
        self.optionIds = optionIds
        self.answers = answers
        self.clientContext = clientContext
    }

    private enum CodingKeys: String, CodingKey {
        case idempotencyKey = "idempotency_key"
        case text
        case attachments
        case mode
        case replyTo = "reply_to"
        case optionIds = "option_ids"
        case answers
        case clientContext = "client_context"
    }
}

// MARK: - Approvals, Questions & Artifacts

public struct ApprovalOption: Codable, Sendable, Equatable {
    public let id: String
    public let label: String
    public let kind: ApprovalOptionKind

    public init(id: String, label: String, kind: ApprovalOptionKind) {
        self.id = id
        self.label = label
        self.kind = kind
    }
}

public struct ApprovalProvenance: Codable, Sendable, Equatable {
    public let integrity: ApprovalProvenanceIntegrity
    public let confidentiality: ApprovalProvenanceConfidentiality?
    public let scope: ApprovalProvenanceScope?
    public let sources: [String]?
    public let turnSources: [String]?

    public init(
        integrity: ApprovalProvenanceIntegrity,
        confidentiality: ApprovalProvenanceConfidentiality? = nil,
        scope: ApprovalProvenanceScope? = nil,
        sources: [String]? = nil,
        turnSources: [String]? = nil
    ) {
        self.integrity = integrity
        self.confidentiality = confidentiality
        self.scope = scope
        self.sources = sources
        self.turnSources = turnSources
    }

    enum CodingKeys: String, CodingKey {
        case integrity
        case confidentiality
        case scope
        case sources
        case turnSources = "turn_sources"
    }
}

public struct ApprovalRequest: Codable, Sendable, Equatable {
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

    public init(
        sessionId: String,
        approvalId: String,
        toolName: String,
        args: [String: JSONValue],
        actionHash: String,
        title: String,
        risk: ApprovalRisk,
        hostBadge: String? = nil,
        warnings: [String],
        provenance: ApprovalProvenance? = nil,
        expiresAt: String,
        options: [ApprovalOption],
        runId: String? = nil
    ) {
        self.sessionId = sessionId
        self.approvalId = approvalId
        self.toolName = toolName
        self.args = args
        self.actionHash = actionHash
        self.title = title
        self.risk = risk
        self.hostBadge = hostBadge
        self.warnings = warnings
        self.provenance = provenance
        self.expiresAt = expiresAt
        self.options = options
        self.runId = runId
    }

    private enum CodingKeys: String, CodingKey {
        case sessionId = "session_id"
        case approvalId = "approval_id"
        case toolName = "tool_name"
        case args
        case actionHash = "action_hash"
        case title
        case risk
        case hostBadge = "host_badge"
        case warnings
        case provenance
        case expiresAt = "expires_at"
        case options
        case runId = "run_id"
    }

    /// Recompute `action_hash` from this approval's `toolName` and `args` and verify in constant time.
    public func verifyActionHash() throws -> Bool {
        try ActionHash.verify(toolName: toolName, args: args, expectedHash: actionHash)
    }
}

public struct QuestionOption: Codable, Sendable, Equatable {
    public let id: String
    public let label: String
    /// Untrusted plain text shown next to the option.
    public let description: String?

    public init(id: String, label: String, description: String? = nil) {
        self.id = id
        self.label = label
        self.description = description
    }
}

/// One member of a grouped question.
public struct QuestionItem: Codable, Sendable, Equatable {
    public let id: String
    public let header: String
    public let prompt: String
    public let options: [QuestionOption]
    public let multiSelect: Bool?
    public let allowText: Bool

    public init(
        id: String,
        header: String,
        prompt: String,
        options: [QuestionOption],
        multiSelect: Bool? = nil,
        allowText: Bool
    ) {
        self.id = id
        self.header = header
        self.prompt = prompt
        self.options = options
        self.multiSelect = multiSelect
        self.allowText = allowText
    }

    private enum CodingKeys: String, CodingKey {
        case id, header, prompt, options
        case multiSelect = "multi_select"
        case allowText = "allow_text"
    }
}

/// The answer to one member of a grouped question.
public struct QuestionItemAnswer: Codable, Sendable, Equatable {
    public let id: String
    public let optionIds: [String]?
    public let text: String?

    public init(id: String, optionIds: [String]? = nil, text: String? = nil) {
        self.id = id
        self.optionIds = optionIds
        self.text = text
    }

    private enum CodingKeys: String, CodingKey {
        case id
        case optionIds = "option_ids"
        case text
    }
}

public struct QuestionRequest: Codable, Sendable, Equatable {
    public let sessionId: String
    public let questionId: String
    public let prompt: String
    public let options: [QuestionOption]
    public let multiSelect: Bool?
    public let allowText: Bool
    public let questions: [QuestionItem]?
    public let expiresAt: String?
    public let runId: String?

    public init(
        sessionId: String,
        questionId: String,
        prompt: String,
        options: [QuestionOption],
        multiSelect: Bool? = nil,
        allowText: Bool,
        questions: [QuestionItem]? = nil,
        expiresAt: String? = nil,
        runId: String? = nil
    ) {
        self.sessionId = sessionId
        self.questionId = questionId
        self.prompt = prompt
        self.options = options
        self.multiSelect = multiSelect
        self.allowText = allowText
        self.questions = questions
        self.expiresAt = expiresAt
        self.runId = runId
    }

    private enum CodingKeys: String, CodingKey {
        case sessionId = "session_id"
        case questionId = "question_id"
        case prompt
        case options
        case multiSelect = "multi_select"
        case allowText = "allow_text"
        case questions
        case expiresAt = "expires_at"
        case runId = "run_id"
    }
}

public struct ArtifactDraft: Codable, Sendable, Equatable {
    public let channel: ArtifactDraftChannel
    public let to: String?
    public let subject: String?

    public init(channel: ArtifactDraftChannel, to: String? = nil, subject: String? = nil) {
        self.channel = channel
        self.to = to
        self.subject = subject
    }
}

public struct ArtifactMetadata: Codable, Sendable, Equatable {
    public let artifactId: String
    public let messageId: String?
    public let runId: String?
    public let kind: ArtifactKind
    public let title: String
    public let mimeType: String
    public let byteSize: Int
    public let inlinePreview: String?
    public let draft: ArtifactDraft?

    public init(
        artifactId: String,
        messageId: String? = nil,
        runId: String? = nil,
        kind: ArtifactKind,
        title: String,
        mimeType: String,
        byteSize: Int,
        inlinePreview: String? = nil,
        draft: ArtifactDraft? = nil
    ) {
        self.artifactId = artifactId
        self.messageId = messageId
        self.runId = runId
        self.kind = kind
        self.title = title
        self.mimeType = mimeType
        self.byteSize = byteSize
        self.inlinePreview = inlinePreview
        self.draft = draft
    }

    private enum CodingKeys: String, CodingKey {
        case artifactId = "artifact_id"
        case messageId = "message_id"
        case runId = "run_id"
        case kind
        case title
        case mimeType = "mime_type"
        case byteSize = "byte_size"
        case inlinePreview = "inline_preview"
        case draft
    }
}

// MARK: - Session Model, Plans, Options, Waits & Errors

public struct AgentIdentity: Codable, Sendable, Equatable {
    public let id: String
    public let label: String

    public init(id: String, label: String) {
        self.id = id
        self.label = label
    }
}

public struct SessionContextEntry: Codable, Sendable, Equatable {
    public let kind: SessionContextKind
    public let value: String
    public let label: String?

    public init(kind: SessionContextKind, value: String, label: String? = nil) {
        self.kind = kind
        self.value = value
        self.label = label
    }
}

public struct CommandArgChoice: Codable, Sendable, Equatable {
    public let value: String
    public let label: String?
    public let description: String?
    public let argsHint: String?

    private enum CodingKeys: String, CodingKey {
        case value, label, description
        case argsHint = "args_hint"
    }
}

public struct CommandArgOption: Codable, Sendable, Equatable {
    public let value: String
    public let label: String?
    public let description: String?
    public let argsHint: String?
    public let args: [CommandArgChoice]?

    private enum CodingKeys: String, CodingKey {
        case value, label, description, args
        case argsHint = "args_hint"
    }
}

public struct CommandInfo: Codable, Sendable, Equatable {
    public let name: String
    public let description: String
    public let argsHint: String?
    public let args: [CommandArgOption]?

    private enum CodingKeys: String, CodingKey {
        case name, description, args
        case argsHint = "args_hint"
    }
}

public struct SessionCapabilitiesOverride: Codable, Sendable, Equatable {
    public let defaultBusyMode: BusyMode?
    public let steer: Bool?
    public let followUp: Bool?
    public let stop: Bool?
    public let approvals: Bool?
    public let questions: Bool?
    public let dismissQuestion: Bool?
    public let artifacts: Bool?
    public let deleteMessage: Bool?
    public let messageFeedback: Bool?
    public let search: Bool?
    public let runTraces: Bool?
    public let sessionOptions: Bool?
    public let plans: Bool?
    public let renameSession: Bool?
    public let archiveSession: Bool?
    public let deleteSession: Bool?

    private enum CodingKeys: String, CodingKey {
        case defaultBusyMode = "default_busy_mode"
        case steer
        case followUp = "follow_up"
        case stop, approvals, questions, artifacts
        case dismissQuestion = "dismiss_question"
        case deleteMessage = "delete_message"
        case messageFeedback = "message_feedback"
        case search
        case runTraces = "run_traces"
        case sessionOptions = "session_options"
        case plans
        case renameSession = "rename_session"
        case archiveSession = "archive_session"
        case deleteSession = "delete_session"
    }
}

public struct SessionOptionChoice: Codable, Sendable, Equatable {
    public let value: String
    public let label: String
    public let description: String?
    public let group: String?

    public init(value: String, label: String, description: String? = nil, group: String? = nil) {
        self.value = value
        self.label = label
        self.description = description
        self.group = group
    }
}

public struct SelectSessionOption: Codable, Sendable, Equatable {
    public let id: String
    public let label: String
    public let description: String?
    public let category: SessionOptionCategory?
    public let value: String
    public let choices: [SessionOptionChoice]
    public let mutableDuringRun: Bool?

    private enum CodingKeys: String, CodingKey {
        case id, label, description, category, value, choices
        case mutableDuringRun = "mutable_during_run"
    }
}

public struct BooleanSessionOption: Codable, Sendable, Equatable {
    public let id: String
    public let label: String
    public let description: String?
    public let category: SessionOptionCategory?
    public let value: Bool
    public let mutableDuringRun: Bool?

    private enum CodingKeys: String, CodingKey {
        case id, label, description, category, value
        case mutableDuringRun = "mutable_during_run"
    }
}

public enum SessionOption: Codable, Sendable, Equatable {
    case select(SelectSessionOption)
    case boolean(BooleanSessionOption)
    case unknown(type: String, raw: [String: JSONValue])

    private enum CodingKeys: String, CodingKey {
        case type
    }

    public init(from decoder: any Decoder) throws {
        let rawObject = try decoder.singleValueContainer().decode([String: JSONValue].self)
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let type = try container.decode(String.self, forKey: .type)
        switch type {
        case "select":
            self = .select(try SelectSessionOption(from: decoder))
        case "boolean":
            self = .boolean(try BooleanSessionOption(from: decoder))
        default:
            self = .unknown(type: type, raw: rawObject)
        }
    }

    public func encode(to encoder: any Encoder) throws {
        switch self {
        case .select(let opt):
            var container = encoder.container(keyedBy: CodingKeys.self)
            try container.encode("select", forKey: .type)
            try opt.encode(to: encoder)
        case .boolean(let opt):
            var container = encoder.container(keyedBy: CodingKeys.self)
            try container.encode("boolean", forKey: .type)
            try opt.encode(to: encoder)
        case .unknown(_, let raw):
            var container = encoder.singleValueContainer()
            try container.encode(raw)
        }
    }
}

public struct PlanEntry: Codable, Sendable, Equatable {
    public let id: String?
    public let content: String
    public let status: PlanEntryStatus
    public let priority: PlanEntryPriority?

    public init(
        id: String? = nil,
        content: String,
        status: PlanEntryStatus,
        priority: PlanEntryPriority? = nil
    ) {
        self.id = id
        self.content = content
        self.status = status
        self.priority = priority
    }
}

public struct SessionPlan: Codable, Sendable, Equatable {
    public let planId: String
    public let runId: String?
    public let title: String?
    public let entries: [PlanEntry]
    public let updatedAt: String

    public init(
        planId: String,
        runId: String? = nil,
        title: String? = nil,
        entries: [PlanEntry],
        updatedAt: String
    ) {
        self.planId = planId
        self.runId = runId
        self.title = title
        self.entries = entries
        self.updatedAt = updatedAt
    }

    private enum CodingKeys: String, CodingKey {
        case planId = "plan_id"
        case runId = "run_id"
        case title
        case entries
        case updatedAt = "updated_at"
    }
}

public struct RunWait: Codable, Sendable, Equatable {
    public let kind: RunWaitKind
    public let provider: String?
    public let pool: String?
    public let reason: String
    public let resetAt: String?
    public let attempt: Int?
    public let maxAttempts: Int?
    public let retryNow: Bool?

    public init(
        kind: RunWaitKind,
        provider: String? = nil,
        pool: String? = nil,
        reason: String,
        resetAt: String? = nil,
        attempt: Int? = nil,
        maxAttempts: Int? = nil,
        retryNow: Bool? = nil
    ) {
        self.kind = kind
        self.provider = provider
        self.pool = pool
        self.reason = reason
        self.resetAt = resetAt
        self.attempt = attempt
        self.maxAttempts = maxAttempts
        self.retryNow = retryNow
    }

    private enum CodingKeys: String, CodingKey {
        case kind, provider, pool, reason
        case resetAt = "reset_at"
        case attempt
        case maxAttempts = "max_attempts"
        case retryNow = "retry_now"
    }
}

public struct SessionError: Codable, Sendable, Equatable {
    public let kind: SessionErrorKind
    public let message: String
    public let hint: String?
    public let recoverable: Bool?
    public let updatedAt: String

    private enum CodingKeys: String, CodingKey {
        case kind, message, hint, recoverable
        case updatedAt = "updated_at"
    }
}

public struct ActiveRun: Codable, Sendable, Equatable {
    public let runId: String
    public let trigger: RunTrigger
    public let model: String?
    public let startedAt: String
    public var wait: RunWait?

    public init(
        runId: String,
        trigger: RunTrigger,
        model: String? = nil,
        startedAt: String,
        wait: RunWait? = nil
    ) {
        self.runId = runId
        self.trigger = trigger
        self.model = model
        self.startedAt = startedAt
        self.wait = wait
    }

    private enum CodingKeys: String, CodingKey {
        case runId = "run_id"
        case trigger, model
        case startedAt = "started_at"
        case wait
    }
}

public struct RunUsage: Codable, Sendable, Equatable {
    public let inputTokens: Int?
    public let outputTokens: Int?
    public let cacheReadTokens: Int?
    public let cacheWriteTokens: Int?
    public let costUsd: Double?
    public let durationMs: Int?
    public let modelId: String?
    public let thinkingLevel: String?
    public let toolCallsCount: Int?
    public let budgetRemainingUsd: Double?

    private enum CodingKeys: String, CodingKey {
        case inputTokens = "input_tokens"
        case outputTokens = "output_tokens"
        case cacheReadTokens = "cache_read_tokens"
        case cacheWriteTokens = "cache_write_tokens"
        case costUsd = "cost_usd"
        case durationMs = "duration_ms"
        case modelId = "model_id"
        case thinkingLevel = "thinking_level"
        case toolCallsCount = "tool_calls_count"
        case budgetRemainingUsd = "budget_remaining_usd"
    }
}

public struct SessionSummary: Codable, Sendable, Equatable {
    public let id: String
    public var title: String
    public var customTitle: Bool?
    public var status: SessionStatus
    public var isDefault: Bool?
    public var durable: Bool?
    public var archived: Bool?
    public var archivedAt: String?
    public var agent: AgentIdentity?
    public var context: [SessionContextEntry]?
    public var capabilities: SessionCapabilitiesOverride?
    public var commands: [CommandInfo]?
    public var wait: RunWait?
    public var error: SessionError?
    public var unreadCount: Int
    public var pendingApprovals: Int
    public var openQuestions: Int
    public var updatedAt: String
    public var epoch: String
    public var lastSeq: Int
    public var readSeq: Int

    public init(
        id: String,
        title: String,
        customTitle: Bool? = nil,
        status: SessionStatus,
        isDefault: Bool? = nil,
        durable: Bool? = nil,
        archived: Bool? = nil,
        archivedAt: String? = nil,
        agent: AgentIdentity? = nil,
        context: [SessionContextEntry]? = nil,
        capabilities: SessionCapabilitiesOverride? = nil,
        commands: [CommandInfo]? = nil,
        wait: RunWait? = nil,
        error: SessionError? = nil,
        unreadCount: Int,
        pendingApprovals: Int,
        openQuestions: Int,
        updatedAt: String,
        epoch: String,
        lastSeq: Int,
        readSeq: Int
    ) {
        self.id = id
        self.title = title
        self.customTitle = customTitle
        self.status = status
        self.isDefault = isDefault
        self.durable = durable
        self.archived = archived
        self.archivedAt = archivedAt
        self.agent = agent
        self.context = context
        self.capabilities = capabilities
        self.commands = commands
        self.wait = wait
        self.error = error
        self.unreadCount = unreadCount
        self.pendingApprovals = pendingApprovals
        self.openQuestions = openQuestions
        self.updatedAt = updatedAt
        self.epoch = epoch
        self.lastSeq = lastSeq
        self.readSeq = readSeq
    }

    private enum CodingKeys: String, CodingKey {
        case id, title
        case customTitle = "custom_title"
        case status
        case isDefault = "default"
        case durable, archived
        case archivedAt = "archived_at"
        case agent, context, capabilities, commands, wait, error
        case unreadCount = "unread_count"
        case pendingApprovals = "pending_approvals"
        case openQuestions = "open_questions"
        case updatedAt = "updated_at"
        case epoch
        case lastSeq = "last_seq"
        case readSeq = "read_seq"
    }
}

// MARK: - Push Doorbells & Sealed Previews

public struct SealedPreview: Codable, Sendable, Equatable {
    public let nonce: String
    public let ciphertext: String

    public init(nonce: String, ciphertext: String) {
        self.nonce = nonce
        self.ciphertext = ciphertext
    }
}

public struct SealedPreviewPlaintext: Codable, Sendable, Equatable {
    public let title: String
    public let body: String

    public init(title: String, body: String) {
        self.title = title
        self.body = body
    }
}

public struct PushDoorbell: Codable, Sendable, Equatable {
    public let kind: PushDoorbellKind
    public let backendId: String
    public let sessionId: String
    public let targetId: String
    public let urgency: PushUrgency
    public let tag: String?
    public let expiresAt: String?
    public let badge: Int
    public let sealed: SealedPreview?

    public init(
        kind: PushDoorbellKind,
        backendId: String,
        sessionId: String,
        targetId: String,
        urgency: PushUrgency,
        tag: String? = nil,
        expiresAt: String? = nil,
        badge: Int,
        sealed: SealedPreview? = nil
    ) {
        self.kind = kind
        self.backendId = backendId
        self.sessionId = sessionId
        self.targetId = targetId
        self.urgency = urgency
        self.tag = tag
        self.expiresAt = expiresAt
        self.badge = badge
        self.sealed = sealed
    }

    private enum CodingKeys: String, CodingKey {
        case kind
        case backendId = "backend_id"
        case sessionId = "session_id"
        case targetId = "target_id"
        case urgency, tag
        case expiresAt = "expires_at"
        case badge, sealed
    }
}

// MARK: - Traces

public struct RunTraceSpan: Codable, Sendable, Equatable {
    public let spanId: String
    public let parentSpanId: String?
    public let kind: String
    public let name: String
    public let startedAt: String
    public let durationMs: Int
    public let usage: RunUsage?
    public let status: RunTraceSpanStatus
    public let errorCode: String?

    private enum CodingKeys: String, CodingKey {
        case spanId = "span_id"
        case parentSpanId = "parent_span_id"
        case kind, name
        case startedAt = "started_at"
        case durationMs = "duration_ms"
        case usage, status
        case errorCode = "error_code"
    }
}

public struct RunTraceResponse: Codable, Sendable, Equatable {
    public let runId: String
    public let traceId: String
    public let truncated: Bool?
    public let spans: [RunTraceSpan]

    private enum CodingKeys: String, CodingKey {
        case runId = "run_id"
        case traceId = "trace_id"
        case truncated, spans
    }
}
