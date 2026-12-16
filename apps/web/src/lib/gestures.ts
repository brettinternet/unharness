import type { TouchEvent as ReactTouchEvent } from "react";

export interface SwipeOptions {
  /** Minimum primary-axis travel in px (default: 56). */
  minDistance?: number;
  /** Minimum ratio of primary-axis to cross-axis travel (default: 1.4). */
  axisRatio?: number;
  /** Ignore horizontal swipes starting closer than this to the left viewport edge (protects iOS back swipe). */
  minStartX?: number;
  /** Skip horizontal swipes starting inside horizontally scrollable code/diff/input elements. */
  ignoreHorizontalTargets?: boolean;
  /** Optional guard checked at touch start (e.g. sheet scrollTop === 0 or !zoomed). */
  canStart?: (event: ReactTouchEvent<HTMLElement>) => boolean;
  onSwipeLeft?: () => void;
  onSwipeRight?: () => void;
  onSwipeDown?: () => void;
}

interface TouchOrigin {
  x: number;
  y: number;
  blockedHorizontal: boolean;
}

const HORIZONTAL_IGNORE_SELECTOR = "pre, code, input, textarea, [data-no-swipe]";

/**
 * Lightweight, zero-dependency single-finger touch swipe handler factory.
 * Returns React touch props (`onTouchStart`, `onTouchEnd`, `onTouchCancel`).
 */
export function createSwipeHandlers(options: SwipeOptions) {
  const minDistance = options.minDistance ?? 56;
  const axisRatio = options.axisRatio ?? 1.4;
  let origin: TouchOrigin | null = null;

  return {
    onTouchStart(event: ReactTouchEvent<HTMLElement>) {
      if (event.touches.length !== 1) {
        origin = null;
        return;
      }
      if (options.canStart && !options.canStart(event)) {
        origin = null;
        return;
      }
      const touch = event.touches[0];
      if (!touch) return;
      const target = event.target instanceof Element ? event.target : null;
      const blockedHorizontal =
        Boolean(options.ignoreHorizontalTargets) &&
        target !== null &&
        target.closest(HORIZONTAL_IGNORE_SELECTOR) !== null;
      origin = {
        x: touch.clientX,
        y: touch.clientY,
        blockedHorizontal,
      };
    },

    onTouchEnd(event: ReactTouchEvent<HTMLElement>) {
      const start = origin;
      origin = null;
      if (!start) return;
      const touch = event.changedTouches[0];
      if (!touch) return;

      const dx = touch.clientX - start.x;
      const dy = touch.clientY - start.y;
      const absX = Math.abs(dx);
      const absY = Math.abs(dy);

      if (!start.blockedHorizontal && absX >= minDistance && absX >= absY * axisRatio) {
        if (dx > 0 && options.onSwipeRight) {
          if (options.minStartX !== undefined && start.x < options.minStartX) {
            return;
          }
          options.onSwipeRight();
          return;
        }
        if (dx < 0 && options.onSwipeLeft) {
          options.onSwipeLeft();
          return;
        }
      }

      if (dy >= minDistance && absY >= absX * axisRatio && options.onSwipeDown) {
        options.onSwipeDown();
      }
    },

    onTouchCancel() {
      origin = null;
    },
  };
}
