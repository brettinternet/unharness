import { useEffect, useState } from "react";

export const STATE_DURATION_MS = 150;

export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Keeps an overlay or collapsible panel mounted long enough to run its
 * compositor exit transition (`<= 150ms`), then unmounts cleanly.
 * Under `prefers-reduced-motion: reduce`, mount/unmount is immediate.
 */
export function useAnimatedPresence(
  open: boolean,
  durationMs: number = STATE_DURATION_MS,
): { mounted: boolean; visible: boolean } {
  const [mounted, setMounted] = useState(open);
  const [visible, setVisible] = useState(open);

  useEffect(() => {
    if (open) {
      setMounted(true);
      if (prefersReducedMotion()) {
        setVisible(true);
        return;
      }
      let raf2 = 0;
      const raf1 = window.requestAnimationFrame(() => {
        raf2 = window.requestAnimationFrame(() => {
          setVisible(true);
        });
      });
      return () => {
        window.cancelAnimationFrame(raf1);
        if (raf2) window.cancelAnimationFrame(raf2);
      };
    }

    setVisible(false);
    if (!mounted) return;
    if (prefersReducedMotion() || durationMs <= 0) {
      setMounted(false);
      return;
    }
    const timer = window.setTimeout(() => {
      setMounted(false);
    }, durationMs);
    return () => window.clearTimeout(timer);
  }, [durationMs, mounted, open]);

  return { mounted: open || mounted, visible };
}
