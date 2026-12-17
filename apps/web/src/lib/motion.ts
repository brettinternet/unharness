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

/**
 * Ensures lazy-loaded panels always paint at least one closed frame before
 * transitioning to `data-state="open"`, even when the chunk resolves after the
 * parent's `useAnimatedPresence` has already flipped `visible` to `true`.
 *
 * Pass `skipInitialEnter: true` when a panel is already open on initial page
 * load (such as the desktop sidebar restored from localStorage) so it renders
 * immediately without animating in on cold load.
 */
export function useEnterTransition(
  visualState: "open" | "closed",
  skipInitialEnter = false,
): "open" | "closed" {
  const [entered, setEntered] = useState(
    () =>
      skipInitialEnter ||
      visualState === "closed" ||
      typeof window === "undefined" ||
      prefersReducedMotion(),
  );

  useEffect(() => {
    if (entered || visualState !== "open") return;
    if (prefersReducedMotion()) {
      setEntered(true);
      return;
    }
    let raf2 = 0;
    const raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => {
        setEntered(true);
      });
    });
    return () => {
      window.cancelAnimationFrame(raf1);
      if (raf2) window.cancelAnimationFrame(raf2);
    };
  }, [entered, visualState]);

  return visualState === "open" && entered ? "open" : "closed";
}
