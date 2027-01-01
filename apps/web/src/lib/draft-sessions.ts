import type {
  AgentIdentity,
  CreateSessionCapability,
  CreateSessionRequest,
  SessionContextEntry,
  SessionContextOption,
  SessionOption,
  SessionOptionValue,
  SessionSummary,
} from "@unharness/protocol";

export const LOCAL_DRAFT_SESSION_PREFIX = "draft:";
export const DEFAULT_LOCAL_DRAFT_TITLE = "New Session";

export type LocalDraftCreateRequest = Pick<
  CreateSessionRequest,
  "title" | "agent_id" | "context_id" | "options"
>;

export interface LocalDraftSession {
  id: string;
  title: string;
  createdAt: string;
  createRequest: LocalDraftCreateRequest;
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
    ...(draft.createRequest.title ? { custom_title: true } : {}),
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

/**
 * Resolve draft creation options from backend-declared `create_session.options` and optional
 * overrides, validating value types and select choices so invalid or stale values fall back
 * to the backend default.
 */
export function resolveDraftSessionOptions(
  specOptions: readonly SessionOption[] | undefined,
  overrides?: Readonly<Record<string, SessionOptionValue>>,
): SessionOption[] {
  if (!specOptions || specOptions.length === 0) return [];
  return specOptions.map((opt) => {
    if (!overrides || !Object.hasOwn(overrides, opt.id)) {
      return opt;
    }
    const candidate = overrides[opt.id];
    if (opt.type === "boolean") {
      return typeof candidate === "boolean" ? { ...opt, value: candidate } : opt;
    }
    return typeof candidate === "string" && opt.choices.some((c) => c.value === candidate)
      ? { ...opt, value: candidate }
      : opt;
  });
}

function contextEntriesMatch(
  a: readonly SessionContextEntry[],
  b: readonly SessionContextEntry[],
): boolean {
  if (a.length !== b.length) return false;
  return a.every((entry, idx) => {
    const other = b[idx];
    return other !== undefined && entry.kind === other.kind && entry.value === other.value;
  });
}

export function resolveContextOptionEntries(
  option: SessionContextOption,
): SessionContextEntry[] | undefined {
  if (option.entries && option.entries.length > 0) {
    return option.entries.map((entry) => ({ ...entry }));
  }
  return [{ kind: "other", value: option.label }];
}

export function matchSessionContextOption(
  contexts: readonly SessionContextOption[] | undefined,
  sessionContext?: readonly SessionContextEntry[],
  explicitContextId?: string,
): SessionContextOption | undefined {
  if (!contexts || contexts.length === 0) return undefined;
  if (explicitContextId) {
    const byId = contexts.find((ctx) => ctx.id === explicitContextId);
    if (byId) return byId;
  }
  if (sessionContext && sessionContext.length > 0) {
    const byEntries = contexts.find((ctx) => {
      const candidateEntries = resolveContextOptionEntries(ctx);
      return candidateEntries ? contextEntriesMatch(candidateEntries, sessionContext) : false;
    });
    if (byEntries) return byEntries;
    const byLabel = contexts.find((ctx) =>
      sessionContext.some((entry) => entry.value === ctx.label),
    );
    if (byLabel) return byLabel;
  }
  return contexts[0];
}

export interface DraftSessionSource {
  session?: SessionSummary;
  draft?: LocalDraftSession;
  options?: readonly SessionOption[];
}

export interface BuiltDraftSessionSetup {
  createRequest: LocalDraftCreateRequest;
  agent?: AgentIdentity;
  context?: SessionContextEntry[];
  options: SessionOption[];
}

/**
 * Build initial creation parameters for a new local draft session, inheriting agent, context,
 * and valid option values from an active session on the same backend when available and falling
 * back to the backend's declared defaults.
 */
export function buildDraftSessionSetup(
  spec: CreateSessionCapability | null | undefined,
  source?: DraftSessionSource,
): BuiltDraftSessionSetup {
  const createRequest: LocalDraftCreateRequest = {};
  let agent: AgentIdentity | undefined;
  let context: SessionContextEntry[] | undefined;

  const agents = spec?.agents ?? [];
  if (agents.length > 0) {
    const sourceAgentId = source?.draft?.createRequest.agent_id ?? source?.session?.agent?.id;
    const matchedAgent =
      (sourceAgentId ? agents.find((a) => a.id === sourceAgentId) : undefined) ?? agents[0];
    if (matchedAgent) {
      createRequest.agent_id = matchedAgent.id;
      agent = { id: matchedAgent.id, label: matchedAgent.label };
    }
  }

  const contexts = spec?.contexts ?? [];
  if (contexts.length > 0) {
    const matchedContext = matchSessionContextOption(
      contexts,
      source?.session?.context,
      source?.draft?.createRequest.context_id,
    );
    if (matchedContext) {
      createRequest.context_id = matchedContext.id;
      context = resolveContextOptionEntries(matchedContext);
    }
  }

  const specOptions = spec?.options ?? [];
  let options: SessionOption[] = [];
  if (specOptions.length > 0) {
    const candidateOverrides: Record<string, SessionOptionValue> = {};
    if (source?.draft?.createRequest.options) {
      Object.assign(candidateOverrides, source.draft.createRequest.options);
    }
    if (source?.options) {
      for (const opt of source.options) {
        candidateOverrides[opt.id] = opt.value;
      }
    }
    options = resolveDraftSessionOptions(specOptions, candidateOverrides);
    const resolvedMap: Record<string, SessionOptionValue> = {};
    for (const opt of options) {
      resolvedMap[opt.id] = opt.value;
    }
    createRequest.options = resolvedMap;
  }

  return { createRequest, agent, context, options };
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

/** The stored index, whatever other tabs have put in it. */
function readIndex(backendId: string): LocalDraftSession[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(storageKey(backendId)) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return (parsed as LocalDraftSession[]).filter(
      (item) =>
        typeof item === "object" &&
        item !== null &&
        typeof item.id === "string" &&
        isLocalDraftSessionId(item.id) &&
        typeof item.title === "string" &&
        typeof item.createdAt === "string" &&
        typeof item.createRequest === "object" &&
        item.createRequest !== null,
    );
  } catch {
    // Unreadable storage or a damaged index.
    return [];
  }
}

export function readPersistedLocalDraftSessions(
  backendId: string,
  composerDrafts: Readonly<Record<string, string>>,
): Record<string, LocalDraftSession> {
  const result: Record<string, LocalDraftSession> = {};
  for (const draft of readIndex(backendId)) {
    // Only restore draft sessions that actually have non-empty prompt text.
    if ((composerDrafts[draft.id]?.trim().length ?? 0) > 0) {
      result[draft.id] = draft;
    }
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
    const toPersist = [
      // Another tab's drafts, which this one must not erase, for as long as they have text.
      ...readIndex(backendId).filter(
        (draft) =>
          !(draft.id in localDraftSessions) &&
          localStorage.getItem(`unharness:${backendId}:draft:${draft.id}`)?.trim(),
      ),
      ...Object.values(localDraftSessions).filter(
        (draft) => (composerDrafts[draft.id]?.trim().length ?? 0) > 0,
      ),
    ];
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
