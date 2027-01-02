/** Apart from `theme` so it loads with Settings, its only user. */

interface ViewTransitionLike {
  ready: Promise<void>;
  finished: Promise<void>;
}

/**
 * Runs a Light/Dark theme mutation inside a circular `document.startViewTransition` reveal
 * expanding from `origin` (tap/click point). Falls back to an immediate update when View
 * Transitions are unsupported or `prefers-reduced-motion: reduce` is active.
 */
export function transitionThemeChange(update: () => void, origin?: { x: number; y: number }): void {
  if (typeof document === "undefined") {
    update();
    return;
  }

  const reducedMotion =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const doc = document as Document & {
    startViewTransition?: (cb: () => void) => ViewTransitionLike;
  };

  if (reducedMotion || typeof doc.startViewTransition !== "function") {
    update();
    return;
  }

  const vw = typeof window !== "undefined" ? window.innerWidth : 0;
  const vh = typeof window !== "undefined" ? window.innerHeight : 0;
  const x = origin && Number.isFinite(origin.x) ? origin.x : vw / 2;
  const y = origin && Number.isFinite(origin.y) ? origin.y : vh / 2;
  const endRadius = Math.hypot(Math.max(x, vw - x), Math.max(y, vh - y));

  const root = document.documentElement;
  root.dataset.themeTransitioning = "true";

  const transition = doc.startViewTransition(() => {
    update();
  });

  void transition.ready
    .then(() => {
      if (typeof root.animate === "function") {
        root.animate(
          {
            clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${endRadius}px at ${x}px ${y}px)`],
          },
          {
            duration: 280,
            easing: "cubic-bezier(0.2, 0, 0, 1)",
            pseudoElement: "::view-transition-new(root)",
          },
        );
      }
    })
    .catch(() => {
      // Ignore aborted or skipped view transitions.
    });

  void transition.finished
    .catch(() => {
      // Ignore aborted transitions.
    })
    .finally(() => {
      delete root.dataset.themeTransitioning;
    });
}
