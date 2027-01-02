import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Browser } from "playwright";
import { startReferenceServer } from "../packages/reference-server/src/server";
import { launchE2EBrowser, WEB_DIST_DIR, withScenario } from "./helpers";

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

  test("keeps the thread up when a screen or renderer cannot be fetched, and recovers without a reload", async () => {
    const server = await startReferenceServer({
      port: 0,
      dbPath: ":memory:",
      webDistDir: WEB_DIST_DIR,
      keepaliveIntervalMs: 20000,
    });
    // A service worker would serve the chunks from its cache.
    const context = await browser.newContext({
      serviceWorkers: "block",
      viewport: { width: 390, height: 844 },
      hasTouch: true,
    });
    try {
      const page = await context.newPage();
      await page.goto((await server.mintPairingCode()).url);
      await page.locator('[data-testid="thread-items"]').waitFor({ timeout: 15000 });
      let loads = 0;
      page.on("load", () => {
        loads += 1;
      });

      // The chunks fail, and so does the request that tells a stale build from no connection.
      const outOfReach = /\/assets\/(mermaid-|SettingsView-)|\/usp\/v1\/info$/;
      await context.route(outOfReach, (route) => route.abort());
      const session = server.hub.getSession("main");
      if (!session) throw new Error("no main session");
      server.simulator.appendDurable(session, "message.created", {
        message_id: "msg_diagram",
        role: "assistant",
        origin: "user",
        parts: [{ type: "text", text: "```mermaid\ngraph TD\n  A-->B\n```" }],
      });
      await page.getByText("mermaid · needs a connection").waitFor();

      await page.locator('[data-testid="nav-drawer-button"]').tap();
      await page.locator('[data-testid="open-settings-button"]:visible').tap();
      await page.getByText("Settings needs a connection").waitFor();
      expect(await page.locator("#composer-input").isVisible()).toBe(true);

      await context.unroute(outOfReach);
      await context.setOffline(true);
      await context.setOffline(false);
      await page.locator('[data-mermaid-diagram="img"]').waitFor();
      await page.locator('[data-testid="nav-drawer-button"]').tap();
      await page.locator('[data-testid="open-settings-button"]:visible').tap();
      await page.locator('[data-region="settings"]').waitFor();
      await page.locator('[data-testid="settings-back-button"]').tap();

      // Requests fail and recover while the stream stays up, so nothing announces the reconnect.
      const renderer = /\/assets\/math-|\/usp\/v1\/info$/;
      await context.route(renderer, (route) => route.abort());
      const probed = page.waitForEvent("requestfailed", (request) =>
        request.url().endsWith("/usp/v1/info"),
      );
      server.simulator.appendDurable(session, "message.created", {
        message_id: "msg_math",
        role: "assistant",
        origin: "user",
        parts: [{ type: "text", text: "$$x^2$$" }],
      });
      await probed;
      await context.unroute(renderer);
      await page.locator("math").waitFor();
      expect(loads).toBe(0);

      // Stop needs no chunk: once a run shows, nothing more can be fetched.
      server.simulator.appendDurable(session, "run.started", { run_id: "run_1", trigger: "user" });
      const stop = page.locator('[data-testid="composer-action-button"][data-action="stop"]');
      await stop.waitFor();
      await new Promise((resolve) => setTimeout(resolve, 1000));
      await context.route("**/assets/**", (route) => route.abort());
      await context.route("**/usp/v1/sessions/main/stop", (route) => route.abort(), { times: 1 });
      await stop.tap();
      await page.getByText("Couldn't send Stop").waitFor();
      const stopped = page.waitForResponse((response) => response.url().endsWith("/stop"));
      await stop.tap();
      expect((await stopped).status()).toBe(200);
      expect(loads).toBe(0);
    } finally {
      await context.close();
      server.stop();
    }
  }, 30000);
});
