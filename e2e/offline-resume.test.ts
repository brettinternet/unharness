import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Browser } from "playwright";
import { launchE2EBrowser, withScenario } from "./helpers";

let browser: Browser;

beforeAll(async () => {
  browser = await launchE2EBrowser();
});

afterAll(async () => {
  await browser?.close();
});

describe("E2E: offline-resume without duplicates", () => {
  test("replaces live message.partial with durable message.created and reloads cleanly with zero duplicate rows", async () => {
    await withScenario(
      browser,
      {
        scenario: "offline-resume",
        viewport: { width: 1024, height: 700 },
      },
      async ({ server, page }) => {
        await page.locator('[data-live="true"]').waitFor({ state: "visible", timeout: 15000 });
        await page
          .locator('[data-row-kind="activity"]')
          .waitFor({ state: "visible", timeout: 15000 });

        const partialInfo = await page.evaluate(() => {
          const act = document.querySelector<HTMLElement>('[data-row-kind="activity"]');
          const live = document.querySelector<HTMLElement>('[data-live="true"]');
          return {
            stepCount: Number(act?.dataset.stepCount ?? 0),
            partialText: live?.textContent?.trim() ?? "",
          };
        });
        expect(partialInfo.stepCount).toBe(2);
        expect(partialInfo.partialText).toContain("3 of 5 folders processed");

        // Complete the in-progress run on the server with the same `message_id`
        const mainSession = server.hub.getSession("main");
        expect(mainSession).toBeDefined();
        if (!mainSession) return;

        server.simulator.appendDurable(mainSession, "tool.completed", {
          tool_call_id: "tool_or_05",
          run_id: "run_or_05",
          status: "ok",
          summary: "Synced all 5 note folders",
        });
        server.simulator.appendDurable(mainSession, "message.created", {
          message_id: "msg_or_a_05",
          role: "assistant",
          origin: "user",
          parts: [
            { type: "thinking", text: "Reconciling missed offline updates." },
            { type: "text", text: "Synced all 5 note folders cleanly." },
          ],
        });
        server.simulator.appendDurable(mainSession, "run.finished", {
          run_id: "run_or_05",
          status: "completed",
        });

        await page.waitForFunction(
          () =>
            !document.querySelector('[data-live="true"]') &&
            document.querySelectorAll('[data-message-id="msg_or_a_05"]').length === 1,
          { timeout: 15000 },
        );

        // Reload the page to exercise durable resume (cached thread + SSE replay) without duplicates
        await page.reload({ waitUntil: "domcontentloaded" });
        await page
          .locator('[data-message-id="msg_or_a_05"]')
          .waitFor({ state: "visible", timeout: 15000 });

        const afterReload = await page.evaluate(() => {
          const els = Array.from(document.querySelectorAll<HTMLElement>("[data-message-id]"));
          const ids = els.map((el) => el.dataset.messageId ?? "");
          const counts = new Map<string, number>();
          for (const id of ids) {
            counts.set(id, (counts.get(id) ?? 0) + 1);
          }
          const duplicates = Array.from(counts.entries()).filter(([, count]) => count > 1);
          const finalText =
            document.querySelector('[data-message-id="msg_or_a_05"]')?.textContent?.trim() ?? "";
          return {
            totalMessages: ids.length,
            duplicates,
            finalText,
            hasLiveDraft: Boolean(document.querySelector('[data-live="true"]')),
          };
        });

        expect(afterReload.totalMessages).toBeGreaterThanOrEqual(10);
        expect(afterReload.duplicates).toEqual([]);
        expect(afterReload.hasLiveDraft).toBe(false);
        expect(afterReload.finalText).toContain("Synced all 5 note folders cleanly.");
      },
    );
  }, 30000);

  test("opens the cached thread offline after a single online visit", async () => {
    await withScenario(browser, {}, async ({ context, page }) => {
      // Installed means the precache is complete; nothing is reloaded or revisited online.
      await page.waitForFunction(() => navigator.serviceWorker.controller?.state === "activated");
      const messageId = await page
        .locator("[data-message-id]")
        .first()
        .getAttribute("data-message-id");
      await page.waitForFunction(
        (id) =>
          new Promise<boolean>((resolve) => {
            const open = indexedDB.open("unharness-client");
            open.onsuccess = () => {
              const read = open.result.transaction("threads").objectStore("threads").getAll();
              read.onsuccess = () => {
                open.result.close();
                resolve(JSON.stringify(read.result).includes(id));
              };
            };
          }),
        messageId ?? "",
      );

      await context.setOffline(true);
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.locator(`[data-message-id="${messageId}"]`).waitFor({ timeout: 15000 });
      expect(await page.locator('[data-region="app-recovery"]').count()).toBe(0);
    });
  }, 30000);

  test("survives a container redeploy (502 on SSE and asset fetches) without blanking and auto-recovers when back", async () => {
    await withScenario(
      browser,
      {
        scenario: "offline-resume",
        viewport: { width: 1024, height: 700 },
      },
      async ({ server, page }) => {
        await page.locator('[data-live="true"]').waitFor({ state: "visible", timeout: 15000 });

        let redeploying = true;
        await page.route("**/*", async (route) => {
          if (redeploying) {
            await route.fulfill({
              status: 502,
              contentType: "text/plain; charset=utf-8",
              body: "Bad Gateway",
            });
            return;
          }
          await route.continue();
        });

        // Simulate the container restarting and closing active SSE streams.
        server.hub.closeAllStreams();

        // Connection banner must render smoothly over the cached thread (not crash into a blank screen).
        await page
          .locator('[data-region="connection-banner"]')
          .waitFor({ state: "visible", timeout: 15000 });
        expect(await page.locator('[data-region="thread"]').isVisible()).toBe(true);
        expect(await page.locator('[data-region="app-recovery"]').count()).toBe(0);

        // Bring the server back and emit a new durable message.
        redeploying = false;
        const mainSession = server.hub.getSession("main");
        expect(mainSession).toBeDefined();
        if (mainSession) {
          server.simulator.appendDurable(mainSession, "message.created", {
            message_id: "msg_post_redeploy_01",
            role: "assistant",
            origin: "user",
            parts: [{ type: "text", text: "Back online after redeploy." }],
          });
        }

        // Banner clears automatically and new message arrives without manual reload.
        await page
          .locator('[data-region="connection-banner"]')
          .waitFor({ state: "hidden", timeout: 15000 });
        await page
          .locator('[data-message-id="msg_post_redeploy_01"]')
          .waitFor({ state: "visible", timeout: 15000 });
      },
    );
  }, 30000);
});
