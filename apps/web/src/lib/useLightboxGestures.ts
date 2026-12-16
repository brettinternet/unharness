import {
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  clampLightboxPan,
  clampLightboxScale,
  computePinchTransform,
  type LightboxPoint,
  type LightboxTransform,
  MIN_LIGHTBOX_SCALE,
} from "./artifact-viewers";

export const DEFAULT_LIGHTBOX_TRANSFORM: LightboxTransform = { scale: 1, tx: 0, ty: 0 };

export interface UseLightboxGesturesOptions {
  active: boolean;
  onClose: () => void;
  onSwipePrev?: () => void;
  onSwipeNext?: () => void;
}

/**
 * Shared pinch-to-zoom, single-finger/mouse pan, double-tap zoom, wheel zoom, and
 * unzoomed swipe gestures for full-screen media lightboxes.
 *
 * Attaches native non-passive touch listeners to `stageRef` so mobile browsers do not
 * hijack two-finger pinch gestures into viewport-level zoom.
 */
export function useLightboxGestures({
  active,
  onClose,
  onSwipePrev,
  onSwipeNext,
}: UseLightboxGesturesOptions) {
  const [transform, setTransformState] = useState<LightboxTransform>(DEFAULT_LIGHTBOX_TRANSFORM);
  const transformRef = useRef<LightboxTransform>(DEFAULT_LIGHTBOX_TRANSFORM);
  const stageRef = useRef<HTMLDivElement | null>(null);

  const pinchStateRef = useRef<{
    initialTransform: LightboxTransform;
    initialPoints: [LightboxPoint, LightboxPoint];
  } | null>(null);
  const panStateRef = useRef<{
    startX: number;
    startY: number;
    initialTx: number;
    initialTy: number;
  } | null>(null);
  const unzoomedSwipeRef = useRef<{ startX: number; startY: number } | null>(null);
  const lastTapTimeRef = useRef(0);

  const setTransform = useCallback(
    (next: LightboxTransform | ((prev: LightboxTransform) => LightboxTransform)) => {
      setTransformState((prev) => {
        const resolved = typeof next === "function" ? next(prev) : next;
        transformRef.current = resolved;
        return resolved;
      });
    },
    [],
  );

  const resetTransform = useCallback(() => {
    setTransform(DEFAULT_LIGHTBOX_TRANSFORM);
  }, [setTransform]);

  const zoomed = transform.scale > MIN_LIGHTBOX_SCALE + 0.01;

  const toggleZoom = useCallback(() => {
    setTransform((prev) =>
      prev.scale > MIN_LIGHTBOX_SCALE + 0.01
        ? DEFAULT_LIGHTBOX_TRANSFORM
        : { scale: 2, tx: 0, ty: 0 },
    );
  }, [setTransform]);

  const getStageMetrics = useCallback(() => {
    const rect = stageRef.current?.getBoundingClientRect();
    const width = rect?.width || window.innerWidth || 360;
    const height = rect?.height || window.innerHeight || 640;
    const center: LightboxPoint = {
      x: (rect?.left ?? 0) + width / 2,
      y: (rect?.top ?? 0) + height / 2,
    };
    return { width, height, center };
  }, []);

  useEffect(() => {
    if (!active) return;
    const stage = stageRef.current;
    if (!stage) return;

    const onTouchStart = (event: TouchEvent) => {
      const current = transformRef.current;
      if (event.touches.length === 2) {
        const t0 = event.touches[0];
        const t1 = event.touches[1];
        if (!t0 || !t1) return;
        event.preventDefault();
        pinchStateRef.current = {
          initialTransform: current,
          initialPoints: [
            { x: t0.clientX, y: t0.clientY },
            { x: t1.clientX, y: t1.clientY },
          ],
        };
        panStateRef.current = null;
        unzoomedSwipeRef.current = null;
        return;
      }

      if (event.touches.length === 1) {
        const t0 = event.touches[0];
        if (!t0) return;
        pinchStateRef.current = null;

        if (current.scale > MIN_LIGHTBOX_SCALE + 0.01) {
          panStateRef.current = {
            startX: t0.clientX,
            startY: t0.clientY,
            initialTx: current.tx,
            initialTy: current.ty,
          };
          unzoomedSwipeRef.current = null;
        } else {
          panStateRef.current = null;
          unzoomedSwipeRef.current = { startX: t0.clientX, startY: t0.clientY };
        }
      }
    };

    const onTouchMove = (event: TouchEvent) => {
      if (event.touches.length === 2 && pinchStateRef.current) {
        const t0 = event.touches[0];
        const t1 = event.touches[1];
        if (!t0 || !t1) return;
        event.preventDefault();
        const { width, height, center } = getStageMetrics();
        const next = computePinchTransform({
          initialTransform: pinchStateRef.current.initialTransform,
          initialPoints: pinchStateRef.current.initialPoints,
          currentPoints: [
            { x: t0.clientX, y: t0.clientY },
            { x: t1.clientX, y: t1.clientY },
          ],
          stageCenter: center,
          stageWidth: width,
          stageHeight: height,
        });
        transformRef.current = next;
        setTransform(next);
        return;
      }

      if (event.touches.length === 1 && panStateRef.current) {
        const t0 = event.touches[0];
        if (!t0) return;
        event.preventDefault();
        const { width, height } = getStageMetrics();
        const pan = panStateRef.current;
        const dx = t0.clientX - pan.startX;
        const dy = t0.clientY - pan.startY;
        const current = transformRef.current;
        const clamped = clampLightboxPan(
          pan.initialTx + dx,
          pan.initialTy + dy,
          current.scale,
          width,
          height,
        );
        const next = { ...current, tx: clamped.tx, ty: clamped.ty };
        transformRef.current = next;
        setTransform(next);
      }
    };

    const onTouchEnd = (event: TouchEvent) => {
      const current = transformRef.current;
      if (event.touches.length === 1 && pinchStateRef.current) {
        pinchStateRef.current = null;
        const remaining = event.touches[0];
        if (remaining && current.scale > MIN_LIGHTBOX_SCALE + 0.01) {
          panStateRef.current = {
            startX: remaining.clientX,
            startY: remaining.clientY,
            initialTx: current.tx,
            initialTy: current.ty,
          };
        }
        return;
      }

      if (event.touches.length === 0) {
        pinchStateRef.current = null;
        panStateRef.current = null;

        const swipe = unzoomedSwipeRef.current;
        unzoomedSwipeRef.current = null;
        const changed = event.changedTouches[0];
        if (swipe && changed && current.scale <= MIN_LIGHTBOX_SCALE + 0.01) {
          const dx = changed.clientX - swipe.startX;
          const dy = changed.clientY - swipe.startY;
          if (dy > 64 && Math.abs(dy) > Math.abs(dx) * 1.4) {
            onClose();
            return;
          }
          if (Math.abs(dx) > 56 && Math.abs(dx) > Math.abs(dy) * 1.4) {
            if (dx < 0 && onSwipeNext) {
              onSwipeNext();
              return;
            }
            if (dx > 0 && onSwipePrev) {
              onSwipePrev();
              return;
            }
          }
          // Double-tap toggles zoom between 1x and 2x.
          if (Math.abs(dx) < 12 && Math.abs(dy) < 12) {
            const now = Date.now();
            if (now - lastTapTimeRef.current < 300) {
              lastTapTimeRef.current = 0;
              toggleZoom();
            } else {
              lastTapTimeRef.current = now;
            }
          }
        }
      }
    };

    stage.addEventListener("touchstart", onTouchStart, { passive: false });
    stage.addEventListener("touchmove", onTouchMove, { passive: false });
    stage.addEventListener("touchend", onTouchEnd);
    stage.addEventListener("touchcancel", onTouchEnd);
    return () => {
      stage.removeEventListener("touchstart", onTouchStart);
      stage.removeEventListener("touchmove", onTouchMove);
      stage.removeEventListener("touchend", onTouchEnd);
      stage.removeEventListener("touchcancel", onTouchEnd);
    };
  }, [active, getStageMetrics, onClose, onSwipeNext, onSwipePrev, setTransform, toggleZoom]);

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.pointerType === "touch" || !zoomed || event.button !== 0) return;
      panStateRef.current = {
        startX: event.clientX,
        startY: event.clientY,
        initialTx: transform.tx,
        initialTy: transform.ty,
      };
      event.currentTarget.setPointerCapture?.(event.pointerId);
    },
    [transform.tx, transform.ty, zoomed],
  );

  const onPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.pointerType === "touch" || !panStateRef.current) return;
      const { width, height } = getStageMetrics();
      const dx = event.clientX - panStateRef.current.startX;
      const dy = event.clientY - panStateRef.current.startY;
      setTransform((prev) => {
        const clamped = clampLightboxPan(
          panStateRef.current ? panStateRef.current.initialTx + dx : prev.tx,
          panStateRef.current ? panStateRef.current.initialTy + dy : prev.ty,
          prev.scale,
          width,
          height,
        );
        return { ...prev, tx: clamped.tx, ty: clamped.ty };
      });
    },
    [getStageMetrics, setTransform],
  );

  const onPointerUp = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "touch") return;
    panStateRef.current = null;
  }, []);

  const onWheel = useCallback(
    (event: ReactWheelEvent<HTMLDivElement>) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const { width, height } = getStageMetrics();
      const factor = event.deltaY < 0 ? 1.15 : 0.87;
      setTransform((prev) => {
        const nextScale = clampLightboxScale(prev.scale * factor);
        const clamped = clampLightboxPan(prev.tx, prev.ty, nextScale, width, height);
        return { scale: nextScale, tx: clamped.tx, ty: clamped.ty };
      });
    },
    [getStageMetrics, setTransform],
  );

  return {
    stageRef,
    transform,
    zoomed,
    toggleZoom,
    resetTransform,
    stageHandlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel: onPointerUp,
      onWheel,
    },
  };
}
