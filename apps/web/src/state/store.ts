import type {
  ActiveRun,
  ApprovalRequest,
  BusyMode,
  Capabilities,
  CommandInfo,
  DurableEventEnvelope,
  InfoResponse,
  QuestionRequest,
  Scope,
  SessionOption,
  SessionSummary,
} from "@unharness/protocol";
import { create } from "zustand";
import { clearDraftEdits, purgeArtifactCache } from "../lib/artifact-helpers";
import { type ComposerAttachment, revokeAttachmentPreviews } from "../lib/attachment-helpers";
import { getBackendAuth, registerOriginAuthResolver } from "../lib/auth";
import {
  clearPersistedLocalDraftSessions,
  DEFAULT_LOCAL_DRAFT_TITLE,
  isLocalDraftSessionId,
  type LocalDraftSession,
  readPersistedLocalDraftSessions,
  writePersistedLocalDraftSessions,
} from "../lib/draft-sessions";
import type { OpenTarget } from "../lib/open-target";
import { isPlanCompleted } from "../lib/plan-helpers";
import { type AppRoute, getRouteSessionId } from "../lib/router";
import type { ShareTargetPayload } from "../lib/share-target";
import {
  type PersistedBackendCacheRecord,
  type PersistedBackendRecord,
  type PersistedOutboxRecord,
  type PersistedThreadRecord,
  savePersistedDraft,
} from "../lib/storage";
import {
  applyLiveDeltaBatchToThread,
  type ConnectionState,
  createEmptyThreadState,
  type DockItem,
  deriveDockItems,
  hasDurableMessageByKey,
  type LiveDeltaItem,
  MAX_PERSISTED_THREAD_EVENTS,
  type OptimisticMessage,
  prependHistoryToThread,
  reduceBackendEvent,
  type StreamReducerAction,
  type ThreadState,
  trimThreadEventsToTail,
} from "./reducer";

export type {
  ConnectionState,
  DockItem,
  LiveCallEndInfo,
  LiveCallState,
  LiveDeltaItem,
  LiveDraft,
  LiveToolProgress,
  LiveTranscriptLine,
  OptimisticMessage,
  OptimisticMessageStatus,
  StreamReducerAction,
  ThreadState,
} from "./reducer";

export interface ArtifactTarget {
  backendId?: string;
  sessionId: string;
  artifactId: string;
}

export interface BackendState {
  backendId: string;
  origin: string;
  isHome: boolean;
  bearerToken?: string | null;
  displayName: string;
  version?: string | null;
  deviceId: string | null;
  scopes: Scope[];
  capabilities: Capabilities;
  commands: CommandInfo[];
  defaultBusyMode: BusyMode;
  maxAttachmentBytes: number | null;
  acceptedAttachmentTypes: string[] | null;
  connectionState: ConnectionState;
  connectionRetrying?: boolean;
  activeSessionId: string;
  sessionsLoaded?: boolean;
  pinnedSessionIds: string[];
  sessionRecency: Record<string, string>;
  sessions: Record<string, SessionSummary>;
  localDraftSessions: Record<string, LocalDraftSession>;
  threads: Record<string, ThreadState>;
  pendingApprovals: Record<string, ApprovalRequest>;
  openQuestions: Record<string, QuestionRequest>;
  composerDrafts: Record<string, string>;
  composerAttachments: Record<string, ComposerAttachment[]>;
  composerErrors: Record<string, string | null>;
  dockItems: DockItem[];
}

export type BootstrapPhase = "booting" | "ready" | "unpaired" | "insecure_transport";

export interface HydrateBackendOptions {
  cache?: PersistedBackendCacheRecord | null;
  threads?: PersistedThreadRecord[];
  outbox?: PersistedOutboxRecord[];
  connectionState?: ConnectionState;
}

export interface AppStoreState {
  phase: BootstrapPhase;
  transportError: string | null;
  homeBackendId: string | null;
  /** Currently viewed backend ID (defaults to `homeBackendId`). */
  activeBackendId: string | null;
  /** All client state is keyed by `backendId`; secondary backends attach here. */
  backends: Record<string, BackendState>;
  /** Ephemeral in-memory pairing code extracted from `#pair=`; never persisted. */
  pendingPairCode: string | null;
  pairConfirmationOpen: boolean;
  pairBusy: boolean;
  pairError: string | null;
  pairRetryAfterUntil: number | null;
  unpairBusy: boolean;
  unpairError: string | null;
  liveAnnouncement: string;
  /** Current client path route (`/`, `/settings`, `/s/<id>`, `/s/<id>/<target>`, `/s/<id>/artifacts/<id>`). */
  route: AppRoute;
  /** Target from `/s/<session_id>/<target_id>`, `#open=`, or SW `notificationclick` postMessage. */
  pendingOpenTarget: OpenTarget | null;
  /** Target from `/s/<session_id>/artifacts/<artifact_id>` deep link. */
  pendingArtifactTarget: ArtifactTarget | null;
  /** Payload from PWA Web Share Target (`POST /share-target` or `GET /share-target?...`). */
  pendingSharePayload: ShareTargetPayload | null;

  setPhase: (phase: BootstrapPhase) => void;
  setTransportError: (message: string | null) => void;
  hydrateBackend: (
    record: PersistedBackendRecord,
    drafts: Record<string, string>,
    options?: ConnectionState | HydrateBackendOptions,
  ) => void;
  hydrateThread: (backendId: string, record: PersistedThreadRecord) => void;
  upsertHomeBackendFromInfo: (
    origin: string,
    info: InfoResponse,
    options?: { deviceId?: string | null; connectionState?: ConnectionState },
  ) => BackendState;
  upsertSecondaryBackendFromInfo: (
    origin: string,
    info: InfoResponse,
    options: { bearerToken: string; deviceId?: string | null; connectionState?: ConnectionState },
  ) => BackendState;
  setActiveBackend: (backendId: string, sessionId?: string) => void;
  applyStreamEvent: (backendId: string, action: StreamReducerAction) => void;
  applyLiveDeltaBatch: (
    backendId: string,
    sessionId: string,
    deltas: readonly LiveDeltaItem[],
  ) => void;
  prependThreadHistory: (
    backendId: string,
    sessionId: string,
    events: readonly DurableEventEnvelope[],
    hasMore: boolean,
  ) => void;
  trimThreadToTail: (backendId: string, sessionId: string, maxEvents?: number) => void;
  clearLiveCall: (backendId: string, sessionId: string, callId: string) => void;
  setActiveSession: (backendId: string, sessionId: string) => void;
  addLocalDraftSession: (backendId: string, draft: LocalDraftSession) => void;
  updateLocalDraftSession: (
    backendId: string,
    sessionId: string,
    updater: (current: LocalDraftSession) => LocalDraftSession,
  ) => void;
  renameLocalDraftSession: (backendId: string, sessionId: string, title: string | null) => void;
  removeLocalDraftSession: (
    backendId: string,
    sessionId: string,
    options?: { revokePreviews?: boolean },
  ) => void;
  togglePinnedSession: (backendId: string, sessionId: string) => void;
  setConnectionState: (backendId: string, connectionState: ConnectionState) => void;
  setConnectionRetrying: (backendId: string, retrying: boolean) => void;
  setComposerDraft: (backendId: string, sessionId: string, text: string) => void;
  addComposerAttachments: (
    backendId: string,
    sessionId: string,
    attachments: readonly ComposerAttachment[],
  ) => void;
  removeComposerAttachment: (backendId: string, sessionId: string, attachmentId: string) => void;
  clearComposerAttachments: (
    backendId: string,
    sessionId: string,
    options?: { revokePreviews?: boolean },
  ) => void;
  setComposerError: (backendId: string, sessionId: string, message: string | null) => void;
  setSessionOptions: (
    backendId: string,
    sessionId: string,
    options: readonly SessionOption[],
    bumpVersion?: boolean,
  ) => void;
  addOptimisticMessage: (backendId: string, sessionId: string, message: OptimisticMessage) => void;
  updateOptimisticMessage: (
    backendId: string,
    sessionId: string,
    idempotencyKey: string,
    patch: Partial<Pick<OptimisticMessage, "status" | "messageId" | "disposition" | "error">>,
  ) => void;
  removeOptimisticMessage: (backendId: string, sessionId: string, idempotencyKey: string) => void;
  setPendingPair: (code: string | null, requireConfirmation?: boolean) => void;
  setPairBusy: (busy: boolean) => void;
  setPairError: (message: string | null) => void;
  setPairRetryAfterUntil: (untilMs: number | null) => void;
  setUnpairBusy: (busy: boolean) => void;
  setUnpairError: (message: string | null) => void;
  setRoute: (route: AppRoute) => void;
  setPendingOpenTarget: (target: OpenTarget | null) => void;
  setPendingArtifactTarget: (target: ArtifactTarget | null) => void;
  setPendingSharePayload: (payload: ShareTargetPayload | null) => void;
  announce: (message: string) => void;
  purgeBackend: (backendId: string) => void;
  resetAll: () => void;
}

export const DEFAULT_SESSION_ID = "default";

const INITIAL_STATE = {
  phase: "booting" as BootstrapPhase,
  transportError: null as string | null,
  homeBackendId: null as string | null,
  activeBackendId: null as string | null,
  backends: {} as Record<string, BackendState>,
  pendingPairCode: null as string | null,
  pairConfirmationOpen: false,
  pairBusy: false,
  pairError: null as string | null,
  pairRetryAfterUntil: null as number | null,
  unpairBusy: false,
  unpairError: null as string | null,
  liveAnnouncement: "",
  route: { kind: "root" } as AppRoute,
  pendingOpenTarget: null as OpenTarget | null,
  pendingArtifactTarget: null as ArtifactTarget | null,
  pendingSharePayload: null as ShareTargetPayload | null,
};

export function fromPersistedThreadRecord(record: PersistedThreadRecord): ThreadState {
  const activeRuns: Record<string, ActiveRun> = {};
  for (const run of record.activeRuns ?? []) {
    activeRuns[run.run_id] = run;
  }
  const events = record.events ?? [];
  return {
    ...createEmptyThreadState(record.sessionId),
    epoch: record.epoch,
    lastSeq: record.lastSeq,
    lastEventId: record.lastEventId,
    events,
    activeRuns,
    messageStatuses: { ...(record.messageStatuses ?? {}) },
    hasMoreHistory: (events[0]?.data.seq ?? 1) > 1,
  };
}

export const useAppStore = create<AppStoreState>((set, get) => ({
  ...INITIAL_STATE,

  setPhase: (phase) => set({ phase }),

  setTransportError: (transportError) =>
    set({
      transportError,
      phase: transportError ? "insecure_transport" : get().phase,
    }),

  hydrateBackend: (record, drafts, options) =>
    set((state) => {
      const normalized: HydrateBackendOptions =
        typeof options === "string" ? { connectionState: options } : (options ?? {});
      const connectionState = normalized.connectionState ?? "reconnecting";
      const existing = state.backends[record.backendId];

      const sessions: Record<string, SessionSummary> = { ...(existing?.sessions ?? {}) };
      for (const summary of normalized.cache?.sessions ?? []) {
        sessions[summary.id] = summary;
      }

      const pendingApprovals: Record<string, ApprovalRequest> = {
        ...(existing?.pendingApprovals ?? {}),
      };
      for (const appr of normalized.cache?.pendingApprovals ?? []) {
        pendingApprovals[appr.approval_id] = appr;
      }

      const openQuestions: Record<string, QuestionRequest> = {
        ...(existing?.openQuestions ?? {}),
      };
      for (const q of normalized.cache?.openQuestions ?? []) {
        openQuestions[q.question_id] = q;
      }

      const threads: Record<string, ThreadState> = { ...(existing?.threads ?? {}) };
      for (const threadRecord of normalized.threads ?? []) {
        if (!(threadRecord.sessionId in threads)) {
          threads[threadRecord.sessionId] = fromPersistedThreadRecord(threadRecord);
        }
      }

      for (const item of normalized.outbox ?? []) {
        const current = threads[item.sessionId] ?? createEmptyThreadState(item.sessionId);
        if (
          hasDurableMessageByKey(current.events, item.idempotencyKey) ||
          current.optimisticMessages.some((m) => m.idempotencyKey === item.idempotencyKey)
        ) {
          continue;
        }
        threads[item.sessionId] = {
          ...current,
          optimisticMessages: [
            ...current.optimisticMessages,
            {
              idempotencyKey: item.idempotencyKey,
              sessionId: item.sessionId,
              text: item.text,
              attachmentNames: item.attachments?.map((a) => a.name),
              attachments: item.attachments,
              mode: item.mode,
              replyTo: item.replyTo,
              optionIds: item.optionIds,
              answers: item.answers,
              answerNote: item.answerNote,
              clientContext: item.clientContext,
              createdAt: item.createdAt,
              status: item.error ? "failed" : "waiting",
              error: item.error,
            },
          ],
        };
      }

      const routeSessionId = getRouteSessionId(state.route);
      const activeSessionId =
        routeSessionId ?? record.activeSessionId ?? existing?.activeSessionId ?? DEFAULT_SESSION_ID;
      const pinnedSessionIds = record.pinnedSessionIds ?? existing?.pinnedSessionIds ?? [];
      const sessionRecency: Record<string, string> = { ...(existing?.sessionRecency ?? {}) };
      for (const s of Object.values(sessions)) {
        if (!(s.id in sessionRecency)) {
          sessionRecency[s.id] = s.updated_at;
        }
      }

      const mergedDrafts = { ...drafts, ...(existing?.composerDrafts ?? {}) };
      const restoredLocalDrafts = readPersistedLocalDraftSessions(record.backendId, mergedDrafts);
      const localDraftSessions = {
        ...restoredLocalDrafts,
        ...(existing?.localDraftSessions ?? {}),
      };

      const tabDraft =
        state.route.kind === "root" ? (globalThis.history?.state as string | null) : null;
      const openDraft = tabDraft && tabDraft in localDraftSessions ? tabDraft : null;

      const baseBackend: BackendState = {
        backendId: record.backendId,
        origin: record.origin,
        isHome: record.isHome,
        bearerToken: record.isHome ? null : (record.bearerToken ?? existing?.bearerToken ?? null),
        displayName: record.displayName,
        version: record.version !== undefined ? record.version : (existing?.version ?? null),
        deviceId: record.deviceId,
        scopes: record.scopes,
        capabilities: record.capabilities,
        commands: record.commands,
        defaultBusyMode: record.defaultBusyMode,
        maxAttachmentBytes: record.maxAttachmentBytes ?? existing?.maxAttachmentBytes ?? null,
        acceptedAttachmentTypes:
          record.acceptedAttachmentTypes !== undefined
            ? record.acceptedAttachmentTypes
            : (existing?.acceptedAttachmentTypes ?? null),
        connectionState,
        connectionRetrying: false,
        activeSessionId: openDraft ?? activeSessionId,
        sessionsLoaded: existing?.sessionsLoaded ?? false,
        pinnedSessionIds,
        sessionRecency,
        sessions,
        localDraftSessions,
        threads,
        pendingApprovals,
        openQuestions,
        composerDrafts: mergedDrafts,
        composerAttachments: existing?.composerAttachments ?? {},
        composerErrors: existing?.composerErrors ?? {},
        dockItems: [],
      };

      const nextBackend: BackendState = {
        ...baseBackend,
        dockItems: deriveDockItems(baseBackend),
      };

      return {
        homeBackendId: record.isHome ? record.backendId : state.homeBackendId,
        activeBackendId: openDraft
          ? record.backendId
          : (state.activeBackendId ?? (record.isHome ? record.backendId : state.homeBackendId)),
        backends: {
          ...state.backends,
          [record.backendId]: nextBackend,
        },
      };
    }),

  hydrateThread: (backendId, record) =>
    set((state) => {
      const existing = state.backends[backendId];
      if (!existing) return state;
      const currentThread = existing.threads[record.sessionId];
      if (currentThread && currentThread.lastSeq >= record.lastSeq) {
        return state;
      }
      const nextBackend: BackendState = {
        ...existing,
        threads: {
          ...existing.threads,
          [record.sessionId]: fromPersistedThreadRecord(record),
        },
      };
      return {
        backends: {
          ...state.backends,
          [backendId]: {
            ...nextBackend,
            dockItems: deriveDockItems(nextBackend),
          },
        },
      };
    }),

  upsertHomeBackendFromInfo: (origin, info, options) => {
    const existing = get().backends[info.backend_id];
    const route = get().route;
    const routeSessionId =
      !("backendId" in route) || !route.backendId || route.backendId === info.backend_id
        ? getRouteSessionId(route)
        : null;
    const nextBackend: BackendState = {
      backendId: info.backend_id,
      origin,
      isHome: true,
      bearerToken: null,
      displayName: info.display_name,
      version: info.version ?? null,
      deviceId: options?.deviceId ?? existing?.deviceId ?? null,
      scopes: info.scopes,
      capabilities: info.capabilities,
      commands: info.commands ?? [],
      defaultBusyMode: info.default_busy_mode ?? "steer",
      maxAttachmentBytes: info.max_attachment_bytes ?? null,
      acceptedAttachmentTypes:
        info.accepted_attachment_types !== undefined ? [...info.accepted_attachment_types] : null,
      connectionState: options?.connectionState ?? existing?.connectionState ?? "live",
      connectionRetrying: false,
      activeSessionId: routeSessionId ?? existing?.activeSessionId ?? DEFAULT_SESSION_ID,
      sessionsLoaded: existing?.sessionsLoaded ?? false,
      pinnedSessionIds: existing?.pinnedSessionIds ?? [],
      sessionRecency: existing?.sessionRecency ?? {},
      sessions: existing?.sessions ?? {},
      localDraftSessions: existing?.localDraftSessions ?? {},
      threads: existing?.threads ?? {},
      pendingApprovals: existing?.pendingApprovals ?? {},
      openQuestions: existing?.openQuestions ?? {},
      composerDrafts: existing?.composerDrafts ?? {},
      composerAttachments: existing?.composerAttachments ?? {},
      composerErrors: existing?.composerErrors ?? {},
      dockItems: existing?.dockItems ?? [],
    };
    set((state) => ({
      phase: "ready",
      homeBackendId: info.backend_id,
      activeBackendId: state.activeBackendId ?? info.backend_id,
      pairError: null,
      backends: {
        ...state.backends,
        [info.backend_id]: nextBackend,
      },
    }));
    return nextBackend;
  },

  upsertSecondaryBackendFromInfo: (origin, info, options) => {
    const existing = get().backends[info.backend_id];
    const route = get().route;
    const routeSessionId =
      "backendId" in route && route.backendId === info.backend_id ? getRouteSessionId(route) : null;
    const nextBackend: BackendState = {
      backendId: info.backend_id,
      origin,
      isHome: false,
      bearerToken: options.bearerToken,
      displayName: info.display_name,
      version: info.version ?? null,
      deviceId: options.deviceId ?? existing?.deviceId ?? null,
      scopes: info.scopes,
      capabilities: info.capabilities,
      commands: info.commands ?? [],
      defaultBusyMode: info.default_busy_mode ?? "steer",
      maxAttachmentBytes: info.max_attachment_bytes ?? null,
      acceptedAttachmentTypes:
        info.accepted_attachment_types !== undefined ? [...info.accepted_attachment_types] : null,
      connectionState: options.connectionState ?? existing?.connectionState ?? "live",
      connectionRetrying: false,
      activeSessionId: routeSessionId ?? existing?.activeSessionId ?? DEFAULT_SESSION_ID,
      sessionsLoaded: existing?.sessionsLoaded ?? false,
      pinnedSessionIds: existing?.pinnedSessionIds ?? [],
      sessionRecency: existing?.sessionRecency ?? {},
      sessions: existing?.sessions ?? {},
      localDraftSessions: existing?.localDraftSessions ?? {},
      threads: existing?.threads ?? {},
      pendingApprovals: existing?.pendingApprovals ?? {},
      openQuestions: existing?.openQuestions ?? {},
      composerDrafts: existing?.composerDrafts ?? {},
      composerAttachments: existing?.composerAttachments ?? {},
      composerErrors: existing?.composerErrors ?? {},
      dockItems: existing?.dockItems ?? [],
    };
    set((state) => ({
      backends: {
        ...state.backends,
        [info.backend_id]: nextBackend,
      },
    }));
    return nextBackend;
  },

  setActiveBackend: (backendId, sessionId) =>
    set((state) => {
      const target = state.backends[backendId];
      if (!target) return state;
      if (sessionId && target.activeSessionId !== sessionId) {
        const nextBackend: BackendState = {
          ...target,
          activeSessionId: sessionId,
        };
        return {
          activeBackendId: backendId,
          backends: {
            ...state.backends,
            [backendId]: {
              ...nextBackend,
              dockItems: deriveDockItems(nextBackend),
            },
          },
        };
      }
      return { activeBackendId: backendId };
    }),

  applyStreamEvent: (backendId, action) =>
    set((state) => {
      const existing = state.backends[backendId];
      if (!existing) return state;
      const updated = reduceBackendEvent(existing, action);
      if (updated === existing) return state;

      // Announce new approvals and questions via the polite live region (`docs/design.md` §10).
      let liveAnnouncement = state.liveAnnouncement;
      if (action.event.known) {
        if (
          action.event.event === "approval.requested" &&
          !(action.event.data.approval_id in existing.pendingApprovals)
        ) {
          liveAnnouncement = `Approval needed: ${action.event.data.title}`;
        } else if (
          action.event.event === "question.requested" &&
          !(action.event.data.question_id in existing.openQuestions)
        ) {
          liveAnnouncement = `Question: ${action.event.data.prompt}`;
        } else if (
          action.stream === "session" &&
          action.event.event === "plan.updated" &&
          action.sessionId === updated.activeSessionId
        ) {
          const prevPlan = existing.threads[action.sessionId]?.plan ?? null;
          const nextPlan = action.event.data;
          const wasCompleted =
            prevPlan !== null && prevPlan.plan_id === nextPlan.plan_id && isPlanCompleted(prevPlan);
          if (!wasCompleted && isPlanCompleted(nextPlan)) {
            liveAnnouncement = nextPlan.title
              ? `Plan completed: ${nextPlan.title}`
              : "Plan completed";
          }
        }
      }

      return {
        liveAnnouncement,
        backends: {
          ...state.backends,
          [backendId]: updated,
        },
      };
    }),

  applyLiveDeltaBatch: (backendId, sessionId, deltas) =>
    set((state) => {
      const existing = state.backends[backendId];
      if (!existing || deltas.length === 0) return state;
      const currentThread = existing.threads[sessionId] ?? createEmptyThreadState(sessionId);
      const nextThread = applyLiveDeltaBatchToThread(currentThread, deltas);
      if (nextThread === currentThread) return state;
      return {
        backends: {
          ...state.backends,
          [backendId]: {
            ...existing,
            threads: {
              ...existing.threads,
              [sessionId]: nextThread,
            },
          },
        },
      };
    }),

  prependThreadHistory: (backendId, sessionId, events, hasMore) =>
    set((state) => {
      const existing = state.backends[backendId];
      if (!existing) return state;
      const currentThread = existing.threads[sessionId];
      if (!currentThread) return state;
      const nextThread = prependHistoryToThread(currentThread, events, hasMore);
      if (nextThread === currentThread) return state;
      return {
        backends: {
          ...state.backends,
          [backendId]: {
            ...existing,
            threads: {
              ...existing.threads,
              [sessionId]: nextThread,
            },
          },
        },
      };
    }),

  trimThreadToTail: (backendId, sessionId, maxEvents) =>
    set((state) => {
      const existing = state.backends[backendId];
      if (!existing) return state;
      const currentThread = existing.threads[sessionId];
      if (!currentThread) return state;
      const nextThread = trimThreadEventsToTail(currentThread, maxEvents);
      if (nextThread === currentThread) return state;
      return {
        backends: {
          ...state.backends,
          [backendId]: {
            ...existing,
            threads: {
              ...existing.threads,
              [sessionId]: nextThread,
            },
          },
        },
      };
    }),

  clearLiveCall: (backendId, sessionId, callId) =>
    set((state) => {
      const existing = state.backends[backendId];
      if (!existing) return state;
      const currentThread = existing.threads[sessionId];
      if (!currentThread?.liveCall || currentThread.liveCall.callId !== callId) {
        return state;
      }
      return {
        backends: {
          ...state.backends,
          [backendId]: {
            ...existing,
            threads: {
              ...existing.threads,
              [sessionId]: {
                ...currentThread,
                liveCall: null,
              },
            },
          },
        },
      };
    }),

  setActiveSession: (backendId, sessionId) =>
    set((state) => {
      const existing = state.backends[backendId];
      if (!existing || existing.activeSessionId === sessionId) return state;
      const nextBackend: BackendState = {
        ...existing,
        activeSessionId: sessionId,
      };
      return {
        backends: {
          ...state.backends,
          [backendId]: {
            ...nextBackend,
            dockItems: deriveDockItems(nextBackend),
          },
        },
      };
    }),

  addLocalDraftSession: (backendId, draft) =>
    set((state) => {
      const existing = state.backends[backendId];
      if (!existing) return state;
      const nextDrafts = {
        ...existing.localDraftSessions,
        [draft.id]: draft,
      };
      const nextRecency = {
        ...existing.sessionRecency,
        [draft.id]: draft.createdAt,
      };
      writePersistedLocalDraftSessions(backendId, nextDrafts, existing.composerDrafts);
      return {
        backends: {
          ...state.backends,
          [backendId]: {
            ...existing,
            localDraftSessions: nextDrafts,
            sessionRecency: nextRecency,
          },
        },
      };
    }),

  updateLocalDraftSession: (backendId, sessionId, updater) =>
    set((state) => {
      const existing = state.backends[backendId];
      const current = existing?.localDraftSessions[sessionId];
      if (!existing || !current) return state;
      const updated = updater(current);
      const nextDrafts = {
        ...existing.localDraftSessions,
        [sessionId]: updated,
      };
      writePersistedLocalDraftSessions(backendId, nextDrafts, existing.composerDrafts);
      return {
        backends: {
          ...state.backends,
          [backendId]: {
            ...existing,
            localDraftSessions: nextDrafts,
          },
        },
      };
    }),

  renameLocalDraftSession: (backendId, sessionId, title) =>
    get().updateLocalDraftSession(backendId, sessionId, (current) => {
      if (title === null) {
        const { title: _dropped, ...restRequest } = current.createRequest;
        return { ...current, title: DEFAULT_LOCAL_DRAFT_TITLE, createRequest: restRequest };
      }
      return { ...current, title, createRequest: { ...current.createRequest, title } };
    }),

  removeLocalDraftSession: (backendId, sessionId, options) =>
    set((state) => {
      const existing = state.backends[backendId];
      if (!existing || !(sessionId in existing.localDraftSessions)) return state;
      const nextLocalDrafts = { ...existing.localDraftSessions };
      delete nextLocalDrafts[sessionId];
      const nextRecency = { ...existing.sessionRecency };
      delete nextRecency[sessionId];
      const nextComposerDrafts = { ...existing.composerDrafts };
      delete nextComposerDrafts[sessionId];
      const nextComposerAttachments = { ...existing.composerAttachments };
      const removedAttachments = nextComposerAttachments[sessionId];
      if (
        options?.revokePreviews !== false &&
        removedAttachments &&
        removedAttachments.length > 0
      ) {
        revokeAttachmentPreviews(removedAttachments);
      }
      delete nextComposerAttachments[sessionId];
      const nextComposerErrors = { ...existing.composerErrors };
      delete nextComposerErrors[sessionId];
      const nextThreads = { ...existing.threads };
      delete nextThreads[sessionId];
      const nextPinned = existing.pinnedSessionIds.filter((id) => id !== sessionId);
      // Before the index is written, which keeps any draft that still has stored text.
      void savePersistedDraft(backendId, sessionId, "");
      writePersistedLocalDraftSessions(backendId, nextLocalDrafts, nextComposerDrafts);
      return {
        backends: {
          ...state.backends,
          [backendId]: {
            ...existing,
            localDraftSessions: nextLocalDrafts,
            sessionRecency: nextRecency,
            composerDrafts: nextComposerDrafts,
            composerAttachments: nextComposerAttachments,
            composerErrors: nextComposerErrors,
            threads: nextThreads,
            pinnedSessionIds: nextPinned,
          },
        },
      };
    }),

  togglePinnedSession: (backendId, sessionId) =>
    set((state) => {
      const existing = state.backends[backendId];
      if (!existing) return state;
      const hasPin = existing.pinnedSessionIds.includes(sessionId);
      const pinnedSessionIds = hasPin
        ? existing.pinnedSessionIds.filter((id) => id !== sessionId)
        : [...existing.pinnedSessionIds, sessionId];
      return {
        backends: {
          ...state.backends,
          [backendId]: {
            ...existing,
            pinnedSessionIds,
          },
        },
      };
    }),

  setConnectionState: (backendId, connectionState) =>
    set((state) => {
      const existing = state.backends[backendId];
      if (!existing) return state;
      const nextRetrying =
        connectionState === "live" ? false : (existing.connectionRetrying ?? false);
      if (
        existing.connectionState === connectionState &&
        (existing.connectionRetrying ?? false) === nextRetrying
      ) {
        return state;
      }
      return {
        backends: {
          ...state.backends,
          [backendId]: { ...existing, connectionState, connectionRetrying: nextRetrying },
        },
      };
    }),

  setConnectionRetrying: (backendId, retrying) =>
    set((state) => {
      const existing = state.backends[backendId];
      if (!existing || (existing.connectionRetrying ?? false) === retrying) return state;
      return {
        backends: {
          ...state.backends,
          [backendId]: { ...existing, connectionRetrying: retrying },
        },
      };
    }),

  setComposerDraft: (backendId, sessionId, text) =>
    set((state) => {
      const existing = state.backends[backendId];
      if (!existing) return state;
      const nextComposerDrafts = {
        ...existing.composerDrafts,
        [sessionId]: text,
      };
      if (sessionId in existing.localDraftSessions) {
        writePersistedLocalDraftSessions(
          backendId,
          existing.localDraftSessions,
          nextComposerDrafts,
        );
      }
      return {
        backends: {
          ...state.backends,
          [backendId]: {
            ...existing,
            composerDrafts: nextComposerDrafts,
          },
        },
      };
    }),

  addComposerAttachments: (backendId, sessionId, attachments) =>
    set((state) => {
      const existing = state.backends[backendId];
      if (!existing || attachments.length === 0) return state;
      const current = existing.composerAttachments[sessionId] ?? [];
      return {
        backends: {
          ...state.backends,
          [backendId]: {
            ...existing,
            composerAttachments: {
              ...existing.composerAttachments,
              [sessionId]: [...current, ...attachments],
            },
          },
        },
      };
    }),

  removeComposerAttachment: (backendId, sessionId, attachmentId) =>
    set((state) => {
      const existing = state.backends[backendId];
      if (!existing) return state;
      const current = existing.composerAttachments[sessionId];
      if (!current || current.length === 0) return state;
      const removed = current.filter((att) => att.id === attachmentId);
      if (removed.length === 0) return state;
      revokeAttachmentPreviews(removed);
      const nextList = current.filter((att) => att.id !== attachmentId);
      const nextMap = { ...existing.composerAttachments };
      if (nextList.length === 0) {
        delete nextMap[sessionId];
      } else {
        nextMap[sessionId] = nextList;
      }
      return {
        backends: {
          ...state.backends,
          [backendId]: {
            ...existing,
            composerAttachments: nextMap,
          },
        },
      };
    }),

  clearComposerAttachments: (backendId, sessionId, options) =>
    set((state) => {
      const existing = state.backends[backendId];
      if (!existing) return state;
      const current = existing.composerAttachments[sessionId];
      if (!current || current.length === 0) return state;
      if (options?.revokePreviews !== false) {
        revokeAttachmentPreviews(current);
      }
      const nextMap = { ...existing.composerAttachments };
      delete nextMap[sessionId];
      return {
        backends: {
          ...state.backends,
          [backendId]: {
            ...existing,
            composerAttachments: nextMap,
          },
        },
      };
    }),

  setComposerError: (backendId, sessionId, message) =>
    set((state) => {
      const existing = state.backends[backendId];
      if (!existing) return state;
      const nextErrors = { ...existing.composerErrors };
      if (message === null) {
        delete nextErrors[sessionId];
      } else {
        nextErrors[sessionId] = message;
      }
      return {
        backends: {
          ...state.backends,
          [backendId]: {
            ...existing,
            composerErrors: nextErrors,
          },
        },
      };
    }),

  setSessionOptions: (backendId, sessionId, options, bumpVersion = false) =>
    set((state) => {
      const existing = state.backends[backendId];
      if (!existing) return state;
      const currentThread = existing.threads[sessionId] ?? createEmptyThreadState(sessionId);
      return {
        backends: {
          ...state.backends,
          [backendId]: {
            ...existing,
            threads: {
              ...existing.threads,
              [sessionId]: {
                ...currentThread,
                options: options.slice(),
                optionsVersion: bumpVersion
                  ? (currentThread.optionsVersion ?? 0) + 1
                  : currentThread.optionsVersion,
              },
            },
          },
        },
      };
    }),

  addOptimisticMessage: (backendId, sessionId, message) =>
    set((state) => {
      const existing = state.backends[backendId];
      if (!existing) return state;
      const currentThread = existing.threads[sessionId] ?? createEmptyThreadState(sessionId);
      if (
        hasDurableMessageByKey(currentThread.events, message.idempotencyKey, message.messageId) ||
        currentThread.optimisticMessages.some((m) => m.idempotencyKey === message.idempotencyKey)
      ) {
        return state;
      }
      return {
        backends: {
          ...state.backends,
          [backendId]: {
            ...existing,
            threads: {
              ...existing.threads,
              [sessionId]: {
                ...currentThread,
                optimisticMessages: [...currentThread.optimisticMessages, message],
              },
            },
          },
        },
      };
    }),

  updateOptimisticMessage: (backendId, sessionId, idempotencyKey, patch) =>
    set((state) => {
      const existing = state.backends[backendId];
      if (!existing) return state;
      const currentThread = existing.threads[sessionId];
      if (!currentThread) return state;
      const idx = currentThread.optimisticMessages.findIndex(
        (m) => m.idempotencyKey === idempotencyKey,
      );
      if (idx === -1) return state;
      // If SSE already echoed this message_id durably, reconcile it out immediately.
      if (
        patch.messageId !== undefined &&
        hasDurableMessageByKey(currentThread.events, idempotencyKey, patch.messageId)
      ) {
        return {
          backends: {
            ...state.backends,
            [backendId]: {
              ...existing,
              threads: {
                ...existing.threads,
                [sessionId]: {
                  ...currentThread,
                  optimisticMessages: currentThread.optimisticMessages.filter(
                    (m) => m.idempotencyKey !== idempotencyKey,
                  ),
                },
              },
            },
          },
        };
      }
      const nextList = currentThread.optimisticMessages.slice();
      const prev = nextList[idx];
      if (!prev) return state;
      nextList[idx] = { ...prev, ...patch };
      return {
        backends: {
          ...state.backends,
          [backendId]: {
            ...existing,
            threads: {
              ...existing.threads,
              [sessionId]: {
                ...currentThread,
                optimisticMessages: nextList,
              },
            },
          },
        },
      };
    }),

  removeOptimisticMessage: (backendId, sessionId, idempotencyKey) =>
    set((state) => {
      const existing = state.backends[backendId];
      if (!existing) return state;
      const currentThread = existing.threads[sessionId];
      if (!currentThread) return state;
      const nextList = currentThread.optimisticMessages.filter(
        (m) => m.idempotencyKey !== idempotencyKey,
      );
      if (nextList.length === currentThread.optimisticMessages.length) return state;
      return {
        backends: {
          ...state.backends,
          [backendId]: {
            ...existing,
            threads: {
              ...existing.threads,
              [sessionId]: {
                ...currentThread,
                optimisticMessages: nextList,
              },
            },
          },
        },
      };
    }),

  setPendingPair: (code, requireConfirmation = false) =>
    set({
      pendingPairCode: code,
      pairConfirmationOpen: code !== null && requireConfirmation,
    }),

  setPairBusy: (pairBusy) => set({ pairBusy }),
  setPairError: (pairError) => set({ pairError }),
  setPairRetryAfterUntil: (pairRetryAfterUntil) => set({ pairRetryAfterUntil }),
  setUnpairBusy: (unpairBusy) => set({ unpairBusy }),
  setUnpairError: (unpairError) => set({ unpairError }),
  setRoute: (route) => set({ route }),
  setPendingOpenTarget: (pendingOpenTarget) => set({ pendingOpenTarget }),
  setPendingArtifactTarget: (pendingArtifactTarget) => set({ pendingArtifactTarget }),
  setPendingSharePayload: (pendingSharePayload) => set({ pendingSharePayload }),
  announce: (liveAnnouncement) => set({ liveAnnouncement }),

  purgeBackend: (backendId) => {
    const existing = get().backends[backendId];
    if (existing) {
      for (const items of Object.values(existing.composerAttachments)) {
        revokeAttachmentPreviews(items);
      }
    }
    purgeArtifactCache(backendId);
    clearDraftEdits(backendId);
    clearPersistedLocalDraftSessions(backendId);
    set((state) => {
      const nextBackends = { ...state.backends };
      delete nextBackends[backendId];
      const nextHomeId = state.homeBackendId === backendId ? null : state.homeBackendId;
      const nextActiveId = state.activeBackendId === backendId ? nextHomeId : state.activeBackendId;
      return {
        backends: nextBackends,
        homeBackendId: nextHomeId,
        activeBackendId: nextActiveId,
        phase: nextHomeId === null ? "unpaired" : state.phase,
        pendingPairCode: null,
        pairConfirmationOpen: false,
        unpairError: null,
      };
    });
  },

  resetAll: () => {
    for (const backend of Object.values(get().backends)) {
      for (const items of Object.values(backend.composerAttachments)) {
        revokeAttachmentPreviews(items);
      }
    }
    purgeArtifactCache();
    clearDraftEdits();
    set({ ...INITIAL_STATE });
  },
}));

registerOriginAuthResolver((origin) => {
  const backends = Object.values(useAppStore.getState().backends);
  const match = backends.find((b) => b.origin === origin);
  return match ? getBackendAuth(match) : undefined;
});

export function toPersistedBackendRecord(backend: BackendState): PersistedBackendRecord {
  let persistedActiveSessionId = backend.activeSessionId;
  if (
    isLocalDraftSessionId(persistedActiveSessionId) &&
    (backend.composerDrafts[persistedActiveSessionId]?.trim().length ?? 0) === 0
  ) {
    const all = Object.values(backend.sessions);
    persistedActiveSessionId =
      all.find((s) => s.default === true && !s.archived)?.id ??
      all.find((s) => !s.archived)?.id ??
      DEFAULT_SESSION_ID;
  }
  return {
    backendId: backend.backendId,
    origin: backend.origin,
    isHome: backend.isHome,
    bearerToken: backend.isHome ? null : backend.bearerToken,
    displayName: backend.displayName,
    version: backend.version ?? null,
    deviceId: backend.deviceId,
    scopes: backend.scopes,
    capabilities: backend.capabilities,
    commands: backend.commands,
    defaultBusyMode: backend.defaultBusyMode,
    maxAttachmentBytes: backend.maxAttachmentBytes,
    acceptedAttachmentTypes: backend.acceptedAttachmentTypes,
    activeSessionId: persistedActiveSessionId,
    pinnedSessionIds: backend.pinnedSessionIds,
    updatedAt: new Date().toISOString(),
  };
}

export function toPersistedBackendCacheRecord(backend: BackendState): PersistedBackendCacheRecord {
  return {
    backendId: backend.backendId,
    sessions: Object.values(backend.sessions),
    pendingApprovals: Object.values(backend.pendingApprovals),
    openQuestions: Object.values(backend.openQuestions),
    updatedAt: new Date().toISOString(),
  };
}

export function toPersistedThreadRecord(
  backendId: string,
  thread: ThreadState,
): PersistedThreadRecord {
  const persistedEvents =
    thread.events.length > MAX_PERSISTED_THREAD_EVENTS
      ? thread.events.slice(-MAX_PERSISTED_THREAD_EVENTS)
      : thread.events;
  return {
    backendId,
    sessionId: thread.sessionId,
    epoch: thread.epoch,
    lastSeq: thread.lastSeq,
    lastEventId: thread.lastEventId,
    events: persistedEvents,
    activeRuns: Object.values(thread.activeRuns),
    messageStatuses: thread.messageStatuses,
    updatedAt: new Date().toISOString(),
  };
}
