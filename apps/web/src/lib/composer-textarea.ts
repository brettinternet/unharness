/**
 * Replace a character range inside a `<textarea>` while preserving the browser's
 * native undo stack (`Cmd/Ctrl+Z`) whenever `document.execCommand("insertText")`
 * is supported, falling back cleanly to controlled state updates otherwise.
 */
export function replaceTextareaRange(
  textarea: HTMLTextAreaElement | null,
  currentValue: string,
  start: number,
  end: number,
  replacement: string,
  onSyncDraft: (nextValue: string) => void,
): void {
  const clampedStart = Math.max(0, Math.min(start, currentValue.length));
  const clampedEnd = Math.max(clampedStart, Math.min(end, currentValue.length));
  const expected =
    currentValue.slice(0, clampedStart) + replacement + currentValue.slice(clampedEnd);

  if (textarea && typeof document !== "undefined") {
    if (document.activeElement !== textarea) {
      textarea.focus({ preventScroll: true });
    }
    textarea.setSelectionRange(clampedStart, clampedEnd);

    let appliedViaCommand = false;
    try {
      if (typeof document.execCommand === "function") {
        appliedViaCommand = document.execCommand("insertText", false, replacement);
      }
    } catch {
      appliedViaCommand = false;
    }

    if (appliedViaCommand && textarea.value === expected) {
      // Sync React state to match `textarea.value` so React does not overwrite the DOM
      // value and clobber the native undo stack.
      onSyncDraft(expected);
      return;
    }
  }

  onSyncDraft(expected);
  if (textarea) {
    const caret = clampedStart + replacement.length;
    requestAnimationFrame(() => {
      textarea.setSelectionRange(caret, caret);
    });
  }
}
