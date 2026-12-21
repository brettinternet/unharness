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

        // Clear and test Quote in reply inside the ⋯ overflow menu.
        await composerInput.fill("");
        await page
          .locator('[data-message-id="msg_yest_asst"] [data-testid="message-overflow-button"]')
          .click();
        await page
          .locator('[data-testid="message-overflow-menu"] [data-testid="quote-message-button"]')
          .click();
        expect(await composerInput.inputValue()).toBe(
          "> Yesterday review: **telemetry** stays zero-outbound.\n\n",
        );
        expect(await page.evaluate(() => document.activeElement?.id)).toBe("composer-input");
        await composerInput.fill("");

        // 3. Clean plain/rich-text copy inline, and raw Markdown copy + native Share inside portaled overflow (⋯) without clipping behind the composer.
        await page
          .locator('[data-message-id="msg_today_asst"] [data-testid="copy-message-button"]')
          .click();
        await page
          .locator('[data-message-id="msg_today_asst"] [data-testid="message-overflow-button"]')
          .click();
        const overflowMenu = page.locator('[data-testid="message-overflow-menu"]');
        await overflowMenu.waitFor({ state: "visible", timeout: 5000 });
        const menuGeometry = await page.evaluate(() => {
          const menu = document.querySelector('[data-testid="message-overflow-menu"]');
          const thread = document.querySelector('[data-region="thread"]');
          if (!menu || !thread) return null;
          const menuRect = menu.getBoundingClientRect();
          const threadRect = thread.getBoundingClientRect();
          return {
            top: menuRect.top,
            bottom: menuRect.bottom,
            left: menuRect.left,
            right: menuRect.right,
            viewportWidth: window.innerWidth,
            viewportHeight: window.innerHeight,
            threadBottom: threadRect.bottom,
          };
        });
        if (!menuGeometry) {
          throw new Error("Expected overflow menu geometry");
        }
        expect(menuGeometry.top).toBeGreaterThanOrEqual(0);
        expect(menuGeometry.bottom).toBeLessThanOrEqual(menuGeometry.viewportHeight);
        expect(menuGeometry.bottom).toBeLessThanOrEqual(menuGeometry.threadBottom + 2);
        expect(menuGeometry.left).toBeGreaterThanOrEqual(0);
        expect(menuGeometry.right).toBeLessThanOrEqual(menuGeometry.viewportWidth);

        await overflowMenu.locator('[data-testid="copy-markdown-button"]').click();
        await page
          .locator('[data-message-id="msg_today_asst"] [data-testid="message-overflow-button"]')
          .click();
        await page
          .locator('[data-testid="message-overflow-menu"] [data-testid="share-message-button"]')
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

  test("removes assistant, user, and system messages via desktop overflow and mobile tap bar, persists across reload, and updates search and Artifacts & Links index (UNH-55)", async () => {
    // 1. Desktop flow: assistant overflow menu, user hover overflow, system row overflow,
    //    Artifacts & Links cleanup, search cleanup, and reload persistence.
    await withScenario(
      browser,
      {
        scenario: "proactive-briefing",
        viewport: { width: 1280, height: 860 },
        beforeNavigate: (server) => {
          const session = server.hub.getSession("main");
          if (!session) throw new Error("Missing main session");

          server.simulator.appendDurable(session, "artifact.created", {
            artifact_id: "art_del_only",
            message_id: "msg_rm_asst",
            kind: "text",
            title: "Disposable Note",
            mime_type: "text/plain",
            byte_size: 16,
            inline_preview: "secret draft",
          });
          server.simulator.appendDurable(session, "message.created", {
            message_id: "msg_rm_asst",
            role: "assistant",
            origin: "user",
            parts: [
              {
                type: "text",
                text: "Disposable briefing https://disposable.example.com with unique needle",
              },
              { type: "artifact", artifact_id: "art_del_only" },
            ],
          });
          server.simulator.appendDurable(session, "message.created", {
            message_id: "msg_rm_user",
            role: "user",
            origin: "user",
            parts: [{ type: "text", text: "User message to remove on desktop" }],
          });
          server.simulator.appendDurable(session, "message.created", {
            message_id: "msg_rm_sys",
            role: "system",
            origin: "user",
            parts: [{ type: "text", text: "System notice to remove" }],
          });
        },
      },
      async ({ page }) => {
        const asstRow = page.locator('[data-message-id="msg_rm_asst"]');
        const userRow = page.locator('[data-message-id="msg_rm_user"]');
        const sysRow = page.locator('[data-message-id="msg_rm_sys"]');
        await asstRow.waitFor({ state: "visible", timeout: 10000 });
        await userRow.waitFor({ state: "visible", timeout: 10000 });
        await sysRow.waitFor({ state: "visible", timeout: 10000 });

        // Verify the assistant's artifact and link are initially indexed.
        await page.locator('[data-testid="artifact-index-button"]').click();
        const indexSheet = page.locator('[data-testid="artifact-index"]');
        await indexSheet.waitFor({ state: "visible", timeout: 5000 });
        expect(await indexSheet.textContent()).toContain("Disposable Note");
        await page.keyboard.press("Escape");
        await indexSheet.waitFor({ state: "hidden", timeout: 5000 });

        // Remove assistant message from its ⋯ overflow menu.
        await asstRow.locator('[data-testid="message-overflow-button"]').click();
        await page
          .locator('[data-testid="message-overflow-menu"] [data-testid="remove-message-button"]')
          .click();
        await asstRow.waitFor({ state: "detached", timeout: 5000 });

        // Remove user message via desktop hover ⋯ overflow menu.
        await userRow.hover();
        await userRow.locator('[data-testid="message-overflow-button"]').click();
        await page
          .locator('[data-testid="message-overflow-menu"] [data-testid="remove-message-button"]')
          .click();
        await userRow.waitFor({ state: "detached", timeout: 5000 });

        // Remove system message via desktop hover ⋯ overflow menu.
        await sysRow.hover();
        await sysRow.locator('[data-testid="message-overflow-button"]').click();
        await page
          .locator('[data-testid="message-overflow-menu"] [data-testid="remove-message-button"]')
          .click();
        await sysRow.waitFor({ state: "detached", timeout: 5000 });

        // Exclusively referenced artifact/link dropped from index and search no longer matches.
        await page.locator('[data-testid="thread-search-button"]').click();
        await page.locator('[data-testid="thread-search-input"]').fill("unique needle");
        expect(await page.locator('[data-testid="thread-search-count"]').textContent()).toBe(
          "0 / 0",
        );
        await page.keyboard.press("Escape");

        const indexBtn = page.locator('[data-testid="artifact-index-button"]');
        if (await indexBtn.isVisible()) {
          await indexBtn.click();
          await indexSheet.waitFor({ state: "visible", timeout: 5000 });
          expect(await indexSheet.textContent()).not.toContain("Disposable Note");
          expect(await indexSheet.textContent()).not.toContain("disposable.example.com");
          await page.keyboard.press("Escape");
        }

        // Reload page -> removed messages stay gone from snapshot/rehydration.
        await page.reload();
        await page.locator('[data-row-kind="message"]').first().waitFor({
          state: "visible",
          timeout: 10000,
        });
        expect(await page.locator('[data-message-id="msg_rm_asst"]').count()).toBe(0);
        expect(await page.locator('[data-message-id="msg_rm_user"]').count()).toBe(0);
        expect(await page.locator('[data-message-id="msg_rm_sys"]').count()).toBe(0);
      },
    );

    // 2. Mobile flow (390x844): tap user bubble to reveal compact action bar + timestamp
    //    (without toggling during text selection) and remove live + across reload.
    await withScenario(
      browser,
      {
        scenario: "proactive-briefing",
        viewport: { width: 390, height: 844 },
        beforeNavigate: (server) => {
          const session = server.hub.getSession("main");
          if (!session) throw new Error("Missing main session");
          server.simulator.appendDurable(session, "message.created", {
            message_id: "msg_mobile_user",
            role: "user",
            origin: "user",
            parts: [{ type: "text", text: "Mobile tap target message" }],
          });
        },
      },
      async ({ page }) => {
        const mobileUserRow = page.locator('[data-message-id="msg_mobile_user"]');
        await mobileUserRow.waitFor({ state: "visible", timeout: 10000 });

        // At rest, no mobile action bar is rendered.
        expect(await mobileUserRow.locator('[data-testid="user-message-actions"]').count()).toBe(0);

        // Selecting text on the bubble does NOT toggle the action bar.
        await page.evaluate(() => {
          const bubble = document.querySelector<HTMLElement>(
            '[data-message-id="msg_mobile_user"] [title]',
          );
          if (!bubble?.firstChild) throw new Error("Missing mobile bubble text");
          const range = document.createRange();
          range.selectNodeContents(bubble.firstChild);
          const sel = window.getSelection();
          sel?.removeAllRanges();
          sel?.addRange(range);
          bubble.click();
        });
        expect(await mobileUserRow.locator('[data-testid="user-message-actions"]').count()).toBe(0);

        // Clear selection and tap the bubble -> reveals compact action bar with timestamp + Copy + Remove.
        await page.evaluate(() => window.getSelection()?.removeAllRanges());
        await mobileUserRow.getByText("Mobile tap target message").click();
        const mobileBar = mobileUserRow.locator('[data-testid="user-message-actions"]');
        await mobileBar.waitFor({ state: "visible", timeout: 5000 });
        expect(await mobileBar.locator("time").count()).toBe(1);
        expect(await mobileBar.locator('[data-testid="copy-message-button"]').isVisible()).toBe(
          true,
        );
        await mobileBar.locator('[data-testid="remove-message-button"]').click();
        await mobileUserRow.waitFor({ state: "detached", timeout: 5000 });

        // Stays removed across reload.
        await page.reload();
        await page.locator('[data-row-kind="message"]').first().waitFor({
          state: "visible",
          timeout: 10000,
        });
        expect(await page.locator('[data-message-id="msg_mobile_user"]').count()).toBe(0);
      },
    );
  }, 30000);

  test("breaks out wide code blocks and tables on desktop without overflow, preserves mobile layout, and persists Appearance controls (UNH-63)", async () => {
    await withScenario(
      browser,
      {
        viewport: { width: 1400, height: 800 },
        beforeNavigate: async (server) => {
          const session = server.hub.getSession("main");
          if (!session) throw new Error("Missing main session");

          session.appendDurable("message.created", {
            message_id: "msg_breakout",
            role: "assistant",
            origin: "user",
            parts: [
              {
                type: "text",
                text: [
                  "Normal prose paragraph that stays centered inside the forty-six rem reading column.",
                  "",
                  "```ts",
                  "export const veryWideConfigurationRecordForBreakoutVerification = { endpoint: 'https://api.example.test/v1/sessions', retries: 5 };",
                  "```",
                  "",
                  "| Service | Region | Latency P50 | Latency P99 | Error Rate | Status |",
                  "| --- | --- | ---: | ---: | ---: | --- |",
                  "| gateway | us-west-2 | 12ms | 44ms | 0.01% | healthy |",
                ].join("\n"),
              },
            ],
          });
        },
      },
      async ({ page }) => {
        const msg = page.locator('[data-message-id="msg_breakout"]');
        await msg.waitFor({ state: "visible", timeout: 10000 });

        // Desktop: wide code block and wide table expand past the 46rem prose column without overflow
        const desktopMetrics = await page.evaluate(() => {
          const thread = document.querySelector<HTMLElement>('[data-region="thread"]');
          const prose = document.querySelector<HTMLElement>(
            '[data-message-id="msg_breakout"] [data-assistant-prose="true"] > div > p',
          );
          const code = document.querySelector<HTMLElement>(
            '[data-message-id="msg_breakout"] [data-code-lang="ts"][data-breakout="true"]',
          );
          const table = document.querySelector<HTMLElement>(
            '[data-message-id="msg_breakout"] [data-breakout="true"]:has(table)',
          );
          if (!thread || !prose || !code || !table) {
            throw new Error("Missing breakout elements");
          }
          const proseRect = prose.getBoundingClientRect();
          const codeRect = code.getBoundingClientRect();
          const tableRect = table.getBoundingClientRect();
          return {
            docOverflow: document.documentElement.scrollWidth - window.innerWidth,
            threadOverflow: thread.scrollWidth - thread.clientWidth,
            proseWidth: proseRect.width,
            codeWidth: codeRect.width,
            tableWidth: tableRect.width,
            codeCenterDelta: Math.abs(
              codeRect.left + codeRect.width / 2 - (proseRect.left + proseRect.width / 2),
            ),
            tableCenterDelta: Math.abs(
              tableRect.left + tableRect.width / 2 - (proseRect.left + proseRect.width / 2),
            ),
          };
        });

        expect(desktopMetrics.docOverflow).toBeLessThanOrEqual(1);
        expect(desktopMetrics.threadOverflow).toBeLessThanOrEqual(1);
        expect(desktopMetrics.codeWidth).toBeGreaterThan(desktopMetrics.proseWidth + 60);
        expect(desktopMetrics.tableWidth).toBeGreaterThan(desktopMetrics.proseWidth + 60);
        expect(desktopMetrics.codeCenterDelta).toBeLessThanOrEqual(2);
        expect(desktopMetrics.tableCenterDelta).toBeLessThanOrEqual(2);

        // Mobile: layout stays unchanged inside the column with zero page overflow
        await page.setViewportSize({ width: 390, height: 844 });
        const mobileMetrics = await page.evaluate(() => {
          const prose = document.querySelector<HTMLElement>(
            '[data-message-id="msg_breakout"] [data-assistant-prose="true"] > div > p',
          );
          const code = document.querySelector<HTMLElement>(
            '[data-message-id="msg_breakout"] [data-code-lang="ts"][data-breakout="true"]',
          );
          const table = document.querySelector<HTMLElement>(
            '[data-message-id="msg_breakout"] [data-breakout="true"]:has(table)',
          );
          if (!prose || !code || !table) throw new Error("Missing mobile elements");
          return {
            docOverflow: document.documentElement.scrollWidth - window.innerWidth,
            proseWidth: prose.getBoundingClientRect().width,
            codeWidth: code.getBoundingClientRect().width,
            tableWidth: table.getBoundingClientRect().width,
          };
        });
        expect(mobileMetrics.docOverflow).toBeLessThanOrEqual(1);
        expect(mobileMetrics.codeWidth).toBeLessThanOrEqual(mobileMetrics.proseWidth + 2);
        expect(mobileMetrics.tableWidth).toBeLessThanOrEqual(mobileMetrics.proseWidth + 2);

        // Restore desktop and verify Settings -> Appearance controls & persistence
        await page.setViewportSize({ width: 1280, height: 800 });
        await page.goto(new URL("/settings", page.url()).toString(), {
          waitUntil: "domcontentloaded",
        });
        await page
          .locator('[data-region="settings"]')
          .waitFor({ state: "visible", timeout: 10000 });

        await page.locator('[data-theme-option="dark"]').click();
        await page.locator('[data-testid="warm-dark-toggle"]').click();
        await page.locator('[data-text-size-option="large"]').click();
        await page.locator('[data-density-option="compact"]').click();

        const attrsAfterClick = await page.evaluate(() => ({
          theme: document.documentElement.dataset.theme,
          darkVariant: document.documentElement.dataset.darkVariant,
          textSize: document.documentElement.dataset.textSize,
          density: document.documentElement.dataset.density,
          bg: getComputedStyle(document.documentElement)
            .getPropertyValue("--surface-canvas")
            .trim(),
          textBase: getComputedStyle(document.documentElement)
            .getPropertyValue("--text-base")
            .trim(),
        }));
        expect(attrsAfterClick).toEqual({
          theme: "dark",
          darkVariant: "warm",
          textSize: "large",
          density: "compact",
          bg: "#151311",
          textBase: "1.125rem",
        });

        // Reload and confirm persistence before first paint
        await page.reload({ waitUntil: "domcontentloaded" });
        await page
          .locator('[data-region="settings"]')
          .waitFor({ state: "visible", timeout: 10000 });
        const attrsAfterReload = await page.evaluate(() => ({
          theme: document.documentElement.dataset.theme,
          darkVariant: document.documentElement.dataset.darkVariant,
          textSize: document.documentElement.dataset.textSize,
          density: document.documentElement.dataset.density,
        }));
        expect(attrsAfterReload).toEqual({
          theme: "dark",
          darkVariant: "warm",
          textSize: "large",
          density: "compact",
        });
        expect(
          await page.locator('[data-testid="warm-dark-toggle"]').getAttribute("aria-checked"),
        ).toBe("true");
        expect(
          await page.locator('[data-text-size-option="large"]').getAttribute("aria-checked"),
        ).toBe("true");
        expect(
          await page.locator('[data-density-option="compact"]').getAttribute("aria-checked"),
        ).toBe("true");
      },
    );
  }, 30000);

  test("keeps short user bubbles single-line on mobile while capping long bubbles at 85% row width", async () => {
    await withScenario(
      browser,
      {
        viewport: { width: 390, height: 844 },
        beforeNavigate: async (server) => {
          const session = server.hub.getSession("main");
          if (!session) throw new Error("Missing main session");

          session.appendDurable("message.created", {
            message_id: "msg_user_short",
            role: "user",
            origin: "user",
            parts: [{ type: "text", text: "Try again" }],
          });
          session.appendDurable("message.created", {
            message_id: "msg_user_long",
            role: "user",
            origin: "user",
            parts: [
              {
                type: "text",
                text: "This is a much longer user message that should wrap cleanly inside the 85% maximum bubble width on mobile screens.",
              },
            ],
          });
        },
      },
      async ({ page }) => {
        await page
          .locator('[data-message-id="msg_user_short"]')
          .waitFor({ state: "visible", timeout: 10000 });

        const metrics = await page.evaluate(() => {
          const measureBubble = (messageId: string) => {
            const row = document.querySelector<HTMLElement>(`[data-message-id="${messageId}"]`);
            if (!row) throw new Error(`Missing row ${messageId}`);
            const bubble = row.querySelector<HTMLElement>(":scope > div > div");
            if (!bubble?.firstChild) throw new Error(`Missing bubble ${messageId}`);
            const range = document.createRange();
            range.selectNodeContents(bubble.firstChild);
            const lineRects = Array.from(range.getClientRects()).filter((r) => r.width > 0);
            const uniqueLineYs = new Set(lineRects.map((r) => Math.round(r.y)));
            const rowRect = row.getBoundingClientRect();
            const bubbleRect = bubble.getBoundingClientRect();
            return {
              lineCount: uniqueLineYs.size,
              rowWidth: rowRect.width,
              bubbleWidth: bubbleRect.width,
              rightDelta: Math.abs(rowRect.right - bubbleRect.right),
            };
          };
          return {
            short: measureBubble("msg_user_short"),
            long: measureBubble("msg_user_long"),
          };
        });

        expect(metrics.short.lineCount).toBe(1);
        expect(metrics.short.rightDelta).toBeLessThanOrEqual(1);
        expect(metrics.long.lineCount).toBeGreaterThan(1);
        expect(metrics.long.bubbleWidth).toBeLessThanOrEqual(metrics.long.rowWidth * 0.85 + 1);
        expect(metrics.long.rightDelta).toBeLessThanOrEqual(1);
      },
    );
  }, 30000);
});
