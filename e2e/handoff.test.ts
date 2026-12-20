import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Browser } from "playwright";
import {
  type ReferenceServerHandle,
  startReferenceServer,
} from "../packages/reference-server/src/server";
import { launchE2EBrowser, WEB_DIST_DIR } from "./helpers";

function reservePort(): number {
  const probe = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      return new Response("ok");
    },
  });
  const port = probe.port ?? 0;
  probe.stop(true);
  return port;
}

describe("E2E: portable handoff artifact and Continue in… across two backends (UNH-96)", () => {
  let browser: Browser;

  beforeAll(async () => {
    browser = await launchE2EBrowser();
  });

  afterAll(async () => {
    await browser?.close();
  });

  test("renders full handoff payload on home backend and hands off to Pi on a secondary backend", async () => {
    const homePort = reservePort();
    const homeOrigin = `http://127.0.0.1:${homePort}`;

    let secondary: ReferenceServerHandle | null = await startReferenceServer({
      hostname: "127.0.0.1",
      port: 0,
      dbPath: ":memory:",
      backendId: "dev-bridge",
      displayName: "Dev Bridge",
      scenario: "multi-agent",
      webDistDir: false,
      allowedOrigins: [homeOrigin],
      cookie: { secure: false },
    });

    const home = await startReferenceServer({
      hostname: "127.0.0.1",
      port: homePort,
      dbPath: ":memory:",
      backendId: "home-assistant",
      displayName: "Personal Assistant",
      scenario: "handoff",
      webDistDir: WEB_DIST_DIR,
      allowedConnectOrigins: [secondary.url],
      cookie: { secure: false },
    });

    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();

    try {
      // 1. Pair home backend
      const homePair = await home.mintPairingCode({ baseUrl: home.url });
      await page.goto(homePair.url, { waitUntil: "domcontentloaded" });
      await page
        .locator('[data-testid="thread-items"]')
        .waitFor({ state: "visible", timeout: 15000 });

      // 2. Pair secondary multi-agent backend via Settings -> Connection
      await page.goto(`${home.url}/settings`, { waitUntil: "domcontentloaded" });
      await page
        .locator('[data-testid="secondary-backend-link-input"]')
        .waitFor({ state: "visible", timeout: 10000 });

      const secPair = await secondary.mintPairingCode({ baseUrl: secondary.url });
      await page.locator('[data-testid="secondary-backend-link-input"]').fill(secPair.url);
      await page.locator('[data-testid="add-secondary-backend-submit"]').click();

      await page
        .locator('[data-testid="secondary-backend-row"][data-backend-id="dev-bridge"]')
        .waitFor({ state: "visible", timeout: 10000 });

      // 3. Return to the home thread and verify the full handoff payload is rendered on the card
      await page.locator('[data-testid="settings-back-button"]').click();
      const handoffCard = page.locator('[data-handoff-card="true"]').first();
      await handoffCard.waitFor({ state: "visible", timeout: 10000 });

      const cardText = (await handoffCard.textContent()) ?? "";
      expect(cardText).toContain("Refactor relay config loader");
      expect(cardText).toContain("Split the config loader into per-module schemas");
      expect(cardText).toContain("Agreed on schema_version: 2 with fail-closed validation.");
      expect(cardText).toContain("No legacy v1 runtime fallback");
      expect(cardText).toContain("Preserve secret prefixes");
      expect(cardText).toContain("src/config.ts");
      expect(cardText).toContain("src/schemas/relay.ts");
      expect(cardText).toContain("#1");
      expect(cardText).toContain("Decision on the config layout");
      expect(cardText).toContain("acme/watch");
      expect(cardText).toContain("0a1b2c3");
      expect(cardText).toContain("Should unknown top-level keys warn or fail closed in dev mode?");

      // 4. Open Continue in… picker and verify Dev Bridge adapters (Pi, Claude Code) appear
      await handoffCard.locator('[data-testid="handoff-continue-button"]').click({ timeout: 5000 });
      const picker = handoffCard.locator('[data-testid="handoff-target-picker"]');
      await picker.waitFor({ state: "visible", timeout: 5000 });

      const piTarget = picker.locator(
        '[data-testid="handoff-target-option"][data-backend-id="dev-bridge"][data-agent-id="pi"]',
      );
      const claudeTarget = picker.locator(
        '[data-testid="handoff-target-option"][data-backend-id="dev-bridge"][data-agent-id="claude"]',
      );
      await piTarget.waitFor({ state: "visible", timeout: 5000 });
      await claudeTarget.waitFor({ state: "visible", timeout: 5000 });

      // 5. Click Pi on Dev Bridge -> capture POST /sessions body and verify it matches the visible card
      let capturedCreateBody: Record<string, unknown> | null = null;
      page.on("request", (req) => {
        if (req.method() === "POST" && req.url().endsWith("/usp/v1/sessions")) {
          const postData = req.postData();
          if (postData) {
            capturedCreateBody = JSON.parse(postData) as Record<string, unknown>;
          }
        }
      });

      await piTarget.click({ timeout: 5000 });
      await page.waitForURL(/\/b\/dev-bridge\/s\/sess_/, { timeout: 10000 });

      expect(capturedCreateBody).not.toBeNull();
      const sentHandoff = (capturedCreateBody as { handoff?: Record<string, unknown> } | null)
        ?.handoff;
      expect(sentHandoff).toBeDefined();
      const collectLeafValues = (value: unknown, key?: string): string[] => {
        if (key === "version") return [];
        if (typeof value === "string") return value.length > 0 ? [value] : [];
        if (typeof value === "number" || typeof value === "boolean") return [String(value)];
        if (Array.isArray(value)) return value.flatMap((item) => collectLeafValues(item));
        if (value && typeof value === "object") {
          return Object.entries(value as Record<string, unknown>).flatMap(([k, v]) =>
            collectLeafValues(v, k),
          );
        }
        return [];
      };
      for (const leaf of collectLeafValues(sentHandoff)) {
        expect(cardText).toContain(leaf);
      }

      // Verify the seeded thread on Dev Bridge contains the handoff context and assistant response
      const threadItems = page.locator('[data-testid="thread-items"]');
      await threadItems.waitFor({ state: "visible", timeout: 10000 });
      await page.waitForFunction(
        () => {
          const text = document.querySelector('[data-testid="thread-items"]')?.textContent ?? "";
          return (
            text.includes("Refactor relay config loader") &&
            text.includes("Split the config loader into per-module schemas") &&
            document.querySelectorAll('[data-role="assistant"]').length > 0
          );
        },
        undefined,
        { timeout: 15000 },
      );

      // Verify secondary server persisted the new Pi session with handoff title
      const match = /\/b\/dev-bridge\/s\/([^/?#]+)/.exec(page.url());
      expect(match?.[1]).toBeDefined();
      const createdSessionId = decodeURIComponent(match?.[1] ?? "");
      const persisted = secondary.hub.getSession(createdSessionId)?.getSummary();
      expect(persisted?.title).toBe("Refactor relay config loader");
      expect(persisted?.agent?.id).toBe("pi");
    } finally {
      await context.close();
      home.stop();
      secondary?.stop();
      secondary = null;
    }
  }, 30_000);
});
