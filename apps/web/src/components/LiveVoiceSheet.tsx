import { memo, useEffect, useMemo, useRef } from "react";
import { useFocusTrap } from "../lib/focus-trap";
import { createSwipeHandlers } from "../lib/gestures";
import type { LiveTranscriptLine } from "../state/store";
import {
  formatLiveVoicePhaseLabel,
  type LiveVoiceDisplayPhase,
  LiveVoiceMeter,
  LvCloseIcon,
  LvMicIcon,
  LvMicOffIcon,
  LvPauseIcon,
  LvPlayIcon,
} from "./LiveVoiceBar";

export interface LiveVoiceSheetProps {
  open: boolean;
  displayPhase: LiveVoiceDisplayPhase;
  level: number;
  muted: boolean;
  paused: boolean;
  captionsVisible: boolean;
  transcript: readonly LiveTranscriptLine[];
  needsYouCount: number;
  workCount: number;
  onToggleMute: () => void;
  onTogglePause: () => void;
  onCollapse: () => void;
  onOpenNeedsYou: () => void;
  onEnd: () => void;
}

export const LiveVoiceSheet = memo(function LiveVoiceSheet({
  open,
  displayPhase,
  level,
  muted,
  paused,
  captionsVisible,
  transcript,
  needsYouCount,
  workCount,
  onToggleMute,
  onTogglePause,
  onCollapse,
  onOpenNeedsYou,
  onEnd,
}: LiveVoiceSheetProps) {
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const transcriptEndRef = useRef<HTMLDivElement | null>(null);

  useFocusTrap(sheetRef, { active: open });

  // Esc collapses the hands-free sheet back to the docked bar without ending the call.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onCollapse();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onCollapse, open]);

  // Keep latest caption scrolled into view inside the sheet transcript.
  const transcriptLength = transcript.length;
  const lastTextLength = transcript[transcriptLength - 1]?.text.length ?? 0;
  useEffect(() => {
    if (!open || !captionsVisible) return;
    if (transcriptLength === 0 && lastTextLength === 0) return;
    transcriptEndRef.current?.scrollIntoView?.({ block: "end" });
  }, [captionsVisible, lastTextLength, open, transcriptLength]);

  const swipeHandlers = useMemo(
    () =>
      createSwipeHandlers({
        minDistance: 56,
        onSwipeDown: onCollapse,
      }),
    [onCollapse],
  );

  if (!open) return null;

  const phaseLabel = formatLiveVoicePhaseLabel(displayPhase);
  const meterActive =
    !paused && !muted && (displayPhase === "listening" || displayPhase === "speaking");

  return (
    <div
      ref={sheetRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label="Live Voice"
      data-testid="live-voice-sheet"
      data-phase={displayPhase}
      {...swipeHandlers}
      className="fixed inset-0 z-40 flex flex-col bg-[var(--surface-canvas)] text-[var(--text-primary)]"
      style={{
        paddingTop: "env(safe-area-inset-top)",
        paddingBottom: "env(safe-area-inset-bottom)",
      }}
    >
      {/* Top grab handle & collapse trigger */}
      <div className="mx-auto flex w-full max-w-[var(--column-max-width)] items-center justify-between px-4 py-3">
        <button
          type="button"
          data-testid="live-voice-sheet-collapse"
          aria-label="Minimize Live Voice"
          onClick={onCollapse}
          className="touch-target state-transition rounded-xl px-3 text-sm font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
        >
          Back to thread
        </button>
        {workCount > 0 ? (
          <span className="inline-flex items-center rounded-full bg-[var(--accent-subtle)] px-2.5 py-0.5 text-xs font-medium text-[var(--accent)]">
            {workCount} active
          </span>
        ) : null}
      </div>

      {/* Needs You banner when an approval or question requires screen attention */}
      {needsYouCount > 0 ? (
        <div className="mx-auto w-full max-w-[var(--column-max-width)] px-4 pb-2">
          <button
            type="button"
            data-testid="live-voice-sheet-needs-you"
            onClick={onOpenNeedsYou}
            className="touch-target state-transition flex w-full items-center justify-between rounded-2xl border border-[var(--attention-border)] bg-[var(--attention-subtle)] px-4 py-2.5 text-left text-sm font-semibold text-[var(--attention-fg)] hover:opacity-90"
          >
            <span>Needs You ({needsYouCount})</span>
            <span className="text-xs font-medium">Review</span>
          </button>
        </div>
      ) : null}

      {/* Center reactive audio bars & phase */}
      <div className="flex flex-col items-center justify-center gap-3 px-6 py-6">
        <LiveVoiceMeter level={level} active={meterActive} size="large" />
        <p
          data-testid="live-voice-sheet-phase"
          className="text-lg font-semibold text-[var(--text-primary)]"
        >
          {phaseLabel}
        </p>
      </div>

      {/* Scrolling live transcript (captions on by default) */}
      <div
        data-testid="live-voice-sheet-transcript"
        className="mx-auto min-h-0 w-full max-w-[var(--column-max-width)] flex-1 overflow-y-auto px-5 py-2"
      >
        {captionsVisible ? (
          <div className="flex flex-col gap-3">
            {transcript.map((line) =>
              line.text.trim().length > 0 ? (
                <p
                  key={`${line.turnId}:${line.role}`}
                  data-role={line.role}
                  className={
                    line.role === "user"
                      ? "ml-auto max-w-[85%] rounded-2xl bg-[var(--surface-user-bubble)] px-3.5 py-2 text-sm text-[var(--text-primary)]"
                      : "text-sm leading-[var(--leading-prose)] text-[var(--text-secondary)]"
                  }
                >
                  {line.text}
                </p>
              ) : null,
            )}
            <div ref={transcriptEndRef} />
          </div>
        ) : null}
      </div>

      {/* Large walking/driving controls */}
      <div className="mx-auto flex w-full max-w-[var(--column-max-width)] items-center justify-center gap-6 px-6 py-6">
        {paused ? (
          <button
            type="button"
            data-testid="live-voice-sheet-resume"
            aria-label="Resume Live Voice"
            onClick={onTogglePause}
            className="touch-target state-transition flex h-16 min-w-32 items-center justify-center gap-2 rounded-full bg-[var(--accent)] px-6 text-base font-semibold text-[var(--accent-fg)] hover:opacity-90"
          >
            <LvPlayIcon size={20} />
            <span>Resume</span>
          </button>
        ) : (
          <>
            <button
              type="button"
              data-testid="live-voice-sheet-mute"
              aria-label={muted ? "Unmute microphone" : "Mute microphone"}
              aria-pressed={muted}
              onClick={onToggleMute}
              className={`touch-target state-transition flex h-16 w-16 items-center justify-center rounded-full border ${
                muted
                  ? "border-[var(--attention-border)] bg-[var(--attention-subtle)] text-[var(--attention-fg)]"
                  : "border-[var(--border-strong)] bg-[var(--surface-elevated)] text-[var(--text-primary)] hover:bg-[var(--surface-subtle)]"
              }`}
            >
              {muted ? <LvMicOffIcon size={24} /> : <LvMicIcon size={24} />}
            </button>
            <button
              type="button"
              data-testid="live-voice-sheet-pause"
              aria-label="Pause Live Voice"
              onClick={onTogglePause}
              className="touch-target state-transition flex h-14 w-14 items-center justify-center rounded-full border border-[var(--border-strong)] bg-[var(--surface-elevated)] text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
            >
              <LvPauseIcon size={20} />
            </button>
          </>
        )}

        <button
          type="button"
          data-testid="live-voice-sheet-end"
          aria-label="End Live Voice"
          onClick={onEnd}
          className="touch-target state-transition flex h-16 w-16 items-center justify-center rounded-full border border-[var(--attention-border)] bg-[var(--attention-subtle)] text-[var(--attention-fg)] hover:opacity-90"
        >
          <LvCloseIcon size={24} />
        </button>
      </div>
    </div>
  );
});
