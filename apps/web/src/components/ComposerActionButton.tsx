import { type PointerEvent, type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { formatAltShortcut } from "../lib/a11y";
import { ArrowUpIcon, StopSquareIcon, WaveformIcon } from "./Icons";

const LONG_PRESS_MS = 450;
const LONG_PRESS_MOVE_SLOP_PX = 12;

export interface ComposerActionButtonProps {
  showStop: boolean;
  showLiveVoice?: boolean;
  isStagingForLiveVoice?: boolean;
  stopBusy: boolean;
  canSend: boolean;
  canFollowUp: boolean;
  hasContent: boolean;
  isRunActive: boolean;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  onSend: (mode: "steer" | "follow_up") => void;
  onStop: () => void;
  onStartLiveVoice?: () => void;
}

export function ComposerActionButton({
  showStop,
  showLiveVoice = false,
  isStagingForLiveVoice = false,
  stopBusy,
  canSend,
  canFollowUp,
  hasContent,
  isRunActive,
  textareaRef,
  onSend,
  onStop,
  onStartLiveVoice,
}: ComposerActionButtonProps) {
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressOriginRef = useRef<{ x: number; y: number } | null>(null);
  const longPressFiredRef = useRef(false);
  const keepFocusOnSendRef = useRef(false);
  const [longPressing, setLongPressing] = useState(false);

  const cancelLongPress = useCallback(() => {
    if (longPressTimerRef.current !== null) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    longPressOriginRef.current = null;
    setLongPressing(false);
  }, []);

  useEffect(() => cancelLongPress, [cancelLongPress]);

  if (showStop) {
    return (
      <button
        type="button"
        data-testid="composer-action-button"
        data-action="stop"
        disabled={stopBusy}
        aria-label="Stop"
        onClick={onStop}
        className="touch-target state-transition flex shrink-0 items-center justify-center rounded-full border border-[var(--attention-border)] bg-[var(--attention-subtle)] text-[var(--attention-fg)] hover:opacity-90 disabled:opacity-50"
      >
        <StopSquareIcon size={20} />
      </button>
    );
  }

  if (showLiveVoice && onStartLiveVoice) {
    return (
      <button
        type="button"
        data-testid="composer-action-button"
        data-action="live-voice"
        aria-label="Start Live Voice"
        onClick={onStartLiveVoice}
        className="touch-target state-transition flex shrink-0 items-center justify-center rounded-full bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)] hover:opacity-90"
      >
        <WaveformIcon size={20} />
      </button>
    );
  }

  function handlePointerDown(event: PointerEvent<HTMLButtonElement>) {
    keepFocusOnSendRef.current = document.activeElement === textareaRef.current;
    if (!hasContent || !canSend || !canFollowUp) return;
    if (event.button !== 0 && event.pointerType === "mouse") return;

    longPressFiredRef.current = false;
    longPressOriginRef.current = { x: event.clientX, y: event.clientY };
    setLongPressing(true);

    longPressTimerRef.current = setTimeout(() => {
      longPressTimerRef.current = null;
      longPressOriginRef.current = null;
      longPressFiredRef.current = true;
      setLongPressing(false);
      try {
        navigator.vibrate?.(10);
      } catch {
        // Ignore vibrate errors.
      }
      onSend("follow_up");
      if (keepFocusOnSendRef.current) {
        textareaRef.current?.focus({ preventScroll: true });
      }
    }, LONG_PRESS_MS);
  }

  function handlePointerMove(event: PointerEvent<HTMLButtonElement>) {
    const origin = longPressOriginRef.current;
    if (!origin) return;
    if (Math.hypot(event.clientX - origin.x, event.clientY - origin.y) > LONG_PRESS_MOVE_SLOP_PX) {
      cancelLongPress();
    }
  }

  function handleClick() {
    if (longPressFiredRef.current) {
      longPressFiredRef.current = false;
      return;
    }
    cancelLongPress();
    if (hasContent) {
      const shouldKeepFocus =
        keepFocusOnSendRef.current || document.activeElement === textareaRef.current;
      onSend("steer");
      if (shouldKeepFocus) {
        textareaRef.current?.focus({ preventScroll: true });
      }
    }
    keepFocusOnSendRef.current = false;
  }

  return (
    <button
      type="button"
      data-testid="composer-action-button"
      data-action={isStagingForLiveVoice ? "stage-live-voice" : "send"}
      disabled={!canSend}
      aria-label={isStagingForLiveVoice ? "Stage for Live Voice" : "Send"}
      title={
        isStagingForLiveVoice
          ? "Stage note for Live Voice"
          : isRunActive && canFollowUp
            ? `Send (Enter) · Hold or ${formatAltShortcut("Enter")} to queue`
            : undefined
      }
      onMouseDown={(event) => event.preventDefault()}
      onClick={handleClick}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={cancelLongPress}
      onPointerCancel={cancelLongPress}
      onPointerLeave={cancelLongPress}
      onContextMenu={(event) => {
        if (longPressTimerRef.current !== null || longPressing) {
          event.preventDefault();
        }
      }}
      className={`touch-target state-transition flex shrink-0 select-none items-center justify-center rounded-full bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)] hover:opacity-90 disabled:opacity-40 ${
        longPressing ? "scale-95 opacity-90" : ""
      }`}
    >
      <ArrowUpIcon size={20} />
    </button>
  );
}
