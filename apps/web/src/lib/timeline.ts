import {
  type ApprovalRequest,
  type ApprovalResolutionEventStatus,
  type ArtifactCreatedEvent,
  type ArtifactDraft,
  type ArtifactKind,
  type DurableEventEnvelope,
  isDurableEventType,
  type KnownDurableEventEnvelope,
  type MessagePart,
  type MessageQueueStatus,
  type MessageResolutionState,
  type QuestionItemAnswer,
  type QuestionRequest,
  type QuestionResolutionStatus,
  type RunFinishedStatus,
  type RunUsage,
  type ToolCompletedStatus,
} from "@unharness/protocol";
import type { LiveDraft, LiveToolProgress } from "../state/reducer";
import { formatProgressPreviewLine } from "./activity-preview";

export type ActivityStepKind = "thinking" | "tool" | "subagent";
export type ActivityStepStatus = "running" | "ok" | "error" | "denied" | "canceled";

export interface ActivityStep {
  id: string;
  kind: ActivityStepKind;
  label: string;
  status: ActivityStepStatus;
  subagentId?: string;
  startedAt?: string;
  completedAt?: string;
  detail?: {
    name?: string;
    argsPreview?: string;
    progress?: string;
    summary?: string;
    thinkingText?: string;
    tier?: "fast" | "deep";
    model?: string;
    artifactId?: string;
    approvalId?: string;
  };
}

export interface ActivityRow {
  kind: "activity";
  key: string;
  startSeq: number;
  endSeq: number;
  steps: ActivityStep[];
  active: boolean;
  summary: string;
  live?: boolean;
}

export interface ArtifactRef {
  artifactId: string;
  title: string;
  kind: ArtifactKind;
  mimeType: string;
  byteSize: number;
  inlinePreview?: string;
  draft?: ArtifactDraft;
}

export interface RunTelemetry {
  runId: string;
  status: RunFinishedStatus;
  finishedAt?: string;
  usage?: RunUsage;
  diffArtifacts: ArtifactRef[];
}

export interface MessageRow {
  kind: "message";
  key: string;
  messageId: string;
  idempotencyKey?: string;
  startSeq: number;
  endSeq: number;
  role: "user" | "assistant" | "system";
  origin: "user" | "schedule" | "proactive";
  channel?: string;
  disposition?: "started" | "steered" | "queued" | "handled";
  queueStatus?: MessageQueueStatus;
  optionIds?: readonly string[];
  answers?: readonly QuestionItemAnswer[];
  timestamp?: string;
  text: string;
  artifactRefs: ArtifactRef[];
  live?: boolean;
  feedback?: { rating: "up" | "down"; note?: string; updatedAt?: string };
  resolution?: { state: MessageResolutionState; snoozeUntil?: string; updatedAt?: string };
  runTelemetry?: RunTelemetry;
}

export interface MarkerRow {
  kind: "marker";
  key: string;
  startSeq: number;
  endSeq: number;
  markerKind: "context_reset" | "context_compacted";
  label: string;
  timestamp?: string;
}

export interface ApprovalToolOutcome {
  toolCallId: string;
  status: ToolCompletedStatus;
  summary?: string;
  artifactId?: string;
}

export interface ApprovalRow {
  kind: "approval";
  key: string;
  startSeq: number;
  endSeq: number;
  timestamp?: string;
  approval: ApprovalRequest;
  resolution?: {
    status: ApprovalResolutionEventStatus;
    optionId?: string;
    optionLabel?: string;
    optionKind?: string;
    resolvedBy?: string;
    resolvedAt: string;
  };
  toolOutcome?: ApprovalToolOutcome;
}

export interface QuestionRow {
  kind: "question";
  key: string;
  startSeq: number;
  endSeq: number;
  timestamp?: string;
  question: QuestionRequest;
  resolution?: {
    status: QuestionResolutionStatus;
    answerMessageId?: string;
    optionIds?: readonly string[];
    answers?: readonly QuestionItemAnswer[];
    resolvedBy?: string;
  };
}

export type TimelineRow = ActivityRow | MessageRow | MarkerRow | ApprovalRow | QuestionRow;

/** Return the representative ISO timestamp for a timeline row, if available. */
export function getRowTimestamp(row: TimelineRow): string | undefined {
  switch (row.kind) {
    case "message":
    case "marker":
    case "approval":
    case "question":
      return row.timestamp;
    case "activity":
      return row.steps[0]?.startedAt ?? row.steps[0]?.completedAt;
  }
}

function isKnownDurableEnvelope(env: DurableEventEnvelope): env is KnownDurableEventEnvelope {
  return isDurableEventType(env.event);
}

export function formatDurationMs(durationMs: number): string | null {
  if (!Number.isFinite(durationMs) || durationMs < 1000) {
    return null;
  }
  const totalSeconds = Math.round(durationMs / 1000);
  if (totalSeconds < 60) {
    return `${totalSeconds}s`;
  }
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
}

function computeActivityDuration(steps: readonly ActivityStep[]): string | null {
  let minStart = Number.POSITIVE_INFINITY;
  let maxEnd = Number.NEGATIVE_INFINITY;

  for (const step of steps) {
    if (step.startedAt) {
      const t = Date.parse(step.startedAt);
      if (Number.isFinite(t)) {
        if (t < minStart) minStart = t;
        if (t > maxEnd) maxEnd = t;
      }
    }
    if (step.completedAt) {
      const t = Date.parse(step.completedAt);
      if (Number.isFinite(t)) {
        if (t < minStart) minStart = t;
        if (t > maxEnd) maxEnd = t;
      }
    }
  }

  if (!Number.isFinite(minStart) || !Number.isFinite(maxEnd) || maxEnd <= minStart) {
    return null;
  }
  return formatDurationMs(maxEnd - minStart);
}

/**
 * Format one quiet collapsed activity line (`docs/design.md` §3):
 * e.g. `Calendar, Mail · 42s · 6 steps` or while active, the current running step.
 */
export function formatActivitySummary(steps: readonly ActivityStep[], active: boolean): string {
  const stepCount = steps.length;
  const stepLabel = stepCount === 1 ? "1 step" : `${stepCount} steps`;

  if (active) {
    const running = [...steps].reverse().find((s) => s.status === "running") ?? steps.at(-1);
    if (running) {
      const progressPreview = running.detail?.progress
        ? formatProgressPreviewLine(running.detail.progress)
        : "";
      const currentText = progressPreview ? `${running.label} · ${progressPreview}` : running.label;
      return stepCount > 1 ? `${currentText} · ${stepLabel}` : currentText;
    }
  }

  const touched: string[] = [];
  const seen = new Set<string>();
  for (const step of steps) {
    const clean = step.label.trim();
    if (clean.length === 0) continue;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      touched.push(clean);
      if (touched.length >= 3) break;
    }
  }

  const parts: string[] = [];
  if (touched.length > 0) {
    parts.push(touched.join(", "));
  }
  const duration = computeActivityDuration(steps);
  if (duration) {
    parts.push(duration);
  }
  if (stepCount > 1 || parts.length === 0) {
    parts.push(stepLabel);
  }
  return parts.join(" · ");
}

function extractTextFromParts(parts: readonly MessagePart[]): string {
  const chunks: string[] = [];
  for (const part of parts) {
    if (part.type === "text" && typeof part.text === "string" && part.text.length > 0) {
      chunks.push(part.text);
    }
  }
  return chunks.join("\n\n");
}

function extractThinkingFromParts(parts: readonly MessagePart[]): string[] {
  const chunks: string[] = [];
  for (const part of parts) {
    if (part.type === "thinking" && typeof part.text === "string" && part.text.trim().length > 0) {
      chunks.push(part.text);
    }
  }
  return chunks;
}

function extractArtifactIdsFromParts(parts: readonly MessagePart[]): string[] {
  const ids: string[] = [];
  for (const part of parts) {
    if (part.type === "artifact" && typeof part.artifact_id === "string") {
      ids.push(part.artifact_id);
    }
  }
  return ids;
}

interface PendingActivityBuilder {
  startSeq: number;
  endSeq: number;
  steps: ActivityStep[];
  byToolId: Map<string, number>;
  bySubagentId: Map<string, number>;
}

function createPendingActivity(startSeq: number): PendingActivityBuilder {
  return {
    startSeq,
    endSeq: startSeq,
    steps: [],
    byToolId: new Map(),
    bySubagentId: new Map(),
  };
}

function finalizeActivity(builder: PendingActivityBuilder): ActivityRow {
  const active = builder.steps.some((step) => step.status === "running");
  return {
    kind: "activity",
    key: `activity:${builder.startSeq}`,
    startSeq: builder.startSeq,
    endSeq: builder.endSeq,
    steps: builder.steps,
    active,
    summary: formatActivitySummary(builder.steps, active),
  };
}

export interface SettledTimelineResult {
  rows: TimelineRow[];
  /**
   * True when the last row in `rows` is an activity stretch that has not yet been closed by a
   * subsequent message or marker, so live thinking / tool progress can merge into it cleanly.
   */
  trailingOpenActivity: boolean;
  /** Indexed metadata from `artifact.created` events for lazy viewing on user tap. */
  artifacts: Record<string, ArtifactRef>;
}

function toArtifactRef(artifactId: string, event?: ArtifactCreatedEvent): ArtifactRef {
  if (!event) {
    return {
      artifactId,
      title: artifactId,
      kind: "text",
      mimeType: "text/plain; charset=utf-8",
      byteSize: 0,
    };
  }
  return {
    artifactId: event.artifact_id,
    title: event.title || event.artifact_id,
    kind: event.kind,
    mimeType: event.mime_type,
    byteSize: event.byte_size,
    inlinePreview: event.inline_preview,
    draft: event.draft,
  };
}

interface TimelineBuilderState {
  rows: TimelineRow[];
  artifactsById: Map<string, ArtifactCreatedEvent>;
  artifacts: Record<string, ArtifactRef>;
  messageRowIndexById: Map<string, number>;
  approvalRowIndexById: Map<string, number>;
  toolCallApprovalIds: Map<string, string>;
  questionRowIndexById: Map<string, number>;
  suppressedQuestionToolCallIds: Set<string>;
  messageStatuses: Map<string, MessageQueueStatus>;
  deletedMessageIds: Set<string>;
  activeArtifactIds: Set<string>;
  deletedCandidateArtifactIds: Set<string>;
  currentRunId: string | null;
  lastAssistantMsgIdx: number | undefined;
  runAssistantMsgIdx: Map<string, number>;
  runDiffs: Map<string, ArtifactRef[]>;
  pending: PendingActivityBuilder | null;
}

interface TimelineCacheEntry {
  eventsRef: readonly DurableEventEnvelope[];
  eventsLen: number;
  firstEvent: DurableEventEnvelope | undefined;
  lastEvent: DurableEventEnvelope | undefined;
  externalMessageStatuses: Readonly<Record<string, MessageQueueStatus>> | undefined;
  state: TimelineBuilderState;
  result: SettledTimelineResult;
}

const TIMELINE_CACHE_LIMIT = 4;
const timelineCache: TimelineCacheEntry[] = [];

function clonePendingActivity(
  pending: PendingActivityBuilder | null,
): PendingActivityBuilder | null {
  if (!pending) return null;
  return {
    startSeq: pending.startSeq,
    endSeq: pending.endSeq,
    steps: pending.steps.slice(),
    byToolId: new Map(pending.byToolId),
    bySubagentId: new Map(pending.bySubagentId),
  };
}

function cloneBuilderState(state: TimelineBuilderState): TimelineBuilderState {
  return {
    rows: state.rows.slice(),
    artifactsById: new Map(state.artifactsById),
    artifacts: state.artifacts,
    messageRowIndexById: new Map(state.messageRowIndexById),
    approvalRowIndexById: new Map(state.approvalRowIndexById),
    toolCallApprovalIds: new Map(state.toolCallApprovalIds),
    questionRowIndexById: new Map(state.questionRowIndexById),
    suppressedQuestionToolCallIds: new Set(state.suppressedQuestionToolCallIds),
    messageStatuses: new Map(state.messageStatuses),
    deletedMessageIds: new Set(state.deletedMessageIds),
    activeArtifactIds: new Set(state.activeArtifactIds),
    deletedCandidateArtifactIds: new Set(state.deletedCandidateArtifactIds),
    currentRunId: state.currentRunId,
    lastAssistantMsgIdx: state.lastAssistantMsgIdx,
    runAssistantMsgIdx: new Map(state.runAssistantMsgIdx),
    runDiffs: new Map(Array.from(state.runDiffs, ([k, v]) => [k, v.slice()])),
    pending: clonePendingActivity(state.pending),
  };
}

function ensurePending(state: TimelineBuilderState, seq: number): PendingActivityBuilder {
  if (!state.pending) {
    state.pending = createPendingActivity(seq);
  }
  if (seq > state.pending.endSeq) {
    state.pending.endSeq = seq;
  }
  return state.pending;
}

function flushPending(state: TimelineBuilderState): void {
  if (!state.pending) return;
  if (state.pending.steps.length > 0) {
    state.rows.push(finalizeActivity(state.pending));
  }
  state.pending = null;
}

function extendLastRowSeq(state: TimelineBuilderState, seq: number): void {
  if (state.pending) {
    if (seq > state.pending.endSeq) state.pending.endSeq = seq;
    return;
  }
  const lastIdx = state.rows.length - 1;
  const last = lastIdx >= 0 ? state.rows[lastIdx] : undefined;
  if (last && seq > last.endSeq) {
    state.rows[lastIdx] = { ...last, endSeq: seq };
  }
}

function applyTimelineEvent(
  state: TimelineBuilderState,
  env: DurableEventEnvelope,
  incrementalTail: boolean,
): void {
  if (!isKnownDurableEnvelope(env)) {
    extendLastRowSeq(state, env.data.seq);
    return;
  }

  switch (env.event) {
    case "artifact.created": {
      state.artifactsById.set(env.data.artifact_id, env.data);
      const isDeletedMsgArtifact =
        env.data.message_id !== undefined && state.deletedMessageIds.has(env.data.message_id);
      if (incrementalTail) {
        if (isDeletedMsgArtifact) {
          state.deletedCandidateArtifactIds.add(env.data.artifact_id);
        }
        if (
          !state.deletedCandidateArtifactIds.has(env.data.artifact_id) ||
          state.activeArtifactIds.has(env.data.artifact_id)
        ) {
          state.artifacts = {
            ...state.artifacts,
            [env.data.artifact_id]: toArtifactRef(env.data.artifact_id, env.data),
          };
        }
      }
      if (env.data.kind === "diff" && !isDeletedMsgArtifact) {
        const linkedRunId = env.data.run_id ?? state.currentRunId;
        if (linkedRunId) {
          const list = state.runDiffs.get(linkedRunId) ?? [];
          if (!list.some((item) => item.artifactId === env.data.artifact_id)) {
            list.push(toArtifactRef(env.data.artifact_id, env.data));
            state.runDiffs.set(linkedRunId, list);
          }
        }
      }
      extendLastRowSeq(state, env.data.seq);
      break;
    }

    case "tool.started": {
      const act = ensurePending(state, env.data.seq);
      if (env.data.approval_id) {
        state.toolCallApprovalIds.set(env.data.tool_call_id, env.data.approval_id);
      }
      const existingIdx = act.byToolId.get(env.data.tool_call_id);
      const step: ActivityStep = {
        id: `tool:${env.data.tool_call_id}`,
        kind: "tool",
        label: env.data.label || env.data.name,
        status: "running",
        subagentId: env.data.subagent_id,
        startedAt: env.data.ts,
        detail: {
          name: env.data.name,
          argsPreview: env.data.args_preview,
          approvalId: env.data.approval_id,
        },
      };
      if (existingIdx !== undefined) {
        act.steps[existingIdx] = step;
      } else {
        act.byToolId.set(env.data.tool_call_id, act.steps.length);
        act.steps.push(step);
      }
      break;
    }

    case "tool.completed": {
      if (
        state.suppressedQuestionToolCallIds.has(env.data.tool_call_id) &&
        env.data.status === "ok"
      ) {
        state.suppressedQuestionToolCallIds.delete(env.data.tool_call_id);
        extendLastRowSeq(state, env.data.seq);
        break;
      }
      if (incrementalTail && env.data.artifact_id) {
        state.activeArtifactIds.add(env.data.artifact_id);
        const existingArt = state.artifactsById.get(env.data.artifact_id);
        if (existingArt && !(env.data.artifact_id in state.artifacts)) {
          state.artifacts = {
            ...state.artifacts,
            [env.data.artifact_id]: toArtifactRef(env.data.artifact_id, existingArt),
          };
        }
      }
      const act = ensurePending(state, env.data.seq);
      const existingIdx = act.byToolId.get(env.data.tool_call_id);
      const linkedApprovalId =
        env.data.approval_id ??
        (existingIdx !== undefined ? act.steps[existingIdx]?.detail?.approvalId : undefined) ??
        state.toolCallApprovalIds.get(env.data.tool_call_id);
      const completedSubagentId =
        typeof env.data.subagent_id === "string" && env.data.subagent_id.length > 0
          ? env.data.subagent_id
          : undefined;
      if (existingIdx !== undefined) {
        const prev = act.steps[existingIdx];
        if (prev) {
          act.steps[existingIdx] = {
            ...prev,
            status: env.data.status,
            subagentId: prev.subagentId ?? completedSubagentId,
            completedAt: env.data.ts,
            detail: {
              ...prev.detail,
              summary: env.data.summary,
              artifactId: env.data.artifact_id,
              approvalId: linkedApprovalId,
            },
          };
        }
      } else {
        act.byToolId.set(env.data.tool_call_id, act.steps.length);
        act.steps.push({
          id: `tool:${env.data.tool_call_id}`,
          kind: "tool",
          label: env.data.summary || env.data.tool_call_id,
          status: env.data.status,
          subagentId: completedSubagentId,
          startedAt: env.data.ts,
          completedAt: env.data.ts,
          detail: {
            summary: env.data.summary,
            artifactId: env.data.artifact_id,
            approvalId: linkedApprovalId,
          },
        });
      }
      if (linkedApprovalId) {
        const approvalIdx = state.approvalRowIndexById.get(linkedApprovalId);
        if (approvalIdx !== undefined) {
          const approvalRow = state.rows[approvalIdx];
          if (approvalRow?.kind === "approval") {
            state.rows[approvalIdx] = {
              ...approvalRow,
              toolOutcome: {
                toolCallId: env.data.tool_call_id,
                status: env.data.status,
                summary: env.data.summary || undefined,
                artifactId: env.data.artifact_id,
              },
            };
          }
        }
      }
      break;
    }

    case "subagent.started": {
      const act = ensurePending(state, env.data.seq);
      const existingIdx = act.bySubagentId.get(env.data.subagent_id);
      const step: ActivityStep = {
        id: `subagent:${env.data.subagent_id}`,
        kind: "subagent",
        label: env.data.label || env.data.subagent_id,
        status: "running",
        startedAt: env.data.ts,
        detail: {
          tier: env.data.tier,
          model: env.data.model,
        },
      };
      if (existingIdx !== undefined) {
        act.steps[existingIdx] = step;
      } else {
        act.bySubagentId.set(env.data.subagent_id, act.steps.length);
        act.steps.push(step);
      }
      break;
    }

    case "subagent.completed": {
      if (incrementalTail && env.data.artifact_id) {
        state.activeArtifactIds.add(env.data.artifact_id);
        const existingArt = state.artifactsById.get(env.data.artifact_id);
        if (existingArt && !(env.data.artifact_id in state.artifacts)) {
          state.artifacts = {
            ...state.artifacts,
            [env.data.artifact_id]: toArtifactRef(env.data.artifact_id, existingArt),
          };
        }
      }
      const act = ensurePending(state, env.data.seq);
      const existingIdx = act.bySubagentId.get(env.data.subagent_id);
      if (existingIdx !== undefined) {
        const prev = act.steps[existingIdx];
        if (prev) {
          act.steps[existingIdx] = {
            ...prev,
            status: env.data.status,
            completedAt: env.data.ts,
            detail: {
              ...prev.detail,
              summary: env.data.summary,
              artifactId: env.data.artifact_id,
            },
          };
        }
      } else {
        act.bySubagentId.set(env.data.subagent_id, act.steps.length);
        act.steps.push({
          id: `subagent:${env.data.subagent_id}`,
          kind: "subagent",
          label: env.data.summary || env.data.subagent_id,
          status: env.data.status,
          startedAt: env.data.ts,
          completedAt: env.data.ts,
          detail: {
            summary: env.data.summary,
            artifactId: env.data.artifact_id,
          },
        });
      }
      break;
    }

    case "message.created": {
      if (state.deletedMessageIds.has(env.data.message_id)) {
        extendLastRowSeq(state, env.data.seq);
        break;
      }
      const thinkingChunks = extractThinkingFromParts(env.data.parts);
      if (thinkingChunks.length > 0) {
        const act = ensurePending(state, env.data.seq);
        for (let idx = 0; idx < thinkingChunks.length; idx += 1) {
          const chunk = thinkingChunks[idx];
          if (!chunk) continue;
          act.steps.push({
            id: `thinking:${env.data.message_id}:${idx}`,
            kind: "thinking",
            label: "Thinking",
            status: "ok",
            startedAt: env.data.ts,
            completedAt: env.data.ts,
            detail: { thinkingText: chunk },
          });
        }
      }

      const text = extractTextFromParts(env.data.parts);
      const artifactIds = extractArtifactIdsFromParts(env.data.parts);
      if (incrementalTail && artifactIds.length > 0) {
        for (const id of artifactIds) {
          state.activeArtifactIds.add(id);
          const existingArt = state.artifactsById.get(id);
          if (existingArt && !(id in state.artifacts)) {
            state.artifacts = {
              ...state.artifacts,
              [id]: toArtifactRef(id, existingArt),
            };
          }
        }
      }
      const artifactRefs = artifactIds.map((id) => toArtifactRef(id, state.artifactsById.get(id)));

      flushPending(state);

      if (text.length > 0 || artifactRefs.length > 0) {
        const msgRow: MessageRow = {
          kind: "message",
          key: `msg:${env.data.message_id}:${env.data.seq}`,
          messageId: env.data.message_id,
          idempotencyKey: env.data.idempotency_key,
          startSeq: env.data.seq,
          endSeq: env.data.seq,
          role: env.data.role,
          origin: env.data.origin,
          channel: env.data.channel,
          disposition: env.data.disposition,
          optionIds: env.data.option_ids,
          answers: env.data.answers,
          queueStatus: state.messageStatuses.get(env.data.message_id),
          text,
          timestamp: env.data.ts,
          artifactRefs,
        };
        const msgIdx = state.rows.length;
        state.messageRowIndexById.set(env.data.message_id, msgIdx);
        state.rows.push(msgRow);
        if (env.data.role === "assistant") {
          state.lastAssistantMsgIdx = msgIdx;
          if (state.currentRunId) {
            state.runAssistantMsgIdx.set(state.currentRunId, msgIdx);
          }
        }
      } else {
        extendLastRowSeq(state, env.data.seq);
      }
      break;
    }

    case "message.updated": {
      state.messageStatuses.set(env.data.message_id, env.data.status);
      const existingIdx = state.messageRowIndexById.get(env.data.message_id);
      if (existingIdx !== undefined) {
        const prev = state.rows[existingIdx];
        if (prev?.kind === "message") {
          state.rows[existingIdx] = {
            ...prev,
            queueStatus: env.data.status,
          };
        }
      }
      extendLastRowSeq(state, env.data.seq);
      break;
    }

    case "message.deleted": {
      extendLastRowSeq(state, env.data.seq);
      break;
    }

    case "message.feedback": {
      const existingIdx = state.messageRowIndexById.get(env.data.message_id);
      const prev = existingIdx === undefined ? undefined : state.rows[existingIdx];
      if (existingIdx !== undefined && prev?.kind === "message") {
        const { feedback: _previous, ...rest } = prev;
        state.rows[existingIdx] =
          env.data.rating === null
            ? rest
            : {
                ...rest,
                feedback: {
                  rating: env.data.rating,
                  ...(env.data.note ? { note: env.data.note } : {}),
                  updatedAt: env.data.ts,
                },
              };
      }
      extendLastRowSeq(state, env.data.seq);
      break;
    }

    case "message.resolution": {
      const existingIdx = state.messageRowIndexById.get(env.data.message_id);
      const prev = existingIdx === undefined ? undefined : state.rows[existingIdx];
      if (existingIdx !== undefined && prev?.kind === "message") {
        const { resolution: _previous, ...rest } = prev;
        state.rows[existingIdx] =
          env.data.state === null
            ? rest
            : {
                ...rest,
                resolution: {
                  state: env.data.state,
                  ...(env.data.snooze_until !== undefined
                    ? { snoozeUntil: env.data.snooze_until }
                    : {}),
                  updatedAt: env.data.ts,
                },
              };
      }
      extendLastRowSeq(state, env.data.seq);
      break;
    }

    case "marker.created": {
      flushPending(state);
      const defaultLabel =
        env.data.kind === "context_compacted" ? "Context compacted" : "New context";
      const label =
        env.data.label && env.data.label.trim().length > 0 ? env.data.label.trim() : defaultLabel;
      const prevRow = state.rows[state.rows.length - 1];
      if (prevRow?.kind === "marker") {
        state.rows[state.rows.length - 1] = {
          ...prevRow,
          endSeq: Math.max(prevRow.endSeq, env.data.seq),
          markerKind: env.data.kind,
          label,
          timestamp: env.data.ts,
        };
      } else {
        state.rows.push({
          kind: "marker",
          key: `marker:${env.data.marker_id}:${env.data.seq}`,
          startSeq: env.data.seq,
          endSeq: env.data.seq,
          markerKind: env.data.kind,
          label,
          timestamp: env.data.ts,
        });
      }
      break;
    }

    case "approval.requested": {
      flushPending(state);
      const existingIdx = state.approvalRowIndexById.get(env.data.approval_id);
      const approvalRow: ApprovalRow = {
        kind: "approval",
        key: `approval:${env.data.approval_id}:${env.data.seq}`,
        startSeq: env.data.seq,
        endSeq: env.data.seq,
        timestamp: env.data.ts,
        approval: env.data,
      };
      if (existingIdx !== undefined) {
        state.rows[existingIdx] = approvalRow;
      } else {
        state.approvalRowIndexById.set(env.data.approval_id, state.rows.length);
        state.rows.push(approvalRow);
      }
      break;
    }

    case "approval.resolved": {
      const existingIdx = state.approvalRowIndexById.get(env.data.approval_id);
      if (existingIdx !== undefined) {
        const prev = state.rows[existingIdx];
        if (prev?.kind === "approval") {
          const matchedOpt =
            env.data.option_id !== undefined
              ? prev.approval.options.find((opt) => opt.id === env.data.option_id)
              : undefined;
          state.rows[existingIdx] = {
            ...prev,
            resolution: {
              status: env.data.status,
              optionId: env.data.option_id,
              optionLabel: matchedOpt?.label,
              optionKind: matchedOpt?.kind,
              resolvedBy: env.data.resolved_by,
              resolvedAt: env.data.resolved_at,
            },
          };
        }
      }
      extendLastRowSeq(state, env.data.seq);
      break;
    }

    case "question.requested": {
      // Absorb a directly preceding running `ask_user` tool step so the thread renders
      // the interactive QuestionCard itself without a redundant stuck `> • ask_user` line.
      if (state.pending && state.pending.steps.length > 0) {
        const lastStep = state.pending.steps[state.pending.steps.length - 1];
        if (
          lastStep?.kind === "tool" &&
          lastStep.status === "running" &&
          (lastStep.detail?.name === "ask_user" || lastStep.label === "ask_user") &&
          lastStep.id.startsWith("tool:")
        ) {
          const toolCallId = lastStep.id.slice("tool:".length);
          state.pending.steps.pop();
          state.pending.byToolId.delete(toolCallId);
          state.suppressedQuestionToolCallIds.add(toolCallId);
          if (state.pending.steps.length === 0) {
            state.pending = null;
          }
        }
      }
      flushPending(state);
      const existingIdx = state.questionRowIndexById.get(env.data.question_id);
      const questionRow: QuestionRow = {
        kind: "question",
        key: `question:${env.data.question_id}:${env.data.seq}`,
        startSeq: env.data.seq,
        endSeq: env.data.seq,
        timestamp: env.data.ts,
        question: env.data,
      };
      if (existingIdx !== undefined) {
        state.rows[existingIdx] = questionRow;
      } else {
        state.questionRowIndexById.set(env.data.question_id, state.rows.length);
        state.rows.push(questionRow);
      }
      break;
    }

    case "question.resolved": {
      const existingIdx = state.questionRowIndexById.get(env.data.question_id);
      if (existingIdx !== undefined) {
        const prev = state.rows[existingIdx];
        const answer = state.rows[
          state.messageRowIndexById.get(env.data.answer_message_id as string) as number
        ] as MessageRow | undefined;
        if (prev?.kind === "question") {
          state.rows[existingIdx] = {
            ...prev,
            resolution: {
              status: env.data.status,
              answerMessageId: env.data.answer_message_id,
              optionIds: answer?.optionIds,
              answers: answer?.answers,
              resolvedBy: env.data.resolved_by,
            },
          };
        }
      }
      extendLastRowSeq(state, env.data.seq);
      break;
    }

    case "run.started": {
      state.currentRunId = env.data.run_id;
      extendLastRowSeq(state, env.data.seq);
      break;
    }

    case "run.finished": {
      const diffArtifacts = state.runDiffs.get(env.data.run_id) ?? [];
      if (env.data.usage !== undefined || diffArtifacts.length > 0) {
        const targetIdx =
          state.runAssistantMsgIdx.get(env.data.run_id) ?? state.lastAssistantMsgIdx;
        const target = targetIdx !== undefined ? state.rows[targetIdx] : undefined;
        if (
          targetIdx !== undefined &&
          target?.kind === "message" &&
          target.role === "assistant" &&
          target.runTelemetry === undefined
        ) {
          state.rows[targetIdx] = {
            ...target,
            runTelemetry: {
              runId: env.data.run_id,
              status: env.data.status,
              finishedAt: env.data.ts,
              usage: env.data.usage,
              diffArtifacts,
            },
          };
        }
      }
      if (state.currentRunId === env.data.run_id) {
        state.currentRunId = null;
      }
      extendLastRowSeq(state, env.data.seq);
      break;
    }
  }
}

function finalizeResult(state: TimelineBuilderState): SettledTimelineResult {
  const trailingOpenActivity = state.pending !== null && state.pending.steps.length > 0;
  const rows =
    trailingOpenActivity && state.pending
      ? [...state.rows, finalizeActivity(state.pending)]
      : state.rows;
  return { rows, trailingOpenActivity, artifacts: state.artifacts };
}

function canApplyIncrementalTail(
  entry: TimelineCacheEntry,
  events: readonly DurableEventEnvelope[],
  externalMessageStatuses: Readonly<Record<string, MessageQueueStatus>> | undefined,
): boolean {
  if (entry.externalMessageStatuses !== externalMessageStatuses) return false;
  if (entry.eventsLen === 0 || events.length <= entry.eventsLen) return false;
  if (events[0] !== entry.firstEvent || events[entry.eventsLen - 1] !== entry.lastEvent) {
    return false;
  }
  const tailCount = events.length - entry.eventsLen;
  if (tailCount > entry.eventsLen) return false;

  let prevSeq = entry.lastEvent?.data.seq ?? -1;
  let tailActiveArtifactIds: Set<string> | null = null;
  let tailCreatedArtifactIds: Set<string> | null = null;
  for (let i = entry.eventsLen; i < events.length; i += 1) {
    const env = events[i];
    if (!env || env.data.seq <= prevSeq) return false;
    prevSeq = env.data.seq;
    if (!isKnownDurableEnvelope(env)) continue;
    if (env.event === "message.deleted") {
      // Deleting a message can retroactively hide an earlier row and its unshared artifacts.
      return false;
    }
    if (env.event === "message.created") {
      const ids = extractArtifactIdsFromParts(env.data.parts);
      for (const id of ids) {
        if (!entry.state.artifactsById.has(id) && !tailCreatedArtifactIds?.has(id)) {
          tailActiveArtifactIds ??= new Set();
          tailActiveArtifactIds.add(id);
        }
      }
      continue;
    }
    if (
      (env.event === "tool.completed" || env.event === "subagent.completed") &&
      env.data.artifact_id
    ) {
      if (
        !entry.state.artifactsById.has(env.data.artifact_id) &&
        !tailCreatedArtifactIds?.has(env.data.artifact_id)
      ) {
        tailActiveArtifactIds ??= new Set();
        tailActiveArtifactIds.add(env.data.artifact_id);
      }
      continue;
    }
    if (env.event === "artifact.created") {
      if (
        !entry.state.artifactsById.has(env.data.artifact_id) &&
        (entry.state.activeArtifactIds.has(env.data.artifact_id) ||
          tailActiveArtifactIds?.has(env.data.artifact_id))
      ) {
        // Late artifact metadata for an earlier placeholder row requires rebuilding that row.
        return false;
      }
      tailCreatedArtifactIds ??= new Set();
      tailCreatedArtifactIds.add(env.data.artifact_id);
    }
  }
  return true;
}

function cacheTimelineEntry(entry: TimelineCacheEntry): void {
  const existingIdx = timelineCache.findIndex(
    (item) =>
      item.eventsRef === entry.eventsRef &&
      item.externalMessageStatuses === entry.externalMessageStatuses,
  );
  if (existingIdx >= 0) {
    timelineCache.splice(existingIdx, 1);
  }
  timelineCache.unshift(entry);
  if (timelineCache.length > TIMELINE_CACHE_LIMIT) {
    timelineCache.pop();
  }
}

/**
 * Build settled timeline rows from durable events only (memoizable independent of live deltas).
 *
 * - Consecutive thinking, tool calls (`tool.started` + `tool.completed`), and subagent steps
 *   (`subagent.started` + `subagent.completed`) collapse into one `ActivityRow`.
 * - Each row's `endSeq` covers immediately following non-visual durable events (`run.finished`,
 *   `run.started`, `message.updated`, etc.) so scrolling the last visible row into view advances
 *   `read_seq` cleanly to `last_seq`.
 * - Monotonic tail appends reuse the cached prefix state in O(delta) instead of re-walking history.
 */
export function buildSettledTimeline(
  events: readonly DurableEventEnvelope[],
  externalMessageStatuses?: Readonly<Record<string, MessageQueueStatus>>,
): SettledTimelineResult {
  // 1. Exact cache hit.
  for (const entry of timelineCache) {
    if (
      entry.eventsRef === events &&
      entry.eventsLen === events.length &&
      entry.externalMessageStatuses === externalMessageStatuses
    ) {
      return entry.result;
    }
  }

  // 2. Incremental tail-append fast path.
  for (const entry of timelineCache) {
    if (canApplyIncrementalTail(entry, events, externalMessageStatuses)) {
      const nextState = cloneBuilderState(entry.state);
      for (let i = entry.eventsLen; i < events.length; i += 1) {
        const env = events[i];
        if (env) {
          applyTimelineEvent(nextState, env, true);
        }
      }
      const result = finalizeResult(nextState);
      cacheTimelineEntry({
        eventsRef: events,
        eventsLen: events.length,
        firstEvent: events[0],
        lastEvent: events.at(-1),
        externalMessageStatuses,
        state: nextState,
        result,
      });
      return result;
    }
  }

  // 3. Full build.
  const state: TimelineBuilderState = {
    rows: [],
    artifactsById: new Map(),
    artifacts: {},
    messageRowIndexById: new Map(),
    approvalRowIndexById: new Map(),
    toolCallApprovalIds: new Map(),
    questionRowIndexById: new Map(),
    suppressedQuestionToolCallIds: new Set(),
    messageStatuses: new Map(),
    deletedMessageIds: new Set(),
    activeArtifactIds: new Set(),
    deletedCandidateArtifactIds: new Set(),
    currentRunId: null,
    lastAssistantMsgIdx: undefined,
    runAssistantMsgIdx: new Map(),
    runDiffs: new Map(),
    pending: null,
  };
  if (externalMessageStatuses) {
    for (const [id, status] of Object.entries(externalMessageStatuses)) {
      state.messageStatuses.set(id, status);
    }
  }

  for (const env of events) {
    if (isKnownDurableEnvelope(env) && env.event === "message.deleted") {
      state.deletedMessageIds.add(env.data.message_id);
    }
  }

  for (const env of events) {
    if (!isKnownDurableEnvelope(env)) continue;
    if (env.event === "artifact.created") {
      state.artifactsById.set(env.data.artifact_id, env.data);
      if (env.data.message_id && state.deletedMessageIds.has(env.data.message_id)) {
        state.deletedCandidateArtifactIds.add(env.data.artifact_id);
      }
    } else if (env.event === "message.created") {
      const ids = extractArtifactIdsFromParts(env.data.parts);
      if (state.deletedMessageIds.has(env.data.message_id)) {
        for (const id of ids) {
          state.deletedCandidateArtifactIds.add(id);
        }
      } else {
        for (const id of ids) {
          state.activeArtifactIds.add(id);
        }
      }
    } else if (
      (env.event === "tool.completed" || env.event === "subagent.completed") &&
      env.data.artifact_id
    ) {
      state.activeArtifactIds.add(env.data.artifact_id);
    }
  }

  for (const [artifactId, artifactEvent] of state.artifactsById) {
    if (
      state.deletedCandidateArtifactIds.has(artifactId) &&
      !state.activeArtifactIds.has(artifactId)
    ) {
      continue;
    }
    state.artifacts[artifactId] = toArtifactRef(artifactId, artifactEvent);
  }

  for (const env of events) {
    applyTimelineEvent(state, env, false);
  }

  const result = finalizeResult(state);
  cacheTimelineEntry({
    eventsRef: events,
    eventsLen: events.length,
    firstEvent: events[0],
    lastEvent: events.at(-1),
    externalMessageStatuses,
    state,
    result,
  });
  return result;
}

export interface LiveTailResult {
  mergedActivity: ActivityRow | null;
  draftRows: MessageRow[];
}

/**
 * Build live streaming tail rows (`message.partial`, `text.delta`, `thinking.delta`, `tool.progress`),
 * optionally merging into an open trailing activity stretch so active tools + live thinking render
 * as one unified activity line above the streaming prose.
 */
export function buildLiveTail(
  drafts: Record<string, LiveDraft>,
  toolProgress: Record<string, LiveToolProgress>,
  trailingActivity: ActivityRow | null,
): LiveTailResult {
  const draftList = Object.values(drafts);
  const progressEntries = Object.values(toolProgress);

  const steps: ActivityStep[] = trailingActivity
    ? trailingActivity.steps.map((step) => {
        if (step.kind === "tool" && step.id.startsWith("tool:")) {
          const toolId = step.id.slice(5);
          const prog = toolProgress[toolId];
          if (prog) {
            return {
              ...step,
              detail: {
                ...step.detail,
                progress: prog.text,
              },
            };
          }
        }
        return step;
      })
    : [];

  // Attach any orphan live tool.progress that isn't already represented in trailingActivity.
  const knownToolIds = new Set(
    steps.filter((s) => s.kind === "tool" && s.id.startsWith("tool:")).map((s) => s.id.slice(5)),
  );
  for (const prog of progressEntries) {
    if (!knownToolIds.has(prog.tool_call_id)) {
      steps.push({
        id: `tool:${prog.tool_call_id}`,
        kind: "tool",
        label: formatProgressPreviewLine(prog.text) || prog.tool_call_id,
        status: "running",
        detail: { progress: prog.text },
      });
    }
  }

  const draftRows: MessageRow[] = [];

  for (const draft of draftList) {
    const thinkingChunks = extractThinkingFromParts(draft.parts);
    const text = extractTextFromParts(draft.parts);

    for (let idx = 0; idx < thinkingChunks.length; idx += 1) {
      const chunk = thinkingChunks[idx];
      if (!chunk) continue;
      steps.push({
        id: `thinking:${draft.message_id}:${idx}`,
        kind: "thinking",
        label: "Thinking",
        status: text.length > 0 ? "ok" : "running",
        detail: { thinkingText: chunk },
      });
    }

    if (text.length > 0) {
      draftRows.push({
        kind: "message",
        key: `draft:${draft.message_id}`,
        messageId: draft.message_id,
        startSeq: Number.POSITIVE_INFINITY,
        endSeq: Number.POSITIVE_INFINITY,
        role: "assistant",
        origin: "user",
        text,
        artifactRefs: [],
        live: true,
      });
    }
  }

  let mergedActivity: ActivityRow | null = null;
  if (steps.length > 0) {
    const active = steps.some((s) => s.status === "running");
    mergedActivity = {
      kind: "activity",
      key: trailingActivity?.key ?? "activity:live",
      startSeq: trailingActivity?.startSeq ?? Number.POSITIVE_INFINITY,
      endSeq: trailingActivity?.endSeq ?? Number.POSITIVE_INFINITY,
      steps,
      active,
      summary: formatActivitySummary(steps, active),
      live: true,
    };
  }

  return { mergedActivity, draftRows };
}
