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
import { createSwipeHandlers } from "../lib/gestures";
import { sendOrQueueMessage } from "../lib/outbox";
import { savePersistedDraft } from "../lib/storage";
import { generateUuidV7 } from "../lib/uuidv7";
import { mergeTranscriptIntoDraft } from "../lib/voice";
import { type BackendState, useAppStore } from "../state/store";
import { AttachmentChips } from "./AttachmentChips";
import {
  ArrowUpIcon,
  CameraIcon,
  CloseIcon,
  PaperclipIcon,
  PlusIcon,
  SlashIcon,
  StopSquareIcon,
} from "./Icons";
import { VoiceRecorder } from "./VoiceRecorder";

const LONG_PRESS_MS = 450;
const LONG_PRESS_MOVE_SLOP_PX = 12;
const EMPTY_ATTACHMENTS: readonly ComposerAttachment[] = [];
const CLEAR_COMMAND: CommandInfo = {
  name: "clear",
  description: "Clear screen (keeps history)",
};

export interface ComposerProps {
  backend: BackendState;
  sessionId: string;
  isRunActive: boolean;
  replyTarget?: QuestionRequest | null;
  replyTargetSessionTitle?: string;
  onClearScreen?: () => void;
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
  onClearScreen,
  onDismissReplyTarget,
  onReplySent,
  onUnauthorized,
}: ComposerProps) {
  const footerRef = useRef<HTMLElement | null>(null);
  const menuWrapRef = useRef<HTMLDivElement | null>(null);
  const plusButtonRef = useRef<HTMLButtonElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const dragDepthRef = useRef(0);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressOriginRef = useRef<{ x: number; y: number } | null>(null);
  const longPressFiredRef = useRef(false);
  const keepFocusOnSendRef = useRef(false);
  const stopBusyRef = useRef(false);

  const [stopBusy, setStopBusy] = useState(false);
  const [longPressing, setLongPressing] = useState(false);
  const [dropActive, setDropActive] = useState(false);
  const [paletteDismissed, setPaletteDismissed] = useState(false);
  const [selectedCommandIdx, setSelectedCommandIdx] = useState(0);
  const [voiceActive, setVoiceActive] = useState(false);
  const [draftInput, setDraftInput] = useState<ClientContext["input"]>("text");
  const [focused, setFocused] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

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

  const allCommands = useMemo<CommandInfo[]>(() => {
    if (!onClearScreen) return backend.commands;
    if (backend.commands.some((cmd) => cmd.name.toLowerCase() === "clear")) {
      return backend.commands;
    }
    return [...backend.commands, CLEAR_COMMAND];
  }, [backend.commands, onClearScreen]);

  // Match `/...` prefix (no whitespace yet) against backend + local commands.
  const matchingCommands = useMemo<CommandInfo[]>(() => {
    if (allCommands.length === 0 || paletteDismissed) {
      return [];
    }
    if (!/^\/[^\s]*$/.test(draft)) {
      return [];
    }
    const prefix = draft.slice(1).toLowerCase();
    if (prefix.length === 0) {
      return allCommands;
    }
    return allCommands.filter((cmd) => cmd.name.toLowerCase().startsWith(prefix));
  }, [allCommands, draft, paletteDismissed]);

  const paletteOpen = matchingCommands.length > 0;
  const activeCommandIdx = paletteOpen
    ? Math.min(selectedCommandIdx, matchingCommands.length - 1)
    : 0;

  // Auto-resize composer textarea without layout jump.
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 192)}px`;
  }, [draft]);

  // Reset palette, voice, input-source, and drop state when switching sessions.
  useEffect(() => {
    setPaletteDismissed(false);
    setSelectedCommandIdx(0);
    setVoiceActive(false);
    setDraftInput("text");
    setMenuOpen(false);
    dragDepthRef.current = 0;
    setDropActive(false);
  }, [sessionId]);

  // `+` menu: Esc and outside press close it (Esc never stops a run); focus lands on the first item.
  useEffect(() => {
    if (!menuOpen) return;
    menuWrapRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setMenuOpen(false);
        plusButtonRef.current?.focus();
      }
    };
    const onPointerDown = (event: globalThis.PointerEvent) => {
      if (!menuWrapRef.current?.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [menuOpen]);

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
      const latestDraft =
        useAppStore.getState().backends[backend.backendId]?.composerDrafts[sessionId] ?? "";
      const merged = mergeTranscriptIntoDraft(latestDraft, transcript);
      setComposerDraft(backend.backendId, sessionId, merged);
      void savePersistedDraft(backend.backendId, sessionId, merged);
      setDraftInput("voice");
      setPaletteDismissed(false);
      setSelectedCommandIdx(0);
      requestAnimationFrame(() => textareaRef.current?.focus());
    },
    [backend.backendId, sessionId, setComposerDraft],
  );

  const sendText = useCallback(
    (rawText: string, requestedMode?: BusyMode, includeAttachments = true) => {
      const text = rawText.trim();
      const outgoingAttachments = includeAttachments ? attachments : EMPTY_ATTACHMENTS;
      if (text.length === 0 && outgoingAttachments.length === 0) return;

      // Client-local `/clear` folds visible history without hitting the server or resetting LLM context.
      if (text.toLowerCase() === "/clear" && outgoingAttachments.length === 0 && onClearScreen) {
        setComposerDraft(backend.backendId, sessionId, "");
        void savePersistedDraft(backend.backendId, sessionId, "");
        setComposerError(backend.backendId, sessionId, null);
        setDraftInput("text");
        setPaletteDismissed(false);
        setSelectedCommandIdx(0);
        onClearScreen();
        return;
      }

      if (!canSend) return;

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
      onClearScreen,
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
      sendText(draft, "follow_up");
      if (keepFocusOnSendRef.current) {
        textareaRef.current?.focus({ preventScroll: true });
      }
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
      const shouldKeepFocus =
        keepFocusOnSendRef.current || document.activeElement === textareaRef.current;
      sendText(draft, "steer");
      if (shouldKeepFocus) {
        textareaRef.current?.focus({ preventScroll: true });
      }
    }
    keepFocusOnSendRef.current = false;
  }

  const composerSwipe = useMemo(
    () =>
      createSwipeHandlers({
        minDistance: 36,
        onSwipeDown: () => textareaRef.current?.blur(),
      }),
    [],
  );

  const showStop = !hasContent && isRunActive && canStop;
  const showAction = hasContent || showStop;
  // Mobile idle pill collapses to one row; desktop (md:) is always the expanded card.
  const expanded = focused || hasContent || isRunActive || voiceActive || menuOpen || showStop;

  const plusCls = expanded ? "col-start-1 row-start-2" : "col-start-1 row-start-1 md:row-start-2";
  const inputCls = expanded
    ? "col-span-2 col-start-1 row-start-1"
    : "col-start-2 row-start-1 md:col-span-2 md:col-start-1";
  const actionsCls = voiceActive
    ? "col-span-full col-start-1 row-start-1"
    : expanded
      ? "col-start-2 row-start-2 justify-self-end"
      : "col-start-3 row-start-1 md:col-start-2 md:row-start-2 md:justify-self-end";
  const gridCls =
    expanded || voiceActive
      ? "grid-cols-[auto_1fr]"
      : "grid-cols-[auto_1fr_auto] md:grid-cols-[auto_1fr]";

  const menuItemCls =
    "touch-target state-transition flex w-full items-center gap-3 rounded-xl px-3 text-left text-sm text-[var(--text-primary)] hover:bg-[var(--surface-subtle)] focus-visible:bg-[var(--surface-subtle)]";

  return (
    <footer
      ref={footerRef}
      data-region="composer"
      data-drop-active={dropActive ? "true" : undefined}
      {...composerSwipe}
      className="composer-footer relative shrink-0 bg-[var(--surface-canvas)]"
    >
      <div className="composer-inner relative mx-auto w-full max-w-[var(--column-max-width)] px-3 pb-3 pt-1.5 sm:px-4">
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
            className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-[var(--attention-border)] bg-[var(--attention-subtle)] px-3 py-1.5 text-xs text-[var(--attention-fg)]"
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
                  className={`touch-target state-transition flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left text-sm ${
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
                      <span className="truncate font-mono text-xs text-[var(--text-muted)]">
                        {cmd.args_hint}
                      </span>
                    ) : null}
                  </span>
                  <span className="truncate text-xs text-[var(--text-secondary)]">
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
            className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-[var(--attention-border)] bg-[var(--attention-subtle)] py-1 pl-3 pr-1 text-xs text-[var(--attention-fg)]"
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
              className="touch-target state-transition flex shrink-0 items-center justify-center rounded-lg text-[var(--attention-fg)] hover:bg-[var(--surface-canvas)]/50"
            >
              <CloseIcon />
            </button>
          </div>
        ) : null}

        <div
          data-testid="composer-card"
          data-expanded={expanded ? "true" : "false"}
          className={`state-transition rounded-[1.625rem] border border-[var(--border-strong)] bg-[var(--surface-composer)] px-2 py-1.5 [box-shadow:var(--shadow-composer)] focus-within:border-[var(--border-composer-focus)] ${
            dropActive ? "ring-2 ring-[var(--accent)]" : ""
          }`}
        >
          <div className="px-1 empty:hidden">
            <AttachmentChips attachments={attachments} onRemove={handleRemoveAttachment} />
          </div>

          <div className={`grid items-end gap-x-1 ${gridCls}`}>
            {canSend ? (
              <div
                ref={menuWrapRef}
                className={`relative ${voiceActive ? "hidden" : ""} ${plusCls}`}
              >
                <button
                  ref={plusButtonRef}
                  type="button"
                  data-testid="composer-plus-button"
                  aria-label="Add"
                  aria-haspopup="menu"
                  aria-expanded={menuOpen}
                  onClick={() => setMenuOpen((open) => !open)}
                  className="touch-target state-transition flex items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
                >
                  <PlusIcon size={22} />
                </button>
                {menuOpen ? (
                  <div
                    role="menu"
                    aria-label="Add to message"
                    data-testid="composer-plus-menu"
                    className="absolute bottom-full left-0 z-30 mb-2 w-60 rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-composer)] p-1.5 [box-shadow:var(--shadow-float)]"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      data-testid="attach-camera-button"
                      onClick={() => {
                        setMenuOpen(false);
                        cameraInputRef.current?.click();
                      }}
                      className={menuItemCls}
                    >
                      <CameraIcon size={20} />
                      Take photo
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      data-testid="attach-file-button"
                      onClick={() => {
                        setMenuOpen(false);
                        fileInputRef.current?.click();
                      }}
                      className={menuItemCls}
                    >
                      <PaperclipIcon size={20} />
                      Attach file or photo
                    </button>
                    {allCommands.length > 0 ? (
                      <button
                        type="button"
                        role="menuitem"
                        data-testid="attach-commands-button"
                        onClick={() => {
                          setMenuOpen(false);
                          updateDraft(`${draft}/`);
                          textareaRef.current?.focus();
                        }}
                        className={menuItemCls}
                      >
                        <SlashIcon size={20} />
                        Commands
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : null}

            <textarea
              ref={textareaRef}
              id="composer-input"
              name="message"
              rows={1}
              aria-label="Message"
              aria-autocomplete={allCommands.length > 0 ? "list" : undefined}
              placeholder="Message"
              value={draft}
              onChange={(event) => updateDraft(event.target.value)}
              onKeyDown={handleComposerKeyDown}
              onPaste={handlePaste}
              onFocus={() => setFocused(true)}
              onBlur={() => setFocused(false)}
              className={`min-h-[var(--touch-target-min)] max-h-48 w-full resize-none bg-transparent px-2.5 py-2.5 text-base leading-[var(--leading-ui)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus-visible:outline-none ${
                voiceActive ? "hidden" : inputCls
              }`}
            />

            <div className={`flex items-center gap-1 ${actionsCls}`}>
              {canVoice ? (
                <VoiceRecorder
                  key={`${backend.backendId}:${sessionId}`}
                  backendId={backend.backendId}
                  sessionId={sessionId}
                  origin={backend.origin}
                  disabled={!canSend}
                  onTranscript={handleVoiceTranscript}
                  onActiveChange={setVoiceActive}
                  onUnauthorized={onUnauthorized}
                />
              ) : null}

              {voiceActive || !showAction ? null : showStop ? (
                <button
                  type="button"
                  data-testid="composer-action-button"
                  data-action="stop"
                  disabled={stopBusy}
                  aria-label="Stop"
                  onClick={handleStop}
                  className="touch-target state-transition flex shrink-0 items-center justify-center rounded-full border border-[var(--attention-border)] bg-[var(--attention-subtle)] text-[var(--attention-fg)] hover:opacity-90 disabled:opacity-50"
                >
                  <StopSquareIcon size={20} />
                </button>
              ) : (
                <button
                  type="button"
                  data-testid="composer-action-button"
                  data-action="send"
                  disabled={!canSend}
                  aria-label="Send"
                  title={
                    isRunActive && canFollowUp
                      ? "Send (Enter) · Hold or Opt+Enter to queue"
                      : undefined
                  }
                  onMouseDown={(event) => event.preventDefault()}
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
                  className={`touch-target state-transition flex shrink-0 select-none items-center justify-center rounded-full bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)] hover:opacity-90 disabled:opacity-40 ${
                    longPressing ? "scale-95 opacity-90" : ""
                  }`}
                >
                  <ArrowUpIcon size={20} />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </footer>
  );
}
