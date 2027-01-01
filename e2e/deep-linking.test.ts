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

describe("E2E: path-based deep linking (/s/<id>, /s/<id>/<target>, /s/<id>/artifacts/<id>, /settings)", () => {
  test("session switching updates /s/<id>, Back/Forward navigates sessions, reload preserves /s/<id> and /settings, and unknown sessions fall back to /", async () => {
    await withScenario(
      browser,
      {
        scenario: "offline-resume",
        viewport: { width: 1120, height: 740 },
        beforeNavigate: (server) => {
          const ops = server.hub.createSession({
            id: "ops",
            title: "Ops Watch",
            default: false,
          });
          const initial = ops.getSummary();
          server.store.saveSession({
            id: initial.id,
            title: initial.title,
            status: initial.status,
            is_default: false,
            epoch: initial.epoch,
            last_seq: initial.last_seq,
            read_seq: initial.read_seq,
            updated_at: "2026-04-12T10:15:00Z",
          });
          server.simulator.appendDurable(
            ops,
            "message.created",
            {
              message_id: "msg_ops_1",
              role: "assistant",
              origin: "user",
              parts: [{ type: "text", text: "Ops session ready for deep link verification." }],
            },
            { ts: "2026-04-12T10:15:01Z" },
          );
        },
      },
      async ({ server, page }) => {
        // Click Ops session in desktop sidebar -> pushes /s/ops.
        const sidebar = page.locator('[data-region="session-sidebar"]');
        await sidebar.waitFor({ state: "visible", timeout: 5000 });
        await sidebar.locator('[data-testid="session-row"][data-session-id="ops"]').click();
        await page.waitForFunction(() => window.location.pathname === "/s/ops", { timeout: 5000 });
        await page.waitForFunction(
          () => document.querySelector("header h1")?.textContent === "Ops Watch",
          { timeout: 5000 },
        );

        // Reload on /s/ops preserves the Ops session.
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.locator('[data-region="thread"]').waitFor({ state: "visible", timeout: 10000 });
        expect(new URL(page.url()).pathname).toBe("/s/ops");
        await page.waitForFunction(
          () => document.querySelector("header h1")?.textContent === "Ops Watch",
          { timeout: 5000 },
        );

        // Open Settings -> pushes /settings, reload preserves /settings, Back returns to /s/ops.
        await sidebar.locator('[data-testid="open-settings-button"]').click();
        await page.locator('[data-region="settings"]').waitFor({ state: "visible", timeout: 5000 });
        expect(new URL(page.url()).pathname).toBe("/settings");

        await page.reload({ waitUntil: "domcontentloaded" });
        await page
          .locator('[data-region="settings"]')
          .waitFor({ state: "visible", timeout: 10000 });
        expect(new URL(page.url()).pathname).toBe("/settings");

        await page.goBack({ waitUntil: "domcontentloaded" });
        await page
          .locator('[data-region="settings"]')
          .waitFor({ state: "detached", timeout: 5000 });
        expect(new URL(page.url()).pathname).toBe("/s/ops");

        // Unknown session ID falls back to default session and replaces URL with /.
        await page.goto(`${server.url}/s/does-not-exist`, { waitUntil: "domcontentloaded" });
        await page.locator('[data-region="thread"]').waitFor({ state: "visible", timeout: 10000 });
        await page.waitForFunction(() => window.location.pathname === "/", { timeout: 5000 });
        await page.waitForFunction(
          () => document.querySelector("header h1")?.textContent !== "Ops Watch",
          { timeout: 5000 },
        );
      },
    );
  }, 30_000);

  test("unauthenticated deep link renders PairingScreen in place and resumes requested route after pairing", async () => {
    const server = await startReferenceServer({
      port: 0,
      dbPath: ":memory:",
      scenario: "offline-resume",
      webDistDir: WEB_DIST_DIR,
    });
    const ops = server.hub.createSession({
      id: "ops",
      title: "Ops Watch",
      default: false,
    });
    const opsSummary = ops.getSummary();
    server.store.saveSession({
      id: opsSummary.id,
      title: opsSummary.title,
      status: opsSummary.status,
      is_default: false,
      epoch: opsSummary.epoch,
      last_seq: opsSummary.last_seq,
      read_seq: opsSummary.read_seq,
      updated_at: "2026-04-12T10:15:00Z",
    });
    server.simulator.appendDurable(
      ops,
      "message.created",
      {
        message_id: "msg_ops_unauth",
        role: "assistant",
        origin: "user",
        parts: [{ type: "text", text: "Resumed after pairing." }],
      },
      { ts: "2026-04-12T10:15:01Z" },
    );

    const context = await browser.newContext({ viewport: { width: 1120, height: 740 } });
    const page = await context.newPage();
    try {
      // Unauthenticated visit to /s/ops shows PairingScreen while keeping /s/ops in the URL bar.
      await page.goto(`${server.url}/s/ops`, { waitUntil: "domcontentloaded" });
      await page.locator("#pairing-input").waitFor({ state: "visible", timeout: 10000 });
      expect(new URL(page.url()).pathname).toBe("/s/ops");

      // Submit a valid pairing code manually -> resumes directly into /s/ops.
      const pair = await server.mintPairingCode();
      await page.locator("#pairing-input").fill(pair.code);
      await page.locator('button[type="submit"]').click();

      await page.locator('[data-region="thread"]').waitFor({ state: "visible", timeout: 10000 });
      expect(new URL(page.url()).pathname).toBe("/s/ops");
      await page.waitForFunction(
        () => document.querySelector("header h1")?.textContent === "Ops Watch",
        { timeout: 5000 },
      );
      await page.locator('[data-message-id="msg_ops_unauth"]').waitFor({
        state: "visible",
        timeout: 5000,
      });
    } finally {
      await context.close();
      server.stop();
    }
  }, 30_000);

  test("/s/<session>/<approval_id> opens dock approval card and normalizes URL to /s/<session>", async () => {
    await withScenario(
      browser,
      {
        scenario: "approval-race",
        viewport: { width: 1024, height: 700 },
      },
      async ({ server, page }) => {
        const targetApproval = server.hub.getAttention().pending_approvals[0];
        expect(targetApproval).toBeDefined();
        if (!targetApproval) return;

        await page.goto(
          `${server.url}/s/${encodeURIComponent(targetApproval.session_id)}/${encodeURIComponent(targetApproval.approval_id)}`,
          { waitUntil: "domcontentloaded" },
        );

        await page
          .locator(
            `[data-testid="approval-card"][data-approval-surface="dock"][data-approval-id="${targetApproval.approval_id}"]`,
          )
          .waitFor({ state: "visible", timeout: 10000 });

        await page.waitForFunction(
          (sid) => window.location.pathname === `/s/${encodeURIComponent(sid)}`,
          targetApproval.session_id,
          { timeout: 5000 },
        );
      },
    );
  }, 30_000);

  test("/s/<session>/<message_id> scrolls to an older message (paging history) and /s/<session>/artifacts/<artifact_id> opens ArtifactViewer", async () => {
    await withScenario(
      browser,
      {
        scenario: "proactive-briefing",
        viewport: { width: 1120, height: 740 },
        beforeNavigate: (server) => {
          // Prepend an older session with >60 messages so message #1 requires paging older history.
          const deep = server.hub.createSession({
            id: "deep-history",
            title: "Deep History",
            default: false,
          });
          const deepSummary = deep.getSummary();
          server.store.saveSession({
            id: deepSummary.id,
            title: deepSummary.title,
            status: deepSummary.status,
            is_default: false,
            epoch: deepSummary.epoch,
            last_seq: deepSummary.last_seq,
            read_seq: deepSummary.read_seq,
            updated_at: "2026-04-12T08:00:00Z",
          });
          for (let i = 1; i <= 65; i += 1) {
            server.simulator.appendDurable(
              deep,
              "message.created",
              {
                message_id: `msg_hist_${i}`,
                role: i % 2 === 0 ? "assistant" : "user",
                origin: "user",
                parts: [{ type: "text", text: `History message number ${i}` }],
              },
              {
                ts: `2026-04-12T08:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}Z`,
              },
            );
          }
        },
      },
      async ({ server, page }) => {
        // 1. Deep link to message #1 (outside initial 50-event snapshot) pages history, scrolls into view, and briefly highlights.
        await page.goto(`${server.url}/s/deep-history/msg_hist_1`, {
          waitUntil: "domcontentloaded",
        });
        const targetMsg = page.locator('[data-message-id="msg_hist_1"]');
        await targetMsg.waitFor({ state: "visible", timeout: 10000 });
        await page.waitForFunction(
          () => {
            const el = document.querySelector('[data-message-id="msg_hist_1"]');
            return (
              el?.getAttribute("data-open-target") === "true" &&
              el?.getAttribute("data-search-highlighted") === "true"
            );
          },
          { timeout: 5000 },
        );

        // 1b. Clicking an assistant timestamp copies its full deep link without navigating; overflow Copy link covers user rows too.
        await page.evaluate(() => {
          let lastCopied = "";
          Object.defineProperty(window, "__copiedLink", {
            get: () => lastCopied,
            configurable: true,
          });
          Object.defineProperty(navigator, "clipboard", {
            value: {
              writeText: async (text: string) => {
                lastCopied = text;
              },
            },
            configurable: true,
          });
        });

        const asstLink = page.locator(
          '[data-message-id="msg_hist_2"] [data-testid="message-link"]',
        );
        await asstLink.waitFor({ state: "visible", timeout: 5000 });
        expect(await asstLink.getAttribute("href")).toBe("/s/deep-history/msg_hist_2");
        await asstLink.click();
        await page.waitForFunction(
          () =>
            document
              .querySelector('[data-message-id="msg_hist_2"] [data-testid="message-link"]')
              ?.getAttribute("data-copied") === "true",
          { timeout: 3000 },
        );
        expect(new URL(page.url()).pathname).toBe("/s/deep-history/msg_hist_1");
        expect(
          await page
            .locator(
              '[data-message-id="msg_hist_2"] [data-testid="message-overflow-button"] circle',
            )
            .count(),
        ).toBe(3);
        const copiedAsstUrl = await page.evaluate(
          () => (window as unknown as { __copiedLink?: string }).__copiedLink ?? "",
        );
        expect(copiedAsstUrl).toBe(`${server.url}/s/deep-history/msg_hist_2`);

        await page
          .locator('[data-message-id="msg_hist_1"] [data-testid="message-overflow-button"]')
          .click();
        await page
          .locator('[data-testid="message-overflow-menu"] [data-testid="copy-link-button"]')
          .click();
        const copiedUserUrl = await page.evaluate(
          () => (window as unknown as { __copiedLink?: string }).__copiedLink ?? "",
        );
        expect(copiedUserUrl).toBe(`${server.url}/s/deep-history/msg_hist_1`);

        // 2. Deep link to an artifact in main opens ArtifactViewer; closing normalizes URL to /s/main.
        const mainSession = server.hub.getSession("main");
        expect(mainSession).toBeDefined();
        if (!mainSession) return;
        const mainSnapshot = mainSession.buildSnapshot(100);
        const artifactEvent = mainSnapshot.events.find((e) => e.event === "artifact.created");
        expect(artifactEvent).toBeDefined();
        if (artifactEvent?.event !== "artifact.created") return;
        const artifactId = String(artifactEvent.data.artifact_id);

        await page.goto(`${server.url}/s/main/artifacts/${encodeURIComponent(artifactId)}`, {
          waitUntil: "domcontentloaded",
        });
        const viewer = page.locator('[data-testid="artifact-viewer"]');
        await viewer.waitFor({ state: "visible", timeout: 10000 });
        expect(await viewer.getAttribute("data-artifact-viewer")).toBe(artifactId);

        await viewer.locator('[data-testid="artifact-viewer-close"]').click();
        await viewer.waitFor({ state: "detached", timeout: 5000 });
        expect(new URL(page.url()).pathname).toBe("/s/main");
      },
    );
  }, 30_000);
});

describe("E2E: pairing chunk that fails to load", () => {
  for (const via of ["link", "typed code"] as const) {
    test(`keeps the ${via} and a lasting error across the recovery reload, then retries`, async () => {
      const server = await startReferenceServer({
        port: 0,
        dbPath: ":memory:",
        webDistDir: WEB_DIST_DIR,
      });
      // A service worker would serve the chunk from its precache.
      const context = await browser.newContext({ serviceWorkers: "block" });
      try {
        const page = await context.newPage();
        let loads = 0;
        const reloaded = new Promise<void>((resolve) => {
          page.on("load", () => {
            loads += 1;
            if (loads === 2) resolve();
          });
        });
        await page.route("**/assets/pairing-actions-*.js", (route) => route.abort());
        const pair = await server.mintPairingCode();
        const input = page.locator("#pairing-input");
        if (via === "link") {
          await page.goto(pair.url);
        } else {
          await page.goto(server.url);
          await input.fill(pair.code);
          await page.getByRole("button", { name: "Pair" }).click();
        }

        await reloaded;
        await page.getByRole("alert").waitFor();
        expect(await input.inputValue()).toBe(pair.code);

        await page.unroute("**/assets/pairing-actions-*.js");
        await page.getByRole("button", { name: "Pair" }).click();
        await page.locator('[data-testid="thread-items"]').waitFor({ timeout: 15000 });
        expect(loads).toBe(2);
      } finally {
        await context.close();
        server.stop();
      }
    }, 30000);
  }
});

describe("E2E: pairing link opened while the backend is unreachable", () => {
  test("keeps the code in this tab, unpaired or paired, until the user sends it again", async () => {
    const server = await startReferenceServer({
      port: 0,
      dbPath: ":memory:",
      webDistDir: WEB_DIST_DIR,
      keepaliveIntervalMs: 20000,
    });
    const context = await browser.newContext({ serviceWorkers: "block" });
    const api = "**/usp/v1/**";
    try {
      const page = await context.newPage();
      const kept = () => page.evaluate(() => sessionStorage.getItem("unharness:pair"));
      const thread = page.locator('[data-testid="thread-items"]');

      await context.route(api, (route) => route.abort());
      const first = await server.mintPairingCode();
      await page.goto(first.url);
      await page.getByRole("alert").waitFor();
      await page.reload();
      const input = page.locator("#pairing-input");
      await input.waitFor();
      expect(await input.inputValue()).toBe(first.code);
      expect(page.url()).not.toContain(first.code);

      await context.unroute(api);
      await page.getByRole("button", { name: "Pair" }).click();
      await thread.waitFor({ timeout: 15000 });
      expect(await kept()).toBeNull();

      // Already paired, and the next link arrives without a navigation.
      await context.route(api, (route) => route.abort());
      const second = await server.mintPairingCode();
      await page.evaluate((code) => {
        location.hash = `pair=${code}`;
      }, second.code);
      const replace = page.getByRole("button", { name: "Replace", exact: true });
      await replace.waitFor();
      const failed = page.waitForEvent("requestfailed", (r) => r.url().endsWith("/usp/v1/pair"));
      await replace.click();
      await failed;
      expect(await kept()).toBe(second.code);

      await context.unroute(api);
      await replace.click();
      await replace.waitFor({ state: "hidden" });
      expect(await kept()).toBeNull();
    } finally {
      await context.close();
      server.stop();
    }
  }, 30000);
});
