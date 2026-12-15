import {
  DURABLE_EVENT_SCHEMAS,
  type DurableEventEnvelope,
  type KnownDurableEventEnvelope,
  type MessagePart,
} from "@unharness/protocol";
import { memo, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { LiveDraft, LiveToolProgress, ThreadState } from "../state/reducer";

export const SCRIPT_START_MARK = "unharness:script-start";
export const FIRST_THREAD_PAINT_MARK = "unharness:first-thread-paint";
export const COLD_START_MEASURE = "unharness:cold-start-to-first-paint";

const INITIAL_VISIBLE_EVENTS = 60;
const LOAD_MORE_STEP = 100;

let coldStartMeasured = false;

export interface ThreadViewProps {
  thread: ThreadState | undefined;
}

type TimelineRow =
  | {
      kind: "message";
      key: string;
      role: "user" | "assistant" | "system";
      origin: "user" | "schedule" | "proactive";
      channel?: string;
      parts: readonly MessagePart[];
      live?: boolean;
    }
  | {
      kind: "marker";
      key: string;
      label: string;
    }
  | {
      kind: "activity";
      key: string;
      summary: string;
    };

function isKnownDurableEnvelope(env: DurableEventEnvelope): env is KnownDurableEventEnvelope {
  return env.event in DURABLE_EVENT_SCHEMAS;
}

function extractMessageText(parts: readonly MessagePart[]): string {
  const chunks: string[] = [];
  for (const part of parts) {
    if (
      part.type === "text" &&
      "text" in part &&
      typeof part.text === "string" &&
      part.text.length > 0
    ) {
      chunks.push(part.text);
    }
  }
  return chunks.join("\n\n");
}

function buildVisibleRows(
  events: readonly DurableEventEnvelope[],
  drafts: Record<string, LiveDraft>,
  toolProgress: Record<string, LiveToolProgress>,
): TimelineRow[] {
  const rows: TimelineRow[] = [];
  let activitySteps = 0;
  let activityLastLabel = "";
  let activityStartSeq = 0;

  const flushActivity = () => {
    if (activitySteps === 0) return;
    const stepLabel = activitySteps === 1 ? "1 step" : `${activitySteps} steps`;
    const summary =
      activityLastLabel.length > 0 ? `${activityLastLabel} · ${stepLabel}` : stepLabel;
    rows.push({
      kind: "activity",
      key: `activity:${activityStartSeq}`,
      summary,
    });
    activitySteps = 0;
    activityLastLabel = "";
    activityStartSeq = 0;
  };

  for (const env of events) {
    if (!isKnownDurableEnvelope(env)) continue;
    switch (env.event) {
      case "message.created": {
        flushActivity();
        rows.push({
          kind: "message",
          key: `msg:${env.data.message_id}:${env.data.seq}`,
          role: env.data.role,
          origin: env.data.origin,
          channel: env.data.channel,
          parts: env.data.parts,
        });
        break;
      }
      case "marker.created": {
        flushActivity();
        rows.push({
          kind: "marker",
          key: `marker:${env.data.marker_id}:${env.data.seq}`,
          label:
            env.data.label && env.data.label.trim().length > 0 ? env.data.label : "New context",
        });
        break;
      }
      case "tool.started": {
        if (activitySteps === 0) activityStartSeq = env.data.seq;
        activitySteps += 1;
        activityLastLabel =
          toolProgress[env.data.tool_call_id]?.text ?? (env.data.label || env.data.name);
        break;
      }
      case "tool.completed": {
        if (activitySteps === 0) activityStartSeq = env.data.seq;
        activitySteps += 1;
        if (env.data.summary.length > 0) {
          activityLastLabel = env.data.summary;
        }
        break;
      }
      case "subagent.started": {
        if (activitySteps === 0) activityStartSeq = env.data.seq;
        activitySteps += 1;
        activityLastLabel = env.data.label || env.data.subagent_id;
        break;
      }
      case "subagent.completed": {
        if (activitySteps === 0) activityStartSeq = env.data.seq;
        activitySteps += 1;
        if (env.data.summary.length > 0) {
          activityLastLabel = env.data.summary;
        }
        break;
      }
      default:
        break;
    }
  }

  flushActivity();

  for (const draft of Object.values(drafts)) {
    rows.push({
      kind: "message",
      key: `draft:${draft.message_id}`,
      role: "assistant",
      origin: "user",
      parts: draft.parts,
      live: true,
    });
  }

  return rows;
}

export const ThreadView = memo(function ThreadView({ thread }: ThreadViewProps) {
  const [visibleLimit, setVisibleLimit] = useState(INITIAL_VISIBLE_EVENTS);
  const recordedRef = useRef(false);

  const totalEvents = thread?.events.length ?? 0;
  const startIndex = Math.max(0, totalEvents - visibleLimit);
  const hiddenCount = startIndex;

  const visibleEvents = useMemo(
    () => (thread ? thread.events.slice(startIndex) : []),
    [thread, startIndex],
  );

  const rows = useMemo(
    () => (thread ? buildVisibleRows(visibleEvents, thread.drafts, thread.toolProgress) : []),
    [thread, visibleEvents],
  );

  const hasRows = rows.length > 0;

  // Measure script-start-to-first-paint once when the thread first paints content.
  useLayoutEffect(() => {
    if (coldStartMeasured || recordedRef.current || !hasRows) {
      return;
    }
    recordedRef.current = true;
    const rafId = requestAnimationFrame(() => {
      if (coldStartMeasured) return;
      coldStartMeasured = true;
      try {
        if (performance.getEntriesByName(SCRIPT_START_MARK, "mark").length > 0) {
          performance.mark(FIRST_THREAD_PAINT_MARK);
          performance.measure(COLD_START_MEASURE, SCRIPT_START_MARK, FIRST_THREAD_PAINT_MARK);
        }
      } catch {
        // Performance API unavailable or mark missing.
      }
    });
    return () => {
      cancelAnimationFrame(rafId);
      if (!coldStartMeasured) {
        recordedRef.current = false;
      }
    };
  }, [hasRows]);

  if (rows.length === 0) {
    return null;
  }

  return (
    <div
      data-testid="thread-items"
      data-event-count={totalEvents}
      data-rendered-rows={rows.length}
      className="flex flex-col gap-3"
    >
      {hiddenCount > 0 ? (
        <div className="flex justify-center pb-1">
          <button
            type="button"
            onClick={() => setVisibleLimit((prev) => prev + LOAD_MORE_STEP)}
            className="touch-target state-transition rounded-xl px-3 text-[var(--text-sm)] text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
          >
            Show earlier ({hiddenCount})
          </button>
        </div>
      ) : null}

      {rows.map((row) => {
        if (row.kind === "marker") {
          return (
            <div
              key={row.key}
              data-row-kind="marker"
              className="my-2 flex items-center gap-3 text-[var(--text-xs)] text-[var(--text-muted)]"
            >
              <span className="h-px flex-1 bg-[var(--border-subtle)]" />
              <span>{row.label}</span>
              <span className="h-px flex-1 bg-[var(--border-subtle)]" />
            </div>
          );
        }

        if (row.kind === "activity") {
          return (
            <div
              key={row.key}
              data-row-kind="activity"
              className="truncate text-[var(--text-xs)] text-[var(--text-muted)]"
            >
              {row.summary}
            </div>
          );
        }

        const text = extractMessageText(row.parts);
        if (row.role === "user") {
          return (
            <div
              key={row.key}
              data-row-kind="message"
              data-role="user"
              className="flex justify-end"
            >
              <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl bg-[var(--surface-subtle)] px-3.5 py-2 text-[var(--text-base)] leading-[var(--leading-prose)] text-[var(--text-primary)]">
                {text}
              </div>
            </div>
          );
        }

        if (row.role === "system") {
          return (
            <div
              key={row.key}
              data-row-kind="message"
              data-role="system"
              className="whitespace-pre-wrap break-words text-[var(--text-xs)] text-[var(--text-muted)]"
            >
              {text}
            </div>
          );
        }

        const originLabel =
          row.origin === "schedule"
            ? "Scheduled"
            : row.origin === "proactive"
              ? "Proactive"
              : row.channel
                ? row.channel
                : null;

        return (
          <article
            key={row.key}
            data-row-kind="message"
            data-role="assistant"
            data-live={row.live ? "true" : undefined}
            className="flex flex-col gap-1"
          >
            {originLabel ? (
              <span className="text-[var(--text-xs)] text-[var(--text-muted)]">{originLabel}</span>
            ) : null}
            <div className="whitespace-pre-wrap break-words text-[var(--text-base)] leading-[var(--leading-prose)] text-[var(--text-primary)]">
              {text}
            </div>
          </article>
        );
      })}
    </div>
  );
});
