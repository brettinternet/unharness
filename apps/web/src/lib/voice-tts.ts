import type { MessageSpeechRequest, UspAuth, VoiceTtsCapability } from "@unharness/protocol";
import type { FetchLike } from "./api";

export type MessageSpeechPhase = "idle" | "loading" | "playing";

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

export async function synthesizeMessageSpeech(
  origin: string,
  sessionId: string,
  messageId: string,
  body: MessageSpeechRequest = {},
  options: { signal?: AbortSignal; fetchFn?: FetchLike; auth?: UspAuth } = {},
): Promise<Blob> {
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

  const blob = await response.blob();
  if (blob.size === 0) {
    throw new UspApiError(502, "invalid_response", "Backend returned empty audio");
  }
  return blob;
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
}

export interface MessageSpeechPlayerCallbacks {
  onStateChange: (state: MessageSpeechState) => void;
  onError: (message: string) => void;
}

export class MessageSpeechPlayer {
  private audio: HTMLAudioElement | null = null;
  private activeUrl: string | null = null;
  private abort: AbortController | null = null;
  private seq = 0;
  private state: MessageSpeechState = { messageId: null, phase: "idle" };
  private readonly cache = new Map<string, Blob>();
  private readonly callbacks: MessageSpeechPlayerCallbacks;

  constructor(callbacks: MessageSpeechPlayerCallbacks) {
    this.callbacks = callbacks;
  }

  private setState(next: MessageSpeechState): void {
    this.state = next;
    this.callbacks.onStateChange(next);
  }

  stop(): void {
    this.seq += 1;
    this.abort?.abort();
    this.abort = null;
    if (this.audio) {
      this.audio.onended = null;
      this.audio.onerror = null;
      this.audio.pause();
      try {
        this.audio.removeAttribute("src");
        this.audio.load();
      } catch {
        // Ignore media reset quirks.
      }
    }
    if (this.activeUrl !== null) {
      URL.revokeObjectURL(this.activeUrl);
      this.activeUrl = null;
    }
    if (this.state.messageId !== null || this.state.phase !== "idle") {
      this.setState({ messageId: null, phase: "idle" });
    }
  }

  resetSession(): void {
    this.stop();
    this.cache.clear();
  }

  toggle(input: {
    backendId: string;
    origin: string;
    sessionId: string;
    messageId: string;
    capability: VoiceTtsCapability;
    audio?: HTMLAudioElement;
  }): void {
    const { backendId, origin, sessionId, messageId, capability } = input;
    if (this.state.messageId === messageId && this.state.phase !== "idle") {
      this.stop();
      return;
    }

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

    const playBlob = (blob: Blob) => {
      if (this.seq !== requestSeq) return;
      const url = URL.createObjectURL(blob);
      if (this.activeUrl !== null) {
        URL.revokeObjectURL(this.activeUrl);
      }
      this.activeUrl = url;
      audio.onended = () => {
        if (this.seq === requestSeq) this.stop();
      };
      audio.onerror = () => {
        if (this.seq === requestSeq) {
          this.stop();
          this.callbacks.onError("Could not play message audio");
        }
      };
      audio.src = url;
      this.setState({ messageId, phase: "playing" });
      const playPromise = audio.play();
      if (playPromise && typeof playPromise.catch === "function") {
        void playPromise.catch((err: unknown) => {
          if (this.seq !== requestSeq) return;
          this.stop();
          this.callbacks.onError(
            err instanceof Error ? err.message : "Could not play message audio",
          );
        });
      }
    };

    const cached = this.cache.get(cacheKey);
    if (cached) {
      this.cache.delete(cacheKey);
      this.cache.set(cacheKey, cached);
      playBlob(cached);
      return;
    }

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

    void synthesizeMessageSpeech(
      origin,
      sessionId,
      messageId,
      {
        ...(selection.model ? { model: selection.model } : {}),
        ...(selection.voice ? { voice: selection.voice } : {}),
      },
      { signal: controller.signal },
    )
      .then((blob) => {
        if (this.seq !== requestSeq) return;
        this.abort = null;
        this.cache.set(cacheKey, blob);
        while (this.cache.size > MAX_CACHED_AUDIO_CLIPS) {
          const oldestKey = this.cache.keys().next().value;
          if (oldestKey === undefined) break;
          this.cache.delete(oldestKey);
        }
        playBlob(blob);
      })
      .catch((err: unknown) => {
        if (this.seq !== requestSeq) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        this.stop();
        this.callbacks.onError(err instanceof Error ? err.message : "Could not read message aloud");
      });
  }
}
