export type ThemePreference = "system" | "light" | "dark";
export type DarkVariant = "default" | "warm";
export type TextSizePreference = "small" | "default" | "large";
export type DensityPreference = "comfortable" | "compact";
export type ThinkingVisibilityPreference = "off" | "folded" | "open";

export const THEME_STORAGE_KEY = "unharness:theme";
export const DARK_VARIANT_STORAGE_KEY = "unharness:dark-variant";
export const TEXT_SIZE_STORAGE_KEY = "unharness:text-size";
export const DENSITY_STORAGE_KEY = "unharness:density";
export const THINKING_VISIBILITY_STORAGE_KEY = "unharness:thinking-visibility";
export const RUN_TELEMETRY_STORAGE_KEY = "unharness:run-telemetry";

const thinkingVisibilityListeners = new Set<() => void>();
const runTelemetryListeners = new Set<() => void>();

const THEME_COLORS = {
  light: "#ffffff",
  dark: "#0e1015",
  warmDark: "#151311",
} as const;

export function getStoredTheme(): ThemePreference {
  try {
    const value = localStorage.getItem(THEME_STORAGE_KEY);
    return value === "light" || value === "dark" ? value : "system";
  } catch {
    return "system";
  }
}

export function getStoredDarkVariant(): DarkVariant {
  try {
    return localStorage.getItem(DARK_VARIANT_STORAGE_KEY) === "warm" ? "warm" : "default";
  } catch {
    return "default";
  }
}

export function getStoredTextSize(): TextSizePreference {
  try {
    const value = localStorage.getItem(TEXT_SIZE_STORAGE_KEY);
    return value === "small" || value === "large" ? value : "default";
  } catch {
    return "default";
  }
}

export function getStoredDensity(): DensityPreference {
  try {
    return localStorage.getItem(DENSITY_STORAGE_KEY) === "compact" ? "compact" : "comfortable";
  } catch {
    return "comfortable";
  }
}

export function getStoredThinkingVisibility(): ThinkingVisibilityPreference {
  try {
    const value = localStorage.getItem(THINKING_VISIBILITY_STORAGE_KEY);
    return value === "off" || value === "open" ? value : "folded";
  } catch {
    return "folded";
  }
}

export function setThinkingVisibilityPreference(visibility: ThinkingVisibilityPreference): void {
  try {
    if (visibility === "folded") {
      localStorage.removeItem(THINKING_VISIBILITY_STORAGE_KEY);
    } else {
      localStorage.setItem(THINKING_VISIBILITY_STORAGE_KEY, visibility);
    }
  } catch {
    // Storage unavailable: listeners still receive the in-memory update.
  }
  for (const listener of thinkingVisibilityListeners) {
    listener();
  }
}

export function subscribeThinkingVisibility(listener: () => void): () => void {
  thinkingVisibilityListeners.add(listener);
  if (typeof window === "undefined" || typeof window.addEventListener !== "function") {
    return () => {
      thinkingVisibilityListeners.delete(listener);
    };
  }
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === THINKING_VISIBILITY_STORAGE_KEY) {
      listener();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    thinkingVisibilityListeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function getStoredRunTelemetry(): boolean {
  try {
    return localStorage.getItem(RUN_TELEMETRY_STORAGE_KEY) !== "off";
  } catch {
    return true;
  }
}

export function setRunTelemetryPreference(enabled: boolean): void {
  try {
    if (enabled) {
      localStorage.removeItem(RUN_TELEMETRY_STORAGE_KEY);
    } else {
      localStorage.setItem(RUN_TELEMETRY_STORAGE_KEY, "off");
    }
  } catch {
    // Storage unavailable: listeners still receive the in-memory update.
  }
  for (const listener of runTelemetryListeners) {
    listener();
  }
}

export function subscribeRunTelemetry(listener: () => void): () => void {
  runTelemetryListeners.add(listener);
  if (typeof window === "undefined" || typeof window.addEventListener !== "function") {
    return () => {
      runTelemetryListeners.delete(listener);
    };
  }
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === RUN_TELEMETRY_STORAGE_KEY) {
      listener();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    runTelemetryListeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

function syncThemeColorMetas(theme: ThemePreference, darkVariant: DarkVariant): void {
  if (typeof document === "undefined") return;
  const darkColor = darkVariant === "warm" ? THEME_COLORS.warmDark : THEME_COLORS.dark;
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
    const scheme = theme === "system" ? (meta.media.includes("dark") ? "dark" : "light") : theme;
    meta.content = scheme === "dark" ? darkColor : THEME_COLORS.light;
  }
}

/** Applies the override to `<html data-theme>` and `<meta name="theme-color">`; `system` clears it. */
export function applyTheme(theme: ThemePreference, darkVariant = getStoredDarkVariant()): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (theme === "system") {
    delete root.dataset.theme;
  } else {
    root.dataset.theme = theme;
  }
  syncThemeColorMetas(theme, darkVariant);
}

export function setThemePreference(theme: ThemePreference): void {
  try {
    if (theme === "system") {
      localStorage.removeItem(THEME_STORAGE_KEY);
    } else {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    }
  } catch {
    // Storage unavailable: the override still applies for this page load.
  }
  applyTheme(theme);
}

export function applyDarkVariant(variant: DarkVariant, theme = getStoredTheme()): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (variant === "warm") {
    root.dataset.darkVariant = "warm";
  } else {
    delete root.dataset.darkVariant;
  }
  syncThemeColorMetas(theme, variant);
}

export function setDarkVariantPreference(variant: DarkVariant): void {
  try {
    if (variant === "default") {
      localStorage.removeItem(DARK_VARIANT_STORAGE_KEY);
    } else {
      localStorage.setItem(DARK_VARIANT_STORAGE_KEY, variant);
    }
  } catch {
    // Storage unavailable: the override still applies for this page load.
  }
  applyDarkVariant(variant);
}

export function applyTextSize(size: TextSizePreference): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (size === "default") {
    delete root.dataset.textSize;
  } else {
    root.dataset.textSize = size;
  }
}

export function setTextSizePreference(size: TextSizePreference): void {
  try {
    if (size === "default") {
      localStorage.removeItem(TEXT_SIZE_STORAGE_KEY);
    } else {
      localStorage.setItem(TEXT_SIZE_STORAGE_KEY, size);
    }
  } catch {
    // Storage unavailable: the override still applies for this page load.
  }
  applyTextSize(size);
}

export function applyDensity(density: DensityPreference): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (density === "compact") {
    root.dataset.density = "compact";
  } else {
    delete root.dataset.density;
  }
}

export function setDensityPreference(density: DensityPreference): void {
  try {
    if (density === "comfortable") {
      localStorage.removeItem(DENSITY_STORAGE_KEY);
    } else {
      localStorage.setItem(DENSITY_STORAGE_KEY, density);
    }
  } catch {
    // Storage unavailable: the override still applies for this page load.
  }
  applyDensity(density);
}

/** Applies all persisted reading appearance preferences synchronously before first paint. */
export function applyAppearancePreferences(): void {
  const theme = getStoredTheme();
  const darkVariant = getStoredDarkVariant();
  applyTheme(theme, darkVariant);
  applyDarkVariant(darkVariant, theme);
  applyTextSize(getStoredTextSize());
  applyDensity(getStoredDensity());
}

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
