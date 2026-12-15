import { UspApiError } from "./api";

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

/**
 * Merge a voice transcript into any existing composer draft without overwriting typed text.
 */
export function mergeTranscriptIntoDraft(existingDraft: string, transcript: string): string {
  const cleanTranscript = transcript.trim();
  if (cleanTranscript.length === 0) {
    return existingDraft;
  }
  if (existingDraft.trim().length === 0) {
    return cleanTranscript;
  }
  if (/\s$/.test(existingDraft)) {
    return `${existingDraft}${cleanTranscript}`;
  }
  return `${existingDraft} ${cleanTranscript}`;
}

export function formatRecordingDuration(durationMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(durationMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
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

/**
 * Request microphone access, probe a supported codec, start `MediaRecorder`, and
 * stream live audio levels via `onLevel`. Always releases media tracks on stop,
 * cancel, or failure.
 */
export async function startVoiceRecording(options: {
  onLevel?: (level: number) => void;
  onError?: (err: unknown) => void;
}): Promise<VoiceRecordingSession> {
  if (!isVoiceRecordingSupported()) {
    const err = new Error("Voice recording unsupported in this browser");
    err.name = "VoiceUnsupportedError";
    throw err;
  }

  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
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
  const startedAt = Date.now();
  let canceled = false;
  let settled = false;
  let resolveStop: ((audio: RecordedAudio) => void) | null = null;
  let rejectStop: ((err: unknown) => void) | null = null;

  const levelMonitor = options.onLevel
    ? createAudioLevelMonitor(stream, options.onLevel)
    : { stop: () => {} };

  const cleanup = () => {
    levelMonitor.stop();
    stopStreamTracks(stream);
  };

  recorder.ondataavailable = (event: BlobEvent) => {
    if (event.data && event.data.size > 0) {
      chunks.push(event.data);
    }
  };

  recorder.onerror = (event: Event) => {
    cleanup();
    const error =
      "error" in event && (event as { error?: unknown }).error
        ? (event as { error?: unknown }).error
        : new Error("MediaRecorder error");
    if (!settled) {
      settled = true;
      rejectStop?.(error);
    }
    if (!canceled) {
      options.onError?.(error);
    }
  };

  recorder.onstop = () => {
    cleanup();
    if (settled) return;
    settled = true;

    if (canceled) {
      const abortErr = new Error("Recording canceled");
      abortErr.name = "AbortError";
      rejectStop?.(abortErr);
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

  try {
    recorder.start();
  } catch (err) {
    cleanup();
    throw err;
  }

  return {
    mimeType: effectiveMimeType,
    stop: () => {
      if (canceled) {
        const abortErr = new Error("Recording canceled");
        abortErr.name = "AbortError";
        return Promise.reject(abortErr);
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
