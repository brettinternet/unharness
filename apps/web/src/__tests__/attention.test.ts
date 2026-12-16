import { describe, expect, test } from "bun:test";
import {
  type AttentionDomAdapter,
  buildAttentionFaviconSvg,
  DEFAULT_DOCUMENT_TITLE,
  DEFAULT_FAVICON_HREF,
  DesktopAttentionBadgeManager,
  formatAttentionTitle,
  isDesktopViewport,
} from "../lib/attention";

describe("desktop attention badges (title + favicon)", () => {
  test("formats document.title only while hidden on desktop and reflects Needs You / unread counts", () => {
    expect(formatAttentionTitle({ needsYou: 2, unread: 3, hidden: true, desktop: true })).toBe(
      "(2 Needs You · 3) Unharness",
    );
    expect(formatAttentionTitle({ needsYou: 1, unread: 0, hidden: true, desktop: true })).toBe(
      "(1 Needs You) Unharness",
    );
    expect(formatAttentionTitle({ needsYou: 0, unread: 4, hidden: true, desktop: true })).toBe(
      "(4) Unharness",
    );

    // Visible or mobile or zero counts always yield the base title.
    expect(formatAttentionTitle({ needsYou: 2, unread: 3, hidden: false, desktop: true })).toBe(
      DEFAULT_DOCUMENT_TITLE,
    );
    expect(formatAttentionTitle({ needsYou: 2, unread: 3, hidden: true, desktop: false })).toBe(
      DEFAULT_DOCUMENT_TITLE,
    );
    expect(formatAttentionTitle({ needsYou: 0, unread: 0, hidden: true, desktop: true })).toBe(
      DEFAULT_DOCUMENT_TITLE,
    );
  });

  test("builds distinct Needs You and unread favicon SVGs and caps badge text at 99+", () => {
    expect(buildAttentionFaviconSvg({ needsYou: 0, unread: 0 })).toBeNull();

    const needsYouSvg = buildAttentionFaviconSvg({ needsYou: 2, unread: 5 });
    expect(needsYouSvg).toContain("#d97706");
    expect(needsYouSvg).toContain(">2</text>");

    const unreadSvg = buildAttentionFaviconSvg({ needsYou: 0, unread: 120 });
    expect(unreadSvg).toContain("#2255e0");
    expect(unreadSvg).toContain(">99+</text>");
  });

  test("detects desktop vs mobile viewports", () => {
    const desktopWin = {
      innerWidth: 1280,
      matchMedia: () => ({ matches: false }) as MediaQueryList,
    };
    const coarseWin = {
      innerWidth: 1024,
      matchMedia: () => ({ matches: true }) as MediaQueryList,
    };
    const narrowWin = {
      innerWidth: 390,
      matchMedia: () => ({ matches: false }) as MediaQueryList,
    };

    expect(isDesktopViewport(desktopWin)).toBe(true);
    expect(isDesktopViewport(coarseWin)).toBe(false);
    expect(isDesktopViewport(narrowWin)).toBe(false);
  });

  test("updates title and blob: favicon while hidden on desktop, revokes old blobs, and clears automatically once seen", () => {
    let title = DEFAULT_DOCUMENT_TITLE;
    const fakeLink = {
      href: DEFAULT_FAVICON_HREF,
      dataset: {} as DOMStringMap,
    } as unknown as HTMLLinkElement;
    let blobSeq = 0;
    const createdBlobs: string[] = [];
    const revokedBlobs: string[] = [];

    const adapter: AttentionDomAdapter = {
      getTitle: () => title,
      setTitle: (next) => {
        title = next;
      },
      getFaviconLink: () => fakeLink,
      createBlobUrl: () => {
        blobSeq += 1;
        const url = `blob:https://example.test/icon-${blobSeq}`;
        createdBlobs.push(url);
        return url;
      },
      revokeBlobUrl: (url) => {
        revokedBlobs.push(url);
      },
    };

    const manager = new DesktopAttentionBadgeManager({ adapter });

    // 1. Hidden on desktop with unread count
    manager.update({ needsYou: 0, unread: 2, hidden: true, desktop: true });
    expect(title).toBe("(2) Unharness");
    expect(fakeLink.href).toBe("blob:https://example.test/icon-1");
    expect(fakeLink.dataset.attentionState).toBe("unread");
    expect(fakeLink.dataset.attentionCount).toBe("2");

    // 2. Needs You arrives while still hidden -> replaces blob URL and revokes previous
    manager.update({ needsYou: 1, unread: 2, hidden: true, desktop: true });
    expect(title).toBe("(1 Needs You · 2) Unharness");
    expect(fakeLink.href).toBe("blob:https://example.test/icon-2");
    expect(fakeLink.dataset.attentionState).toBe("needs_you");
    expect(fakeLink.dataset.attentionCount).toBe("1");
    expect(revokedBlobs).toEqual(["blob:https://example.test/icon-1"]);

    // 3. User returns to tab (visible) -> clears title & favicon and revokes active blob
    manager.update({ needsYou: 1, unread: 2, hidden: false, desktop: true });
    expect(title).toBe(DEFAULT_DOCUMENT_TITLE);
    expect(fakeLink.href).toBe(DEFAULT_FAVICON_HREF);
    expect(fakeLink.dataset.attentionState).toBeUndefined();
    expect(fakeLink.dataset.attentionCount).toBeUndefined();
    expect(revokedBlobs).toEqual([
      "blob:https://example.test/icon-1",
      "blob:https://example.test/icon-2",
    ]);
    expect(createdBlobs).toHaveLength(2);
  });
});
