import type { ApprovalRequest } from "../schemas/approvals";
import { formatEventId, parseEventId } from "../schemas/common";
import type {
  ActiveRun,
  ApprovalResolvedPayload,
  DurableEventDataMap,
  DurableEventEnvelope,
  DurableEventType,
  HistoryResponse,
  KnownDurableEventEnvelope,
  MessagePartialEvent,
  QuestionResolvedPayload,
  SessionSnapshotEvent,
  SessionsSnapshotEvent,
  TextDeltaEvent,
  ThinkingDeltaEvent,
  ToolProgressEvent,
} from "../schemas/events";
import type { CommandInfo } from "../schemas/info";
import type {
  LiveComposerPullEvent,
  LiveEndedEvent,
  LiveStartedEvent,
  LiveStatusEvent,
  LiveTranscriptEvent,
} from "../schemas/live-voice";
import type { MessagePart, MessageRole } from "../schemas/messages";
import type { QuestionRequest } from "../schemas/questions";
import type {
  AgentIdentity,
  PlanRemovedEvent,
  RunWait,
  RunWaitUpdatedEvent,
  SessionCapabilitiesOverride,
  SessionContextEntry,
  SessionError,
  SessionOption,
  SessionOptionsChangedBy,
  SessionOptionsUpdatedEvent,
  SessionPlan,
} from "../schemas/session-model";
import type {
  AttentionResponse,
  HistoryQuery,
  SessionStatus,
  SessionSummary,
} from "../schemas/sessions";
import { ApprovalManager, type CreateApprovalInput } from "./approvals";
import { randomBase64Url } from "./crypto";
import type { ExtraHeaders } from "./problem";
import { createSseStream, type SseStreamHandle, type SseStreamOptions } from "./sse";

/** Key remapping instead of `Omit`, which erases known keys on loose (index-signature) types. */
export type DurableEventPayload<T extends DurableEventType> = {
  [K in keyof DurableEventDataMap[T] as K extends "seq" | "ts"
    ? never
    : K]: DurableEventDataMap[T][K];
};

export interface SessionEventLogOptions {
  id: string;
  title: string;
  customTitle?: boolean;
  status?: SessionStatus;
  default?: boolean;
  durable?: boolean;
  archived?: boolean;
  archivedAt?: string;
  agent?: AgentIdentity;
  context?: readonly SessionContextEntry[];
  capabilities?: SessionCapabilitiesOverride;
  commands?: readonly CommandInfo[];
  /** Optional backend-declared session options (`session.snapshot.options` and `session.options.updated`). */
  sessionOptions?: readonly SessionOption[];
  /** Optional initial epoch (defaults to a random 96-bit base64url token). */
  epoch?: string;
  /** Optional initial last_seq when hydrating from an external durable store after pruning (default: 0). */
  initialLastSeq?: number;
  /** Optional initial read_seq when hydrating from an external durable store (default: 0). */
  initialReadSeq?: number;
  /** Maximum durable events retained in memory before oldest are pruned (default: unlimited). */
  maxRetainedEvents?: number;
  /** Maximum durable events included in `session.snapshot` (default: 100). */
  snapshotEventLimit?: number;
  /** Clock function for deterministic testing (default: `Date.now`). */
  now?: () => number;
  /** Internal/hub hooks for non-durable summary and attention broadcasts. */
  onSummaryChange?: (summary: SessionSummary) => void;
  onAttentionEvent?: (
    event:
      | { event: "approval.requested"; data: ApprovalRequest }
      | { event: "approval.resolved"; data: ApprovalResolvedPayload }
      | { event: "question.requested"; data: QuestionRequest }
      | { event: "question.resolved"; data: QuestionResolvedPayload },
  ) => void;
}

export interface StreamOpenOptions {
  keepaliveIntervalMs?: number;
  signal?: AbortSignal;
  extraHeaders?: ExtraHeaders;
  /** Optional owning device ID so revoking a device closes its open streams immediately. */
  deviceId?: string;
}

function stripDurableFields<T extends { seq: number; ts: string }>(data: T): Omit<T, "seq" | "ts"> {
  const { seq: _seq, ts: _ts, ...rest } = data;
  return rest;
}

function cloneParts(parts: readonly MessagePart[]): MessagePart[] {
  return parts.map((part) => ({ ...part }));
}

function hasVisibleMessageContent(parts: readonly MessagePart[]): boolean {
  for (const part of parts) {
    if (part.type === "text" && typeof part.text === "string" && part.text.trim().length > 0) {
      return true;
    }
    if (part.type === "artifact" && typeof part.artifact_id === "string") {
      return true;
    }
  }
  return false;
}

/**
 * Per-session durable event log + live progress state + resumable SSE stream host.
 *
 * Enforces USP §3 invariants:
 * - Durable events receive strictly increasing `seq` and SSE `id: <epoch>:<seq>`.
 * - Live events (`message.partial`, `text.delta`, `thinking.delta`, `tool.progress`,
 *   `session.updated`, `replay.complete`) never allocate a `seq` or advance `last_seq`.
 * - Reconnecting clients replay missed durable events or receive `session.snapshot`
 *   (with SSE `id: <epoch>:<last_seq>`) on missing/malformed ID, epoch mismatch,
 *   ahead-of-log cursor, or eviction past retention, followed by active `message.partial`
 *   and latest `tool.progress`, then `replay.complete`.
 * - Advancing `read_seq` broadcasts non-durable `session.updated` and never mutates `last_seq`.
 */
export class SessionEventLog {
  readonly id: string;
  private title: string;
  private customTitle: boolean;
  private status: SessionStatus;
  private readonly isDefault: boolean;
  private readonly isDurable: boolean;
  private archived: boolean;
  private archivedAt: string | null;
  private agent: AgentIdentity | undefined;
  private context: SessionContextEntry[] | undefined;
  private capabilities: SessionCapabilitiesOverride | undefined;
  private commands: CommandInfo[] | undefined;
  private epoch: string;
  private lastSeq = 0;
  private readSeq = 0;
  private updatedAt: string;
  private readonly maxRetainedEvents: number | null;
  private readonly snapshotEventLimit: number;
  private readonly now: () => number;
  private readonly onSummaryChange?: (summary: SessionSummary) => void;
  private readonly onAttentionEvent?: SessionEventLogOptions["onAttentionEvent"];

  private readonly events: KnownDurableEventEnvelope[] = [];
  private readonly createdMessageIds = new Set<string>();
  private readonly messageRoles = new Map<string, MessageRole>();
  private readonly deletedMessageIds = new Set<string>();
  private readonly unreadMessageSeqs = new Map<string, number>();
  private readonly queuedMessageIds = new Set<string>();
  private readonly activeRuns = new Map<string, ActiveRun>();
  private readonly messagePartials = new Map<string, MessagePartialEvent>();
  private readonly toolProgress = new Map<string, ToolProgressEvent>();
  private readonly pendingApprovals = new Map<string, ApprovalRequest>();
  private readonly openQuestions = new Map<string, QuestionRequest>();
  private readonly subscribers = new Map<SseStreamHandle, string | null>();
  private sessionError: SessionError | null = null;
  private plan: SessionPlan | null = null;
  private sessionOptions: SessionOption[] | undefined;
  private activeLiveCallStarted: LiveStartedEvent | null = null;
  private activeLiveCallStatus: LiveStatusEvent | null = null;

  constructor(options: SessionEventLogOptions) {
    this.id = options.id;
    this.title = options.title;
    this.customTitle = options.customTitle === true;
    this.status = options.status ?? "idle";
    this.isDefault = options.default ?? false;
    this.isDurable = options.durable ?? false;
    this.archived = options.archived === true;
    this.archivedAt = this.archived ? (options.archivedAt ?? null) : null;
    this.agent = options.agent ? { ...options.agent } : undefined;
    this.context = options.context ? options.context.map((c) => ({ ...c })) : undefined;
    this.capabilities = options.capabilities ? { ...options.capabilities } : undefined;
    this.commands = options.commands ? options.commands.map((c) => ({ ...c })) : undefined;
    this.sessionOptions =
      options.sessionOptions !== undefined
        ? structuredClone([...options.sessionOptions])
        : undefined;
    this.epoch = options.epoch ?? randomBase64Url(12);
    if (options.initialLastSeq !== undefined) {
      if (!Number.isInteger(options.initialLastSeq) || options.initialLastSeq < 0) {
        throw new RangeError(
          `initialLastSeq must be a non-negative integer, got ${String(options.initialLastSeq)}`,
        );
      }
      this.lastSeq = options.initialLastSeq;
    }
    if (options.initialReadSeq !== undefined) {
      if (!Number.isInteger(options.initialReadSeq) || options.initialReadSeq < 0) {
        throw new RangeError(
          `initialReadSeq must be a non-negative integer, got ${String(options.initialReadSeq)}`,
        );
      }
      this.readSeq = Math.min(options.initialReadSeq, this.lastSeq);
    }
    this.maxRetainedEvents = options.maxRetainedEvents ?? null;
    this.snapshotEventLimit = options.snapshotEventLimit ?? 100;
    this.now = options.now ?? Date.now;
    this.updatedAt = new Date(this.now()).toISOString();
    this.onSummaryChange = options.onSummaryChange;
    this.onAttentionEvent = options.onAttentionEvent;
  }

  getEpoch(): string {
    return this.epoch;
  }

  getLastSeq(): number {
    return this.lastSeq;
  }

  getReadSeq(): number {
    return this.readSeq;
  }

  getMinRetainedSeq(): number | null {
    const first = this.events[0];
    return first === undefined ? null : first.data.seq;
  }

  private getActiveWait(): RunWait | null {
    for (const run of this.activeRuns.values()) {
      if (run.wait !== undefined) {
        return structuredClone(run.wait);
      }
    }
    return null;
  }

  private deriveStatus(): SessionStatus {
    if (this.getActiveWait() !== null) {
      return "waiting";
    }
    if (this.activeRuns.size > 0) {
      return "working";
    }
    if (this.sessionError !== null) {
      return "error";
    }
    return "idle";
  }

  isDefaultSession(): boolean {
    return this.isDefault;
  }

  isDurableSession(): boolean {
    return this.isDurable;
  }

  isArchived(): boolean {
    return this.archived;
  }

  getArchivedAt(): string | null {
    return this.archivedAt;
  }

  getAgent(): AgentIdentity | undefined {
    return this.agent ? { ...this.agent } : undefined;
  }

  getContext(): SessionContextEntry[] | undefined {
    return this.context ? this.context.map((c) => ({ ...c })) : undefined;
  }

  getCapabilities(): SessionCapabilitiesOverride | undefined {
    return this.capabilities ? { ...this.capabilities } : undefined;
  }

  getCommands(): CommandInfo[] | undefined {
    return this.commands ? this.commands.map((c) => ({ ...c })) : undefined;
  }

  getSummary(): SessionSummary {
    const activeWait = this.getActiveWait();
    const summary: SessionSummary = {
      id: this.id,
      title: this.title,
      status: this.status,
      unread_count: this.archived ? 0 : this.unreadMessageSeqs.size,
      pending_approvals: this.pendingApprovals.size,
      open_questions: this.openQuestions.size,
      updated_at: this.updatedAt,
      epoch: this.epoch,
      last_seq: this.lastSeq,
      read_seq: this.readSeq,
    };
    if (this.customTitle) {
      summary.custom_title = true;
    }
    if (this.isDefault) {
      summary.default = true;
    }
    if (this.isDurable) {
      summary.durable = true;
    }
    if (activeWait !== null) {
      summary.wait = activeWait;
    }
    if (this.sessionError !== null) {
      summary.error = structuredClone(this.sessionError);
    }
    if (this.archived) {
      summary.archived = true;
      if (this.archivedAt !== null) {
        summary.archived_at = this.archivedAt;
      }
    }
    if (this.agent !== undefined) {
      summary.agent = { ...this.agent };
    }
    if (this.context !== undefined) {
      summary.context = this.context.map((c) => ({ ...c }));
    }
    if (this.capabilities !== undefined) {
      summary.capabilities = { ...this.capabilities };
    }
    if (this.commands !== undefined) {
      summary.commands = this.commands.map((c) => ({ ...c }));
    }
    return summary;
  }

  getSessionError(): SessionError | null {
    return this.sessionError !== null ? structuredClone(this.sessionError) : null;
  }

  getPendingApprovals(): ApprovalRequest[] {
    return Array.from(this.pendingApprovals.values(), (item) => structuredClone(item));
  }

  getOpenQuestions(): QuestionRequest[] {
    return Array.from(this.openQuestions.values(), (item) => structuredClone(item));
  }

  getActiveRuns(): ActiveRun[] {
    return Array.from(this.activeRuns.values(), (run) => structuredClone(run));
  }

  hasMessage(messageId: string): boolean {
    return this.createdMessageIds.has(messageId);
  }

  getMessageRole(messageId: string): MessageRole | undefined {
    return this.messageRoles.get(messageId);
  }

  isMessageDeleted(messageId: string): boolean {
    return this.deletedMessageIds.has(messageId);
  }

  isMessageActivelyQueued(messageId: string): boolean {
    return this.queuedMessageIds.has(messageId);
  }

  private isSupersededByDelete(envelope: KnownDurableEventEnvelope): boolean {
    if (
      envelope.event === "message.created" ||
      envelope.event === "message.updated" ||
      envelope.event === "message.feedback" ||
      envelope.event === "message.resolution"
    ) {
      return this.deletedMessageIds.has(envelope.data.message_id);
    }
    return false;
  }

  /** Update mutable session metadata and broadcast non-durable `session.updated`. */
  updateMetadata(patch: {
    title?: string;
    customTitle?: boolean;
    status?: SessionStatus;
    archived?: boolean;
    archivedAt?: string | null;
    agent?: AgentIdentity | null;
    context?: readonly SessionContextEntry[] | null;
    capabilities?: SessionCapabilitiesOverride | null;
    commands?: readonly CommandInfo[] | null;
  }): SessionSummary {
    if (patch.title !== undefined) {
      this.title = patch.title;
    }
    if (patch.customTitle !== undefined) {
      this.customTitle = patch.customTitle;
    }
    if (patch.status !== undefined) {
      this.status = patch.status;
    }
    if (patch.archived !== undefined) {
      this.archived = patch.archived;
      if (!patch.archived) {
        this.archivedAt = null;
      } else if (patch.archivedAt !== undefined) {
        this.archivedAt = patch.archivedAt;
      } else if (this.archivedAt === null) {
        this.archivedAt = new Date(this.now()).toISOString();
      }
    } else if (patch.archivedAt !== undefined) {
      this.archivedAt = this.archived ? patch.archivedAt : null;
    }
    if (patch.agent !== undefined) {
      this.agent = patch.agent === null ? undefined : { ...patch.agent };
    }
    if (patch.context !== undefined) {
      this.context =
        patch.context === null ? undefined : patch.context.map((entry) => ({ ...entry }));
    }
    if (patch.capabilities !== undefined) {
      this.capabilities = patch.capabilities === null ? undefined : { ...patch.capabilities };
    }
    if (patch.commands !== undefined) {
      this.commands =
        patch.commands === null ? undefined : patch.commands.map((cmd) => ({ ...cmd }));
    }
    this.updatedAt = new Date(this.now()).toISOString();
    const summary = this.getSummary();
    this.broadcastSessionUpdated(summary, true);
    return summary;
  }

  /**
   * Append a durable event to the session log, allocate the next `seq`, update derived state,
   * and broadcast to session and backend stream subscribers.
   */
  appendDurable<T extends DurableEventType>(
    eventType: T,
    payload: DurableEventPayload<T>,
    options: { ts?: string; seq?: number } = {},
  ): { event: T; data: DurableEventDataMap[T]; id: string } {
    const seq = options.seq ?? this.lastSeq + 1;
    if (!Number.isInteger(seq) || seq <= this.lastSeq) {
      throw new RangeError(
        `Durable event seq must be an integer > lastSeq (${String(this.lastSeq)}), got ${String(seq)}`,
      );
    }
    const ts = options.ts ?? new Date(this.now()).toISOString();
    this.lastSeq = seq;
    this.updatedAt = ts;

    const data = {
      ...payload,
      seq,
      ts,
    } as DurableEventDataMap[T];
    const envelope = {
      event: eventType,
      data,
    } as KnownDurableEventEnvelope;

    this.events.push(envelope);
    if (this.maxRetainedEvents !== null && this.events.length > this.maxRetainedEvents) {
      this.events.splice(0, this.events.length - this.maxRetainedEvents);
    }

    this.applyDurableSideEffects(envelope);

    const eventId = formatEventId(this.epoch, seq);
    for (const sub of this.subscribers.keys()) {
      sub.send(eventType, data, eventId);
    }

    this.onSummaryChange?.(this.getSummary());
    return { event: eventType, data, id: eventId };
  }

  private applyDurableSideEffects(envelope: KnownDurableEventEnvelope): void {
    switch (envelope.event) {
      case "run.started": {
        const activeRun: ActiveRun = {
          run_id: envelope.data.run_id,
          trigger: envelope.data.trigger,
          started_at: envelope.data.ts,
        };
        if (envelope.data.model !== undefined) {
          activeRun.model = envelope.data.model;
        }
        this.activeRuns.set(envelope.data.run_id, activeRun);
        this.status = this.deriveStatus();
        break;
      }
      case "run.finished": {
        this.activeRuns.delete(envelope.data.run_id);
        for (const [messageId, partial] of this.messagePartials) {
          if (partial.run_id === envelope.data.run_id) {
            this.messagePartials.delete(messageId);
          }
        }
        for (const [toolCallId, progress] of this.toolProgress) {
          if (progress.run_id === envelope.data.run_id) {
            this.toolProgress.delete(toolCallId);
          }
        }
        if (this.plan !== null && this.plan.run_id === envelope.data.run_id) {
          this.plan = null;
        }
        if (envelope.data.status === "failed" && this.activeRuns.size === 0) {
          this.status = "error";
        } else {
          this.status = this.deriveStatus();
        }
        break;
      }
      case "message.created": {
        this.createdMessageIds.add(envelope.data.message_id);
        this.messageRoles.set(envelope.data.message_id, envelope.data.role);
        this.messagePartials.delete(envelope.data.message_id);
        if (envelope.data.disposition === "queued") {
          this.queuedMessageIds.add(envelope.data.message_id);
        }
        if (
          envelope.data.role !== "user" &&
          envelope.data.seq > this.readSeq &&
          !this.deletedMessageIds.has(envelope.data.message_id) &&
          hasVisibleMessageContent(envelope.data.parts)
        ) {
          this.unreadMessageSeqs.set(envelope.data.message_id, envelope.data.seq);
        }
        break;
      }
      case "message.updated": {
        if (envelope.data.status === "started" || envelope.data.status === "canceled") {
          this.queuedMessageIds.delete(envelope.data.message_id);
        }
        break;
      }
      case "message.deleted": {
        this.deletedMessageIds.add(envelope.data.message_id);
        this.unreadMessageSeqs.delete(envelope.data.message_id);
        this.queuedMessageIds.delete(envelope.data.message_id);
        this.messagePartials.delete(envelope.data.message_id);
        break;
      }
      case "tool.completed": {
        this.toolProgress.delete(envelope.data.tool_call_id);
        break;
      }
      case "approval.requested": {
        const req = stripDurableFields(envelope.data) as ApprovalRequest;
        this.pendingApprovals.set(req.approval_id, structuredClone(req));
        this.onAttentionEvent?.({ event: "approval.requested", data: structuredClone(req) });
        break;
      }
      case "approval.resolved": {
        this.pendingApprovals.delete(envelope.data.approval_id);
        const resolved = stripDurableFields(envelope.data) as ApprovalResolvedPayload;
        this.onAttentionEvent?.({ event: "approval.resolved", data: { ...resolved } });
        break;
      }
      case "question.requested": {
        const req = stripDurableFields(envelope.data) as QuestionRequest;
        this.openQuestions.set(req.question_id, structuredClone(req));
        this.onAttentionEvent?.({ event: "question.requested", data: structuredClone(req) });
        break;
      }
      case "question.resolved": {
        this.openQuestions.delete(envelope.data.question_id);
        const resolved = stripDurableFields(envelope.data) as QuestionResolvedPayload;
        this.onAttentionEvent?.({ event: "question.resolved", data: { ...resolved } });
        break;
      }
      default:
        break;
    }
  }

  /** Emit a live `text.delta` (never persisted, no SSE `id`, updates resume `message.partial`). */
  emitTextDelta(event: TextDeltaEvent): void {
    const existing = this.messagePartials.get(event.message_id);
    if (existing === undefined) {
      this.messagePartials.set(event.message_id, {
        run_id: event.run_id,
        message_id: event.message_id,
        parts: [{ type: "text", text: event.delta }],
      });
    } else {
      const last = existing.parts[existing.parts.length - 1];
      if (last !== undefined && last.type === "text" && typeof last.text === "string") {
        last.text += event.delta;
      } else {
        existing.parts.push({ type: "text", text: event.delta });
      }
    }
    this.broadcastLive("text.delta", event);
  }

  /** Emit a live `thinking.delta` (never persisted, no SSE `id`, updates resume `message.partial`). */
  emitThinkingDelta(event: ThinkingDeltaEvent): void {
    const existing = this.messagePartials.get(event.message_id);
    if (existing === undefined) {
      this.messagePartials.set(event.message_id, {
        run_id: event.run_id,
        message_id: event.message_id,
        parts: [{ type: "thinking", text: event.delta }],
      });
    } else {
      const last = existing.parts[existing.parts.length - 1];
      if (last !== undefined && last.type === "thinking" && typeof last.text === "string") {
        last.text += event.delta;
      } else {
        existing.parts.push({ type: "thinking", text: event.delta });
      }
    }
    this.broadcastLive("thinking.delta", event);
  }

  /** Emit a live `message.partial` (never persisted, no SSE `id`, replaces resume partial). */
  emitMessagePartial(event: MessagePartialEvent): void {
    const stored: MessagePartialEvent = {
      run_id: event.run_id,
      message_id: event.message_id,
      parts: cloneParts(event.parts),
    };
    this.messagePartials.set(event.message_id, stored);
    this.broadcastLive("message.partial", stored);
  }

  /** Emit a live `tool.progress` (never persisted, no SSE `id`, retains only latest per tool). */
  emitToolProgress(event: ToolProgressEvent): void {
    const stored: ToolProgressEvent = { ...event };
    this.toolProgress.set(event.tool_call_id, stored);
    this.broadcastLive("tool.progress", stored);
  }

  /** Emit ephemeral `live.started` (no `seq`, no SSE `id`) and track active call for reconnects. */
  emitLiveStarted(event: LiveStartedEvent): void {
    const stored: LiveStartedEvent = { ...event };
    this.activeLiveCallStarted = stored;
    this.activeLiveCallStatus = {
      call_id: event.call_id,
      phase: "connecting",
      queued_delegations: 0,
      active_background_count: 0,
    };
    this.broadcastLive("live.started", stored);
  }

  /** Emit ephemeral `live.status` (no `seq`, no SSE `id`) and retain latest for reconnects. */
  emitLiveStatus(event: LiveStatusEvent): void {
    const stored: LiveStatusEvent = { ...event };
    if (this.activeLiveCallStarted?.call_id === event.call_id) {
      this.activeLiveCallStatus = stored;
    }
    this.broadcastLive("live.status", stored);
  }

  /** Emit ephemeral `live.transcript` (no `seq`, no SSE `id`, never persisted or replayed). */
  emitLiveTranscript(event: LiveTranscriptEvent): void {
    this.broadcastLive("live.transcript", { ...event });
  }

  /** Emit ephemeral `live.composer_pull` (no `seq`, no SSE `id`, never persisted or replayed). */
  emitLiveComposerPull(event: LiveComposerPullEvent): void {
    this.broadcastLive("live.composer_pull", { ...event });
  }

  /** Emit ephemeral `live.ended` (no `seq`, no SSE `id`) and clear active call state if matching. */
  emitLiveEnded(event: LiveEndedEvent): void {
    if (this.activeLiveCallStarted?.call_id === event.call_id) {
      this.activeLiveCallStarted = null;
      this.activeLiveCallStatus = null;
    }
    this.broadcastLive("live.ended", { ...event });
  }

  /** Current active Live Voice state mirrored on SSE reconnect, if any. */
  getActiveLiveCallState(): { started: LiveStartedEvent; status: LiveStatusEvent } | null {
    if (this.activeLiveCallStarted === null || this.activeLiveCallStatus === null) {
      return null;
    }
    return {
      started: { ...this.activeLiveCallStarted },
      status: { ...this.activeLiveCallStatus },
    };
  }

  /**
   * Set or clear live provider wait metadata on an active run (`run.wait.updated` + `session.updated`).
   * Never persisted in the durable event log.
   */
  setRunWait(runId: string, wait: RunWait | null): boolean {
    const activeRun = this.activeRuns.get(runId);
    if (activeRun === undefined) {
      return false;
    }
    if (wait !== null) {
      activeRun.wait = structuredClone(wait);
      this.status = "waiting";
    } else {
      delete activeRun.wait;
      this.status = this.deriveStatus();
    }
    this.updatedAt = new Date(this.now()).toISOString();

    const waitEvent: RunWaitUpdatedEvent = {
      run_id: runId,
      wait: wait !== null ? structuredClone(wait) : null,
    };
    this.broadcastLive("run.wait.updated", waitEvent);

    const summary = this.getSummary();
    if (wait === null && summary.wait === undefined) {
      summary.wait = null;
    }
    this.broadcastSessionUpdated(summary, true);
    return true;
  }

  /** Return the current active plan (non-durable state), if any. */
  getPlan(): SessionPlan | null {
    return this.plan !== null ? structuredClone(this.plan) : null;
  }

  /**
   * Replace the current plan state and broadcast non-durable `plan.updated`.
   * Never persisted in the durable event log or assigned a `seq`.
   */
  setPlan(plan: SessionPlan): SessionPlan {
    const stored = structuredClone(plan);
    this.plan = stored;
    this.broadcastLive("plan.updated", structuredClone(stored));
    return structuredClone(stored);
  }

  /**
   * Clear the current plan state (optionally matching `plan_id` / `run_id`) and broadcast
   * non-durable `plan.removed`. Never persisted in the durable event log.
   */
  removePlan(filter: PlanRemovedEvent = {}): boolean {
    if (this.plan === null) {
      return false;
    }
    if (filter.plan_id !== undefined && this.plan.plan_id !== filter.plan_id) {
      return false;
    }
    if (filter.run_id !== undefined && this.plan.run_id !== filter.run_id) {
      return false;
    }
    this.plan = null;
    const payload: PlanRemovedEvent = {};
    if (filter.plan_id !== undefined) {
      payload.plan_id = filter.plan_id;
    }
    if (filter.run_id !== undefined) {
      payload.run_id = filter.run_id;
    }
    this.broadcastLive("plan.removed", payload);
    return true;
  }

  /**
   * Set or clear an actionable session/agent-health error (`SessionSummary.error` + `session.updated`).
   * Never persisted in the durable event log.
   */
  setSessionError(error: SessionError | null): SessionSummary {
    this.sessionError = error !== null ? structuredClone(error) : null;
    this.status = error !== null ? "error" : this.deriveStatus();
    this.updatedAt = new Date(this.now()).toISOString();

    const summary = this.getSummary();
    if (error === null) {
      summary.error = null;
    }
    this.broadcastSessionUpdated(summary, true);
    return summary;
  }

  /** Return a defensive clone of the current session options, or `undefined` if none are declared. */
  getSessionOptions(): SessionOption[] | undefined {
    return this.sessionOptions !== undefined ? structuredClone(this.sessionOptions) : undefined;
  }

  /**
   * Replace the session's current options and broadcast non-durable `session.options.updated`
   * on all connected session streams. Never allocates a durable `seq`.
   */
  setSessionOptions(
    options: readonly SessionOption[],
    meta?: { changed_by?: SessionOptionsChangedBy; reason?: string },
  ): SessionOption[] {
    const cloned = structuredClone([...options]);
    this.sessionOptions = cloned;
    const payload: SessionOptionsUpdatedEvent = {
      options: structuredClone(cloned),
    };
    if (meta?.changed_by !== undefined) {
      payload.changed_by = meta.changed_by;
    }
    if (meta?.reason !== undefined) {
      payload.reason = meta.reason;
    }
    this.broadcastLive("session.options.updated", payload);
    return structuredClone(cloned);
  }

  /**
   * Advance the device-independent read cursor (`POST /sessions/:id/read`).
   *
   * - Lower or equal values are ignored.
   * - Never mutates the durable log or advances `last_seq`.
   * - Broadcasts non-durable `session.updated` on both the session stream and backend stream.
   */
  advanceReadCursor(seq: number): number {
    if (!Number.isSafeInteger(seq) || seq < 0) {
      throw new TypeError(`Invalid read cursor seq: ${String(seq)}`);
    }
    const clamped = Math.min(seq, this.lastSeq);
    if (clamped <= this.readSeq) {
      return this.readSeq;
    }
    this.readSeq = clamped;
    for (const [messageId, messageSeq] of this.unreadMessageSeqs) {
      if (messageSeq <= this.readSeq) {
        this.unreadMessageSeqs.delete(messageId);
      }
    }
    const summary = this.getSummary();
    this.broadcastSessionUpdated(summary, true);
    return this.readSeq;
  }

  /** Page older durable events (`GET /sessions/:id/history?before_seq=N&limit=50`). */
  getHistory(query: HistoryQuery = {}): HistoryResponse {
    const limit = Math.max(1, Math.min(200, query.limit ?? 50));
    const beforeSeq = query.before_seq;
    const filtered = this.events.filter(
      (ev) =>
        (beforeSeq === undefined || ev.data.seq < beforeSeq) && !this.isSupersededByDelete(ev),
    );

    if (filtered.length <= limit) {
      return {
        events: filtered.map((ev) => structuredClone(ev) as DurableEventEnvelope),
        has_more: false,
      };
    }

    const start = filtered.length - limit;
    return {
      events: filtered.slice(start).map((ev) => structuredClone(ev) as DurableEventEnvelope),
      has_more: true,
    };
  }

  /** Synthesize a `session.snapshot` payload as of `last_seq` without mutating the durable log. */
  buildSnapshot(eventLimit = this.snapshotEventLimit): SessionSnapshotEvent {
    const visibleEvents = this.events.filter((ev) => !this.isSupersededByDelete(ev));
    const recentEvents =
      visibleEvents.length <= eventLimit
        ? visibleEvents
        : visibleEvents.slice(visibleEvents.length - eventLimit);

    const snapshot: SessionSnapshotEvent = {
      epoch: this.epoch,
      last_seq: this.lastSeq,
      session: this.getSummary(),
      events: recentEvents.map((ev) => structuredClone(ev) as DurableEventEnvelope),
      pending_approvals: this.getPendingApprovals(),
      open_questions: this.getOpenQuestions(),
      active_runs: this.getActiveRuns(),
      ...(this.plan !== null ? { plan: structuredClone(this.plan) } : {}),
    };
    if (this.sessionOptions !== undefined) {
      snapshot.options = this.getSessionOptions();
    }
    return snapshot;
  }

  /**
   * Reset the session's event log with a fresh random `epoch` (e.g. backup restore or log reset).
   * Clients reconnecting with the old epoch automatically receive `session.snapshot`.
   */
  resetEpoch(newEpoch = randomBase64Url(12)): string {
    this.epoch = newEpoch;
    this.lastSeq = 0;
    this.readSeq = 0;
    this.events.length = 0;
    this.createdMessageIds.clear();
    this.messageRoles.clear();
    this.deletedMessageIds.clear();
    this.unreadMessageSeqs.clear();
    this.queuedMessageIds.clear();
    this.activeRuns.clear();
    this.messagePartials.clear();
    this.toolProgress.clear();
    this.pendingApprovals.clear();
    this.openQuestions.clear();
    this.sessionError = null;
    this.plan = null;
    this.activeLiveCallStarted = null;
    this.activeLiveCallStatus = null;
    this.status = "idle";
    this.updatedAt = new Date(this.now()).toISOString();
    const summary = this.getSummary();
    this.broadcastSessionUpdated(summary, true);
    return this.epoch;
  }

  /** Determine whether a client cursor `<epoch>:<seq>` can replay without snapshot fallback. */
  canReplay(lastEventId: string | null | undefined): { ok: true; seq: number } | { ok: false } {
    if (lastEventId === null || lastEventId === undefined || lastEventId.trim() === "") {
      return { ok: false };
    }
    const parsed = parseEventId(lastEventId.trim());
    if (parsed === null) {
      return { ok: false };
    }
    if (parsed.epoch !== this.epoch) {
      return { ok: false };
    }
    if (parsed.seq > this.lastSeq) {
      return { ok: false };
    }
    if (parsed.seq === this.lastSeq) {
      return { ok: true, seq: parsed.seq };
    }
    const minRetained = this.getMinRetainedSeq();
    if (minRetained === null || parsed.seq < minRetained - 1) {
      return { ok: false };
    }
    return { ok: true, seq: parsed.seq };
  }

  /**
   * Open a resumable session SSE stream (`GET /usp/v1/sessions/:id/events`).
   *
   * Replays missed durable events or falls back to `session.snapshot`, then sends active
   * `message.partial` and latest `tool.progress` frames, then `replay.complete`, and stays
   * open for live updates and `: ping` keepalives.
   */
  openStream(lastEventId: string | null | undefined, options: StreamOpenOptions = {}): Response {
    const sseOptions: SseStreamOptions = {
      keepaliveIntervalMs: options.keepaliveIntervalMs,
      signal: options.signal,
      onClose: () => {
        this.subscribers.delete(handle);
      },
    };
    const handle = createSseStream(sseOptions);

    const replay = this.canReplay(lastEventId);
    if (replay.ok) {
      for (const envelope of this.events) {
        if (envelope.data.seq > replay.seq && !this.isSupersededByDelete(envelope)) {
          handle.send(envelope.event, envelope.data, formatEventId(this.epoch, envelope.data.seq));
        }
      }
    } else {
      const snapshot = this.buildSnapshot();
      handle.send("session.snapshot", snapshot, formatEventId(this.epoch, this.lastSeq));
    }

    for (const partial of this.messagePartials.values()) {
      handle.send("message.partial", {
        run_id: partial.run_id,
        message_id: partial.message_id,
        parts: cloneParts(partial.parts),
      });
    }

    for (const progress of this.toolProgress.values()) {
      handle.send("tool.progress", { ...progress });
    }

    if (replay.ok) {
      let hasActiveWait = false;
      for (const run of this.activeRuns.values()) {
        if (run.wait !== undefined) {
          hasActiveWait = true;
          handle.send("run.wait.updated", {
            run_id: run.run_id,
            wait: structuredClone(run.wait),
          });
        }
      }
      if (hasActiveWait || this.sessionError !== null) {
        handle.send("session.updated", this.getSummary());
      }
      if (this.plan !== null) {
        handle.send("plan.updated", structuredClone(this.plan));
      }
      if (this.sessionOptions !== undefined) {
        handle.send("session.options.updated", {
          options: this.getSessionOptions(),
        });
      }
    }

    if (this.activeLiveCallStarted !== null) {
      handle.send("live.started", { ...this.activeLiveCallStarted });
      if (this.activeLiveCallStatus !== null) {
        handle.send("live.status", { ...this.activeLiveCallStatus });
      }
    }

    handle.send("replay.complete", { last_seq: this.lastSeq });

    if (!handle.isClosed()) {
      this.subscribers.set(handle, options.deviceId ?? null);
    }

    return handle.response(options.extraHeaders);
  }

  /** Close all active session SSE subscribers belonging to a specific device. */
  closeStreamsForDevice(deviceId: string): number {
    let closed = 0;
    for (const [sub, ownerDeviceId] of Array.from(this.subscribers.entries())) {
      if (ownerDeviceId === deviceId) {
        sub.close();
        closed += 1;
      }
    }
    return closed;
  }

  /** Notify active session subscribers of permanent deletion, then close all session streams. */
  notifyDeletedAndClose(): void {
    this.broadcastLive("session.deleted", { session_id: this.id });
    this.closeAllStreams();
  }

  /** Close all active session SSE subscribers. */
  closeAllStreams(): void {
    for (const sub of Array.from(this.subscribers.keys())) {
      sub.close();
    }
  }

  private broadcastLive(event: string, data: unknown): void {
    for (const sub of this.subscribers.keys()) {
      sub.send(event, data);
    }
  }

  private broadcastSessionUpdated(summary: SessionSummary, includeSessionStream: boolean): void {
    if (includeSessionStream) {
      this.broadcastLive("session.updated", summary);
    }
    this.onSummaryChange?.(summary);
  }
}

export interface CreateSessionOptions {
  id: string;
  title: string;
  customTitle?: boolean;
  status?: SessionStatus;
  default?: boolean;
  durable?: boolean;
  archived?: boolean;
  archivedAt?: string;
  agent?: AgentIdentity;
  context?: readonly SessionContextEntry[];
  capabilities?: SessionCapabilitiesOverride;
  commands?: readonly CommandInfo[];
  sessionOptions?: readonly SessionOption[];
  epoch?: string;
  maxRetainedEvents?: number;
  snapshotEventLimit?: number;
}

export interface UspSessionHubOptions {
  now?: () => number;
  defaultMaxRetainedEvents?: number;
  defaultSnapshotEventLimit?: number;
  approvals?: ApprovalManager;
}

/**
 * Multi-session coordinator for a USP backend.
 *
 * Manages per-session `SessionEventLog` instances, `GET /sessions`, `GET /attention`,
 * the backend stream (`GET /events` with `sessions.snapshot`, `session.updated`, and
 * attention events), and integrates cleanly with `ApprovalManager`.
 */
export class UspSessionHub {
  readonly approvals: ApprovalManager;
  private readonly now: () => number;
  private readonly defaultMaxRetainedEvents?: number;
  private readonly defaultSnapshotEventLimit?: number;
  private readonly sessions = new Map<string, SessionEventLog>();
  private readonly backendSubscribers = new Map<SseStreamHandle, string | null>();

  constructor(options: UspSessionHubOptions = {}) {
    this.now = options.now ?? Date.now;
    this.defaultMaxRetainedEvents = options.defaultMaxRetainedEvents;
    this.defaultSnapshotEventLimit = options.defaultSnapshotEventLimit;
    this.approvals =
      options.approvals ??
      new ApprovalManager({
        now: this.now,
        onRequested: (approval) => {
          const session = this.sessions.get(approval.session_id);
          session?.appendDurable("approval.requested", approval);
        },
        onResolved: (resolvedEvent) => {
          const session = this.sessions.get(resolvedEvent.session_id);
          session?.appendDurable("approval.resolved", resolvedEvent);
        },
      });
  }

  createSession(options: CreateSessionOptions): SessionEventLog {
    if (this.sessions.has(options.id)) {
      throw new Error(`Session "${options.id}" already exists`);
    }
    const log = new SessionEventLog({
      id: options.id,
      title: options.title,
      customTitle: options.customTitle,
      status: options.status,
      default: options.default,
      durable: options.durable,
      archived: options.archived,
      archivedAt: options.archivedAt,
      agent: options.agent,
      context: options.context,
      capabilities: options.capabilities,
      commands: options.commands,
      sessionOptions: options.sessionOptions,
      epoch: options.epoch,
      maxRetainedEvents: options.maxRetainedEvents ?? this.defaultMaxRetainedEvents,
      snapshotEventLimit: options.snapshotEventLimit ?? this.defaultSnapshotEventLimit,
      now: this.now,
      onSummaryChange: (summary) => {
        this.broadcastBackendEvent("session.updated", summary);
      },
      onAttentionEvent: (attention) => {
        this.broadcastBackendEvent(attention.event, attention.data);
      },
    });
    this.sessions.set(options.id, log);
    this.broadcastBackendEvent("session.updated", log.getSummary());
    return log;
  }

  getSession(sessionId: string): SessionEventLog | null {
    return this.sessions.get(sessionId) ?? null;
  }

  deleteSession(sessionId: string): boolean {
    const session = this.sessions.get(sessionId);
    if (session === undefined) {
      return false;
    }
    this.sessions.delete(sessionId);
    session.notifyDeletedAndClose();
    this.broadcastBackendEvent("session.deleted", { session_id: sessionId });
    return true;
  }

  listSessions(): SessionSummary[] {
    return Array.from(this.sessions.values(), (session) => session.getSummary());
  }

  getAttention(): AttentionResponse {
    const pending_approvals: ApprovalRequest[] = [];
    const open_questions: QuestionRequest[] = [];
    for (const session of this.sessions.values()) {
      pending_approvals.push(...session.getPendingApprovals());
      open_questions.push(...session.getOpenQuestions());
    }
    return { pending_approvals, open_questions };
  }

  /** Convenience helper: create a content-bound approval via `this.approvals`. */
  async requestApproval(input: CreateApprovalInput): Promise<ApprovalRequest> {
    if (!this.sessions.has(input.session_id)) {
      throw new Error(`Unknown session "${input.session_id}"`);
    }
    return this.approvals.createApproval(input);
  }

  /** Open `GET /usp/v1/sessions/:id/events`, reading `Last-Event-ID` from a `Request` or string. */
  openSessionStream(
    sessionId: string,
    requestOrLastEventId?: Request | string | null,
    options: StreamOpenOptions = {},
  ): Response | null {
    const session = this.sessions.get(sessionId);
    if (session === undefined) {
      return null;
    }
    const lastEventId =
      requestOrLastEventId instanceof Request
        ? requestOrLastEventId.headers.get("last-event-id")
        : requestOrLastEventId;
    const signal =
      options.signal ??
      (requestOrLastEventId instanceof Request ? requestOrLastEventId.signal : undefined);
    return session.openStream(lastEventId, { ...options, signal });
  }

  /**
   * Open the backend stream (`GET /usp/v1/events`).
   *
   * Sends an immediate non-durable `sessions.snapshot`, then streams `session.updated` and
   * cross-session attention events (`approval.*`, `question.*`) with `: ping` keepalives.
   */
  openBackendStream(options: StreamOpenOptions = {}): Response {
    const handle = createSseStream({
      keepaliveIntervalMs: options.keepaliveIntervalMs,
      signal: options.signal,
      onClose: () => {
        this.backendSubscribers.delete(handle);
      },
    });

    const attention = this.getAttention();
    const snapshot: SessionsSnapshotEvent = {
      sessions: this.listSessions(),
      pending_approvals: attention.pending_approvals,
      open_questions: attention.open_questions,
    };
    handle.send("sessions.snapshot", snapshot);

    if (!handle.isClosed()) {
      this.backendSubscribers.set(handle, options.deviceId ?? null);
    }

    return handle.response(options.extraHeaders);
  }

  /** Close all backend and session SSE streams belonging to a revoked device. */
  closeStreamsForDevice(deviceId: string): number {
    let closed = 0;
    for (const [sub, ownerDeviceId] of Array.from(this.backendSubscribers.entries())) {
      if (ownerDeviceId === deviceId) {
        sub.close();
        closed += 1;
      }
    }
    for (const session of this.sessions.values()) {
      closed += session.closeStreamsForDevice(deviceId);
    }
    return closed;
  }

  /** Close all backend and session SSE subscribers. */
  closeAllStreams(): void {
    for (const sub of Array.from(this.backendSubscribers.keys())) {
      sub.close();
    }
    for (const session of this.sessions.values()) {
      session.closeAllStreams();
    }
  }

  private broadcastBackendEvent(event: string, data: unknown): void {
    for (const sub of this.backendSubscribers.keys()) {
      sub.send(event, data);
    }
  }
}
