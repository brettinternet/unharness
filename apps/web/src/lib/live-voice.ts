import {
  type Attachment,
  assertSecureUspUrl,
  type CreateLiveCallRequest,
  type CreateLiveCallResponse,
  CreateLiveCallResponseSchema,
  generateUuidV7,
  LIVE_AUDIO_WS_CLOSE_UNAUTHORIZED,
  LiveAudioServerFrameSchema,
  type LiveComposerPresence,
  type LiveVoiceCapability,
  type LiveVoiceTransport,
  type StageLiveCallContextRequest,
  type StageLiveCallContextResponse,
  StageLiveCallContextResponseSchema,
  type UspAuth,
} from "@unharness/protocol";
import {
  buildAuthRequestInit,
  buildHomeEndpoint,
  type FetchLike,
  readProblem,
  resolveRequestAuth,
  UspApiError,
} from "./api";
import {
  readStoredLiveVoicePreference,
  resolveEffectiveLiveVoiceSelection,
  saveLiveVoicePreference,
} from "./live-voice-prefs";
import {
  acquireVoiceWakeLock,
  createAudioLevelMonitor,
  SPEECH_AUDIO_CONSTRAINTS,
  type VoiceWakeLockHandle,
  type WakeLockDocumentLike,
  type WakeLockNavigatorLike,
} from "./voice";

export {
  type LiveVoicePreference,
  type ResolvedLiveVoiceSelection,
  readStoredLiveVoicePreference,
  resolveEffectiveLiveVoiceSelection,
  saveLiveVoicePreference,
} from "./live-voice-prefs";

/**
 * Same-origin static AudioWorklet module URL.
 * Never inlined as `data:` or `blob:` so strict `script-src 'self'` CSP holds.
 */
export const LIVE_VOICE_WORKLET_URL = "/worklets/live-voice-processor.js";

const WEBRTC_ICE_GATHER_TIMEOUT_MS = 350;

export interface LiveVoiceBrowserSupport {
  hasGetUserMedia?: boolean;
  hasWebSocket?: boolean;
  hasAudioContext?: boolean;
  hasRtcPeerConnection?: boolean;
}

export interface AudioSessionLike {
  type: string;
}

export interface LiveVoiceNavigatorLike extends WakeLockNavigatorLike {
  mediaDevices?: {
    getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  };
  audioSession?: AudioSessionLike;
}

interface WebkitAudioWindow extends Window {
  webkitAudioContext?: typeof AudioContext;
}

/**
 * Pick the first transport in the backend's advertised `transports` list that this browser
 * supports. Per `docs/protocol.md` §11 and UNH-75, there is no client-side transport setting.
 */
export function selectLiveVoiceTransport(
  capability: LiveVoiceCapability | null | undefined,
  support?: LiveVoiceBrowserSupport,
  modelTransports?: readonly LiveVoiceTransport[],
): LiveVoiceTransport | null {
  const candidates =
    modelTransports && modelTransports.length > 0 ? modelTransports : capability?.transports;
  if (!capability || !Array.isArray(candidates) || candidates.length === 0) {
    return null;
  }

  const hasGetUserMedia =
    support?.hasGetUserMedia ??
    (typeof navigator !== "undefined" &&
      typeof navigator.mediaDevices?.getUserMedia === "function");
  if (!hasGetUserMedia) {
    return null;
  }

  const hasWebSocket = support?.hasWebSocket ?? typeof WebSocket === "function";
  const hasAudioContext =
    support?.hasAudioContext ??
    (typeof window !== "undefined" &&
      (typeof AudioContext === "function" ||
        typeof (window as WebkitAudioWindow).webkitAudioContext === "function"));
  const hasRtcPeerConnection =
    support?.hasRtcPeerConnection ?? typeof RTCPeerConnection === "function";

  for (const transport of candidates) {
    if (transport === "webrtc" && hasRtcPeerConnection) {
      return "webrtc";
    }
    if (transport === "websocket" && hasWebSocket && hasAudioContext) {
      return "websocket";
    }
  }
  return null;
}

export function readPreferredLiveVoice(
  backendId: string,
  capability: LiveVoiceCapability | null | undefined,
): string | undefined {
  return resolveEffectiveLiveVoiceSelection(backendId, capability).voice;
}

export function writePreferredLiveVoice(backendId: string, voiceId: string): void {
  const prev = readStoredLiveVoicePreference(backendId);
  saveLiveVoicePreference(backendId, { ...prev, voice: voiceId });
}

/**
 * Convert an HTTP(S) USP origin and `audio_path` into a WS(S) URL with zero query parameters
 * or fragments so `audio_ticket` and bearer credentials never appear in URLs.
 */
export function buildLiveAudioWebSocketUrl(origin: string, audioPath: string): string {
  const base = assertSecureUspUrl(origin);
  const url = new URL(audioPath, base);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.search = "";
  url.hash = "";
  return url.toString();
}

// ---------------------------------------------------------------------------
// Live Voice HTTP API helpers
// ---------------------------------------------------------------------------

export async function createLiveCall(
  origin: string,
  sessionId: string,
  request: CreateLiveCallRequest,
  options: { fetchFn?: FetchLike; auth?: UspAuth; signal?: AbortSignal } = {},
): Promise<CreateLiveCallResponse> {
  const fetchFn = options.fetchFn ?? fetch;
  const url = buildHomeEndpoint(origin, `/sessions/${encodeURIComponent(sessionId)}/live/calls`);
  const { credentials, headers } = buildAuthRequestInit(resolveRequestAuth(origin, options.auth), {
    "Content-Type": "application/json",
    Accept: "application/json",
  });
  const response = await fetchFn(url, {
    method: "POST",
    credentials,
    headers,
    body: JSON.stringify(request),
    signal: options.signal,
  });

  if (!response.ok) {
    const problem = await readProblem(response);
    throw new UspApiError(
      response.status,
      problem?.code ?? "live_call_failed",
      problem?.detail ?? problem?.title ?? `Live Voice start failed (HTTP ${response.status})`,
      problem,
    );
  }

  const json: unknown = await response.json();
  const parsed = CreateLiveCallResponseSchema.safeParse(json);
  if (!parsed.success) {
    throw new UspApiError(502, "invalid_response", "Invalid /live/calls payload from backend");
  }
  return parsed.data;
}

const URL_PATTERN = /https?:\/\/\S+/i;

export { computeLiveComposerPresence } from "./live-composer-presence";

/** Build a short, calm label for a staged context chip (no raw content leak). */
export function summarizeStagedContextItem(input: {
  text?: string;
  attachments?: readonly Attachment[];
}): string {
  const parts: string[] = [];
  const trimmed = input.text?.trim() ?? "";
  if (trimmed.length > 0) {
    const lines = trimmed.split(/\r?\n/).length;
    if (lines > 1) {
      parts.push(`${lines} lines`);
    } else if (URL_PATTERN.test(trimmed) && !/\s/.test(trimmed)) {
      parts.push("Link");
    } else if (trimmed.length <= 28) {
      parts.push(trimmed);
    } else {
      parts.push(`${trimmed.slice(0, 25).trimEnd()}…`);
    }
  }
  const count = input.attachments?.length ?? 0;
  if (count === 1) {
    parts.push(input.attachments?.[0]?.name || "1 file");
  } else if (count > 1) {
    parts.push(`${count} files`);
  }
  return parts.join(" · ") || "Note";
}

export async function stageLiveCallContext(
  origin: string,
  sessionId: string,
  callId: string,
  input: {
    text?: string;
    attachments?: Attachment[];
    idempotencyKey?: string;
    pullId?: string;
    empty?: boolean;
  },
  options: { fetchFn?: FetchLike; auth?: UspAuth; signal?: AbortSignal } = {},
): Promise<StageLiveCallContextResponse> {
  const fetchFn = options.fetchFn ?? fetch;
  const url = buildHomeEndpoint(
    origin,
    `/sessions/${encodeURIComponent(sessionId)}/live/calls/${encodeURIComponent(callId)}/context`,
  );
  const body: StageLiveCallContextRequest = {
    idempotency_key: input.idempotencyKey ?? generateUuidV7(),
    ...(input.text !== undefined && input.text.trim().length > 0 ? { text: input.text } : {}),
    ...(input.attachments !== undefined && input.attachments.length > 0
      ? { attachments: input.attachments }
      : {}),
    ...(input.pullId !== undefined ? { pull_id: input.pullId } : {}),
    ...(input.empty === true ? { empty: true } : {}),
  };
  const { credentials, headers } = buildAuthRequestInit(resolveRequestAuth(origin, options.auth), {
    "Content-Type": "application/json",
    Accept: "application/json",
  });
  const response = await fetchFn(url, {
    method: "POST",
    credentials,
    headers,
    body: JSON.stringify(body),
    signal: options.signal,
  });

  if (!response.ok) {
    const problem = await readProblem(response);
    throw new UspApiError(
      response.status,
      problem?.code ?? "live_context_failed",
      problem?.detail ?? problem?.title ?? `Context staging failed (HTTP ${response.status})`,
      problem,
    );
  }

  const json: unknown = await response.json();
  const parsed = StageLiveCallContextResponseSchema.safeParse(json);
  if (!parsed.success) {
    throw new UspApiError(502, "invalid_response", "Invalid /context payload from backend");
  }
  return parsed.data;
}

export async function unstageLiveCallContext(
  origin: string,
  sessionId: string,
  callId: string,
  stagedId: string,
  options: { fetchFn?: FetchLike; auth?: UspAuth; signal?: AbortSignal } = {},
): Promise<void> {
  const fetchFn = options.fetchFn ?? fetch;
  const url = buildHomeEndpoint(
    origin,
    `/sessions/${encodeURIComponent(sessionId)}/live/calls/${encodeURIComponent(callId)}/context/${encodeURIComponent(stagedId)}`,
  );
  const { credentials, headers } = buildAuthRequestInit(resolveRequestAuth(origin, options.auth), {
    Accept: "application/json",
  });
  const response = await fetchFn(url, {
    method: "DELETE",
    credentials,
    headers,
    signal: options.signal,
  });

  if (!response.ok && response.status !== 204 && response.status !== 404) {
    const problem = await readProblem(response);
    throw new UspApiError(
      response.status,
      problem?.code ?? "live_unstage_failed",
      problem?.detail ?? problem?.title ?? `Unstage context failed (HTTP ${response.status})`,
      problem,
    );
  }
}

export async function updateLiveComposerPresence(
  origin: string,
  sessionId: string,
  callId: string,
  presence: LiveComposerPresence,
  options: { fetchFn?: FetchLike; auth?: UspAuth; signal?: AbortSignal } = {},
): Promise<void> {
  const fetchFn = options.fetchFn ?? fetch;
  const url = buildHomeEndpoint(
    origin,
    `/sessions/${encodeURIComponent(sessionId)}/live/calls/${encodeURIComponent(callId)}/composer`,
  );
  const { credentials, headers } = buildAuthRequestInit(resolveRequestAuth(origin, options.auth), {
    "Content-Type": "application/json",
    Accept: "application/json",
  });
  const response = await fetchFn(url, {
    method: "PUT",
    credentials,
    headers,
    body: JSON.stringify(presence),
    signal: options.signal,
  });

  if (!response.ok && response.status !== 204 && response.status !== 404) {
    const problem = await readProblem(response);
    throw new UspApiError(
      response.status,
      problem?.code ?? "live_composer_presence_failed",
      problem?.detail ??
        problem?.title ??
        `Composer presence update failed (HTTP ${response.status})`,
      problem,
    );
  }
}

export async function endLiveCall(
  origin: string,
  sessionId: string,
  callId: string,
  options: { fetchFn?: FetchLike; auth?: UspAuth; signal?: AbortSignal } = {},
): Promise<void> {
  const fetchFn = options.fetchFn ?? fetch;
  const url = buildHomeEndpoint(
    origin,
    `/sessions/${encodeURIComponent(sessionId)}/live/calls/${encodeURIComponent(callId)}`,
  );
  const { credentials, headers } = buildAuthRequestInit(resolveRequestAuth(origin, options.auth), {
    Accept: "application/json",
  });
  const response = await fetchFn(url, {
    method: "DELETE",
    credentials,
    headers,
    signal: options.signal,
  });

  if (!response.ok && response.status !== 204 && response.status !== 404) {
    const problem = await readProblem(response);
    throw new UspApiError(
      response.status,
      problem?.code ?? "live_end_failed",
      problem?.detail ?? problem?.title ?? `End Live Voice call failed (HTTP ${response.status})`,
      problem,
    );
  }
}

// ---------------------------------------------------------------------------
// Gesture unlock & audio/peer teardown helpers
// ---------------------------------------------------------------------------

export interface UnlockedAudioGesture {
  audioContext: AudioContext | null;
  audioElement: HTMLAudioElement | null;
}

/**
 * Synchronously unlock Web Audio / `<audio>` playback and request `play-and-record` audio session
 * inside the user's call-start gesture tick (before any `await`), matching iOS Safari / WebKit
 * gesture requirements (`docs/architecture.md` §5).
 */
export function unlockLiveVoiceAudioGesture(
  transport: LiveVoiceTransport,
  deps?: {
    createAudioContext?: (options?: AudioContextOptions) => AudioContext;
    createAudioElement?: () => HTMLAudioElement;
    nav?: LiveVoiceNavigatorLike;
  },
): UnlockedAudioGesture {
  const nav =
    deps?.nav ?? (typeof navigator !== "undefined" ? (navigator as LiveVoiceNavigatorLike) : null);
  try {
    if (nav?.audioSession) {
      nav.audioSession.type = "play-and-record";
    }
  } catch {
    // Ignore unsupported audioSession type errors.
  }

  let audioContext: AudioContext | null = null;
  let audioElement: HTMLAudioElement | null = null;

  if (transport === "websocket") {
    try {
      const makeCtx =
        deps?.createAudioContext ??
        ((opts?: AudioContextOptions) => {
          const Ctor =
            typeof AudioContext === "function"
              ? AudioContext
              : (window as WebkitAudioWindow).webkitAudioContext;
          if (!Ctor) throw new Error("AudioContext unavailable");
          try {
            return new Ctor(opts);
          } catch {
            return new Ctor();
          }
        });
      audioContext = makeCtx({ sampleRate: 24000 });
      if (audioContext.state === "suspended") {
        void audioContext.resume().catch(() => {});
      }
    } catch {
      audioContext = null;
    }
  } else if (transport === "webrtc") {
    try {
      audioElement =
        deps?.createAudioElement?.() ??
        (typeof document !== "undefined" ? document.createElement("audio") : null);
      if (audioElement) {
        audioElement.autoplay = true;
        audioElement.setAttribute?.("playsinline", "true");
        (audioElement as HTMLAudioElement & { playsInline?: boolean }).playsInline = true;
        const playResult = audioElement.play?.();
        if (playResult && typeof playResult.catch === "function") {
          void playResult.catch(() => {});
        }
      }
    } catch {
      audioElement = null;
    }
  }

  return { audioContext, audioElement };
}

function resetAudioSession(nav?: LiveVoiceNavigatorLike | null): void {
  const target =
    nav ?? (typeof navigator !== "undefined" ? (navigator as LiveVoiceNavigatorLike) : null);
  try {
    if (target?.audioSession) {
      target.audioSession.type = "auto";
    }
  } catch {
    // Ignore audioSession reset errors.
  }
}

function stopMediaStreamTracks(stream: MediaStream | null | undefined): void {
  if (!stream) return;
  try {
    for (const track of stream.getTracks()) {
      track.stop();
    }
  } catch {
    // Ignore track teardown errors.
  }
}

async function acquireMicrophoneStream(nav?: LiveVoiceNavigatorLike | null): Promise<MediaStream> {
  const target =
    nav ?? (typeof navigator !== "undefined" ? (navigator as LiveVoiceNavigatorLike) : null);
  const getUserMedia = target?.mediaDevices?.getUserMedia?.bind(target.mediaDevices);
  if (!getUserMedia) {
    throw new Error("Microphone access is unavailable in this browser");
  }
  try {
    return await getUserMedia({ audio: SPEECH_AUDIO_CONSTRAINTS });
  } catch (err) {
    const name =
      err && typeof err === "object" && "name" in err && typeof err.name === "string"
        ? err.name
        : "";
    if (name === "OverconstrainedError" || name === "TypeError") {
      return await getUserMedia({ audio: true });
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Unified LiveVoiceClient (WebSocket + WebRTC)
// ---------------------------------------------------------------------------

export type LiveVoiceClientStatus = "connecting" | "active" | "paused" | "ended";

export type LiveVoicePauseReason = "manual" | "visibility" | "disconnected";

export interface LiveVoiceClientSnapshot {
  status: LiveVoiceClientStatus;
  callId: string | null;
  transport: LiveVoiceTransport;
  muted: boolean;
  pauseReason: LiveVoicePauseReason | null;
  error: string | null;
}

export interface LiveVoiceWebSocketLike {
  binaryType: BinaryType;
  readonly readyState: number;
  onopen: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  send: (data: string | ArrayBuffer | ArrayBufferView | Blob) => void;
  close: (code?: number, reason?: string) => void;
}

export interface LiveVoiceClientDeps {
  fetchFn?: FetchLike;
  auth?: UspAuth;
  createWebSocket?: (url: string) => LiveVoiceWebSocketLike;
  createPeerConnection?: () => RTCPeerConnection;
  createAudioContext?: (options?: AudioContextOptions) => AudioContext;
  createAudioElement?: () => HTMLAudioElement;
  acquireWakeLock?: (
    nav?: WakeLockNavigatorLike,
    doc?: WakeLockDocumentLike,
  ) => VoiceWakeLockHandle;
  nav?: LiveVoiceNavigatorLike;
  doc?: WakeLockDocumentLike;
  workletUrl?: string;
}

export interface LiveVoiceClientOptions {
  origin: string;
  sessionId: string;
  transport: LiveVoiceTransport;
  model?: string;
  voice?: string;
  unlockedGesture?: UnlockedAudioGesture;
  deps?: LiveVoiceClientDeps;
  onStateChange?: (snapshot: LiveVoiceClientSnapshot) => void;
  onLevel?: (level: number) => void;
  onFlush?: () => void;
  onServerCallEnded?: (callId: string) => void;
  onError?: (message: string) => void;
  onUnauthorized?: () => void;
}

export class LiveVoiceClient {
  private readonly options: LiveVoiceClientOptions;
  private readonly deps: LiveVoiceClientDeps;

  private status: LiveVoiceClientStatus = "connecting";
  private callId: string | null = null;
  private muted = false;
  private pauseReason: LiveVoicePauseReason | null = null;
  private error: string | null = null;

  private localStream: MediaStream | null = null;
  private remoteStream: MediaStream | null = null;
  private audioContext: AudioContext | null = null;
  private audioElement: HTMLAudioElement | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private micSourceNode: MediaStreamAudioSourceNode | null = null;
  private levelMonitor: { stop: () => void } | null = null;
  private ws: LiveVoiceWebSocketLike | null = null;
  private pc: RTCPeerConnection | null = null;
  private wakeLock: VoiceWakeLockHandle | null = null;
  private transportReady = false;
  private disposed = false;
  private createCallPromise: Promise<string | null> | null = null;
  private readonly endPromises = new Map<string, Promise<void>>();
  private readonly preRollFrames: ArrayBuffer[] = [];
  private trackMuteCleanups: Array<() => void> = [];

  private readonly onVisibilityChange = () => {
    if (this.disposed || this.status === "ended") return;
    const doc = this.deps.doc ?? (typeof document !== "undefined" ? document : undefined);
    if (doc?.visibilityState === "hidden" && this.status === "active") {
      this.pause("visibility");
    }
  };

  constructor(options: LiveVoiceClientOptions) {
    this.options = options;
    this.deps = options.deps ?? {};
    this.audioContext = options.unlockedGesture?.audioContext ?? null;
    this.audioElement = options.unlockedGesture?.audioElement ?? null;
  }

  getSnapshot(): LiveVoiceClientSnapshot {
    return {
      status: this.status,
      callId: this.callId,
      transport: this.options.transport,
      muted: this.muted,
      pauseReason: this.pauseReason,
      error: this.error,
    };
  }

  private emitState(): void {
    this.options.onStateChange?.(this.getSnapshot());
  }

  async start(): Promise<string> {
    if (this.disposed) {
      throw new Error("LiveVoiceClient already ended");
    }
    this.status = "connecting";
    this.pauseReason = null;
    this.error = null;
    this.emitState();

    const doc = this.deps.doc ?? (typeof document !== "undefined" ? document : undefined);
    const nav =
      this.deps.nav ??
      (typeof navigator !== "undefined" ? (navigator as LiveVoiceNavigatorLike) : undefined);

    try {
      // Acquire Screen Wake Lock for the entire active call.
      const acquireLock = this.deps.acquireWakeLock ?? acquireVoiceWakeLock;
      this.wakeLock?.release();
      this.wakeLock = acquireLock(nav, doc);

      // Acquire microphone stream with echoCancellation: true (holds on speaker).
      this.localStream = await acquireMicrophoneStream(nav ?? null);
      if (this.disposed) {
        this.teardownMedia();
        throw new Error("Live Voice call canceled");
      }

      // Attach visibility + track mute listeners for iOS PWA background/lock pause.
      doc?.addEventListener("visibilitychange", this.onVisibilityChange);
      this.attachTrackMuteListeners(this.localStream, doc);

      // Apply current muted state to mic tracks.
      this.applyTrackMutedState();

      if (this.options.transport === "websocket") {
        await this.startWebSocketTransport();
      } else {
        await this.startWebRtcTransport();
      }

      if (this.disposed) {
        const createdCallId = this.callId;
        this.teardownMedia();
        if (createdCallId) {
          await this.endServerCall(createdCallId);
        }
        throw new Error("Live Voice call canceled");
      }

      this.status = "active";
      this.pauseReason = null;
      this.flushPreRollFrames();
      this.emitState();
      return this.callId ?? "";
    } catch (err) {
      const wasDisposed = this.disposed;
      const createdCallId = this.callId;
      if (err instanceof UspApiError && err.status === 401) {
        this.options.onUnauthorized?.();
      }
      const message = err instanceof Error ? err.message : "Live Voice failed to start";
      this.error = wasDisposed ? null : message;
      this.teardownMedia();
      this.status = "ended";
      this.emitState();
      if (createdCallId) {
        await this.endServerCall(createdCallId);
      }
      if (!wasDisposed) {
        this.options.onError?.(message);
      }
      throw err;
    }
  }

  private attachTrackMuteListeners(
    stream: MediaStream,
    doc: WakeLockDocumentLike | undefined,
  ): void {
    this.clearTrackMuteListeners();
    try {
      for (const track of stream.getAudioTracks()) {
        if (typeof track.addEventListener !== "function") continue;
        const onMute = () => {
          if (this.disposed || this.status !== "active") return;
          if (doc?.visibilityState === "hidden") {
            this.pause("visibility");
          }
        };
        const onEnded = () => {
          if (this.disposed || this.status !== "active") return;
          this.pause("disconnected");
        };
        track.addEventListener("mute", onMute);
        track.addEventListener("ended", onEnded);
        this.trackMuteCleanups.push(() => {
          track.removeEventListener("mute", onMute);
          track.removeEventListener("ended", onEnded);
        });
      }
    } catch {
      // Ignore track event listener errors on minimal mocks.
    }
  }

  private clearTrackMuteListeners(): void {
    for (const cleanup of this.trackMuteCleanups) {
      cleanup();
    }
    this.trackMuteCleanups = [];
  }

  private applyTrackMutedState(): void {
    if (!this.localStream) return;
    const enabled = !this.muted && this.status !== "paused";
    try {
      for (const track of this.localStream.getAudioTracks()) {
        track.enabled = enabled;
      }
    } catch {
      // Ignore track state errors.
    }
  }

  private async requestCreateLiveCall(
    request: CreateLiveCallRequest,
  ): Promise<CreateLiveCallResponse> {
    const reqPromise = createLiveCall(this.options.origin, this.options.sessionId, request, {
      fetchFn: this.deps.fetchFn,
      auth: this.deps.auth,
    });
    const idPromise = reqPromise.then(
      (res) => {
        this.callId = res.call_id;
        if (!this.disposed) {
          this.emitState();
        }
        return res.call_id;
      },
      () => null,
    );
    this.createCallPromise = idPromise;
    try {
      return await reqPromise;
    } finally {
      if (this.createCallPromise === idPromise) {
        this.createCallPromise = null;
      }
    }
  }

  private async startWebSocketTransport(): Promise<void> {
    const response = await this.requestCreateLiveCall({
      idempotency_key: generateUuidV7(),
      transport: "websocket",
      ...(this.options.model ? { model: this.options.model } : {}),
      ...(this.options.voice ? { voice: this.options.voice } : {}),
    });
    if (this.disposed) {
      await this.endServerCall(response.call_id);
      return;
    }
    if (response.transport !== "websocket") {
      throw new Error(`Expected websocket transport response, got ${response.transport}`);
    }

    const sampleRate = response.sample_rate;

    // Set up AudioContext + static same-origin AudioWorklet module (never data:/blob:).
    await this.setupWebSocketAudioGraph(sampleRate);

    // Connect WebSocket and authenticate via first JSON text frame (`audio_ticket` never in URL).
    const wsUrl = buildLiveAudioWebSocketUrl(this.options.origin, response.audio_path);
    const createWs =
      this.deps.createWebSocket ??
      ((url: string) => new WebSocket(url) as unknown as LiveVoiceWebSocketLike);
    const ws = createWs(wsUrl);
    ws.binaryType = "arraybuffer";
    this.ws = ws;

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        if (err) reject(err);
        else resolve();
      };

      ws.onopen = () => {
        if (this.disposed) {
          ws.close(1000, "canceled");
          finish(new Error("Live Voice call canceled"));
          return;
        }
        ws.send(JSON.stringify({ type: "auth", ticket: response.audio_ticket }));
      };

      ws.onmessage = (event: MessageEvent) => {
        if (this.disposed) return;
        const data = event.data;
        if (typeof data === "string") {
          this.handleWebSocketControlFrame(data, finish);
          return;
        }
        if (data instanceof ArrayBuffer) {
          this.enqueuePlaybackPcm16(data);
          return;
        }
        if (typeof Blob !== "undefined" && data instanceof Blob) {
          void data
            .arrayBuffer()
            .then((buf) => this.enqueuePlaybackPcm16(buf))
            .catch(() => {});
        }
      };

      ws.onerror = () => {
        if (!settled) {
          finish(new Error("Live Voice audio WebSocket connection failed"));
        } else if (this.status === "active") {
          this.pause("disconnected");
        }
      };

      ws.onclose = (event: CloseEvent) => {
        this.transportReady = false;
        if (!settled) {
          const msg =
            event.code === LIVE_AUDIO_WS_CLOSE_UNAUTHORIZED
              ? "Live Voice audio authentication rejected"
              : `Live Voice audio WebSocket closed (${event.code})`;
          finish(new Error(msg));
          return;
        }
        if (!this.disposed && this.status === "active") {
          this.pause("disconnected");
        }
      };
    });
  }

  private handleWebSocketControlFrame(raw: string, onReady: (err?: Error) => void): void {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(raw);
    } catch {
      return;
    }
    const parsed = LiveAudioServerFrameSchema.safeParse(parsedJson);
    if (!parsed.success) return;

    const frame = parsed.data;
    switch (frame.type) {
      case "ready": {
        this.transportReady = true;
        this.workletNode?.port.postMessage({
          type: "config",
          targetSampleRate: frame.sample_rate,
        });
        onReady();
        break;
      }
      case "flush": {
        this.flushPlaybackBuffer();
        break;
      }
      case "error": {
        this.error = frame.message;
        this.options.onError?.(frame.message);
        onReady(new Error(frame.message));
        break;
      }
      case "pong":
        break;
    }
  }

  private async setupWebSocketAudioGraph(targetSampleRate: number): Promise<void> {
    if (!this.localStream) return;

    if (!this.audioContext) {
      try {
        const makeCtx =
          this.deps.createAudioContext ??
          ((opts?: AudioContextOptions) => {
            const Ctor =
              typeof AudioContext === "function"
                ? AudioContext
                : (window as WebkitAudioWindow).webkitAudioContext;
            if (!Ctor) throw new Error("AudioContext unavailable");
            try {
              return new Ctor(opts);
            } catch {
              return new Ctor();
            }
          });
        this.audioContext = makeCtx({ sampleRate: targetSampleRate });
      } catch {
        this.audioContext = null;
      }
    }

    const ctx = this.audioContext;
    if (!ctx) return;

    if (ctx.state === "suspended") {
      try {
        await ctx.resume();
      } catch {
        // Ignore resume errors in headless environments.
      }
    }

    const workletUrl = this.deps.workletUrl ?? LIVE_VOICE_WORKLET_URL;
    if (ctx.audioWorklet && typeof ctx.audioWorklet.addModule === "function") {
      try {
        await ctx.audioWorklet.addModule(workletUrl);
        if (this.disposed) return;

        const workletNode = new AudioWorkletNode(ctx, "live-voice-processor", {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [1],
          processorOptions: { targetSampleRate },
        });
        workletNode.port.onmessage = (event: MessageEvent) => {
          const msg = event.data as
            | { type: "capture"; pcm16: ArrayBuffer; level: number }
            | { type: "level"; level: number }
            | undefined;
          if (!msg) return;
          if (msg.type === "capture") {
            this.options.onLevel?.(msg.level);
            if (
              this.transportReady &&
              this.status === "active" &&
              !this.muted &&
              this.ws &&
              this.ws.readyState === 1
            ) {
              this.flushPreRollFrames();
              this.ws.send(msg.pcm16);
            } else if (this.status === "connecting" && !this.muted) {
              // Retain up to ~500ms (25 x 20ms) of leading mic audio during WS handshake
              // so words spoken right as the call opens are not clipped.
              this.preRollFrames.push(msg.pcm16);
              if (this.preRollFrames.length > 25) {
                this.preRollFrames.shift();
              }
            }
          } else if (msg.type === "level") {
            this.options.onLevel?.(msg.level);
          }
        };

        const micSource = ctx.createMediaStreamSource(this.localStream);
        micSource.connect(workletNode);
        workletNode.connect(ctx.destination);
        this.micSourceNode = micSource;
        this.workletNode = workletNode;
        return;
      } catch {
        // Fall back to analyser-only metering when AudioWorklet cannot load (e.g. unit tests).
      }
    }

    if (this.options.onLevel) {
      this.levelMonitor = createAudioLevelMonitor(this.localStream, this.options.onLevel);
    }
  }

  private flushPreRollFrames(): void {
    if (
      this.preRollFrames.length === 0 ||
      !this.transportReady ||
      this.status !== "active" ||
      this.muted ||
      !this.ws ||
      this.ws.readyState !== 1
    ) {
      return;
    }
    const frames = this.preRollFrames.splice(0, this.preRollFrames.length);
    for (const frame of frames) {
      this.ws.send(frame);
    }
  }

  private enqueuePlaybackPcm16(buffer: ArrayBuffer): void {
    if (!this.workletNode || buffer.byteLength === 0) return;
    try {
      this.workletNode.port.postMessage({ type: "playback", pcm16: buffer }, [buffer]);
    } catch {
      // Ignore postMessage transfer errors if worklet closed.
    }
  }

  private flushPlaybackBuffer(): void {
    try {
      this.workletNode?.port.postMessage({ type: "flush" });
    } catch {
      // Ignore worklet flush errors.
    }
    this.options.onFlush?.();
  }

  private async startWebRtcTransport(): Promise<void> {
    if (!this.localStream) {
      throw new Error("Microphone stream unavailable");
    }

    const createPc = this.deps.createPeerConnection ?? (() => new RTCPeerConnection());
    const pc = createPc();
    this.pc = pc;

    for (const track of this.localStream.getTracks()) {
      pc.addTrack(track, this.localStream);
    }

    pc.ontrack = (event: RTCTrackEvent) => {
      if (this.disposed) return;
      const remote = event.streams[0] ?? new MediaStream([event.track]);
      this.remoteStream = remote;
      if (this.audioElement) {
        this.audioElement.srcObject = remote;
        const playPromise = this.audioElement.play?.();
        if (playPromise && typeof playPromise.catch === "function") {
          void playPromise.catch(() => {});
        }
      }
      if (this.options.onLevel) {
        this.levelMonitor?.stop();
        this.levelMonitor = createAudioLevelMonitor(remote, this.options.onLevel);
      }
    };

    const handleDisconnect = () => {
      if (this.disposed || this.status !== "active") return;
      const state = pc.connectionState ?? pc.iceConnectionState;
      if (state === "disconnected" || state === "failed" || state === "closed") {
        this.pause("disconnected");
      }
    };
    pc.onconnectionstatechange = handleDisconnect;
    pc.oniceconnectionstatechange = handleDisconnect;

    if (this.options.onLevel && !this.levelMonitor) {
      this.levelMonitor = createAudioLevelMonitor(this.localStream, this.options.onLevel);
    }

    const offer = await pc.createOffer({ offerToReceiveAudio: true });
    await pc.setLocalDescription(offer);
    await waitForIceGathering(pc, WEBRTC_ICE_GATHER_TIMEOUT_MS);
    if (this.disposed) return;

    const sdpOffer = pc.localDescription?.sdp ?? offer.sdp;
    if (!sdpOffer) {
      throw new Error("Failed to generate WebRTC SDP offer");
    }

    const response = await this.requestCreateLiveCall({
      idempotency_key: generateUuidV7(),
      transport: "webrtc",
      ...(this.options.model ? { model: this.options.model } : {}),
      ...(this.options.voice ? { voice: this.options.voice } : {}),
      sdp_offer: sdpOffer,
    });
    if (this.disposed) {
      await this.endServerCall(response.call_id);
      return;
    }
    if (response.transport !== "webrtc") {
      throw new Error(`Expected webrtc transport response, got ${response.transport}`);
    }

    await pc.setRemoteDescription({ type: "answer", sdp: response.sdp_answer });
    this.transportReady = true;
  }

  /**
   * Client-initiated barge-in: flushes local playback immediately and sends `{"type":"flush"}`
   * on the WebSocket control channel.
   */
  flush(): void {
    this.flushPlaybackBuffer();
    if (this.ws && this.ws.readyState === 1) {
      try {
        this.ws.send(JSON.stringify({ type: "flush" }));
      } catch {
        // Ignore send errors.
      }
    }
  }

  setMuted(nextMuted: boolean): void {
    if (this.disposed || this.status === "ended") return;
    this.muted = nextMuted;
    this.applyTrackMutedState();
    try {
      this.workletNode?.port.postMessage({ type: "mute", muted: nextMuted });
    } catch {
      // Ignore worklet errors.
    }
    if (this.ws && this.ws.readyState === 1) {
      try {
        this.ws.send(JSON.stringify({ type: "mute", muted: nextMuted }));
      } catch {
        // Ignore control frame errors.
      }
    }
    if (nextMuted) {
      this.options.onLevel?.(0);
    }
    this.emitState();
  }

  pause(reason: LiveVoicePauseReason = "manual"): void {
    if (this.disposed || this.status === "ended" || this.status === "paused") return;
    this.status = "paused";
    this.pauseReason = reason;
    this.applyTrackMutedState();
    this.flushPlaybackBuffer();
    try {
      this.workletNode?.port.postMessage({ type: "mute", muted: true });
    } catch {
      // Ignore worklet errors.
    }
    if (this.ws && this.ws.readyState === 1) {
      try {
        this.ws.send(JSON.stringify({ type: "mute", muted: true }));
      } catch {
        // Ignore control frame errors.
      }
    }
    this.wakeLock?.release();
    this.wakeLock = null;
    this.options.onLevel?.(0);
    this.emitState();
  }

  /**
   * Resume from a paused state inside a user gesture. If the underlying transport or mic track
   * dropped (visibility lock or VPN loss), reconnects cleanly by starting a transferred call.
   */
  async resume(unlockedGesture?: UnlockedAudioGesture): Promise<string> {
    if (this.disposed || this.status === "ended") {
      throw new Error("LiveVoiceClient already ended");
    }

    const hasLiveMic =
      this.localStream?.getAudioTracks().some((t) => t.readyState === "live") ?? false;
    const transportHealthy =
      this.options.transport === "websocket"
        ? this.ws !== null && this.ws.readyState === 1 && this.transportReady
        : this.pc !== null &&
          this.pc.connectionState !== "disconnected" &&
          this.pc.connectionState !== "failed" &&
          this.pc.connectionState !== "closed";

    if (hasLiveMic && transportHealthy) {
      const doc = this.deps.doc ?? (typeof document !== "undefined" ? document : undefined);
      const nav =
        this.deps.nav ??
        (typeof navigator !== "undefined" ? (navigator as LiveVoiceNavigatorLike) : undefined);
      const acquireLock = this.deps.acquireWakeLock ?? acquireVoiceWakeLock;
      this.wakeLock?.release();
      this.wakeLock = acquireLock(nav, doc);

      if (this.audioContext?.state === "suspended") {
        void this.audioContext.resume().catch(() => {});
      }

      this.status = "active";
      this.pauseReason = null;
      this.applyTrackMutedState();
      try {
        this.workletNode?.port.postMessage({ type: "mute", muted: this.muted });
      } catch {
        // Ignore worklet errors.
      }
      if (this.ws && this.ws.readyState === 1) {
        try {
          this.ws.send(JSON.stringify({ type: "mute", muted: this.muted }));
        } catch {
          // Ignore control frame errors.
        }
      }
      this.emitState();
      return this.callId ?? "";
    }

    // Transport or mic track dropped — tear down old media and start a fresh transferred call.
    this.teardownMedia();
    if (unlockedGesture) {
      this.audioContext = unlockedGesture.audioContext;
      this.audioElement = unlockedGesture.audioElement;
    }
    return await this.start();
  }

  /**
   * Immediately tear down all MediaStreamTracks, AudioContext, WebSocket/RTCPeerConnection,
   * Wake Lock, and `audioSession.type = "auto"` so Bluetooth headsets snap back to stereo A2DP.
   */
  teardown(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.teardownMedia();
    this.status = "ended";
    this.pauseReason = null;
    this.emitState();
  }

  /**
   * User-initiated hang-up: immediately tears down local media tracks & Wake Lock, then
   * requests `DELETE /sessions/:id/live/calls/:call_id` (awaiting any in-flight call creation
   * so cancelling while connecting cannot orphan a call on the server).
   */
  async end(): Promise<void> {
    const activeCallId = this.callId;
    const pendingCreate = this.createCallPromise;
    this.teardown();
    const callIdToEnd = activeCallId ?? (pendingCreate ? await pendingCreate : null);
    if (callIdToEnd) {
      await this.endServerCall(callIdToEnd);
    }
  }

  private endServerCall(callId: string): Promise<void> {
    const existing = this.endPromises.get(callId);
    if (existing) return existing;
    const promise = (async () => {
      try {
        await endLiveCall(this.options.origin, this.options.sessionId, callId, {
          fetchFn: this.deps.fetchFn,
          auth: this.deps.auth,
        });
        this.options.onServerCallEnded?.(callId);
      } catch (err) {
        if (err instanceof UspApiError && err.status === 401) {
          this.options.onUnauthorized?.();
        }
        // Best-effort: local media is already torn down.
      }
    })();
    this.endPromises.set(callId, promise);
    return promise;
  }

  private teardownMedia(): void {
    const doc = this.deps.doc ?? (typeof document !== "undefined" ? document : undefined);
    doc?.removeEventListener("visibilitychange", this.onVisibilityChange);
    this.clearTrackMuteListeners();

    this.transportReady = false;
    this.preRollFrames.length = 0;

    this.levelMonitor?.stop();
    this.levelMonitor = null;

    if (this.workletNode) {
      try {
        this.workletNode.port.onmessage = null;
        this.workletNode.disconnect();
      } catch {
        // Ignore disconnect errors.
      }
      this.workletNode = null;
    }

    if (this.micSourceNode) {
      try {
        this.micSourceNode.disconnect();
      } catch {
        // Ignore disconnect errors.
      }
      this.micSourceNode = null;
    }

    if (this.audioContext) {
      const ctx = this.audioContext;
      this.audioContext = null;
      if (ctx.state !== "closed") {
        void ctx.close().catch(() => {});
      }
    }

    if (this.audioElement) {
      try {
        this.audioElement.pause?.();
        this.audioElement.srcObject = null;
      } catch {
        // Ignore audio element teardown errors.
      }
      this.audioElement = null;
    }

    if (this.ws) {
      const ws = this.ws;
      this.ws = null;
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      try {
        if (ws.readyState === 0 || ws.readyState === 1) {
          ws.close(1000, "ended");
        }
      } catch {
        // Ignore close errors.
      }
    }

    if (this.pc) {
      const pc = this.pc;
      this.pc = null;
      pc.ontrack = null;
      pc.onconnectionstatechange = null;
      pc.oniceconnectionstatechange = null;
      try {
        pc.close();
      } catch {
        // Ignore close errors.
      }
    }

    stopMediaStreamTracks(this.localStream);
    this.localStream = null;
    stopMediaStreamTracks(this.remoteStream);
    this.remoteStream = null;

    this.wakeLock?.release();
    this.wakeLock = null;

    resetAudioSession(this.deps.nav ?? null);
    this.options.onLevel?.(0);
  }
}

function waitForIceGathering(pc: RTCPeerConnection, timeoutMs: number): Promise<void> {
  if (pc.iceGatheringState === "complete") {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      pc.removeEventListener?.("icegatheringstatechange", onStateChange);
      resolve();
    };
    const onStateChange = () => {
      if (pc.iceGatheringState === "complete") {
        finish();
      }
    };
    const timer = setTimeout(finish, timeoutMs);
    pc.addEventListener?.("icegatheringstatechange", onStateChange);
  });
}
