import {
  type TranscribeResponse,
  TranscribeResponseSchema,
  type UspAuth,
  type VoiceSttCapability,
} from "@unharness/protocol";
import {
  buildAuthRequestInit,
  buildHomeEndpoint,
  type FetchLike,
  readProblem,
  resolveRequestAuth,
  UspApiError,
} from "./api";

const VOICE_STT_PREF_PREFIX = "unharness:voice-stt:";

export function saveStoredSttModel(backendId: string, model: string): void {
  try {
    localStorage.setItem(`${VOICE_STT_PREF_PREFIX}${backendId}`, JSON.stringify({ model }));
  } catch {
    // Ignore storage errors (private browsing / quota).
  }
}

/**
 * Resolve the Dictation model against a backend's advertised `voice_stt.models`, falling back to
 * the backend default when a stored choice is no longer offered. `undefined` lets the backend pick.
 */
export function resolveEffectiveSttModel(
  backendId: string,
  capability: VoiceSttCapability | null,
): string | undefined {
  const models = capability?.models ?? [];
  if (models.length === 0) return undefined;
  let stored: unknown;
  try {
    const raw = localStorage.getItem(`${VOICE_STT_PREF_PREFIX}${backendId}`);
    stored = raw ? (JSON.parse(raw) as { model?: unknown }).model : undefined;
  } catch {
    stored = undefined;
  }
  return (
    models.find((m) => m.id === stored) ??
    models.find((m) => m.id === capability?.default_model) ??
    models[0]
  )?.id;
}

export async function transcribeAudio(
  origin: string,
  audio: Blob | ArrayBuffer | Uint8Array,
  mimeType: string,
  options: { signal?: AbortSignal; fetchFn?: FetchLike; auth?: UspAuth; model?: string } = {},
): Promise<TranscribeResponse> {
  const fetchFn = options.fetchFn ?? fetch;
  const endpoint = buildHomeEndpoint(origin, "/transcribe");
  const url = options.model ? `${endpoint}?model=${encodeURIComponent(options.model)}` : endpoint;
  const normalizedType = mimeType.trim() || "audio/webm;codecs=opus";
  let body: Blob | ArrayBuffer;
  if (audio instanceof Uint8Array) {
    const copy = new Uint8Array(audio.byteLength);
    copy.set(audio);
    body = copy.buffer;
  } else {
    body = audio;
  }

  const { credentials, headers } = buildAuthRequestInit(resolveRequestAuth(origin, options.auth), {
    "Content-Type": normalizedType,
    Accept: "application/json",
  });
  const response = await fetchFn(url, {
    method: "POST",
    credentials,
    headers,
    body,
    signal: options.signal,
  });

  if (!response.ok) {
    const problem = await readProblem(response);
    throw new UspApiError(
      response.status,
      problem?.code ?? "transcribe_failed",
      problem?.detail ?? problem?.title ?? `Transcription failed (HTTP ${response.status})`,
      problem,
    );
  }

  const json: unknown = await response.json();
  const parsed = TranscribeResponseSchema.safeParse(json);
  if (!parsed.success) {
    throw new UspApiError(502, "invalid_response", "Invalid /transcribe payload from backend");
  }
  return parsed.data;
}

/**
 * Preferred audio container/codec order probed via `MediaRecorder.isTypeSupported`.
 * Chromium/Firefox prefer Opus in WebM; Safari/iOS WebKit prefer MP4/AAC.
 */
export const PREFERRED_AUDIO_MIME_TYPES = [
  "audio/webm;codecs=opus",
  "audio/mp4",
  "audio/webm",
  "audio/ogg;codecs=opus",
] as const;

/**
 * Speech-focused `getUserMedia` constraints for clearer capture across built-in and
 * Bluetooth headset microphones. Falls back to `{ audio: true }` if overconstrained.
 */
export const SPEECH_AUDIO_CONSTRAINTS: MediaTrackConstraints = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
};

export interface WakeLockSentinelLike {
  readonly released?: boolean;
  release: () => Promise<void>;
  addEventListener?: (type: "release", listener: () => void) => void;
  removeEventListener?: (type: "release", listener: () => void) => void;
}

export interface WakeLockNavigatorLike {
  wakeLock?: {
    request: (type: "screen") => Promise<WakeLockSentinelLike>;
  };
}

export interface WakeLockDocumentLike {
  readonly visibilityState?: DocumentVisibilityState;
  addEventListener: (type: "visibilitychange", listener: () => void) => void;
  removeEventListener: (type: "visibilitychange", listener: () => void) => void;
}

export interface VoiceWakeLockHandle {
  release: () => void;
}

export interface MediaRecorderSupport {
  isTypeSupported?: (mimeType: string) => boolean;
}

export type VoiceErrorKind =
  | "unsupported"
  | "permission_denied"
  | "no_microphone"
  | "device_busy"
  | "empty_recording"
  | "too_large"
  | "unauthorized"
  | "forbidden"
  | "aborted"
  | "failed";

export interface VoiceErrorInfo {
  kind: VoiceErrorKind;
  message: string;
}

export interface RecordedAudio {
  blob: Blob;
  mimeType: string;
  durationMs: number;
}

export interface VoiceRecordingSession {
  readonly mimeType: string;
  stop: () => Promise<RecordedAudio>;
  cancel: () => void;
}

/**
 * Probe `MediaRecorder.isTypeSupported` in preference order (`audio/webm;codecs=opus`,
 * then `audio/mp4`, then compatible fallbacks). Returns `null` when none are reported.
 */
export function selectSupportedAudioMimeType(
  mediaRecorderCtor: MediaRecorderSupport | undefined = typeof MediaRecorder !== "undefined"
    ? MediaRecorder
    : undefined,
  candidates: readonly string[] = PREFERRED_AUDIO_MIME_TYPES,
): string | null {
  if (!mediaRecorderCtor || typeof mediaRecorderCtor.isTypeSupported !== "function") {
    return null;
  }
  for (const mimeType of candidates) {
    try {
      if (mediaRecorderCtor.isTypeSupported(mimeType)) {
        return mimeType;
      }
    } catch {
      // Ignore malformed/unsupported probe errors and keep checking.
    }
  }
  return null;
}

export function isVoiceRecordingSupported(): boolean {
  return (
    typeof navigator !== "undefined" &&
    typeof navigator.mediaDevices?.getUserMedia === "function" &&
    typeof MediaRecorder !== "undefined"
  );
}

/**
 * Compute a normalized [0, 1] audio level from 8-bit unsigned time-domain samples
 * returned by `AnalyserNode.getByteTimeDomainData` (centered at 128).
 */
export function computeByteRmsLevel(samples: ArrayLike<number>): number {
  const len = samples.length;
  if (len === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < len; i += 1) {
    const centered = ((samples[i] ?? 128) - 128) / 128;
    sumSq += centered * centered;
  }
  const rms = Math.sqrt(sumSq / len);
  // Scale typical speech RMS (~0.02..0.35) into a readable [0, 1] meter range.
  return Math.min(1, Math.max(0, rms * 3.2));
}

export { mergeTranscriptIntoDraft } from "./voice-draft";

export function formatRecordingDuration(durationMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(durationMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

export function voiceRecordingFilename(mimeType: string): string {
  const base = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (base === "audio/mp4" || base === "audio/x-m4a" || base === "audio/aac") {
    return "voice-recording.m4a";
  }
  if (base === "audio/webm") {
    return "voice-recording.webm";
  }
  if (base === "audio/ogg") {
    return "voice-recording.ogg";
  }
  return "voice-recording.audio";
}

/**
 * Hold a Screen Wake Lock while voice recording is active so mobile auto-lock
 * does not interrupt multi-minute takes. Degrades silently on unsupported browsers
 * and releases cleanly even if canceled before the request resolves.
 */
export function acquireVoiceWakeLock(
  nav: WakeLockNavigatorLike | undefined = typeof navigator !== "undefined"
    ? (navigator as unknown as WakeLockNavigatorLike)
    : undefined,
  doc: WakeLockDocumentLike | undefined = typeof document !== "undefined" ? document : undefined,
): VoiceWakeLockHandle {
  const wakeLockApi = nav?.wakeLock;
  if (!wakeLockApi || typeof wakeLockApi.request !== "function") {
    return { release: () => {} };
  }

  let active = true;
  let sentinel: WakeLockSentinelLike | null = null;
  let requesting = false;

  const requestLock = () => {
    if (!active || requesting || sentinel) return;
    if (doc?.visibilityState && doc.visibilityState !== "visible") return;
    requesting = true;
    void wakeLockApi
      .request("screen")
      .then((acquired) => {
        requesting = false;
        if (!active) {
          void acquired.release().catch(() => {});
          return;
        }
        sentinel = acquired;
        const onReleased = () => {
          if (sentinel === acquired) {
            sentinel = null;
          }
          acquired.removeEventListener?.("release", onReleased);
        };
        acquired.addEventListener?.("release", onReleased);
      })
      .catch(() => {
        requesting = false;
      });
  };

  const onVisibilityChange = () => {
    if (!active) return;
    if (doc?.visibilityState === "visible") {
      requestLock();
    } else if (sentinel) {
      const current = sentinel;
      sentinel = null;
      void current.release().catch(() => {});
    }
  };

  doc?.addEventListener("visibilitychange", onVisibilityChange);
  requestLock();

  return {
    release: () => {
      if (!active) return;
      active = false;
      doc?.removeEventListener("visibilitychange", onVisibilityChange);
      if (sentinel) {
        const current = sentinel;
        sentinel = null;
        void current.release().catch(() => {});
      }
    },
  };
}

export function classifyVoiceError(err: unknown): VoiceErrorInfo {
  if (err instanceof UspApiError) {
    if (err.status === 401) {
      return { kind: "unauthorized", message: "Session expired" };
    }
    if (err.status === 403) {
      return { kind: "forbidden", message: "Transcription not permitted" };
    }
    if (err.status === 413) {
      return { kind: "too_large", message: "Recording too long" };
    }
    return { kind: "failed", message: err.message || "Transcription failed" };
  }

  if (err && typeof err === "object") {
    const name = "name" in err && typeof err.name === "string" ? err.name : "";
    const message = "message" in err && typeof err.message === "string" ? err.message : "";
    if (name === "NotAllowedError" || name === "PermissionDeniedError") {
      return { kind: "permission_denied", message: "Microphone permission denied" };
    }
    if (name === "NotFoundError" || name === "DevicesNotFoundError") {
      return { kind: "no_microphone", message: "No microphone found" };
    }
    if (name === "NotReadableError" || name === "TrackStartError") {
      return { kind: "device_busy", message: "Microphone unavailable" };
    }
    if (name === "AbortError") {
      return { kind: "aborted", message: "Recording canceled" };
    }
    if (name === "EmptyRecordingError") {
      return { kind: "empty_recording", message: "No audio captured" };
    }
    if (name === "VoiceUnsupportedError") {
      return { kind: "unsupported", message: "Voice recording unsupported in this browser" };
    }
    if (message.length > 0) {
      return { kind: "failed", message };
    }
  }

  return { kind: "failed", message: "Voice recording failed" };
}

function stopStreamTracks(stream: MediaStream): void {
  try {
    for (const track of stream.getTracks()) {
      track.stop();
    }
  } catch {
    // Ignore track teardown errors.
  }
}

interface WebkitAudioWindow extends Window {
  webkitAudioContext?: typeof AudioContext;
}

/**
 * Attach a Web Audio `AnalyserNode` to `stream` and push normalized RMS levels [0, 1]
 * on animation frames. Degrades cleanly to a no-op if `AudioContext` is unavailable.
 */
export function createAudioLevelMonitor(
  stream: MediaStream,
  onLevel: (level: number) => void,
): { stop: () => void } {
  const AudioCtx =
    typeof window !== "undefined"
      ? (window.AudioContext ?? (window as WebkitAudioWindow).webkitAudioContext)
      : undefined;

  if (!AudioCtx) {
    return { stop: () => {} };
  }

  let ctx: AudioContext | null = null;
  let source: MediaStreamAudioSourceNode | null = null;
  let analyser: AnalyserNode | null = null;
  let rafId: number | null = null;
  let stopped = false;

  try {
    ctx = new AudioCtx();
    source = ctx.createMediaStreamSource(stream);
    analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.6;
    source.connect(analyser);

    const buffer = new Uint8Array(analyser.fftSize);
    const tick = () => {
      if (stopped || !analyser) return;
      analyser.getByteTimeDomainData(buffer);
      onLevel(computeByteRmsLevel(buffer));
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
  } catch {
    if (ctx) {
      void ctx.close().catch(() => {});
      ctx = null;
    }
    return { stop: () => {} };
  }

  return {
    stop: () => {
      if (stopped) return;
      stopped = true;
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      try {
        source?.disconnect();
        analyser?.disconnect();
      } catch {
        // Ignore disconnect errors.
      }
      if (ctx && ctx.state !== "closed") {
        void ctx.close().catch(() => {});
      }
      ctx = null;
      source = null;
      analyser = null;
    },
  };
}

function createAbortError(): Error {
  const err = new Error("Recording canceled");
  err.name = "AbortError";
  return err;
}

async function requestMicrophoneStream(): Promise<MediaStream> {
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: SPEECH_AUDIO_CONSTRAINTS });
  } catch (err) {
    const name =
      err && typeof err === "object" && "name" in err && typeof err.name === "string"
        ? err.name
        : "";
    if (name === "OverconstrainedError" || name === "TypeError") {
      return await navigator.mediaDevices.getUserMedia({ audio: true });
    }
    throw err;
  }
}

/**
 * Request microphone access with speech constraints, probe a supported codec, wait for
 * `MediaRecorder` to actually start (avoiding clipped first words during Bluetooth HFP
 * handoff), and stream live audio levels via `onLevel`. Always releases media tracks on
 * stop, cancel, or failure so Bluetooth audio returns promptly to stereo A2DP.
 */
export async function startVoiceRecording(options: {
  onLevel?: (level: number) => void;
  onError?: (err: unknown) => void;
  signal?: AbortSignal;
  startFallbackMs?: number;
}): Promise<VoiceRecordingSession> {
  if (!isVoiceRecordingSupported()) {
    const err = new Error("Voice recording unsupported in this browser");
    err.name = "VoiceUnsupportedError";
    throw err;
  }
  if (options.signal?.aborted) {
    throw createAbortError();
  }

  const stream = await requestMicrophoneStream();
  if (options.signal?.aborted) {
    stopStreamTracks(stream);
    throw createAbortError();
  }

  const selectedMimeType = selectSupportedAudioMimeType();

  let recorder: MediaRecorder;
  try {
    recorder = selectedMimeType
      ? new MediaRecorder(stream, { mimeType: selectedMimeType })
      : new MediaRecorder(stream);
  } catch (err) {
    stopStreamTracks(stream);
    throw err;
  }

  const effectiveMimeType = selectedMimeType || recorder.mimeType || "audio/webm;codecs=opus";
  const chunks: Blob[] = [];
  let startedAt = Date.now();
  let canceled = false;
  let settled = false;
  let resolveStop: ((audio: RecordedAudio) => void) | null = null;
  let rejectStop: ((err: unknown) => void) | null = null;

  const levelMonitor = options.onLevel
    ? createAudioLevelMonitor(stream, options.onLevel)
    : { stop: () => {} };

  let cleanedUp = false;
  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    levelMonitor.stop();
    stopStreamTracks(stream);
  };

  recorder.ondataavailable = (event: BlobEvent) => {
    if (event.data && event.data.size > 0) {
      chunks.push(event.data);
    }
  };

  let startSettled = false;
  let rejectStart: ((err: unknown) => void) | null = null;
  let startFallbackTimer: ReturnType<typeof setTimeout> | null = null;

  const clearStartFallback = () => {
    if (startFallbackTimer !== null) {
      clearTimeout(startFallbackTimer);
      startFallbackTimer = null;
    }
  };

  recorder.onerror = (event: Event) => {
    clearStartFallback();
    cleanup();
    const error =
      "error" in event && (event as { error?: unknown }).error
        ? (event as { error?: unknown }).error
        : new Error("MediaRecorder error");
    if (!startSettled) {
      startSettled = true;
      rejectStart?.(error);
      return;
    }
    if (!settled) {
      settled = true;
      rejectStop?.(error);
    }
    if (!canceled) {
      options.onError?.(error);
    }
  };

  recorder.onstop = () => {
    clearStartFallback();
    cleanup();
    if (settled) return;
    settled = true;

    if (canceled) {
      rejectStop?.(createAbortError());
      return;
    }

    const mimeType = recorder.mimeType || effectiveMimeType;
    const blob = new Blob(chunks, { type: mimeType });
    if (blob.size === 0) {
      const emptyErr = new Error("No audio captured");
      emptyErr.name = "EmptyRecordingError";
      rejectStop?.(emptyErr);
      return;
    }

    resolveStop?.({
      blob,
      mimeType,
      durationMs: Math.max(0, Date.now() - startedAt),
    });
  };

  await new Promise<void>((resolve, reject) => {
    rejectStart = reject;

    const finishStart = () => {
      if (startSettled) return;
      startSettled = true;
      clearStartFallback();
      options.signal?.removeEventListener("abort", onStartAbort);
      if (options.signal?.aborted) {
        canceled = true;
        cleanup();
        if (recorder.state !== "inactive") {
          try {
            recorder.stop();
          } catch {
            // Ignore stop errors during abort.
          }
        }
        reject(createAbortError());
        return;
      }
      startedAt = Date.now();
      resolve();
    };

    const onStartAbort = () => {
      if (startSettled) return;
      startSettled = true;
      canceled = true;
      clearStartFallback();
      cleanup();
      if (recorder.state !== "inactive") {
        try {
          recorder.stop();
        } catch {
          // Ignore stop errors during abort.
        }
      }
      reject(createAbortError());
    };

    options.signal?.addEventListener("abort", onStartAbort, { once: true });

    recorder.onstart = () => {
      finishStart();
    };

    try {
      recorder.start();
    } catch (err) {
      startSettled = true;
      clearStartFallback();
      options.signal?.removeEventListener("abort", onStartAbort);
      cleanup();
      reject(err);
      return;
    }

    // Real browsers dispatch `onstart` once audio capture is active (including after Bluetooth
    // HFP mic handoff). Keep a short fallback for minimal runtimes/mocks that transition to
    // `state === "recording"` synchronously without firing `onstart`.
    if (!startSettled && recorder.state === "recording") {
      const fallbackMs = options.startFallbackMs ?? 60;
      startFallbackTimer = setTimeout(() => {
        if (!startSettled && recorder.state === "recording") {
          finishStart();
        }
      }, fallbackMs);
    }
  });

  return {
    mimeType: recorder.mimeType || effectiveMimeType,
    stop: () => {
      if (canceled) {
        return Promise.reject(createAbortError());
      }
      return new Promise<RecordedAudio>((resolve, reject) => {
        resolveStop = resolve;
        rejectStop = reject;
        if (recorder.state === "inactive") {
          cleanup();
          const blob = new Blob(chunks, { type: recorder.mimeType || effectiveMimeType });
          if (blob.size === 0) {
            const emptyErr = new Error("No audio captured");
            emptyErr.name = "EmptyRecordingError";
            reject(emptyErr);
            return;
          }
          resolve({
            blob,
            mimeType: recorder.mimeType || effectiveMimeType,
            durationMs: Math.max(0, Date.now() - startedAt),
          });
          return;
        }
        try {
          recorder.stop();
        } catch (err) {
          cleanup();
          reject(err);
        }
      });
    },
    cancel: () => {
      if (canceled) return;
      canceled = true;
      cleanup();
      if (recorder.state !== "inactive") {
        try {
          recorder.stop();
        } catch {
          // Ignore stop errors during cancel.
        }
      }
    },
  };
}
