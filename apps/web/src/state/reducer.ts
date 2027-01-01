import {
  type ActiveRun,
  type ApprovalRequest,
  type Attachment,
  type BusyMode,
  type ClientContext,
  type DurableEventEnvelope,
  formatEventId,
  type LiveCallEndReason,
  type LiveCallPhase,
  type LiveVoiceTransport,
  type MessageDisposition,
  type MessagePart,
  type MessageQueueStatus,
  type ParsedBackendStreamEvent,
  type ParsedSessionStreamEvent,
  type QuestionItemAnswer,
  type QuestionRequest,
  type SessionOption,
  type SessionOptionsChangedBy,
  type SessionPlan,
  type SessionSnapshotEvent,
  type SessionSummary,
} from "@unharness/protocol";
import { seedLocalArtifact } from "../lib/artifact-helpers";
import { base64ToBytes } from "../lib/attachment-helpers";
import { summarizeOptionsDiff } from "../lib/session-options";

export type ConnectionState = "live" | "reconnecting" | "unreachable";

/** Maximum durable events persisted per thread in IndexedDB (older events page from `/history`). */
export const MAX_PERSISTED_THREAD_EVENTS = 300;
/** High-water mark for in-memory durable events before trimming back to the recent tail at live tail. */
export const MAX_IN_MEMORY_TAIL_EVENTS = 600;

export interface DockItem {
  id: string;
  group: "needs_you" | "background" | "queued";
  title: string;
  /** Full text of a queued follow-up message, used for Edit / Steer / Stop recovery. */
  text?: string;
  sessionTitle?: string;
  /** Target ID for `POST /sessions/:id/stop` (e.g. queued `message_id` or `subagent_id`). */
  targetId?: string;
}

/** `elsewhere`: another tab is sending it, so it holds its question but is not shown. */
export type OptimisticMessageStatus = "sending" | "waiting" | "sent" | "failed" | "elsewhere";

/** The queued or sent reply that holds a question: only a failed one leaves it open to answer. */
export function findQueuedReply(thread: ThreadState | undefined, questionId: string) {
  return thread?.optimisticMessages.find(
    (message) => message.replyTo === questionId && message.status !== "failed",
  );
}

export interface OptimisticMessage {
  idempotencyKey: string;
  sessionId: string;
  text: string;
  attachmentNames?: string[];
  attachments?: Attachment[];
  mode?: BusyMode;
  replyTo?: string;
  optionIds?: string[];
  answerNote?: string;
  answers?: QuestionItemAnswer[];
  clientContext?: ClientContext;
  createdAt: string;
  status: OptimisticMessageStatus;
  /** Server-assigned `message_id` once `POST /messages` returns 202. */
  messageId?: string;
  /** Server-returned disposition once `POST /messages` returns 202. */
  disposition?: MessageDisposition;
  /** Permanent 4xx rejection reason, if any. */
  error?: string;
}

export interface LiveDraft {
  message_id: string;
  run_id: string;
  parts: MessagePart[];
}

export interface LiveToolProgress {
  tool_call_id: string;
  run_id?: string;
  text: string;
}

export interface LiveTranscriptLine {
  turnId: string;
  role: "user" | "assistant";
  text: string;
  finalized: boolean;
}

export interface LiveCallState {
  callId: string;
  deviceId: string;
  transport: LiveVoiceTransport;
  voice?: string;
  phase: LiveCallPhase;
  muted: boolean;
  queuedDelegations: number;
  activeBackgroundCount: number;
  stagedCount: number;
  /** Latest ephemeral `live.composer_pull` request from the voice model. */
  pendingComposerPull?: { pullId: string; reason?: string; seq: number } | null;
  /** Ephemeral live captions (`live.transcript`); bounded, never persisted, never enters timeline. */
  transcript: LiveTranscriptLine[];
}

export interface LiveCallEndInfo {
  callId: string;
  reason: LiveCallEndReason;
  error?: string;
  seq: number;
}

const MAX_LIVE_TRANSCRIPT_LINES = 60;
let nextLiveCallEndSeq = 1;

export interface SessionOptionsUpdateNotice {
  id: number;
  changedBy?: SessionOptionsChangedBy;
  reason?: string;
  summary: string;
}

let nextOptionsUpdateNoticeId = 1;

export interface ThreadState {
  sessionId: string;
  epoch: string | null;
  lastSeq: number;
  lastEventId: string | null;
  /** Durable events ordered by ascending `seq`, deduplicated by `(epoch, seq)`. */
  events: DurableEventEnvelope[];
  /** Live streaming drafts (`message.partial`, `text.delta`, `thinking.delta`); never persisted. */
  drafts: Record<string, LiveDraft>;
  /** Live tool progress (`tool.progress`); never persisted. */
  toolProgress: Record<string, LiveToolProgress>;
  /** Active runs in this session. */
  activeRuns: Record<string, ActiveRun>;
  /** Current non-durable agent plan (`plan.updated` / `plan.removed` / `session.snapshot.plan`). */
  plan: SessionPlan | null;
  /** Durable queue transitions (`message.updated`) keyed by `message_id`. */
  messageStatuses: Record<string, MessageQueueStatus>;
  /** Same-frame optimistic user messages reconciled via `idempotency_key` (or `message_id`). */
  optimisticMessages: OptimisticMessage[];
  /** Backend-declared session options (`session.snapshot.options` & `session.options.updated`); non-durable. */
  options?: SessionOption[];
  /** Monotonic counter bumped on authoritative option snapshots/updates for optimistic rollback safety. */
  optionsVersion?: number;
  /** Latest non-durable `session.options.updated` notification metadata for quiet notices. */
  lastOptionsUpdate?: SessionOptionsUpdateNotice;
  /** Ephemeral active Live Voice call state (`live.*`); never persisted or entered in timeline. */
  liveCall?: LiveCallState | null;
  /** Latest ephemeral `live.ended` notice for teardown/announcement. */
  lastEndedLiveCall?: LiveCallEndInfo | null;
  /** True when older durable events may exist before `events[0]?.data.seq`. */
  hasMoreHistory: boolean;
  /** True between stream open/snapshot and `replay.complete`. */
  replaying: boolean;
}

export type LiveDeltaItem =
  | { kind: "text"; run_id: string; message_id: string; delta: string }
  | { kind: "thinking"; run_id: string; message_id: string; delta: string }
  | { kind: "tool_progress"; tool_call_id: string; run_id?: string; text: string };

export interface ReducibleBackendState {
  backendId?: string;
  activeSessionId: string;
  sessionsLoaded?: boolean;
  pinnedSessionIds?: string[];
  localDraftSessions?: Record<string, unknown>;
  sessions: Record<string, SessionSummary>;
  sessionRecency?: Record<string, string>;
  threads: Record<string, ThreadState>;
  pendingApprovals: Record<string, ApprovalRequest>;
  openQuestions: Record<string, QuestionRequest>;
  dockItems: DockItem[];
}

export type StreamReducerAction =
  | {
      stream: "session";
      sessionId: string;
      event: ParsedSessionStreamEvent;
      epoch?: string | null;
    }
  | {
      stream: "backend";
      event: ParsedBackendStreamEvent;
    };

export function createEmptyThreadState(sessionId: string): ThreadState {
  return {
    sessionId,
    epoch: null,
    lastSeq: 0,
    lastEventId: null,
    events: [],
    drafts: {},
    toolProgress: {},
    activeRuns: {},
    plan: null,
    messageStatuses: {},
    optimisticMessages: [],
    hasMoreHistory: false,
    replaying: false,
  };
}

export function hasDurableMessageByKey(
  events: readonly DurableEventEnvelope[],
  idempotencyKey?: string,
  messageId?: string,
): boolean {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const env = events[i];
    if (env?.event !== "message.created") continue;
    const data = env.data;
    if (
      idempotencyKey !== undefined &&
      "idempotency_key" in data &&
      data.idempotency_key === idempotencyKey
    ) {
      return true;
    }
    if (messageId !== undefined && "message_id" in data && data.message_id === messageId) {
      return true;
    }
  }
  return false;
}

function hasDurableMessage(events: readonly DurableEventEnvelope[], messageId: string): boolean {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const env = events[i];
    if (
      env?.event === "message.created" &&
      "message_id" in env.data &&
      env.data.message_id === messageId
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Prepend older durable events loaded from `GET /usp/v1/sessions/:id/history`,
 * deduplicating by `seq` and keeping ascending `seq` order.
 */
export function prependHistoryToThread(
  thread: ThreadState,
  olderEvents: readonly DurableEventEnvelope[],
  hasMore: boolean,
): ThreadState {
  if (olderEvents.length === 0) {
    const oldestSeq = thread.events[0]?.data.seq ?? 1;
    const nextHasMore = hasMore && oldestSeq > 1;
    return thread.hasMoreHistory === nextHasMore
      ? thread
      : { ...thread, hasMoreHistory: nextHasMore };
  }

  const existingSeqs = new Set<number>();
  for (const env of thread.events) {
    existingSeqs.add(env.data.seq);
  }

  const toPrepend: DurableEventEnvelope[] = [];
  let messageStatuses = thread.messageStatuses;

  for (const env of olderEvents) {
    if (existingSeqs.has(env.data.seq)) continue;
    existingSeqs.add(env.data.seq);
    toPrepend.push(env);

    if (
      env.event === "message.updated" &&
      "message_id" in env.data &&
      typeof env.data.message_id === "string" &&
      "status" in env.data &&
      (env.data.status === "started" || env.data.status === "canceled") &&
      !(env.data.message_id in messageStatuses)
    ) {
      messageStatuses = {
        ...messageStatuses,
        [env.data.message_id]: env.data.status,
      };
    }
  }

  if (toPrepend.length === 0) {
    const oldestSeq = thread.events[0]?.data.seq ?? 1;
    const nextHasMore = hasMore && oldestSeq > 1;
    return thread.hasMoreHistory === nextHasMore
      ? thread
      : { ...thread, hasMoreHistory: nextHasMore };
  }

  const merged = [...toPrepend, ...thread.events].sort((a, b) => a.data.seq - b.data.seq);
  const oldestSeq = merged[0]?.data.seq ?? 1;

  return {
    ...thread,
    events: merged,
    messageStatuses,
    hasMoreHistory: hasMore && oldestSeq > 1,
  };
}

/**
 * Trim oldest durable events from an over-grown thread while keeping the newest `maxEvents` tail
 * and preserving `hasMoreHistory` so trimmed history remains pageable via `/history`.
 */
export function trimThreadEventsToTail(
  thread: ThreadState,
  maxEvents = MAX_PERSISTED_THREAD_EVENTS,
): ThreadState {
  if (maxEvents <= 0 || thread.events.length <= maxEvents) {
    return thread;
  }
  const trimmed = thread.events.slice(-maxEvents);
  const oldestSeq = trimmed[0]?.data.seq ?? 1;
  return {
    ...thread,
    events: trimmed,
    hasMoreHistory: thread.hasMoreHistory || oldestSeq > 1,
  };
}

/** Apply a frame's coalesced live deltas (`text.delta`, `thinking.delta`, `tool.progress`) in one pass. */
export function applyLiveDeltaBatchToThread(
  thread: ThreadState,
  deltas: readonly LiveDeltaItem[],
): ThreadState {
  if (deltas.length === 0) {
    return thread;
  }

  let drafts = thread.drafts;
  let toolProgress = thread.toolProgress;
  let changed = false;

  for (const item of deltas) {
    if (item.kind === "tool_progress") {
      const prev = toolProgress[item.tool_call_id];
      if (prev && prev.text === item.text && prev.run_id === item.run_id) {
        continue;
      }
      if (toolProgress === thread.toolProgress) {
        toolProgress = { ...thread.toolProgress };
      }
      toolProgress[item.tool_call_id] = {
        tool_call_id: item.tool_call_id,
        run_id: item.run_id,
        text: item.text,
      };
      changed = true;
      continue;
    }

    if (hasDurableMessage(thread.events, item.message_id)) {
      continue;
    }

    const prevDraft = drafts[item.message_id];
    const nextParts = appendDeltaPart(prevDraft?.parts ?? [], item.kind, item.delta);
    if (drafts === thread.drafts) {
      drafts = { ...thread.drafts };
    }
    drafts[item.message_id] = {
      message_id: item.message_id,
      run_id: item.run_id,
      parts: nextParts,
    };
    changed = true;
  }

  return changed ? { ...thread, drafts, toolProgress } : thread;
}

function appendDeltaPart(
  parts: readonly MessagePart[],
  type: "text" | "thinking",
  delta: string,
): MessagePart[] {
  const next = parts.slice();
  const last = next.at(-1);
  if (last !== undefined && last.type === type) {
    next[next.length - 1] = { type, text: last.text + delta };
    return next;
  }
  next.push({ type, text: delta });
  return next;
}

function omitKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) {
    return record;
  }
  const next = { ...record };
  delete next[key];
  return next;
}

function stripDurableFields<T extends Record<string, unknown>>(record: T): Omit<T, "seq" | "ts"> {
  const { seq: _seq, ts: _ts, ...rest } = record;
  return rest;
}

function isUnreadMessage(data: Record<string, unknown>, readSeq: number): boolean {
  return (
    (data.seq as number) > readSeq &&
    data.role !== "user" &&
    Boolean(
      (data.parts as ReadonlyArray<{ type?: string; text?: string }> | undefined)?.some(
        (p) => (p.type === "text" && Boolean(p.text?.trim())) || p.type === "artifact",
      ),
    )
  );
}

function syncSessionsFromStream(
  backend: ReducibleBackendState,
  sessionId: string,
  thread: ThreadState,
  pendingApprovals = backend.pendingApprovals,
  openQuestions = backend.openQuestions,
  durableEvent?: DurableEventEnvelope,
): Record<string, SessionSummary> {
  const existing = backend.sessions[sessionId];
  if (!existing) return backend.sessions;
  const runs = Object.values(thread.activeRuns);
  const wait = runs.find((r) => r.wait)?.wait;
  const count = (r: Record<string, { session_id: string }>) =>
    Object.values(r).filter((x) => x.session_id === sessionId).length;
  const nextEpoch = thread.epoch ?? existing.epoch;
  const sameEpoch = existing.epoch !== "" && existing.epoch === nextEpoch;
  const alreadyCounted =
    sameEpoch && durableEvent !== undefined && durableEvent.data.seq <= existing.last_seq;
  const next: SessionSummary = {
    ...existing,
    epoch: nextEpoch,
    last_seq: sameEpoch ? Math.max(existing.last_seq, thread.lastSeq) : thread.lastSeq,
    status: wait
      ? "waiting"
      : runs.length > 0
        ? "working"
        : (durableEvent?.event === "run.finished" &&
              (durableEvent.data as { status?: string }).status === "failed") ||
            existing.error ||
            (existing.status === "error" &&
              Boolean(durableEvent) &&
              durableEvent?.event !== "run.finished")
          ? "error"
          : "idle",
    pending_approvals: count(pendingApprovals),
    open_questions: count(openQuestions),
    unread_count: existing.archived
      ? 0
      : alreadyCounted
        ? existing.unread_count
        : durableEvent?.event === "message.created" &&
            isUnreadMessage(durableEvent.data, existing.read_seq)
          ? existing.unread_count + 1
          : durableEvent?.event === "message.deleted" &&
              thread.events.some(
                (ev) =>
                  ev.event === "message.created" &&
                  ev.data.message_id === durableEvent.data.message_id &&
                  isUnreadMessage(ev.data, existing.read_seq),
              )
            ? Math.max(0, existing.unread_count - 1)
            : existing.unread_count,
    updated_at: durableEvent && !alreadyCounted ? durableEvent.data.ts : existing.updated_at,
  };
  if (wait) next.wait = wait;
  else delete next.wait;
  return { ...backend.sessions, [sessionId]: next };
}

function omitByRunId<T extends { run_id?: string }>(
  record: Record<string, T>,
  runId: string,
): Record<string, T> {
  let changed = false;
  const next: Record<string, T> = {};
  for (const [key, value] of Object.entries(record)) {
    if (value.run_id === runId) {
      changed = true;
    } else {
      next[key] = value;
    }
  }
  return changed ? next : record;
}

/**
 * Apply one durable event envelope to a thread state.
 * Shared by both `session.snapshot` hydration and replayed/live durable events so
 * snapshots and replays always converge identically.
 */
export function applyDurableEventToThread(
  thread: ThreadState,
  envelope: DurableEventEnvelope,
  epoch: string | null = thread.epoch,
  backendId?: string,
): ThreadState {
  let base = thread;

  // Epoch change on a durable event resets local thread state before applying.
  if (base.epoch !== null && epoch !== null && base.epoch !== epoch) {
    base = {
      ...createEmptyThreadState(base.sessionId),
      epoch,
      replaying: base.replaying,
    };
  }

  const seq = envelope.data.seq;
  const nextEpoch = epoch ?? base.epoch;

  // Deduplicate replayed durable events within the same epoch.
  if (seq <= base.lastSeq) {
    return base;
  }

  let drafts = base.drafts;
  let toolProgress = base.toolProgress;
  let activeRuns = base.activeRuns;
  let plan = base.plan;
  let messageStatuses = base.messageStatuses;
  let optimisticMessages = base.optimisticMessages;

  switch (envelope.event) {
    case "message.created": {
      const data = envelope.data;
      const msgId =
        "message_id" in data && typeof data.message_id === "string" ? data.message_id : undefined;
      const idemKey =
        "idempotency_key" in data && typeof data.idempotency_key === "string"
          ? data.idempotency_key
          : undefined;
      if (msgId !== undefined) {
        drafts = omitKey(drafts, msgId);
      }
      if (optimisticMessages.length > 0 && (idemKey !== undefined || msgId !== undefined)) {
        const matched: OptimisticMessage[] = [];
        const filtered: OptimisticMessage[] = [];
        for (const opt of optimisticMessages) {
          const isMatch =
            (idemKey !== undefined && opt.idempotencyKey === idemKey) ||
            (msgId !== undefined && opt.messageId === msgId);
          if (isMatch) {
            matched.push(opt);
          } else {
            filtered.push(opt);
          }
        }
        if (matched.length > 0) {
          optimisticMessages = filtered;
          if (backendId !== undefined && "parts" in data && Array.isArray(data.parts)) {
            const artifactIds = data.parts
              .filter(
                (p): p is { type: "artifact"; artifact_id: string } =>
                  typeof p === "object" &&
                  p !== null &&
                  p.type === "artifact" &&
                  "artifact_id" in p &&
                  typeof p.artifact_id === "string",
              )
              .map((p) => p.artifact_id);
            const localAttachments = matched.flatMap((opt) => opt.attachments ?? []);
            if (artifactIds.length > 0 && localAttachments.length > 0) {
              const titleByArtifactId = new Map<string, string>();
              for (const ev of base.events) {
                if (
                  ev.event === "artifact.created" &&
                  "artifact_id" in ev.data &&
                  typeof ev.data.artifact_id === "string" &&
                  "title" in ev.data &&
                  typeof ev.data.title === "string"
                ) {
                  titleByArtifactId.set(ev.data.artifact_id, ev.data.title);
                }
              }
              const used = new Set<number>();
              for (let idx = 0; idx < artifactIds.length; idx += 1) {
                const artifactId = artifactIds[idx];
                if (!artifactId) continue;
                const expectedTitle = titleByArtifactId.get(artifactId);
                let attIdx = -1;
                if (expectedTitle !== undefined) {
                  attIdx = localAttachments.findIndex(
                    (att, i) => !used.has(i) && att.name === expectedTitle,
                  );
                }
                if (attIdx === -1 && idx < localAttachments.length && !used.has(idx)) {
                  attIdx = idx;
                }
                if (attIdx === -1) continue;
                used.add(attIdx);
                const att = localAttachments[attIdx];
                if (!att) continue;
                try {
                  const bytes = base64ToBytes(att.data);
                  seedLocalArtifact(backendId, artifactId, bytes, att.mime_type);
                } catch {
                  // Ignore malformed base64; viewer will fall back to network fetch.
                }
              }
            }
          }
        }
      }
      break;
    }
    case "message.updated": {
      const data = envelope.data;
      if (
        "message_id" in data &&
        typeof data.message_id === "string" &&
        "status" in data &&
        (data.status === "started" || data.status === "canceled")
      ) {
        messageStatuses = {
          ...messageStatuses,
          [data.message_id]: data.status,
        };
      }
      break;
    }
    case "message.deleted": {
      const data = envelope.data;
      const msgId =
        "message_id" in data && typeof data.message_id === "string" ? data.message_id : undefined;
      if (msgId !== undefined) {
        drafts = omitKey(drafts, msgId);
        messageStatuses = omitKey(messageStatuses, msgId);
        if (optimisticMessages.length > 0) {
          const filtered = optimisticMessages.filter((opt) => opt.messageId !== msgId);
          if (filtered.length !== optimisticMessages.length) {
            optimisticMessages = filtered;
          }
        }
      }
      break;
    }
    case "run.started": {
      const data = envelope.data;
      if (
        "run_id" in data &&
        typeof data.run_id === "string" &&
        "trigger" in data &&
        (data.trigger === "user" || data.trigger === "schedule" || data.trigger === "event")
      ) {
        activeRuns = {
          ...activeRuns,
          [data.run_id]: {
            run_id: data.run_id,
            trigger: data.trigger,
            ...("model" in data && typeof data.model === "string" ? { model: data.model } : {}),
            started_at: data.ts,
          },
        };
      }
      break;
    }
    case "run.finished": {
      const data = envelope.data;
      if ("run_id" in data && typeof data.run_id === "string") {
        activeRuns = omitKey(activeRuns, data.run_id);
        drafts = omitByRunId(drafts, data.run_id);
        toolProgress = omitByRunId(toolProgress, data.run_id);
        if (plan !== null && plan.run_id !== undefined && plan.run_id === data.run_id) {
          plan = null;
        }
      }
      break;
    }
    case "tool.completed": {
      const data = envelope.data;
      if ("tool_call_id" in data && typeof data.tool_call_id === "string") {
        toolProgress = omitKey(toolProgress, data.tool_call_id);
      }
      break;
    }
    default:
      break;
  }

  return {
    ...base,
    epoch: nextEpoch,
    lastSeq: seq,
    lastEventId: nextEpoch !== null ? formatEventId(nextEpoch, seq) : base.lastEventId,
    events: [...base.events, envelope],
    drafts,
    toolProgress,
    activeRuns,
    plan,
    messageStatuses,
    optimisticMessages,
  };
}

/**
 * Derive ordered dock items from backend attention state and the active thread:
 * 1. Needs You (pending approvals + open questions across all sessions)
 * 2. Background work (running subagents in active session)
 * 3. Queued follow-ups (queued messages not yet started or canceled in active session)
 */
export function deriveDockItems(state: ReducibleBackendState): DockItem[] {
  const items: DockItem[] = [];
  const activeId = state.activeSessionId;

  for (const approval of Object.values(state.pendingApprovals)) {
    const sessionTitle =
      approval.session_id !== activeId
        ? (state.sessions[approval.session_id]?.title ?? approval.session_id)
        : undefined;
    items.push({
      id: `approval:${approval.approval_id}`,
      group: "needs_you",
      title: approval.title,
      sessionTitle,
    });
  }

  for (const question of Object.values(state.openQuestions)) {
    const sessionTitle =
      question.session_id !== activeId
        ? (state.sessions[question.session_id]?.title ?? question.session_id)
        : undefined;
    items.push({
      id: `question:${question.question_id}`,
      group: "needs_you",
      title: question.prompt,
      sessionTitle,
    });
  }

  const activeThread = state.threads[activeId];
  if (activeThread) {
    const runningSubagents = new Map<string, string>();
    const queuedMessages: Array<{ id: string; title: string; text: string }> = [];
    const deletedMessageIds = new Set<string>();
    for (const env of activeThread.events) {
      if (env.event === "message.deleted" && "message_id" in env.data) {
        deletedMessageIds.add(String(env.data.message_id));
      }
    }

    for (const env of activeThread.events) {
      if (env.event === "subagent.started" && "subagent_id" in env.data) {
        runningSubagents.set(
          String(env.data.subagent_id),
          "label" in env.data ? String(env.data.label) : String(env.data.subagent_id),
        );
      } else if (env.event === "subagent.completed" && "subagent_id" in env.data) {
        runningSubagents.delete(String(env.data.subagent_id));
      } else if (
        env.event === "message.created" &&
        "message_id" in env.data &&
        "disposition" in env.data &&
        env.data.disposition === "queued"
      ) {
        const msgId = String(env.data.message_id);
        const status = activeThread.messageStatuses[msgId];
        if (!deletedMessageIds.has(msgId) && status !== "started" && status !== "canceled") {
          const textParts =
            "parts" in env.data && Array.isArray(env.data.parts)
              ? env.data.parts
                  .filter(
                    (p): p is { type: "text"; text: string } =>
                      typeof p === "object" && p !== null && p.type === "text" && "text" in p,
                  )
                  .map((p) => p.text)
              : [];
          const fullText = textParts.join("\n").trim();
          queuedMessages.push({
            id: msgId,
            title: fullText || "Queued follow-up",
            text: fullText,
          });
        }
      }
    }

    for (const [subagentId, label] of runningSubagents) {
      items.push({
        id: `subagent:${subagentId}`,
        group: "background",
        title: label,
        targetId: subagentId,
      });
    }

    for (const msg of queuedMessages) {
      items.push({
        id: `queued:${msg.id}`,
        group: "queued",
        title: msg.title,
        text: msg.text,
        targetId: msg.id,
      });
    }
  }

  return items;
}

function omitBySessionId<T extends { session_id: string }>(
  record: Record<string, T>,
  sessionId: string,
): Record<string, T> {
  let changed = false;
  const next: Record<string, T> = {};
  for (const [k, v] of Object.entries(record)) {
    if (v.session_id === sessionId) {
      changed = true;
    } else {
      next[k] = v;
    }
  }
  return changed ? next : record;
}

function selectActiveSessionId(
  currentActiveId: string,
  sessions: Record<string, SessionSummary>,
  localDraftSessions?: Record<string, unknown>,
): string {
  if (currentActiveId in sessions) {
    return currentActiveId;
  }
  if (localDraftSessions && currentActiveId in localDraftSessions) {
    return currentActiveId;
  }
  const all = Object.values(sessions);
  const defaultSession = all.find((s) => s.default === true && !s.archived);
  if (defaultSession) {
    return defaultSession.id;
  }
  const firstActive = all.find((s) => !s.archived);
  if (firstActive) {
    return firstActive.id;
  }
  return all[0]?.id ?? currentActiveId;
}

function applySessionDeleted<T extends ReducibleBackendState>(backend: T, deletedId: string): T {
  if (!(deletedId in backend.sessions) && !(deletedId in backend.threads)) {
    return backend;
  }
  const sessions = omitKey(backend.sessions, deletedId);
  const threads = omitKey(backend.threads, deletedId);
  const sessionRecency = omitKey(backend.sessionRecency ?? {}, deletedId);
  const pendingApprovals = omitBySessionId(backend.pendingApprovals, deletedId);
  const openQuestions = omitBySessionId(backend.openQuestions, deletedId);
  const activeSessionId = selectActiveSessionId(
    backend.activeSessionId === deletedId ? "" : backend.activeSessionId,
    sessions,
    backend.localDraftSessions,
  );
  const nextState: T = {
    ...backend,
    activeSessionId,
    sessions,
    threads,
    sessionRecency,
    pendingApprovals,
    openQuestions,
    ...(backend.pinnedSessionIds
      ? { pinnedSessionIds: backend.pinnedSessionIds.filter((id) => id !== deletedId) }
      : {}),
  };
  return {
    ...nextState,
    dockItems: deriveDockItems(nextState),
  };
}

function applySessionSnapshot<T extends ReducibleBackendState>(
  backend: T,
  sessionId: string,
  snapshot: SessionSnapshotEvent,
): T {
  const existing = backend.threads[sessionId] ?? createEmptyThreadState(sessionId);
  const epochChanged = existing.epoch !== null && existing.epoch !== snapshot.epoch;
  const firstSnapSeq = snapshot.events[0]?.data.seq;
  const hasRetentionGap =
    !epochChanged &&
    existing.lastSeq > 0 &&
    firstSnapSeq !== undefined &&
    firstSnapSeq > existing.lastSeq + 1;

  let nextThread: ThreadState =
    epochChanged || hasRetentionGap
      ? {
          ...createEmptyThreadState(sessionId),
          epoch: snapshot.epoch,
          optimisticMessages: existing.optimisticMessages,
          replaying: true,
        }
      : {
          ...existing,
          epoch: snapshot.epoch,
          drafts: {},
          toolProgress: {},
          liveCall: null,
          replaying: true,
        };

  for (const envelope of snapshot.events) {
    nextThread = applyDurableEventToThread(nextThread, envelope, snapshot.epoch, backend.backendId);
  }

  const authoritativeLastSeq = Math.max(nextThread.lastSeq, snapshot.last_seq);
  const activeRuns: Record<string, ActiveRun> = {};
  for (const run of snapshot.active_runs) {
    activeRuns[run.run_id] = run;
  }

  nextThread = {
    ...nextThread,
    epoch: snapshot.epoch,
    lastSeq: authoritativeLastSeq,
    lastEventId: formatEventId(snapshot.epoch, authoritativeLastSeq),
    activeRuns,
    plan: snapshot.plan ?? null,
    options: snapshot.options !== undefined ? snapshot.options.slice() : existing.options,
    optionsVersion:
      snapshot.options !== undefined ? (existing.optionsVersion ?? 0) + 1 : existing.optionsVersion,
    hasMoreHistory: (nextThread.events[0]?.data.seq ?? 1) > 1,
  };

  // Reconcile pending approvals and open questions for this session.
  const pendingApprovals: Record<string, ApprovalRequest> = {};
  for (const [id, appr] of Object.entries(backend.pendingApprovals)) {
    if (appr.session_id !== sessionId) {
      pendingApprovals[id] = appr;
    }
  }
  for (const appr of snapshot.pending_approvals) {
    pendingApprovals[appr.approval_id] = appr;
  }

  const openQuestions: Record<string, QuestionRequest> = {};
  for (const [id, q] of Object.entries(backend.openQuestions)) {
    if (q.session_id !== sessionId) {
      openQuestions[id] = q;
    }
  }
  for (const q of snapshot.open_questions) {
    openQuestions[q.question_id] = q;
  }

  const nextSessions = {
    ...backend.sessions,
    [sessionId]: snapshot.session,
  };

  const nextState: T = {
    ...backend,
    sessions: nextSessions,
    threads: {
      ...backend.threads,
      [sessionId]: nextThread,
    },
    pendingApprovals,
    openQuestions,
  };
  return {
    ...nextState,
    dockItems: deriveDockItems(nextState),
  };
}

function applySessionStreamEvent<T extends ReducibleBackendState>(
  backend: T,
  sessionId: string,
  event: ParsedSessionStreamEvent,
  epoch?: string | null,
): T {
  if (!event.known) {
    return backend;
  }

  if (event.durable) {
    const existing = backend.threads[sessionId] ?? createEmptyThreadState(sessionId);
    const nextThread = applyDurableEventToThread(
      existing,
      { event: event.event, data: event.data } as DurableEventEnvelope,
      epoch ?? existing.epoch,
      backend.backendId,
    );

    // Deduplicated no-op.
    if (nextThread === existing) {
      return backend;
    }

    let pendingApprovals = backend.pendingApprovals;
    let openQuestions = backend.openQuestions;

    if (event.event === "approval.requested") {
      pendingApprovals = {
        ...pendingApprovals,
        [event.data.approval_id]: stripDurableFields(event.data) as ApprovalRequest,
      };
    } else if (event.event === "approval.resolved") {
      pendingApprovals = omitKey(pendingApprovals, event.data.approval_id);
    } else if (event.event === "question.requested") {
      openQuestions = {
        ...openQuestions,
        [event.data.question_id]: stripDurableFields(event.data) as QuestionRequest,
      };
    } else if (event.event === "question.resolved") {
      openQuestions = omitKey(openQuestions, event.data.question_id);
    }

    const nextState: T = {
      ...backend,
      sessions: syncSessionsFromStream(
        backend,
        sessionId,
        nextThread,
        pendingApprovals,
        openQuestions,
        { event: event.event, data: event.data } as DurableEventEnvelope,
      ),
      threads: {
        ...backend.threads,
        [sessionId]: nextThread,
      },
      pendingApprovals,
      openQuestions,
    };
    return {
      ...nextState,
      dockItems: deriveDockItems(nextState),
    };
  }

  switch (event.event) {
    case "session.snapshot":
      return applySessionSnapshot(backend, sessionId, event.data);

    case "session.updated": {
      const nextSessions = {
        ...backend.sessions,
        [event.data.id]: event.data,
      };
      const prevRecency = backend.sessionRecency ?? {};
      const nextRecency =
        event.data.id in prevRecency
          ? prevRecency
          : { ...prevRecency, [event.data.id]: event.data.updated_at };
      const nextState: T = {
        ...backend,
        sessions: nextSessions,
        sessionRecency: nextRecency,
      };
      return {
        ...nextState,
        dockItems: deriveDockItems(nextState),
      };
    }

    case "session.deleted":
      return applySessionDeleted(backend, event.data.session_id);

    case "replay.complete": {
      const existing = backend.threads[sessionId] ?? createEmptyThreadState(sessionId);
      if (!existing.replaying) {
        return backend;
      }
      return {
        ...backend,
        threads: {
          ...backend.threads,
          [sessionId]: {
            ...existing,
            replaying: false,
          },
        },
      };
    }

    case "message.partial": {
      const existing = backend.threads[sessionId] ?? createEmptyThreadState(sessionId);
      if (hasDurableMessage(existing.events, event.data.message_id)) {
        return backend;
      }
      const draft: LiveDraft = {
        message_id: event.data.message_id,
        run_id: event.data.run_id,
        parts: event.data.parts.slice(),
      };
      return {
        ...backend,
        threads: {
          ...backend.threads,
          [sessionId]: {
            ...existing,
            drafts: {
              ...existing.drafts,
              [draft.message_id]: draft,
            },
          },
        },
      };
    }

    case "text.delta": {
      const existing = backend.threads[sessionId] ?? createEmptyThreadState(sessionId);
      if (hasDurableMessage(existing.events, event.data.message_id)) {
        return backend;
      }
      const prevDraft = existing.drafts[event.data.message_id];
      const draft: LiveDraft = {
        message_id: event.data.message_id,
        run_id: event.data.run_id,
        parts: appendDeltaPart(prevDraft?.parts ?? [], "text", event.data.delta),
      };
      return {
        ...backend,
        threads: {
          ...backend.threads,
          [sessionId]: {
            ...existing,
            drafts: {
              ...existing.drafts,
              [draft.message_id]: draft,
            },
          },
        },
      };
    }

    case "thinking.delta": {
      const existing = backend.threads[sessionId] ?? createEmptyThreadState(sessionId);
      if (hasDurableMessage(existing.events, event.data.message_id)) {
        return backend;
      }
      const prevDraft = existing.drafts[event.data.message_id];
      const draft: LiveDraft = {
        message_id: event.data.message_id,
        run_id: event.data.run_id,
        parts: appendDeltaPart(prevDraft?.parts ?? [], "thinking", event.data.delta),
      };
      return {
        ...backend,
        threads: {
          ...backend.threads,
          [sessionId]: {
            ...existing,
            drafts: {
              ...existing.drafts,
              [draft.message_id]: draft,
            },
          },
        },
      };
    }

    case "tool.progress": {
      const existing = backend.threads[sessionId] ?? createEmptyThreadState(sessionId);
      const progress: LiveToolProgress = {
        tool_call_id: event.data.tool_call_id,
        run_id: event.data.run_id,
        text: event.data.text,
      };
      return {
        ...backend,
        threads: {
          ...backend.threads,
          [sessionId]: {
            ...existing,
            toolProgress: {
              ...existing.toolProgress,
              [progress.tool_call_id]: progress,
            },
          },
        },
      };
    }

    case "run.wait.updated": {
      const existing = backend.threads[sessionId] ?? createEmptyThreadState(sessionId);
      const { run_id, wait } = event.data;
      const existingRun = existing.activeRuns[run_id];
      let nextActiveRuns: Record<string, ActiveRun>;
      if (wait !== null) {
        nextActiveRuns = {
          ...existing.activeRuns,
          [run_id]: existingRun
            ? { ...existingRun, wait }
            : {
                run_id,
                trigger: "user",
                started_at: new Date().toISOString(),
                wait,
              },
        };
      } else if (existingRun && existingRun.wait !== undefined) {
        const { wait: _cleared, ...restRun } = existingRun;
        nextActiveRuns = {
          ...existing.activeRuns,
          [run_id]: restRun,
        };
      } else {
        return backend;
      }
      const nextThread: ThreadState = {
        ...existing,
        activeRuns: nextActiveRuns,
      };
      return {
        ...backend,
        sessions: syncSessionsFromStream(backend, sessionId, nextThread),
        threads: {
          ...backend.threads,
          [sessionId]: nextThread,
        },
      };
    }

    case "plan.updated": {
      const existing = backend.threads[sessionId] ?? createEmptyThreadState(sessionId);
      return {
        ...backend,
        threads: {
          ...backend.threads,
          [sessionId]: {
            ...existing,
            plan: event.data,
          },
        },
      };
    }

    case "plan.removed": {
      const existing = backend.threads[sessionId];
      if (!existing || existing.plan === null) {
        return backend;
      }
      const { plan_id, run_id } = event.data;
      if (plan_id !== undefined && existing.plan.plan_id !== plan_id) {
        return backend;
      }
      if (run_id !== undefined && existing.plan.run_id !== run_id) {
        return backend;
      }
      return {
        ...backend,
        threads: {
          ...backend.threads,
          [sessionId]: {
            ...existing,
            plan: null,
          },
        },
      };
    }

    case "session.options.updated": {
      const existing = backend.threads[sessionId] ?? createEmptyThreadState(sessionId);
      const nextOptions = event.data.options.slice();
      const diff = summarizeOptionsDiff(existing.options, nextOptions);
      const shouldRecordNotice =
        event.data.changed_by === "backend" ||
        event.data.reason !== undefined ||
        (event.data.changed_by === "user" && diff !== null);
      const lastOptionsUpdate = shouldRecordNotice
        ? {
            id: nextOptionsUpdateNoticeId++,
            changedBy: event.data.changed_by,
            reason: event.data.reason,
            summary: event.data.reason ?? diff ?? "Options updated",
          }
        : existing.lastOptionsUpdate;

      return {
        ...backend,
        threads: {
          ...backend.threads,
          [sessionId]: {
            ...existing,
            options: nextOptions,
            optionsVersion: (existing.optionsVersion ?? 0) + 1,
            lastOptionsUpdate,
          },
        },
      };
    }

    case "live.started": {
      const existing = backend.threads[sessionId] ?? createEmptyThreadState(sessionId);
      const liveCall: LiveCallState = {
        callId: event.data.call_id,
        deviceId: event.data.device_id,
        transport: event.data.transport,
        voice: event.data.voice,
        phase: "connecting",
        muted: false,
        queuedDelegations: 0,
        activeBackgroundCount: 0,
        stagedCount: 0,
        pendingComposerPull: null,
        transcript: [],
      };
      return {
        ...backend,
        threads: {
          ...backend.threads,
          [sessionId]: {
            ...existing,
            liveCall,
          },
        },
      };
    }

    case "live.status": {
      const existing = backend.threads[sessionId];
      if (!existing?.liveCall || existing.liveCall.callId !== event.data.call_id) {
        return backend;
      }
      return {
        ...backend,
        threads: {
          ...backend.threads,
          [sessionId]: {
            ...existing,
            liveCall: {
              ...existing.liveCall,
              phase: event.data.phase,
              queuedDelegations: event.data.queued_delegations,
              activeBackgroundCount: event.data.active_background_count,
              muted: event.data.muted ?? existing.liveCall.muted,
              stagedCount: event.data.staged_count ?? existing.liveCall.stagedCount,
            },
          },
        },
      };
    }

    case "live.composer_pull": {
      const existing = backend.threads[sessionId];
      if (!existing?.liveCall || existing.liveCall.callId !== event.data.call_id) {
        return backend;
      }
      const nextSeq = (existing.liveCall.pendingComposerPull?.seq ?? 0) + 1;
      return {
        ...backend,
        threads: {
          ...backend.threads,
          [sessionId]: {
            ...existing,
            liveCall: {
              ...existing.liveCall,
              pendingComposerPull: {
                pullId: event.data.pull_id,
                reason: event.data.reason,
                seq: nextSeq,
              },
            },
          },
        },
      };
    }

    case "live.transcript": {
      const existing = backend.threads[sessionId];
      if (!existing?.liveCall || existing.liveCall.callId !== event.data.call_id) {
        return backend;
      }
      const prevLines = existing.liveCall.transcript;
      const idx = prevLines.findIndex(
        (line) => line.turnId === event.data.turn_id && line.role === event.data.role,
      );
      const nextLine: LiveTranscriptLine = {
        turnId: event.data.turn_id,
        role: event.data.role,
        text: event.data.text,
        finalized: event.data.finalized,
      };
      let nextLines: LiveTranscriptLine[];
      if (idx >= 0) {
        nextLines = prevLines.slice();
        nextLines[idx] = nextLine;
      } else {
        nextLines = [...prevLines, nextLine];
        if (nextLines.length > MAX_LIVE_TRANSCRIPT_LINES) {
          nextLines = nextLines.slice(nextLines.length - MAX_LIVE_TRANSCRIPT_LINES);
        }
      }
      return {
        ...backend,
        threads: {
          ...backend.threads,
          [sessionId]: {
            ...existing,
            liveCall: {
              ...existing.liveCall,
              transcript: nextLines,
            },
          },
        },
      };
    }

    case "live.ended": {
      const existing = backend.threads[sessionId] ?? createEmptyThreadState(sessionId);
      const matchesActive = existing.liveCall?.callId === event.data.call_id;
      const endInfo: LiveCallEndInfo = {
        callId: event.data.call_id,
        reason: event.data.reason,
        error: event.data.error,
        seq: nextLiveCallEndSeq++,
      };
      return {
        ...backend,
        threads: {
          ...backend.threads,
          [sessionId]: {
            ...existing,
            liveCall: matchesActive ? null : existing.liveCall,
            lastEndedLiveCall: endInfo,
          },
        },
      };
    }
  }
}

function applyBackendStreamEvent<T extends ReducibleBackendState>(
  backend: T,
  event: ParsedBackendStreamEvent,
): T {
  if (!event.known) {
    return backend;
  }

  switch (event.event) {
    case "sessions.snapshot": {
      const sessions: Record<string, SessionSummary> = {};
      const prevRecency = backend.sessionRecency ?? {};
      const nextRecency: Record<string, string> = {};
      for (const s of event.data.sessions) {
        sessions[s.id] = s;
        // Preserve initial recency rank so rows never jump when runs start or stop (`docs/design.md` §2).
        nextRecency[s.id] = prevRecency[s.id] ?? s.updated_at;
      }
      const pendingApprovals: Record<string, ApprovalRequest> = {};
      for (const appr of event.data.pending_approvals) {
        pendingApprovals[appr.approval_id] = appr;
      }
      const openQuestions: Record<string, QuestionRequest> = {};
      for (const q of event.data.open_questions) {
        openQuestions[q.question_id] = q;
      }
      const activeSessionId = selectActiveSessionId(
        backend.activeSessionId,
        sessions,
        backend.localDraftSessions,
      );
      const nextState: T = {
        ...backend,
        activeSessionId,
        sessionsLoaded: true,
        sessions,
        sessionRecency: nextRecency,
        pendingApprovals,
        openQuestions,
      };
      return {
        ...nextState,
        dockItems: deriveDockItems(nextState),
      };
    }

    case "session.updated": {
      const sessions = {
        ...backend.sessions,
        [event.data.id]: event.data,
      };
      const prevRecency = backend.sessionRecency ?? {};
      const nextRecency =
        event.data.id in prevRecency
          ? prevRecency
          : { ...prevRecency, [event.data.id]: event.data.updated_at };
      const activeSessionId = selectActiveSessionId(
        backend.activeSessionId,
        sessions,
        backend.localDraftSessions,
      );
      const nextState: T = {
        ...backend,
        activeSessionId,
        sessions,
        sessionRecency: nextRecency,
      };
      return {
        ...nextState,
        dockItems: deriveDockItems(nextState),
      };
    }

    case "session.deleted":
      return applySessionDeleted(backend, event.data.session_id);

    case "approval.requested": {
      const nextState: T = {
        ...backend,
        pendingApprovals: {
          ...backend.pendingApprovals,
          [event.data.approval_id]: stripDurableFields(event.data) as ApprovalRequest,
        },
      };
      return {
        ...nextState,
        dockItems: deriveDockItems(nextState),
      };
    }

    case "approval.resolved": {
      const nextState: T = {
        ...backend,
        pendingApprovals: omitKey(backend.pendingApprovals, event.data.approval_id),
      };
      return {
        ...nextState,
        dockItems: deriveDockItems(nextState),
      };
    }

    case "question.requested": {
      const nextState: T = {
        ...backend,
        openQuestions: {
          ...backend.openQuestions,
          [event.data.question_id]: stripDurableFields(event.data) as QuestionRequest,
        },
      };
      return {
        ...nextState,
        dockItems: deriveDockItems(nextState),
      };
    }

    case "question.resolved": {
      const nextState: T = {
        ...backend,
        openQuestions: omitKey(backend.openQuestions, event.data.question_id),
      };
      return {
        ...nextState,
        dockItems: deriveDockItems(nextState),
      };
    }
  }
}

/**
 * Single pure reducer for all USP session-stream and backend-stream events,
 * snapshots, durable replays, and live drafts.
 */
export function reduceBackendEvent<T extends ReducibleBackendState>(
  backend: T,
  action: StreamReducerAction,
): T {
  if (action.stream === "session") {
    return applySessionStreamEvent(backend, action.sessionId, action.event, action.epoch);
  }
  return applyBackendStreamEvent(backend, action.event);
}
