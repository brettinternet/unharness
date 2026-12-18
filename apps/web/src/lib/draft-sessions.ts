import type {
  AgentIdentity,
  CreateSessionRequest,
  SessionContextEntry,
  SessionSummary,
} from "@unharness/protocol";

export const LOCAL_DRAFT_SESSION_PREFIX = "draft:";
export const DEFAULT_LOCAL_DRAFT_TITLE = "New Session";

export interface LocalDraftSession {
  id: string;
  title: string;
  createdAt: string;
  createRequest: Omit<CreateSessionRequest, "idempotency_key" | "initial_message">;
  agent?: AgentIdentity;
  context?: SessionContextEntry[];
}

export function isLocalDraftSessionId(sessionId: string): boolean {
  return sessionId.startsWith(LOCAL_DRAFT_SESSION_PREFIX);
}

export function localDraftToSessionSummary(draft: LocalDraftSession): SessionSummary {
  return {
    id: draft.id,
    title: draft.title,
    status: "idle",
    ...(draft.agent ? { agent: draft.agent } : {}),
    ...(draft.context && draft.context.length > 0 ? { context: draft.context } : {}),
    unread_count: 0,
    pending_approvals: 0,
    open_questions: 0,
    updated_at: draft.createdAt,
    epoch: "draft",
    last_seq: 0,
    read_seq: 0,
  };
}

export function mergeSessionsWithLocalDrafts(
  sessions: Readonly<Record<string, SessionSummary>>,
  localDraftSessions?: Readonly<Record<string, LocalDraftSession>>,
): Record<string, SessionSummary> {
  if (!localDraftSessions) return { ...sessions };
  const draftEntries = Object.values(localDraftSessions);
  if (draftEntries.length === 0) return { ...sessions };
  const merged: Record<string, SessionSummary> = { ...sessions };
  for (const draft of draftEntries) {
    if (!(draft.id in merged)) {
      merged[draft.id] = localDraftToSessionSummary(draft);
    }
  }
  return merged;
}

function storageKey(backendId: string): string {
  return `unharness:${backendId}:draft-sessions`;
}

export function readPersistedLocalDraftSessions(
  backendId: string,
  composerDrafts: Readonly<Record<string, string>>,
): Record<string, LocalDraftSession> {
  const result: Record<string, LocalDraftSession> = {};
  try {
    if (typeof localStorage === "undefined") return result;
    const raw = localStorage.getItem(storageKey(backendId));
    if (!raw) return result;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return result;
    for (const item of parsed) {
      if (
        typeof item === "object" &&
        item !== null &&
        typeof (item as LocalDraftSession).id === "string" &&
        isLocalDraftSessionId((item as LocalDraftSession).id) &&
        typeof (item as LocalDraftSession).title === "string" &&
        typeof (item as LocalDraftSession).createdAt === "string" &&
        typeof (item as LocalDraftSession).createRequest === "object" &&
        (item as LocalDraftSession).createRequest !== null
      ) {
        const draft = item as LocalDraftSession;
        // Only restore draft sessions that actually have non-empty prompt text.
        if ((composerDrafts[draft.id]?.trim().length ?? 0) > 0) {
          result[draft.id] = draft;
        }
      }
    }
  } catch {
    // Ignore storage/parse errors.
  }
  return result;
}

export function writePersistedLocalDraftSessions(
  backendId: string,
  localDraftSessions: Readonly<Record<string, LocalDraftSession>>,
  composerDrafts: Readonly<Record<string, string>>,
): void {
  try {
    if (typeof localStorage === "undefined") return;
    const toPersist = Object.values(localDraftSessions).filter(
      (draft) => (composerDrafts[draft.id]?.trim().length ?? 0) > 0,
    );
    if (toPersist.length === 0) {
      localStorage.removeItem(storageKey(backendId));
    } else {
      localStorage.setItem(storageKey(backendId), JSON.stringify(toPersist));
    }
  } catch {
    // Ignore quota or private-mode errors.
  }
}

export function clearPersistedLocalDraftSessions(backendId: string): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.removeItem(storageKey(backendId));
  } catch {
    // Ignore storage errors.
  }
}
