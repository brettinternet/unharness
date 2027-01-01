import { useEffect, useState } from "react";

const PENDING_APPROVAL_ROW =
  '[data-region="thread"] [data-row-kind="approval"][data-approval-status="pending"]';
const OPEN_QUESTION_ROW =
  '[data-region="thread"] [data-row-kind="question"][data-question-status="open"]';

function revealThreadCard(card: HTMLElement | null): boolean {
  if (!card) return false;
  const cardRect = card.getBoundingClientRect();
  const threadRect = card.closest('[data-region="thread"]')?.getBoundingClientRect() ?? cardRect;
  // Leave the reading position alone when the whole card is already on screen.
  if (cardRect.top < threadRect.top || cardRect.bottom > threadRect.bottom) {
    card.scrollIntoView({ block: cardRect.height > threadRect.height ? "start" : "center" });
  }
  // Focusable only while revealed, so ordinary clicks on the card never draw a focus ring.
  card.tabIndex = -1;
  card.focus({ preventScroll: true });
  card.addEventListener("blur", () => card.removeAttribute("tabindex"), { once: true });
  return true;
}

/**
 * Scroll a pending approval's thread card into view and move focus to it.
 * Returns false when the card is not rendered in the thread.
 */
export function revealThreadApproval(approvalId: string): boolean {
  return revealThreadCard(
    document.querySelector<HTMLElement>(
      `${PENDING_APPROVAL_ROW}[data-approval-id="${CSS.escape(approvalId)}"] [data-testid="approval-card"]`,
    ),
  );
}

/**
 * Scroll an open question's thread card into view and move focus to it.
 * Returns false when the card is not rendered in the thread.
 */
export function revealThreadQuestion(questionId: string): boolean {
  return revealThreadCard(
    document.querySelector<HTMLElement>(
      `${OPEN_QUESTION_ROW}[data-question-id="${CSS.escape(questionId)}"] [data-testid="question-card"]`,
    ),
  );
}

/**
 * Focus the first Needs You item: its dock line, else the pending approval or open question
 * already on screen in the thread (which has no duplicate dock card), else any other dock item.
 */
export function focusNeedsYouDock(root: Document | HTMLElement = document): boolean {
  const needsYou = '[data-region="dock"] [data-dock-group="needs_you"]';
  const dockLine = root.querySelector<HTMLElement>(
    `${needsYou}[data-dock-nav-item="true"], ${needsYou} [data-dock-nav-item="true"]`,
  );
  if (!dockLine) {
    const approvalId = root.querySelector<HTMLElement>(PENDING_APPROVAL_ROW)?.dataset.approvalId;
    if (approvalId && revealThreadApproval(approvalId)) return true;
    const questionId = root.querySelector<HTMLElement>(OPEN_QUESTION_ROW)?.dataset.questionId;
    if (questionId && revealThreadQuestion(questionId)) return true;
  }
  const target =
    dockLine ?? root.querySelector<HTMLElement>('[data-region="dock"] [data-dock-nav-item="true"]');
  if (!target) return false;
  target.focus();
  target.scrollIntoView?.({ block: "nearest" });
  return true;
}

/** Reactively track `(prefers-reduced-motion: reduce)`. */
export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
      : false,
  );

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setReduced(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  return reduced;
}

export function isApplePlatform(platformSource?: string): boolean {
  const source =
    platformSource ??
    (typeof navigator !== "undefined"
      ? `${navigator.platform ?? ""} ${navigator.userAgent ?? ""}`
      : "");
  if (!source.trim()) return true;
  return /mac|iphone|ipad|ipod/i.test(source);
}

/**
 * Returns true when the hardware Fn / Globe modifier is active (for example
 * macOS Sequoia's `Fn+Ctrl+F/R/Arrows` window-tiling shortcuts).
 */
export function isFnModifierActive(event: {
  getModifierState?: (keyArg: "Fn") => boolean;
}): boolean {
  return typeof event.getModifierState === "function" && event.getModifierState("Fn");
}

/**
 * Matches the platform's primary command modifier (`Cmd` on Apple platforms,
 * `Ctrl` on Windows/Linux) without bleeding across platforms or hijacking
 * `Fn`-modified OS shortcuts.
 */
export function isPrimaryShortcutModifier(
  event: Pick<KeyboardEvent, "metaKey" | "ctrlKey"> & {
    getModifierState?: (keyArg: "Fn") => boolean;
  },
  platformSource?: string,
): boolean {
  if (isFnModifierActive(event)) return false;
  return isApplePlatform(platformSource)
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey;
}

export function formatPrimaryShortcut(key: string, platformSource?: string): string {
  return isApplePlatform(platformSource) ? `Cmd+${key}` : `Ctrl+${key}`;
}

export function formatAltShortcut(key: string, platformSource?: string): string {
  return isApplePlatform(platformSource) ? `Opt+${key}` : `Alt+${key}`;
}

export function getPaletteShortcutLabel(platformSource?: string): string {
  return isApplePlatform(platformSource) ? "⌘K" : "Ctrl+K";
}

export function getSettingsShortcutLabel(platformSource?: string): string {
  return isApplePlatform(platformSource) ? "Cmd+Shift+," : "Ctrl+,";
}
