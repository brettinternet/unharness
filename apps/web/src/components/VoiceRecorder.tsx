import {
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { transcribeAudio } from "../lib/api";
import {
  classifyVoiceError,
  formatRecordingDuration,
  startVoiceRecording,
  type VoiceRecordingSession,
} from "../lib/voice";

const HOLD_THRESHOLD_MS = 350;
const CANCEL_SWIPE_PX = 64;
const METER_BAR_WEIGHTS = [0.45, 0.75, 1, 0.85, 0.55] as const;

type RecorderPhase = "idle" | "recording" | "transcribing";

export interface VoiceRecorderProps {
  origin: string;
  disabled?: boolean;
  onTranscript: (text: string) => void;
  onActiveChange?: (active: boolean) => void;
  onUnauthorized?: () => void;
}

export function VoiceRecorder({
  origin,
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

  const phaseRef = useRef<RecorderPhase>("idle");
  const sessionRef = useRef<VoiceRecordingSession | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const startingRef = useRef(false);
  const cancelRequestedRef = useRef(false);
  const recordingStartedAtRef = useRef(0);
  const holdRef = useRef<{ active: boolean; pointerId: number; startX: number } | null>(null);
  const barSwipeRef = useRef<{ pointerId: number; startX: number } | null>(null);

  const updatePhase = useCallback(
    (next: RecorderPhase) => {
      phaseRef.current = next;
      setPhase(next);
      onActiveChange?.(next !== "idle");
    },
    [onActiveChange],
  );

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

  const cancelAll = useCallback(() => {
    cancelRequestedRef.current = true;
    holdRef.current = null;
    barSwipeRef.current = null;
    setSwipeRatio(0);
    setLevel(0);

    if (sessionRef.current) {
      const activeSession = sessionRef.current;
      sessionRef.current = null;
      activeSession.cancel();
    }
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    updatePhase("idle");
  }, [updatePhase]);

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
    updatePhase("transcribing");

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const recorded = await activeSession.stop();
      const result = await transcribeAudio(origin, recorded.blob, recorded.mimeType, {
        signal: controller.signal,
      });
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      const trimmed = result.text.trim();
      updatePhase("idle");
      if (trimmed.length === 0) {
        setError("No speech detected");
        return;
      }
      setError(null);
      onTranscript(trimmed);
    } catch (err) {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      updatePhase("idle");
      const classified = classifyVoiceError(err);
      if (classified.kind === "aborted") {
        return;
      }
      if (classified.kind === "unauthorized") {
        onUnauthorized?.();
      }
      setError(classified.message);
    }
  }, [onTranscript, onUnauthorized, origin, updatePhase]);

  const beginRecording = useCallback(async () => {
    if (disabled || startingRef.current || phaseRef.current !== "idle") {
      return;
    }
    startingRef.current = true;
    cancelRequestedRef.current = false;
    setError(null);
    setLevel(0);
    setSwipeRatio(0);

    try {
      const session = await startVoiceRecording({
        onLevel: (nextLevel) => setLevel(nextLevel),
        onError: (err) => {
          sessionRef.current = null;
          holdRef.current = null;
          setLevel(0);
          updatePhase("idle");
          const classified = classifyVoiceError(err);
          if (classified.kind !== "aborted") {
            setError(classified.message);
          }
        },
      });

      if (cancelRequestedRef.current) {
        session.cancel();
        return;
      }

      sessionRef.current = session;
      recordingStartedAtRef.current = Date.now();
      updatePhase("recording");
    } catch (err) {
      holdRef.current = null;
      updatePhase("idle");
      const classified = classifyVoiceError(err);
      if (classified.kind !== "aborted") {
        setError(classified.message);
      }
    } finally {
      startingRef.current = false;
    }
  }, [disabled, updatePhase]);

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
      sessionRef.current?.cancel();
      sessionRef.current = null;
      abortRef.current?.abort();
      abortRef.current = null;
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
    if (phaseRef.current !== "recording") return;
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

  if (phase === "recording" || phase === "transcribing") {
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
        className="state-transition flex flex-1 touch-none items-center gap-2 rounded-2xl border border-[var(--border-strong)] bg-[var(--surface-elevated)] px-2 py-1"
      >
        <button
          type="button"
          data-testid="voice-cancel-button"
          aria-label="Cancel recording"
          onClick={cancelAll}
          className="touch-target state-transition flex shrink-0 items-center justify-center rounded-xl px-2.5 text-[var(--text-sm)] font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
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
              className="font-mono text-[var(--text-xs)] tabular-nums text-[var(--text-secondary)]"
            >
              {formatRecordingDuration(durationMs)}
            </span>
          </div>
        ) : (
          <div
            role="status"
            aria-live="polite"
            data-testid="voice-transcribing-status"
            className="flex min-w-0 flex-1 items-center justify-center text-[var(--text-sm)] text-[var(--text-secondary)]"
          >
            Transcribing…
          </div>
        )}

        {phase === "recording" ? (
          <button
            type="button"
            data-testid="voice-stop-button"
            aria-label="Stop and transcribe"
            onClick={() => void finishAndTranscribe()}
            className="touch-target state-transition shrink-0 rounded-xl bg-[var(--accent)] px-3.5 text-[var(--text-sm)] font-medium text-[var(--accent-fg)] hover:bg-[var(--accent-hover)]"
          >
            Done
          </button>
        ) : null}
      </div>
    );
  }

  return (
    <div className="relative flex shrink-0 items-center">
      {error ? (
        <div
          role="status"
          aria-live="polite"
          data-testid="voice-error"
          className="absolute bottom-full right-0 z-20 mb-2 flex max-w-[16rem] items-center gap-2 rounded-xl border border-[var(--attention-border)] bg-[var(--attention-subtle)] px-3 py-1.5 text-[var(--text-xs)] text-[var(--attention-fg)] shadow-sm"
        >
          <span className="min-w-0 truncate">{error}</span>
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
        className="touch-target state-transition flex shrink-0 touch-none select-none items-center justify-center rounded-2xl border border-[var(--border-strong)] bg-[var(--surface-elevated)] text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)] disabled:opacity-40"
      >
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
          <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
          <line x1="12" x2="12" y1="19" y2="22" />
        </svg>
      </button>
    </div>
  );
}
