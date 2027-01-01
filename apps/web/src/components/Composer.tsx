import {
  type Attachment,
  type BusyMode,
  type ClientContext,
  type CommandInfo,
  generateUuidV7,
  type LiveComposerPresence,
  type QuestionRequest,
  type SessionOption,
  type SessionOptionValue,
} from "@unharness/protocol";
import {
  type ChangeEvent,
  type ClipboardEvent,
  type KeyboardEvent,
  lazy,
  type RefObject,
  Suspense,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { isPrimaryShortcutModifier } from "../lib/a11y";
import { UspApiError } from "../lib/api-error";
import {
  type ComposerAttachment,
  enqueueAttachmentWork,
  extractFilesFromDataTransfer,
  toProtocolAttachments,
  validateAttachmentsLimit,
  validateAttachmentsType,
} from "../lib/attachment-helpers";
import { isLocalDraftSessionId } from "../lib/draft-sessions";
import { createSwipeHandlers } from "../lib/gestures";
import { computeLiveComposerPresence } from "../lib/live-composer-presence";
import { summarizeMarkdownPrompt } from "../lib/markdown";
import { useAnimatedPresence } from "../lib/motion";
import type { RecoveredQueuedMessage } from "../lib/queued-followups";
import { resolveSessionCapabilities, resolveSessionCommands } from "../lib/session-capabilities";
import { formatOptionsButtonSummary } from "../lib/session-options";
import { savePersistedDraft } from "../lib/storage";
import { useComposerFeatures } from "../lib/useComposerFeatures";
import { mergeTranscriptIntoDraft } from "../lib/voice-draft";
import { type BackendState, useAppStore } from "../state/store";
import { ComposerActionButton } from "./ComposerActionButton";
import type { DraftSessionSetup } from "./DraftSessionBar";
import { ChevronDownIcon, CloseIcon, MicIcon, PlusIcon, SlidersIcon } from "./Icons";

type SlashAutocompleteModule = typeof import("./ComposerCommandPalette");

const DraftSessionBar = lazy(() =>
  import("./DraftSessionBar").then((m) => ({ default: m.DraftSessionBar })),
);

const AttachmentChips = lazy(() =>
  import("./AttachmentChips").then((m) => ({ default: m.AttachmentChips })),
);
const FoldedPasteChips = lazy(() =>
  import("./FoldedPasteChips").then((m) => ({ default: m.FoldedPasteChips })),
);
const ComposerHistorySearch = lazy(() =>
  import("./ComposerHistorySearch").then((m) => ({ default: m.ComposerHistorySearch })),
);
const ComposerQuoteLayer = lazy(() =>
  import("./ComposerQuoteLayer").then((m) => ({ default: m.ComposerQuoteLayer })),
);
const VoiceRecorder = lazy(() =>
  import("./VoiceRecorder").then((m) => ({ default: m.VoiceRecorder })),
);
const SessionOptionsPicker = lazy(() =>
  import("./SessionOptionsPicker").then((m) => ({ default: m.SessionOptionsPicker })),
);
const ComposerPlusMenu = lazy(() =>
  import("./ComposerPlusMenu").then((m) => ({ default: m.ComposerPlusMenu })),
);

const preventBlur = (event: { preventDefault(): void }) => {
  event.preventDefault();
};

// A tap's mousedown blurs the composer before its click, so a reflow then would move the target.
let pressing = false;
let afterClick: (() => void) | null = null;
if (typeof document !== "undefined") {
  const release = () => {
    pressing = false;
    if (afterClick) setTimeout(afterClick);
    afterClick = null;
  };
  // Only the primary button clicks. Any other way a press ends (drag, menu, key) also releases.
  document.addEventListener("mousedown", (event) => (pressing = event.button === 0), true);
  for (const type of ["mouseup", "dragstart", "contextmenu", "keydown"]) {
    document.addEventListener(type, release, true);
  }
  document.addEventListener("mousemove", (event) => event.buttons === 0 && release(), true);
  window.addEventListener("blur", release);
}

/** Run now, or after the click of the press that is under way. */
function afterPress(run: () => void): void {
  if (pressing) afterClick = run;
  else run();
}

const EMPTY_ATTACHMENTS: readonly ComposerAttachment[] = [];
const EMPTY_OPTIONS: readonly SessionOption[] = [];
const CLEAR_COMMAND: CommandInfo = {
  name: "clear",
  description: "Clear screen (keeps history)",
};

import type { PulledComposerDraft } from "./LiveVoiceController";

export interface ComposerLiveHandle {
  consumeDraftForLiveVoice: () => PulledComposerDraft | null;
}

export interface ComposerProps {
  backend: BackendState;
  sessionId: string;
  isRunActive: boolean;
  hiddenOnMobile?: boolean;
  replyTarget?: QuestionRequest | null;
  replyTargetSessionTitle?: string;
  draftSetup?: DraftSessionSetup | null;
  optionsOpen?: boolean;
  onOptionsOpenChange?: (open: boolean) => void;
  onChangeSessionOption?: (optionId: string, value: SessionOptionValue) => void;
  canLiveVoice?: boolean;
  liveVoiceActive?: boolean;
  remoteLiveCall?: boolean;
  liveContextStagingEnabled?: boolean;
  composerLiveRef?: RefObject<ComposerLiveHandle | null>;
  onStartLiveVoice?: () => void;
  onStageLiveContext?: (input: { text?: string; attachments?: Attachment[] }) => Promise<boolean>;
  onLiveComposerPresenceChange?: (presence: LiveComposerPresence) => void;
  onFocus?: () => void;
  onClearScreen?: () => void;
  onDismissReplyTarget?: () => void;
  onMessageSent?: () => void;
  onReplySent?: (questionId: string) => void;
  onEnsureSession?: () => Promise<string | null>;
  onUnauthorized?: () => void;
}

export function Composer({
  backend,
  sessionId,
  isRunActive,
  hiddenOnMobile = false,
  replyTarget = null,
  replyTargetSessionTitle,
  draftSetup = null,
  optionsOpen: controlledOptionsOpen,
  onOptionsOpenChange,
  onChangeSessionOption,
  canLiveVoice = false,
  liveVoiceActive = false,
  remoteLiveCall = false,
  liveContextStagingEnabled = false,
  composerLiveRef,
  onStartLiveVoice,
  onStageLiveContext,
  onLiveComposerPresenceChange,
  onFocus,
  onClearScreen,
  onDismissReplyTarget,
  onMessageSent,
  onReplySent,
  onEnsureSession,
  onUnauthorized,
}: ComposerProps) {
  const footerRef = useRef<HTMLElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const optionsButtonRef = useRef<HTMLButtonElement | null>(null);
  const plusMenuWrapRef = useRef<HTMLDivElement | null>(null);
  const plusButtonRef = useRef<HTMLButtonElement | null>(null);
  const plusMenuOpenedByKeyboardRef = useRef(false);
  const stopBusyRef = useRef(false);
  const ensuringSessionRef = useRef(false);

  const [stopBusy, setStopBusy] = useState(false);
  const [paletteDismissed, setPaletteDismissed] = useState(false);
  const [selectedCommandIdx, setSelectedCommandIdx] = useState(0);
  const [slashMod, setSlashMod] = useState<SlashAutocompleteModule | null>(null);
  const [voiceActive, setVoiceActive] = useState(false);
  const [draftInput, setDraftInput] = useState<ClientContext["input"]>("text");
  const [focused, setFocused] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [localOptionsOpen, setLocalOptionsOpen] = useState(false);
  const optionsOpen = controlledOptionsOpen ?? localOptionsOpen;
  const setOptionsOpen = useCallback(
    (next: boolean) => {
      if (onOptionsOpenChange) {
        onOptionsOpenChange(next);
      } else {
        setLocalOptionsOpen(next);
      }
    },
    [onOptionsOpenChange],
  );
  const [recoveredQueuedBySession, setRecoveredQueuedBySession] = useState<
    Record<string, RecoveredQueuedMessage[]>
  >({});

  const setComposerDraft = useAppStore((state) => state.setComposerDraft);
  const addComposerAttachments = useAppStore((state) => state.addComposerAttachments);
  const removeComposerAttachment = useAppStore((state) => state.removeComposerAttachment);
  const clearComposerAttachments = useAppStore((state) => state.clearComposerAttachments);
  const setComposerError = useAppStore((state) => state.setComposerError);

  const activeSession = backend.sessions[sessionId];
  const activeThread = backend.threads[sessionId];
  const sessionCaps = useMemo(
    () => resolveSessionCapabilities(backend.capabilities, backend.defaultBusyMode, activeSession),
    [activeSession, backend.capabilities, backend.defaultBusyMode],
  );
  const sessionCommands = useMemo(
    () => resolveSessionCommands(backend.commands, activeSession),
    [activeSession, backend.commands],
  );
  const sessionOptions =
    sessionCaps.sessionOptions || isLocalDraftSessionId(sessionId)
      ? (activeThread?.options ?? EMPTY_OPTIONS)
      : EMPTY_OPTIONS;
  const hasSessionOptions = sessionOptions.length > 0;
  const menuPresence = useAnimatedPresence(menuOpen);
  const optionsPresence = useAnimatedPresence(
    optionsOpen && hasSessionOptions && Boolean(onChangeSessionOption),
  );
  const optionsSummary = useMemo(
    () => (hasSessionOptions ? formatOptionsButtonSummary(sessionOptions) : ""),
    [hasSessionOptions, sessionOptions],
  );

  const draft = backend.composerDrafts[sessionId] ?? "";
  const attachments = backend.composerAttachments[sessionId] ?? EMPTY_ATTACHMENTS;
  const composerError = backend.composerErrors[sessionId] ?? null;
  const hasContent = draft.trim().length > 0 || attachments.length > 0;
  const canSend = backend.scopes.includes("send");
  const canStop = canSend && sessionCaps.stop;
  const canSteer = canSend && sessionCaps.steer;
  const canFollowUp = canSend && sessionCaps.followUp;
  const canVoice = canSend && sessionCaps.voiceStt !== null;

  const applyDraft = useCallback(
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

  const allCommands = useMemo<CommandInfo[]>(() => {
    if (!onClearScreen) return [...sessionCommands];
    if (sessionCommands.some((cmd) => cmd.name.toLowerCase() === "clear")) {
      return [...sessionCommands];
    }
    return [...sessionCommands, CLEAR_COMMAND];
  }, [onClearScreen, sessionCommands]);

  useEffect(() => {
    if (slashMod || allCommands.length === 0 || !draft.startsWith("/")) return;
    let active = true;
    void import("./ComposerCommandPalette").then((mod) => {
      if (active) setSlashMod(mod);
    });
    return () => {
      active = false;
    };
  }, [allCommands.length, draft, slashMod]);

  const autocompleteState = useMemo(() => {
    if (!slashMod || allCommands.length === 0 || paletteDismissed) return null;
    return slashMod.resolveSlashAutocomplete(draft, allCommands);
  }, [allCommands, draft, paletteDismissed, slashMod]);

  const paletteOpen = Boolean(autocompleteState?.items.length);
  const activeCommandIdx =
    paletteOpen && autocompleteState
      ? Math.min(selectedCommandIdx, autocompleteState.items.length - 1)
      : 0;

  const features = useComposerFeatures({
    backendId: backend.backendId,
    sessionId,
    draft,
    textareaRef,
    paletteOpen,
    applyDraft,
    onDismissPalette: () => setPaletteDismissed(true),
  });

  const updateDraft = useCallback(
    (nextValue: string) => {
      features.resetHistoryNavigation();
      features.disarmQuote();
      applyDraft(nextValue);
    },
    [applyDraft, features.disarmQuote, features.resetHistoryNavigation],
  );

  // Auto-resize composer textarea synchronously before paint without collapsing
  // the surrounding layout (which would otherwise clamp the thread scroller).
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    const parent = el.parentElement;
    const prevHeight = el.getBoundingClientRect().height;
    const prevScrollTop = el.scrollTop;
    if (parent && prevHeight > 0) {
      parent.style.minHeight = `${prevHeight}px`;
    }
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 192)}px`;
    if (parent) {
      parent.style.minHeight = "";
    }
    if (el.scrollTop !== prevScrollTop) {
      el.scrollTop = prevScrollTop;
    }
  }, [draft]);

  // Reset palette, voice, and input-source state when switching sessions.
  useEffect(() => {
    setPaletteDismissed(false);
    setSelectedCommandIdx(0);
    setVoiceActive(false);
    setDraftInput("text");
    setMenuOpen(false);
  }, [sessionId]);

  const handleFiles = useCallback(
    (files: File[]) => {
      if (!canSend || files.length === 0) return;
      return enqueueAttachmentWork(backend.backendId, sessionId, async () => {
        const { processAttachmentFiles } = await import("../lib/attachments");
        const result = await processAttachmentFiles(
          files,
          backend.maxAttachmentBytes,
          backend.acceptedAttachmentTypes,
        );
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
      });
    },
    [
      addComposerAttachments,
      backend.acceptedAttachmentTypes,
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
      if (files.length > 0) void handleFiles(files);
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
      if (files.length > 0) {
        event.preventDefault();
        void handleFiles(files);
        return;
      }
      features.handleTextPaste(event);
    },
    [features.handleTextPaste, handleFiles],
  );

  const handleVoiceTranscript = useCallback(
    (transcript: string) => {
      const latestDraft =
        useAppStore.getState().backends[backend.backendId]?.composerDrafts[sessionId] ?? "";
      updateDraft(mergeTranscriptIntoDraft(latestDraft, transcript));
      setDraftInput("voice");
    },
    [backend.backendId, sessionId, updateDraft],
  );

  const sendText = useCallback(
    (rawText: string, requestedMode?: BusyMode, includeAttachments = true) => {
      const text = features.expandForSend(rawText).trim();
      const outgoingAttachments = includeAttachments ? attachments : EMPTY_ATTACHMENTS;
      if (text.length === 0 && outgoingAttachments.length === 0) return;

      // Client-local `/clear` folds visible history without hitting the server or resetting LLM context.
      if (text.toLowerCase() === "/clear" && outgoingAttachments.length === 0 && onClearScreen) {
        applyDraft("");
        features.handleAfterSend("", false);
        setComposerError(backend.backendId, sessionId, null);
        onClearScreen();
        return;
      }

      if (!canSend) return;

      if (outgoingAttachments.length > 0) {
        const unacceptedTypes = validateAttachmentsType(
          outgoingAttachments,
          backend.acceptedAttachmentTypes,
        );
        if (unacceptedTypes.length > 0) {
          setComposerError(
            backend.backendId,
            sessionId,
            unacceptedTypes.map((r) => r.reason).join("; "),
          );
          return;
        }
        const overLimit = validateAttachmentsLimit(outgoingAttachments, backend.maxAttachmentBytes);
        if (overLimit.length > 0) {
          setComposerError(backend.backendId, sessionId, overLimit.map((r) => r.reason).join("; "));
          return;
        }
      }

      const mode: BusyMode | undefined =
        requestedMode === "follow_up"
          ? canFollowUp
            ? "follow_up"
            : undefined
          : requestedMode === "steer"
            ? canSteer
              ? "steer"
              : undefined
            : undefined;

      const inputSource = draftInput;
      const protocolAttachments =
        outgoingAttachments.length > 0 ? toProtocolAttachments(outgoingAttachments) : undefined;

      if (
        !replyTarget &&
        !(
          liveVoiceActive &&
          liveContextStagingEnabled &&
          onStageLiveContext &&
          !text.startsWith("/")
        ) &&
        onEnsureSession
      ) {
        if (ensuringSessionRef.current) return;
        ensuringSessionRef.current = true;
        setComposerError(backend.backendId, sessionId, null);
        void onEnsureSession()
          .then((targetSessionId) => {
            if (!targetSessionId) return;
            applyDraft("");
            features.handleAfterSend(text, true);
            if (includeAttachments && outgoingAttachments.length > 0) {
              clearComposerAttachments(backend.backendId, sessionId);
            }
            void import("../lib/outbox").then(({ sendOrQueueMessage }) => {
              sendOrQueueMessage({
                backendId: backend.backendId,
                origin: backend.origin,
                sessionId: targetSessionId,
                text,
                attachments: protocolAttachments,
                mode,
                input: inputSource,
                onUnauthorized,
              });
            });
            onMessageSent?.();
          })
          .finally(() => {
            ensuringSessionRef.current = false;
          });
        return;
      }

      applyDraft("");
      features.handleAfterSend(text, true);
      if (includeAttachments && outgoingAttachments.length > 0) {
        clearComposerAttachments(backend.backendId, sessionId);
      }
      setComposerError(backend.backendId, sessionId, null);

      if (replyTarget) {
        void import("../lib/outbox").then(({ sendOrQueueMessage }) => {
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
        });
        if (replyTarget.session_id === sessionId) onMessageSent?.();
        onReplySent?.(replyTarget.question_id);
        return;
      }

      // During an active Live Voice call, notes and attachments stage silently as reference
      // context unless replying to a Needs You question or invoking a `/` command.
      if (
        liveVoiceActive &&
        liveContextStagingEnabled &&
        onStageLiveContext &&
        !text.startsWith("/")
      ) {
        void onStageLiveContext({
          ...(text.length > 0 ? { text } : {}),
          ...(protocolAttachments ? { attachments: protocolAttachments } : {}),
        });
        return;
      }

      void import("../lib/outbox").then(({ sendOrQueueMessage }) => {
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
      });
      onMessageSent?.();
    },
    [
      applyDraft,
      attachments,
      backend.acceptedAttachmentTypes,
      backend.backendId,
      backend.maxAttachmentBytes,
      backend.origin,
      canFollowUp,
      canSend,
      canSteer,
      clearComposerAttachments,
      draftInput,
      features.expandForSend,
      features.handleAfterSend,
      liveContextStagingEnabled,
      liveVoiceActive,
      onClearScreen,
      onEnsureSession,
      onMessageSent,
      onReplySent,
      onStageLiveContext,
      onUnauthorized,
      replyTarget,
      sessionId,
      setComposerError,
    ],
  );

  const handleStop = useCallback(() => {
    if (!isRunActive || !canStop || stopBusyRef.current) return;
    stopBusyRef.current = true;
    setStopBusy(true);
    const queuedItems = backend.dockItems
      .filter(
        (item): item is typeof item & { targetId: string } =>
          item.group === "queued" && typeof item.targetId === "string" && item.targetId.length > 0,
      )
      .map((item) => ({
        targetId: item.targetId,
        text: item.text ?? "",
      }));

    const stopPromise =
      queuedItems.length > 0
        ? import("../lib/queued-followups").then(({ stopRunAndRecoverQueued }) =>
            stopRunAndRecoverQueued({
              origin: backend.origin,
              sessionId,
              queuedItems,
            }).then((result) => {
              if (result.recovered.length > 0) {
                setRecoveredQueuedBySession((prev) => ({
                  ...prev,
                  [sessionId]: [...(prev[sessionId] ?? []), ...result.recovered],
                }));
              }
            }),
          )
        : import("../lib/session-actions").then(({ stopSessionWork }) =>
            stopSessionWork(backend.origin, sessionId, {
              idempotency_key: generateUuidV7(),
            }),
          );

    void stopPromise
      .catch((err: unknown) => {
        if (err instanceof UspApiError && err.status === 401) {
          onUnauthorized?.();
        }
        // Non-fatal: stream state stays authoritative.
      })
      .finally(() => {
        stopBusyRef.current = false;
        setStopBusy(false);
      });
  }, [backend.dockItems, backend.origin, canStop, isRunActive, onUnauthorized, sessionId]);

  const recoveredQueued = recoveredQueuedBySession[sessionId] ?? [];

  const handleDismissRecoveredQueued = useCallback(() => {
    setRecoveredQueuedBySession((prev) => {
      if (!(sessionId in prev)) return prev;
      const next = { ...prev };
      delete next[sessionId];
      return next;
    });
  }, [sessionId]);

  const handleSendRecoveredQueued = useCallback(() => {
    if (!canSend || recoveredQueued.length === 0) return;
    const itemsToSend = recoveredQueued;
    handleDismissRecoveredQueued();
    void import("../lib/queued-followups").then(({ sendRecoveredQueuedMessages }) => {
      const dispatched = sendRecoveredQueuedMessages({
        backendId: backend.backendId,
        origin: backend.origin,
        sessionId,
        items: itemsToSend,
        canFollowUp,
        onUnauthorized,
      });
      if (dispatched > 0) {
        onMessageSent?.();
      }
    });
  }, [
    backend.backendId,
    backend.origin,
    canFollowUp,
    canSend,
    handleDismissRecoveredQueued,
    onMessageSent,
    onUnauthorized,
    recoveredQueued,
    sessionId,
  ]);

  // Global `Cmd+.` (and `Ctrl+.` on non-macOS) stops the active run (`docs/design.md` §5 & §11).
  // `Esc` intentionally NEVER stops a run.
  useEffect(() => {
    const onWindowKeyDown = (event: globalThis.KeyboardEvent) => {
      if (
        event.key === "." &&
        isPrimaryShortcutModifier(event) &&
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

  const applyCompletedDraft = (nextDraft: string, keepPaletteOpen: boolean) => {
    updateDraft(nextDraft);
    if (!keepPaletteOpen) setPaletteDismissed(true);
    textareaRef.current?.focus({ preventScroll: true });
  };

  const sendCommandText = (text: string) => {
    sendText(text, undefined, false);
    textareaRef.current?.focus({ preventScroll: true });
  };

  function handleComposerKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing) return;

    if (features.handleFeatureKeyDown(event)) return;

    if (
      paletteOpen &&
      autocompleteState &&
      slashMod?.handleSlashPaletteKeyDown(event, draft, autocompleteState, activeCommandIdx, {
        dismiss: () => setPaletteDismissed(true),
        setActiveIndex: setSelectedCommandIdx,
        send: sendCommandText,
        updateDraft: applyCompletedDraft,
      })
    ) {
      return;
    }

    if (event.key === "Enter" && !event.shiftKey && !event.metaKey && !event.ctrlKey) {
      event.preventDefault();
      if (hasContent) {
        sendText(draft, event.altKey ? "follow_up" : "steer");
      }
    }
  }

  const composerSwipe = useMemo(
    () => createSwipeHandlers({ minDistance: 36, onSwipeDown: () => textareaRef.current?.blur() }),
    [],
  );

  const isStagingForLiveVoice =
    liveVoiceActive &&
    liveContextStagingEnabled &&
    !replyTarget &&
    !draft.trimStart().startsWith("/");

  // Report privacy-preserving composer presence metadata (never raw content) during active calls.
  useEffect(() => {
    if (!liveVoiceActive || !liveContextStagingEnabled || !onLiveComposerPresenceChange) return;
    const suppress = Boolean(replyTarget) || draft.trimStart().startsWith("/");
    onLiveComposerPresenceChange(computeLiveComposerPresence(draft, attachments.length, suppress));
  }, [
    attachments.length,
    draft,
    liveContextStagingEnabled,
    liveVoiceActive,
    onLiveComposerPresenceChange,
    replyTarget,
  ]);

  useImperativeHandle(
    composerLiveRef,
    () => ({
      consumeDraftForLiveVoice: () => {
        if (replyTarget || draft.trimStart().startsWith("/")) {
          return null;
        }
        const expanded = features.expandForSend(draft).trim();
        if (expanded.length === 0 && attachments.length === 0) {
          return null;
        }
        const savedDraft = draft;
        const savedAttachments = [...attachments];
        const protocolAttachments =
          savedAttachments.length > 0 ? toProtocolAttachments(savedAttachments) : undefined;
        applyDraft("");
        if (savedAttachments.length > 0) {
          clearComposerAttachments(backend.backendId, sessionId);
        }
        return {
          ...(expanded.length > 0 ? { text: expanded } : {}),
          ...(protocolAttachments ? { attachments: protocolAttachments } : {}),
          restore: () => {
            if (savedDraft.length > 0) {
              applyDraft(savedDraft);
            }
            if (savedAttachments.length > 0) {
              addComposerAttachments(backend.backendId, sessionId, savedAttachments);
            }
          },
        };
      },
    }),
    [
      addComposerAttachments,
      applyDraft,
      attachments,
      backend.backendId,
      clearComposerAttachments,
      draft,
      features,
      replyTarget,
      sessionId,
    ],
  );

  const showStop = !hasContent && isRunActive && canStop;
  const showLiveVoice =
    !hasContent && !showStop && canLiveVoice && !liveVoiceActive && !remoteLiveCall;
  const showAction = hasContent || showStop || showLiveVoice;
  const expanded =
    focused || hasContent || isRunActive || voiceActive || features.historySearchOpen || showStop;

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

  return (
    <footer
      ref={footerRef}
      data-region="composer"
      {...composerSwipe}
      className={
        hiddenOnMobile
          ? "composer-footer relative hidden shrink-0 bg-[var(--surface-canvas)] md:block"
          : "composer-footer relative shrink-0 bg-[var(--surface-canvas)]"
      }
    >
      <div className="composer-inner relative mx-auto w-full max-w-[var(--column-max-width)] px-3 pb-3 pt-1.5 sm:px-4">
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept={
            backend.acceptedAttachmentTypes && backend.acceptedAttachmentTypes.length > 0
              ? backend.acceptedAttachmentTypes.join(",")
              : undefined
          }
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

        {features.historySearchOpen ? (
          <Suspense fallback={null}>
            <ComposerHistorySearch
              entries={features.sentHistory}
              onSelect={features.handleSelectHistoryEntry}
              onClose={features.handleCloseHistorySearch}
            />
          </Suspense>
        ) : null}

        {paletteOpen && autocompleteState && slashMod && !features.historySearchOpen ? (
          <slashMod.ComposerCommandPalette
            state={autocompleteState}
            activeIndex={activeCommandIdx}
            onSend={sendCommandText}
            onUpdateDraft={applyCompletedDraft}
          />
        ) : null}

        {recoveredQueued.length > 0 ? (
          <div
            role="status"
            data-testid="stopped-queue-recovery-bar"
            className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-[var(--border-strong)] bg-[var(--surface-elevated)] py-1 pl-3 pr-1.5 text-xs text-[var(--text-primary)]"
          >
            <span className="min-w-0 flex-1 truncate">
              <span className="font-semibold text-[var(--text-secondary)]">Queued:</span>{" "}
              {recoveredQueued.length === 1
                ? (recoveredQueued[0]?.text ?? "")
                : `${recoveredQueued.length} queued messages paused · ${recoveredQueued[0]?.text ?? ""}`}
            </span>
            <div className="flex shrink-0 items-center gap-1">
              {canSend ? (
                <button
                  type="button"
                  data-testid="stopped-queue-send"
                  onClick={handleSendRecoveredQueued}
                  className="touch-target state-transition shrink-0 rounded-lg bg-[var(--accent)] px-2.5 text-xs font-semibold text-[var(--accent-fg)] hover:opacity-90"
                >
                  Send
                </button>
              ) : null}
              <button
                type="button"
                data-testid="stopped-queue-dismiss"
                onClick={handleDismissRecoveredQueued}
                className="touch-target state-transition shrink-0 rounded-lg px-2 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
              >
                Dismiss
              </button>
            </div>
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
              {summarizeMarkdownPrompt(replyTarget.prompt)}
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

        {draftSetup && !voiceActive ? (
          <Suspense fallback={null}>
            <DraftSessionBar setup={draftSetup} />
          </Suspense>
        ) : null}

        <div
          data-testid="composer-card"
          data-expanded={expanded ? "true" : "false"}
          className="state-transition relative rounded-[1.625rem] border border-[var(--border-strong)] bg-[var(--surface-composer)] px-2 py-1.5 [box-shadow:var(--shadow-composer)] focus-within:border-[var(--border-composer-focus)]"
        >
          {optionsPresence.mounted && hasSessionOptions && onChangeSessionOption ? (
            <Suspense fallback={null}>
              <SessionOptionsPicker
                open={optionsOpen}
                visualState={optionsOpen && optionsPresence.visible ? "open" : "closed"}
                options={sessionOptions}
                isRunActive={isRunActive}
                canSend={canSend}
                onChangeOption={onChangeSessionOption}
                onClose={() => setOptionsOpen(false)}
                triggerRef={optionsButtonRef}
              />
            </Suspense>
          ) : null}

          <div className="px-1 empty:hidden">
            {attachments.length > 0 ? (
              <Suspense fallback={null}>
                <AttachmentChips attachments={attachments} onRemove={handleRemoveAttachment} />
              </Suspense>
            ) : null}
            {features.activePastes.length > 0 ? (
              <Suspense fallback={null}>
                <FoldedPasteChips
                  pastes={features.activePastes}
                  onExpand={features.handleExpandPaste}
                  onRemove={features.handleRemovePaste}
                />
              </Suspense>
            ) : null}
          </div>

          <div className={`grid items-end gap-x-1 ${gridCls}`}>
            {canSend || hasSessionOptions ? (
              <div className={`flex items-center gap-1 ${voiceActive ? "hidden" : ""} ${plusCls}`}>
                {canSend ? (
                  <div ref={plusMenuWrapRef} className="relative">
                    <button
                      ref={plusButtonRef}
                      type="button"
                      data-testid="composer-plus-button"
                      aria-label="Add"
                      aria-haspopup="menu"
                      aria-expanded={menuOpen}
                      onPointerDown={preventBlur}
                      onMouseDown={preventBlur}
                      onClick={(event) => {
                        plusMenuOpenedByKeyboardRef.current = !menuOpen && event.detail === 0;
                        setMenuOpen(!menuOpen);
                      }}
                      className="touch-target state-transition flex items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
                    >
                      <PlusIcon size={22} />
                    </button>
                    {menuPresence.mounted ? (
                      <Suspense fallback={null}>
                        <ComposerPlusMenu
                          open={menuOpen}
                          visualState={menuOpen && menuPresence.visible ? "open" : "closed"}
                          openedByKeyboard={plusMenuOpenedByKeyboardRef.current}
                          menuWrapRef={plusMenuWrapRef}
                          plusButtonRef={plusButtonRef}
                          onOpenChange={setMenuOpen}
                          hasCommands={allCommands.length > 0}
                          hasOptions={hasSessionOptions}
                          optionsSummary={optionsSummary}
                          onCamera={() => cameraInputRef.current?.click()}
                          onAttachFile={() => fileInputRef.current?.click()}
                          onCommands={() => {
                            const trimmed = draft.trimStart();
                            if (trimmed.startsWith("/")) {
                              setPaletteDismissed(false);
                              setSelectedCommandIdx(0);
                            } else {
                              updateDraft(`/${trimmed}`);
                            }
                            textareaRef.current?.focus({ preventScroll: true });
                          }}
                          onOptions={() => setOptionsOpen(true)}
                        />
                      </Suspense>
                    ) : null}
                  </div>
                ) : null}
                {hasSessionOptions ? (
                  <button
                    ref={optionsButtonRef}
                    type="button"
                    data-testid="composer-options-button"
                    aria-label={`Session options: ${optionsSummary}`}
                    aria-haspopup="dialog"
                    aria-expanded={optionsOpen}
                    onPointerDown={preventBlur}
                    onMouseDown={preventBlur}
                    onClick={() => setOptionsOpen(!optionsOpen)}
                    className={`${
                      expanded ? "inline-flex" : "hidden md:inline-flex"
                    } touch-target state-transition max-w-[14rem] items-center gap-1.5 rounded-full px-2.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)] sm:min-h-9`}
                  >
                    <SlidersIcon size={14} className="shrink-0 opacity-75" />
                    <span className="truncate">{optionsSummary}</span>
                    <ChevronDownIcon size={12} className="shrink-0 opacity-60" />
                  </button>
                ) : null}
              </div>
            ) : null}

            <div className={`relative ${voiceActive ? "hidden" : inputCls}`}>
              {draft.includes(">") ? (
                <Suspense fallback={null}>
                  <ComposerQuoteLayer
                    draft={draft}
                    armedQuoteIndex={features.armedQuoteIndex}
                    textareaRef={textareaRef}
                    onRemoveQuote={features.handleRemoveQuote}
                  />
                </Suspense>
              ) : null}
              <textarea
                ref={textareaRef}
                id="composer-input"
                name="message"
                rows={1}
                aria-label={isStagingForLiveVoice ? "Stage note for Live Voice" : "Message"}
                aria-autocomplete={allCommands.length > 0 ? "list" : undefined}
                aria-controls={paletteOpen ? "composer-command-palette" : undefined}
                aria-activedescendant={
                  paletteOpen ? `composer-command-palette-option-${activeCommandIdx}` : undefined
                }
                placeholder={isStagingForLiveVoice ? "Stage note for Live Voice..." : "Message"}
                value={draft}
                onChange={(event) => updateDraft(event.target.value)}
                onKeyDown={handleComposerKeyDown}
                onPaste={handlePaste}
                onDoubleClick={features.handleTextareaDoubleClick}
                onClick={features.disarmQuote}
                onFocus={() => {
                  setFocused(true);
                  onFocus?.();
                }}
                onBlur={() => {
                  afterPress(() => setFocused(document.activeElement === textareaRef.current));
                  features.disarmQuote();
                }}
                className="relative z-10 block min-h-[var(--touch-target-min)] max-h-48 w-full resize-none bg-transparent px-2.5 py-2.5 text-base leading-[var(--leading-ui)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus-visible:outline-none"
              />
            </div>

            <div className={`flex items-center gap-1 ${actionsCls}`}>
              {canVoice ? (
                <Suspense
                  fallback={
                    <span
                      aria-hidden="true"
                      className="touch-target inline-flex shrink-0 items-center justify-center rounded-full text-[var(--text-secondary)]"
                    >
                      <MicIcon size={20} />
                    </span>
                  }
                >
                  <VoiceRecorder
                    key={`${backend.backendId}:${sessionId}`}
                    backendId={backend.backendId}
                    sessionId={sessionId}
                    origin={backend.origin}
                    capability={sessionCaps.voiceStt}
                    disabled={!canSend}
                    onTranscript={handleVoiceTranscript}
                    onActiveChange={setVoiceActive}
                    onUnauthorized={onUnauthorized}
                  />
                </Suspense>
              ) : null}

              {voiceActive || !showAction ? null : (
                <ComposerActionButton
                  showStop={showStop}
                  showLiveVoice={showLiveVoice}
                  isStagingForLiveVoice={isStagingForLiveVoice}
                  stopBusy={stopBusy}
                  canSend={canSend}
                  canFollowUp={canFollowUp}
                  hasContent={hasContent}
                  isRunActive={isRunActive}
                  textareaRef={textareaRef}
                  onSend={(mode) => sendText(draft, mode)}
                  onStop={handleStop}
                  onStartLiveVoice={onStartLiveVoice}
                />
              )}
            </div>
          </div>
        </div>
      </div>
    </footer>
  );
}
