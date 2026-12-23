import {
  type ClipboardEvent,
  type KeyboardEvent,
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { isFnModifierActive } from "./a11y";
import {
  isCaretOnFirstLine,
  isCaretOnLastLine,
  loadSentHistory,
  recordSentPrompt,
} from "./composer-history";
import {
  clearPersistedFoldedPastes,
  createFoldedPaste,
  expandFoldedPastes,
  type FoldedPaste,
  findFoldedPasteAtOffset,
  findPlaceholderRange,
  getActiveFoldedPastes,
  loadPersistedFoldedPastes,
  savePersistedFoldedPastes,
  shouldFoldPaste,
} from "./composer-paste";
import {
  type DraftQuoteBlock,
  findQuoteDirectlyAboveCaret,
  getQuoteRemovalRange,
} from "./composer-quotes";
import { replaceTextareaRange } from "./composer-textarea";

export interface UseComposerFeaturesOptions {
  backendId: string;
  sessionId: string;
  draft: string;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  paletteOpen: boolean;
  applyDraft: (nextValue: string, resetHistory: boolean) => void;
  onDismissPalette: () => void;
}

/**
 * Manages client-local long-paste folding, per-session sent-message history (ArrowUp/ArrowDown
 * + Ctrl+R search), and two-step Backspace / × removal for layered quote blocks.
 */
export function useComposerFeatures({
  backendId,
  sessionId,
  draft,
  textareaRef,
  paletteOpen,
  applyDraft,
  onDismissPalette,
}: UseComposerFeaturesOptions) {
  const historyIndexRef = useRef(-1);
  const savedDraftRef = useRef("");

  const [historySearchOpen, setHistorySearchOpen] = useState(false);
  const [armedQuoteIndex, setArmedQuoteIndex] = useState<number | null>(null);
  const [foldedPastes, setFoldedPastes] = useState<FoldedPaste[]>(() =>
    loadPersistedFoldedPastes(backendId, sessionId),
  );
  const [sentHistory, setSentHistory] = useState<string[]>(() =>
    loadSentHistory(backendId, sessionId),
  );

  const activePastes = useMemo(
    () => getActiveFoldedPastes(draft, foldedPastes),
    [draft, foldedPastes],
  );

  useEffect(() => {
    setHistorySearchOpen(false);
    setArmedQuoteIndex(null);
    historyIndexRef.current = -1;
    savedDraftRef.current = "";
    setFoldedPastes(loadPersistedFoldedPastes(backendId, sessionId));
    setSentHistory(loadSentHistory(backendId, sessionId));
  }, [backendId, sessionId]);

  const updateDraft = useCallback(
    (nextValue: string) => {
      historyIndexRef.current = -1;
      savedDraftRef.current = "";
      setArmedQuoteIndex(null);
      applyDraft(nextValue, true);
    },
    [applyDraft],
  );

  const resetHistoryNavigation = useCallback(() => {
    historyIndexRef.current = -1;
    savedDraftRef.current = "";
  }, []);

  const disarmQuote = useCallback(() => {
    setArmedQuoteIndex(null);
  }, []);

  const handleTextPaste = useCallback(
    (event: ClipboardEvent<HTMLTextAreaElement>): boolean => {
      const pastedText = event.clipboardData.getData("text/plain");
      if (!shouldFoldPaste(pastedText)) return false;

      event.preventDefault();
      const nextPaste = createFoldedPaste(pastedText, foldedPastes);
      const nextList = [...foldedPastes, nextPaste];
      setFoldedPastes(nextList);
      savePersistedFoldedPastes(backendId, sessionId, nextList);

      const el = textareaRef.current;
      const start = el?.selectionStart ?? draft.length;
      const end = el?.selectionEnd ?? draft.length;
      replaceTextareaRange(el, draft, start, end, nextPaste.placeholder, updateDraft);
      return true;
    },
    [backendId, draft, foldedPastes, sessionId, textareaRef, updateDraft],
  );

  const handleExpandPaste = useCallback(
    (paste: FoldedPaste) => {
      const range = findPlaceholderRange(draft, paste.placeholder);
      if (!range) return;
      replaceTextareaRange(
        textareaRef.current,
        draft,
        range.start,
        range.end,
        paste.text,
        updateDraft,
      );
    },
    [draft, textareaRef, updateDraft],
  );

  const handleRemovePaste = useCallback(
    (paste: FoldedPaste) => {
      const nextList = foldedPastes.filter((item) => item.id !== paste.id);
      setFoldedPastes(nextList);
      savePersistedFoldedPastes(backendId, sessionId, nextList);
      const range = findPlaceholderRange(draft, paste.placeholder);
      if (range) {
        replaceTextareaRange(textareaRef.current, draft, range.start, range.end, "", updateDraft);
      }
    },
    [backendId, draft, foldedPastes, sessionId, textareaRef, updateDraft],
  );

  const handleTextareaDoubleClick = useCallback(() => {
    const el = textareaRef.current;
    if (!el || activePastes.length === 0) return;
    const hit = findFoldedPasteAtOffset(draft, activePastes, el.selectionStart);
    if (!hit) return;
    replaceTextareaRange(el, draft, hit.start, hit.end, hit.paste.text, updateDraft);
  }, [activePastes, draft, textareaRef, updateDraft]);

  const handleRemoveQuote = useCallback(
    (quote: DraftQuoteBlock) => {
      const range = getQuoteRemovalRange(draft, quote);
      setArmedQuoteIndex(null);
      replaceTextareaRange(textareaRef.current, draft, range.start, range.end, "", updateDraft);
    },
    [draft, textareaRef, updateDraft],
  );

  const expandForSend = useCallback(
    (rawText: string) => expandFoldedPastes(rawText, foldedPastes),
    [foldedPastes],
  );

  const handleAfterSend = useCallback(
    (sentText: string, recordInHistory: boolean) => {
      if (recordInHistory && sentText.length > 0) {
        setSentHistory(recordSentPrompt(backendId, sessionId, sentText));
      }
      resetHistoryNavigation();
      setArmedQuoteIndex(null);
      setFoldedPastes([]);
      clearPersistedFoldedPastes(backendId, sessionId);
      setHistorySearchOpen(false);
    },
    [backendId, resetHistoryNavigation, sessionId],
  );

  const handleSelectHistoryEntry = useCallback(
    (entry: string) => {
      setHistorySearchOpen(false);
      updateDraft(entry);
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (!el) return;
        el.focus({ preventScroll: true });
        el.setSelectionRange(entry.length, entry.length);
      });
    },
    [textareaRef, updateDraft],
  );

  const handleCloseHistorySearch = useCallback(() => {
    setHistorySearchOpen(false);
    requestAnimationFrame(() => textareaRef.current?.focus({ preventScroll: true }));
  }, [textareaRef]);

  /**
   * Handle Ctrl+R search, two-step Backspace quote removal, and ArrowUp/ArrowDown history recall.
   * Returns `true` when the keydown event was handled.
   */
  const handleFeatureKeyDown = useCallback(
    (event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
      if (
        event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !event.shiftKey &&
        !isFnModifierActive(event) &&
        event.key.toLowerCase() === "r"
      ) {
        event.preventDefault();
        onDismissPalette();
        setArmedQuoteIndex(null);
        setHistorySearchOpen(true);
        return true;
      }

      if (event.key === "Escape" && armedQuoteIndex !== null && !paletteOpen) {
        event.preventDefault();
        setArmedQuoteIndex(null);
        return true;
      }

      if (
        event.key === "Backspace" &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.shiftKey
      ) {
        const el = textareaRef.current;
        const quote = el
          ? findQuoteDirectlyAboveCaret(draft, el.selectionStart, el.selectionEnd)
          : null;
        if (quote) {
          event.preventDefault();
          if (armedQuoteIndex === quote.index) {
            const range = getQuoteRemovalRange(draft, quote);
            setArmedQuoteIndex(null);
            replaceTextareaRange(el, draft, range.start, range.end, "", updateDraft);
          } else {
            setArmedQuoteIndex(quote.index);
          }
          return true;
        }
      } else if (
        armedQuoteIndex !== null &&
        !["Shift", "Control", "Alt", "Meta"].includes(event.key)
      ) {
        setArmedQuoteIndex(null);
      }

      if (!paletteOpen && !historySearchOpen) {
        const el = textareaRef.current;
        if (
          event.key === "ArrowUp" &&
          !event.shiftKey &&
          !event.altKey &&
          !event.metaKey &&
          !event.ctrlKey &&
          sentHistory.length > 0 &&
          el &&
          isCaretOnFirstLine(draft, el.selectionStart, el.selectionEnd, el)
        ) {
          event.preventDefault();
          if (historyIndexRef.current === -1) {
            savedDraftRef.current = draft;
          }
          const nextIdx = Math.min(historyIndexRef.current + 1, sentHistory.length - 1);
          historyIndexRef.current = nextIdx;
          const recalled = sentHistory[nextIdx] ?? "";
          setArmedQuoteIndex(null);
          applyDraft(recalled, false);
          requestAnimationFrame(() => el.setSelectionRange(recalled.length, recalled.length));
          return true;
        }

        if (
          event.key === "ArrowDown" &&
          !event.shiftKey &&
          !event.altKey &&
          !event.metaKey &&
          !event.ctrlKey &&
          historyIndexRef.current >= 0 &&
          el &&
          isCaretOnLastLine(draft, el.selectionStart, el.selectionEnd, el)
        ) {
          event.preventDefault();
          if (historyIndexRef.current > 0) {
            const nextIdx = historyIndexRef.current - 1;
            historyIndexRef.current = nextIdx;
            const recalled = sentHistory[nextIdx] ?? "";
            setArmedQuoteIndex(null);
            applyDraft(recalled, false);
            requestAnimationFrame(() => el.setSelectionRange(recalled.length, recalled.length));
          } else {
            historyIndexRef.current = -1;
            const restored = savedDraftRef.current;
            savedDraftRef.current = "";
            setArmedQuoteIndex(null);
            applyDraft(restored, false);
            requestAnimationFrame(() => el.setSelectionRange(restored.length, restored.length));
          }
          return true;
        }
      }

      return false;
    },
    [
      applyDraft,
      armedQuoteIndex,
      draft,
      historySearchOpen,
      onDismissPalette,
      paletteOpen,
      sentHistory,
      textareaRef,
      updateDraft,
    ],
  );

  return {
    activePastes,
    sentHistory,
    historySearchOpen,
    armedQuoteIndex,
    resetHistoryNavigation,
    disarmQuote,
    handleTextPaste,
    handleExpandPaste,
    handleRemovePaste,
    handleTextareaDoubleClick,
    handleRemoveQuote,
    expandForSend,
    handleAfterSend,
    handleSelectHistoryEntry,
    handleCloseHistorySearch,
    handleFeatureKeyDown,
  };
}
