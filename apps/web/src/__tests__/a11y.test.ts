import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  focusNeedsYouDock,
  formatAltShortcut,
  formatPrimaryShortcut,
  getPaletteShortcutLabel,
  getSettingsShortcutLabel,
  isFnModifierActive,
  isPrimaryShortcutModifier,
} from "../lib/a11y";
import { trapTabKey } from "../lib/focus-trap";
import { isSettingsShortcut } from "../lib/useShellEnvironment";

describe("a11y focus trap and dock focus helpers", () => {
  test("trapTabKey wraps Tab forward/backward and pulls external focus inside container", () => {
    const prevDocument = globalThis.document;
    const prevHTMLElement = globalThis.HTMLElement;
    try {
      class FakeHTMLElement {
        id: string;
        hidden: boolean;
        tabIndex: number;
        constructor(id: string, hidden = false, tabIndex = 0) {
          this.id = id;
          this.hidden = hidden;
          this.tabIndex = tabIndex;
        }
        focus() {
          (globalThis as { document?: { activeElement: unknown } }).document = {
            activeElement: this,
          };
        }
        closest() {
          return null;
        }
      }
      (globalThis as unknown as { HTMLElement: typeof FakeHTMLElement }).HTMLElement =
        FakeHTMLElement;

      const first = new FakeHTMLElement("first");
      const middle = new FakeHTMLElement("middle");
      const last = new FakeHTMLElement("last");
      const hidden = new FakeHTMLElement("hidden", true);
      const outside = new FakeHTMLElement("outside");

      const container = Object.assign(new FakeHTMLElement("container", false, -1), {
        querySelectorAll: () => [first, middle, hidden, last],
        contains: (node: unknown) => node === first || node === middle || node === last,
      }) as unknown as HTMLElement;

      const makeTabEvent = (shiftKey = false) => {
        let prevented = false;
        return {
          key: "Tab",
          shiftKey,
          altKey: false,
          ctrlKey: false,
          metaKey: false,
          preventDefault: () => {
            prevented = true;
          },
          get prevented() {
            return prevented;
          },
        };
      };

      // Focus outside -> Tab pulls to first
      outside.focus();
      const pullFwd = makeTabEvent(false);
      expect(trapTabKey(pullFwd as unknown as KeyboardEvent, container)).toBe(true);
      expect(pullFwd.prevented).toBe(true);
      expect(globalThis.document.activeElement).toBe(first as unknown as Element);

      // On first -> Shift+Tab wraps to last
      const wrapBack = makeTabEvent(true);
      expect(trapTabKey(wrapBack as unknown as KeyboardEvent, container)).toBe(true);
      expect(wrapBack.prevented).toBe(true);
      expect(globalThis.document.activeElement).toBe(last as unknown as Element);

      // On last -> Tab wraps to first
      const wrapFwd = makeTabEvent(false);
      expect(trapTabKey(wrapFwd as unknown as KeyboardEvent, container)).toBe(true);
      expect(wrapFwd.prevented).toBe(true);
      expect(globalThis.document.activeElement).toBe(first as unknown as Element);

      // On middle -> Tab passes through normally
      middle.focus();
      const passThrough = makeTabEvent(false);
      expect(trapTabKey(passThrough as unknown as KeyboardEvent, container)).toBe(false);
      expect(passThrough.prevented).toBe(false);
    } finally {
      (globalThis as unknown as { document: Document }).document = prevDocument;
      (globalThis as unknown as { HTMLElement: typeof HTMLElement }).HTMLElement = prevHTMLElement;
    }
  });

  test("focusNeedsYouDock focuses the first navigable dock item or returns false when absent", () => {
    let focused = false;
    let scrolled = false;
    const dockItem = {
      focus: () => {
        focused = true;
      },
      scrollIntoView: () => {
        scrolled = true;
      },
    } as unknown as HTMLElement;

    const presentRoot = {
      querySelector: (selector: string) =>
        selector === '[data-region="dock"] [data-dock-nav-item="true"]' ? dockItem : null,
    } as unknown as Document;

    expect(focusNeedsYouDock(presentRoot)).toBe(true);
    expect(focused).toBe(true);
    expect(scrolled).toBe(true);

    const emptyRoot = {
      querySelector: () => null,
    } as unknown as Document;
    expect(focusNeedsYouDock(emptyRoot)).toBe(false);
  });
});

describe("iOS Safari input auto-zoom invariants", () => {
  test("coarse-pointer >=16px input floor in tokens.css is unlayered so it overrides Tailwind utilities", () => {
    const css = readFileSync(resolve(import.meta.dirname, "../styles/tokens.css"), "utf8");
    const baseLayerStart = css.indexOf("@layer base");
    expect(baseLayerStart).toBeGreaterThan(-1);

    // Find the matching closing brace for `@layer base { ... }`.
    let depth = 0;
    let baseLayerEnd = -1;
    for (let i = css.indexOf("{", baseLayerStart); i < css.length; i += 1) {
      if (css[i] === "{") depth += 1;
      else if (css[i] === "}") {
        depth -= 1;
        if (depth === 0) {
          baseLayerEnd = i;
          break;
        }
      }
    }
    expect(baseLayerEnd).toBeGreaterThan(baseLayerStart);

    const guardIndex = css.indexOf("@media (pointer: coarse)");
    expect(guardIndex).toBeGreaterThan(baseLayerEnd);
    expect(css.slice(guardIndex, guardIndex + 400)).toContain("font-size: max(1rem, 16px)");
  });

  test("every text-entry input, textarea, and select in components uses text-base (not text-sm/text-xs)", () => {
    const componentsDir = resolve(import.meta.dirname, "../components");
    const nonTextTypes = new Set([
      "checkbox",
      "radio",
      "range",
      "file",
      "button",
      "submit",
      "reset",
      "hidden",
      "color",
    ]);
    const violations: string[] = [];

    // Strip block and line comments, then scan JSX opening tags respecting `{...}` expressions.
    const extractOpeningTags = (source: string): Array<{ tagName: string; attrs: string }> => {
      const stripped = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");
      const tags: Array<{ tagName: string; attrs: string }> = [];
      const startRe = /<(input|textarea|select)(?=[\s/>])/g;
      for (const match of stripped.matchAll(startRe)) {
        const tagName = match[1];
        if (!tagName || match.index === undefined) continue;
        let i = match.index + tagName.length + 1;
        let braceDepth = 0;
        let quote: string | null = null;
        while (i < stripped.length) {
          const ch = stripped[i];
          if (quote) {
            if (ch === "\\" && quote !== "`") {
              i += 2;
              continue;
            }
            if (ch === quote) quote = null;
          } else if (ch === '"' || ch === "'" || ch === "`") {
            quote = ch;
          } else if (ch === "{") {
            braceDepth += 1;
          } else if (ch === "}") {
            braceDepth = Math.max(0, braceDepth - 1);
          } else if (ch === ">" && braceDepth === 0) {
            tags.push({ tagName, attrs: stripped.slice(match.index + tagName.length + 1, i) });
            break;
          }
          i += 1;
        }
      }
      return tags;
    };

    for (const entry of readdirSync(componentsDir)) {
      if (!entry.endsWith(".tsx")) continue;
      const source = readFileSync(resolve(componentsDir, entry), "utf8");
      for (const { tagName, attrs } of extractOpeningTags(source)) {
        if (tagName === "input") {
          const typeMatch = /\btype=["']([^"']+)["']/.exec(attrs);
          if (typeMatch?.[1] && nonTextTypes.has(typeMatch[1])) continue;
        }
        const classMatch = /\bclassName=(?:"([^"]*)"|'([^']*)'|\{`([^`]*)`\})/.exec(attrs);
        const classText = classMatch?.[1] ?? classMatch?.[2] ?? classMatch?.[3] ?? "";
        if (
          /(?:^|\s)text-(?:xs|sm)(?:\s|$)/.test(classText) ||
          !/(?:^|\s)text-base(?:\s|$)/.test(classText)
        ) {
          violations.push(`${entry}: <${tagName}> must use text-base (got "${classText.trim()}")`);
        }
      }
    }

    expect(violations).toEqual([]);
  });
});

describe("Settings keyboard shortcut matching and platform label", () => {
  const keyEvent = (
    overrides: Partial<
      Pick<KeyboardEvent, "metaKey" | "ctrlKey" | "shiftKey" | "altKey" | "key" | "code">
    >,
  ) => ({
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    key: "",
    code: "",
    ...overrides,
  });

  test("matches Cmd+Shift+, on macOS, Ctrl+, and Ctrl+Shift+, on Windows/Linux, without layout collisions", () => {
    // macOS Cmd+Shift+, (US keyboard emits "<" with code "Comma"; ISO/German emits ";" with code "Comma")
    expect(
      isSettingsShortcut(keyEvent({ metaKey: true, shiftKey: true, key: "<", code: "Comma" })),
    ).toBe(true);
    expect(
      isSettingsShortcut(keyEvent({ metaKey: true, shiftKey: true, key: ",", code: "Comma" })),
    ).toBe(true);
    expect(
      isSettingsShortcut(keyEvent({ metaKey: true, shiftKey: true, key: ";", code: "Comma" })),
    ).toBe(true);
    // Dvorak Cmd+Shift+, emits "<" with code "KeyW"
    expect(
      isSettingsShortcut(keyEvent({ metaKey: true, shiftKey: true, key: "<", code: "KeyW" })),
    ).toBe(true);

    // Windows/Linux Ctrl+, and Ctrl+Shift+,
    expect(isSettingsShortcut(keyEvent({ ctrlKey: true, key: ",", code: "Comma" }))).toBe(true);
    expect(isSettingsShortcut(keyEvent({ ctrlKey: true, key: ",", code: "KeyW" }))).toBe(true);
    expect(
      isSettingsShortcut(keyEvent({ ctrlKey: true, shiftKey: true, key: "<", code: "Comma" })),
    ).toBe(true);

    // Must not match Cmd+, (reserved by macOS browsers), Alt-modified combos, or Dvorak Cmd+Shift+W / Ctrl+W
    expect(isSettingsShortcut(keyEvent({ metaKey: true, key: ",", code: "Comma" }))).toBe(false);
    expect(
      isSettingsShortcut(keyEvent({ ctrlKey: true, altKey: true, key: ",", code: "Comma" })),
    ).toBe(false);
    expect(
      isSettingsShortcut(keyEvent({ metaKey: true, shiftKey: true, key: "W", code: "Comma" })),
    ).toBe(false);
    expect(isSettingsShortcut(keyEvent({ ctrlKey: true, key: "w", code: "Comma" }))).toBe(false);
  });

  test("formats shortcut labels for Apple vs Windows/Linux platforms", () => {
    expect(getPaletteShortcutLabel("MacIntel")).toBe("⌘K");
    expect(getPaletteShortcutLabel("Win32")).toBe("Ctrl+K");
    expect(getPaletteShortcutLabel("Linux x86_64")).toBe("Ctrl+K");

    expect(formatPrimaryShortcut("K", "MacIntel")).toBe("Cmd+K");
    expect(formatPrimaryShortcut("K", "Win32")).toBe("Ctrl+K");
    expect(formatPrimaryShortcut("Shift+L", "Linux x86_64")).toBe("Ctrl+Shift+L");

    expect(formatAltShortcut("Enter", "MacIntel")).toBe("Opt+Enter");
    expect(formatAltShortcut("Enter", "Win32")).toBe("Alt+Enter");

    expect(getSettingsShortcutLabel("MacIntel")).toBe("Cmd+Shift+,");
    expect(getSettingsShortcutLabel("Win32")).toBe("Ctrl+,");
    expect(getSettingsShortcutLabel("Linux x86_64")).toBe("Ctrl+,");
  });

  test("primary shortcut modifier respects platform and ignores Fn-modified OS chords", () => {
    const fnActive = { getModifierState: (k: string) => k === "Fn" };
    const fnInactive = { getModifierState: () => false };

    // macOS: Cmd matches; Ctrl (including macOS Sequoia Fn+Ctrl+F) does not
    expect(isPrimaryShortcutModifier({ metaKey: true, ctrlKey: false }, "MacIntel")).toBe(true);
    expect(isPrimaryShortcutModifier({ metaKey: false, ctrlKey: true }, "MacIntel")).toBe(false);
    expect(isPrimaryShortcutModifier({ metaKey: true, ctrlKey: true }, "MacIntel")).toBe(false);
    expect(
      isPrimaryShortcutModifier({ metaKey: true, ctrlKey: false, ...fnActive }, "MacIntel"),
    ).toBe(false);

    // Windows/Linux: Ctrl matches; Meta/Super does not
    expect(isPrimaryShortcutModifier({ metaKey: false, ctrlKey: true }, "Linux x86_64")).toBe(true);
    expect(isPrimaryShortcutModifier({ metaKey: true, ctrlKey: false }, "Linux x86_64")).toBe(
      false,
    );
    expect(
      isPrimaryShortcutModifier({ metaKey: false, ctrlKey: true, ...fnActive }, "Linux x86_64"),
    ).toBe(false);

    // Fn detection helper
    expect(isFnModifierActive(fnActive)).toBe(true);
    expect(isFnModifierActive(fnInactive)).toBe(false);
    expect(isFnModifierActive({})).toBe(false);
  });
});
