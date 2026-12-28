import { type RefObject, useEffect, useRef, useState } from "react";

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

function isFocusableVisible(el: HTMLElement): boolean {
  if (el.hidden || el.closest("[hidden], [inert], [aria-hidden='true']")) {
    return false;
  }
  if (typeof getComputedStyle === "function") {
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") {
      return false;
    }
  }
  if (
    typeof el.getClientRects === "function" &&
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function"
  ) {
    return el.getClientRects().length > 0;
  }
  return true;
}

/** Return visible, enabled, tab-reachable elements within `container` in DOM order. */
export function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const candidates = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
  return candidates.filter((el) => el.tabIndex >= 0 && isFocusableVisible(el));
}

/** Choose the element to focus when a focus trap activates. */
export function resolveInitialFocusTarget(
  container: HTMLElement,
  initialFocus: "first" | "container" = "first",
): HTMLElement {
  if (initialFocus === "container") {
    return container;
  }
  const focusables = getFocusableElements(container);
  return focusables[0] ?? container;
}

/**
 * Constrain `Tab` / `Shift+Tab` navigation inside `container`.
 * Returns `true` when the keydown event was intercepted.
 */
export function trapTabKey(event: KeyboardEvent, container: HTMLElement): boolean {
  if (event.key !== "Tab" || event.altKey || event.ctrlKey || event.metaKey) {
    return false;
  }

  const focusables = getFocusableElements(container);
  if (focusables.length === 0) {
    event.preventDefault();
    container.focus();
    return true;
  }

  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  if (!first || !last) return false;

  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  if (!active || !container.contains(active)) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
    return true;
  }

  if (event.shiftKey) {
    if (active === first || active === container) {
      event.preventDefault();
      last.focus();
      return true;
    }
  } else if (active === last) {
    event.preventDefault();
    first.focus();
    return true;
  }

  return false;
}

export interface UseFocusTrapOptions {
  /** Whether the modal overlay is open. Captures previous focus on open and restores on close/unmount. */
  active: boolean;
  /** Temporarily pause Tab trapping without restoring focus (e.g. while a nested dialog is open). */
  paused?: boolean;
  /** Fallback selector when the originally focused trigger element is no longer connected on close. */
  fallbackFocusSelector?: string;
  /** Optional key that changes when the container element swaps while staying active. */
  focusKey?: string;
  /**
   * Element to focus when the trap activates (default: `"first"` focusable descendant).
   * Pass `"container"` on touch devices to avoid auto-focusing text inputs and raising the soft keyboard.
   */
  initialFocus?: "first" | "container";
}

/**
 * Trap Tab focus inside a modal container while open and restore focus to the
 * triggering element when closed or unmounted.
 */
export function useFocusTrap(
  containerRef: RefObject<HTMLElement | null>,
  {
    active,
    paused = false,
    fallbackFocusSelector,
    focusKey,
    initialFocus = "first",
  }: UseFocusTrapOptions,
): void {
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const wasActiveRef = useRef(false);
  const fallbackRef = useRef(fallbackFocusSelector);
  fallbackRef.current = fallbackFocusSelector;

  const restoreFocus = useRef(() => {
    const prev = previousFocusRef.current;
    previousFocusRef.current = null;
    if (prev?.isConnected) {
      prev.focus({ preventScroll: true });
      return;
    }
    if (fallbackRef.current) {
      const fallback = document.querySelector<HTMLElement>(fallbackRef.current);
      fallback?.focus({ preventScroll: true });
    }
  });

  // Capture triggering element on open, restore on close.
  useEffect(() => {
    if (active && !wasActiveRef.current) {
      wasActiveRef.current = true;
      previousFocusRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
    } else if (!active && wasActiveRef.current) {
      wasActiveRef.current = false;
      restoreFocus.current();
    }
  }, [active]);

  // Restore focus on unmount if still active.
  useEffect(() => {
    return () => {
      if (wasActiveRef.current) {
        wasActiveRef.current = false;
        restoreFocus.current();
      }
    };
  }, []);

  // Move focus into the container and trap Tab while active and not paused.
  useEffect(() => {
    if (!active || paused) return;
    void focusKey;

    const container = containerRef.current;
    if (!container) return;

    const current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!current || !container.contains(current)) {
      resolveInitialFocusTarget(container, initialFocus).focus({ preventScroll: true });
    }

    const onKeyDown = (event: KeyboardEvent) => {
      const currentContainer = containerRef.current;
      if (!currentContainer) return;
      trapTabKey(event, currentContainer);
    };

    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [active, containerRef, focusKey, initialFocus, paused]);
}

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
