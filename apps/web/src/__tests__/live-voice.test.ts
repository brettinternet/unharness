import { afterEach, describe, expect, it } from "bun:test";
import { LIVE_VOICE_CHANNEL, type LiveVoiceCapability } from "@unharness/protocol";
import { jsonResponse } from "@unharness/protocol/server";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ComposerActionButton } from "../components/ComposerActionButton";
import { LiveVoiceBar, LiveVoiceRemoteBar } from "../components/LiveVoiceBar";
import { LiveVoiceSheet } from "../components/LiveVoiceSheet";
import type { FetchLike } from "../lib/api";
import {
  buildLiveAudioWebSocketUrl,
  computeLiveComposerPresence,
  LIVE_VOICE_WORKLET_URL,
  LiveVoiceClient,
  type LiveVoiceNavigatorLike,
  type LiveVoiceWebSocketLike,
  resolveEffectiveLiveVoiceSelection,
  saveLiveVoicePreference,
  selectLiveVoiceTransport,
  stageLiveCallContext,
  unlockLiveVoiceAudioGesture,
  unstageLiveCallContext,
  updateLiveComposerPresence,
} from "../lib/live-voice";
import { buildSettledTimeline } from "../lib/timeline";
import type { WakeLockDocumentLike } from "../lib/voice";
import {
  createEmptyThreadState,
  type ReducibleBackendState,
  reduceBackendEvent,
} from "../state/reducer";

const FAKE_TICKET = "A".repeat(43);

function createMockTrack() {
  const listeners = new Map<string, Set<() => void>>();
  const track = {
    kind: "audio",
    enabled: true,
    readyState: "live" as "live" | "ended",
    stopped: false,
    stop() {
      this.stopped = true;
      this.readyState = "ended";
    },
    addEventListener(type: string, fn: () => void) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: () => void) {
      listeners.get(type)?.delete(fn);
    },
    emit(type: string) {
      for (const fn of listeners.get(type) ?? []) fn();
    },
  };
  return track;
}

function createMockStream(track = createMockTrack()) {
  return {
    track,
    stream: {
      getTracks: () => [track],
      getAudioTracks: () => [track],
    } as unknown as MediaStream,
  };
}

function createMockDocument() {
  const listeners = new Set<() => void>();
  let visibilityState: DocumentVisibilityState = "visible";
  const doc: WakeLockDocumentLike & { setVisibility: (next: DocumentVisibilityState) => void } = {
    get visibilityState() {
      return visibilityState;
    },
    addEventListener(_type, listener) {
      listeners.add(listener);
    },
    removeEventListener(_type, listener) {
      listeners.delete(listener);
    },
    setVisibility(next) {
      visibilityState = next;
      for (const fn of listeners) fn();
    },
  };
  return doc;
}

function createMockWebSocket() {
  const sent: Array<string | ArrayBuffer | ArrayBufferView | Blob> = [];
  let closed = false;
  const ws: LiveVoiceWebSocketLike & {
    sent: typeof sent;
    closed: boolean;
    triggerOpen: () => void;
    triggerMessage: (data: unknown) => void;
    triggerClose: (code?: number) => void;
  } = {
    binaryType: "arraybuffer",
    readyState: 0,
    onopen: null,
    onmessage: null,
    onerror: null,
    onclose: null,
    sent,
    get closed() {
      return closed;
    },
    send(data) {
      sent.push(data);
    },
    close() {
      closed = true;
      (this as { readyState: number }).readyState = 3;
    },
    triggerOpen() {
      (this as { readyState: number }).readyState = 1;
      this.onopen?.(new Event("open"));
    },
    triggerMessage(data) {
      this.onmessage?.({ data } as MessageEvent);
    },
    triggerClose(code = 1006) {
      (this as { readyState: number }).readyState = 3;
      this.onclose?.({ code } as CloseEvent);
    },
  };
  return ws;
}

afterEach(() => {
  // No global leakage between tests.
});

describe("Live Voice transport selection and URL security", () => {
  it("picks the first supported transport in backend order with no client-side setting", () => {
    const both: LiveVoiceCapability = { transports: ["websocket", "webrtc"] };
    expect(
      selectLiveVoiceTransport(both, {
        hasGetUserMedia: true,
        hasWebSocket: true,
        hasAudioContext: true,
        hasRtcPeerConnection: true,
      }),
    ).toBe("websocket");

    expect(
      selectLiveVoiceTransport(
        { transports: ["webrtc", "websocket"] },
        {
          hasGetUserMedia: true,
          hasWebSocket: true,
          hasAudioContext: true,
          hasRtcPeerConnection: true,
        },
      ),
    ).toBe("webrtc");

    expect(
      selectLiveVoiceTransport(
        { transports: ["webrtc", "websocket"] },
        {
          hasGetUserMedia: true,
          hasWebSocket: true,
          hasAudioContext: true,
          hasRtcPeerConnection: false,
        },
      ),
    ).toBe("websocket");

    expect(
      selectLiveVoiceTransport(both, {
        hasGetUserMedia: false,
        hasWebSocket: true,
        hasAudioContext: true,
        hasRtcPeerConnection: true,
      }),
    ).toBeNull();
  });

  it("builds WS(S) audio URLs with zero query strings and keeps the worklet as a same-origin static module", () => {
    expect(
      buildLiveAudioWebSocketUrl(
        "https://agent.example.test",
        "/usp/v1/sessions/main/live/calls/call_1/audio?leak=nope#frag",
      ),
    ).toBe("wss://agent.example.test/usp/v1/sessions/main/live/calls/call_1/audio");

    expect(
      buildLiveAudioWebSocketUrl(
        "http://127.0.0.1:8787",
        "/usp/v1/sessions/main/live/calls/call_1/audio",
      ),
    ).toBe("ws://127.0.0.1:8787/usp/v1/sessions/main/live/calls/call_1/audio");

    expect(LIVE_VOICE_WORKLET_URL).toBe("/worklets/live-voice-processor.js");
    expect(LIVE_VOICE_WORKLET_URL.startsWith("data:")).toBe(false);
    expect(LIVE_VOICE_WORKLET_URL.startsWith("blob:")).toBe(false);
  });
});

describe("LiveVoiceClient WebSocket transport", () => {
  it("authenticates via first-frame audio_ticket, handles mute, barge-in flush, Wake Lock, visibility/VPN pause-resume, and immediate track teardown", async () => {
    const doc = createMockDocument();
    const audioSession = { type: "auto" };
    let wakeLockAcquires = 0;
    let wakeLockReleases = 0;
    let callCounter = 0;
    let deleteCount = 0;
    const mockSockets: Array<ReturnType<typeof createMockWebSocket>> = [];
    const mockStreams: Array<ReturnType<typeof createMockStream>> = [];

    const nav: LiveVoiceNavigatorLike = {
      audioSession,
      mediaDevices: {
        getUserMedia: async () => {
          const created = createMockStream();
          mockStreams.push(created);
          return created.stream;
        },
      },
    };

    const fetchFn: FetchLike = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (init?.method === "POST" && url.endsWith("/live/calls")) {
        callCounter += 1;
        return jsonResponse(
          {
            call_id: `call_ws_${callCounter}`,
            transport: "websocket",
            audio_path: `/usp/v1/sessions/main/live/calls/call_ws_${callCounter}/audio`,
            audio_ticket: FAKE_TICKET,
            sample_rate: 24000,
            encoding: "pcm16",
          },
          201,
        );
      }
      if (init?.method === "DELETE" && url.includes("/live/calls/")) {
        deleteCount += 1;
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected fetch: ${init?.method} ${url}`);
    };

    let flushCount = 0;
    const unlocked = unlockLiveVoiceAudioGesture("websocket", {
      nav,
      createAudioContext: () =>
        ({
          state: "running",
          resume: async () => {},
          close: async () => {},
        }) as unknown as AudioContext,
    });
    expect(audioSession.type).toBe("play-and-record");

    const client = new LiveVoiceClient({
      origin: "http://127.0.0.1:8787",
      sessionId: "main",
      transport: "websocket",
      voice: "ash",
      unlockedGesture: unlocked,
      deps: {
        fetchFn,
        nav,
        doc,
        acquireWakeLock: () => {
          wakeLockAcquires += 1;
          return {
            release: () => {
              wakeLockReleases += 1;
            },
          };
        },
        createWebSocket: (url) => {
          expect(url).not.toContain(FAKE_TICKET);
          const ws = createMockWebSocket();
          mockSockets.push(ws);
          queueMicrotask(() => {
            ws.triggerOpen();
            ws.triggerMessage(
              JSON.stringify({
                type: "ready",
                call_id: `call_ws_${callCounter}`,
                sample_rate: 24000,
                encoding: "pcm16",
              }),
            );
          });
          return ws;
        },
      },
      onFlush: () => {
        flushCount += 1;
      },
    });

    const callId = await client.start();
    expect(callId).toBe("call_ws_1");
    expect(client.getSnapshot().status).toBe("active");
    expect(wakeLockAcquires).toBe(1);

    // First WebSocket frame MUST be the `auth` frame carrying `audio_ticket`
    const ws1 = mockSockets[0];
    expect(ws1).toBeDefined();
    expect(JSON.parse(String(ws1?.sent[0]))).toEqual({ type: "auth", ticket: FAKE_TICKET });

    // Mute sends control frame and disables mic track
    client.setMuted(true);
    expect(mockStreams[0]?.track.enabled).toBe(false);
    expect(JSON.parse(String(ws1?.sent[1]))).toEqual({ type: "mute", muted: true });
    client.setMuted(false);
    expect(mockStreams[0]?.track.enabled).toBe(true);

    // Server and client barge-in flush
    ws1?.triggerMessage(JSON.stringify({ type: "flush" }));
    client.flush();
    expect(flushCount).toBe(2);
    expect(JSON.parse(String(ws1?.sent[ws1.sent.length - 1]))).toEqual({ type: "flush" });

    // Visibility hidden pauses cleanly and releases Wake Lock
    doc.setVisibility("hidden");
    expect(client.getSnapshot().status).toBe("paused");
    expect(client.getSnapshot().pauseReason).toBe("visibility");
    expect(wakeLockReleases).toBe(1);

    // Resume on return restores active state without dropping the healthy WebSocket
    doc.setVisibility("visible");
    await client.resume();
    expect(client.getSnapshot().status).toBe("active");
    expect(wakeLockAcquires).toBe(2);

    // Unexpected WebSocket close (VPN drop) transitions to paused; resume reconnects
    ws1?.triggerClose(1006);
    expect(client.getSnapshot().status).toBe("paused");
    expect(client.getSnapshot().pauseReason).toBe("disconnected");

    const resumedCallId = await client.resume();
    expect(resumedCallId).toBe("call_ws_2");
    expect(client.getSnapshot().status).toBe("active");

    // End immediately stops all MediaStreamTracks (AirPods A2DP restore) and resets audioSession
    await client.end();
    expect(client.getSnapshot().status).toBe("ended");
    expect(mockStreams[0]?.track.stopped).toBe(true);
    expect(mockStreams[1]?.track.stopped).toBe(true);
    expect(audioSession.type).toBe("auto");
    expect(deleteCount).toBe(1);
  });
});

describe("LiveVoiceClient WebRTC transport", () => {
  it("performs gesture unlock, SDP offer/answer exchange, mute, ICE drop pause, and immediate track teardown", async () => {
    const doc = createMockDocument();
    const audioSession = { type: "auto" };
    const { stream, track } = createMockStream();
    let playCalled = 0;
    let pauseCalled = 0;
    let pcClosed = false;
    let remoteSdp = "";

    const audioEl = {
      autoplay: false,
      srcObject: null as MediaStream | null,
      setAttribute: () => {},
      play: () => {
        playCalled += 1;
        return Promise.resolve();
      },
      pause: () => {
        pauseCalled += 1;
      },
    } as unknown as HTMLAudioElement;

    const nav: LiveVoiceNavigatorLike = {
      audioSession,
      mediaDevices: {
        getUserMedia: async () => stream,
      },
    };

    const mockPc = {
      iceGatheringState: "complete",
      connectionState: "connected",
      iceConnectionState: "connected",
      localDescription: null as RTCSessionDescriptionInit | null,
      ontrack: null as ((ev: RTCTrackEvent) => void) | null,
      onconnectionstatechange: null as (() => void) | null,
      oniceconnectionstatechange: null as (() => void) | null,
      addTrack: () => ({}),
      createOffer: async () => ({
        type: "offer" as const,
        sdp: "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n",
      }),
      setLocalDescription: async (desc: RTCSessionDescriptionInit) => {
        mockPc.localDescription = desc;
      },
      setRemoteDescription: async (desc: RTCSessionDescriptionInit) => {
        remoteSdp = desc.sdp ?? "";
      },
      close: () => {
        pcClosed = true;
      },
    };

    const fetchFn: FetchLike = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (init?.method === "POST" && url.endsWith("/live/calls")) {
        const body = JSON.parse(String(init.body)) as { transport: string; sdp_offer: string };
        expect(body.transport).toBe("webrtc");
        expect(body.sdp_offer).toContain("v=0");
        return jsonResponse(
          {
            call_id: "call_rtc_1",
            transport: "webrtc",
            sdp_answer: "v=0\r\nanswer=ok\r\n",
          },
          201,
        );
      }
      if (init?.method === "DELETE") {
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected fetch: ${init?.method} ${url}`);
    };

    const unlocked = unlockLiveVoiceAudioGesture("webrtc", {
      nav,
      createAudioElement: () => audioEl,
    });
    expect(playCalled).toBe(1);
    expect(audioSession.type).toBe("play-and-record");

    const client = new LiveVoiceClient({
      origin: "http://127.0.0.1:8787",
      sessionId: "main",
      transport: "webrtc",
      unlockedGesture: unlocked,
      deps: {
        fetchFn,
        nav,
        doc,
        acquireWakeLock: () => ({ release: () => {} }),
        createPeerConnection: () => mockPc as unknown as RTCPeerConnection,
      },
    });

    const callId = await client.start();
    expect(callId).toBe("call_rtc_1");
    expect(remoteSdp).toBe("v=0\r\nanswer=ok\r\n");

    // Simulate ICE disconnect (VPN drop) -> paused
    mockPc.connectionState = "disconnected";
    mockPc.onconnectionstatechange?.();
    expect(client.getSnapshot().status).toBe("paused");
    expect(client.getSnapshot().pauseReason).toBe("disconnected");

    await client.end();
    expect(pcClosed).toBe(true);
    expect(track.stopped).toBe(true);
    expect(pauseCalled).toBe(1);
    expect(audioSession.type).toBe("auto");
  });

  it("stages silent context via POST /sessions/:id/live/calls/:call_id/context", async () => {
    let capturedBody = "";
    const fetchFn: FetchLike = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      expect(url).toBe("http://127.0.0.1:8787/usp/v1/sessions/main/live/calls/call_1/context");
      capturedBody = String(init?.body ?? "");
      return jsonResponse({ staged_id: "stg_1", call_id: "call_1" }, 202);
    };
    const res = await stageLiveCallContext(
      "http://127.0.0.1:8787",
      "main",
      "call_1",
      { text: "Q4 launch checklist" },
      { fetchFn },
    );
    expect(res).toEqual({ staged_id: "stg_1", call_id: "call_1" });
    expect(JSON.parse(capturedBody)).toMatchObject({ text: "Q4 launch checklist" });
  });

  it("cancels and deletes the server call when ended while POST /live/calls is in flight", async () => {
    const doc = createMockDocument();
    const { stream, track } = createMockStream();
    const deletedUrls: string[] = [];
    const serverEndedCallIds: string[] = [];
    const errors: string[] = [];

    const createGate: {
      resolve?: (res: Response) => void;
      markStarted?: () => void;
    } = {};
    const waitForCreateStart = new Promise<void>((resolve) => {
      createGate.markStarted = resolve;
    });

    const nav: LiveVoiceNavigatorLike = {
      mediaDevices: {
        getUserMedia: async () => stream,
      },
    };

    const fetchFn: FetchLike = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (init?.method === "POST" && url.endsWith("/live/calls")) {
        createGate.markStarted?.();
        return await new Promise<Response>((resolve) => {
          createGate.resolve = resolve;
        });
      }
      if (init?.method === "DELETE" && url.includes("/live/calls/")) {
        deletedUrls.push(url);
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected fetch: ${init?.method} ${url}`);
    };

    const client = new LiveVoiceClient({
      origin: "http://127.0.0.1:8787",
      sessionId: "main",
      transport: "websocket",
      deps: {
        fetchFn,
        nav,
        doc,
        acquireWakeLock: () => ({ release: () => {} }),
        createWebSocket: () => createMockWebSocket(),
      },
      onServerCallEnded: (id) => {
        serverEndedCallIds.push(id);
      },
      onError: (msg) => {
        errors.push(msg);
      },
    });

    const startPromise = client.start().catch(() => {});
    await waitForCreateStart;

    const endPromise = client.end();
    expect(track.stopped).toBe(true);

    createGate.resolve?.(
      jsonResponse(
        {
          call_id: "call_inflight_1",
          transport: "websocket",
          audio_path: "/usp/v1/sessions/main/live/calls/call_inflight_1/audio",
          audio_ticket: FAKE_TICKET,
          sample_rate: 24000,
          encoding: "pcm16",
        },
        201,
      ),
    );

    await Promise.all([endPromise, startPromise]);
    expect(deletedUrls).toEqual([
      "http://127.0.0.1:8787/usp/v1/sessions/main/live/calls/call_inflight_1",
    ]);
    expect(serverEndedCallIds).toEqual(["call_inflight_1"]);
    expect(errors).toEqual([]);
  });

  it("deletes the server call when WebSocket audio handshake fails after POST /live/calls", async () => {
    const doc = createMockDocument();
    const { stream } = createMockStream();
    const deletedUrls: string[] = [];
    const serverEndedCallIds: string[] = [];
    const errors: string[] = [];
    const mockSockets: Array<ReturnType<typeof createMockWebSocket>> = [];

    const nav: LiveVoiceNavigatorLike = {
      mediaDevices: {
        getUserMedia: async () => stream,
      },
    };

    const fetchFn: FetchLike = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (init?.method === "POST" && url.endsWith("/live/calls")) {
        return jsonResponse(
          {
            call_id: "call_ws_fail_1",
            transport: "websocket",
            audio_path: "/usp/v1/sessions/main/live/calls/call_ws_fail_1/audio",
            audio_ticket: FAKE_TICKET,
            sample_rate: 24000,
            encoding: "pcm16",
          },
          201,
        );
      }
      if (init?.method === "DELETE" && url.includes("/live/calls/")) {
        deletedUrls.push(url);
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected fetch: ${init?.method} ${url}`);
    };

    const client = new LiveVoiceClient({
      origin: "http://127.0.0.1:8787",
      sessionId: "main",
      transport: "websocket",
      deps: {
        fetchFn,
        nav,
        doc,
        acquireWakeLock: () => ({ release: () => {} }),
        createWebSocket: () => {
          const ws = createMockWebSocket();
          mockSockets.push(ws);
          queueMicrotask(() => {
            ws.triggerClose(4401);
          });
          return ws;
        },
      },
      onServerCallEnded: (id) => {
        serverEndedCallIds.push(id);
      },
      onError: (msg) => {
        errors.push(msg);
      },
    });

    await expect(client.start()).rejects.toThrow("Live Voice audio authentication rejected");
    expect(deletedUrls).toEqual([
      "http://127.0.0.1:8787/usp/v1/sessions/main/live/calls/call_ws_fail_1",
    ]);
    expect(serverEndedCallIds).toEqual(["call_ws_fail_1"]);
    expect(errors).toEqual(["Live Voice audio authentication rejected"]);
  });
});

describe("Live Voice reducer and UI invariants", () => {
  it("tracks ephemeral live.* events without ever inserting captions into durable events or timeline", () => {
    let state: ReducibleBackendState = {
      activeSessionId: "main",
      sessions: {},
      threads: { main: createEmptyThreadState("main") },
      pendingApprovals: {},
      openQuestions: {},
      dockItems: [],
    };

    state = reduceBackendEvent(state, {
      stream: "session",
      sessionId: "main",
      event: {
        known: true,
        durable: false,
        event: "live.started",
        data: { call_id: "call_1", device_id: "dev_phone", transport: "websocket", voice: "ash" },
      },
    });
    expect(state.threads.main?.liveCall?.callId).toBe("call_1");
    expect(state.threads.main?.liveCall?.deviceId).toBe("dev_phone");

    state = reduceBackendEvent(state, {
      stream: "session",
      sessionId: "main",
      event: {
        known: true,
        durable: false,
        event: "live.status",
        data: {
          call_id: "call_1",
          phase: "speaking",
          queued_delegations: 1,
          active_background_count: 1,
          muted: false,
        },
      },
    });
    expect(state.threads.main?.liveCall?.phase).toBe("speaking");
    expect(state.threads.main?.liveCall?.queuedDelegations).toBe(1);

    state = reduceBackendEvent(state, {
      stream: "session",
      sessionId: "main",
      event: {
        known: true,
        durable: false,
        event: "live.transcript",
        data: {
          call_id: "call_1",
          role: "assistant",
          text: "Ephemeral caption only",
          finalized: true,
          turn_id: "turn_1",
        },
      },
    });
    expect(state.threads.main?.liveCall?.transcript).toHaveLength(1);
    expect(state.threads.main?.events).toHaveLength(0);
    expect(buildSettledTimeline(state.threads.main?.events ?? []).rows).toHaveLength(0);

    state = reduceBackendEvent(state, {
      stream: "session",
      sessionId: "main",
      event: {
        known: true,
        durable: false,
        event: "live.composer_pull",
        data: { call_id: "call_1", pull_id: "pull_1", reason: "pasted list" },
      },
    });
    expect(state.threads.main?.liveCall?.pendingComposerPull).toEqual({
      pullId: "pull_1",
      reason: "pasted list",
      seq: 1,
    });
    expect(state.threads.main?.events).toHaveLength(0);

    state = reduceBackendEvent(state, {
      stream: "session",
      sessionId: "main",
      event: {
        known: true,
        durable: false,
        event: "live.ended",
        data: { call_id: "call_1", reason: "transferred" },
      },
    });
    expect(state.threads.main?.liveCall).toBeNull();
    expect(state.threads.main?.lastEndedLiveCall?.reason).toBe("transferred");
    expect(LIVE_VOICE_CHANNEL).toBe("live_voice");
  });

  it("swaps ComposerActionButton cleanly between Live Voice, Send, and Stop, and renders accessible Live Voice controls", () => {
    const emptyIdleHtml = renderToStaticMarkup(
      createElement(ComposerActionButton, {
        showStop: false,
        showLiveVoice: true,
        stopBusy: false,
        canSend: true,
        canFollowUp: true,
        hasContent: false,
        isRunActive: false,
        textareaRef: { current: null },
        onSend: () => {},
        onStop: () => {},
        onStartLiveVoice: () => {},
      }),
    );
    expect(emptyIdleHtml).toContain('data-action="live-voice"');
    expect(emptyIdleHtml).toContain('aria-label="Start Live Voice"');

    const typingHtml = renderToStaticMarkup(
      createElement(ComposerActionButton, {
        showStop: false,
        showLiveVoice: false,
        stopBusy: false,
        canSend: true,
        canFollowUp: true,
        hasContent: true,
        isRunActive: false,
        textareaRef: { current: null },
        onSend: () => {},
        onStop: () => {},
        onStartLiveVoice: () => {},
      }),
    );
    expect(typingHtml).toContain('data-action="send"');

    const stagingHtml = renderToStaticMarkup(
      createElement(ComposerActionButton, {
        showStop: false,
        showLiveVoice: false,
        isStagingForLiveVoice: true,
        stopBusy: false,
        canSend: true,
        canFollowUp: true,
        hasContent: true,
        isRunActive: false,
        textareaRef: { current: null },
        onSend: () => {},
        onStop: () => {},
        onStartLiveVoice: () => {},
      }),
    );
    expect(stagingHtml).toContain('data-action="stage-live-voice"');
    expect(stagingHtml).toContain('aria-label="Stage for Live Voice"');

    const activeRunHtml = renderToStaticMarkup(
      createElement(ComposerActionButton, {
        showStop: true,
        showLiveVoice: false,
        stopBusy: false,
        canSend: true,
        canFollowUp: true,
        hasContent: false,
        isRunActive: true,
        textareaRef: { current: null },
        onSend: () => {},
        onStop: () => {},
        onStartLiveVoice: () => {},
      }),
    );
    expect(activeRunHtml).toContain('data-action="stop"');

    const barHtml = renderToStaticMarkup(
      createElement(LiveVoiceBar, {
        displayPhase: "listening",
        level: 0.4,
        muted: false,
        paused: false,
        captionsVisible: true,
        latestCaption: {
          turnId: "t1",
          role: "assistant",
          text: "On it, drafting the update.",
          finalized: true,
        },
        workCount: 2,
        stagedItems: [{ stagedId: "stg_1", label: "3 lines" }],
        onUnstageItem: () => {},
        onToggleMute: () => {},
        onTogglePause: () => {},
        onExpand: () => {},
        onEnd: () => {},
      }),
    );
    expect(barHtml).toContain('data-testid="live-voice-bar"');
    expect(barHtml).toContain("Listening");
    expect(barHtml).toContain("On it, drafting the update.");
    expect(barHtml).toContain("2 active");
    expect(barHtml).toContain("Staged: 3 lines");
    expect(barHtml).toContain('data-testid="live-voice-unstage-button"');
    expect(barHtml).toContain("touch-target");

    const remoteHtml = renderToStaticMarkup(
      createElement(LiveVoiceRemoteBar, {
        remoteCall: {
          callId: "call_remote",
          deviceId: "dev_phone",
          transport: "websocket",
          phase: "listening",
          muted: false,
          queuedDelegations: 0,
          activeBackgroundCount: 0,
          stagedCount: 0,
          transcript: [],
        },
        onTakeOver: () => {},
        onEnd: () => {},
      }),
    );
    expect(remoteHtml).toContain("On a call · dev_phone");
    expect(remoteHtml).toContain("Take over");
    expect(remoteHtml).toContain('data-testid="live-voice-remote-end"');

    const sheetHtml = renderToStaticMarkup(
      createElement(LiveVoiceSheet, {
        open: true,
        displayPhase: "speaking",
        level: 0.5,
        muted: false,
        paused: false,
        captionsVisible: true,
        transcript: [{ turnId: "t1", role: "user", text: "Ship it", finalized: true }],
        needsYouCount: 1,
        workCount: 1,
        onToggleMute: () => {},
        onTogglePause: () => {},
        onCollapse: () => {},
        onOpenNeedsYou: () => {},
        onEnd: () => {},
      }),
    );
    expect(sheetHtml).toContain('role="dialog"');
    expect(sheetHtml).toContain("Needs You (1)");
    expect(sheetHtml).toContain("Ship it");
  });

  it("computes metadata-only composer presence and calls composer presence + unstage endpoints", async () => {
    const presence = computeLiveComposerPresence(
      "Check https://example.test/docs\n- item 2",
      1,
      false,
    );
    expect(presence).toEqual({
      has_text: true,
      char_count: 40,
      line_count: 2,
      has_urls: true,
      attachment_count: 1,
    });
    expect(computeLiveComposerPresence("/clear", 0, true)).toEqual({
      has_text: false,
      char_count: 0,
      line_count: 0,
      has_urls: false,
      attachment_count: 0,
    });

    const seen: Array<{ url: string; method: string; body?: string }> = [];
    const fetchFn: FetchLike = async (url, init) => {
      seen.push({
        url: String(url),
        method: init?.method ?? "GET",
        body: typeof init?.body === "string" ? init.body : undefined,
      });
      return new Response(null, { status: 204 });
    };

    await updateLiveComposerPresence("https://agent.example.test", "main", "call_1", presence, {
      fetchFn,
      auth: { mode: "cookie" },
    });
    await unstageLiveCallContext("https://agent.example.test", "main", "call_1", "stg_1", {
      fetchFn,
      auth: { mode: "cookie" },
    });

    expect(seen[0]?.method).toBe("PUT");
    expect(seen[0]?.url).toContain("/sessions/main/live/calls/call_1/composer");
    expect(seen[0]?.body).not.toContain("example.test");
    expect(seen[1]?.method).toBe("DELETE");
    expect(seen[1]?.url).toContain("/sessions/main/live/calls/call_1/context/stg_1");
  });
});

describe("LiveVoiceProcessor AudioWorklet playback queue", () => {
  it("buffers >10s of burst PCM16 audio without dropping/skipping samples and clears immediately on flush", async () => {
    const workletPath = new URL("../../public/worklets/live-voice-processor.js", import.meta.url);
    const source = await Bun.file(workletPath).text();

    type ProcessorInstance = {
      port: {
        onmessage: ((ev: { data: unknown }) => void) | null;
        postMessage: (msg: unknown) => void;
      };
      process: (inputs: Float32Array[][], outputs: Float32Array[][]) => boolean;
    };
    type ProcessorCtor = new (options?: unknown) => ProcessorInstance;

    let registeredCtor: ProcessorCtor | null = null;
    class StubAudioWorkletProcessor {
      port: ProcessorInstance["port"] = {
        onmessage: null,
        postMessage: () => {},
      };
    }

    const loadWorklet = new Function(
      "AudioWorkletProcessor",
      "registerProcessor",
      "sampleRate",
      source,
    ) as (
      base: typeof StubAudioWorkletProcessor,
      register: (name: string, ctor: ProcessorCtor) => void,
      rate: number,
    ) => void;

    loadWorklet(
      StubAudioWorkletProcessor,
      (_name, ctor) => {
        registeredCtor = ctor;
      },
      24_000,
    );

    expect(registeredCtor).not.toBeNull();
    const processor = new (registeredCtor as unknown as ProcessorCtor)({
      processorOptions: { targetSampleRate: 24_000 },
    });

    // Enqueue 15 seconds (360,000 samples @ 24kHz) in 1-second bursts before any playback runs.
    // A 10-second ring buffer would overwrite the first 5 seconds; FIFO queue must preserve all 15s.
    const seconds = 15;
    const samplesPerChunk = 24_000;
    for (let s = 1; s <= seconds; s += 1) {
      const pcm = new Int16Array(samplesPerChunk);
      pcm.fill(s * 1000);
      processor.port.onmessage?.({ data: { type: "playback", pcm16: pcm.buffer } });
    }

    // Drain first sample of each 1-second block and verify exact ordering (1000..15000 / 32768).
    const outFrame = new Float32Array(128);
    const readSamples = (count: number): Float32Array => {
      const result = new Float32Array(count);
      let written = 0;
      while (written < count) {
        processor.process([], [[outFrame]]);
        const take = Math.min(outFrame.length, count - written);
        result.set(outFrame.subarray(0, take), written);
        written += take;
      }
      return result;
    };

    // Read 24,000 * 15 = 360,000 samples (exact multiple of 128? 24000/128 = 187.5, so read 360,064)
    const all = readSamples(360_064);
    for (let s = 1; s <= seconds; s += 1) {
      const expected = (s * 1000) / 32768;
      const sampleIndex = (s - 1) * samplesPerChunk + 10;
      expect(all[sampleIndex]).toBeCloseTo(expected, 4);
    }
    // After draining all 15s, output returns to silence.
    expect(all[360_000]).toBe(0);

    // Enqueue audio and immediately flush -> next output quantum must be silent.
    const burst = new Int16Array(2400);
    burst.fill(16_000);
    processor.port.onmessage?.({ data: { type: "playback", pcm16: burst.buffer } });
    processor.port.onmessage?.({ data: { type: "flush" } });
    processor.process([], [[outFrame]]);
    expect(outFrame[0]).toBe(0);
  });
});

describe("Live Voice model/voice selection and per-model transport", () => {
  it("resolves defaults, validates stored prefs, handles fixed-voice models, and respects per-model transports", () => {
    const store = new Map<string, string>();
    const prevStorage = (globalThis as { localStorage?: unknown }).localStorage;
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
      },
    });
    try {
      const capability: LiveVoiceCapability = {
        transports: ["webrtc", "websocket"],
        default_model: "elevenlabs/realtime-v1-max",
        default_voice: "george",
        models: [
          {
            id: "elevenlabs/realtime-v1-max",
            label: "ElevenLabs Realtime v1 Max",
            transports: ["websocket"],
            default_voice: "george",
            voices: [
              { id: "george", label: "George" },
              { id: "sarah", label: "Sarah" },
            ],
          },
          {
            id: "openai:gpt-realtime-2.1",
            label: "OpenAI GPT Realtime 2.1",
            transports: ["webrtc", "websocket"],
            default_voice: "marin",
            voices: [
              { id: "marin", label: "Marin" },
              { id: "ash", label: "Ash" },
            ],
          },
          {
            id: "microsoft/realtime-flash-1",
            label: "Microsoft Realtime Flash 1",
            transports: ["websocket"],
            voices: [],
          },
        ],
      };

      const browserSupport = {
        hasGetUserMedia: true,
        hasWebSocket: true,
        hasAudioContext: true,
        hasRtcPeerConnection: true,
      };

      // Default picks ElevenLabs (WebSocket-only even though top-level capability includes webrtc).
      const def = resolveEffectiveLiveVoiceSelection("bk_1", capability);
      expect(def).toEqual({
        model: "elevenlabs/realtime-v1-max",
        voice: "george",
        transports: ["websocket"],
      });
      expect(selectLiveVoiceTransport(capability, browserSupport, def.transports)).toBe(
        "websocket",
      );

      // Selecting direct OpenAI switches transport to webrtc and validates voice.
      saveLiveVoicePreference("bk_1", { model: "openai:gpt-realtime-2.1", voice: "ash" });
      const oa = resolveEffectiveLiveVoiceSelection("bk_1", capability);
      expect(oa).toEqual({
        model: "openai:gpt-realtime-2.1",
        voice: "ash",
        transports: ["webrtc", "websocket"],
      });
      expect(selectLiveVoiceTransport(capability, browserSupport, oa.transports)).toBe("webrtc");

      // Fixed-voice model omits voice cleanly.
      saveLiveVoicePreference("bk_1", { model: "microsoft/realtime-flash-1", voice: "ash" });
      const ms = resolveEffectiveLiveVoiceSelection("bk_1", capability);
      expect(ms).toEqual({
        model: "microsoft/realtime-flash-1",
        transports: ["websocket"],
      });

      // Unknown stored model falls back cleanly to default model + voice.
      saveLiveVoicePreference("bk_1", { model: "removed/model", voice: "sarah" });
      const fallback = resolveEffectiveLiveVoiceSelection("bk_1", capability);
      expect(fallback.model).toBe("elevenlabs/realtime-v1-max");
      expect(fallback.voice).toBe("sarah");
    } finally {
      if (prevStorage === undefined) {
        delete (globalThis as { localStorage?: unknown }).localStorage;
      } else {
        Object.defineProperty(globalThis, "localStorage", {
          configurable: true,
          value: prevStorage,
        });
      }
    }
  });
});
