import type { TouchEvent as ReactTouchEvent } from "react";

export interface SwipeOptions {
  /** Minimum primary-axis travel in px (default: 56). */
  minDistance?: number;
  /** Minimum ratio of primary-axis to cross-axis travel (default: 1.4). */
  axisRatio?: number;
  /** Ignore horizontal swipes starting closer than this to the left viewport edge (protects iOS back swipe). */
  minStartX?: number | (() => number);
  /** Skip horizontal swipes starting inside horizontally scrollable code/diff/input elements. */
  ignoreHorizontalTargets?: boolean;
  /** Optional guard checked at touch start (e.g. sheet scrollTop === 0 or !zoomed). */
  canStart?: (event: ReactTouchEvent<HTMLElement>) => boolean;
  onSwipeLeft?: () => void;
  onSwipeRight?: () => void;
  onSwipeDown?: () => void;
}

export interface InteractiveDragOptions {
  axis: "x" | "y";
  /**
   * `"positive"` tracks increasing coordinates (swipe right on `x`, swipe down on `y`).
   * `"negative"` tracks decreasing coordinates (swipe left on `x`, swipe up on `y`).
   */
  direction: "positive" | "negative";
  /** Maximum drag distance in px used to clamp `offsetPx` and compute `progress` (0..1). */
  getMaxDistance: () => number;
  /** Ignore horizontal drags starting closer than this to the left viewport edge. */
  minStartX?: number | (() => number);
  /** Skip drags starting inside horizontally scrollable code/diff/input elements. */
  ignoreHorizontalTargets?: boolean;
  /** Optional guard checked at touch start (e.g. sheet scrollTop === 0). */
  canStart?: (event: ReactTouchEvent<HTMLElement>) => boolean;
  /** Movement in px before locking drag vs native scroll (default: 10). */
  lockDistance?: number;
  /** Minimum ratio of primary-axis to cross-axis travel to lock (default: 1.2). */
  axisRatio?: number;
  /** Minimum distance ratio (0..1) of maxDistance to commit on release (default: 0.3). */
  commitRatio?: number;
  /** Minimum distance in px to commit when no `touchmove` occurred (default: 56). */
  minFlickDistance?: number;
  /** Minimum release velocity in px/ms to commit a fast flick (default: 0.35). */
  velocityThreshold?: number;
  /**
   * Optional live visual offset in px along the drag direction (0..maxDistance),
   * e.g. read via `readElementTransformOffset` on drag start so grabbing an animating
   * drawer, Settings view, or bottom sheet mid-transition picks up without jumping.
   */
  getInitialOffset?: () => number;
  onDragStart?: (offsetPx: number, progress: number) => void;
  onDragMove: (offsetPx: number, progress: number) => void;
  onDragEnd: (committed: boolean, offsetPx: number, progress: number) => void;
}

interface TouchOrigin {
  x: number;
  y: number;
  blockedHorizontal: boolean;
}

interface DragState {
  startX: number;
  startY: number;
  startTime: number;
  initialOffset: number;
  lastPrimary: number;
  lastTime: number;
  velocity: number;
  maxDistance: number;
  phase: "pending" | "active" | "rejected";
  moved: boolean;
}

const HORIZONTAL_IGNORE_SELECTOR = "pre, code, input, textarea, [data-no-swipe]";
const BROWSER_LEFT_EDGE_GUARD_PX = 16;

/** Returns true when running as an installed Home Screen / standalone PWA. */
export function isStandalonePwa(): boolean {
  if (typeof window === "undefined") return false;
  if (
    typeof window.matchMedia === "function" &&
    window.matchMedia("(display-mode: standalone)").matches
  ) {
    return true;
  }
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return nav.standalone === true;
}

/**
 * Left-edge swipe guard in px: `0` in standalone PWA mode (no browser back-swipe
 * history to collide with) and `16` in browser tabs to leave Safari's edge gesture intact.
 */
export function getEdgeSwipeGuardPx(): number {
  return isStandalonePwa() ? 0 : BROWSER_LEFT_EDGE_GUARD_PX;
}

function resolveMinStartX(minStartX: number | (() => number) | undefined): number | undefined {
  if (minStartX === undefined) return undefined;
  return typeof minStartX === "function" ? minStartX() : minStartX;
}

/**
 * Read an element's live computed CSS transform translation in px along `axis`
 * via `DOMMatrixReadOnly`, so grabbing an animating drawer, Settings view, or sheet
 * mid-transition picks up from its current visual position without jumping.
 */
export function readElementTransformOffset(
  element: Element | null | undefined,
  axis: "x" | "y",
): number {
  if (!element || typeof window === "undefined" || typeof window.getComputedStyle !== "function") {
    return 0;
  }
  const transform = window.getComputedStyle(element).transform;
  if (!transform || transform === "none") {
    return 0;
  }
  if (typeof DOMMatrixReadOnly !== "function") {
    return 0;
  }
  try {
    const matrix = new DOMMatrixReadOnly(transform);
    const value = axis === "x" ? matrix.m41 : matrix.m42;
    return Number.isFinite(value) ? value : 0;
  } catch {
    return 0;
  }
}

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
          const guard = resolveMinStartX(options.minStartX);
          if (guard !== undefined && start.x < guard) {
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

/**
 * Ref-driven single-finger interactive drag handler factory.
 * Tracks 1:1 finger position via `onDragMove` (no React state updates per frame),
 * locks axis early so native scrolling stays smooth, and still handles quick flicks
 * or synthetic touchstart->touchend sequences without intermediate touchmove events.
 */
export function createInteractiveDragHandlers(options: InteractiveDragOptions) {
  const lockDistance = options.lockDistance ?? 10;
  const axisRatio = options.axisRatio ?? 1.2;
  const commitRatio = options.commitRatio ?? 0.3;
  const minFlickDistance = options.minFlickDistance ?? 56;
  const velocityThreshold = options.velocityThreshold ?? 0.35;
  const sign = options.direction === "positive" ? 1 : -1;

  let state: DragState | null = null;

  const getPrimaryDelta = (clientX: number, clientY: number, current: DragState): number =>
    options.axis === "x" ? (clientX - current.startX) * sign : (clientY - current.startY) * sign;

  const getCrossDelta = (clientX: number, clientY: number, current: DragState): number =>
    options.axis === "x" ? Math.abs(clientY - current.startY) : Math.abs(clientX - current.startX);

  const nowMs = (): number =>
    typeof performance !== "undefined" && typeof performance.now === "function"
      ? performance.now()
      : Date.now();

  return {
    onTouchStart(event: ReactTouchEvent<HTMLElement>) {
      if (event.touches.length !== 1) {
        state = null;
        return;
      }
      if (options.canStart && !options.canStart(event)) {
        state = null;
        return;
      }
      const touch = event.touches[0];
      if (!touch) return;

      if (options.axis === "x") {
        const guard = resolveMinStartX(options.minStartX);
        if (guard !== undefined && options.direction === "positive" && touch.clientX < guard) {
          state = null;
          return;
        }
        if (options.ignoreHorizontalTargets) {
          const target = event.target instanceof Element ? event.target : null;
          if (target !== null && target.closest(HORIZONTAL_IGNORE_SELECTOR) !== null) {
            state = null;
            return;
          }
        }
      }

      const maxDistance = Math.max(1, options.getMaxDistance());
      const rawInitial = options.getInitialOffset ? options.getInitialOffset() : 0;
      const initialOffset = Number.isFinite(rawInitial)
        ? Math.max(0, Math.min(maxDistance, rawInitial))
        : 0;
      const now = nowMs();
      state = {
        startX: touch.clientX,
        startY: touch.clientY,
        startTime: now,
        initialOffset,
        lastPrimary: initialOffset,
        lastTime: now,
        velocity: 0,
        maxDistance,
        phase: "pending",
        moved: false,
      };
    },

    onTouchMove(event: ReactTouchEvent<HTMLElement>) {
      if (!state || state.phase === "rejected") return;
      if (event.touches.length !== 1) {
        if (state.phase === "active") {
          options.onDragEnd(false, 0, 0);
        }
        state = null;
        return;
      }
      const touch = event.touches[0];
      if (!touch) return;

      const primary = getPrimaryDelta(touch.clientX, touch.clientY, state);
      const cross = getCrossDelta(touch.clientX, touch.clientY, state);
      state.moved = true;

      if (state.phase === "pending") {
        const travel = Math.hypot(primary, cross);
        if (travel < lockDistance) return;
        const directionalOk =
          state.initialOffset > 0
            ? Math.abs(primary) >= cross * axisRatio
            : primary > 0 && primary >= cross * axisRatio;
        if (directionalOk) {
          state.phase = "active";
          options.onDragStart?.(state.initialOffset, state.initialOffset / state.maxDistance);
        } else {
          state.phase = "rejected";
          return;
        }
      }

      const clamped = Math.max(0, Math.min(state.maxDistance, state.initialOffset + primary));
      const now = nowMs();
      const dt = now - state.lastTime;
      if (dt >= 8) {
        state.velocity = (clamped - state.lastPrimary) / dt;
        state.lastPrimary = clamped;
        state.lastTime = now;
      }

      options.onDragMove(clamped, clamped / state.maxDistance);
    },

    onTouchEnd(event: ReactTouchEvent<HTMLElement>) {
      const current = state;
      state = null;
      if (!current || current.phase === "rejected") return;

      const touch = event.changedTouches[0];
      if (!touch) {
        if (current.phase === "active") {
          options.onDragEnd(false, 0, 0);
        }
        return;
      }

      const primary = getPrimaryDelta(touch.clientX, touch.clientY, current);
      const cross = getCrossDelta(touch.clientX, touch.clientY, current);
      const clamped = Math.max(0, Math.min(current.maxDistance, current.initialOffset + primary));
      const progress = clamped / current.maxDistance;

      if (current.phase === "active") {
        const committed =
          current.velocity <= -velocityThreshold
            ? false
            : progress >= commitRatio ||
              (clamped >= lockDistance * 2 && current.velocity >= velocityThreshold);
        options.onDragEnd(committed, clamped, progress);
        return;
      }

      // Fast flick or synthetic touchstart->touchend without intermediate touchmove events.
      if (!current.moved && primary >= minFlickDistance && primary >= cross * axisRatio) {
        options.onDragEnd(true, clamped, progress);
      }
    },

    onTouchCancel() {
      const current = state;
      state = null;
      if (current?.phase === "active") {
        options.onDragEnd(false, 0, 0);
      }
    },
  };
}

const STANDALONE_EDGE_SKIP_SELECTOR =
  'button, a, input, textarea, select, label, [role="button"], [data-no-swipe], header';
const STANDALONE_EDGE_GUARD_WIDTH_PX = 28;

/**
 * Prevent iOS standalone PWA (`WKWebView`) from hijacking left-edge swipes as native
 * back-history navigation (for example after a Declarative Web Push notification navigates
 * the window to `/s/<session>/<target>`), so our interactive sidebar drawer drag wins instead.
 *
 * Touch events still propagate normally to React's `onTouchStart`/`onTouchMove`/`onTouchEnd`.
 */
export function attachStandaloneEdgeSwipeGuard(
  element: HTMLElement,
  options: {
    edgeWidthPx?: number;
    isEnabled: () => boolean;
  },
): () => void {
  const edgeWidthPx = options.edgeWidthPx ?? STANDALONE_EDGE_GUARD_WIDTH_PX;

  const onTouchStart = (event: TouchEvent) => {
    if (!event.cancelable || event.touches.length !== 1 || !options.isEnabled()) {
      return;
    }
    const touch = event.touches[0];
    if (!touch || touch.clientX > edgeWidthPx) {
      return;
    }
    const target =
      typeof Element !== "undefined" && event.target instanceof Element ? event.target : null;
    if (target?.closest(STANDALONE_EDGE_SKIP_SELECTOR)) {
      return;
    }
    event.preventDefault();
  };

  element.addEventListener("touchstart", onTouchStart, { passive: false });
  return () => {
    element.removeEventListener("touchstart", onTouchStart);
  };
}
