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

describe("E2E: modern composer, + menu, and mobile keyboard pinning", () => {
  test("mobile + menu, send/stop action button, and keyboard-resize pinning with floating jump-to-latest", async () => {
    await withScenario(
      browser,
      {
        scenario: "long-thread",
        viewport: { width: 390, height: 844 },
        serverOptions: { stepDelayMs: 200, fastStreamTokenDelayMs: 40 },
      },
      async ({ server, page }) => {
        const action = page.locator('[data-testid="composer-action-button"]');
        const input = page.locator("#composer-input");
        const plus = page.locator('[data-testid="composer-plus-button"]');
        const menu = page.locator('[role="menu"]');
        const mic = page.locator('[data-testid="voice-record-button"]');

        // Idle: textarea mounted, no action button.
        expect(await input.count()).toBe(1);
        expect(await action.count()).toBe(0);

        // + menu opens with items, Esc closes it, outside press closes it.
        await plus.click();
        await menu.waitFor({ state: "visible" });
        expect(await page.locator('[data-testid="attach-camera-button"]').isVisible()).toBe(true);
        expect(await page.locator('[data-testid="attach-file-button"]').isVisible()).toBe(true);
        await page.keyboard.press("Escape");
        await menu.waitFor({ state: "hidden" });
        await plus.click();
        await menu.waitFor({ state: "visible" });
        await page.locator('[data-region="thread"]').click({ position: { x: 5, y: 5 } });
        await menu.waitFor({ state: "hidden" });

        // Commands item inserts "/" and focuses the input.
        await plus.click();
        await page.locator('[data-testid="attach-commands-button"]').click();
        expect(await input.inputValue()).toBe("/");
        await input.fill("");

        // Typing shows Send to the right of the mic.
        await input.fill("hello");
        await action.waitFor({ state: "visible" });
        expect(await action.getAttribute("data-action")).toBe("send");
        const micBox = await mic.boundingBox();
        const sendBox = await action.boundingBox();
        expect(sendBox && micBox && sendBox.x > micBox.x).toBe(true);
        await input.fill("");
        await action.waitFor({ state: "detached" });

        // Keyboard simulation: shrinking the viewport keeps the thread pinned to the bottom.
        await page.waitForTimeout(300);
        expect(await distFromBottom(page)).toBeLessThanOrEqual(40);
        await page.setViewportSize({ width: 390, height: 480 });
        await page.waitForTimeout(300);
        expect(await distFromBottom(page)).toBeLessThanOrEqual(40);
        expect(await page.locator('[data-testid="jump-to-latest"]').count()).toBe(0);
        await page.setViewportSize({ width: 390, height: 844 });
        await page.waitForTimeout(300);

        // Scrolling up reveals the circular floating jump button, which re-pins on click.
        await page.evaluate(() => {
          const el = document.querySelector<HTMLElement>('[data-region="thread"]');
          if (el) el.scrollTop = el.scrollTop - 600;
        });
        const jump = page.locator('[data-testid="jump-to-latest"]');
        await jump.waitFor({ state: "visible", timeout: 5000 });
        expect(await jump.getAttribute("aria-label")).toBe("Jump to latest");
        const jumpBox = await jump.boundingBox();
        expect(jumpBox && Math.abs(jumpBox.width - jumpBox.height) < 1).toBe(true);
        await jump.click();
        await page.waitForTimeout(300);
        expect(await distFromBottom(page)).toBeLessThanOrEqual(40);
        expect(await jump.count()).toBe(0);

        // Active run with empty composer shows Stop, never alongside Send.
        const token = await mintBearerToken(server);
        const res = await fetch(`${server.url}/usp/v1/sessions/main/messages`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ idempotency_key: Bun.randomUUIDv7(), text: "start a run" }),
        });
        expect(res.status).toBe(202);
        await page.locator('[data-testid="composer-action-button"][data-action="stop"]').waitFor({
          state: "visible",
          timeout: 10000,
        });
        expect(await action.count()).toBe(1);
      },
    );
  });
});
