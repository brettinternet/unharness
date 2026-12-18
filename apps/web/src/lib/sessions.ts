import type {
  ApprovalRequest,
  QuestionRequest,
  SessionContextEntry,
  SessionSummary,
} from "@unharness/protocol";

export type SessionStateKind = "working" | "waiting" | "needs_you" | "error" | "unread" | "idle";

export type SessionStateShape = "quadrant" | "clock" | "pause" | "cross" | "solid" | "hollow";

export interface SessionStateMarkInfo {
  kind: SessionStateKind;
  shape: SessionStateShape;
  label: string;
}

/**
 * Map a session's status and counts to a single colorblind-safe geometric state mark.
 * Priority: Needs You (action required) > Error > Waiting > Working > Unread > Idle.
 */
export function resolveSessionStateMark(input: {
  status: SessionSummary["status"];
  needsYouCount: number;
  unreadCount: number;
}): SessionStateMarkInfo {
  if (input.needsYouCount > 0) {
    return { kind: "needs_you", shape: "pause", label: "Needs you" };
  }
  if (input.status === "error") {
    return { kind: "error", shape: "cross", label: "Error" };
  }
  if (input.status === "waiting") {
    return { kind: "waiting", shape: "clock", label: "Waiting" };
  }
  if (input.status === "working") {
    return { kind: "working", shape: "quadrant", label: "Working" };
  }
  if (input.unreadCount > 0) {
    return { kind: "unread", shape: "solid", label: "Unread" };
  }
  return { kind: "idle", shape: "hollow", label: "Idle" };
}

export interface SessionListItem {
  backendId?: string;
  backendName?: string;
  isHome?: boolean;
  session: SessionSummary;
  pinned: boolean;
  needsYouCount: number;
  recencyKey: string;
}

export interface OrderedSessions {
  durable: SessionListItem[];
  pinned: SessionListItem[];
  recent: SessionListItem[];
  all: SessionListItem[];
  archived: SessionListItem[];
  allIncludingArchived: SessionListItem[];
}

export interface SessionMetadataVisibility {
  showAgent: boolean;
  showContext: boolean;
}

/**
 * Format a concise single-line summary of a session's working context entries
 * (preferring repo/cwd + branch, falling back to first entry's label/value).
 */
export function formatSessionContext(context?: readonly SessionContextEntry[]): string {
  if (!context || context.length === 0) return "";
  const repo = context.find((entry) => entry.kind === "repo");
  const cwd = context.find((entry) => entry.kind === "cwd");
  const branch = context.find((entry) => entry.kind === "branch");
  const primary = repo ?? cwd;
  if (primary) {
    const base = primary.label ?? primary.value;
    if (branch) {
      return `${base} (${branch.label ?? branch.value})`;
    }
    return base;
  }
  const first = context[0];
  return first ? (first.label ?? first.value) : "";
}

/**
 * Show agent and context metadata on session rows ONLY when the listed sessions
 * differ in them, so a single-assistant backend looks identical to today.
 */
export function computeSessionMetadataVisibility(
  sessions: readonly SessionSummary[],
): SessionMetadataVisibility {
  if (sessions.length <= 1) {
    return { showAgent: false, showContext: false };
  }
  const agents = new Set<string>();
  let anyAgent = false;
  const contexts = new Set<string>();
  let anyContext = false;

  for (const session of sessions) {
    const agentKey = session.agent?.id ?? "";
    if (agentKey !== "") anyAgent = true;
    agents.add(agentKey);

    const ctxKey = formatSessionContext(session.context);
    if (ctxKey !== "") anyContext = true;
    contexts.add(ctxKey);
  }

  return {
    showAgent: anyAgent && agents.size > 1,
    showContext: anyContext && contexts.size > 1,
  };
}

export function countNeedsYouBySession(
  pendingApprovals: Readonly<Record<string, ApprovalRequest>>,
  openQuestions: Readonly<Record<string, QuestionRequest>>,
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const approval of Object.values(pendingApprovals)) {
    counts[approval.session_id] = (counts[approval.session_id] ?? 0) + 1;
  }
  for (const question of Object.values(openQuestions)) {
    counts[question.session_id] = (counts[question.session_id] ?? 0) + 1;
  }
  return counts;
}

function compareRecencyDesc(a: SessionListItem, b: SessionListItem): number {
  if (a.recencyKey !== b.recencyKey) {
    return a.recencyKey > b.recencyKey ? -1 : 1;
  }
  return a.session.id.localeCompare(b.session.id);
}

function compareDurableSessions(a: SessionListItem, b: SessionListItem): number {
  const aHomeDefault = a.isHome !== false && a.session.default === true ? 1 : 0;
  const bHomeDefault = b.isHome !== false && b.session.default === true ? 1 : 0;
  if (aHomeDefault !== bHomeDefault) {
    return bHomeDefault - aHomeDefault;
  }
  const aHome = a.isHome !== false ? 1 : 0;
  const bHome = b.isHome !== false ? 1 : 0;
  if (aHome !== bHome) {
    return bHome - aHome;
  }
  const aDefault = a.session.default === true ? 1 : 0;
  const bDefault = b.session.default === true ? 1 : 0;
  if (aDefault !== bDefault) {
    return bDefault - aDefault;
  }
  return compareRecencyDesc(a, b);
}

/**
 * Order sessions into Durable (`durable: true`, anchored at top above ephemeral threads),
 * client-local Pinned (in pin order), Recent (stable recency descending), and Archived.
 * Because `sessionRecency` is frozen on first observation, rows never change group or position
 * when runs start or stop (`docs/design.md` §2).
 */
export function orderSessions(
  sessions: Readonly<Record<string, SessionSummary>>,
  pinnedSessionIds: readonly string[],
  sessionRecency: Readonly<Record<string, string>>,
  needsYouBySession: Readonly<Record<string, number>> = {},
): OrderedSessions {
  const pinnedIndex = new Map<string, number>();
  pinnedSessionIds.forEach((id, index) => {
    if (!pinnedIndex.has(id)) pinnedIndex.set(id, index);
  });

  const durable: SessionListItem[] = [];
  const pinned: SessionListItem[] = [];
  const recent: SessionListItem[] = [];
  const archived: SessionListItem[] = [];

  for (const session of Object.values(sessions)) {
    const isDurable = session.durable === true;
    const isPinned = !isDurable && pinnedIndex.has(session.id);
    const liveNeedsYou = needsYouBySession[session.id] ?? 0;
    const summaryNeedsYou = (session.pending_approvals ?? 0) + (session.open_questions ?? 0);
    const item: SessionListItem = {
      session,
      pinned: isPinned,
      needsYouCount: session.archived ? 0 : Math.max(liveNeedsYou, summaryNeedsYou),
      recencyKey: session.archived
        ? (session.archived_at ?? sessionRecency[session.id] ?? session.updated_at)
        : (sessionRecency[session.id] ?? session.updated_at),
    };
    if (session.archived) {
      archived.push(item);
    } else if (isDurable) {
      durable.push(item);
    } else if (isPinned) {
      pinned.push(item);
    } else {
      recent.push(item);
    }
  }

  durable.sort(compareDurableSessions);
  pinned.sort((a, b) => {
    const ai = pinnedIndex.get(a.session.id) ?? 0;
    const bi = pinnedIndex.get(b.session.id) ?? 0;
    return ai - bi;
  });
  recent.sort(compareRecencyDesc);
  archived.sort(compareRecencyDesc);

  const active = [...durable, ...pinned, ...recent];

  return {
    durable,
    pinned,
    recent,
    all: active,
    archived,
    allIncludingArchived: [...active, ...archived],
  };
}

export interface MultiBackendSessionsInput {
  backendId: string;
  displayName: string;
  isHome?: boolean;
  sessions: Readonly<Record<string, SessionSummary>>;
  pinnedSessionIds: readonly string[];
  sessionRecency: Readonly<Record<string, string>>;
  pendingApprovals: Readonly<Record<string, ApprovalRequest>>;
  openQuestions: Readonly<Record<string, QuestionRequest>>;
}

/**
 * Merge and order sessions across multiple connected backends (durable first, then pinned,
 * then recency), optionally filtering to a single `filterBackendId`.
 */
export function orderMultiBackendSessions(
  backends: readonly MultiBackendSessionsInput[],
  filterBackendId: string | null = null,
): OrderedSessions {
  const durable: SessionListItem[] = [];
  const pinned: SessionListItem[] = [];
  const recent: SessionListItem[] = [];
  const archived: SessionListItem[] = [];

  for (const backend of backends) {
    if (filterBackendId && backend.backendId !== filterBackendId) continue;
    const needsYouBySession = countNeedsYouBySession(
      backend.pendingApprovals,
      backend.openQuestions,
    );
    const ordered = orderSessions(
      backend.sessions,
      backend.pinnedSessionIds,
      backend.sessionRecency,
      needsYouBySession,
    );
    const tag = (item: SessionListItem): SessionListItem => ({
      ...item,
      backendId: backend.backendId,
      backendName: backend.displayName,
      isHome: backend.isHome,
    });
    for (const item of ordered.durable) durable.push(tag(item));
    for (const item of ordered.pinned) pinned.push(tag(item));
    for (const item of ordered.recent) recent.push(tag(item));
    for (const item of ordered.archived) archived.push(tag(item));
  }

  durable.sort(compareDurableSessions);
  recent.sort(compareRecencyDesc);
  archived.sort(compareRecencyDesc);

  const active = [...durable, ...pinned, ...recent];
  return {
    durable,
    pinned,
    recent,
    all: active,
    archived,
    allIncludingArchived: [...active, ...archived],
  };
}

export function filterSessions(
  items: readonly SessionListItem[],
  query: string,
): SessionListItem[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return [...items];
  return items.filter((item) => {
    if (
      item.session.title.toLowerCase().includes(normalized) ||
      item.session.id.toLowerCase().includes(normalized)
    ) {
      return true;
    }
    if (item.backendName?.toLowerCase().includes(normalized)) {
      return true;
    }
    if (item.session.agent?.label.toLowerCase().includes(normalized)) {
      return true;
    }
    const ctx = formatSessionContext(item.session.context);
    return ctx.toLowerCase().includes(normalized);
  });
}
