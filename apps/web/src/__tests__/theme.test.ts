import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { applyTheme, getStoredTheme, setThemePreference } from "../lib/theme";

const g = globalThis as unknown as Record<string, unknown>;
const saved = { localStorage: g.localStorage, document: g.document };

interface FakeDoc {
  documentElement: { dataset: Record<string, string> };
  metas: { media: string; content: string }[];
}

beforeEach(() => {
  const store = new Map<string, string>();
  g.localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
  const metas = [
    { media: "(prefers-color-scheme: light)", content: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", content: "#0e1015" },
  ];
  g.document = {
    documentElement: { dataset: {} },
    querySelectorAll: () => metas,
    metas,
  };
});

afterEach(() => {
  g.localStorage = saved.localStorage;
  g.document = saved.document;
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
});
