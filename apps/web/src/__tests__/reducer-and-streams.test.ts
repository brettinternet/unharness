import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type KnownSessionStreamEvent,
  type ParsedSessionStreamEvent,
  parseBackendStreamEvent,
  parseEventId,
  parseSessionStreamEvent,
  SessionSnapshotEventSchema,
  type SessionSummary,
  USP_BASE_PATH,
} from "@unharness/protocol";
import { UspSessionHub } from "@unharness/protocol/server";
import { BackendStreamManager } from "../lib/stream-manager";
import {
  createEmptyThreadState,
  type ReducibleBackendState,
  reduceBackendEvent,
} from "../state/reducer";
import {
  type BackendState,
  toPersistedBackendCacheRecord,
  toPersistedBackendRecord,
  toPersistedThreadRecord,
  useAppStore,
} from "../state/store";

function makeBackendState(overrides: Partial<BackendState> = {}): BackendState {
  return {
    backendId: "test-backend",
    origin: "http://127.0.0.1:4174",
    isHome: true,
    displayName: "Personal Assistant",
    deviceId: "dev_01",
    scopes: ["read", "send", "approve"],
    capabilities: {
      steer: true,
      follow_up: true,
      stop: true,
      approvals: true,
      questions: true,
    },
    commands: [],
    defaultBusyMode: "steer",
    maxAttachmentBytes: null,
    acceptedAttachmentTypes: null,
    connectionState: "live",
    activeSessionId: "main",
    pinnedSessionIds: [],
    sessionRecency: {},
    sessions: {},
    localDraftSessions: {},
    threads: {},
    pendingApprovals: {},
    openQuestions: {},
    composerDrafts: {},
    composerAttachments: {},
    composerErrors: {},
    dockItems: [],
    ...overrides,
  };
}

function makeSessionEvent(
  event: string,
  data: unknown,
): Extract<KnownSessionStreamEvent, { known: true }> {
  const parsed = parseSessionStreamEvent(event, data);
  if (!parsed.ok || !parsed.value.known) {
    throw new Error(`Invalid test session event ${event}`);
  }
  return parsed.value;
}

function makeBackendEvent(event: string, data: unknown) {
  const parsed = parseBackendStreamEvent(event, data);
  if (!parsed.ok || !parsed.value.known) {
    throw new Error(`Invalid test backend event ${event}`);
  }
  return parsed.value;
}

async function waitFor(predicate: () => boolean, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await Bun.sleep(10);
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`);
}

describe("client store reducer", () => {
  test("snapshots and replayed events pass through the same reducer with replay deduplication", () => {
    let state = makeBackendState();

    const snapshot = makeSessionEvent("session.snapshot", {
      epoch: "ep_1",
      last_seq: 2,
      session: {
        id: "main",
        title: "Personal Assistant",
        status: "idle",
        default: true,
        unread_count: 0,
        pending_approvals: 0,
        open_questions: 0,
        updated_at: "2026-12-14T15:00:02.000Z",
        epoch: "ep_1",
        last_seq: 2,
        read_seq: 2,
      },
      events: [
        {
          event: "message.created",
          data: {
            seq: 1,
            ts: "2026-12-14T15:00:01.000Z",
            message_id: "msg_1",
            role: "user",
            origin: "user",
            parts: [{ type: "text", text: "Hello" }],
          },
        },
        {
          event: "message.created",
          data: {
            seq: 2,
            ts: "2026-12-14T15:00:02.000Z",
            message_id: "msg_2",
            role: "assistant",
            origin: "user",
            parts: [{ type: "text", text: "Hi there" }],
          },
        },
      ],
      pending_approvals: [],
      open_questions: [],
      active_runs: [],
    });

    state = reduceBackendEvent(state, { stream: "session", sessionId: "main", event: snapshot });
    expect(state.threads.main?.events.map((e) => e.data.seq)).toEqual([1, 2]);
    expect(state.threads.main?.lastEventId).toBe("ep_1:2");

    // Replaying already-applied seqs 1 and 2 must be deduplicated without mutating state.
    const dup1 = makeSessionEvent("message.created", {
      seq: 1,
      ts: "2026-12-14T15:00:01.000Z",
      message_id: "msg_1",
      role: "user",
      origin: "user",
      parts: [{ type: "text", text: "Hello" }],
    });
    const dup2 = makeSessionEvent("message.created", {
      seq: 2,
      ts: "2026-12-14T15:00:02.000Z",
      message_id: "msg_2",
      role: "assistant",
      origin: "user",
      parts: [{ type: "text", text: "Hi there" }],
    });

    const afterDup1 = reduceBackendEvent(state, {
      stream: "session",
      sessionId: "main",
      event: dup1,
      epoch: "ep_1",
    });
    expect(afterDup1).toBe(state);

    const afterDup2 = reduceBackendEvent(afterDup1, {
      stream: "session",
      sessionId: "main",
      event: dup2,
      epoch: "ep_1",
    });
    expect(afterDup2).toBe(state);

    // New event seq 3 appends cleanly and advances lastEventId.
    const ev3 = makeSessionEvent("message.created", {
      seq: 3,
      ts: "2026-12-14T15:00:03.000Z",
      message_id: "msg_3",
      role: "user",
      origin: "user",
      parts: [{ type: "text", text: "Next" }],
    });
    state = reduceBackendEvent(afterDup2, {
      stream: "session",
      sessionId: "main",
      event: ev3,
      epoch: "ep_1",
    });
    expect(state.threads.main?.events.map((e) => e.data.seq)).toEqual([1, 2, 3]);
    expect(state.threads.main?.lastSeq).toBe(3);
    expect(state.threads.main?.lastEventId).toBe("ep_1:3");
  });

  test("epoch-change snapshot resets cached durable events, drafts, and active runs", () => {
    let state = makeBackendState({
      threads: {
        main: {
          ...createEmptyThreadState("main"),
          epoch: "ep_old",
          lastSeq: 5,
          lastEventId: "ep_old:5",
          events: [
            {
              event: "message.created",
              data: {
                seq: 5,
                ts: "2026-12-14T15:00:05.000Z",
                message_id: "msg_old",
                role: "assistant",
                origin: "user",
                parts: [{ type: "text", text: "Old epoch message" }],
              },
            },
          ],
          drafts: {
            msg_live: {
              message_id: "msg_live",
              run_id: "run_old",
              parts: [{ type: "text", text: "stale draft" }],
            },
          },
          toolProgress: {
            tool_old: { tool_call_id: "tool_old", run_id: "run_old", text: "working..." },
          },
          activeRuns: {
            run_old: {
              run_id: "run_old",
              trigger: "user",
              started_at: "2026-12-14T15:00:04.000Z",
            },
          },
        },
      },
    });

    const newEpochSnapshot = makeSessionEvent("session.snapshot", {
      epoch: "ep_new",
      last_seq: 1,
      session: {
        id: "main",
        title: "Personal Assistant",
        status: "idle",
        default: true,
        unread_count: 1,
        pending_approvals: 0,
        open_questions: 0,
        updated_at: "2026-12-14T16:00:01.000Z",
        epoch: "ep_new",
        last_seq: 1,
        read_seq: 0,
      },
      events: [
        {
          event: "message.created",
          data: {
            seq: 1,
            ts: "2026-12-14T16:00:01.000Z",
            message_id: "msg_new_1",
            role: "assistant",
            origin: "proactive",
            parts: [{ type: "text", text: "Fresh epoch" }],
          },
        },
      ],
      pending_approvals: [],
      open_questions: [],
      active_runs: [],
    });

    state = reduceBackendEvent(state, {
      stream: "session",
      sessionId: "main",
      event: newEpochSnapshot,
    });

    const thread = state.threads.main;
    expect(thread?.epoch).toBe("ep_new");
    expect(thread?.lastSeq).toBe(1);
    expect(thread?.lastEventId).toBe("ep_new:1");
    expect(thread?.events).toHaveLength(1);
    expect(thread?.events[0]?.event).toBe("message.created");
    expect(thread?.drafts).toEqual({});
    expect(thread?.toolProgress).toEqual({});
    expect(thread?.activeRuns).toEqual({});
  });

  test("live draft accumulates partial/deltas and is replaced by its durable message.created", () => {
    let state = makeBackendState();

    state = reduceBackendEvent(state, {
      stream: "session",
      sessionId: "main",
      event: makeSessionEvent("message.partial", {
        run_id: "run_1",
        message_id: "msg_a1",
        parts: [{ type: "thinking", text: "Plan: " }],
      }),
    });
    state = reduceBackendEvent(state, {
      stream: "session",
      sessionId: "main",
      event: makeSessionEvent("thinking.delta", {
        run_id: "run_1",
        message_id: "msg_a1",
        delta: "check inbox.",
      }),
    });
    state = reduceBackendEvent(state, {
      stream: "session",
      sessionId: "main",
      event: makeSessionEvent("text.delta", {
        run_id: "run_1",
        message_id: "msg_a1",
        delta: "Hello ",
      }),
    });
    state = reduceBackendEvent(state, {
      stream: "session",
      sessionId: "main",
      event: makeSessionEvent("text.delta", {
        run_id: "run_1",
        message_id: "msg_a1",
        delta: "world!",
      }),
    });

    expect(state.threads.main?.drafts.msg_a1?.parts).toEqual([
      { type: "thinking", text: "Plan: check inbox." },
      { type: "text", text: "Hello world!" },
    ]);
    expect(state.threads.main?.events).toHaveLength(0);

    // Durable message.created replaces the live draft cleanly.
    state = reduceBackendEvent(state, {
      stream: "session",
      sessionId: "main",
      epoch: "ep_1",
      event: makeSessionEvent("message.created", {
        seq: 1,
        ts: "2026-12-14T15:00:05.000Z",
        message_id: "msg_a1",
        role: "assistant",
        origin: "user",
        parts: [
          { type: "thinking", text: "Plan: check inbox." },
          { type: "text", text: "Hello world!" },
        ],
      }),
    });

    expect(state.threads.main?.drafts.msg_a1).toBeUndefined();
    expect(state.threads.main?.events).toHaveLength(1);
    expect(state.threads.main?.events[0]?.data.seq).toBe(1);
  });

  test("backend stream sessions.snapshot selects default session and populates dock", () => {
    let state = makeBackendState({ activeSessionId: "default" });

    state = reduceBackendEvent(state, {
      stream: "backend",
      event: makeBackendEvent("sessions.snapshot", {
        sessions: [
          {
            id: "main",
            title: "Morning Briefing",
            status: "idle",
            default: true,
            unread_count: 1,
            pending_approvals: 0,
            open_questions: 1,
            updated_at: "2026-12-14T15:00:00.000Z",
            epoch: "ep_pb",
            last_seq: 10,
            read_seq: 9,
          },
        ],
        pending_approvals: [],
        open_questions: [
          {
            session_id: "main",
            question_id: "q_1",
            prompt: "Move Pat's 1:1 to 15:30 UTC?",
            options: [{ id: "yes", label: "Yes" }],
            allow_text: true,
          },
        ],
      }),
    });

    expect(state.activeSessionId).toBe("main");
    expect(state.dockItems).toEqual([
      {
        id: "question:q_1",
        group: "needs_you",
        title: "Move Pat's 1:1 to 15:30 UTC?",
        sessionTitle: undefined,
      },
    ]);
  });
});

describe("BackendStreamManager resume and connection state transitions", () => {
  let server: ReturnType<typeof Bun.serve> | null = null;
  let manager: BackendStreamManager | null = null;

  beforeEach(() => {
    useAppStore.getState().resetAll();
  });

  afterEach(async () => {
    if (manager) {
      manager.close();
      await manager.waitUntilClosed();
      manager = null;
    }
    if (server) {
      server.stop(true);
      server = null;
    }
  });

  test("kill and reopen mid-answer (offline-resume) converges without duplicate or missing events", async () => {
    const hub = new UspSessionHub();
    const session = hub.createSession({
      id: "main",
      title: "Offline Resume",
      epoch: "ep_offline_resume",
      default: true,
    });

    // Seed an active mid-answer state matching the offline-resume scenario.
    session.appendDurable("message.created", {
      message_id: "msg_or_u_01",
      role: "user",
      origin: "user",
      disposition: "started",
      parts: [{ type: "text", text: "Continue syncing while my phone is offline." }],
    });
    session.appendDurable("run.started", {
      run_id: "run_or_05",
      trigger: "user",
      model: "reference-sim-v0",
    });
    session.appendDurable("tool.started", {
      tool_call_id: "tool_or_05",
      run_id: "run_or_05",
      name: "sync_notes",
      label: "Sync offline notes",
      args_preview: '{"since_seq":1}',
    });
    session.emitMessagePartial({
      run_id: "run_or_05",
      message_id: "msg_or_a_05",
      parts: [{ type: "text", text: "Syncing notes while offline: 3 of 5 folders..." }],
    });
    session.emitToolProgress({
      run_id: "run_or_05",
      tool_call_id: "tool_or_05",
      text: "Processed 3/5 note folders",
    });

    const receivedLastEventIds: Array<string | null> = [];
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        const url = new URL(request.url);
        if (url.pathname === `${USP_BASE_PATH}/events`) {
          return hub.openBackendStream(request);
        }
        if (url.pathname === `${USP_BASE_PATH}/sessions/main/events`) {
          receivedLastEventIds.push(request.headers.get("last-event-id"));
          return (
            hub.openSessionStream("main", request) ?? new Response("Not Found", { status: 404 })
          );
        }
        return new Response("Not Found", { status: 404 });
      },
    });

    const origin = `http://127.0.0.1:${server.port}`;
    useAppStore.getState().upsertHomeBackendFromInfo(
      origin,
      {
        protocol: "usp/1",
        backend_id: "home-resume",
        display_name: "Personal Assistant",
        scopes: ["read", "send", "approve"],
        capabilities: {},
      },
      { connectionState: "reconnecting" },
    );

    manager = new BackendStreamManager({
      backendId: "home-resume",
      origin,
      auth: { mode: "cookie" },
      attachBrowserEvents: false,
      persistDelayMs: 0,
      reconnectBaseDelayMs: 25,
    });
    manager.start();

    await waitFor(() => {
      const b = useAppStore.getState().backends["home-resume"];
      return (
        b?.connectionState === "live" &&
        b.threads.main?.events.length === 3 &&
        b.threads.main.drafts.msg_or_a_05 !== undefined &&
        b.threads.main.toolProgress.tool_or_05 !== undefined
      );
    });

    // Capture persisted state and simulate killing the app mid-answer.
    const beforeKill = useAppStore.getState().backends["home-resume"];
    expect(beforeKill).toBeDefined();
    if (!beforeKill?.threads.main) return;

    const persistedBackend = toPersistedBackendRecord(beforeKill);
    const persistedCache = toPersistedBackendCacheRecord(beforeKill);
    const persistedThread = toPersistedThreadRecord("home-resume", beforeKill.threads.main);

    manager.close();
    await manager.waitUntilClosed();
    manager = null;
    useAppStore.getState().resetAll();

    // While app is killed, server completes the tool call and finishes the answer.
    session.appendDurable("tool.completed", {
      tool_call_id: "tool_or_05",
      run_id: "run_or_05",
      status: "ok",
      summary: "Synced all 5 folders",
    });
    session.appendDurable("message.created", {
      message_id: "msg_or_a_05",
      role: "assistant",
      origin: "user",
      parts: [{ type: "text", text: "All 5 note folders synced cleanly." }],
    });
    session.appendDurable("run.finished", {
      run_id: "run_or_05",
      status: "completed",
    });

    // Cold-start reopen: hydrate cached thread immediately before stream connects.
    useAppStore.getState().hydrateBackend(
      persistedBackend,
      {},
      {
        cache: persistedCache,
        threads: [persistedThread],
        connectionState: "reconnecting",
      },
    );
    expect(useAppStore.getState().backends["home-resume"]?.threads.main?.events).toHaveLength(3);

    manager = new BackendStreamManager({
      backendId: "home-resume",
      origin,
      auth: { mode: "cookie" },
      attachBrowserEvents: false,
      persistDelayMs: 0,
      reconnectBaseDelayMs: 25,
    });
    manager.start();

    await waitFor(() => {
      const t = useAppStore.getState().backends["home-resume"]?.threads.main;
      return t?.events.length === 6 && t.replaying === false;
    });

    const converged = useAppStore.getState().backends["home-resume"]?.threads.main;
    expect(receivedLastEventIds).toEqual([null, "ep_offline_resume:3"]);
    expect(converged?.events.map((e) => e.data.seq)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(converged?.drafts).toEqual({});
    expect(converged?.toolProgress).toEqual({});
    expect(converged?.activeRuns).toEqual({});
  });

  test("unreachable backend preserves cached thread and recovers without reload", async () => {
    const hub = new UspSessionHub();
    const session = hub.createSession({
      id: "main",
      title: "Personal Assistant",
      epoch: "ep_unreach",
      default: true,
    });
    session.appendDurable("message.created", {
      message_id: "msg_1",
      role: "assistant",
      origin: "proactive",
      parts: [{ type: "text", text: "Cached briefing stays readable." }],
    });

    let backendDown = false;
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        if (backendDown) {
          return new Response("Backend unavailable", { status: 502 });
        }
        const url = new URL(request.url);
        if (url.pathname === `${USP_BASE_PATH}/events`) {
          return hub.openBackendStream(request);
        }
        if (url.pathname === `${USP_BASE_PATH}/sessions/main/events`) {
          return (
            hub.openSessionStream("main", request) ?? new Response("Not Found", { status: 404 })
          );
        }
        return new Response("Not Found", { status: 404 });
      },
    });

    const origin = `http://127.0.0.1:${server.port}`;
    useAppStore.getState().upsertHomeBackendFromInfo(
      origin,
      {
        protocol: "usp/1",
        backend_id: "home-unreach",
        display_name: "Personal Assistant",
        scopes: ["read", "send", "approve"],
        capabilities: {},
      },
      { connectionState: "reconnecting" },
    );

    manager = new BackendStreamManager({
      backendId: "home-unreach",
      origin,
      auth: { mode: "cookie" },
      attachBrowserEvents: false,
      persistDelayMs: 0,
      reconnectBaseDelayMs: 25,
      reconnectMaxDelayMs: 50,
      unreachableThreshold: 2,
      unreachableGraceMs: 0,
    });
    manager.start();

    await waitFor(() => {
      const b = useAppStore.getState().backends["home-unreach"];
      return b?.connectionState === "live" && b.threads.main?.events.length === 1;
    });

    // Simulate backend going unreachable and drop current connections via reconnectNow.
    backendDown = true;
    manager.reconnectNow();

    await waitFor(
      () => useAppStore.getState().backends["home-unreach"]?.connectionState === "unreachable",
    );

    // Cached thread must stay readable while unreachable.
    expect(useAppStore.getState().backends["home-unreach"]?.threads.main?.events).toHaveLength(1);

    // Append a new event while unreachable, then bring backend back.
    session.appendDurable("message.created", {
      message_id: "msg_2",
      role: "assistant",
      origin: "proactive",
      parts: [{ type: "text", text: "Recovered automatically without reload." }],
    });
    backendDown = false;

    // Stream recovers automatically via backoff loop without page reload.
    await waitFor(() => {
      const b = useAppStore.getState().backends["home-unreach"];
      return b?.connectionState === "live" && b.threads.main?.events.length === 2;
    });

    expect(
      useAppStore.getState().backends["home-unreach"]?.threads.main?.events.map((e) => e.data.seq),
    ).toEqual([1, 2]);
  });

  test("connection state hysteresis prevents flapping on transient drops and manual retry while unreachable", async () => {
    const hub = new UspSessionHub();
    hub.createSession({
      id: "main",
      title: "Personal Assistant",
      epoch: "ep_hyst",
      default: true,
    });

    let failCount = 0;
    let alwaysFail = false;
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        if (alwaysFail) {
          return new Response("Backend unavailable", { status: 502 });
        }
        if (failCount > 0) {
          failCount -= 1;
          return new Response("Transient blip", { status: 502 });
        }
        const url = new URL(request.url);
        if (url.pathname === `${USP_BASE_PATH}/events`) {
          return hub.openBackendStream(request);
        }
        if (url.pathname === `${USP_BASE_PATH}/sessions/main/events`) {
          return (
            hub.openSessionStream("main", request) ?? new Response("Not Found", { status: 404 })
          );
        }
        return new Response("Not Found", { status: 404 });
      },
    });

    const origin = `http://127.0.0.1:${server.port}`;
    useAppStore.getState().upsertHomeBackendFromInfo(
      origin,
      {
        protocol: "usp/1",
        backend_id: "home-hyst",
        display_name: "Personal Assistant",
        scopes: ["read", "send", "approve"],
        capabilities: {},
      },
      { connectionState: "reconnecting" },
    );

    const observedStates: string[] = [];
    const unsubscribe = useAppStore.subscribe((state) => {
      const next = state.backends["home-hyst"]?.connectionState;
      if (next && observedStates.at(-1) !== next) {
        observedStates.push(next);
      }
    });

    try {
      manager = new BackendStreamManager({
        backendId: "home-hyst",
        origin,
        auth: { mode: "cookie" },
        attachBrowserEvents: false,
        persistDelayMs: 0,
        reconnectBaseDelayMs: 25,
        reconnectMaxDelayMs: 40,
        unreachableThreshold: 2,
        unreachableGraceMs: 160,
      });
      manager.start();

      await waitFor(() => useAppStore.getState().backends["home-hyst"]?.connectionState === "live");

      // 1. Both streams failing once simultaneously (2 total errors, 1 per stream) must stay
      //    in quiet `reconnecting` and recover to `live` without ever promoting to `unreachable`.
      observedStates.length = 0;
      failCount = 2;
      manager.reconnectNow();

      await waitFor(() => useAppStore.getState().backends["home-hyst"]?.connectionState === "live");
      expect(observedStates).not.toContain("unreachable");

      // 2. Sustained outage stays `reconnecting` until unreachableGraceMs elapses, then promotes.
      alwaysFail = true;
      manager.reconnectNow();
      await Bun.sleep(60);
      expect(useAppStore.getState().backends["home-hyst"]?.connectionState).toBe("reconnecting");

      await waitFor(
        () => useAppStore.getState().backends["home-hyst"]?.connectionState === "unreachable",
      );

      // 3. Manual retry while `unreachable` keeps state `unreachable` (no banner unmount/remount)
      //    and tracks in-flight retry via `connectionRetrying`, clearing back to false on failure.
      observedStates.length = 0;
      manager.reconnectNow();
      expect(useAppStore.getState().backends["home-hyst"]?.connectionState).toBe("unreachable");
      expect(useAppStore.getState().backends["home-hyst"]?.connectionRetrying).toBe(true);

      await waitFor(
        () => useAppStore.getState().backends["home-hyst"]?.connectionRetrying === false,
      );
      expect(useAppStore.getState().backends["home-hyst"]?.connectionState).toBe("unreachable");
      expect(observedStates).not.toContain("reconnecting");

      // 4. Recovery returns cleanly to `live` with `connectionRetrying: false`.
      alwaysFail = false;
      manager.reconnectNow();
      await waitFor(() => useAppStore.getState().backends["home-hyst"]?.connectionState === "live");
      expect(useAppStore.getState().backends["home-hyst"]?.connectionRetrying).toBe(false);
    } finally {
      unsubscribe();
    }
  });

  test("reduces run.wait.updated, snapshot wait restore, and actionable session error surface/clear", () => {
    let state: ReducibleBackendState = {
      activeSessionId: "main",
      sessions: {
        main: {
          id: "main",
          title: "Personal Assistant",
          status: "working",
          unread_count: 0,
          pending_approvals: 0,
          open_questions: 0,
          updated_at: "2026-12-16T10:00:00.000Z",
          epoch: "ep_wait",
          last_seq: 1,
          read_seq: 1,
        },
      },
      threads: {
        main: {
          ...createEmptyThreadState("main"),
          epoch: "ep_wait",
          lastSeq: 1,
          activeRuns: {
            run_1: {
              run_id: "run_1",
              trigger: "user",
              started_at: "2026-12-16T10:00:00.000Z",
            },
          },
        },
      },
      pendingApprovals: {},
      openQuestions: {},
      dockItems: [],
    };

    const waitPayload = {
      kind: "rate_limit" as const,
      provider: "Acme Cloud",
      pool: "requests_per_minute",
      reason: "Rate limit reached; waiting for reset.",
      reset_at: "2026-12-16T10:05:00.000Z",
      retry_now: true,
    };

    // Enter wait via non-durable run.wait.updated
    state = reduceBackendEvent(state, {
      stream: "session",
      sessionId: "main",
      event: {
        known: true,
        durable: false,
        event: "run.wait.updated",
        data: { run_id: "run_1", wait: waitPayload },
      },
    });
    expect(state.threads.main?.activeRuns.run_1?.wait).toEqual(waitPayload);

    // Clear wait via run.wait.updated with wait: null
    state = reduceBackendEvent(state, {
      stream: "session",
      sessionId: "main",
      event: {
        known: true,
        durable: false,
        event: "run.wait.updated",
        data: { run_id: "run_1", wait: null },
      },
    });
    expect(state.threads.main?.activeRuns.run_1?.wait).toBeUndefined();

    // Reconnect snapshot restores both active_runs[].wait and SessionSummary.error
    const sessionError = {
      kind: "auth_required" as const,
      message: "Agent CLI is signed out.",
      hint: "Run `agent auth login` on the host.",
      recoverable: true,
      updated_at: "2026-12-16T10:06:00.000Z",
    };
    const baseSummary = state.sessions.main;
    if (!baseSummary) throw new Error("Expected main session");
    state = reduceBackendEvent(state, {
      stream: "session",
      sessionId: "main",
      event: {
        known: true,
        durable: false,
        event: "session.snapshot",
        data: {
          epoch: "ep_wait",
          last_seq: 1,
          session: {
            ...baseSummary,
            status: "error",
            error: sessionError,
          },
          events: [],
          pending_approvals: [],
          open_questions: [],
          active_runs: [
            {
              run_id: "run_1",
              trigger: "user",
              started_at: "2026-12-16T10:00:00.000Z",
              wait: waitPayload,
            },
          ],
        },
      },
    });
    expect(state.threads.main?.activeRuns.run_1?.wait).toEqual(waitPayload);
    expect(state.sessions.main?.status).toBe("error");
    expect(state.sessions.main?.error).toEqual(sessionError);

    // Clearing error via session.updated clears SessionSummary.error
    state = reduceBackendEvent(state, {
      stream: "session",
      sessionId: "main",
      event: {
        known: true,
        durable: false,
        event: "session.updated",
        data: {
          ...baseSummary,
          status: "idle",
          error: null,
        },
      },
    });
    expect(state.sessions.main?.status).toBe("idle");
    expect(state.sessions.main?.error).toBeNull();
  });

  test("reduces non-durable plan.updated/plan.removed, snapshot restore, run.finished auto-clear, and announces completion only once", () => {
    const backendId = "backend-plan-test";
    const summary: SessionSummary = {
      id: "main",
      title: "Main",
      status: "working",
      epoch: "ep_plan",
      unread_count: 0,
      pending_approvals: 0,
      open_questions: 0,
      last_seq: 1,
      read_seq: 1,
      updated_at: "2026-12-17T10:00:00.000Z",
    };
    const store = useAppStore.getState();
    store.resetAll();
    store.upsertHomeBackendFromInfo("http://127.0.0.1:4174", {
      protocol: "usp/1",
      backend_id: backendId,
      display_name: "Test",
      default_busy_mode: "steer",
      scopes: ["read", "send"],
      commands: [],
      capabilities: { plans: true },
    });
    store.setActiveSession(backendId, "main");

    const apply = (event: ParsedSessionStreamEvent, epoch = "ep_plan") => {
      useAppStore.getState().applyStreamEvent(backendId, {
        stream: "session",
        sessionId: "main",
        epoch,
        event,
      });
    };

    // Initial snapshot restores session-level plan without adding thread rows
    apply({
      known: true,
      durable: false,
      event: "session.snapshot",
      data: {
        epoch: "ep_plan",
        last_seq: 1,
        session: summary,
        events: [],
        pending_approvals: [],
        open_questions: [],
        active_runs: [{ run_id: "run_1", trigger: "user", started_at: "2026-12-17T10:00:00.000Z" }],
        plan: {
          plan_id: "plan_1",
          run_id: "run_1",
          title: "Ship dock plans",
          entries: [
            { id: "e1", content: "Inspect state", status: "in_progress" },
            { id: "e2", content: "Render dock line", status: "pending" },
          ],
          updated_at: "2026-12-17T10:00:01.000Z",
        },
      },
    });
    expect(useAppStore.getState().backends[backendId]?.threads.main?.plan?.plan_id).toBe("plan_1");
    expect(useAppStore.getState().backends[backendId]?.threads.main?.events).toHaveLength(0);
    expect(useAppStore.getState().liveAnnouncement).toBe("");

    // Intermediate progress update does not announce and adds no thread rows
    apply({
      known: true,
      durable: false,
      event: "plan.updated",
      data: {
        plan_id: "plan_1",
        run_id: "run_1",
        title: "Ship dock plans",
        entries: [
          { id: "e1", content: "Inspect state", status: "completed" },
          { id: "e2", content: "Render dock line", status: "in_progress" },
        ],
        updated_at: "2026-12-17T10:00:02.000Z",
      },
    });
    expect(useAppStore.getState().liveAnnouncement).toBe("");
    expect(useAppStore.getState().backends[backendId]?.threads.main?.events).toHaveLength(0);

    // Transition to completed announces politely once
    apply({
      known: true,
      durable: false,
      event: "plan.updated",
      data: {
        plan_id: "plan_1",
        run_id: "run_1",
        title: "Ship dock plans",
        entries: [
          { id: "e1", content: "Inspect state", status: "completed" },
          { id: "e2", content: "Render dock line", status: "completed" },
        ],
        updated_at: "2026-12-17T10:00:03.000Z",
      },
    });
    expect(useAppStore.getState().liveAnnouncement).toBe("Plan completed: Ship dock plans");

    // Duplicate completed emission does not re-announce
    useAppStore.getState().announce("");
    apply({
      known: true,
      durable: false,
      event: "plan.updated",
      data: {
        plan_id: "plan_1",
        run_id: "run_1",
        title: "Ship dock plans",
        entries: [
          { id: "e1", content: "Inspect state", status: "completed" },
          { id: "e2", content: "Render dock line", status: "completed" },
        ],
        updated_at: "2026-12-17T10:00:04.000Z",
      },
    });
    expect(useAppStore.getState().liveAnnouncement).toBe("");

    // run.finished automatically clears run_id-scoped plan even without plan.removed
    apply({
      known: true,
      durable: true,
      event: "run.finished",
      data: {
        seq: 2,
        ts: "2026-12-17T10:00:05.000Z",
        run_id: "run_1",
        status: "completed",
      },
    });
    expect(useAppStore.getState().backends[backendId]?.threads.main?.plan).toBeNull();

    // Session-level plan (no run_id) survives run.finished and clears on plan.removed
    apply({
      known: true,
      durable: false,
      event: "plan.updated",
      data: {
        plan_id: "plan_session",
        entries: [{ id: "s1", content: "Ongoing checklist", status: "in_progress" }],
        updated_at: "2026-12-17T10:00:06.000Z",
      },
    });
    apply({
      known: true,
      durable: true,
      event: "run.finished",
      data: {
        seq: 3,
        ts: "2026-12-17T10:00:07.000Z",
        run_id: "run_2",
        status: "completed",
      },
    });
    expect(useAppStore.getState().backends[backendId]?.threads.main?.plan?.plan_id).toBe(
      "plan_session",
    );

    // Mismatched plan_id on plan.removed is ignored; matching clears it
    apply({
      known: true,
      durable: false,
      event: "plan.removed",
      data: { plan_id: "other_plan" },
    });
    expect(useAppStore.getState().backends[backendId]?.threads.main?.plan?.plan_id).toBe(
      "plan_session",
    );
    apply({
      known: true,
      durable: false,
      event: "plan.removed",
      data: { plan_id: "plan_session" },
    });
    expect(useAppStore.getState().backends[backendId]?.threads.main?.plan).toBeNull();
  });
});

describe("golden stream replay vs expected session.snapshot equivalence", () => {
  const GOLDEN_DIR = resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../../../../packages/protocol/golden",
  );
  const scenarios = readdirSync(GOLDEN_DIR)
    .filter((name) => name.endsWith(".jsonl"))
    .map((name) => name.slice(0, -".jsonl".length))
    .sort();

  expect(scenarios.length).toBeGreaterThan(0);

  test("at least one golden snapshot contains a non-null plan", () => {
    const scenariosWithPlan = scenarios.filter((scenario) => {
      const snapshotRaw = JSON.parse(
        readFileSync(join(GOLDEN_DIR, `${scenario}.snapshot.json`), "utf8"),
      ) as unknown;
      const parsedSnapshot = SessionSnapshotEventSchema.safeParse(snapshotRaw);
      return (
        parsedSnapshot.success &&
        parsedSnapshot.data.plan !== undefined &&
        parsedSnapshot.data.plan !== null
      );
    });
    expect(scenariosWithPlan.length).toBeGreaterThan(0);
    expect(scenariosWithPlan).toContain("plan-approval");
  });

  test("proactive-briefing: resuming mid-stream after backend sessions.snapshot does not double-count unread", () => {
    const snapshotRaw = JSON.parse(
      readFileSync(join(GOLDEN_DIR, "proactive-briefing.snapshot.json"), "utf8"),
    ) as unknown;
    const parsedSnapshot = SessionSnapshotEventSchema.safeParse(snapshotRaw);
    expect(parsedSnapshot.success).toBe(true);
    if (!parsedSnapshot.success) return;
    const snapshot = parsedSnapshot.data;
    expect(snapshot.session.unread_count).toBe(1);

    const lines = readFileSync(join(GOLDEN_DIR, "proactive-briefing.jsonl"), "utf8")
      .trim()
      .split("\n");
    const frames = lines.map(
      (line) => JSON.parse(line) as { id?: string; event: string; data: Record<string, unknown> },
    );

    // 1. Apply prefix through seq 6 (before seq 7 unread assistant message.created)
    let resumed = makeBackendState({
      sessions: {
        main: {
          ...snapshot.session,
          status: "idle",
          unread_count: 0,
          pending_approvals: 0,
          open_questions: 0,
          updated_at: "1970-01-01T00:00:00.000Z",
          epoch: "",
          last_seq: 0,
        },
      },
    });
    const splitIndex = frames.findIndex((f) => f.id === `${snapshot.epoch}:6`);
    expect(splitIndex).toBeGreaterThanOrEqual(0);
    for (const frame of frames.slice(0, splitIndex + 1)) {
      const parsed = parseSessionStreamEvent(frame.event, frame.data);
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;
      const epoch = frame.id !== undefined ? (parseEventId(frame.id)?.epoch ?? null) : null;
      resumed = reduceBackendEvent(resumed, {
        stream: "session",
        sessionId: "main",
        event: parsed.value,
        epoch,
      });
    }
    expect(resumed.threads.main?.lastSeq).toBe(6);

    // 2. Backend stream delivers sessions.snapshot already counting seq 7..9 (unread_count: 1, last_seq: 9)
    resumed = reduceBackendEvent(resumed, {
      stream: "backend",
      event: makeBackendEvent("sessions.snapshot", {
        sessions: [snapshot.session],
        pending_approvals: snapshot.pending_approvals,
        open_questions: snapshot.open_questions,
      }),
    });
    expect(resumed.sessions.main?.unread_count).toBe(1);
    expect(resumed.sessions.main?.last_seq).toBe(9);

    // 3. Session stream resumes from Last-Event-ID: <epoch>:6 and replays seq 7..9 + replay.complete
    for (const frame of frames.slice(splitIndex + 1)) {
      const parsed = parseSessionStreamEvent(frame.event, frame.data);
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;
      const epoch = frame.id !== undefined ? (parseEventId(frame.id)?.epoch ?? null) : null;
      resumed = reduceBackendEvent(resumed, {
        stream: "session",
        sessionId: "main",
        event: parsed.value,
        epoch,
      });
    }

    expect(resumed.sessions.main?.unread_count).toBe(1);
    expect(resumed.sessions.main).toEqual(snapshot.session);
    expect(resumed.threads.main?.lastSeq).toBe(snapshot.last_seq);
    expect(resumed.threads.main?.events).toEqual(snapshot.events);
  });

  for (const scenario of scenarios) {
    test(`${scenario}: replaying stream reaches the same state as applying session.snapshot alone`, () => {
      const snapshotRaw = JSON.parse(
        readFileSync(join(GOLDEN_DIR, `${scenario}.snapshot.json`), "utf8"),
      ) as unknown;
      const parsedSnapshot = SessionSnapshotEventSchema.safeParse(snapshotRaw);
      expect(parsedSnapshot.success).toBe(true);
      if (!parsedSnapshot.success) return;
      const snapshot = parsedSnapshot.data;

      // Seed only server-owned metadata on the initial SessionSummary; all event-derived fields
      // start zeroed so replay must derive them to match snapshot.session.
      const {
        wait: _omittedWait,
        epoch: _omittedEpoch,
        last_seq: _omittedLastSeq,
        status: _omittedStatus,
        pending_approvals: _omittedPending,
        open_questions: _omittedQuestions,
        unread_count: _omittedUnread,
        updated_at: _omittedUpdatedAt,
        ...serverMetadata
      } = snapshot.session;
      const initialSession: SessionSummary = {
        ...serverMetadata,
        status: "idle",
        unread_count: 0,
        pending_approvals: 0,
        open_questions: 0,
        updated_at: "1970-01-01T00:00:00.000Z",
        epoch: "",
        last_seq: 0,
      };

      let replayed = makeBackendState({
        sessions: { main: initialSession },
      });
      const lines = readFileSync(join(GOLDEN_DIR, `${scenario}.jsonl`), "utf8")
        .trim()
        .split("\n");
      for (const line of lines) {
        const frame = JSON.parse(line) as { id?: string; event: string; data: unknown };
        const parsed = parseSessionStreamEvent(frame.event, frame.data);
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) return;
        const epoch = frame.id !== undefined ? (parseEventId(frame.id)?.epoch ?? null) : null;
        replayed = reduceBackendEvent(replayed, {
          stream: "session",
          sessionId: "main",
          event: parsed.value,
          epoch,
        });
      }

      let fromSnapshot = makeBackendState();
      fromSnapshot = reduceBackendEvent(fromSnapshot, {
        stream: "session",
        sessionId: "main",
        event: makeSessionEvent("session.snapshot", snapshot),
      });
      fromSnapshot = reduceBackendEvent(fromSnapshot, {
        stream: "session",
        sessionId: "main",
        event: makeSessionEvent("replay.complete", { last_seq: snapshot.last_seq }),
      });

      const replayedThread = replayed.threads.main;
      const snapshotThread = fromSnapshot.threads.main;
      expect(replayedThread).toBeDefined();
      expect(snapshotThread).toBeDefined();
      if (!replayedThread || !snapshotThread) return;

      // Cursor & replay state
      expect(replayedThread.epoch).toBe(snapshot.epoch);
      expect(snapshotThread.epoch).toBe(snapshot.epoch);
      expect(replayedThread.lastSeq).toBe(snapshot.last_seq);
      expect(snapshotThread.lastSeq).toBe(snapshot.last_seq);
      expect(replayedThread.lastEventId).toBe(snapshotThread.lastEventId);
      expect(replayedThread.replaying).toBe(false);
      expect(snapshotThread.replaying).toBe(false);

      // Durable event tail matches snapshot.events (full log when <= snapshot limit)
      expect(replayedThread.events.slice(-snapshot.events.length)).toEqual(snapshotThread.events);
      expect(snapshotThread.events).toEqual(snapshot.events);

      // Pending approvals, open questions, active runs, plan, options
      const expectedApprovals = Object.fromEntries(
        snapshot.pending_approvals.map((appr) => [appr.approval_id, appr]),
      );
      const expectedQuestions = Object.fromEntries(
        snapshot.open_questions.map((q) => [q.question_id, q]),
      );
      const expectedActiveRuns = Object.fromEntries(
        snapshot.active_runs.map((run) => [run.run_id, run]),
      );

      expect(replayed.pendingApprovals).toEqual(expectedApprovals);
      expect(fromSnapshot.pendingApprovals).toEqual(expectedApprovals);

      expect(replayed.openQuestions).toEqual(expectedQuestions);
      expect(fromSnapshot.openQuestions).toEqual(expectedQuestions);

      expect(replayedThread.activeRuns).toEqual(expectedActiveRuns);
      expect(snapshotThread.activeRuns).toEqual(expectedActiveRuns);

      expect(replayedThread.plan).toEqual(snapshot.plan ?? null);
      expect(snapshotThread.plan).toEqual(snapshot.plan ?? null);

      expect(replayedThread.options).toEqual(snapshot.options);
      expect(snapshotThread.options).toEqual(snapshot.options);

      // Derived thread/dock state
      expect(replayedThread.messageStatuses).toEqual(snapshotThread.messageStatuses);
      expect(replayed.dockItems).toEqual(fromSnapshot.dockItems);

      // Session summary fields match snapshot.session
      expect(replayed.sessions.main).toEqual(snapshot.session);
      expect(fromSnapshot.sessions.main).toEqual(snapshot.session);
    });
  }
});
