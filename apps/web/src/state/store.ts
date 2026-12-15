import type {
  ActiveRun,
  ApprovalRequest,
  BusyMode,
  Capabilities,
  CommandInfo,
  InfoResponse,
  QuestionRequest,
  Scope,
  SessionSummary,
} from "@unharness/protocol";
import { create } from "zustand";
import type {
  PersistedBackendCacheRecord,
  PersistedBackendRecord,
  PersistedThreadRecord,
} from "../lib/storage";
import {
  type ConnectionState,
  createEmptyThreadState,
  type DockItem,
  deriveDockItems,
  reduceBackendEvent,
  type StreamReducerAction,
  type ThreadState,
} from "./reducer";

export type {
  ConnectionState,
  DockItem,
  LiveDraft,
  LiveToolProgress,
  StreamReducerAction,
  ThreadState,
} from "./reducer";

export interface BackendState {
  backendId: string;
  origin: string;
  isHome: true;
  displayName: string;
  deviceId: string | null;
  scopes: Scope[];
  capabilities: Capabilities;
  commands: CommandInfo[];
  defaultBusyMode: BusyMode;
  connectionState: ConnectionState;
  activeSessionId: string;
  sessions: Record<string, SessionSummary>;
  threads: Record<string, ThreadState>;
  pendingApprovals: Record<string, ApprovalRequest>;
  openQuestions: Record<string, QuestionRequest>;
  composerDrafts: Record<string, string>;
  dockItems: DockItem[];
}

export type BootstrapPhase = "booting" | "ready" | "unpaired" | "insecure_transport";

export interface HydrateBackendOptions {
  cache?: PersistedBackendCacheRecord | null;
  threads?: PersistedThreadRecord[];
  connectionState?: ConnectionState;
}

export interface AppStoreState {
  phase: BootstrapPhase;
  transportError: string | null;
  homeBackendId: string | null;
  /** All client state is keyed by `backendId`; secondary backends attach here later. */
  backends: Record<string, BackendState>;
  /** Ephemeral in-memory pairing code extracted from `#pair=`; never persisted. */
  pendingPairCode: string | null;
  pairConfirmationOpen: boolean;
  pairBusy: boolean;
  pairError: string | null;
  unpairBusy: boolean;
  unpairError: string | null;
  liveAnnouncement: string;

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
  applyStreamEvent: (backendId: string, action: StreamReducerAction) => void;
  setActiveSession: (backendId: string, sessionId: string) => void;
  setConnectionState: (backendId: string, connectionState: ConnectionState) => void;
  setComposerDraft: (backendId: string, sessionId: string, text: string) => void;
  setPendingPair: (code: string | null, requireConfirmation?: boolean) => void;
  setPairBusy: (busy: boolean) => void;
  setPairError: (message: string | null) => void;
  setUnpairBusy: (busy: boolean) => void;
  setUnpairError: (message: string | null) => void;
  announce: (message: string) => void;
  purgeBackend: (backendId: string) => void;
  resetAll: () => void;
}

export const DEFAULT_SESSION_ID = "default";

const INITIAL_STATE = {
  phase: "booting" as BootstrapPhase,
  transportError: null as string | null,
  homeBackendId: null as string | null,
  backends: {} as Record<string, BackendState>,
  pendingPairCode: null as string | null,
  pairConfirmationOpen: false,
  pairBusy: false,
  pairError: null as string | null,
  unpairBusy: false,
  unpairError: null as string | null,
  liveAnnouncement: "",
};

export function fromPersistedThreadRecord(record: PersistedThreadRecord): ThreadState {
  const activeRuns: Record<string, ActiveRun> = {};
  for (const run of record.activeRuns ?? []) {
    activeRuns[run.run_id] = run;
  }
  return {
    ...createEmptyThreadState(record.sessionId),
    epoch: record.epoch,
    lastSeq: record.lastSeq,
    lastEventId: record.lastEventId,
    events: record.events ?? [],
    activeRuns,
    messageStatuses: { ...(record.messageStatuses ?? {}) },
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

      const activeSessionId =
        record.activeSessionId ?? existing?.activeSessionId ?? DEFAULT_SESSION_ID;

      const baseBackend: BackendState = {
        backendId: record.backendId,
        origin: record.origin,
        isHome: true,
        displayName: record.displayName,
        deviceId: record.deviceId,
        scopes: record.scopes,
        capabilities: record.capabilities,
        commands: record.commands,
        defaultBusyMode: record.defaultBusyMode,
        connectionState,
        activeSessionId,
        sessions,
        threads,
        pendingApprovals,
        openQuestions,
        composerDrafts: { ...drafts, ...(existing?.composerDrafts ?? {}) },
        dockItems: [],
      };

      const nextBackend: BackendState = {
        ...baseBackend,
        dockItems: deriveDockItems(baseBackend),
      };

      return {
        homeBackendId: record.backendId,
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
    const nextBackend: BackendState = {
      backendId: info.backend_id,
      origin,
      isHome: true,
      displayName: info.display_name,
      deviceId: options?.deviceId ?? existing?.deviceId ?? null,
      scopes: info.scopes,
      capabilities: info.capabilities,
      commands: info.commands ?? [],
      defaultBusyMode: info.default_busy_mode ?? "steer",
      connectionState: options?.connectionState ?? existing?.connectionState ?? "live",
      activeSessionId: existing?.activeSessionId ?? DEFAULT_SESSION_ID,
      sessions: existing?.sessions ?? {},
      threads: existing?.threads ?? {},
      pendingApprovals: existing?.pendingApprovals ?? {},
      openQuestions: existing?.openQuestions ?? {},
      composerDrafts: existing?.composerDrafts ?? {},
      dockItems: existing?.dockItems ?? [],
    };
    set((state) => ({
      phase: "ready",
      homeBackendId: info.backend_id,
      pairError: null,
      backends: {
        ...state.backends,
        [info.backend_id]: nextBackend,
      },
    }));
    return nextBackend;
  },

  applyStreamEvent: (backendId, action) =>
    set((state) => {
      const existing = state.backends[backendId];
      if (!existing) return state;
      const updated = reduceBackendEvent(existing, action);
      if (updated === existing) return state;
      return {
        backends: {
          ...state.backends,
          [backendId]: updated,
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

  setConnectionState: (backendId, connectionState) =>
    set((state) => {
      const existing = state.backends[backendId];
      if (!existing || existing.connectionState === connectionState) return state;
      return {
        backends: {
          ...state.backends,
          [backendId]: { ...existing, connectionState },
        },
      };
    }),

  setComposerDraft: (backendId, sessionId, text) =>
    set((state) => {
      const existing = state.backends[backendId];
      if (!existing) return state;
      return {
        backends: {
          ...state.backends,
          [backendId]: {
            ...existing,
            composerDrafts: {
              ...existing.composerDrafts,
              [sessionId]: text,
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
  setUnpairBusy: (unpairBusy) => set({ unpairBusy }),
  setUnpairError: (unpairError) => set({ unpairError }),
  announce: (liveAnnouncement) => set({ liveAnnouncement }),

  purgeBackend: (backendId) =>
    set((state) => {
      const nextBackends = { ...state.backends };
      delete nextBackends[backendId];
      const nextHomeId = state.homeBackendId === backendId ? null : state.homeBackendId;
      return {
        backends: nextBackends,
        homeBackendId: nextHomeId,
        phase: nextHomeId === null ? "unpaired" : state.phase,
        pendingPairCode: null,
        pairConfirmationOpen: false,
        unpairError: null,
      };
    }),

  resetAll: () => set({ ...INITIAL_STATE }),
}));

export function toPersistedBackendRecord(backend: BackendState): PersistedBackendRecord {
  return {
    backendId: backend.backendId,
    origin: backend.origin,
    isHome: true,
    displayName: backend.displayName,
    deviceId: backend.deviceId,
    scopes: backend.scopes,
    capabilities: backend.capabilities,
    commands: backend.commands,
    defaultBusyMode: backend.defaultBusyMode,
    activeSessionId: backend.activeSessionId,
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
  return {
    backendId,
    sessionId: thread.sessionId,
    epoch: thread.epoch,
    lastSeq: thread.lastSeq,
    lastEventId: thread.lastEventId,
    events: thread.events,
    activeRuns: Object.values(thread.activeRuns),
    messageStatuses: thread.messageStatuses,
    updatedAt: new Date().toISOString(),
  };
}
