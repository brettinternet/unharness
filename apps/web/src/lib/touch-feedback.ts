/**
 * Instant touch press feedback (`data-touch-press="true"`) and hybrid sticky-hover cleanup
 * (`data-input-modality="touch"` on `:root`).
 *
 * - Touch `pointerdown` on interactive controls applies `data-touch-press="true"` immediately
 *   under the finger and cancels it on >= 8px drag slop, any scroll, multi-touch, `pointercancel`,
 *   or `pointerup`.
 * - Touch input sets `data-input-modality="touch"` on `document.documentElement` so `(hover: hover)`
 *   hybrid touchscreen laptops do not retain synthetic sticky `:hover` styles until a `mouse` or
 *   `pen` pointer moves or presses again.
 */

export const TOUCH_PRESS_SLOP_PX = 8;

const INTERACTIVE_PRESS_SELECTOR = [
  "button:not(:disabled)",
  "a[href]",
  "summary",
  '[role="button"]:not([aria-disabled="true"])',
  '[role="option"]:not([aria-disabled="true"])',
  '[role="menuitem"]:not([aria-disabled="true"])',
  '[role="tab"]:not([aria-disabled="true"])',
].join(", ");

const EXCLUDED_PRESS_SELECTOR = [
  "[data-no-touch-press]",
  ".drawer-backdrop",
  ".sheet-backdrop",
  ".dialog-sheet-backdrop",
].join(", ");

interface ActiveTouchPress {
  element: HTMLElement;
  pointerId: number;
  startX: number;
  startY: number;
}

function isDisabledControl(element: Element): boolean {
  if (element.getAttribute("aria-disabled") === "true") {
    return true;
  }
  const maybeDisabled = element as Element & { disabled?: boolean };
  return maybeDisabled.disabled === true;
}

export function resolveTouchPressTarget(target: EventTarget | null): HTMLElement | null {
  if (!target || typeof (target as Element).closest !== "function") {
    return null;
  }
  const match = (target as Element).closest(INTERACTIVE_PRESS_SELECTOR);
  if (!match) return null;
  if (typeof match.matches === "function" && match.matches(EXCLUDED_PRESS_SELECTOR)) {
    return null;
  }
  if (isDisabledControl(match)) {
    return null;
  }
  return match as HTMLElement;
}

/**
 * Returns `true` when the active device/input modality is touch or coarse-pointer,
 * so overlays like the Cmd+K palette can keep the soft keyboard closed until Search is tapped.
 */
export function isCoarsePointerDevice(): boolean {
  if (
    typeof document !== "undefined" &&
    document.documentElement?.dataset.inputModality === "touch"
  ) {
    return true;
  }
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  if (window.matchMedia("(pointer: coarse)").matches) {
    return true;
  }
  return (
    window.matchMedia("(any-pointer: coarse)").matches &&
    !window.matchMedia("(pointer: fine)").matches
  );
}

/**
 * Install document-wide touch press feedback and hybrid sticky-hover cleanup.
 * Returns a cleanup callback that detaches all listeners and clears active press state.
 */
export function installTouchFeedback(
  doc: Document | undefined = typeof document !== "undefined" ? document : undefined,
  win: Window | undefined = typeof window !== "undefined" ? window : undefined,
): () => void {
  if (!doc) return () => {};

  let activePress: ActiveTouchPress | null = null;

  const clearPress = () => {
    if (!activePress) return;
    delete activePress.element.dataset.touchPress;
    activePress = null;
  };

  const setTouchModality = () => {
    const root = doc.documentElement;
    if (root) {
      root.dataset.inputModality = "touch";
    }
  };

  const clearTouchModality = () => {
    const root = doc.documentElement;
    if (root?.dataset.inputModality === "touch") {
      delete root.dataset.inputModality;
    }
  };

  const onPointerDown = (event: PointerEvent) => {
    if (event.pointerType === "mouse" || event.pointerType === "pen") {
      clearTouchModality();
      clearPress();
      return;
    }
    if (event.pointerType !== "touch") {
      return;
    }

    setTouchModality();

    // Multi-touch (e.g. pinch-zoom) cancels any active single-finger press.
    if (activePress !== null || event.isPrimary === false) {
      clearPress();
      return;
    }

    const target = resolveTouchPressTarget(event.target);
    if (!target) return;

    target.dataset.touchPress = "true";
    activePress = {
      element: target,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
    };
  };

  const onPointerMove = (event: PointerEvent) => {
    if (event.pointerType === "mouse" || event.pointerType === "pen") {
      clearTouchModality();
      return;
    }
    if (!activePress || event.pointerId !== activePress.pointerId) {
      return;
    }
    const distance = Math.hypot(
      event.clientX - activePress.startX,
      event.clientY - activePress.startY,
    );
    if (distance >= TOUCH_PRESS_SLOP_PX) {
      clearPress();
    }
  };

  const onPointerEnd = (event: PointerEvent) => {
    if (!activePress || event.pointerId !== activePress.pointerId) {
      return;
    }
    clearPress();
  };

  const onScroll = () => {
    clearPress();
  };

  const onBlur = () => {
    clearPress();
  };

  const capturePassive: AddEventListenerOptions = { capture: true, passive: true };
  doc.addEventListener("pointerdown", onPointerDown, capturePassive);
  doc.addEventListener("pointermove", onPointerMove, capturePassive);
  doc.addEventListener("pointerup", onPointerEnd, capturePassive);
  doc.addEventListener("pointercancel", onPointerEnd, capturePassive);
  doc.addEventListener("lostpointercapture", onPointerEnd, capturePassive);
  doc.addEventListener("scroll", onScroll, capturePassive);
  win?.addEventListener("blur", onBlur, { passive: true });

  return () => {
    clearPress();
    doc.removeEventListener("pointerdown", onPointerDown, true);
    doc.removeEventListener("pointermove", onPointerMove, true);
    doc.removeEventListener("pointerup", onPointerEnd, true);
    doc.removeEventListener("pointercancel", onPointerEnd, true);
    doc.removeEventListener("lostpointercapture", onPointerEnd, true);
    doc.removeEventListener("scroll", onScroll, true);
    win?.removeEventListener("blur", onBlur);
  };
}
