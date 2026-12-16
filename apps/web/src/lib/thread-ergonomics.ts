import type { ApprovalRequest, QuestionRequest } from "@unharness/protocol";
import type { ThreadState } from "../state/reducer";
import { copyTextToClipboard } from "./artifacts";
import { markdownToCleanHtml, markdownToPlainText } from "./markdown";
import type { LiveTailResult, SettledTimelineResult } from "./timeline";

const shortTimeFormatter = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
});

const fullTimestampFormatter = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

const sameYearDayFormatter = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  month: "short",
  day: "numeric",
});

const otherYearDayFormatter = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  month: "short",
  day: "numeric",
  year: "numeric",
});

function toLocalDayKeyFromDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** Return a local calendar day key (`YYYY-MM-DD`) for an ISO timestamp, or `null` if invalid. */
export function getLocalDayKey(timestamp: string | undefined): string | null {
  if (!timestamp) return null;
  const ms = Date.parse(timestamp);
  if (Number.isNaN(ms)) return null;
  return toLocalDayKeyFromDate(new Date(ms));
}

/**
 * Format a quiet centered day divider label (`Today`, `Yesterday`, or formatted date)
 * in the user's local timezone.
 */
export function formatDayDividerLabel(
  timestamp: string | undefined,
  nowMs: number = Date.now(),
): string | null {
  if (!timestamp) return null;
  const ms = Date.parse(timestamp);
  if (Number.isNaN(ms)) return null;

  const target = new Date(ms);
  const now = new Date(nowMs);
  const targetKey = toLocalDayKeyFromDate(target);
  const todayKey = toLocalDayKeyFromDate(now);
  if (targetKey === todayKey) {
    return "Today";
  }

  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (targetKey === toLocalDayKeyFromDate(yesterday)) {
    return "Yesterday";
  }

  return target.getFullYear() === now.getFullYear()
    ? sameYearDayFormatter.format(target)
    : otherYearDayFormatter.format(target);
}

/** Format a compact local clock time (e.g. `2:45 PM`) for inline message timestamps. */
export function formatMessageTime(timestamp: string | undefined): string | null {
  if (!timestamp) return null;
  const ms = Date.parse(timestamp);
  return Number.isNaN(ms) ? null : shortTimeFormatter.format(ms);
}

/** Format a full local date + time string for accessible labels and hover tooltips. */
export function formatFullTimestamp(timestamp: string | undefined): string | null {
  if (!timestamp) return null;
  const ms = Date.parse(timestamp);
  return Number.isNaN(ms) ? null : fullTimestampFormatter.format(ms);
}

/**
 * Format selected or full assistant prose as a Markdown blockquote ready for follow-up steering.
 */
export function formatMarkdownBlockquote(rawText: string): string {
  const trimmed = rawText.trim();
  if (trimmed.length === 0) return "";
  const lines = trimmed.replace(/\r\n?/g, "\n").split("\n");
  const quoted = lines.map((line) => (line.length > 0 ? `> ${line}` : ">")).join("\n");
  return `${quoted}\n\n`;
}

/**
 * Insert a Markdown blockquote into an existing composer draft with clean paragraph separation.
 */
export function insertQuoteIntoDraft(currentDraft: string, quoteText: string): string {
  const blockquote = formatMarkdownBlockquote(quoteText);
  if (blockquote.length === 0) return currentDraft;
  if (currentDraft.trim().length === 0) {
    return blockquote;
  }
  return `${currentDraft.replace(/\s+$/, "")}\n\n${blockquote}`;
}

/**
 * Copy an assistant message as clean formatted rich text (`text/html`) + plain text (`text/plain`),
 * falling back to plain-text clipboard copy when `ClipboardItem` / `navigator.clipboard.write` is unavailable.
 */
export async function copyCleanMessageToClipboard(markdown: string): Promise<boolean> {
  const plain = markdownToPlainText(markdown);
  const html = markdownToCleanHtml(markdown);

  try {
    if (
      typeof navigator !== "undefined" &&
      typeof navigator.clipboard?.write === "function" &&
      typeof ClipboardItem !== "undefined"
    ) {
      const item = new ClipboardItem({
        "text/plain": new Blob([plain], { type: "text/plain" }),
        "text/html": new Blob([html], { type: "text/html" }),
      });
      await navigator.clipboard.write([item]);
      return true;
    }
  } catch {
    // Fall back to plain text copy.
  }

  return copyTextToClipboard(plain);
}

/** True when the browser exposes the native Web Share API (`navigator.share`). */
export function canNativeShare(): boolean {
  return typeof navigator !== "undefined" && typeof navigator.share === "function";
}

/** Share clean plain text via the native Web Share API. */
export async function shareMessageText(
  markdown: string,
): Promise<"shared" | "aborted" | "unsupported"> {
  if (!canNativeShare()) {
    return "unsupported";
  }
  try {
    await navigator.share({ text: markdownToPlainText(markdown) });
    return "shared";
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      return "aborted";
    }
    return "unsupported";
  }
}

/** Format elapsed waiting seconds (`0s`, `12s`, `1m 5s`). */
export function formatElapsedSeconds(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(Number.isFinite(totalSeconds) ? totalSeconds : 0));
  if (clamped < 60) {
    return `${clamped}s`;
  }
  const minutes = Math.floor(clamped / 60);
  const seconds = clamped % 60;
  return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
}

/**
 * Determine whether an active run is still waiting for its first activity step or token delta
 * (TTFT phase). Returns the run's `started_at` ISO timestamp while waiting, or `null` otherwise.
 */
export function getWaitingRunStartedAt(params: {
  thread: ThreadState | undefined;
  sessionId: string;
  settledResult: SettledTimelineResult;
  liveTail: LiveTailResult;
  pendingApprovals?: Readonly<Record<string, ApprovalRequest>>;
  openQuestions?: Readonly<Record<string, QuestionRequest>>;
}): string | null {
  const { thread, sessionId, settledResult, liveTail, pendingApprovals, openQuestions } = params;
  if (!thread) return null;

  // Already streaming tokens or showing a live/open activity stretch.
  if (
    liveTail.draftRows.length > 0 ||
    liveTail.mergedActivity !== null ||
    settledResult.trailingOpenActivity
  ) {
    return null;
  }

  const activeRuns = Object.values(thread.activeRuns);
  if (activeRuns.length === 0) {
    return null;
  }

  // If the session is paused waiting on the user for an approval or question, it is not in TTFT.
  if (pendingApprovals) {
    for (const approval of Object.values(pendingApprovals)) {
      if (approval.session_id === sessionId) return null;
    }
  }
  if (openQuestions) {
    for (const question of Object.values(openQuestions)) {
      if (question.session_id === sessionId) return null;
    }
  }

  // Pick the most recent active run.
  const latestRun = activeRuns.at(-1);
  if (!latestRun) return null;

  // Check whether any visible activity step, assistant message, or card has arrived for this run.
  let seenRunStart = false;
  for (const env of thread.events) {
    const data = env.data;
    const eventRunId =
      "run_id" in data && typeof data.run_id === "string" ? data.run_id : undefined;

    if (env.event === "run.started" && eventRunId === latestRun.run_id) {
      seenRunStart = true;
      continue;
    }

    const belongsToRun = eventRunId === latestRun.run_id || seenRunStart;
    if (!belongsToRun) continue;

    if (
      env.event === "tool.started" ||
      env.event === "tool.completed" ||
      env.event === "subagent.started" ||
      env.event === "subagent.completed" ||
      env.event === "approval.requested" ||
      env.event === "question.requested"
    ) {
      return null;
    }

    if (env.event === "message.created" && "role" in data && data.role === "assistant") {
      return null;
    }
  }

  return latestRun.started_at;
}
