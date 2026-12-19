import type { DurableEventEnvelope, SearchMatch } from "@unharness/protocol";
import { fetchSessionHistory } from "./session-actions";
import {
  type ArtifactRef,
  buildSettledTimeline,
  type SettledTimelineResult,
  type TimelineRow,
} from "./timeline";

export type ThreadSearchMatchSource = "text" | "artifact" | "activity" | "card";

export interface ThreadSearchMatch {
  rowKey: string;
  rowIndex: number;
  rowKind: TimelineRow["kind"];
  messageId?: string;
  startSeq: number;
  endSeq: number;
  matchedIn: ThreadSearchMatchSource;
}

function includesNormalized(value: string | undefined, needle: string): boolean {
  return value !== undefined && value.length > 0 && value.toLowerCase().includes(needle);
}

/**
 * Search settled timeline rows case-insensitively across user/assistant message text,
 * artifact titles (and inline previews), activity summaries/steps, and inline cards.
 *
 * Returns one match entry per matching row in chronological order (oldest -> newest).
 */
export function searchTimelineRows(
  rows: readonly TimelineRow[],
  rawQuery: string,
  artifacts?: Readonly<Record<string, ArtifactRef>>,
): ThreadSearchMatch[] {
  const needle = rawQuery.trim().toLowerCase();
  if (needle.length === 0) {
    return [];
  }

  const matches: ThreadSearchMatch[] = [];

  for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex];
    if (!row) continue;

    switch (row.kind) {
      case "message": {
        if (includesNormalized(row.text, needle)) {
          matches.push({
            rowKey: row.key,
            rowIndex,
            rowKind: row.kind,
            messageId: row.messageId,
            startSeq: row.startSeq,
            endSeq: row.endSeq,
            matchedIn: "text",
          });
          break;
        }
        const matchedArtifact = row.artifactRefs.some(
          (ref) =>
            includesNormalized(ref.title, needle) || includesNormalized(ref.inlinePreview, needle),
        );
        if (matchedArtifact) {
          matches.push({
            rowKey: row.key,
            rowIndex,
            rowKind: row.kind,
            messageId: row.messageId,
            startSeq: row.startSeq,
            endSeq: row.endSeq,
            matchedIn: "artifact",
          });
        }
        break;
      }

      case "activity": {
        let matched = includesNormalized(row.summary, needle);
        let matchedIn: ThreadSearchMatchSource = "activity";

        if (!matched) {
          for (const step of row.steps) {
            if (
              includesNormalized(step.label, needle) ||
              includesNormalized(step.detail?.summary, needle) ||
              includesNormalized(step.detail?.name, needle) ||
              includesNormalized(step.detail?.argsPreview, needle) ||
              includesNormalized(step.detail?.progress, needle) ||
              includesNormalized(step.detail?.thinkingText, needle)
            ) {
              matched = true;
              matchedIn = "activity";
              break;
            }
            const artifactId = step.detail?.artifactId;
            if (artifactId) {
              const ref = artifacts?.[artifactId];
              if (
                includesNormalized(ref?.title, needle) ||
                includesNormalized(ref?.inlinePreview, needle)
              ) {
                matched = true;
                matchedIn = "artifact";
                break;
              }
            }
          }
        }

        if (matched) {
          matches.push({
            rowKey: row.key,
            rowIndex,
            rowKind: row.kind,
            startSeq: row.startSeq,
            endSeq: row.endSeq,
            matchedIn,
          });
        }
        break;
      }

      case "approval": {
        if (includesNormalized(row.approval.title, needle)) {
          matches.push({
            rowKey: row.key,
            rowIndex,
            rowKind: row.kind,
            startSeq: row.startSeq,
            endSeq: row.endSeq,
            matchedIn: "card",
          });
        }
        break;
      }

      case "question": {
        if (includesNormalized(row.question.prompt, needle)) {
          matches.push({
            rowKey: row.key,
            rowIndex,
            rowKind: row.kind,
            startSeq: row.startSeq,
            endSeq: row.endSeq,
            matchedIn: "card",
          });
        }
        break;
      }

      case "marker": {
        break;
      }
    }
  }

  return matches;
}

/**
 * Step a 0-based match index backward (`"prev"`, toward older rows) or forward (`"next"`, toward
 * newer rows) with wrap-around. Returns `-1` when `total <= 0`.
 */
export function stepSearchIndex(
  currentIndex: number,
  total: number,
  direction: "prev" | "next",
): number {
  if (total <= 0) return -1;
  if (currentIndex < 0 || currentIndex >= total) {
    return direction === "prev" ? total - 1 : 0;
  }
  return direction === "prev" ? (currentIndex - 1 + total) % total : (currentIndex + 1) % total;
}

/**
 * Locate the settled timeline row key corresponding to a server `SearchMatch` (`message_id`
 * takes precedence over `seq` range).
 */
export function findRowKeyForSearchMatch(
  rows: readonly TimelineRow[],
  match: { seq: number; message_id?: string },
): string | null {
  if (match.message_id) {
    for (const row of rows) {
      if (row.kind === "message" && row.messageId === match.message_id) {
        return row.key;
      }
    }
  }
  for (const row of rows) {
    if (row.startSeq <= match.seq && match.seq <= row.endSeq) {
      return row.key;
    }
  }
  return null;
}

/**
 * Append paginated server `SearchMatch` items while deduplicating by `(session_id, seq, kind)`.
 */
export function mergeSearchMatches(
  existing: readonly SearchMatch[],
  incoming: readonly SearchMatch[],
): SearchMatch[] {
  if (incoming.length === 0) return [...existing];
  const seen = new Set(existing.map((m) => `${m.session_id}:${m.seq}:${m.kind}`));
  const merged = [...existing];
  for (const match of incoming) {
    const key = `${match.session_id}:${match.seq}:${match.kind}`;
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(match);
    }
  }
  return merged;
}

const SEARCH_HISTORY_PAGE_LIMIT = 100;
const MAX_SEARCH_HISTORY_PAGES = 25;
const AROUND_SEQ_WINDOW_LIMIT = 50;
const AROUND_SEQ_LOOKAHEAD = 25;

export interface SearchHistoryWindowResult {
  readonly events: readonly DurableEventEnvelope[];
  readonly settledResult: SettledTimelineResult;
  readonly targetRowKey: string;
  readonly targetSeq: number;
}

export type JumpToSearchMatchOutcome =
  | { kind: "loaded"; rowKey: string }
  | {
      kind: "prepend";
      rowKey: string;
      events: readonly DurableEventEnvelope[];
      hasMore: boolean;
    }
  | { kind: "window"; window: SearchHistoryWindowResult }
  | { kind: "fallback"; match: SearchMatch };

/**
 * Resolve a server search match against loaded thread events, fetching a bounded
 * around-seq history window only when the match predates loaded history.
 */
export async function resolveSearchMatchJump(options: {
  origin: string;
  sessionId: string;
  match: SearchMatch;
  getThread: () =>
    | {
        events: readonly DurableEventEnvelope[];
        messageStatuses: Readonly<Record<string, "started" | "canceled">>;
      }
    | undefined;
  isStale: () => boolean;
}): Promise<JumpToSearchMatchOutcome | null> {
  const currentThread = options.getThread();
  const currentTimeline = buildSettledTimeline(
    currentThread?.events ?? [],
    currentThread?.messageStatuses,
  );
  const loadedRowKey = findRowKeyForSearchMatch(currentTimeline.rows, options.match);
  if (loadedRowKey !== null) {
    return { kind: "loaded", rowKey: loadedRowKey };
  }

  try {
    const response = await fetchSessionHistory(options.origin, options.sessionId, {
      beforeSeq: options.match.seq + AROUND_SEQ_LOOKAHEAD,
      limit: AROUND_SEQ_WINDOW_LIMIT,
    });
    if (options.isStale()) return null;

    const windowTimeline = buildSettledTimeline(response.events, currentThread?.messageStatuses);
    const windowRowKey = findRowKeyForSearchMatch(windowTimeline.rows, options.match);
    if (windowRowKey === null) {
      return { kind: "fallback", match: options.match };
    }

    const latestThread = options.getThread();
    const oldestLoadedSeq = latestThread?.events[0]?.data.seq;
    const newestFetchedSeq = response.events.at(-1)?.data.seq;

    if (
      oldestLoadedSeq !== undefined &&
      newestFetchedSeq !== undefined &&
      newestFetchedSeq >= oldestLoadedSeq - 1
    ) {
      return {
        kind: "prepend",
        rowKey: windowRowKey,
        events: response.events,
        hasMore: response.has_more,
      };
    }

    return {
      kind: "window",
      window: {
        events: response.events,
        settledResult: windowTimeline,
        targetRowKey: windowRowKey,
        targetSeq: options.match.seq,
      },
    };
  } catch {
    if (options.isStale()) return null;
    return { kind: "fallback", match: options.match };
  }
}

/**
 * Page backwards through older session history until a new client-side search match is
 * discovered or the bounded page budget is exhausted.
 */
export async function loadOlderSearchHistory(options: {
  origin: string;
  sessionId: string;
  query: string;
  getThread: () =>
    | {
        events: readonly DurableEventEnvelope[];
        messageStatuses: Readonly<Record<string, "started" | "canceled">>;
        hasMoreHistory: boolean;
      }
    | undefined;
  prependHistory: (events: readonly DurableEventEnvelope[], hasMore: boolean) => void;
  isStale: () => boolean;
}): Promise<string | null> {
  const initialThread = options.getThread();
  const initialTimeline = buildSettledTimeline(
    initialThread?.events ?? [],
    initialThread?.messageStatuses,
  );
  const seenKeys = new Set(
    searchTimelineRows(initialTimeline.rows, options.query, initialTimeline.artifacts).map(
      (m) => m.rowKey,
    ),
  );

  for (let page = 0; page < MAX_SEARCH_HISTORY_PAGES; page += 1) {
    if (options.isStale()) return null;
    const currentThread = options.getThread();
    if (!currentThread?.hasMoreHistory) return null;
    const oldestSeq = currentThread.events[0]?.data.seq;
    if (!oldestSeq || oldestSeq <= 1) return null;

    const response = await fetchSessionHistory(options.origin, options.sessionId, {
      beforeSeq: oldestSeq,
      limit: SEARCH_HISTORY_PAGE_LIMIT,
    });
    if (options.isStale()) return null;

    options.prependHistory(response.events, response.has_more);

    const updatedThread = options.getThread();
    const updatedTimeline = buildSettledTimeline(
      updatedThread?.events ?? [],
      updatedThread?.messageStatuses,
    );
    const allMatches = searchTimelineRows(
      updatedTimeline.rows,
      options.query,
      updatedTimeline.artifacts,
    );
    const newMatches = allMatches.filter((m) => !seenKeys.has(m.rowKey));
    const newestNewMatch = newMatches.at(-1);
    if (newestNewMatch) {
      return newestNewMatch.rowKey;
    }
    if (!response.has_more || response.events.length === 0) {
      return null;
    }
  }
  return null;
}
