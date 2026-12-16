import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { launchE2EBrowser, mintBearerToken, withScenario } from "./helpers";

let browser: Browser;

beforeAll(async () => {
  browser = await launchE2EBrowser();
});

afterAll(async () => {
  await browser?.close();
});

const distFromBottom = (page: Page) =>
  page.evaluate(() => {
    const el = document.querySelector<HTMLElement>('[data-region="thread"]');
    if (!el) throw new Error("Missing thread region");
    return el.scrollHeight - el.scrollTop - el.clientHeight;
  });

describe("E2E: in-thread content search", () => {
  test("desktop Cmd+F search matches text/activity, steps matches, loads older history, highlights target, and Esc closes without stopping active runs", async () => {
    await withScenario(
      browser,
      {
        scenario: "long-thread",
        viewport: { width: 1100, height: 760 },
        serverOptions: { stepDelayMs: 250, fastStreamTokenDelayMs: 40 },
      },
      async ({ server, page }) => {
        await page.waitForFunction(
          () =>
            Number(
              document.querySelector<HTMLElement>('[data-testid="thread-items"]')?.dataset
                .eventCount ?? 0,
            ) >= 100,
          { timeout: 15000 },
        );

        // Start an active run so we can verify Esc closes search without stopping it.
        const token = await mintBearerToken(server);
        const res = await fetch(`${server.url}/usp/v1/sessions/main/messages`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ idempotency_key: Bun.randomUUIDv7(), text: "background check" }),
        });
        expect(res.status).toBe(202);
        await page.locator('[data-testid="composer-action-button"][data-action="stop"]').waitFor({
          state: "visible",
          timeout: 10000,
        });

        // Open search via Cmd/Ctrl+F.
        const modifier = process.platform === "darwin" ? "Meta" : "Control";
        await page.keyboard.press(`${modifier}+KeyF`);
        const searchBar = page.locator('[data-testid="thread-search-bar"]');
        const searchInput = page.locator('[data-testid="thread-search-input"]');
        const searchCount = page.locator('[data-testid="thread-search-count"]');
        await searchBar.waitFor({ state: "visible" });
        expect(await page.locator('[data-region="composer"]').isVisible()).toBe(true);

        // Query matches loaded messages + activity summaries case-insensitively.
        await searchInput.fill("ITEM #395");
        await page.waitForFunction(
          () =>
            (
              document.querySelector('[data-testid="thread-search-count"]')?.textContent ?? ""
            ).includes("/"),
          { timeout: 5000 },
        );
        const countText = (await searchCount.textContent()) ?? "";
        const [initialCurrent = 0, initialTotal = 0] = countText
          .split("/")
          .map((n) => Number(n.trim()));
        expect(initialTotal).toBeGreaterThanOrEqual(2);
        expect(initialCurrent).toBe(initialTotal);

        // Active match is scrolled into view and highlighted.
        const activeRowVisible = await page.evaluate(() => {
          const container = document.querySelector<HTMLElement>('[data-region="thread"]');
          const active = document.querySelector<HTMLElement>('[data-search-match="active"]');
          if (!container || !active) return { ok: false, highlighted: false };
          const cRect = container.getBoundingClientRect();
          const aRect = active.getBoundingClientRect();
          return {
            ok: aRect.bottom > cRect.top && aRect.top < cRect.bottom,
            highlighted: active.dataset.searchHighlighted === "true",
          };
        });
        expect(activeRowVisible.ok).toBe(true);
        expect(activeRowVisible.highlighted).toBe(true);

        // Previous / Next buttons step through matches.
        await page.locator('[data-testid="thread-search-prev"]').click();
        expect(await searchCount.textContent()).toBe(`${initialTotal - 1} / ${initialTotal}`);
        await page.locator('[data-testid="thread-search-next"]').click();
        expect(await searchCount.textContent()).toBe(`${initialTotal} / ${initialTotal}`);

        // Searching for an older message not yet loaded pages older history on demand and scrolls to it.
        await searchInput.fill("item #340");
        await page.waitForFunction(
          () =>
            document.querySelector('[data-testid="thread-search-count"]')?.textContent?.trim() ===
            "0 / 0",
          { timeout: 5000 },
        );
        await page.locator('[data-testid="thread-search-load-older"]').click();
        await page.waitForFunction(
          () => {
            const text =
              document.querySelector('[data-testid="thread-search-count"]')?.textContent?.trim() ??
              "";
            return text.length > 0 && text !== "0 / 0";
          },
          { timeout: 15000 },
        );
        const olderTargetVisible = await page.evaluate(() => {
          const container = document.querySelector<HTMLElement>('[data-region="thread"]');
          const active = document.querySelector<HTMLElement>('[data-search-match="active"]');
          if (!container || !active) return false;
          const cRect = container.getBoundingClientRect();
          const aRect = active.getBoundingClientRect();
          return aRect.bottom > cRect.top && aRect.top < cRect.bottom;
        });
        expect(olderTargetVisible).toBe(true);

        // Esc closes search without stopping the active run.
        await page.keyboard.press("Escape");
        await searchBar.waitFor({ state: "hidden" });
        expect(
          await page
            .locator('[data-testid="composer-action-button"][data-action="stop"]')
            .isVisible(),
        ).toBe(true);

        // Jump-to-latest is horizontally centered (no double -50% X shift) and re-pins cleanly to bottom.
        const jump = page.locator('[data-testid="jump-to-latest"]');
        await jump.waitFor({ state: "visible", timeout: 5000 });
        await page.waitForTimeout(200);
        const jumpCenterOffset = await page.evaluate(() => {
          const btn = document.querySelector<HTMLElement>('[data-testid="jump-to-latest"]');
          const parent = btn?.offsetParent as HTMLElement | null;
          if (!btn || !parent) return null;
          const bRect = btn.getBoundingClientRect();
          const pRect = parent.getBoundingClientRect();
          return Math.abs(bRect.left + bRect.width / 2 - (pRect.left + pRect.width / 2));
        });
        expect(jumpCenterOffset).not.toBeNull();
        expect(jumpCenterOffset ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(1);
        await jump.click();
        await page.waitForTimeout(200);
        expect(await distFromBottom(page)).toBeLessThanOrEqual(40);

        // On desktop (>= md), focusing the composer textarea closes open search.
        await page.keyboard.press(`${modifier}+KeyF`);
        await searchBar.waitFor({ state: "visible" });
        await page.locator("#composer-input").focus();
        await searchBar.waitFor({ state: "hidden" });
      },
    );
  }, 30000);

  test("mobile header trigger opens search without crowding, matches artifact titles, and Esc preserves pin-to-end", async () => {
    await withScenario(
      browser,
      {
        scenario: "fast-stream",
        viewport: { width: 390, height: 844 },
      },
      async ({ page }) => {
        await page.waitForFunction(
          () => document.querySelectorAll('[data-region="thread"] [data-row-key]').length >= 1,
          { timeout: 15000 },
        );
        await page.waitForTimeout(200);
        expect(await distFromBottom(page)).toBeLessThanOrEqual(40);

        const composer = page.locator('[data-region="composer"]');
        expect(await composer.isVisible()).toBe(true);

        const trigger = page.locator('[data-testid="thread-search-button"]');
        await trigger.waitFor({ state: "visible" });
        await trigger.click();

        const searchBar = page.locator('[data-testid="thread-search-bar"]');
        const searchInput = page.locator('[data-testid="thread-search-input"]');
        await searchBar.waitFor({ state: "visible" });
        expect(await composer.isVisible()).toBe(false);

        await searchInput.fill("trace notes");
        await page.waitForFunction(
          () => {
            const text =
              document.querySelector('[data-testid="thread-search-count"]')?.textContent?.trim() ??
              "";
            return text.length > 0 && text !== "0 / 0";
          },
          { timeout: 5000 },
        );

        await page.keyboard.press("Escape");
        await searchBar.waitFor({ state: "hidden" });
        expect(await composer.isVisible()).toBe(true);
        await page.waitForTimeout(200);
        expect(await distFromBottom(page)).toBeLessThanOrEqual(40);
      },
    );
  }, 30000);
});
