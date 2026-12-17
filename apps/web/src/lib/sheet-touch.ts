import type { TouchEvent as ReactTouchEvent } from "react";
import {
  createInteractiveDragHandlers,
  type InteractiveDragOptions,
  readElementTransformOffset,
} from "./gestures";

/**
 * Non-passive touchmove guards and isolated drag handlers for lazily loaded mobile bottom sheets.
 * Kept in a separate module so sheet-only helpers stay out of the initial JS bundle.
 */

export interface IsolatedSheetDragOptions extends InteractiveDragOptions {
  /**
   * Optional sheet element getter used to read the live `DOMMatrixReadOnly` transform offset
   * on drag start when `getInitialOffset` is not explicitly provided.
   */
  getElement?: () => Element | null;
}

/**
 * Read a bottom sheet's live visual translation offset in px along `axis` in the given drag
 * direction using `DOMMatrixReadOnly`.
 */
export function readSheetTransformOffset(
  element: Element | null | undefined,
  axis: "x" | "y" = "y",
  direction: "positive" | "negative" = "positive",
): number {
  const sign = direction === "positive" ? 1 : -1;
  return readElementTransformOffset(element, axis) * sign;
}

/**
 * Wrap `createInteractiveDragHandlers` so touch events stop propagating to ancestor swipe handlers
 * (such as the shell's edge-drawer drag handler when a sheet renders via a React Portal) and
 * pick up mid-transition from the sheet's live `DOMMatrixReadOnly` transform offset.
 */
export function createIsolatedSheetDragHandlers(options: IsolatedSheetDragOptions) {
  const getInitialOffset =
    options.getInitialOffset ??
    (options.getElement
      ? () => readSheetTransformOffset(options.getElement?.(), options.axis, options.direction)
      : undefined);
  const base = createInteractiveDragHandlers({
    ...options,
    getInitialOffset,
  });
  return {
    onTouchStart(event: ReactTouchEvent<HTMLElement>) {
      event.stopPropagation();
      base.onTouchStart(event);
    },
    onTouchMove(event: ReactTouchEvent<HTMLElement>) {
      event.stopPropagation();
      base.onTouchMove(event);
    },
    onTouchEnd(event: ReactTouchEvent<HTMLElement>) {
      event.stopPropagation();
      base.onTouchEnd(event);
    },
    onTouchCancel(event: ReactTouchEvent<HTMLElement>) {
      event.stopPropagation();
      base.onTouchCancel();
    },
  };
}

/**
 * Attach a non-passive `touchmove` listener that calls `event.preventDefault()` whenever
 * `shouldPrevent(event)` returns true. Required on mobile browsers (especially iOS Safari)
 * because React's synthetic `onTouchMove` is passive and cannot stop background thread scrolling
 * or rubber-banding during sheet drags or backdrop touches.
 */
export function attachNonPassiveTouchMoveGuard(
  element: HTMLElement,
  shouldPrevent: (event: TouchEvent) => boolean = () => true,
): () => void {
  const onTouchMove = (event: TouchEvent) => {
    if (event.cancelable && shouldPrevent(event)) {
      event.preventDefault();
    }
  };
  element.addEventListener("touchmove", onTouchMove, { passive: false });
  return () => {
    element.removeEventListener("touchmove", onTouchMove);
  };
}

/**
 * Prevent background scroll bleed on a scrollable bottom sheet during downward pull-to-dismiss
 * while preserving normal vertical scrolling of the sheet's own content.
 */
export function attachScrollableSheetDragGuard(
  element: HTMLElement,
  isEnabled: () => boolean = () => true,
): () => void {
  let startX = 0;
  let startY = 0;
  let tracking = false;

  const onTouchStart = (event: TouchEvent) => {
    if (event.touches.length !== 1 || !isEnabled()) {
      tracking = false;
      return;
    }
    const touch = event.touches[0];
    if (!touch) {
      tracking = false;
      return;
    }
    startX = touch.clientX;
    startY = touch.clientY;
    tracking = true;
  };

  const onTouchMove = (event: TouchEvent) => {
    if (!tracking || !event.cancelable || !isEnabled()) return;
    if (event.touches.length !== 1) return;
    const touch = event.touches[0];
    if (!touch) return;

    if (element.dataset.dragging === "true") {
      event.preventDefault();
      return;
    }

    const dy = touch.clientY - startY;
    const dx = Math.abs(touch.clientX - startX);
    if (element.scrollTop <= 0 && dy > 0 && dy >= dx) {
      event.preventDefault();
    }
  };

  const onTouchEnd = () => {
    tracking = false;
  };

  element.addEventListener("touchstart", onTouchStart, { passive: true });
  element.addEventListener("touchmove", onTouchMove, { passive: false });
  element.addEventListener("touchend", onTouchEnd, { passive: true });
  element.addEventListener("touchcancel", onTouchEnd, { passive: true });
  return () => {
    element.removeEventListener("touchstart", onTouchStart);
    element.removeEventListener("touchmove", onTouchMove);
    element.removeEventListener("touchend", onTouchEnd);
    element.removeEventListener("touchcancel", onTouchEnd);
  };
}

export type SheetDetent = "default" | "expanded";
export type SheetDetentOutcome = SheetDetent | "dismiss";

export interface SheetDetentMetrics {
  defaultPx: number;
  expandedPx: number;
}

export interface SheetDetentDragFrame {
  heightPx: number;
  translateYPx: number;
  backdropOpacity: number;
}

const DETENT_FLICK_VELOCITY_PX_PER_MS = 0.45;
const DETENT_FLICK_MIN_DISTANCE_PX = 24;
const DETENT_MIN_DISMISS_DRAG_PX = 72;
const DETENT_DISMISS_RATIO = 0.28;
const DETENT_MAX_OVERSHOOT_PX = 28;

/**
 * Convert a detent drag frame into the single GPU-composited `translateY` offset (px) for a
 * mobile sheet panel whose layout height stays fixed at `expandedPx` (zero per-frame reflow).
 */
export function computeSheetDetentPanelTranslateY(
  frame: Pick<SheetDetentDragFrame, "heightPx" | "translateYPx">,
  expandedPx: number,
): number {
  return expandedPx - frame.heightPx + frame.translateYPx;
}

/**
 * Compute live mobile sheet geometry during a vertical detent drag (`dy < 0` drags up to expand,
 * `dy > 0` drags down to collapse or pull-to-dismiss).
 */
export function computeSheetDetentDragFrame(input: {
  startHeightPx: number;
  dy: number;
  metrics: SheetDetentMetrics;
}): SheetDetentDragFrame {
  const { startHeightPx, dy, metrics } = input;
  const rawHeight = startHeightPx - dy;

  if (rawHeight >= metrics.defaultPx) {
    if (rawHeight <= metrics.expandedPx) {
      return { heightPx: rawHeight, translateYPx: 0, backdropOpacity: 1 };
    }
    const overshoot = rawHeight - metrics.expandedPx;
    return {
      heightPx: metrics.expandedPx + Math.min(DETENT_MAX_OVERSHOOT_PX, overshoot * 0.2),
      translateYPx: 0,
      backdropOpacity: 1,
    };
  }

  const translateYPx = metrics.defaultPx - rawHeight;
  const backdropOpacity = Math.max(
    0,
    Math.min(1, 1 - translateYPx / Math.max(1, metrics.defaultPx)),
  );
  return {
    heightPx: metrics.defaultPx,
    translateYPx,
    backdropOpacity,
  };
}

/**
 * Resolve final snap target (`"expanded"`, `"default"`, or `"dismiss"`) when a 2-detent mobile
 * bottom sheet drag ends.
 */
export function resolveSheetDetentOutcome(input: {
  startDetent: SheetDetent;
  startHeightPx: number;
  dy: number;
  velocityY: number;
  metrics: SheetDetentMetrics;
}): SheetDetentOutcome {
  const { startDetent, startHeightPx, dy, velocityY, metrics } = input;

  if (velocityY <= -DETENT_FLICK_VELOCITY_PX_PER_MS && dy <= -DETENT_FLICK_MIN_DISTANCE_PX) {
    return "expanded";
  }

  if (velocityY >= DETENT_FLICK_VELOCITY_PX_PER_MS && dy >= DETENT_FLICK_MIN_DISTANCE_PX) {
    if (startDetent === "expanded" && startHeightPx - dy > metrics.defaultPx * 0.72) {
      return "default";
    }
    return "dismiss";
  }

  const endHeight = startHeightPx - dy;
  const expandMidpoint = (metrics.defaultPx + metrics.expandedPx) / 2;
  const dismissThreshold =
    metrics.defaultPx -
    Math.max(DETENT_MIN_DISMISS_DRAG_PX, metrics.defaultPx * DETENT_DISMISS_RATIO);

  if (endHeight >= expandMidpoint) {
    return "expanded";
  }
  if (endHeight <= dismissThreshold) {
    return "dismiss";
  }
  return "default";
}
