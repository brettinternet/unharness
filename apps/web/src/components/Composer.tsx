import type { BusyMode, ClientContext, CommandInfo, QuestionRequest } from "@unharness/protocol";
import {
  type ChangeEvent,
  type ClipboardEvent,
  type KeyboardEvent,
  type PointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { stopSessionWork } from "../lib/api";
import {
  type ComposerAttachment,
  extractFilesFromDataTransfer,
  hasFilesInDataTransfer,
  processAttachmentFiles,
  toProtocolAttachments,
  validateAttachmentsLimit,
} from "../lib/attachments";
import { sendOrQueueMessage } from "../lib/outbox";
import { savePersistedDraft } from "../lib/storage";
import { generateUuidV7 } from "../lib/uuidv7";
import { mergeTranscriptIntoDraft } from "../lib/voice";
import { type BackendState, useAppStore } from "../state/store";
import { AttachmentChips } from "./AttachmentChips";
import { CloseIcon } from "./Icons";
import { VoiceRecorder } from "./VoiceRecorder";

const LONG_PRESS_MS = 450;
const LONG_PRESS_MOVE_SLOP_PX = 12;
const EMPTY_ATTACHMENTS: readonly ComposerAttachment[] = [];

export interface ComposerProps {
  backend: BackendState;
  sessionId: string;
  isRunActive: boolean;
  replyTarget?: QuestionRequest | null;
  replyTargetSessionTitle?: string;
  onDismissReplyTarget?: () => void;
  onReplySent?: (questionId: string) => void;
  onUnauthorized?: () => void;
}

export function Composer({
  backend,
  sessionId,
  isRunActive,
  replyTarget = null,
  replyTargetSessionTitle,
  onDismissReplyTarget,
  onReplySent,
  onUnauthorized,
}: ComposerProps) {
  const footerRef = useRef<HTMLElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const dragDepthRef = useRef(0);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressOriginRef = useRef<{ x: number; y: number } | null>(null);
  const longPressFiredRef = useRef(false);
  const stopBusyRef = useRef(false);

  const [stopBusy, setStopBusy] = useState(false);
  const [longPressing, setLongPressing] = useState(false);
  const [dropActive, setDropActive] = useState(false);
  const [paletteDismissed, setPaletteDismissed] = useState(false);
  const [selectedCommandIdx, setSelectedCommandIdx] = useState(0);
  const [voiceActive, setVoiceActive] = useState(false);
  const [draftInput, setDraftInput] = useState<ClientContext["input"]>("text");

  const setComposerDraft = useAppStore((state) => state.setComposerDraft);
  const addComposerAttachments = useAppStore((state) => state.addComposerAttachments);
  const removeComposerAttachment = useAppStore((state) => state.removeComposerAttachment);
  const clearComposerAttachments = useAppStore((state) => state.clearComposerAttachments);
  const setComposerError = useAppStore((state) => state.setComposerError);

  const draft = backend.composerDrafts[sessionId] ?? "";
  const attachments = backend.composerAttachments[sessionId] ?? EMPTY_ATTACHMENTS;
  const composerError = backend.composerErrors[sessionId] ?? null;
  const hasContent = draft.trim().length > 0 || attachments.length > 0;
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

  // Reset palette, voice, input-source, and drop state when switching sessions.
  useEffect(() => {
    setPaletteDismissed(false);
    setSelectedCommandIdx(0);
    setVoiceActive(false);
    setDraftInput("text");
    dragDepthRef.current = 0;
    setDropActive(false);
  }, [sessionId]);

  const handleFiles = useCallback(
    async (files: File[]) => {
      if (!canSend || files.length === 0) return;
      const result = await processAttachmentFiles(files, backend.maxAttachmentBytes);
      if (result.accepted.length > 0) {
        addComposerAttachments(backend.backendId, sessionId, result.accepted);
      }
      if (result.rejected.length > 0) {
        setComposerError(
          backend.backendId,
          sessionId,
          result.rejected.map((r) => r.reason).join("; "),
        );
      } else if (result.accepted.length > 0) {
        setComposerError(backend.backendId, sessionId, null);
      }
    },
    [
      addComposerAttachments,
      backend.backendId,
      backend.maxAttachmentBytes,
      canSend,
      sessionId,
      setComposerError,
    ],
  );

  const handleFileInputChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const files = event.target.files ? Array.from(event.target.files) : [];
      event.target.value = "";
      if (files.length > 0) {
        void handleFiles(files);
      }
    },
    [handleFiles],
  );

  const handleRemoveAttachment = useCallback(
    (attachmentId: string) => {
      removeComposerAttachment(backend.backendId, sessionId, attachmentId);
      setComposerError(backend.backendId, sessionId, null);
    },
    [backend.backendId, removeComposerAttachment, sessionId, setComposerError],
  );

  const handlePaste = useCallback(
    (event: ClipboardEvent<HTMLTextAreaElement>) => {
      const files = extractFilesFromDataTransfer(event.clipboardData);
      if (files.length === 0) return;
      event.preventDefault();
      void handleFiles(files);
    },
    [handleFiles],
  );

  useEffect(() => {
    const footer = footerRef.current;
    if (!footer) return;

    const onDragEnter = (event: globalThis.DragEvent) => {
      if (!canSend || !hasFilesInDataTransfer(event.dataTransfer)) return;
      event.preventDefault();
      dragDepthRef.current += 1;
      setDropActive(true);
    };

    const onDragOver = (event: globalThis.DragEvent) => {
      if (!canSend || !hasFilesInDataTransfer(event.dataTransfer)) return;
      event.preventDefault();
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = "copy";
      }
    };

    const onDragLeave = (event: globalThis.DragEvent) => {
      if (!hasFilesInDataTransfer(event.dataTransfer)) return;
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) {
        setDropActive(false);
      }
    };

    const onDrop = (event: globalThis.DragEvent) => {
      dragDepthRef.current = 0;
      setDropActive(false);
      if (!canSend) return;
      const files = extractFilesFromDataTransfer(event.dataTransfer);
      if (files.length === 0) return;
      event.preventDefault();
      void handleFiles(files);
    };

    footer.addEventListener("dragenter", onDragEnter);
    footer.addEventListener("dragover", onDragOver);
    footer.addEventListener("dragleave", onDragLeave);
    footer.addEventListener("drop", onDrop);
    return () => {
      footer.removeEventListener("dragenter", onDragEnter);
      footer.removeEventListener("dragover", onDragOver);
      footer.removeEventListener("dragleave", onDragLeave);
      footer.removeEventListener("drop", onDrop);
    };
  }, [canSend, handleFiles]);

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
    (rawText: string, requestedMode?: BusyMode, includeAttachments = true) => {
      const text = rawText.trim();
      const outgoingAttachments = includeAttachments ? attachments : EMPTY_ATTACHMENTS;
      if ((text.length === 0 && outgoingAttachments.length === 0) || !canSend) return;

      if (outgoingAttachments.length > 0) {
        const overLimit = validateAttachmentsLimit(outgoingAttachments, backend.maxAttachmentBytes);
        if (overLimit.length > 0) {
          setComposerError(backend.backendId, sessionId, overLimit.map((r) => r.reason).join("; "));
          return;
        }
      }

      let mode: BusyMode | undefined;
      if (requestedMode === "follow_up") {
        mode = canFollowUp ? "follow_up" : undefined;
      } else if (requestedMode === "steer") {
        mode = canSteer ? "steer" : undefined;
      }

      const inputSource = draftInput;
      const protocolAttachments =
        outgoingAttachments.length > 0 ? toProtocolAttachments(outgoingAttachments) : undefined;

      setComposerDraft(backend.backendId, sessionId, "");
      void savePersistedDraft(backend.backendId, sessionId, "");
      if (includeAttachments && outgoingAttachments.length > 0) {
        clearComposerAttachments(backend.backendId, sessionId);
      }
      setComposerError(backend.backendId, sessionId, null);
      setDraftInput("text");
      setPaletteDismissed(false);
      setSelectedCommandIdx(0);

      if (replyTarget) {
        sendOrQueueMessage({
          backendId: backend.backendId,
          origin: backend.origin,
          sessionId: replyTarget.session_id,
          text,
          attachments: protocolAttachments,
          input: inputSource,
          replyTo: replyTarget.question_id,
          onUnauthorized,
        });
        onReplySent?.(replyTarget.question_id);
        return;
      }

      sendOrQueueMessage({
        backendId: backend.backendId,
        origin: backend.origin,
        sessionId,
        text,
        attachments: protocolAttachments,
        mode,
        input: inputSource,
        onUnauthorized,
      });
    },
    [
      attachments,
      backend.backendId,
      backend.maxAttachmentBytes,
      backend.origin,
      canFollowUp,
      canSend,
      canSteer,
      clearComposerAttachments,
      draftInput,
      onReplySent,
      onUnauthorized,
      replyTarget,
      sessionId,
      setComposerDraft,
      setComposerError,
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
      sendText(`/${cmd.name}`, undefined, false);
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
      if (hasContent) {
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
      if (hasContent) {
        sendText(draft, "steer");
      }
    }
  }

  function handleSendPointerDown(event: PointerEvent<HTMLButtonElement>) {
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
    if (hasContent) {
      sendText(draft, "steer");
    }
  }

  const showStop = !hasContent && isRunActive && canStop;

  return (
    <footer
      ref={footerRef}
      data-region="composer"
      data-drop-active={dropActive ? "true" : undefined}
      className={`composer-footer relative shrink-0 border-t bg-[var(--surface-canvas)] ${
        dropActive
          ? "border-[var(--accent)] bg-[var(--accent-subtle)]/40"
          : "border-[var(--border-subtle)]"
      }`}
    >
      <div className="relative mx-auto w-full max-w-[var(--column-max-width)] px-3 py-2.5 sm:px-4">
        <input
          ref={fileInputRef}
          type="file"
          multiple
          aria-hidden="true"
          tabIndex={-1}
          data-testid="attachment-file-input"
          className="hidden"
          onChange={handleFileInputChange}
        />
        <input
          ref={cameraInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          aria-hidden="true"
          tabIndex={-1}
          data-testid="attachment-camera-input"
          className="hidden"
          onChange={handleFileInputChange}
        />

        {composerError ? (
          <div
            role="alert"
            data-testid="attachment-error"
            className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-[var(--attention-border)] bg-[var(--attention-subtle)] px-3 py-1.5 text-[var(--text-xs)] text-[var(--attention-fg)]"
          >
            <span className="min-w-0 break-words">{composerError}</span>
            <button
              type="button"
              aria-label="Dismiss attachment error"
              onClick={() => setComposerError(backend.backendId, sessionId, null)}
              className="shrink-0 font-medium underline hover:opacity-80"
            >
              Dismiss
            </button>
          </div>
        ) : null}

        <AttachmentChips attachments={attachments} onRemove={handleRemoveAttachment} />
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

        {replyTarget ? (
          <div
            data-testid="composer-reply-bar"
            data-reply-to={replyTarget.question_id}
            className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-[var(--attention-border)] bg-[var(--attention-subtle)] px-3 py-1.5 text-[var(--text-xs)] text-[var(--attention-fg)]"
          >
            <span className="min-w-0 truncate">
              <span className="font-semibold">Answering:</span>{" "}
              {replyTargetSessionTitle ? `[${replyTargetSessionTitle}] ` : ""}
              {replyTarget.prompt}
            </span>
            <button
              type="button"
              data-testid="dismiss-reply-target"
              aria-label="Dismiss reply target"
              onClick={onDismissReplyTarget}
              className="state-transition flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[var(--attention-fg)] hover:bg-[var(--surface-canvas)]/50"
            >
              <CloseIcon />
            </button>
          </div>
        ) : null}

        <div className="flex items-end gap-2">
          {!voiceActive && canSend ? (
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                data-testid="attach-file-button"
                aria-label="Attach file"
                onClick={() => fileInputRef.current?.click()}
                className="touch-target state-transition flex w-11 items-center justify-center rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
              >
                <svg
                  viewBox="0 0 20 20"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  className="h-5 w-5"
                  aria-hidden="true"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M14.75 9.25 8.56 15.44a3.25 3.25 0 0 1-4.6-4.6l6.72-6.72a2.15 2.15 0 0 1 3.04 3.04l-6.5 6.5a1.05 1.05 0 0 1-1.48-1.48l5.8-5.8"
                  />
                </svg>
              </button>
              <button
                type="button"
                data-testid="attach-camera-button"
                aria-label="Take photo"
                onClick={() => cameraInputRef.current?.click()}
                className="touch-target state-transition flex w-11 items-center justify-center rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
              >
                <svg
                  viewBox="0 0 20 20"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  className="h-5 w-5"
                  aria-hidden="true"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M3.25 6.75A1.75 1.75 0 0 1 5 5h1.6l1.05-1.5h4.7L13.4 5H15a1.75 1.75 0 0 1 1.75 1.75v7.5A1.75 1.75 0 0 1 15 16H5a1.75 1.75 0 0 1-1.75-1.75v-7.5Z"
                  />
                  <circle cx="10" cy="10.5" r="2.6" />
                </svg>
              </button>
            </div>
          ) : null}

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
              onPaste={handlePaste}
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
              disabled={!hasContent || !canSend}
              aria-label="Send"
              title={
                isRunActive && canFollowUp && hasContent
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
