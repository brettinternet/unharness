import { describe, expect, test } from "bun:test";
import { focusNeedsYouDock, trapTabKey } from "../lib/a11y";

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
