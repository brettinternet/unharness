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

        // Local /clear folds visible history without erasing it, and Show earlier messages restores it.
        const beforeClearRows = await page.locator('[data-region="thread"] [data-row-key]').count();
        expect(beforeClearRows).toBeGreaterThan(0);
        await input.fill("/clear");
        await page.keyboard.press("Enter");
        const showEarlier = page.locator('[data-testid="show-earlier-messages"]');
        await showEarlier.waitFor({ state: "visible", timeout: 5000 });
        expect(await page.locator('[data-region="thread"] [data-row-key]').count()).toBe(0);
        await showEarlier.click();
        await showEarlier.waitFor({ state: "detached", timeout: 5000 });
        expect(await page.locator('[data-region="thread"] [data-row-key]').count()).toBeGreaterThan(
          0,
        );

        // Typing shows Send to the right of the mic; tapping Send keeps composer focused.
        await input.click();
        await input.fill("hello");
        await action.waitFor({ state: "visible" });
        expect(await action.getAttribute("data-action")).toBe("send");
        const micBox = await mic.boundingBox();
        const sendBox = await action.boundingBox();
        expect(sendBox && micBox && sendBox.x > micBox.x).toBe(true);
        await action.click();
        expect(await page.evaluate(() => document.activeElement?.id)).toBe("composer-input");

        // Swiping down on the composer blurs the textarea (dismissing the virtual keyboard).
        await page.evaluate(() => {
          const el = document.querySelector('[data-region="composer"]');
          if (!el) throw new Error("Missing composer");
          const makeTouch = (y: number) =>
            new Touch({ identifier: 1, target: el, clientX: 180, clientY: y });
          el.dispatchEvent(
            new TouchEvent("touchstart", {
              bubbles: true,
              touches: [makeTouch(760)],
              changedTouches: [makeTouch(760)],
            }),
          );
          el.dispatchEvent(
            new TouchEvent("touchend", {
              bubbles: true,
              touches: [],
              changedTouches: [makeTouch(820)],
            }),
          );
        });
        expect(await page.evaluate(() => document.activeElement?.id)).not.toBe("composer-input");

        // Swiping right across the shell tracks the mobile drawer 1:1 with the finger and opens it;
        // swiping left tracks and closes it.
        const midDragState = await page.evaluate(async () => {
          const el = document.querySelector('[data-region="thread"]');
          if (!el) throw new Error("Missing thread");
          const makeTouch = (x: number) =>
            new Touch({ identifier: 2, target: el, clientX: x, clientY: 300 });
          el.dispatchEvent(
            new TouchEvent("touchstart", {
              bubbles: true,
              touches: [makeTouch(20)],
              changedTouches: [makeTouch(20)],
            }),
          );
          el.dispatchEvent(
            new TouchEvent("touchmove", {
              bubbles: true,
              touches: [makeTouch(42)],
              changedTouches: [makeTouch(42)],
            }),
          );
          await new Promise((resolve) => requestAnimationFrame(resolve));
          el.dispatchEvent(
            new TouchEvent("touchmove", {
              bubbles: true,
              touches: [makeTouch(150)],
              changedTouches: [makeTouch(150)],
            }),
          );
          const panel = document.querySelector<HTMLElement>(
            '[data-region="nav-drawer"] .drawer-panel',
          );
          const snapshot = {
            dragging: panel?.dataset.dragging ?? null,
            transform: panel?.style.transform ?? "",
          };
          el.dispatchEvent(
            new TouchEvent("touchend", {
              bubbles: true,
              touches: [],
              changedTouches: [makeTouch(150)],
            }),
          );
          return snapshot;
        });
        expect(midDragState.dragging).toBe("true");
        expect(midDragState.transform).toContain("translate3d(");
        const drawer = page.locator('[data-region="nav-drawer"]');
        await drawer.waitFor({ state: "visible", timeout: 5000 });
        await page.evaluate(() => {
          const el = document.querySelector('[data-region="nav-drawer"]');
          if (!el) throw new Error("Missing drawer");
          const makeTouch = (x: number) =>
            new Touch({ identifier: 3, target: el, clientX: x, clientY: 300 });
          el.dispatchEvent(
            new TouchEvent("touchstart", {
              bubbles: true,
              touches: [makeTouch(180)],
              changedTouches: [makeTouch(180)],
            }),
          );
          el.dispatchEvent(
            new TouchEvent("touchmove", {
              bubbles: true,
              touches: [makeTouch(120)],
              changedTouches: [makeTouch(120)],
            }),
          );
          el.dispatchEvent(
            new TouchEvent("touchend", {
              bubbles: true,
              touches: [],
              changedTouches: [makeTouch(40)],
            }),
          );
        });
        await drawer.waitFor({ state: "detached", timeout: 5000 });

        // Keyboard simulation: shrinking the viewport keeps the thread pinned to the bottom.
        await page.waitForTimeout(300);
        expect(await distFromBottom(page)).toBeLessThanOrEqual(40);
        await page.setViewportSize({ width: 390, height: 480 });
        await page.waitForTimeout(300);
        expect(await page.evaluate(() => document.documentElement.dataset.keyboardOpen)).toBe(
          "true",
        );
        expect(await distFromBottom(page)).toBeLessThanOrEqual(40);
        expect(await page.locator('[data-testid="jump-to-latest"]').count()).toBe(0);
        await page.setViewportSize({ width: 390, height: 844 });
        await page.waitForTimeout(300);
        expect(await page.evaluate(() => document.documentElement.dataset.keyboardOpen)).toBe(
          "false",
        );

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

  test("skip-to-composer link, Needs You dock focus shortcut, 44pt MessageActions, Settings shortcuts copy, and modal focus trapping", async () => {
    await withScenario(
      browser,
      {
        scenario: "approval-race",
        viewport: { width: 1024, height: 800 },
        beforeNavigate(server) {
          const main = server.hub.getSession("main");
          main?.appendDurable("message.created", {
            message_id: "msg_a11y_assistant",
            role: "assistant",
            origin: "user",
            parts: [{ type: "text", text: "Ready for your review." }],
          });
        },
      },
      async ({ page }) => {
        // 1. Visually hidden Skip to composer landmark link focuses #composer-input on activation.
        const skipLink = page.locator('[data-testid="skip-to-composer"]');
        expect(await skipLink.count()).toBe(1);
        await skipLink.focus();
        await page.keyboard.press("Enter");
        expect(await page.evaluate(() => document.activeElement?.id)).toBe("composer-input");

        // 1b. Pressing `/` while composer is unfocused focuses composer and inserts `/` when empty.
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        await page.keyboard.press("/");
        expect(await page.evaluate(() => document.activeElement?.id)).toBe("composer-input");
        expect(await page.locator("#composer-input").inputValue()).toBe("/");
        await page.locator("#composer-input").fill("");
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

        // 2. Direct shortcut (Ctrl+Shift+Y / Cmd+Shift+Y) focuses Needs You dock for ArrowUp/ArrowDown traversal.
        await page
          .locator('[data-region="dock"] [data-dock-nav-item="true"]')
          .first()
          .waitFor({ state: "visible", timeout: 10000 });
        await page.keyboard.press("Control+Shift+Y");
        const firstDockId = await page.evaluate(() =>
          document.activeElement?.getAttribute("data-approval-id"),
        );
        expect(firstDockId).toBeTruthy();
        await page.keyboard.press("ArrowDown");
        const secondDockId = await page.evaluate(() =>
          document.activeElement?.getAttribute("data-approval-id"),
        );
        expect(secondDockId).toBeTruthy();
        expect(secondDockId).not.toBe(firstDockId);
        await page.keyboard.press("ArrowUp");
        expect(
          await page.evaluate(() => document.activeElement?.getAttribute("data-approval-id")),
        ).toBe(firstDockId);

        // 3. MessageActions copy control meets 44pt minimum touch target.
        const copyBtn = page.locator('[data-testid="copy-message-button"]').first();
        await copyBtn.waitFor({ state: "visible", timeout: 10000 });
        const copyBox = await copyBtn.boundingBox();
        expect(copyBox?.width ?? 0).toBeGreaterThanOrEqual(44);
        expect(copyBox?.height ?? 0).toBeGreaterThanOrEqual(44);

        // 4. SettingsView shortcut copy, Tab focus trap, nested Unpair confirm dialog trap, and focus restoration.
        await page.locator('[data-testid="nav-drawer-button"]').click();
        const openSettingsBtn = page.locator('[data-testid="open-settings-button"]');
        await openSettingsBtn.waitFor({ state: "visible", timeout: 5000 });
        await openSettingsBtn.click();

        const settings = page.locator('[data-region="settings"]');
        await settings.waitFor({ state: "visible", timeout: 5000 });
        const settingsText = (await settings.textContent()) ?? "";
        expect(settingsText).toContain("Queue follow-up");
        expect(settingsText).not.toContain("Send as steer");
        expect(settingsText).toContain("Cmd+Shift+Y");

        // Tab and Shift+Tab stay trapped inside SettingsView.
        expect(
          await page.evaluate(() =>
            Boolean(
              document.querySelector('[data-region="settings"]')?.contains(document.activeElement),
            ),
          ),
        ).toBe(true);
        await page.keyboard.press("Shift+Tab");
        expect(
          await page.evaluate(() =>
            Boolean(
              document.querySelector('[data-region="settings"]')?.contains(document.activeElement),
            ),
          ),
        ).toBe(true);
        for (let i = 0; i < 4; i += 1) {
          await page.keyboard.press("Tab");
          expect(
            await page.evaluate(() =>
              Boolean(
                document
                  .querySelector('[data-region="settings"]')
                  ?.contains(document.activeElement),
              ),
            ),
          ).toBe(true);
        }

        // Open nested Unpair confirm dialog: Tab traps strictly within dialog, Esc restores focus to trigger.
        const unpairBtn = page.locator('[data-testid="unpair-device-button"]');
        await unpairBtn.click();
        const confirmDialog = page.locator('[data-testid="unpair-confirm-dialog"]');
        await confirmDialog.waitFor({ state: "visible", timeout: 5000 });

        for (let i = 0; i < 4; i += 1) {
          await page.keyboard.press("Tab");
          expect(
            await page.evaluate(() =>
              Boolean(
                document
                  .querySelector('[data-testid="unpair-confirm-dialog"]')
                  ?.contains(document.activeElement),
              ),
            ),
          ).toBe(true);
        }
        await page.keyboard.press("Shift+Tab");
        expect(
          await page.evaluate(() =>
            Boolean(
              document
                .querySelector('[data-testid="unpair-confirm-dialog"]')
                ?.contains(document.activeElement),
            ),
          ),
        ).toBe(true);

        await page.keyboard.press("Escape");
        await confirmDialog.waitFor({ state: "detached", timeout: 5000 });
        expect(await page.evaluate(() => document.activeElement?.getAttribute("data-testid"))).toBe(
          "unpair-device-button",
        );

        // Esc closes SettingsView and restores focus to open-settings-button.
        await page.keyboard.press("Escape");
        await settings.waitFor({ state: "detached", timeout: 5000 });
        expect(await page.evaluate(() => document.activeElement?.getAttribute("data-testid"))).toBe(
          "open-settings-button",
        );
      },
    );
  }, 30000);
});
