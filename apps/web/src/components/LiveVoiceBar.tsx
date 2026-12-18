import type { LiveCallPhase } from "@unharness/protocol";
import { memo, type ReactNode } from "react";
import { prefersReducedMotion } from "../lib/motion";
import type { LiveCallState, LiveTranscriptLine } from "../state/store";

export type LiveVoiceDisplayPhase = LiveCallPhase | "muted";

const PHASE_LABELS: Record<LiveVoiceDisplayPhase, string> = {
  connecting: "Connecting",
  listening: "Listening",
  thinking: "Thinking",
  speaking: "Speaking",
  delegating: "Delegating",
  paused: "Paused",
  muted: "Muted",
};

export function formatLiveVoicePhaseLabel(phase: LiveVoiceDisplayPhase): string {
  return PHASE_LABELS[phase];
}

export function resolveLiveVoiceDisplayPhase(input: {
  clientStatus: "connecting" | "active" | "paused" | "ended";
  serverPhase?: LiveCallPhase;
  muted: boolean;
}): LiveVoiceDisplayPhase {
  if (input.clientStatus === "paused") return "paused";
  if (input.clientStatus === "connecting") return "connecting";
  if (input.muted) return "muted";
  return input.serverPhase ?? "listening";
}

function LvSvg({ size = 18, children }: { size?: number; children: ReactNode }) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {children}
    </svg>
  );
}

export const LvMicIcon = ({ size = 18 }: { size?: number }) => (
  <LvSvg size={size}>
    <rect x="9" y="3" width="6" height="11" rx="3" />
    <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3" />
  </LvSvg>
);

export const LvMicOffIcon = ({ size = 18 }: { size?: number }) => (
  <LvSvg size={size}>
    <path d="M2 2l20 20" />
    <path d="M9 9v2a3 3 0 0 0 5.12 2.12M15 9.34V6a3 3 0 0 0-5.94-.6" />
    <path d="M17 16.95A7 7 0 0 1 5 12v-1m14 0v1a7 7 0 0 1-.11 1.23M12 19v3" />
  </LvSvg>
);

export const LvExpandIcon = ({ size = 18 }: { size?: number }) => (
  <LvSvg size={size}>
    <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
  </LvSvg>
);

export const LvCloseIcon = ({ size = 18 }: { size?: number }) => (
  <LvSvg size={size}>
    <path d="M6 6l12 12M18 6L6 18" />
  </LvSvg>
);

export const LvPlayIcon = ({ size = 18 }: { size?: number }) => (
  <LvSvg size={size}>
    <polygon points="7 4 20 12 7 20 7 4" fill="currentColor" stroke="none" />
  </LvSvg>
);

export const LvPauseIcon = ({ size = 18 }: { size?: number }) => (
  <LvSvg size={size}>
    <rect x="6" y="5" width="4" height="14" rx="1" fill="currentColor" stroke="none" />
    <rect x="14" y="5" width="4" height="14" rx="1" fill="currentColor" stroke="none" />
  </LvSvg>
);

const METER_WEIGHTS = [0.45, 0.8, 1, 0.75, 0.5] as const;

export const LiveVoiceMeter = memo(function LiveVoiceMeter({
  level,
  active,
  size = "compact",
}: {
  level: number;
  active: boolean;
  size?: "compact" | "large";
}) {
  const reducedMotion = prefersReducedMotion();
  const clamped = active && !reducedMotion ? Math.min(1, Math.max(0, level)) : 0;
  const maxPx = size === "large" ? 44 : 18;
  const minPx = size === "large" ? 8 : 4;

  return (
    <span
      aria-hidden="true"
      data-testid="live-voice-meter"
      data-reduced-motion={reducedMotion ? "true" : "false"}
      data-active={active && !reducedMotion && clamped > 0.02 ? "true" : "false"}
      className={`inline-flex shrink-0 items-center ${size === "large" ? "h-12 gap-1.5" : "h-5 gap-0.5"}`}
    >
      {METER_WEIGHTS.map((weight, idx) => {
        const heightPx =
          reducedMotion || !active
            ? Math.round(minPx + (maxPx - minPx) * (active ? 0.35 * weight : 0.12))
            : Math.round(minPx + (maxPx - minPx) * Math.min(1, 0.15 + clamped * weight));
        return (
          <span
            key={idx}
            className={`rounded-full bg-[var(--accent)] ${
              reducedMotion ? "" : "transition-[height] duration-75"
            } ${size === "large" ? "w-1.5" : "w-0.5"}`}
            style={{ height: `${heightPx}px` }}
          />
        );
      })}
    </span>
  );
});

export interface StagedContextChip {
  stagedId: string;
  label: string;
}

export interface LiveVoiceBarProps {
  displayPhase: LiveVoiceDisplayPhase;
  level: number;
  muted: boolean;
  paused: boolean;
  captionsVisible: boolean;
  latestCaption: LiveTranscriptLine | null;
  workCount: number;
  stagedItems?: readonly StagedContextChip[];
  onUnstageItem?: (stagedId: string) => void;
  onToggleMute: () => void;
  onTogglePause: () => void;
  onExpand: () => void;
  onEnd: () => void;
}

export const LiveVoiceBar = memo(function LiveVoiceBar({
  displayPhase,
  level,
  muted,
  paused,
  captionsVisible,
  latestCaption,
  workCount,
  stagedItems = [],
  onUnstageItem,
  onToggleMute,
  onTogglePause,
  onExpand,
  onEnd,
}: LiveVoiceBarProps) {
  const phaseLabel = formatLiveVoicePhaseLabel(displayPhase);
  const meterActive =
    !paused && !muted && (displayPhase === "listening" || displayPhase === "speaking");

  return (
    <section
      data-testid="live-voice-bar"
      data-phase={displayPhase}
      aria-label="Live Voice"
      className="shrink-0 border-t border-[var(--border-subtle)] bg-[var(--surface-elevated)] md:border-t-0 md:bg-transparent"
    >
      <div className="mx-auto w-full max-w-[var(--column-max-width)] px-3 py-1.5 sm:px-4 md:pb-0.5 md:pt-1">
        <div className="flex flex-col gap-1 md:rounded-2xl md:border md:border-[var(--border-strong)] md:bg-[var(--surface-elevated)] md:px-3.5 md:py-2">
          <div className="flex items-center gap-2">
            <LiveVoiceMeter level={level} active={meterActive} size="compact" />
            <span
              data-testid="live-voice-phase"
              className="text-xs font-semibold text-[var(--text-primary)]"
            >
              {phaseLabel}
            </span>
            {workCount > 0 ? (
              <span
                data-testid="live-voice-work-badge"
                className="inline-flex shrink-0 items-center rounded-full bg-[var(--accent-subtle)] px-2 py-0.5 text-xs font-medium text-[var(--accent)]"
              >
                {workCount} active
              </span>
            ) : null}

            <div className="ml-auto flex shrink-0 items-center gap-1">
              {paused ? (
                <button
                  type="button"
                  data-testid="live-voice-resume-button"
                  aria-label="Resume Live Voice"
                  onClick={onTogglePause}
                  className="touch-target state-transition inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] px-3 text-xs font-semibold text-[var(--accent-fg)] hover:opacity-90 md:pointer-fine:h-8 md:pointer-fine:min-h-8!"
                >
                  <LvPlayIcon size={14} />
                  <span>Resume</span>
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    data-testid="live-voice-mute-button"
                    aria-label={muted ? "Unmute microphone" : "Mute microphone"}
                    aria-pressed={muted}
                    onClick={onToggleMute}
                    className={`touch-target state-transition flex items-center justify-center rounded-full md:pointer-fine:h-8 md:pointer-fine:min-h-8! md:pointer-fine:w-8 md:pointer-fine:min-w-8! ${
                      muted
                        ? "bg-[var(--attention-subtle)] text-[var(--attention-fg)]"
                        : "text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {muted ? <LvMicOffIcon size={18} /> : <LvMicIcon size={18} />}
                  </button>
                  <button
                    type="button"
                    data-testid="live-voice-pause-button"
                    aria-label="Pause Live Voice"
                    onClick={onTogglePause}
                    className="touch-target state-transition flex items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)] md:pointer-fine:h-8 md:pointer-fine:min-h-8! md:pointer-fine:w-8 md:pointer-fine:min-w-8!"
                  >
                    <LvPauseIcon size={16} />
                  </button>
                </>
              )}

              <button
                type="button"
                data-testid="live-voice-expand-button"
                aria-label="Expand Live Voice"
                onClick={onExpand}
                className="touch-target state-transition flex items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)] md:pointer-fine:h-8 md:pointer-fine:min-h-8! md:pointer-fine:w-8 md:pointer-fine:min-w-8!"
              >
                <LvExpandIcon size={16} />
              </button>

              <button
                type="button"
                data-testid="live-voice-end-button"
                aria-label="End Live Voice"
                onClick={onEnd}
                className="touch-target state-transition flex items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--surface-subtle)] text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--surface-canvas)] md:pointer-fine:h-8 md:pointer-fine:min-h-8! md:pointer-fine:w-8 md:pointer-fine:min-w-8!"
              >
                <LvCloseIcon size={16} />
              </button>
            </div>
          </div>

          {captionsVisible && latestCaption && latestCaption.text.trim().length > 0 ? (
            <p
              data-testid="live-voice-caption"
              data-role={latestCaption.role}
              className="line-clamp-2 text-xs leading-[var(--leading-ui)] text-[var(--text-secondary)]"
            >
              {latestCaption.text}
            </p>
          ) : null}

          {stagedItems.length > 0 ? (
            <div
              data-testid="live-voice-staged-list"
              className="flex flex-wrap items-center gap-1.5 pt-0.5"
            >
              {stagedItems.map((item) => (
                <span
                  key={item.stagedId}
                  data-testid="live-voice-staged-chip"
                  className="inline-flex max-w-full items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-subtle)] py-0.5 pl-2.5 pr-1 text-xs text-[var(--text-secondary)]"
                >
                  <span className="truncate">Staged: {item.label}</span>
                  {onUnstageItem ? (
                    <button
                      type="button"
                      data-testid="live-voice-unstage-button"
                      aria-label={`Remove staged ${item.label}`}
                      onClick={() => onUnstageItem(item.stagedId)}
                      className="state-transition flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--surface-canvas)] hover:text-[var(--text-primary)]"
                    >
                      <LvCloseIcon size={12} />
                    </button>
                  ) : null}
                </span>
              ))}
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
});

export interface LiveVoiceRemoteBarProps {
  remoteCall: LiveCallState;
  busy?: boolean;
  onTakeOver: () => void;
  onEnd?: () => void;
}

export const LiveVoiceRemoteBar = memo(function LiveVoiceRemoteBar({
  remoteCall,
  busy = false,
  onTakeOver,
  onEnd,
}: LiveVoiceRemoteBarProps) {
  return (
    <section
      data-testid="live-voice-remote-bar"
      aria-label="Live Voice on another device"
      className="shrink-0 border-t border-[var(--border-subtle)] bg-[var(--surface-elevated)] md:border-t-0 md:bg-transparent"
    >
      <div className="mx-auto w-full max-w-[var(--column-max-width)] px-3 py-1.5 sm:px-4 md:pb-0.5 md:pt-1">
        <div className="flex items-center justify-between gap-2 md:rounded-2xl md:border md:border-[var(--border-strong)] md:bg-[var(--surface-elevated)] md:px-3.5 md:py-2">
          <span className="min-w-0 truncate text-xs text-[var(--text-secondary)]">
            On a call · {remoteCall.deviceId}
          </span>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              data-testid="live-voice-takeover"
              disabled={busy}
              onClick={onTakeOver}
              className="touch-target state-transition shrink-0 rounded-full bg-[var(--accent)] px-3 text-xs font-semibold text-[var(--accent-fg)] hover:opacity-90 disabled:opacity-50 md:pointer-fine:h-8 md:pointer-fine:min-h-8!"
            >
              Take over
            </button>
            {onEnd ? (
              <button
                type="button"
                data-testid="live-voice-remote-end"
                aria-label="End Live Voice"
                disabled={busy}
                onClick={onEnd}
                className="touch-target state-transition flex items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--surface-subtle)] text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--surface-canvas)] disabled:opacity-50 md:pointer-fine:h-8 md:pointer-fine:min-h-8! md:pointer-fine:w-8 md:pointer-fine:min-w-8!"
              >
                <LvCloseIcon size={16} />
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </section>
  );
});
