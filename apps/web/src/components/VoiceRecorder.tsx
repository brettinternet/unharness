import type { VoiceSttCapability } from "@unharness/protocol";
import {
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  deletePersistedFailedVoice,
  loadPersistedFailedVoice,
  savePersistedFailedVoice,
} from "../lib/storage";
import {
  acquireVoiceWakeLock,
  classifyVoiceError,
  formatRecordingDuration,
  type RecordedAudio,
  resolveEffectiveSttModel,
  startVoiceRecording,
  transcribeAudio,
  type VoiceRecordingSession,
  type VoiceWakeLockHandle,
  voiceRecordingFilename,
} from "../lib/voice";
import { MicIcon } from "./Icons";

const HOLD_THRESHOLD_MS = 350;
const CANCEL_SWIPE_PX = 64;
const METER_BAR_WEIGHTS = [0.45, 0.75, 1, 0.85, 0.55] as const;

type RecorderPhase = "idle" | "starting" | "recording" | "transcribing";

interface FailedVoiceClip {
  blob: Blob;
  mimeType: string;
  durationMs: number;
  errorMessage: string;
  recordedAt: string;
}

export interface VoiceRecorderProps {
  backendId: string;
  sessionId: string;
  origin: string;
  capability: VoiceSttCapability | null;
  disabled?: boolean;
  onTranscript: (text: string) => void;
  onActiveChange?: (active: boolean) => void;
  onUnauthorized?: () => void;
}

export function VoiceRecorder({
  backendId,
  sessionId,
  origin,
  capability,
  disabled = false,
  onTranscript,
  onActiveChange,
  onUnauthorized,
}: VoiceRecorderProps) {
  const [phase, setPhase] = useState<RecorderPhase>("idle");
  const [level, setLevel] = useState(0);
  const [durationMs, setDurationMs] = useState(0);
  const [swipeRatio, setSwipeRatio] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [failedClip, setFailedClip] = useState<FailedVoiceClip | null>(null);
  const [replayUrl, setReplayUrl] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);

  const phaseRef = useRef<RecorderPhase>("idle");
  const sessionRef = useRef<VoiceRecordingSession | null>(null);
  const wakeLockRef = useRef<VoiceWakeLockHandle | null>(null);
  const startAbortRef = useRef<AbortController | null>(null);
  const uploadAbortRef = useRef<AbortController | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const startingRef = useRef(false);
  const cancelRequestedRef = useRef(false);
  const recordingStartedAtRef = useRef(0);
  const holdRef = useRef<{ active: boolean; pointerId: number; startX: number } | null>(null);
  const barSwipeRef = useRef<{ pointerId: number; startX: number } | null>(null);

  const releaseWakeLock = useCallback(() => {
    if (wakeLockRef.current) {
      wakeLockRef.current.release();
      wakeLockRef.current = null;
    }
  }, []);

  const stopReplay = useCallback(() => {
    const el = audioRef.current;
    if (el) {
      el.pause();
      try {
        el.currentTime = 0;
      } catch {
        // Ignore seek errors on unloaded media.
      }
    }
    setPlaying(false);
  }, []);

  const updatePhase = useCallback(
    (next: RecorderPhase) => {
      phaseRef.current = next;
      setPhase(next);
      onActiveChange?.(next !== "idle");
    },
    [onActiveChange],
  );

  // Restore any failed voice clip persisted for this session (e.g. after mobile reload on flaky signal).
  useEffect(() => {
    let active = true;
    setFailedClip(null);
    setPlaying(false);
    void loadPersistedFailedVoice(backendId, sessionId).then((record) => {
      if (!active || !record) return;
      setFailedClip({
        blob: record.blob,
        mimeType: record.mimeType,
        durationMs: record.durationMs,
        errorMessage: record.errorMessage,
        recordedAt: record.recordedAt,
      });
    });
    return () => {
      active = false;
    };
  }, [backendId, sessionId]);

  // Manage a single local blob: URL for failed-clip replay and save.
  useEffect(() => {
    if (!failedClip || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
      setReplayUrl(null);
      setPlaying(false);
      return;
    }
    const url = URL.createObjectURL(failedClip.blob);
    setReplayUrl(url);
    return () => {
      setPlaying(false);
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore revoke errors.
      }
    };
  }, [failedClip]);

  // Elapsed duration ticker while recording.
  useEffect(() => {
    if (phase !== "recording") {
      setDurationMs(0);
      return;
    }
    const id = setInterval(() => {
      setDurationMs(Math.max(0, Date.now() - recordingStartedAtRef.current));
    }, 250);
    return () => clearInterval(id);
  }, [phase]);

  const clearFailedClip = useCallback(() => {
    stopReplay();
    setFailedClip(null);
    void deletePersistedFailedVoice(backendId, sessionId);
  }, [backendId, sessionId, stopReplay]);

  const retainFailedClip = useCallback(
    (audio: RecordedAudio, errorMessage: string) => {
      const nextClip: FailedVoiceClip = {
        blob: audio.blob,
        mimeType: audio.mimeType,
        durationMs: audio.durationMs,
        errorMessage,
        recordedAt: new Date().toISOString(),
      };
      setFailedClip(nextClip);
      setError(null);
      void savePersistedFailedVoice({
        backendId,
        sessionId,
        ...nextClip,
      });
    },
    [backendId, sessionId],
  );

  const cancelAll = useCallback(() => {
    cancelRequestedRef.current = true;
    holdRef.current = null;
    barSwipeRef.current = null;
    setSwipeRatio(0);
    setLevel(0);
    releaseWakeLock();

    if (startAbortRef.current) {
      startAbortRef.current.abort();
      startAbortRef.current = null;
    }
    if (sessionRef.current) {
      const activeSession = sessionRef.current;
      sessionRef.current = null;
      activeSession.cancel();
    }
    if (uploadAbortRef.current) {
      uploadAbortRef.current.abort();
      uploadAbortRef.current = null;
    }
    updatePhase("idle");
  }, [releaseWakeLock, updatePhase]);

  const uploadAudioForTranscript = useCallback(
    async (recorded: RecordedAudio, options: { clearRetainedOnSuccess: boolean }) => {
      updatePhase("transcribing");
      const controller = new AbortController();
      uploadAbortRef.current = controller;

      try {
        const model = resolveEffectiveSttModel(backendId, capability);
        const result = await transcribeAudio(origin, recorded.blob, recorded.mimeType, {
          signal: controller.signal,
          ...(model ? { model } : {}),
        });
        if (uploadAbortRef.current === controller) {
          uploadAbortRef.current = null;
        }
        const trimmed = result.text.trim();
        updatePhase("idle");
        if (trimmed.length === 0) {
          retainFailedClip(recorded, "No speech detected");
          return;
        }
        setError(null);
        if (options.clearRetainedOnSuccess) {
          clearFailedClip();
        }
        onTranscript(trimmed);
      } catch (err) {
        if (uploadAbortRef.current === controller) {
          uploadAbortRef.current = null;
        }
        updatePhase("idle");
        const classified = classifyVoiceError(err);
        if (classified.kind === "aborted") {
          return;
        }
        if (classified.kind === "unauthorized") {
          onUnauthorized?.();
        }
        retainFailedClip(recorded, classified.message);
      }
    },
    [
      backendId,
      capability,
      clearFailedClip,
      onTranscript,
      onUnauthorized,
      origin,
      retainFailedClip,
      updatePhase,
    ],
  );

  const finishAndTranscribe = useCallback(async () => {
    const activeSession = sessionRef.current;
    if (!activeSession || phaseRef.current !== "recording") {
      return;
    }
    sessionRef.current = null;
    holdRef.current = null;
    barSwipeRef.current = null;
    setSwipeRatio(0);
    setLevel(0);
    releaseWakeLock();
    updatePhase("transcribing");

    let recorded: RecordedAudio;
    try {
      recorded = await activeSession.stop();
    } catch (err) {
      updatePhase("idle");
      const classified = classifyVoiceError(err);
      if (classified.kind !== "aborted") {
        setError(classified.message);
      }
      return;
    }

    await uploadAudioForTranscript(recorded, { clearRetainedOnSuccess: false });
  }, [releaseWakeLock, updatePhase, uploadAudioForTranscript]);

  const handleRetryFailedClip = useCallback(() => {
    if (!failedClip || disabled || phaseRef.current !== "idle") return;
    stopReplay();
    void uploadAudioForTranscript(
      {
        blob: failedClip.blob,
        mimeType: failedClip.mimeType,
        durationMs: failedClip.durationMs,
      },
      { clearRetainedOnSuccess: true },
    );
  }, [disabled, failedClip, stopReplay, uploadAudioForTranscript]);

  const handleToggleReplay = useCallback(() => {
    const el = audioRef.current;
    if (!el || !replayUrl) return;
    if (!el.paused) {
      el.pause();
      return;
    }
    void el.play().catch(() => {
      setPlaying(false);
    });
  }, [replayUrl]);

  const beginRecording = useCallback(async () => {
    if (disabled || startingRef.current || phaseRef.current !== "idle") {
      return;
    }
    startingRef.current = true;
    cancelRequestedRef.current = false;
    stopReplay();
    setError(null);
    setLevel(0);
    setSwipeRatio(0);
    updatePhase("starting");

    const startController = new AbortController();
    startAbortRef.current = startController;
    const wakeLock = acquireVoiceWakeLock();
    wakeLockRef.current = wakeLock;

    try {
      const session = await startVoiceRecording({
        signal: startController.signal,
        onLevel: (nextLevel) => setLevel(nextLevel),
        onError: (err) => {
          sessionRef.current = null;
          holdRef.current = null;
          setLevel(0);
          releaseWakeLock();
          updatePhase("idle");
          const classified = classifyVoiceError(err);
          if (classified.kind !== "aborted") {
            setError(classified.message);
          }
        },
      });

      if (startAbortRef.current === startController) {
        startAbortRef.current = null;
      }

      if (cancelRequestedRef.current) {
        session.cancel();
        releaseWakeLock();
        updatePhase("idle");
        return;
      }

      sessionRef.current = session;
      recordingStartedAtRef.current = Date.now();
      updatePhase("recording");
      try {
        navigator.vibrate?.(10);
      } catch {
        // Ignore vibrate errors.
      }
    } catch (err) {
      if (startAbortRef.current === startController) {
        startAbortRef.current = null;
      }
      holdRef.current = null;
      releaseWakeLock();
      updatePhase("idle");
      const classified = classifyVoiceError(err);
      if (classified.kind !== "aborted") {
        setError(classified.message);
      }
    } finally {
      startingRef.current = false;
    }
  }, [disabled, releaseWakeLock, stopReplay, updatePhase]);

  // Global Esc cancels active recording or upload (never stops an agent run).
  useEffect(() => {
    if (phase === "idle") return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        cancelAll();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [cancelAll, phase]);

  // Window pointer tracking for press-and-hold + swipe-left-to-cancel.
  useEffect(() => {
    const onWindowPointerMove = (event: globalThis.PointerEvent) => {
      const hold = holdRef.current;
      if (!hold?.active || event.pointerId !== hold.pointerId) return;
      const dx = Math.max(0, hold.startX - event.clientX);
      const ratio = Math.min(1, dx / CANCEL_SWIPE_PX);
      setSwipeRatio(ratio);
      if (dx >= CANCEL_SWIPE_PX) {
        try {
          navigator.vibrate?.(10);
        } catch {
          // Ignore vibrate errors.
        }
        cancelAll();
      }
    };

    const onWindowPointerUp = (event: globalThis.PointerEvent) => {
      const hold = holdRef.current;
      if (!hold?.active || event.pointerId !== hold.pointerId) return;
      holdRef.current = null;
      setSwipeRatio(0);

      if (phaseRef.current === "recording") {
        const heldMs = Date.now() - recordingStartedAtRef.current;
        if (heldMs >= HOLD_THRESHOLD_MS) {
          void finishAndTranscribe();
        }
      }
    };

    const onWindowPointerCancel = (event: globalThis.PointerEvent) => {
      const hold = holdRef.current;
      if (!hold?.active || event.pointerId !== hold.pointerId) return;
      holdRef.current = null;
      setSwipeRatio(0);
    };

    window.addEventListener("pointermove", onWindowPointerMove);
    window.addEventListener("pointerup", onWindowPointerUp);
    window.addEventListener("pointercancel", onWindowPointerCancel);
    return () => {
      window.removeEventListener("pointermove", onWindowPointerMove);
      window.removeEventListener("pointerup", onWindowPointerUp);
      window.removeEventListener("pointercancel", onWindowPointerCancel);
    };
  }, [cancelAll, finishAndTranscribe]);

  // Cleanup on unmount.
  useEffect(() => {
    return () => {
      cancelRequestedRef.current = true;
      startAbortRef.current?.abort();
      startAbortRef.current = null;
      sessionRef.current?.cancel();
      sessionRef.current = null;
      uploadAbortRef.current?.abort();
      uploadAbortRef.current = null;
      wakeLockRef.current?.release();
      wakeLockRef.current = null;
    };
  }, []);

  function handleMicPointerDown(event: ReactPointerEvent<HTMLButtonElement>) {
    if (disabled || phaseRef.current !== "idle") return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    holdRef.current = {
      active: true,
      pointerId: event.pointerId,
      startX: event.clientX,
    };
    void beginRecording();
  }

  function handleMicKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      void beginRecording();
    }
  }

  function handleBarPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (phaseRef.current !== "recording" && phaseRef.current !== "starting") return;
    if ((event.target as HTMLElement | null)?.closest("button")) return;
    barSwipeRef.current = { pointerId: event.pointerId, startX: event.clientX };
  }

  function handleBarPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const swipe = barSwipeRef.current;
    if (!swipe || event.pointerId !== swipe.pointerId) return;
    const dx = Math.max(0, swipe.startX - event.clientX);
    setSwipeRatio(Math.min(1, dx / CANCEL_SWIPE_PX));
    if (dx >= CANCEL_SWIPE_PX) {
      barSwipeRef.current = null;
      cancelAll();
    }
  }

  function handleBarPointerEnd(event: ReactPointerEvent<HTMLDivElement>) {
    const swipe = barSwipeRef.current;
    if (!swipe || event.pointerId !== swipe.pointerId) return;
    barSwipeRef.current = null;
    setSwipeRatio(0);
  }

  if (phase !== "idle") {
    const levelPct = Math.round(level * 100);
    return (
      <div
        data-testid="voice-recorder-active"
        data-phase={phase}
        onPointerDown={handleBarPointerDown}
        onPointerMove={handleBarPointerMove}
        onPointerUp={handleBarPointerEnd}
        onPointerCancel={handleBarPointerEnd}
        style={
          swipeRatio > 0
            ? { transform: `translateX(${-Math.round(swipeRatio * 24)}px)` }
            : undefined
        }
        className="state-transition flex w-full flex-1 touch-none items-center gap-2"
      >
        <button
          type="button"
          data-testid="voice-cancel-button"
          aria-label="Cancel recording"
          onClick={cancelAll}
          className="touch-target state-transition flex shrink-0 items-center justify-center rounded-full px-3.5 text-sm font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
        >
          Cancel
        </button>

        {phase === "recording" ? (
          <div className="flex min-w-0 flex-1 items-center justify-center gap-3">
            <span
              aria-hidden="true"
              className="h-2 w-2 shrink-0 rounded-full bg-[var(--attention)]"
            />
            <div data-testid="voice-level-meter" className="flex h-6 items-center gap-1">
              <meter
                min={0}
                max={100}
                value={levelPct}
                aria-label="Audio level"
                className="sr-only"
              />
              {METER_BAR_WEIGHTS.map((weight, idx) => {
                const scale = Math.min(1, Math.max(0.2, level * weight + 0.15));
                return (
                  <span
                    key={idx}
                    aria-hidden="true"
                    style={{ transform: `scaleY(${scale.toFixed(2)})` }}
                    className="h-5 w-1 origin-center rounded-full bg-[var(--accent)]"
                  />
                );
              })}
            </div>
            <span
              data-testid="voice-duration"
              className="font-mono text-xs tabular-nums text-[var(--text-secondary)]"
            >
              {formatRecordingDuration(durationMs)}
            </span>
          </div>
        ) : (
          <div
            role="status"
            aria-live="polite"
            data-testid={
              phase === "starting" ? "voice-starting-status" : "voice-transcribing-status"
            }
            className="flex min-w-0 flex-1 items-center justify-center text-sm text-[var(--text-secondary)]"
          >
            {phase === "starting" ? "Starting…" : "Transcribing…"}
          </div>
        )}

        {phase === "recording" ? (
          <button
            type="button"
            data-testid="voice-stop-button"
            aria-label="Stop and transcribe"
            onClick={() => void finishAndTranscribe()}
            className="touch-target state-transition shrink-0 rounded-full bg-[var(--action-primary-bg)] px-4 text-sm font-medium text-[var(--action-primary-fg)] hover:opacity-90"
          >
            Done
          </button>
        ) : null}
      </div>
    );
  }

  return (
    <div className="relative flex shrink-0 items-center">
      {failedClip ? (
        <div
          role="status"
          aria-live="polite"
          data-testid="voice-recovery"
          className="absolute bottom-full right-0 z-20 mb-3 flex w-[min(22rem,calc(100vw-2rem))] flex-col gap-2 rounded-2xl border border-[var(--attention-border)] bg-[var(--attention-subtle)] px-3 py-2.5 text-xs text-[var(--attention-fg)] shadow-sm"
        >
          <div className="flex items-start justify-between gap-2">
            <span data-testid="voice-error" className="min-w-0 break-words line-clamp-3">
              {failedClip.errorMessage}
            </span>
            <span className="shrink-0 font-mono tabular-nums opacity-80">
              {formatRecordingDuration(failedClip.durationMs)}
            </span>
          </div>
          {replayUrl ? (
            // biome-ignore lint/a11y/useMediaCaption: Transient local playback of user's own failed voice recording prior to transcription.
            <audio
              ref={audioRef}
              src={replayUrl}
              playsInline
              preload="metadata"
              onPlay={() => setPlaying(true)}
              onPause={() => setPlaying(false)}
              onEnded={() => setPlaying(false)}
              className="hidden"
            />
          ) : null}
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              data-testid="voice-retry-button"
              disabled={disabled}
              onClick={handleRetryFailedClip}
              className="state-transition min-h-8 rounded-full bg-[var(--action-primary-bg)] px-3 py-1 text-xs font-medium text-[var(--action-primary-fg)] hover:opacity-90 disabled:opacity-40"
            >
              Retry
            </button>
            {replayUrl ? (
              <>
                <button
                  type="button"
                  data-testid="voice-replay-button"
                  aria-pressed={playing}
                  onClick={handleToggleReplay}
                  className="state-transition min-h-8 rounded-full border border-[var(--attention-border)] bg-[var(--surface-canvas)]/70 px-2.5 py-1 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--surface-canvas)]"
                >
                  {playing ? "Pause" : "Play"}
                </button>
                <a
                  href={replayUrl}
                  download={voiceRecordingFilename(failedClip.mimeType)}
                  data-testid="voice-download-button"
                  className="state-transition inline-flex min-h-8 items-center rounded-full border border-[var(--attention-border)] bg-[var(--surface-canvas)]/70 px-2.5 py-1 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--surface-canvas)]"
                >
                  Save
                </a>
              </>
            ) : null}
            <button
              type="button"
              data-testid="voice-discard-button"
              onClick={clearFailedClip}
              className="state-transition ml-auto min-h-8 px-1.5 py-1 text-xs font-medium underline underline-offset-2 hover:opacity-80"
            >
              Discard
            </button>
          </div>
        </div>
      ) : error ? (
        <div
          role="status"
          aria-live="polite"
          data-testid="voice-error"
          className="absolute bottom-full right-0 z-20 mb-3 flex w-max max-w-[min(22rem,calc(100vw-2rem))] items-start gap-2 rounded-xl border border-[var(--attention-border)] bg-[var(--attention-subtle)] px-3 py-1.5 text-xs text-[var(--attention-fg)] shadow-sm"
        >
          <span className="min-w-0 break-words line-clamp-3">{error}</span>
          <button
            type="button"
            aria-label="Dismiss voice error"
            onClick={() => setError(null)}
            className="shrink-0 font-medium underline underline-offset-2"
          >
            Dismiss
          </button>
        </div>
      ) : null}

      <button
        type="button"
        data-testid="voice-record-button"
        disabled={disabled}
        aria-label="Record voice message"
        onClick={() => void beginRecording()}
        onPointerDown={handleMicPointerDown}
        onKeyDown={handleMicKeyDown}
        onContextMenu={(event) => event.preventDefault()}
        className="touch-target state-transition flex shrink-0 touch-none select-none items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)] disabled:opacity-40"
      >
        <MicIcon size={20} />
      </button>
    </div>
  );
}
