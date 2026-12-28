import type { MessageSpeechRequest, UspAuth, VoiceTtsCapability } from "@unharness/protocol";
import type { FetchLike } from "./api";

export type MessageSpeechPhase = "idle" | "loading" | "playing" | "paused";
export type MessageSpeechCommand = "toggle" | "stop" | "rate";

export interface VoiceTtsPreference {
  model?: string;
  voice?: string;
}

const VOICE_TTS_PREF_PREFIX = "unharness:voice-tts:";
const MAX_CACHED_AUDIO_CLIPS = 10;

export function readStoredTtsPreference(backendId: string): VoiceTtsPreference {
  try {
    const raw = localStorage.getItem(`${VOICE_TTS_PREF_PREFIX}${backendId}`);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    const record = parsed as Record<string, unknown>;
    return {
      ...(typeof record.model === "string" && record.model.length > 0
        ? { model: record.model }
        : {}),
      ...(typeof record.voice === "string" && record.voice.length > 0
        ? { voice: record.voice }
        : {}),
    };
  } catch {
    return {};
  }
}

export function saveStoredTtsPreference(backendId: string, pref: VoiceTtsPreference): void {
  try {
    localStorage.setItem(`${VOICE_TTS_PREF_PREFIX}${backendId}`, JSON.stringify(pref));
  } catch {
    // Ignore storage errors (private browsing / quota).
  }
}

/**
 * Resolve the effective `{ model, voice }` selection against a backend's advertised
 * `voice_tts` capability, falling back cleanly when a stored preference is no longer
 * available (e.g. an API key was removed or backend defaults changed).
 */
export function resolveEffectiveTtsSelection(
  backendId: string,
  capability: VoiceTtsCapability | null,
): VoiceTtsPreference {
  if (!capability) return {};
  const models = capability.models ?? [];
  if (models.length === 0) {
    return {
      ...(capability.default_model ? { model: capability.default_model } : {}),
      ...(capability.default_voice ? { voice: capability.default_voice } : {}),
    };
  }

  const stored = readStoredTtsPreference(backendId);
  const selectedModel =
    models.find((m) => m.id === stored.model) ??
    models.find((m) => m.id === capability.default_model) ??
    models[0];
  if (!selectedModel) return {};

  const voices = selectedModel.voices;
  const selectedVoice =
    voices.find((v) => v.id === stored.voice)?.id ??
    (selectedModel.id === capability.default_model
      ? voices.find((v) => v.id === capability.default_voice)?.id
      : undefined) ??
    voices.find((v) => v.id === selectedModel.default_voice)?.id ??
    voices[0]?.id;

  return {
    model: selectedModel.id,
    ...(selectedVoice ? { voice: selectedVoice } : {}),
  };
}

export const READ_ALOUD_RATES = [1, 1.25, 1.5, 2] as const;
const READ_ALOUD_RATE_KEY = "unharness:read-aloud-rate";

export function readStoredReadAloudRate(): number {
  try {
    const stored = Number(localStorage.getItem(READ_ALOUD_RATE_KEY));
    return READ_ALOUD_RATES.find((rate) => rate === stored) ?? 1;
  } catch {
    return 1;
  }
}

function saveReadAloudRate(rate: number): void {
  try {
    localStorage.setItem(READ_ALOUD_RATE_KEY, String(rate));
  } catch {
    // Ignore storage errors (private browsing / quota).
  }
}

export async function requestMessageSpeech(
  origin: string,
  sessionId: string,
  messageId: string,
  body: MessageSpeechRequest = {},
  options: { signal?: AbortSignal; fetchFn?: FetchLike; auth?: UspAuth } = {},
): Promise<Response> {
  const { buildAuthRequestInit, buildHomeEndpoint, readProblem, resolveRequestAuth, UspApiError } =
    await import("./api");
  const fetchFn = options.fetchFn ?? fetch;
  const url = buildHomeEndpoint(
    origin,
    `/sessions/${encodeURIComponent(sessionId)}/messages/${encodeURIComponent(messageId)}/speech`,
  );
  const payload: MessageSpeechRequest = {};
  if (body.model) payload.model = body.model;
  if (body.voice) payload.voice = body.voice;

  const { credentials, headers } = buildAuthRequestInit(resolveRequestAuth(origin, options.auth), {
    "Content-Type": "application/json",
    Accept: "audio/mpeg, audio/wav, audio/ogg, audio/*",
  });
  const response = await fetchFn(url, {
    method: "POST",
    credentials,
    headers,
    body: JSON.stringify(payload),
    signal: options.signal,
  });

  if (!response.ok) {
    const problem = await readProblem(response);
    throw new UspApiError(
      response.status,
      problem?.code ?? "speech_failed",
      problem?.detail ?? problem?.title ?? `Read aloud failed (HTTP ${response.status})`,
      problem,
    );
  }
  return response;
}

/**
 * The MSE constructor that can progressively play `mimeType`, or `null` to fall back to buffered
 * Blob playback. iOS Safari only exposes `ManagedMediaSource`.
 */
export function streamingMediaSourceFor(mimeType: string): typeof MediaSource | null {
  if (!mimeType) return null;
  const scope = globalThis as {
    ManagedMediaSource?: typeof MediaSource;
    MediaSource?: typeof MediaSource;
  };
  const MediaSourceCtor = scope.ManagedMediaSource ?? scope.MediaSource;
  if (!MediaSourceCtor || typeof MediaSourceCtor.isTypeSupported !== "function") return null;
  try {
    return MediaSourceCtor.isTypeSupported(mimeType) ? MediaSourceCtor : null;
  } catch {
    return null;
  }
}

function appendChunk(buffer: SourceBuffer, chunk: Uint8Array<ArrayBuffer>): Promise<void> {
  return new Promise((resolve, reject) => {
    const settle = (event: Event) => {
      buffer.removeEventListener("updateend", settle);
      buffer.removeEventListener("error", settle);
      buffer.removeEventListener("abort", settle);
      if (event.type === "updateend") resolve();
      else reject(new Error("Could not buffer message audio"));
    };
    buffer.addEventListener("updateend", settle);
    buffer.addEventListener("error", settle);
    buffer.addEventListener("abort", settle);
    buffer.appendBuffer(chunk);
  });
}

class EmptyAudioError extends Error {
  constructor() {
    super("Backend returned empty audio");
  }
}

let cachedSilentWavUrl: string | null = null;

function getSilentUnlockWavUrl(): string | null {
  if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") return null;
  if (cachedSilentWavUrl !== null) return cachedSilentWavUrl;
  // 46-byte valid 8kHz mono PCM16 silent WAV (1 sample) for synchronous iOS Safari audio unlock.
  const buf = new ArrayBuffer(46);
  const view = new DataView(buf);
  const put = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
  };
  put(0, "RIFF");
  view.setUint32(4, 38, true);
  put(8, "WAVE");
  put(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 8000, true);
  view.setUint32(28, 16000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  put(36, "data");
  view.setUint32(40, 2, true);
  cachedSilentWavUrl = URL.createObjectURL(new Blob([buf], { type: "audio/wav" }));
  return cachedSilentWavUrl;
}

export interface MessageSpeechState {
  messageId: string | null;
  phase: MessageSpeechPhase;
  rate: number;
}

export interface MessageSpeechPlayerCallbacks {
  onStateChange: (state: MessageSpeechState) => void;
  onError: (message: string) => void;
}

export interface MessageSpeechRequestInput {
  backendId: string;
  origin: string;
  sessionId: string;
  messageId: string;
  capability: VoiceTtsCapability;
  audio?: HTMLAudioElement;
}

/**
 * Plays one assistant message at a time through a single reused `<audio>` element: streamed via
 * MSE when the browser can play the response type progressively, buffered as a Blob otherwise.
 * Both paths share pause/resume, playback rate, and the finished-clip cache.
 */
export class MessageSpeechPlayer {
  private audio: HTMLAudioElement | null = null;
  private activeUrl: string | null = null;
  private abort: AbortController | null = null;
  private seq = 0;
  private state: MessageSpeechState;
  private readonly cache = new Map<string, Blob>();
  private readonly callbacks: MessageSpeechPlayerCallbacks;

  constructor(callbacks: MessageSpeechPlayerCallbacks) {
    this.callbacks = callbacks;
    this.state = { messageId: null, phase: "idle", rate: readStoredReadAloudRate() };
  }

  private setState(next: Partial<MessageSpeechState>): void {
    this.state = { ...this.state, ...next };
    this.callbacks.onStateChange(this.state);
  }

  private setActiveUrl(url: string | null): void {
    if (this.activeUrl !== null) URL.revokeObjectURL(this.activeUrl);
    this.activeUrl = url;
  }

  stop(): void {
    this.seq += 1;
    this.abort?.abort();
    this.abort = null;
    const audio = this.audio;
    if (audio) {
      audio.onended = null;
      audio.onerror = null;
      audio.onpause = null;
      audio.onplay = null;
      audio.pause();
      try {
        audio.removeAttribute("src");
        audio.load();
      } catch {
        // Ignore media reset quirks.
      }
    }
    this.setActiveUrl(null);
    if (this.state.messageId !== null || this.state.phase !== "idle") {
      this.setState({ messageId: null, phase: "idle" });
    }
  }

  resetSession(): void {
    this.stop();
    this.cache.clear();
  }

  command(command: MessageSpeechCommand, input: MessageSpeechRequestInput): void {
    if (command === "stop") this.stop();
    else if (command === "rate") this.cycleRate();
    else this.toggle(input);
  }

  /** Start reading `messageId`, or pause/resume/cancel it when it is already active. */
  toggle(input: MessageSpeechRequestInput): void {
    if (this.state.messageId === input.messageId) {
      if (this.state.phase === "playing") {
        this.pause();
        return;
      }
      if (this.state.phase === "paused") {
        this.resume();
        return;
      }
      if (this.state.phase === "loading") {
        this.stop();
        return;
      }
    }
    this.start(input);
  }

  pause(): void {
    if (this.state.phase !== "playing" || !this.audio) return;
    this.audio.pause();
    this.setState({ phase: "paused" });
  }

  resume(): void {
    if (this.state.phase !== "paused" || !this.audio) return;
    this.play(this.audio, this.seq);
  }

  cycleRate(): void {
    const rates: readonly number[] = READ_ALOUD_RATES;
    const rate = rates[(rates.indexOf(this.state.rate) + 1) % rates.length] ?? 1;
    saveReadAloudRate(rate);
    this.setState({ rate });
    if (this.audio && this.state.phase !== "idle") this.applyRate(this.audio);
  }

  private applyRate(audio: HTMLAudioElement): void {
    // A new `src` resets `playbackRate` to `defaultPlaybackRate`, so set both.
    audio.defaultPlaybackRate = this.state.rate;
    audio.playbackRate = this.state.rate;
  }

  private play(audio: HTMLAudioElement, requestSeq: number): void {
    this.applyRate(audio);
    this.setState({ phase: "playing" });
    const playPromise = audio.play();
    if (!playPromise || typeof playPromise.catch !== "function") return;
    void playPromise.catch((err: unknown) => {
      if (this.seq !== requestSeq) return;
      if (err instanceof DOMException && err.name === "NotAllowedError") {
        // Autoplay was refused (gesture expired); the next tap resumes from a fresh gesture.
        this.setState({ phase: "paused" });
        return;
      }
      if (err instanceof DOMException && err.name === "AbortError") return;
      this.stop();
      this.callbacks.onError(err instanceof Error ? err.message : "Could not play message audio");
    });
  }

  private beginPlayback(audio: HTMLAudioElement, requestSeq: number): void {
    audio.onended = () => {
      if (this.seq === requestSeq) this.stop();
    };
    audio.onerror = () => {
      if (this.seq !== requestSeq) return;
      this.stop();
      this.callbacks.onError("Could not play message audio");
    };
    // Keep the control in sync with OS media keys, headset removal, and interruptions.
    audio.onpause = () => {
      if (this.seq === requestSeq && this.state.phase === "playing" && !audio.ended) {
        this.setState({ phase: "paused" });
      }
    };
    audio.onplay = () => {
      if (this.seq === requestSeq && this.state.phase === "paused") {
        this.setState({ phase: "playing" });
      }
    };
    this.play(audio, requestSeq);
  }

  private playBlob(audio: HTMLAudioElement, blob: Blob, requestSeq: number): void {
    if (this.seq !== requestSeq) return;
    const url = URL.createObjectURL(blob);
    this.setActiveUrl(url);
    audio.src = url;
    this.beginPlayback(audio, requestSeq);
  }

  private remember(cacheKey: string, blob: Blob): void {
    this.cache.set(cacheKey, blob);
    while (this.cache.size > MAX_CACHED_AUDIO_CLIPS) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey === undefined) break;
      this.cache.delete(oldestKey);
    }
  }

  private async streamResponse(
    audio: HTMLAudioElement,
    body: ReadableStream<Uint8Array<ArrayBuffer>>,
    mimeType: string,
    MediaSourceCtor: typeof MediaSource,
    requestSeq: number,
  ): Promise<Blob | null> {
    const mediaSource = new MediaSourceCtor();
    if (MediaSourceCtor !== (globalThis as { MediaSource?: unknown }).MediaSource) {
      // `ManagedMediaSource` only opens when AirPlay is disabled or given an alternative source.
      audio.disableRemotePlayback = true;
    }
    this.setActiveUrl(URL.createObjectURL(mediaSource));
    audio.src = this.activeUrl ?? "";
    await new Promise<void>((resolve) => {
      mediaSource.addEventListener("sourceopen", () => resolve(), { once: true });
    });
    if (this.seq !== requestSeq) return null;

    const sourceBuffer = mediaSource.addSourceBuffer(mimeType);
    const reader = body.getReader();
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (this.seq !== requestSeq) return null;
        if (done) break;
        if (value.byteLength === 0) continue;
        chunks.push(value);
        await appendChunk(sourceBuffer, value);
        if (this.seq !== requestSeq) return null;
        if (chunks.length === 1) this.beginPlayback(audio, requestSeq);
      }
    } finally {
      if (this.seq !== requestSeq) void reader.cancel().catch(() => {});
    }
    if (chunks.length === 0) throw new EmptyAudioError();
    if (mediaSource.readyState === "open") mediaSource.endOfStream();
    return new Blob(chunks, { type: mimeType });
  }

  private start(input: MessageSpeechRequestInput): void {
    const { backendId, origin, sessionId, messageId, capability } = input;
    this.stop();
    const requestSeq = this.seq;
    const selection = resolveEffectiveTtsSelection(backendId, capability);
    const cacheKey = `${sessionId}\0${messageId}\0${selection.model ?? ""}\0${selection.voice ?? ""}`;

    if (input.audio) {
      this.audio = input.audio;
    } else if (!this.audio) {
      if (typeof Audio === "undefined") {
        this.callbacks.onError("Audio playback is not supported in this browser");
        return;
      }
      this.audio = new Audio();
    }
    const audio = this.audio;

    const cached = this.cache.get(cacheKey);
    if (cached) {
      this.cache.delete(cacheKey);
      this.cache.set(cacheKey, cached);
      this.setState({ messageId });
      this.playBlob(audio, cached, requestSeq);
      return;
    }

    // Unlock the element inside the tap gesture so the later async `play()` is allowed on iOS.
    const silentUrl = getSilentUnlockWavUrl();
    if (silentUrl) {
      try {
        audio.src = silentUrl;
        const p = audio.play();
        if (p && typeof p.catch === "function") void p.catch(() => {});
      } catch {
        // Ignore unlock errors.
      }
    }

    const controller = new AbortController();
    this.abort = controller;
    this.setState({ messageId, phase: "loading" });

    const load = async (): Promise<void> => {
      const response = await requestMessageSpeech(
        origin,
        sessionId,
        messageId,
        {
          ...(selection.model ? { model: selection.model } : {}),
          ...(selection.voice ? { voice: selection.voice } : {}),
        },
        { signal: controller.signal },
      );
      if (this.seq !== requestSeq) return;
      const mimeType = (response.headers.get("content-type") ?? "")
        .split(";")[0]
        ?.trim()
        .toLowerCase();
      const MediaSourceCtor = streamingMediaSourceFor(mimeType ?? "");
      let blob: Blob | null;
      if (MediaSourceCtor && mimeType && response.body) {
        blob = await this.streamResponse(
          audio,
          response.body as ReadableStream<Uint8Array<ArrayBuffer>>,
          mimeType,
          MediaSourceCtor,
          requestSeq,
        );
      } else {
        blob = await response.blob();
        if (blob.size === 0) throw new EmptyAudioError();
        this.playBlob(audio, blob, requestSeq);
      }
      if (this.seq !== requestSeq || blob === null) return;
      this.abort = null;
      this.remember(cacheKey, blob);
    };

    void load().catch((err: unknown) => {
      if (this.seq !== requestSeq) return;
      if (err instanceof DOMException && err.name === "AbortError") return;
      this.stop();
      this.callbacks.onError(err instanceof Error ? err.message : "Could not read message aloud");
    });
  }
}
