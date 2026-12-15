import type { BusyMode, Capabilities, CommandInfo, InfoResponse, Scope } from "@unharness/protocol";
import { create } from "zustand";
import type { PersistedBackendRecord } from "../lib/storage";

export type ConnectionState = "live" | "reconnecting" | "unreachable";

export interface DockItem {
  id: string;
  group: "needs_you" | "background" | "queued";
  title: string;
  sessionTitle?: string;
}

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
  composerDrafts: Record<string, string>;
  dockItems: DockItem[];
}

export type BootstrapPhase = "booting" | "ready" | "unpaired" | "insecure_transport";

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
    connectionState?: ConnectionState,
  ) => void;
  upsertHomeBackendFromInfo: (
    origin: string,
    info: InfoResponse,
    options?: { deviceId?: string | null; connectionState?: ConnectionState },
  ) => BackendState;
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

export const useAppStore = create<AppStoreState>((set, get) => ({
  ...INITIAL_STATE,

  setPhase: (phase) => set({ phase }),

  setTransportError: (transportError) =>
    set({
      transportError,
      phase: transportError ? "insecure_transport" : get().phase,
    }),

  hydrateBackend: (record, drafts, connectionState = "reconnecting") =>
    set((state) => {
      const existing = state.backends[record.backendId];
      const nextBackend: BackendState = {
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
        activeSessionId: record.activeSessionId ?? existing?.activeSessionId ?? DEFAULT_SESSION_ID,
        composerDrafts: { ...drafts, ...(existing?.composerDrafts ?? {}) },
        dockItems: existing?.dockItems ?? [],
      };
      return {
        homeBackendId: record.backendId,
        backends: {
          ...state.backends,
          [record.backendId]: nextBackend,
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
      connectionState: options?.connectionState ?? "live",
      activeSessionId: existing?.activeSessionId ?? DEFAULT_SESSION_ID,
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

  setConnectionState: (backendId, connectionState) =>
    set((state) => {
      const existing = state.backends[backendId];
      if (!existing) return state;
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
