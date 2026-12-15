import type { BusyMode, ClientContext, CommandInfo } from "@unharness/protocol";
import {
  type KeyboardEvent,
  type PointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { stopSessionWork } from "../lib/api";
import { sendOrQueueMessage } from "../lib/outbox";
import { savePersistedDraft } from "../lib/storage";
import { generateUuidV7 } from "../lib/uuidv7";
import { mergeTranscriptIntoDraft } from "../lib/voice";
import { type BackendState, useAppStore } from "../state/store";
import { VoiceRecorder } from "./VoiceRecorder";

const LONG_PRESS_MS = 450;
const LONG_PRESS_MOVE_SLOP_PX = 12;

export interface ComposerProps {
  backend: BackendState;
  sessionId: string;
  isRunActive: boolean;
  onUnauthorized?: () => void;
}

export function Composer({ backend, sessionId, isRunActive, onUnauthorized }: ComposerProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressOriginRef = useRef<{ x: number; y: number } | null>(null);
  const longPressFiredRef = useRef(false);
  const stopBusyRef = useRef(false);

  const [stopBusy, setStopBusy] = useState(false);
  const [longPressing, setLongPressing] = useState(false);
  const [paletteDismissed, setPaletteDismissed] = useState(false);
  const [selectedCommandIdx, setSelectedCommandIdx] = useState(0);
  const [voiceActive, setVoiceActive] = useState(false);
  const [draftInput, setDraftInput] = useState<ClientContext["input"]>("text");

  const setComposerDraft = useAppStore((state) => state.setComposerDraft);

  const draft = backend.composerDrafts[sessionId] ?? "";
  const hasDraft = draft.trim().length > 0;
  const canSend = backend.scopes.includes("send");
  const canStop = canSend && backend.capabilities.stop === true;
  const canSteer = canSend && backend.capabilities.steer === true;
  const canFollowUp = canSend && backend.capabilities.follow_up === true;
  const canVoice = canSend && backend.capabilities.voice_stt === true;

  // Match `/...` prefix (no whitespace yet) against backend's `commands[]`.
  const matchingCommands = useMemo<CommandInfo[]>(() => {
    if (backend.commands.length === 0 || paletteDismissed) {
      return [];
    }
    if (!/^\/[^\s]*$/.test(draft)) {
      return [];
    }
    const prefix = draft.slice(1).toLowerCase();
    if (prefix.length === 0) {
      return backend.commands;
    }
    return backend.commands.filter((cmd) => cmd.name.toLowerCase().startsWith(prefix));
  }, [backend.commands, draft, paletteDismissed]);

  const paletteOpen = matchingCommands.length > 0;
  const activeCommandIdx = paletteOpen
    ? Math.min(selectedCommandIdx, matchingCommands.length - 1)
    : 0;

  // Auto-resize composer textarea without layout jump.
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [draft]);

  // Reset palette, voice, and input-source state when switching sessions.
  useEffect(() => {
    setPaletteDismissed(false);
    setSelectedCommandIdx(0);
    setVoiceActive(false);
    setDraftInput("text");
  }, [sessionId]);

  const cancelLongPress = useCallback(() => {
    if (longPressTimerRef.current !== null) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    longPressOriginRef.current = null;
    setLongPressing(false);
  }, []);

  useEffect(() => cancelLongPress, [cancelLongPress]);

  const updateDraft = useCallback(
    (nextValue: string) => {
      setComposerDraft(backend.backendId, sessionId, nextValue);
      void savePersistedDraft(backend.backendId, sessionId, nextValue);
      if (nextValue.trim().length === 0) {
        setDraftInput("text");
      }
      setPaletteDismissed(false);
      setSelectedCommandIdx(0);
    },
    [backend.backendId, sessionId, setComposerDraft],
  );

  const handleVoiceTranscript = useCallback(
    (transcript: string) => {
      const merged = mergeTranscriptIntoDraft(draft, transcript);
      setComposerDraft(backend.backendId, sessionId, merged);
      void savePersistedDraft(backend.backendId, sessionId, merged);
      setDraftInput("voice");
      setPaletteDismissed(false);
      setSelectedCommandIdx(0);
      requestAnimationFrame(() => textareaRef.current?.focus());
    },
    [backend.backendId, draft, sessionId, setComposerDraft],
  );

  const sendText = useCallback(
    (rawText: string, requestedMode?: BusyMode) => {
      const text = rawText.trim();
      if (text.length === 0 || !canSend) return;

      let mode: BusyMode | undefined;
      if (requestedMode === "follow_up") {
        mode = canFollowUp ? "follow_up" : undefined;
      } else if (requestedMode === "steer") {
        mode = canSteer ? "steer" : undefined;
      }

      const inputSource = draftInput;
      setComposerDraft(backend.backendId, sessionId, "");
      void savePersistedDraft(backend.backendId, sessionId, "");
      setDraftInput("text");
      setPaletteDismissed(false);
      setSelectedCommandIdx(0);

      sendOrQueueMessage({
        backendId: backend.backendId,
        origin: backend.origin,
        sessionId,
        text,
        mode,
        input: inputSource,
        onUnauthorized,
      });
    },
    [
      backend.backendId,
      backend.origin,
      canFollowUp,
      canSend,
      canSteer,
      draftInput,
      onUnauthorized,
      sessionId,
      setComposerDraft,
    ],
  );

  const handleStop = useCallback(() => {
    if (!isRunActive || !canStop || stopBusyRef.current) return;
    stopBusyRef.current = true;
    setStopBusy(true);
    void stopSessionWork(backend.origin, sessionId, {
      idempotency_key: generateUuidV7(),
    })
      .catch(() => {
        // Non-fatal: stream state stays authoritative.
      })
      .finally(() => {
        stopBusyRef.current = false;
        setStopBusy(false);
      });
  }, [backend.origin, canStop, isRunActive, sessionId]);

  // Global `Cmd+.` (and `Ctrl+.` on non-macOS) stops the active run (`docs/design.md` §5 & §11).
  // `Esc` intentionally NEVER stops a run.
  useEffect(() => {
    const onWindowKeyDown = (event: globalThis.KeyboardEvent) => {
      if (
        event.key === "." &&
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey
      ) {
        event.preventDefault();
        handleStop();
      }
    };
    window.addEventListener("keydown", onWindowKeyDown);
    return () => window.removeEventListener("keydown", onWindowKeyDown);
  }, [handleStop]);

  const selectCommand = useCallback(
    (cmd: CommandInfo, mode: "activate" | "complete" = "activate") => {
      if (mode === "complete" || cmd.args_hint) {
        const nextDraft = `/${cmd.name}${cmd.args_hint ? " " : ""}`;
        setComposerDraft(backend.backendId, sessionId, nextDraft);
        void savePersistedDraft(backend.backendId, sessionId, nextDraft);
        setPaletteDismissed(true);
        setSelectedCommandIdx(0);
        textareaRef.current?.focus();
        return;
      }
      sendText(`/${cmd.name}`);
      textareaRef.current?.focus();
    },
    [backend.backendId, sendText, sessionId, setComposerDraft],
  );

  function handleComposerKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing) return;

    if (event.key === "Escape") {
      if (paletteOpen) {
        event.preventDefault();
        event.stopPropagation();
        setPaletteDismissed(true);
      }
      // Esc only closes overlays; never stops a run.
      return;
    }

    if (paletteOpen) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setSelectedCommandIdx((idx) => (idx + 1) % matchingCommands.length);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setSelectedCommandIdx(
          (idx) => (idx - 1 + matchingCommands.length) % matchingCommands.length,
        );
        return;
      }
      if (event.key === "Tab") {
        const selected = matchingCommands[activeCommandIdx];
        if (selected) {
          event.preventDefault();
          selectCommand(selected, "complete");
        }
        return;
      }
      if (
        event.key === "Enter" &&
        !event.shiftKey &&
        !event.altKey &&
        !event.metaKey &&
        !event.ctrlKey
      ) {
        event.preventDefault();
        const trimmed = draft.trim();
        const exactMatch = matchingCommands.find(
          (cmd) => `/${cmd.name.toLowerCase()}` === trimmed.toLowerCase(),
        );
        if (exactMatch) {
          sendText(trimmed);
          return;
        }
        const selected = matchingCommands[activeCommandIdx];
        if (selected) {
          selectCommand(selected, "activate");
        }
        return;
      }
    }

    // Opt+Enter queues a follow-up.
    if (
      event.key === "Enter" &&
      event.altKey &&
      !event.shiftKey &&
      !event.metaKey &&
      !event.ctrlKey
    ) {
      event.preventDefault();
      if (hasDraft) {
        sendText(draft, "follow_up");
      }
      return;
    }

    // Enter sends (and steers while a run is active). Shift+Enter inserts a newline.
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.altKey &&
      !event.metaKey &&
      !event.ctrlKey
    ) {
      event.preventDefault();
      if (hasDraft) {
        sendText(draft, "steer");
      }
    }
  }

  function handleSendPointerDown(event: PointerEvent<HTMLButtonElement>) {
    if (!hasDraft || !canSend || !canFollowUp) return;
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
      sendText(draft, "follow_up");
    }, LONG_PRESS_MS);
  }

  function handleSendPointerMove(event: PointerEvent<HTMLButtonElement>) {
    const origin = longPressOriginRef.current;
    if (!origin) return;
    const dx = event.clientX - origin.x;
    const dy = event.clientY - origin.y;
    if (Math.hypot(dx, dy) > LONG_PRESS_MOVE_SLOP_PX) {
      cancelLongPress();
    }
  }

  function handleSendClick() {
    if (longPressFiredRef.current) {
      longPressFiredRef.current = false;
      return;
    }
    cancelLongPress();
    if (hasDraft) {
      sendText(draft, "steer");
    }
  }

  const showStop = !hasDraft && isRunActive && canStop;

  return (
    <footer
      data-region="composer"
      className="composer-footer relative shrink-0 border-t border-[var(--border-subtle)] bg-[var(--surface-canvas)]"
    >
      <div className="relative mx-auto w-full max-w-[var(--column-max-width)] px-3 py-2.5 sm:px-4">
        {paletteOpen ? (
          <div
            role="listbox"
            aria-label="Commands"
            data-testid="command-palette"
            className="absolute bottom-full left-3 right-3 z-20 mb-2 max-h-60 overflow-y-auto rounded-2xl border border-[var(--border-strong)] bg-[var(--surface-canvas)] p-1.5 shadow-lg sm:left-4 sm:right-4"
          >
            {matchingCommands.map((cmd, idx) => {
              const selected = idx === activeCommandIdx;
              return (
                <button
                  key={cmd.name}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  data-command={cmd.name}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => selectCommand(cmd, "activate")}
                  className={`touch-target state-transition flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left text-[var(--text-sm)] ${
                    selected
                      ? "bg-[var(--accent-subtle)] text-[var(--text-primary)]"
                      : "text-[var(--text-primary)] hover:bg-[var(--surface-subtle)]"
                  }`}
                >
                  <span className="flex min-w-0 items-baseline gap-1.5">
                    <span className="font-mono font-semibold text-[var(--accent)]">
                      /{cmd.name}
                    </span>
                    {cmd.args_hint ? (
                      <span className="truncate font-mono text-[var(--text-xs)] text-[var(--text-muted)]">
                        {cmd.args_hint}
                      </span>
                    ) : null}
                  </span>
                  <span className="truncate text-[var(--text-xs)] text-[var(--text-secondary)]">
                    {cmd.description}
                  </span>
                </button>
              );
            })}
          </div>
        ) : null}

        <div className="flex items-end gap-2">
          {!voiceActive ? (
            <textarea
              ref={textareaRef}
              id="composer-input"
              name="message"
              rows={1}
              aria-label="Message"
              aria-autocomplete={backend.commands.length > 0 ? "list" : undefined}
              placeholder="Message"
              value={draft}
              onChange={(event) => updateDraft(event.target.value)}
              onKeyDown={handleComposerKeyDown}
              className="min-h-[var(--touch-target-min)] max-h-40 flex-1 resize-none rounded-2xl border border-[var(--border-strong)] bg-[var(--surface-elevated)] px-3.5 py-2.5 text-[var(--text-base)] leading-[var(--leading-ui)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
            />
          ) : null}

          {canVoice ? (
            <VoiceRecorder
              key={sessionId}
              origin={backend.origin}
              disabled={!canSend}
              onTranscript={handleVoiceTranscript}
              onActiveChange={setVoiceActive}
              onUnauthorized={onUnauthorized}
            />
          ) : null}

          {voiceActive ? null : showStop ? (
            <button
              type="button"
              data-testid="composer-action-button"
              data-action="stop"
              disabled={stopBusy}
              aria-label="Stop"
              onClick={handleStop}
              className="touch-target state-transition shrink-0 rounded-2xl border border-[var(--attention-border)] bg-[var(--attention-subtle)] px-4 text-[var(--text-sm)] font-medium text-[var(--attention-fg)] hover:opacity-90 disabled:opacity-50"
            >
              Stop
            </button>
          ) : (
            <button
              type="button"
              data-testid="composer-action-button"
              data-action="send"
              disabled={!hasDraft || !canSend}
              aria-label="Send"
              title={
                isRunActive && canFollowUp && hasDraft
                  ? "Send (Enter) · Hold or Opt+Enter to queue"
                  : undefined
              }
              onClick={handleSendClick}
              onPointerDown={handleSendPointerDown}
              onPointerMove={handleSendPointerMove}
              onPointerUp={cancelLongPress}
              onPointerCancel={cancelLongPress}
              onPointerLeave={cancelLongPress}
              onContextMenu={(event) => {
                if (longPressTimerRef.current !== null || longPressing) {
                  event.preventDefault();
                }
              }}
              className={`touch-target state-transition shrink-0 select-none rounded-2xl bg-[var(--accent)] px-4 text-[var(--text-sm)] font-medium text-[var(--accent-fg)] hover:bg-[var(--accent-hover)] disabled:opacity-40 ${
                longPressing ? "scale-95 opacity-90" : ""
              }`}
            >
              Send
            </button>
          )}
        </div>
      </div>
    </footer>
  );
}
