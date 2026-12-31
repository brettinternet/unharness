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
        const card = page.locator('[data-testid="composer-card"]');
        const input = page.locator("#composer-input");
        const plus = page.locator('[data-testid="composer-plus-button"]');
        const menu = page.locator('[role="menu"]');
        const mic = page.locator('[data-testid="voice-record-button"]');

        // Idle: textarea mounted, Live Voice in empty-idle action slot, compact pill.
        expect(await input.count()).toBe(1);
        expect(await action.getAttribute("data-action")).toBe("live-voice");
        expect(await card.getAttribute("data-expanded")).toBe("false");
        const idleCardBox = await card.boundingBox();

        // + menu opens with items without expanding the empty pill; Esc and outside press close it.
        await plus.click();
        await menu.waitFor({ state: "visible" });
        expect(await card.getAttribute("data-expanded")).toBe("false");
        const menuOpenCardBox = await card.boundingBox();
        expect(
          idleCardBox && menuOpenCardBox && menuOpenCardBox.height === idleCardBox.height,
        ).toBe(true);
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

        // Focused mobile composer: tapping + opens the menu without blurring the textarea or
        // collapsing the expanded card (so the mobile virtual keyboard stays open).
        await input.click();
        expect(await card.getAttribute("data-expanded")).toBe("true");
        expect(await page.evaluate(() => document.activeElement?.id)).toBe("composer-input");
        await plus.click();
        await menu.waitFor({ state: "visible" });
        expect(await page.evaluate(() => document.activeElement?.id)).toBe("composer-input");
        expect(await card.getAttribute("data-expanded")).toBe("true");
        await page.keyboard.press("Escape");
        await menu.waitFor({ state: "hidden" });
        expect(await page.evaluate(() => document.activeElement?.id)).toBe("composer-input");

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
        await page.keyboard.press("ControlOrMeta+Shift+Y");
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

        // 3b. Cmd+Shift+, and Ctrl+, open Settings directly and Esc closes it.
        const settings = page.locator('[data-region="settings"]');
        await page.keyboard.press("Meta+Shift+Comma");
        await settings.waitFor({ state: "visible", timeout: 5000 });
        await page.keyboard.press("Escape");
        await settings.waitFor({ state: "detached", timeout: 5000 });

        await page.keyboard.press("Control+Comma");
        await settings.waitFor({ state: "visible", timeout: 5000 });
        await page.keyboard.press("Escape");
        await settings.waitFor({ state: "detached", timeout: 5000 });

        // 4. SettingsView shortcut copy, Tab focus trap, nested Unpair confirm dialog trap, and focus restoration.
        await page.locator('[data-testid="nav-drawer-button"]').click();
        const openSettingsBtn = page.locator('[data-testid="open-settings-button"]');
        await openSettingsBtn.waitFor({ state: "visible", timeout: 5000 });
        await openSettingsBtn.click();

        await settings.waitFor({ state: "visible", timeout: 5000 });
        const settingsText = (await settings.textContent()) ?? "";
        expect(settingsText).toContain("Queue follow-up");
        expect(settingsText).not.toContain("Send as steer");
        // Headless Chromium reports the host platform, which picks the modifier label.
        expect(settingsText).toContain(
          process.platform === "darwin" ? "Cmd+Shift+Y" : "Ctrl+Shift+Y",
        );
        expect(settingsText).toMatch(/Cmd\+Shift\+,|Ctrl\+,/);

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

  test("long-paste folding with in-place expand/undo/persistence, sent-message history + Ctrl+R, and layered quote blocks with two-step Backspace", async () => {
    await withScenario(
      browser,
      {
        viewport: { width: 1100, height: 760 },
        beforeNavigate(server) {
          const main = server.hub.getSession("main");
          main?.appendDurable("message.created", {
            message_id: "msg_quote_asst_1",
            role: "assistant",
            origin: "user",
            parts: [{ type: "text", text: "First quoted passage from assistant." }],
          });
          main?.appendDurable("message.created", {
            message_id: "msg_quote_asst_2",
            role: "assistant",
            origin: "user",
            parts: [{ type: "text", text: "Second quoted passage from assistant." }],
          });
        },
      },
      async ({ page }) => {
        const input = page.locator("#composer-input");
        const undoShortcut = process.platform === "darwin" ? "Meta+z" : "Control+z";

        // 1. Long-paste folding (>20 lines) -> inline placeholder + chip, persists across reload,
        //    in-place Expand + undo, desktop double-click unfold + undo, × removal, and full expand on send.
        const longText = Array.from({ length: 25 }, (_, i) => `Pasted line ${i + 1}`).join("\n");
        await input.click();
        await page.evaluate((text) => {
          const el = document.querySelector<HTMLTextAreaElement>("#composer-input");
          if (!el) throw new Error("Missing #composer-input");
          const dt = new DataTransfer();
          dt.setData("text/plain", text);
          el.dispatchEvent(
            new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }),
          );
        }, longText);

        expect(await input.inputValue()).toBe("[Pasted text #1 · 25 lines]");
        const chip1 = page.locator('[data-testid="folded-paste-chip"][data-paste-id="1"]');
        await chip1.waitFor({ state: "visible", timeout: 5000 });
        expect(await chip1.textContent()).toContain("Pasted #1 · 25 lines");

        // Reload page: folded placeholder and chip both persist.
        await page.reload({ waitUntil: "domcontentloaded" });
        await input.waitFor({ state: "visible", timeout: 10000 });
        expect(await input.inputValue()).toBe("[Pasted text #1 · 25 lines]");
        await chip1.waitFor({ state: "visible", timeout: 5000 });

        // Click Expand on chip -> unfolds in-place, chip hides, Cmd/Ctrl+Z restores folded state.
        await chip1.locator('[data-testid="folded-paste-expand"]').click();
        expect(await input.inputValue()).toBe(longText);
        await chip1.waitFor({ state: "detached", timeout: 5000 });
        await page.keyboard.press(undoShortcut);
        expect(await input.inputValue()).toBe("[Pasted text #1 · 25 lines]");
        await chip1.waitFor({ state: "visible", timeout: 5000 });

        // Desktop double-click on inline placeholder unfolds in-place and is undoable.
        await input.dblclick();
        expect(await input.inputValue()).toBe(longText);
        await page.keyboard.press(undoShortcut);
        expect(await input.inputValue()).toBe("[Pasted text #1 · 25 lines]");

        // Manual deletion of placeholder recovers cleanly on native undo (chip reappears).
        await page.keyboard.press(process.platform === "darwin" ? "Meta+a" : "Control+a");
        await page.keyboard.press("Backspace");
        expect(await input.inputValue()).toBe("");
        await chip1.waitFor({ state: "detached", timeout: 5000 });
        await page.keyboard.press(undoShortcut);
        expect(await input.inputValue()).toBe("[Pasted text #1 · 25 lines]");
        await chip1.waitFor({ state: "visible", timeout: 5000 });

        // Paste a second >20-line block and remove it via × on its chip.
        await page.evaluate(() => {
          const el = document.querySelector<HTMLTextAreaElement>("#composer-input");
          if (el) el.setSelectionRange(el.value.length, el.value.length);
        });
        await page.keyboard.type(" ");
        const secondLongText = Array.from({ length: 22 }, (_, i) => `Second block ${i + 1}`).join(
          "\n",
        );
        await page.evaluate((text) => {
          const el = document.querySelector<HTMLTextAreaElement>("#composer-input");
          if (!el) throw new Error("Missing #composer-input");
          const dt = new DataTransfer();
          dt.setData("text/plain", text);
          el.dispatchEvent(
            new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }),
          );
        }, secondLongText);

        const chip2 = page.locator('[data-testid="folded-paste-chip"][data-paste-id="2"]');
        await chip2.waitFor({ state: "visible", timeout: 5000 });
        await chip2.locator('[data-testid="folded-paste-remove"]').click();
        await chip2.waitFor({ state: "detached", timeout: 5000 });
        expect(await input.inputValue()).toContain("[Pasted text #1 · 25 lines]");
        expect(await input.inputValue()).not.toContain("[Pasted text #2 · 22 lines]");

        // Sending expands #1 transparently on the wire (intercepted at /messages POST).
        let postedBody = "";
        await page.route("**/messages", async (route) => {
          const req = route.request();
          if (req.method() === "POST" && !postedBody) {
            const payload = req.postDataJSON() as { text?: string };
            postedBody = payload.text ?? "";
          }
          await route.continue();
        });
        await page.keyboard.press("Enter");
        await page.waitForFunction(
          () => document.querySelectorAll('[data-testid="folded-paste-chip"]').length === 0,
        );
        const startWait = Date.now();
        while (!postedBody && Date.now() - startWait < 5000) {
          await new Promise((r) => setTimeout(r, 25));
        }
        expect(postedBody).toBe(longText);
        await page.unroute("**/messages");

        // 2. Sent-message history: ArrowUp/ArrowDown preserves unsent draft; Ctrl+R searches locally.
        await input.click();
        await input.fill("alpha steering prompt");
        await page.keyboard.press("Enter");
        await input.fill("beta steering prompt");
        await page.keyboard.press("Enter");

        await input.fill("unsent draft text");
        await page.keyboard.press("ArrowUp");
        expect(await input.inputValue()).toBe("beta steering prompt");
        await page.keyboard.press("ArrowUp");
        expect(await input.inputValue()).toBe("alpha steering prompt");
        await page.keyboard.press("ArrowDown");
        expect(await input.inputValue()).toBe("beta steering prompt");
        await page.keyboard.press("ArrowDown");
        expect(await input.inputValue()).toBe("unsent draft text");

        // Ctrl+R incremental search filters and selects a match.
        await page.keyboard.press("Control+r");
        const historySearchInput = page.locator('[data-testid="history-search-input"]');
        await historySearchInput.waitFor({ state: "visible", timeout: 5000 });
        await historySearchInput.fill("alpha");
        await page.keyboard.press("Enter");
        await historySearchInput.waitFor({ state: "detached", timeout: 5000 });
        expect(await input.inputValue()).toBe("alpha steering prompt");
        // The next frame focuses the composer and collapses any selection, including fill's.
        await page.waitForFunction(() => document.activeElement?.id === "composer-input");
        await input.fill("");

        // 3. Layered quote blocks: stack two quotes (including selection Quote pill),
        //    two-step Backspace removes quote 2, × removes quote 1, undo restores.
        const msg1 = page.locator('[data-message-id="msg_quote_asst_1"]');
        await msg1.scrollIntoViewIfNeeded();
        await page.evaluate(() => {
          const prose = document.querySelector(
            '[data-message-id="msg_quote_asst_1"] [data-assistant-prose="true"] p',
          );
          if (!prose?.firstChild) throw new Error("Missing assistant prose node");
          const range = document.createRange();
          range.selectNodeContents(prose.firstChild);
          const sel = window.getSelection();
          sel?.removeAllRanges();
          sel?.addRange(range);
          document.dispatchEvent(new Event("selectionchange"));
        });
        const selectionQuoteBtn = page.locator('[data-testid="selection-quote-button"]');
        await selectionQuoteBtn.waitFor({ state: "visible", timeout: 5000 });
        await selectionQuoteBtn.click();

        const msg2OverflowBtn = page.locator(
          '[data-message-id="msg_quote_asst_2"] [data-testid="message-overflow-button"]',
        );
        await msg2OverflowBtn.scrollIntoViewIfNeeded();
        await msg2OverflowBtn.click();
        await page
          .locator('[data-testid="message-overflow-menu"] [data-testid="quote-message-button"]')
          .click();

        const quoteBlocks = page.locator('[data-testid="composer-quote-block"]');
        await quoteBlocks.nth(1).waitFor({ state: "visible", timeout: 5000 });
        expect(await quoteBlocks.count()).toBe(2);
        expect(await page.locator('[data-testid="composer-quote-remove"]').count()).toBe(2);

        // First Backspace arms quote 2 without deleting; second Backspace deletes quote 2 cleanly.
        await page.keyboard.press("Backspace");
        expect(await quoteBlocks.nth(1).getAttribute("data-quote-armed")).toBe("true");
        expect(await quoteBlocks.count()).toBe(2);

        await page.keyboard.press("Backspace");
        expect(await quoteBlocks.count()).toBe(1);
        expect(await input.inputValue()).toBe("> First quoted passage from assistant.\n\n");

        // Per-quote × remove button deletes quote 1; native undo restores it.
        await page.locator('[data-testid="composer-quote-remove"]').first().click();
        expect(await input.inputValue()).toBe("");
        expect(await quoteBlocks.count()).toBe(0);

        await page.keyboard.press(undoShortcut);
        expect(await input.inputValue()).toBe("> First quoted passage from assistant.\n\n");
      },
    );
  }, 30000);

  test("desktop composer multiline resize stays magnetically pinned to bottom without flashing jump-to-latest", async () => {
    await withScenario(
      browser,
      {
        viewport: { width: 1200, height: 800 },
        beforeNavigate(server) {
          const main = server.hub.getSession("main");
          if (!main) throw new Error("Missing main session");
          for (let i = 1; i <= 24; i += 1) {
            main.appendDurable("message.created", {
              message_id: `msg_pin_${i}`,
              role: i % 2 === 0 ? "assistant" : "user",
              origin: "user",
              parts: [
                {
                  type: "text",
                  text: `Thread message ${i}: verifying magnetic scroll pinning across desktop composer resizes.`,
                },
              ],
            });
          }
          // Mark all seeded messages read so the thread lands pinned at bottom.
          main.advanceReadCursor(main.getLastSeq());
        },
      },
      async ({ page }) => {
        const input = page.locator("#composer-input");
        const jump = page.locator('[data-testid="jump-to-latest"]');
        await input.waitFor({ state: "visible", timeout: 5000 });
        await page.waitForFunction(
          () => {
            const el = document.querySelector<HTMLElement>('[data-region="thread"]');
            return el !== null && el.scrollHeight > el.clientHeight + 200;
          },
          { timeout: 5000 },
        );
        await page.waitForTimeout(150);

        expect(await distFromBottom(page)).toBeLessThanOrEqual(2);
        expect(await jump.count()).toBe(0);

        // Grow composer line by line past the 192px cap, typing on each line (triggers auto-resize on every keystroke).
        await input.click();
        for (let line = 1; line <= 9; line += 1) {
          if (line > 1) {
            await page.keyboard.press("Shift+Enter");
          }
          await page.keyboard.type(`line ${line} text`);
          await page.waitForTimeout(40);
          expect(await distFromBottom(page)).toBeLessThanOrEqual(2);
          expect(await jump.count()).toBe(0);
        }

        // Shrink composer back down to a single line and verify bottom pin never breaks.
        await input.fill("single line again");
        await page.waitForTimeout(80);
        expect(await distFromBottom(page)).toBeLessThanOrEqual(2);
        expect(await jump.count()).toBe(0);

        await input.fill("");
        await page.waitForTimeout(80);
        expect(await distFromBottom(page)).toBeLessThanOrEqual(2);
        expect(await jump.count()).toBe(0);

        // Small upward nudge within the magnetic deadband does not flash jump-to-latest.
        await page.evaluate(() => {
          const el = document.querySelector<HTMLElement>('[data-region="thread"]');
          if (!el) throw new Error("Missing thread region");
          el.scrollTop = Math.max(0, el.scrollTop - 50);
          el.dispatchEvent(new Event("scroll"));
        });
        await page.waitForTimeout(80);
        expect(await jump.count()).toBe(0);

        // Deliberate upward scroll breaks the pin and reveals jump-to-latest; resizing composer while unpinned keeps scrollTop put.
        const unpinnedTop = await page.evaluate(() => {
          const el = document.querySelector<HTMLElement>('[data-region="thread"]');
          if (!el) throw new Error("Missing thread region");
          el.scrollTop = Math.max(0, el.scrollTop - 250);
          el.dispatchEvent(new Event("scroll"));
          return el.scrollTop;
        });
        await jump.waitFor({ state: "visible", timeout: 5000 });

        await input.fill("line 1\nline 2\nline 3\nline 4\nline 5");
        await page.waitForTimeout(80);
        const topAfterComposerGrow = await page.evaluate(
          () => document.querySelector<HTMLElement>('[data-region="thread"]')?.scrollTop ?? -1,
        );
        expect(Math.abs(topAfterComposerGrow - unpinnedTop)).toBeLessThanOrEqual(2);
        expect(await jump.count()).toBe(1);

        // Scrolling back down near the bottom magnetically re-pins and hides jump-to-latest.
        await page.evaluate(() => {
          const el = document.querySelector<HTMLElement>('[data-region="thread"]');
          if (!el) throw new Error("Missing thread region");
          el.scrollTop = el.scrollHeight - el.clientHeight - 20;
          el.dispatchEvent(new Event("scroll"));
        });
        await jump.waitFor({ state: "detached", timeout: 5000 });
      },
    );
  }, 30000);

  test("opening disclosures while pinned follows content above the composer and clamps tall disclosures to their header", async () => {
    const resolvedCard = JSON.stringify({
      version: 1,
      title: "Ready for review",
      subtitle: "acme-bridge · local",
      blocks: [
        {
          type: "fields",
          items: [
            { label: "Repo", value: "acme/agent", mono: true },
            { label: "Branch", value: "feat/disclosure-follow", mono: true },
            { label: "Status", value: "All checks passed" },
          ],
        },
        {
          type: "callout",
          tone: "neutral",
          text: "Verified bottom scroll pinning on mobile touch taps, header clamping for tall disclosures, and mid-thread stability.",
        },
      ],
    });

    const longDetailsLines = Array.from(
      { length: 40 },
      (_, idx) => `- Tall disclosure line ${idx + 1}: verifying header clamp on mobile viewports.`,
    ).join("\n");

    await withScenario(
      browser,
      {
        viewport: { width: 390, height: 844 },
        beforeNavigate: async (server) => {
          const main = server.hub.getSession("main");
          if (!main) throw new Error("Missing main session");
          for (let i = 1; i <= 18; i += 1) {
            main.appendDurable("message.created", {
              message_id: `msg_disc_pad_${i}`,
              role: i % 2 === 0 ? "assistant" : "user",
              origin: "user",
              parts: [
                {
                  type: "text",
                  text: `Thread history message ${i} to ensure the thread overflows the mobile viewport.`,
                },
              ],
            });
          }

          main.appendDurable("message.created", {
            message_id: "msg_disc_details",
            role: "assistant",
            origin: "user",
            parts: [
              {
                type: "text",
                text: [
                  "<details>",
                  "<summary>Short diagnostic details</summary>",
                  "",
                  "- Line 1 of short details",
                  "- Line 2 of short details",
                  "- Line 3 of short details",
                  "- Line 4 of short details",
                  "- Line 5 of short details",
                  "</details>",
                  "",
                  "<details>",
                  "<summary>Very tall diagnostic trace</summary>",
                  "",
                  longDetailsLines,
                  "</details>",
                ].join("\n"),
              },
            ],
          });

          await server.simulator.createArtifact(main, {
            artifact_id: "art_disc_card",
            kind: "card",
            title: "Ready for review",
            mime_type: "application/vnd.unharness.card+json",
            body: resolvedCard,
            inline_preview: resolvedCard,
          });
          main.appendDurable("message.created", {
            message_id: "msg_disc_card",
            role: "assistant",
            origin: "proactive",
            parts: [{ type: "artifact", artifact_id: "art_disc_card" }],
          });
          main.appendDurable("message.resolution", {
            message_id: "msg_disc_card",
            state: "done",
          });
          main.advanceReadCursor(main.getLastSeq());
        },
      },
      async ({ page }) => {
        const jump = page.locator('[data-testid="jump-to-latest"]');
        const cardRow = page.locator('[data-message-id="msg_disc_card"]');
        await cardRow.waitFor({ state: "visible", timeout: 10000 });
        await page.waitForFunction(
          () => {
            const el = document.querySelector<HTMLElement>('[data-region="thread"]');
            return el !== null && el.scrollHeight > el.clientHeight + 200;
          },
          { timeout: 5000 },
        );
        await page.waitForTimeout(150);

        expect(await distFromBottom(page)).toBeLessThanOrEqual(2);
        expect(await jump.count()).toBe(0);

        // 1. Simulate a 4px downward touch tap jitter right before clicking the resolved card at the bottom.
        await page.evaluate(() => {
          const thread = document.querySelector<HTMLElement>('[data-region="thread"]');
          if (!thread) throw new Error("Missing thread region");
          const makeTouch = (y: number) =>
            new Touch({
              identifier: 1,
              target: thread,
              clientX: 180,
              clientY: y,
            });
          thread.dispatchEvent(
            new TouchEvent("touchstart", { touches: [makeTouch(700)], bubbles: true }),
          );
          thread.dispatchEvent(
            new TouchEvent("touchmove", { touches: [makeTouch(704)], bubbles: true }),
          );
          thread.dispatchEvent(new TouchEvent("touchend", { touches: [], bubbles: true }));
        });
        await cardRow.locator('[data-card-peek-toggle="true"]').click();
        await cardRow
          .locator('[data-card-collapsed="false"]')
          .waitFor({ state: "visible", timeout: 5000 });
        await page.waitForTimeout(120);

        const expandedCardGeometry = await page.evaluate(() => {
          const thread = document.querySelector<HTMLElement>('[data-region="thread"]');
          const card = document.querySelector<HTMLElement>(
            '[data-inline-artifact-preview="art_disc_card"]',
          );
          if (!thread || !card) throw new Error("Missing thread or card");
          const tRect = thread.getBoundingClientRect();
          const cRect = card.getBoundingClientRect();
          return {
            distFromBottom: thread.scrollHeight - thread.scrollTop - thread.clientHeight,
            cardTopInView: cRect.top >= tRect.top,
            cardBottomInView: cRect.bottom <= tRect.bottom + 1,
          };
        });
        expect(expandedCardGeometry.distFromBottom).toBeLessThanOrEqual(2);
        expect(expandedCardGeometry.cardTopInView).toBe(true);
        expect(expandedCardGeometry.cardBottomInView).toBe(true);
        expect(await jump.count()).toBe(0);

        // Collapse the card back and confirm we stay pinned.
        await cardRow.locator('[data-card-peek-toggle="true"]').click();
        await cardRow
          .locator('[data-card-collapsed="true"]')
          .waitFor({ state: "visible", timeout: 5000 });
        await page.waitForTimeout(80);
        expect(await distFromBottom(page)).toBeLessThanOrEqual(2);
        expect(await jump.count()).toBe(0);

        // 2. Open the short <details> near the bottom while pinned: scroll follows and stays pinned.
        const shortDetails = page
          .locator('[data-markdown-details="true"]')
          .filter({ hasText: "Short diagnostic details" });
        await shortDetails.locator("summary").click();
        await page.waitForTimeout(120);

        const shortDetailsGeometry = await page.evaluate(() => {
          const thread = document.querySelector<HTMLElement>('[data-region="thread"]');
          const details = Array.from(
            document.querySelectorAll<HTMLDetailsElement>('[data-markdown-details="true"]'),
          ).find((el) => el.textContent?.includes("Short diagnostic details"));
          if (!thread || !details) throw new Error("Missing thread or short details");
          const tRect = thread.getBoundingClientRect();
          const dRect = details.getBoundingClientRect();
          return {
            open: details.open,
            distFromBottom: thread.scrollHeight - thread.scrollTop - thread.clientHeight,
            topInView: dRect.top >= tRect.top,
            bottomInView: dRect.bottom <= tRect.bottom + 1,
          };
        });
        expect(shortDetailsGeometry.open).toBe(true);
        expect(shortDetailsGeometry.distFromBottom).toBeLessThanOrEqual(2);
        expect(shortDetailsGeometry.topInView).toBe(true);
        expect(shortDetailsGeometry.bottomInView).toBe(true);
        expect(await jump.count()).toBe(0);

        // 3. Open the tall <details> exceeding the viewport: header stays near top instead of overshooting to bottom.
        const tallDetails = page
          .locator('[data-markdown-details="true"]')
          .filter({ hasText: "Very tall diagnostic trace" });
        await tallDetails.locator("summary").click();
        await page.waitForTimeout(120);

        const tallDetailsGeometry = await page.evaluate(() => {
          const thread = document.querySelector<HTMLElement>('[data-region="thread"]');
          const details = Array.from(
            document.querySelectorAll<HTMLDetailsElement>('[data-markdown-details="true"]'),
          ).find((el) => el.textContent?.includes("Very tall diagnostic trace"));
          if (!thread || !details) throw new Error("Missing thread or tall details");
          const tRect = thread.getBoundingClientRect();
          const dRect = details.getBoundingClientRect();
          return {
            open: details.open,
            height: dRect.height,
            viewportHeight: tRect.height,
            relativeTop: dRect.top - tRect.top,
            distFromBottom: thread.scrollHeight - thread.scrollTop - thread.clientHeight,
          };
        });
        expect(tallDetailsGeometry.open).toBe(true);
        expect(tallDetailsGeometry.height).toBeGreaterThan(tallDetailsGeometry.viewportHeight);
        expect(tallDetailsGeometry.relativeTop).toBeGreaterThanOrEqual(0);
        expect(tallDetailsGeometry.relativeTop).toBeLessThanOrEqual(32);
        expect(tallDetailsGeometry.distFromBottom).toBeGreaterThan(40);
        await jump.waitFor({ state: "visible", timeout: 5000 });
      },
    );
  }, 30000);
});
