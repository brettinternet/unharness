import type { MessageSpeechCommand, MessageSpeechPhase } from "../lib/voice-tts";
import { PauseIcon, PlayIcon, StopSquareIcon, VolumeIcon } from "./Icons";

const MAIN_LABEL: Record<Exclude<MessageSpeechPhase, "idle">, string> = {
  loading: "Cancel read aloud",
  playing: "Pause reading aloud",
  paused: "Resume reading aloud",
};

/** Active Read Aloud pill: pause/resume, speed, and stop. Loaded on first tap with the player. */
export function SpeechActiveControls({
  phase,
  rate,
  buttonClassName,
  onCommand,
}: {
  phase: Exclude<MessageSpeechPhase, "idle">;
  rate: number;
  buttonClassName: string;
  onCommand: (command: MessageSpeechCommand) => void;
}) {
  const rateLabel = `${rate}\u00d7`;
  return (
    <span
      data-testid="message-speech-controls"
      className="inline-flex items-center rounded-xl bg-[var(--surface-subtle)] text-[var(--text-primary)]"
    >
      <button
        type="button"
        data-testid="message-speech-button"
        data-speech-state={phase}
        aria-label={MAIN_LABEL[phase]}
        aria-busy={phase === "loading" ? "true" : undefined}
        title={MAIN_LABEL[phase]}
        onClick={() => onCommand("toggle")}
        className={buttonClassName}
      >
        {phase === "playing" ? (
          <PauseIcon size={14} />
        ) : phase === "paused" ? (
          <PlayIcon size={14} />
        ) : (
          <VolumeIcon size={14} className="animate-pulse" />
        )}
      </button>
      <button
        type="button"
        data-testid="message-speech-rate"
        aria-label={`Playback speed ${rateLabel}`}
        title="Playback speed"
        onClick={() => onCommand("rate")}
        className={`${buttonClassName} px-1 text-xs font-medium tabular-nums`}
      >
        {rateLabel}
      </button>
      {phase === "loading" ? null : (
        <button
          type="button"
          data-testid="message-speech-stop"
          aria-label="Stop reading aloud"
          title="Stop reading aloud"
          onClick={() => onCommand("stop")}
          className={buttonClassName}
        >
          <StopSquareIcon size={14} />
        </button>
      )}
    </span>
  );
}
