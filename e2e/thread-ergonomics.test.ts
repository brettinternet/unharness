import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { launchE2EBrowser, withScenario } from "./helpers";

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

describe("E2E: thread reading and steering ergonomics (UNH-36)", () => {
  test("renders day dividers and full timestamps, supports selection and button quote-reply, clean/markdown copy, native share, search highlights, and TTFT waiting indicator", async () => {
    await withScenario(
      browser,
      {
        viewport: { width: 1100, height: 760 },
        beforeNavigate: async (server, page) => {
          // Instrument navigator.share and navigator.clipboard to verify Web Share & rich/raw copy.
          await page.addInitScript(() => {
            const w = window as unknown as {
              __sharedPayloads: unknown[];
              __copiedText: string[];
              __copiedRich: Array<{ plain: string; html: string }>;
            };
            w.__sharedPayloads = [];
            w.__copiedText = [];
            w.__copiedRich = [];

            Object.defineProperty(navigator, "share", {
              configurable: true,
              value: async (data: ShareData) => {
                w.__sharedPayloads.push(data);
              },
            });

            Object.defineProperty(navigator, "clipboard", {
              configurable: true,
              value: {
                writeText: async (text: string) => {
                  w.__copiedText.push(text);
                },
                write: async (items: ClipboardItem[]) => {
                  for (const item of items) {
                    const plainBlob = item.types.includes("text/plain")
                      ? await item.getType("text/plain")
                      : null;
                    const htmlBlob = item.types.includes("text/html")
                      ? await item.getType("text/html")
                      : null;
                    w.__copiedRich.push({
                      plain: plainBlob ? await plainBlob.text() : "",
                      html: htmlBlob ? await htmlBlob.text() : "",
                    });
                  }
                },
              },
            });
          });

          // Seed multi-day messages (3 days ago, Yesterday, Today) in the default session.
          const session = server.hub.getSession("main");
          if (!session) throw new Error("Missing main session");

          const now = new Date();
          const threeDaysAgo = new Date(
            now.getFullYear(),
            now.getMonth(),
            now.getDate() - 3,
            9,
            15,
            0,
          ).toISOString();
          const yesterday = new Date(
            now.getFullYear(),
            now.getMonth(),
            now.getDate() - 1,
            14,
            30,
            0,
          ).toISOString();
          const today = new Date(
            now.getFullYear(),
            now.getMonth(),
            now.getDate(),
            10,
            5,
            0,
          ).toISOString();

          session.appendDurable(
            "message.created",
            {
              message_id: "msg_old_user",
              role: "user",
              origin: "user",
              parts: [{ type: "text", text: "Earlier check-in on telemetry budget" }],
            },
            { ts: threeDaysAgo },
          );
          session.appendDurable(
            "message.created",
            {
              message_id: "msg_yest_asst",
              role: "assistant",
              origin: "user",
              parts: [
                {
                  type: "text",
                  text: "Yesterday review: **telemetry** stays zero-outbound.",
                },
              ],
            },
            { ts: yesterday },
          );
          session.appendDurable(
            "message.created",
            {
              message_id: "msg_today_asst",
              role: "assistant",
              origin: "user",
              parts: [
                {
                  type: "text",
                  text: "Today update: **post-quantum** telemetry audit is complete.",
                },
              ],
            },
            { ts: today },
          );
        },
      },
      async ({ server, page }) => {
        // 1. Quiet centered day dividers + full accessible/hover timestamps.
        const dividers = page.locator('[data-testid="day-divider"]');
        await dividers.first().waitFor({ state: "visible", timeout: 10000 });
        const dividerTexts = await dividers.allTextContents();
        expect(dividerTexts).toContain("Yesterday");
        expect(dividerTexts).toContain("Today");
        expect(dividerTexts.length).toBeGreaterThanOrEqual(3);

        const timestampCheck = await page.evaluate(() => {
          const userRow = document.querySelector<HTMLElement>('[data-message-id="msg_old_user"]');
          const userBubble = userRow?.querySelector<HTMLElement>("[title]");
          const userTime = userRow?.querySelector("time");
          const asstRow = document.querySelector<HTMLElement>('[data-message-id="msg_today_asst"]');
          const asstTime = asstRow?.querySelector("time");
          return {
            userBubbleTitle: userBubble?.getAttribute("title") ?? "",
            userTimeDateTime: userTime?.getAttribute("datetime") ?? "",
            userTimeText: userTime?.textContent?.trim() ?? "",
            asstTimeTitle: asstTime?.getAttribute("title") ?? "",
            asstTimeDateTime: asstTime?.getAttribute("datetime") ?? "",
          };
        });
        expect(timestampCheck.userBubbleTitle.length).toBeGreaterThan(5);
        expect(timestampCheck.userTimeDateTime.length).toBeGreaterThan(10);
        expect(timestampCheck.userTimeText.length).toBeGreaterThan(5);
        expect(timestampCheck.asstTimeTitle.length).toBeGreaterThan(5);
        expect(timestampCheck.asstTimeDateTime.length).toBeGreaterThan(10);

        // 2. Selection quote-reply & quiet Quote button into composer.
        await page.evaluate(() => {
          const prose = document.querySelector(
            '[data-message-id="msg_today_asst"] [data-assistant-prose="true"] strong',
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

        const composerInput = page.locator("#composer-input");
        expect(await composerInput.inputValue()).toBe("> post-quantum\n\n");
        expect(await page.evaluate(() => document.activeElement?.id)).toBe("composer-input");

        // Clear and test the quiet Quote action button in MessageActions.
        await composerInput.fill("");
        await page
          .locator('[data-message-id="msg_yest_asst"] [data-testid="quote-message-button"]')
          .click();
        expect(await composerInput.inputValue()).toBe(
          "> Yesterday review: **telemetry** stays zero-outbound.\n\n",
        );
        expect(await page.evaluate(() => document.activeElement?.id)).toBe("composer-input");
        await composerInput.fill("");

        // 3. Clean plain/rich-text copy, raw Markdown copy, and native Share.
        await page
          .locator('[data-message-id="msg_today_asst"] [data-testid="copy-message-button"]')
          .click();
        await page
          .locator('[data-message-id="msg_today_asst"] [data-testid="copy-markdown-button"]')
          .click();
        await page
          .locator('[data-message-id="msg_today_asst"] [data-testid="share-message-button"]')
          .click();

        const clipboardAndShare = await page.evaluate(() => {
          const w = window as unknown as {
            __sharedPayloads: Array<{ text?: string }>;
            __copiedText: string[];
            __copiedRich: Array<{ plain: string; html: string }>;
          };
          return {
            shared: w.__sharedPayloads,
            raw: w.__copiedText,
            rich: w.__copiedRich,
          };
        });
        expect(clipboardAndShare.rich[0]?.plain).toBe(
          "Today update: post-quantum telemetry audit is complete.",
        );
        expect(clipboardAndShare.rich[0]?.html).toContain("<strong>post-quantum</strong>");
        expect(clipboardAndShare.raw[0]).toBe(
          "Today update: **post-quantum** telemetry audit is complete.",
        );
        expect(clipboardAndShare.shared[0]?.text).toBe(
          "Today update: post-quantum telemetry audit is complete.",
        );

        // 4. In-thread search substring highlights via CSS Custom Highlight API without mutating Markdown DOM.
        await page.evaluate(() => {
          const el = document.querySelector(
            '[data-message-id="msg_today_asst"] [data-assistant-prose="true"] p',
          );
          (window as unknown as { __proseRef: Element | null }).__proseRef = el;
        });

        await page.locator('[data-testid="thread-search-button"]').click();
        const searchInput = page.locator('[data-testid="thread-search-input"]');
        await searchInput.fill("telemetry");
        await page.waitForFunction(
          () => {
            const hl = (
              CSS as unknown as { highlights?: Map<string, { size: number }> }
            ).highlights?.get("unharness-search-match");
            return (hl?.size ?? 0) >= 3;
          },
          { timeout: 5000 },
        );

        const highlightInfo = await page.evaluate(() => {
          const highlights = (CSS as unknown as { highlights?: Map<string, { size: number }> })
            .highlights;
          const allSize = highlights?.get("unharness-search-match")?.size ?? 0;
          const activeSize = highlights?.get("unharness-search-active")?.size ?? 0;
          const currentEl = document.querySelector(
            '[data-message-id="msg_today_asst"] [data-assistant-prose="true"] p',
          );
          const sameNode =
            currentEl === (window as unknown as { __proseRef: Element | null }).__proseRef;
          const markCount = document.querySelectorAll('[data-assistant-prose="true"] mark').length;
          return { allSize, activeSize, sameNode, markCount };
        });
        expect(highlightInfo.allSize).toBeGreaterThanOrEqual(3);
        expect(highlightInfo.activeSize).toBeGreaterThanOrEqual(1);
        expect(highlightInfo.sameNode).toBe(true);
        expect(highlightInfo.markCount).toBe(0);

        // Dismiss search with Esc -> highlights cleared and pin-to-end preserved.
        await page.keyboard.press("Escape");
        await page.waitForFunction(
          () =>
            !(CSS as unknown as { highlights?: Map<string, unknown> }).highlights?.has(
              "unharness-search-match",
            ),
          { timeout: 5000 },
        );
        expect(await distFromBottom(page)).toBeLessThanOrEqual(40);

        // 5. Calm pulsing TTFT waiting indicator with elapsed seconds before first token/activity.
        const session = server.hub.getSession("main");
        if (!session) throw new Error("Missing main session");

        session.appendDurable("run.started", {
          run_id: "run_ttft_e2e",
          trigger: "user",
          model: "reference-sim-v0",
        });

        const waiting = page.locator('[data-testid="ttft-waiting-indicator"]');
        await waiting.waitFor({ state: "visible", timeout: 5000 });
        expect(await waiting.textContent()).toContain("Waiting ·");

        // Wait for elapsed seconds to tick >= 1s.
        await page.waitForFunction(
          () => {
            const el = document.querySelector<HTMLElement>(
              '[data-testid="ttft-waiting-indicator"]',
            );
            return Number(el?.dataset.elapsedSeconds ?? 0) >= 1;
          },
          { timeout: 5000 },
        );

        // Emit first token delta -> waiting indicator disappears immediately.
        session.emitTextDelta({
          run_id: "run_ttft_e2e",
          message_id: "msg_ttft_e2e",
          delta: "First token arrived.",
        });
        await waiting.waitFor({ state: "hidden", timeout: 5000 });

        session.appendDurable("message.created", {
          message_id: "msg_ttft_e2e",
          run_id: "run_ttft_e2e",
          role: "assistant",
          origin: "user",
          parts: [{ type: "text", text: "First token arrived." }],
        });
        session.appendDurable("run.finished", {
          run_id: "run_ttft_e2e",
          status: "completed",
        });
      },
    );
  }, 30000);
});
