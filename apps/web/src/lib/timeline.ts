import {
  type ApprovalRequest,
  type ApprovalResolutionEventStatus,
  type ArtifactCreatedEvent,
  type ArtifactDraft,
  type ArtifactKind,
  DURABLE_EVENT_SCHEMAS,
  type DurableEventEnvelope,
  type KnownDurableEventEnvelope,
  type MessagePart,
  type MessageQueueStatus,
  type QuestionRequest,
  type QuestionResolutionStatus,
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
  timestamp?: string;
  text: string;
  artifactRefs: ArtifactRef[];
  live?: boolean;
  feedback?: { rating: "up" | "down"; note?: string; updatedAt?: string };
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
  return env.event in DURABLE_EVENT_SCHEMAS;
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

/**
 * Build settled timeline rows from durable events only (memoizable independent of live deltas).
 *
 * - Consecutive thinking, tool calls (`tool.started` + `tool.completed`), and subagent steps
 *   (`subagent.started` + `subagent.completed`) collapse into one `ActivityRow`.
 * - Each row's `endSeq` covers immediately following non-visual durable events (`run.finished`,
 *   `run.started`, `message.updated`, etc.) so scrolling the last visible row into view advances
 *   `read_seq` cleanly to `last_seq`.
 */
export function buildSettledTimeline(
  events: readonly DurableEventEnvelope[],
  externalMessageStatuses?: Readonly<Record<string, MessageQueueStatus>>,
): SettledTimelineResult {
  const rows: TimelineRow[] = [];
  const artifactsById = new Map<string, ArtifactCreatedEvent>();
  const artifacts: Record<string, ArtifactRef> = {};
  const messageRowIndexById = new Map<string, number>();
  const approvalRowIndexById = new Map<string, number>();
  const toolCallApprovalIds = new Map<string, string>();
  const questionRowIndexById = new Map<string, number>();
  const messageStatuses = new Map<string, MessageQueueStatus>();
  if (externalMessageStatuses) {
    for (const [id, status] of Object.entries(externalMessageStatuses)) {
      messageStatuses.set(id, status);
    }
  }

  const deletedMessageIds = new Set<string>();
  const activeArtifactIds = new Set<string>();
  const deletedCandidateArtifactIds = new Set<string>();

  for (const env of events) {
    if (isKnownDurableEnvelope(env) && env.event === "message.deleted") {
      deletedMessageIds.add(env.data.message_id);
    }
  }

  for (const env of events) {
    if (!isKnownDurableEnvelope(env)) continue;
    if (env.event === "artifact.created") {
      artifactsById.set(env.data.artifact_id, env.data);
      if (env.data.message_id && deletedMessageIds.has(env.data.message_id)) {
        deletedCandidateArtifactIds.add(env.data.artifact_id);
      }
    } else if (env.event === "message.created") {
      const ids = extractArtifactIdsFromParts(env.data.parts);
      if (deletedMessageIds.has(env.data.message_id)) {
        for (const id of ids) {
          deletedCandidateArtifactIds.add(id);
        }
      } else {
        for (const id of ids) {
          activeArtifactIds.add(id);
        }
      }
    } else if (
      (env.event === "tool.completed" || env.event === "subagent.completed") &&
      env.data.artifact_id
    ) {
      activeArtifactIds.add(env.data.artifact_id);
    }
  }

  for (const [artifactId, artifactEvent] of artifactsById) {
    if (deletedCandidateArtifactIds.has(artifactId) && !activeArtifactIds.has(artifactId)) {
      continue;
    }
    artifacts[artifactId] = toArtifactRef(artifactId, artifactEvent);
  }
  let pending: PendingActivityBuilder | null = null as PendingActivityBuilder | null;

  const ensurePending = (seq: number): PendingActivityBuilder => {
    if (!pending) {
      pending = createPendingActivity(seq);
    }
    if (seq > pending.endSeq) {
      pending.endSeq = seq;
    }
    return pending;
  };

  const flushPending = () => {
    if (!pending) return;
    if (pending.steps.length > 0) {
      rows.push(finalizeActivity(pending));
    }
    pending = null;
  };

  const extendLastRowSeq = (seq: number) => {
    if (pending) {
      if (seq > pending.endSeq) pending.endSeq = seq;
      return;
    }
    const last = rows.at(-1);
    if (last && seq > last.endSeq) {
      last.endSeq = seq;
    }
  };

  for (const env of events) {
    if (!isKnownDurableEnvelope(env)) {
      extendLastRowSeq(env.data.seq);
      continue;
    }

    switch (env.event) {
      case "artifact.created": {
        artifactsById.set(env.data.artifact_id, env.data);
        extendLastRowSeq(env.data.seq);
        break;
      }

      case "tool.started": {
        const act = ensurePending(env.data.seq);
        if (env.data.approval_id) {
          toolCallApprovalIds.set(env.data.tool_call_id, env.data.approval_id);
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
        const act = ensurePending(env.data.seq);
        const existingIdx = act.byToolId.get(env.data.tool_call_id);
        const linkedApprovalId =
          env.data.approval_id ??
          (existingIdx !== undefined ? act.steps[existingIdx]?.detail?.approvalId : undefined) ??
          toolCallApprovalIds.get(env.data.tool_call_id);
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
          const approvalIdx = approvalRowIndexById.get(linkedApprovalId);
          if (approvalIdx !== undefined) {
            const approvalRow = rows[approvalIdx];
            if (approvalRow?.kind === "approval") {
              rows[approvalIdx] = {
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
        const act = ensurePending(env.data.seq);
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
        const act = ensurePending(env.data.seq);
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
        if (deletedMessageIds.has(env.data.message_id)) {
          extendLastRowSeq(env.data.seq);
          break;
        }
        const thinkingChunks = extractThinkingFromParts(env.data.parts);
        if (thinkingChunks.length > 0) {
          const act = ensurePending(env.data.seq);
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
        const artifactRefs = artifactIds.map((id) => toArtifactRef(id, artifactsById.get(id)));

        flushPending();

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
            queueStatus: messageStatuses.get(env.data.message_id),
            text,
            timestamp: env.data.ts,
            artifactRefs,
          };
          messageRowIndexById.set(env.data.message_id, rows.length);
          rows.push(msgRow);
        } else {
          extendLastRowSeq(env.data.seq);
        }
        break;
      }

      case "message.updated": {
        messageStatuses.set(env.data.message_id, env.data.status);
        const existingIdx = messageRowIndexById.get(env.data.message_id);
        if (existingIdx !== undefined) {
          const prev = rows[existingIdx];
          if (prev?.kind === "message") {
            rows[existingIdx] = {
              ...prev,
              queueStatus: env.data.status,
            };
          }
        }
        extendLastRowSeq(env.data.seq);
        break;
      }

      case "message.deleted": {
        extendLastRowSeq(env.data.seq);
        break;
      }

      case "message.feedback": {
        const existingIdx = messageRowIndexById.get(env.data.message_id);
        const prev = existingIdx === undefined ? undefined : rows[existingIdx];
        if (existingIdx !== undefined && prev?.kind === "message") {
          const { feedback: _previous, ...rest } = prev;
          rows[existingIdx] =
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
        extendLastRowSeq(env.data.seq);
        break;
      }

      case "marker.created": {
        flushPending();
        rows.push({
          kind: "marker",
          key: `marker:${env.data.marker_id}:${env.data.seq}`,
          startSeq: env.data.seq,
          endSeq: env.data.seq,
          markerKind: env.data.kind,
          label:
            env.data.label && env.data.label.trim().length > 0 ? env.data.label : "New context",
          timestamp: env.data.ts,
        });
        break;
      }

      case "approval.requested": {
        flushPending();
        const existingIdx = approvalRowIndexById.get(env.data.approval_id);
        const approvalRow: ApprovalRow = {
          kind: "approval",
          key: `approval:${env.data.approval_id}:${env.data.seq}`,
          startSeq: env.data.seq,
          endSeq: env.data.seq,
          timestamp: env.data.ts,
          approval: env.data,
        };
        if (existingIdx !== undefined) {
          rows[existingIdx] = approvalRow;
        } else {
          approvalRowIndexById.set(env.data.approval_id, rows.length);
          rows.push(approvalRow);
        }
        break;
      }

      case "approval.resolved": {
        const existingIdx = approvalRowIndexById.get(env.data.approval_id);
        if (existingIdx !== undefined) {
          const prev = rows[existingIdx];
          if (prev?.kind === "approval") {
            const matchedOpt =
              env.data.option_id !== undefined
                ? prev.approval.options.find((opt) => opt.id === env.data.option_id)
                : undefined;
            rows[existingIdx] = {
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
        extendLastRowSeq(env.data.seq);
        break;
      }

      case "question.requested": {
        flushPending();
        const existingIdx = questionRowIndexById.get(env.data.question_id);
        const questionRow: QuestionRow = {
          kind: "question",
          key: `question:${env.data.question_id}:${env.data.seq}`,
          startSeq: env.data.seq,
          endSeq: env.data.seq,
          timestamp: env.data.ts,
          question: env.data,
        };
        if (existingIdx !== undefined) {
          rows[existingIdx] = questionRow;
        } else {
          questionRowIndexById.set(env.data.question_id, rows.length);
          rows.push(questionRow);
        }
        break;
      }

      case "question.resolved": {
        const existingIdx = questionRowIndexById.get(env.data.question_id);
        if (existingIdx !== undefined) {
          const prev = rows[existingIdx];
          if (prev?.kind === "question") {
            rows[existingIdx] = {
              ...prev,
              resolution: {
                status: env.data.status,
                answerMessageId: env.data.answer_message_id,
                resolvedBy: env.data.resolved_by,
              },
            };
          }
        }
        extendLastRowSeq(env.data.seq);
        break;
      }

      default: {
        // run.started, run.finished, etc.
        extendLastRowSeq(env.data.seq);
        break;
      }
    }
  }

  const trailingOpenActivity = pending !== null && pending.steps.length > 0;
  flushPending();

  return { rows, trailingOpenActivity, artifacts };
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
