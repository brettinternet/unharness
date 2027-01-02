import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  applyAppearancePreferences,
  applyTheme,
  getStoredDarkVariant,
  getStoredDensity,
  getStoredTextSize,
  getStoredTheme,
  getStoredThinkingVisibility,
  setDarkVariantPreference,
  setDensityPreference,
  setTextSizePreference,
  setThemePreference,
  setThinkingVisibilityPreference,
  subscribeThinkingVisibility,
  THINKING_VISIBILITY_STORAGE_KEY,
} from "../lib/theme";
import { transitionThemeChange } from "../lib/theme-transition";
import { stubProperty } from "./helpers/stub-property";

const g = globalThis as unknown as Record<string, unknown>;
let restoreGlobals: Array<() => void> = [];

interface FakeDoc {
  documentElement: {
    dataset: Record<string, string>;
    animate?: (...args: unknown[]) => unknown;
  };
  metas: { media: string; content: string }[];
  startViewTransition?: (cb: () => void) => { ready: Promise<void>; finished: Promise<void> };
}

beforeEach(() => {
  const store = new Map<string, string>();
  const metas = [
    { media: "(prefers-color-scheme: light)", content: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", content: "#0e1015" },
  ];
  restoreGlobals = [
    stubProperty(globalThis, "localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    }),
    stubProperty(globalThis, "document", {
      documentElement: { dataset: {} },
      querySelectorAll: () => metas,
      metas,
    }),
    stubProperty(globalThis, "window", {
      innerWidth: 1200,
      innerHeight: 800,
      matchMedia: () => ({ matches: false }),
    }),
  ];
});

afterEach(() => {
  for (const restore of restoreGlobals.reverse()) {
    restore();
  }
  restoreGlobals = [];
});

describe("theme preference", () => {
  test("persists light/dark, ignores junk, and system clears the override", () => {
    const root = (g.document as FakeDoc).documentElement;
    expect(getStoredTheme()).toBe("system");

    setThemePreference("dark");
    expect(getStoredTheme()).toBe("dark");
    expect(root.dataset.theme).toBe("dark");

    setThemePreference("system");
    expect(getStoredTheme()).toBe("system");
    expect(root.dataset.theme).toBeUndefined();

    (g.localStorage as Storage).setItem("unharness:theme", "neon");
    expect(getStoredTheme()).toBe("system");
  });

  test("theme-color meta follows override and restores per-scheme defaults for system", () => {
    const metas = (g.document as FakeDoc).metas;
    applyTheme("dark");
    expect(metas.map((m) => m.content)).toEqual(["#0e1015", "#0e1015"]);
    applyTheme("system");
    expect(metas.map((m) => m.content)).toEqual(["#ffffff", "#0e1015"]);
  });

  test("persists warm-dark variant, text size, and density and applies all on boot", () => {
    const doc = g.document as FakeDoc;
    const root = doc.documentElement;

    setThemePreference("dark");
    setDarkVariantPreference("warm");
    setTextSizePreference("large");
    setDensityPreference("compact");

    expect(getStoredDarkVariant()).toBe("warm");
    expect(getStoredTextSize()).toBe("large");
    expect(getStoredDensity()).toBe("compact");
    expect(root.dataset.darkVariant).toBe("warm");
    expect(root.dataset.textSize).toBe("large");
    expect(root.dataset.density).toBe("compact");
    expect(doc.metas.map((m) => m.content)).toEqual(["#151311", "#151311"]);

    // Reset DOM attributes and re-hydrate via applyAppearancePreferences()
    root.dataset = {};
    applyAppearancePreferences();
    expect(root.dataset.theme).toBe("dark");
    expect(root.dataset.darkVariant).toBe("warm");
    expect(root.dataset.textSize).toBe("large");
    expect(root.dataset.density).toBe("compact");

    // Returning to defaults clears dataset overrides
    setDarkVariantPreference("default");
    setTextSizePreference("default");
    setDensityPreference("comfortable");
    expect(root.dataset.darkVariant).toBeUndefined();
    expect(root.dataset.textSize).toBeUndefined();
    expect(root.dataset.density).toBeUndefined();
  });

  test("transitionThemeChange uses circular startViewTransition and skips under prefers-reduced-motion", async () => {
    const doc = g.document as FakeDoc;
    const animateCalls: unknown[][] = [];
    let vtCount = 0;

    doc.documentElement.animate = (...args: unknown[]) => {
      animateCalls.push(args);
      return {};
    };
    doc.startViewTransition = (cb: () => void) => {
      vtCount += 1;
      cb();
      return { ready: Promise.resolve(), finished: Promise.resolve() };
    };

    let ran = 0;
    transitionThemeChange(
      () => {
        ran += 1;
      },
      { x: 100, y: 200 },
    );
    await Promise.resolve();
    await Promise.resolve();

    expect(ran).toBe(1);
    expect(vtCount).toBe(1);
    expect(animateCalls).toHaveLength(1);
    const firstKeyframes = animateCalls[0]?.[0] as { clipPath?: string[] } | undefined;
    expect(String(firstKeyframes?.clipPath?.[0] ?? "")).toContain("circle(0px at 100px 200px)");
    expect(doc.documentElement.dataset.themeTransitioning).toBeUndefined();

    // Under prefers-reduced-motion, skip startViewTransition and apply immediately.
    g.window = {
      innerWidth: 1200,
      innerHeight: 800,
      matchMedia: (q: string) => ({ matches: q.includes("prefers-reduced-motion") }),
    };
    transitionThemeChange(
      () => {
        ran += 1;
      },
      { x: 100, y: 200 },
    );
    expect(ran).toBe(2);
    expect(vtCount).toBe(1);
  });

  test("persists thinking visibility preference (off / folded / open), ignores invalid values, and notifies subscribers", () => {
    expect(getStoredThinkingVisibility()).toBe("folded");

    let notifications = 0;
    const unsubscribe = subscribeThinkingVisibility(() => {
      notifications += 1;
    });

    setThinkingVisibilityPreference("open");
    expect(getStoredThinkingVisibility()).toBe("open");
    expect((g.localStorage as Storage).getItem(THINKING_VISIBILITY_STORAGE_KEY)).toBe("open");
    expect(notifications).toBe(1);

    setThinkingVisibilityPreference("off");
    expect(getStoredThinkingVisibility()).toBe("off");
    expect((g.localStorage as Storage).getItem(THINKING_VISIBILITY_STORAGE_KEY)).toBe("off");
    expect(notifications).toBe(2);

    // Returning to default "folded" clears the storage key.
    setThinkingVisibilityPreference("folded");
    expect(getStoredThinkingVisibility()).toBe("folded");
    expect((g.localStorage as Storage).getItem(THINKING_VISIBILITY_STORAGE_KEY)).toBeNull();
    expect(notifications).toBe(3);

    // Junk values fall back to default "folded".
    (g.localStorage as Storage).setItem(THINKING_VISIBILITY_STORAGE_KEY, "always");
    expect(getStoredThinkingVisibility()).toBe("folded");

    unsubscribe();
    setThinkingVisibilityPreference("open");
    expect(notifications).toBe(3);
  });
});
