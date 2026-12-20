import Foundation

// MARK: - Reducer State Models

public struct LiveDraft: Sendable, Equatable {
    public let messageId: String
    public let runId: String
    public var parts: [MessagePart]

    public init(messageId: String, runId: String, parts: [MessagePart]) {
        self.messageId = messageId
        self.runId = runId
        self.parts = parts
    }
}

public struct LiveToolProgress: Sendable, Equatable {
    public let toolCallId: String
    public let runId: String?
    public let text: String

    public init(toolCallId: String, runId: String? = nil, text: String) {
        self.toolCallId = toolCallId
        self.runId = runId
        self.text = text
    }
}

public struct LiveTranscriptLine: Sendable, Equatable {
    public let turnId: String
    public let role: LiveTranscriptRole
    public let text: String
    public let finalized: Bool

    public init(turnId: String, role: LiveTranscriptRole, text: String, finalized: Bool) {
        self.turnId = turnId
        self.role = role
        self.text = text
        self.finalized = finalized
    }
}

public struct PendingComposerPull: Sendable, Equatable {
    public let pullId: String
    public let reason: String?
    public let seq: Int
}

public struct LiveCallState: Sendable, Equatable {
    public let callId: String
    public let deviceId: String
    public let transport: LiveVoiceTransport
    public let voice: String?
    public var phase: LiveCallPhase
    public var muted: Bool
    public var queuedDelegations: Int
    public var activeBackgroundCount: Int
    public var stagedCount: Int
    public var pendingComposerPull: PendingComposerPull?
    public var transcript: [LiveTranscriptLine]
}

public struct LiveCallEndInfo: Sendable, Equatable {
    public let callId: String
    public let reason: LiveCallEndReason
    public let error: String?
}

public enum DockItemGroup: String, Sendable, Equatable {
    case needsYou = "needs_you"
    case background
    case queued
}

public struct DockItem: Sendable, Equatable {
    public let id: String
    public let group: DockItemGroup
    public let title: String
    public let text: String?
    public let sessionTitle: String?
    public let targetId: String?

    public init(
        id: String,
        group: DockItemGroup,
        title: String,
        text: String? = nil,
        sessionTitle: String? = nil,
        targetId: String? = nil
    ) {
        self.id = id
        self.group = group
        self.title = title
        self.text = text
        self.sessionTitle = sessionTitle
        self.targetId = targetId
    }
}

public struct ThreadState: Sendable, Equatable {
    public let sessionId: String
    public var epoch: String?
    public var lastSeq: Int
    public var lastEventId: String?
    public var events: [DurableEventEnvelope]
    public var drafts: [String: LiveDraft]
    public var toolProgress: [String: LiveToolProgress]
    public var activeRuns: [String: ActiveRun]
    public var plan: SessionPlan?
    public var messageStatuses: [String: MessageQueueStatus]
    public var options: [SessionOption]?
    public var liveCall: LiveCallState?
    public var lastEndedLiveCall: LiveCallEndInfo?
    public var hasMoreHistory: Bool
    public var replaying: Bool

    public init(sessionId: String) {
        self.sessionId = sessionId
        self.epoch = nil
        self.lastSeq = 0
        self.lastEventId = nil
        self.events = []
        self.drafts = [:]
        self.toolProgress = [:]
        self.activeRuns = [:]
        self.plan = nil
        self.messageStatuses = [:]
        self.options = nil
        self.liveCall = nil
        self.lastEndedLiveCall = nil
        self.hasMoreHistory = false
        self.replaying = false
    }
}

public struct BackendState: Sendable, Equatable {
    public var activeSessionId: String
    public var sessions: [String: SessionSummary]
    public var threads: [String: ThreadState]
    public var pendingApprovals: [String: ApprovalRequest]
    public var openQuestions: [String: QuestionRequest]
    public var dockItems: [DockItem]

    public init(
        activeSessionId: String = "main",
        sessions: [String: SessionSummary] = [:],
        threads: [String: ThreadState] = [:],
        pendingApprovals: [String: ApprovalRequest] = [:],
        openQuestions: [String: QuestionRequest] = [:],
        dockItems: [DockItem] = []
    ) {
        self.activeSessionId = activeSessionId
        self.sessions = sessions
        self.threads = threads
        self.pendingApprovals = pendingApprovals
        self.openQuestions = openQuestions
        self.dockItems = dockItems
    }
}

public enum StreamReducerAction: Sendable, Equatable {
    case session(sessionId: String, event: SessionStreamEvent, epoch: String? = nil)
    case backend(event: BackendStreamEvent)
}

// MARK: - Pure USP Reducer

/// Pure reducer for USP session-stream and backend-stream events, snapshots, durable replays,
/// and live drafts. Matches the normative contract verified by `packages/protocol/golden/`.
public enum USPReducer: Sendable {
    private static let maxLiveTranscriptLines = 60

    public static func reduce(_ state: BackendState, action: StreamReducerAction) -> BackendState {
        switch action {
        case .session(let sessionId, let event, let epoch):
            return applySessionStreamEvent(state, sessionId: sessionId, event: event, epoch: epoch)
        case .backend(let event):
            return applyBackendStreamEvent(state, event: event)
        }
    }

    /// Apply one durable event envelope to a `ThreadState`.
    /// Shared by `session.snapshot` hydration and replayed/live durable events so snapshots
    /// and replays always converge identically.
    public static func applyDurableEvent(
        to thread: ThreadState,
        envelope: DurableEventEnvelope,
        epoch: String? = nil
    ) -> (thread: ThreadState, applied: Bool) {
        var base = thread
        if let existingEpoch = base.epoch, let incomingEpoch = epoch, existingEpoch != incomingEpoch {
            var reset = ThreadState(sessionId: base.sessionId)
            reset.epoch = incomingEpoch
            reset.replaying = base.replaying
            base = reset
        }

        let seq = envelope.seq
        let nextEpoch = epoch ?? base.epoch

        // Deduplicate replayed durable events within the same epoch.
        if seq <= base.lastSeq {
            return (base, false)
        }

        switch envelope {
        case .messageCreated(let msg):
            base.drafts.removeValue(forKey: msg.messageId)
        case .messageUpdated(let upd):
            base.messageStatuses[upd.messageId] = upd.status
        case .messageDeleted(let del):
            base.drafts.removeValue(forKey: del.messageId)
            base.messageStatuses.removeValue(forKey: del.messageId)
        case .runStarted(let run):
            base.activeRuns[run.runId] = ActiveRun(
                runId: run.runId,
                trigger: run.trigger,
                model: run.model,
                startedAt: run.ts,
                wait: nil
            )
        case .runFinished(let fin):
            base.activeRuns.removeValue(forKey: fin.runId)
            base.drafts = base.drafts.filter { $0.value.runId != fin.runId }
            base.toolProgress = base.toolProgress.filter { $0.value.runId != fin.runId }
            if let currentPlan = base.plan, let planRunId = currentPlan.runId, planRunId == fin.runId {
                base.plan = nil
            }
        case .toolCompleted(let tool):
            base.toolProgress.removeValue(forKey: tool.toolCallId)
        default:
            break
        }

        base.epoch = nextEpoch
        base.lastSeq = seq
        if let nextEpoch {
            base.lastEventId = EventID.format(epoch: nextEpoch, seq: seq)
        }
        base.events.append(envelope)
        return (base, true)
    }

    public static func deriveDockItems(_ state: BackendState) -> [DockItem] {
        var items: [DockItem] = []
        let activeId = state.activeSessionId

        for approval in state.pendingApprovals.values.sorted(by: { $0.approvalId < $1.approvalId }) {
            let sessionTitle: String? = approval.sessionId != activeId
                ? (state.sessions[approval.sessionId]?.title ?? approval.sessionId)
                : nil
            items.append(
                DockItem(
                    id: "approval:\(approval.approvalId)",
                    group: .needsYou,
                    title: approval.title,
                    sessionTitle: sessionTitle
                )
            )
        }

        for question in state.openQuestions.values.sorted(by: { $0.questionId < $1.questionId }) {
            let sessionTitle: String? = question.sessionId != activeId
                ? (state.sessions[question.sessionId]?.title ?? question.sessionId)
                : nil
            items.append(
                DockItem(
                    id: "question:\(question.questionId)",
                    group: .needsYou,
                    title: question.prompt,
                    sessionTitle: sessionTitle
                )
            )
        }

        if let activeThread = state.threads[activeId] {
            var runningSubagents: [(id: String, label: String)] = []
            var queuedMessages: [(id: String, title: String, text: String)] = []
            var deletedIds: Set<String> = []

            for env in activeThread.events {
                if case .messageDeleted(let del) = env {
                    deletedIds.insert(del.messageId)
                }
            }

            for env in activeThread.events {
                switch env {
                case .subagentStarted(let sub):
                    runningSubagents.removeAll { $0.id == sub.subagentId }
                    runningSubagents.append((sub.subagentId, sub.label))
                case .subagentCompleted(let sub):
                    runningSubagents.removeAll { $0.id == sub.subagentId }
                case .messageCreated(let msg) where msg.disposition == .queued:
                    let status = activeThread.messageStatuses[msg.messageId]
                    if !deletedIds.contains(msg.messageId), status != .started, status != .canceled {
                        let textParts: [String] = msg.parts.compactMap { part in
                            if case .text(let text) = part { return text }
                            return nil
                        }
                        let fullText = textParts.joined(separator: "\n")
                            .trimmingCharacters(in: .whitespacesAndNewlines)
                        queuedMessages.append(
                            (msg.messageId, fullText.isEmpty ? "Queued follow-up" : fullText, fullText)
                        )
                    }
                default:
                    break
                }
            }

            for sub in runningSubagents {
                items.append(
                    DockItem(
                        id: "subagent:\(sub.id)",
                        group: .background,
                        title: sub.label,
                        targetId: sub.id
                    )
                )
            }

            for msg in queuedMessages {
                items.append(
                    DockItem(
                        id: "queued:\(msg.id)",
                        group: .queued,
                        title: msg.title,
                        text: msg.text,
                        targetId: msg.id
                    )
                )
            }
        }

        return items
    }

    // MARK: - Private Helpers

    private static func isUnreadMessage(_ msg: MessageCreatedEvent, readSeq: Int) -> Bool {
        guard msg.seq > readSeq, msg.role != .user else { return false }
        return msg.parts.contains { part in
            switch part {
            case .text(let text):
                return !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            case .artifact:
                return true
            case .thinking, .unknown:
                return false
            }
        }
    }

    private static func hasDurableMessage(_ events: [DurableEventEnvelope], messageId: String) -> Bool {
        for env in events.reversed() {
            if case .messageCreated(let msg) = env, msg.messageId == messageId {
                return true
            }
        }
        return false
    }

    private static func appendDeltaPart(
        _ parts: [MessagePart],
        isThinking: Bool,
        delta: String
    ) -> [MessagePart] {
        var next = parts
        if isThinking {
            if case .thinking(let existing)? = next.last {
                next[next.count - 1] = .thinking(existing + delta)
            } else {
                next.append(.thinking(delta))
            }
        } else {
            if case .text(let existing)? = next.last {
                next[next.count - 1] = .text(existing + delta)
            } else {
                next.append(.text(delta))
            }
        }
        return next
    }

    private static func syncSessionSummary(
        in state: inout BackendState,
        sessionId: String,
        thread: ThreadState,
        durableEvent: DurableEventEnvelope? = nil
    ) {
        guard var existing = state.sessions[sessionId] else { return }

        let runs = Array(thread.activeRuns.values)
        let wait = runs.compactMap(\.wait).first
        let pendingCount = state.pendingApprovals.values.filter { $0.sessionId == sessionId }.count
        let questionCount = state.openQuestions.values.filter { $0.sessionId == sessionId }.count

        let nextEpoch = thread.epoch ?? existing.epoch
        let sameEpoch = !existing.epoch.isEmpty && existing.epoch == nextEpoch
        let alreadyCounted = sameEpoch && durableEvent != nil && durableEvent!.seq <= existing.lastSeq

        let isRunFailed: Bool
        if case .runFinished(let fin)? = durableEvent, fin.status == .failed {
            isRunFailed = true
        } else {
            isRunFailed = false
        }

        let isRunFinished: Bool
        if case .runFinished? = durableEvent {
            isRunFinished = true
        } else {
            isRunFinished = false
        }

        let nextStatus: SessionStatus
        if wait != nil {
            nextStatus = .waiting
        } else if !runs.isEmpty {
            nextStatus = .working
        } else if isRunFailed || existing.error != nil || (existing.status == .error && durableEvent != nil && !isRunFinished) {
            nextStatus = .error
        } else {
            nextStatus = .idle
        }

        let nextUnread: Int
        if existing.archived == true {
            nextUnread = 0
        } else if alreadyCounted {
            nextUnread = existing.unreadCount
        } else if case .messageCreated(let msg)? = durableEvent, isUnreadMessage(msg, readSeq: existing.readSeq) {
            nextUnread = existing.unreadCount + 1
        } else if case .messageDeleted(let del)? = durableEvent,
                  thread.events.contains(where: { env in
                      if case .messageCreated(let msg) = env,
                         msg.messageId == del.messageId,
                         isUnreadMessage(msg, readSeq: existing.readSeq) {
                          return true
                      }
                      return false
                  }) {
            nextUnread = max(0, existing.unreadCount - 1)
        } else {
            nextUnread = existing.unreadCount
        }

        existing.epoch = nextEpoch
        existing.lastSeq = sameEpoch ? max(existing.lastSeq, thread.lastSeq) : thread.lastSeq
        existing.status = nextStatus
        existing.wait = wait
        existing.pendingApprovals = pendingCount
        existing.openQuestions = questionCount
        existing.unreadCount = nextUnread
        if let durableEvent, !alreadyCounted {
            existing.updatedAt = durableEvent.ts
        }

        state.sessions[sessionId] = existing
    }

    private static func selectActiveSessionId(
        current: String,
        sessions: [String: SessionSummary]
    ) -> String {
        if sessions[current] != nil {
            return current
        }
        let all = Array(sessions.values)
        if let defaultSession = all.first(where: { $0.isDefault == true && $0.archived != true }) {
            return defaultSession.id
        }
        if let firstActive = all.first(where: { $0.archived != true }) {
            return firstActive.id
        }
        return all.first?.id ?? current
    }

    private static func applySessionDeleted(_ state: BackendState, deletedId: String) -> BackendState {
        guard state.sessions[deletedId] != nil || state.threads[deletedId] != nil else {
            return state
        }
        var next = state
        next.sessions.removeValue(forKey: deletedId)
        next.threads.removeValue(forKey: deletedId)
        next.pendingApprovals = next.pendingApprovals.filter { $0.value.sessionId != deletedId }
        next.openQuestions = next.openQuestions.filter { $0.value.sessionId != deletedId }
        next.activeSessionId = selectActiveSessionId(
            current: next.activeSessionId == deletedId ? "" : next.activeSessionId,
            sessions: next.sessions
        )
        next.dockItems = deriveDockItems(next)
        return next
    }

    private static func applySessionSnapshot(
        _ state: BackendState,
        sessionId: String,
        snapshot: SessionSnapshotEvent
    ) -> BackendState {
        let existing = state.threads[sessionId] ?? ThreadState(sessionId: sessionId)
        let epochChanged = existing.epoch != nil && existing.epoch != snapshot.epoch
        let firstSnapSeq = snapshot.events.first?.seq
        let hasRetentionGap =
            !epochChanged &&
            existing.lastSeq > 0 &&
            firstSnapSeq != nil &&
            firstSnapSeq! > existing.lastSeq + 1

        var nextThread: ThreadState
        if epochChanged || hasRetentionGap {
            nextThread = ThreadState(sessionId: sessionId)
            nextThread.epoch = snapshot.epoch
            nextThread.replaying = true
        } else {
            nextThread = existing
            nextThread.epoch = snapshot.epoch
            nextThread.drafts = [:]
            nextThread.toolProgress = [:]
            nextThread.liveCall = nil
            nextThread.replaying = true
        }

        for envelope in snapshot.events {
            nextThread = applyDurableEvent(to: nextThread, envelope: envelope, epoch: snapshot.epoch).thread
        }

        let authoritativeLastSeq = max(nextThread.lastSeq, snapshot.lastSeq)
        var activeRuns: [String: ActiveRun] = [:]
        for run in snapshot.activeRuns {
            activeRuns[run.runId] = run
        }

        nextThread.epoch = snapshot.epoch
        nextThread.lastSeq = authoritativeLastSeq
        nextThread.lastEventId = EventID.format(epoch: snapshot.epoch, seq: authoritativeLastSeq)
        nextThread.activeRuns = activeRuns
        nextThread.plan = snapshot.plan
        if let opts = snapshot.options {
            nextThread.options = opts
        }
        nextThread.hasMoreHistory = (nextThread.events.first?.seq ?? 1) > 1

        var next = state
        next.pendingApprovals = next.pendingApprovals.filter { $0.value.sessionId != sessionId }
        for appr in snapshot.pendingApprovals {
            next.pendingApprovals[appr.approvalId] = appr
        }
        next.openQuestions = next.openQuestions.filter { $0.value.sessionId != sessionId }
        for q in snapshot.openQuestions {
            next.openQuestions[q.questionId] = q
        }
        next.sessions[sessionId] = snapshot.session
        next.threads[sessionId] = nextThread
        next.dockItems = deriveDockItems(next)
        return next
    }

    private static func applySessionStreamEvent(
        _ state: BackendState,
        sessionId: String,
        event: SessionStreamEvent,
        epoch: String?
    ) -> BackendState {
        switch event {
        case .unknown:
            return state

        case .durable(let envelope):
            let existing = state.threads[sessionId] ?? ThreadState(sessionId: sessionId)
            let (nextThread, applied) = applyDurableEvent(
                to: existing,
                envelope: envelope,
                epoch: epoch ?? existing.epoch
            )
            guard applied else { return state }

            var next = state
            switch envelope {
            case .approvalRequested(let appr):
                next.pendingApprovals[appr.approvalId] = appr.request
            case .approvalResolved(let res):
                next.pendingApprovals.removeValue(forKey: res.approvalId)
            case .questionRequested(let q):
                next.openQuestions[q.questionId] = q.request
            case .questionResolved(let res):
                next.openQuestions.removeValue(forKey: res.questionId)
            default:
                break
            }

            next.threads[sessionId] = nextThread
            syncSessionSummary(in: &next, sessionId: sessionId, thread: nextThread, durableEvent: envelope)
            next.dockItems = deriveDockItems(next)
            return next

        case .sessionSnapshot(let snapshot):
            return applySessionSnapshot(state, sessionId: sessionId, snapshot: snapshot)

        case .sessionUpdated(let summary):
            var next = state
            next.sessions[summary.id] = summary
            next.dockItems = deriveDockItems(next)
            return next

        case .sessionDeleted(let deleted):
            return applySessionDeleted(state, deletedId: deleted.sessionId)

        case .replayComplete:
            guard var existing = state.threads[sessionId], existing.replaying else {
                return state
            }
            existing.replaying = false
            var next = state
            next.threads[sessionId] = existing
            return next

        case .messagePartial(let partial):
            var existing = state.threads[sessionId] ?? ThreadState(sessionId: sessionId)
            if hasDurableMessage(existing.events, messageId: partial.messageId) {
                return state
            }
            existing.drafts[partial.messageId] = LiveDraft(
                messageId: partial.messageId,
                runId: partial.runId,
                parts: partial.parts
            )
            var next = state
            next.threads[sessionId] = existing
            return next

        case .textDelta(let delta):
            var existing = state.threads[sessionId] ?? ThreadState(sessionId: sessionId)
            if hasDurableMessage(existing.events, messageId: delta.messageId) {
                return state
            }
            let prevParts = existing.drafts[delta.messageId]?.parts ?? []
            existing.drafts[delta.messageId] = LiveDraft(
                messageId: delta.messageId,
                runId: delta.runId,
                parts: appendDeltaPart(prevParts, isThinking: false, delta: delta.delta)
            )
            var next = state
            next.threads[sessionId] = existing
            return next

        case .thinkingDelta(let delta):
            var existing = state.threads[sessionId] ?? ThreadState(sessionId: sessionId)
            if hasDurableMessage(existing.events, messageId: delta.messageId) {
                return state
            }
            let prevParts = existing.drafts[delta.messageId]?.parts ?? []
            existing.drafts[delta.messageId] = LiveDraft(
                messageId: delta.messageId,
                runId: delta.runId,
                parts: appendDeltaPart(prevParts, isThinking: true, delta: delta.delta)
            )
            var next = state
            next.threads[sessionId] = existing
            return next

        case .toolProgress(let prog):
            var existing = state.threads[sessionId] ?? ThreadState(sessionId: sessionId)
            existing.toolProgress[prog.toolCallId] = LiveToolProgress(
                toolCallId: prog.toolCallId,
                runId: prog.runId,
                text: prog.text
            )
            var next = state
            next.threads[sessionId] = existing
            return next

        case .runWaitUpdated(let upd):
            var existing = state.threads[sessionId] ?? ThreadState(sessionId: sessionId)
            if let wait = upd.wait {
                if var run = existing.activeRuns[upd.runId] {
                    run.wait = wait
                    existing.activeRuns[upd.runId] = run
                } else {
                    existing.activeRuns[upd.runId] = ActiveRun(
                        runId: upd.runId,
                        trigger: .user,
                        model: nil,
                        startedAt: ISO8601DateFormatter().string(from: Date()),
                        wait: wait
                    )
                }
            } else if var run = existing.activeRuns[upd.runId], run.wait != nil {
                run.wait = nil
                existing.activeRuns[upd.runId] = run
            } else {
                return state
            }
            var next = state
            next.threads[sessionId] = existing
            syncSessionSummary(in: &next, sessionId: sessionId, thread: existing)
            return next

        case .planUpdated(let plan):
            var existing = state.threads[sessionId] ?? ThreadState(sessionId: sessionId)
            existing.plan = plan
            var next = state
            next.threads[sessionId] = existing
            return next

        case .planRemoved(let removed):
            guard var existing = state.threads[sessionId], let currentPlan = existing.plan else {
                return state
            }
            if let planId = removed.planId, currentPlan.planId != planId {
                return state
            }
            if let runId = removed.runId, currentPlan.runId != runId {
                return state
            }
            existing.plan = nil
            var next = state
            next.threads[sessionId] = existing
            return next

        case .sessionOptionsUpdated(let upd):
            var existing = state.threads[sessionId] ?? ThreadState(sessionId: sessionId)
            existing.options = upd.options
            var next = state
            next.threads[sessionId] = existing
            return next

        case .liveStarted(let started):
            var existing = state.threads[sessionId] ?? ThreadState(sessionId: sessionId)
            existing.liveCall = LiveCallState(
                callId: started.callId,
                deviceId: started.deviceId,
                transport: started.transport,
                voice: started.voice,
                phase: .connecting,
                muted: false,
                queuedDelegations: 0,
                activeBackgroundCount: 0,
                stagedCount: 0,
                pendingComposerPull: nil,
                transcript: []
            )
            var next = state
            next.threads[sessionId] = existing
            return next

        case .liveStatus(let status):
            guard var existing = state.threads[sessionId],
                  var liveCall = existing.liveCall,
                  liveCall.callId == status.callId else {
                return state
            }
            liveCall.phase = status.phase
            liveCall.queuedDelegations = status.queuedDelegations
            liveCall.activeBackgroundCount = status.activeBackgroundCount
            if let muted = status.muted { liveCall.muted = muted }
            if let staged = status.stagedCount { liveCall.stagedCount = staged }
            existing.liveCall = liveCall
            var next = state
            next.threads[sessionId] = existing
            return next

        case .liveComposerPull(let pull):
            guard var existing = state.threads[sessionId],
                  var liveCall = existing.liveCall,
                  liveCall.callId == pull.callId else {
                return state
            }
            let nextSeq = (liveCall.pendingComposerPull?.seq ?? 0) + 1
            liveCall.pendingComposerPull = PendingComposerPull(
                pullId: pull.pullId,
                reason: pull.reason,
                seq: nextSeq
            )
            existing.liveCall = liveCall
            var next = state
            next.threads[sessionId] = existing
            return next

        case .liveTranscript(let line):
            guard var existing = state.threads[sessionId],
                  var liveCall = existing.liveCall,
                  liveCall.callId == line.callId else {
                return state
            }
            let entry = LiveTranscriptLine(
                turnId: line.turnId,
                role: line.role,
                text: line.text,
                finalized: line.finalized
            )
            if let idx = liveCall.transcript.firstIndex(where: { $0.turnId == line.turnId && $0.role == line.role }) {
                liveCall.transcript[idx] = entry
            } else {
                liveCall.transcript.append(entry)
                if liveCall.transcript.count > maxLiveTranscriptLines {
                    liveCall.transcript.removeFirst(liveCall.transcript.count - maxLiveTranscriptLines)
                }
            }
            existing.liveCall = liveCall
            var next = state
            next.threads[sessionId] = existing
            return next

        case .liveEnded(let ended):
            var existing = state.threads[sessionId] ?? ThreadState(sessionId: sessionId)
            if existing.liveCall?.callId == ended.callId {
                existing.liveCall = nil
            }
            existing.lastEndedLiveCall = LiveCallEndInfo(
                callId: ended.callId,
                reason: ended.reason,
                error: ended.error
            )
            var next = state
            next.threads[sessionId] = existing
            return next
        }
    }

    private static func applyBackendStreamEvent(
        _ state: BackendState,
        event: BackendStreamEvent
    ) -> BackendState {
        switch event {
        case .unknown:
            return state

        case .sessionsSnapshot(let snap):
            var next = state
            next.sessions = Dictionary(uniqueKeysWithValues: snap.sessions.map { ($0.id, $0) })
            next.pendingApprovals = Dictionary(
                uniqueKeysWithValues: snap.pendingApprovals.map { ($0.approvalId, $0) }
            )
            next.openQuestions = Dictionary(
                uniqueKeysWithValues: snap.openQuestions.map { ($0.questionId, $0) }
            )
            next.activeSessionId = selectActiveSessionId(current: next.activeSessionId, sessions: next.sessions)
            next.dockItems = deriveDockItems(next)
            return next

        case .sessionUpdated(let summary):
            var next = state
            next.sessions[summary.id] = summary
            next.activeSessionId = selectActiveSessionId(current: next.activeSessionId, sessions: next.sessions)
            next.dockItems = deriveDockItems(next)
            return next

        case .sessionDeleted(let deleted):
            return applySessionDeleted(state, deletedId: deleted.sessionId)

        case .approvalRequested(let appr):
            var next = state
            next.pendingApprovals[appr.approvalId] = appr
            next.dockItems = deriveDockItems(next)
            return next

        case .approvalResolved(let res):
            var next = state
            next.pendingApprovals.removeValue(forKey: res.approvalId)
            next.dockItems = deriveDockItems(next)
            return next

        case .questionRequested(let q):
            var next = state
            next.openQuestions[q.questionId] = q
            next.dockItems = deriveDockItems(next)
            return next

        case .questionResolved(let res):
            var next = state
            next.openQuestions.removeValue(forKey: res.questionId)
            next.dockItems = deriveDockItems(next)
            return next
        }
    }
}
