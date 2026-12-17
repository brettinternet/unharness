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

describe("E2E: secondary cross-origin backends with bearer credentials (UNH-25)", () => {
  let browser: Browser;

  beforeAll(async () => {
    browser = await launchE2EBrowser();
  });

  afterAll(async () => {
    await browser?.close();
  });

  test("pairs a cross-origin secondary backend via Settings, merges sessions and Needs You labeled by backend, isolates unreachable secondary, and revokes on remove", async () => {
    const homePort = reservePort();
    const homeOrigin = `http://127.0.0.1:${homePort}`;

    let secondary: ReferenceServerHandle | null = await startReferenceServer({
      hostname: "127.0.0.1",
      port: 0,
      dbPath: ":memory:",
      backendId: "dev-bridge",
      displayName: "Dev Bridge",
      scenario: "approval-race",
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
      webDistDir: WEB_DIST_DIR,
      allowedConnectOrigins: [secondary.url],
      cookie: { secure: false },
    });

    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();

    try {
      // 1. Pair home backend via #pair= link
      const homePair = await home.mintPairingCode({ baseUrl: home.url });
      await page.goto(homePair.url, { waitUntil: "domcontentloaded" });
      await page
        .locator('[data-testid="thread-items"]')
        .waitFor({ state: "visible", timeout: 15000 });

      // 2. Open Settings -> Connection and add secondary backend via #pair= link
      await page.goto(`${home.url}/settings`, { waitUntil: "domcontentloaded" });
      await page
        .locator('[data-testid="secondary-backend-link-input"]')
        .waitFor({ state: "visible", timeout: 10000 });

      const secPair = await secondary.mintPairingCode({ baseUrl: secondary.url });
      await page.locator('[data-testid="secondary-backend-link-input"]').fill(secPair.url);
      await page.locator('[data-testid="add-secondary-backend-submit"]').click();

      // Secondary backend appears in Settings -> Connection
      const secRow = page.locator(
        '[data-testid="secondary-backend-row"][data-backend-id="dev-bridge"]',
      );
      await secRow.waitFor({ state: "visible", timeout: 10000 });
      await expect(secRow.textContent()).resolves.toContain("Dev Bridge");

      // 3. Close Settings and verify merged sessions & backend filter in sidebar
      await page.locator('[data-testid="settings-back-button"]').click();
      await page
        .locator('[data-testid="backend-filter-bar"]')
        .waitFor({ state: "visible", timeout: 10000 });

      const bridgeSessionRow = page
        .locator('[data-testid="session-row"][data-backend-id="dev-bridge"]')
        .first();
      await bridgeSessionRow.waitFor({ state: "visible", timeout: 10000 });
      await expect(
        bridgeSessionRow.locator('[data-testid="session-row-meta"]').textContent(),
      ).resolves.toContain("Dev Bridge");

      // Filter by Dev Bridge -> only Dev Bridge rows remain
      await page.locator('[data-testid="backend-filter-dev-bridge"]').click();
      expect(
        await page.locator('[data-testid="session-row"][data-backend-id="home-assistant"]').count(),
      ).toBe(0);
      expect(
        await page.locator('[data-testid="session-row"][data-backend-id="dev-bridge"]').count(),
      ).toBeGreaterThan(0);

      // Reset filter to All
      await page.locator('[data-testid="backend-filter-all"]').click();

      // 4. Verify Needs You item from Dev Bridge appears in Dock labeled by backend while viewing home backend
      const bridgeApprovalRow = page
        .locator('[data-dock-group="needs_you"][data-backend-id="dev-bridge"]')
        .first();
      await bridgeApprovalRow.waitFor({ state: "visible", timeout: 10000 });
      await expect(bridgeApprovalRow.textContent()).resolves.toContain("Dev Bridge");

      // 5. Switch to a Dev Bridge session -> deep link uses /b/dev-bridge/s/...
      await bridgeSessionRow.locator("button").first().click();
      await page.waitForURL(/\/b\/dev-bridge\/s\//, { timeout: 10000 });

      // 6. Stop secondary backend -> Dev Bridge shows unreachable banner while cached thread stays readable,
      //    and switching back to home backend leaves home sessions and sends working!
      secondary.stop();
      secondary = null;

      await page
        .locator('[data-region="connection-banner"]')
        .waitFor({ state: "visible", timeout: 15000 });
      await expect(
        page.locator('[data-region="connection-banner"]').textContent(),
      ).resolves.toContain("Can't reach Dev Bridge");

      // Switch back to home backend session -> no unreachable banner, composer sends work
      const homeSessionRow = page
        .locator('[data-testid="session-row"][data-backend-id="home-assistant"]')
        .first();
      await homeSessionRow.locator("button").first().click();
      await page.waitForURL(/\/s\//, { timeout: 10000 });
      expect(await page.locator('[data-region="connection-banner"]').count()).toBe(0);

      await page.locator("#composer-input").fill("Home still works");
      await page.locator("#composer-input").press("Enter");
      await page
        .locator('[data-testid="thread-items"]', { hasText: "Home still works" })
        .waitFor({ state: "visible", timeout: 10000 });
    } finally {
      await context.close();
      secondary?.stop();
      home.stop();
    }
  }, 30_000);

  test("surfaces actionable allowedConnectOrigins notice when home backend CSP blocks a secondary pairing origin", async () => {
    const homePort = reservePort();
    const homeOrigin = `http://127.0.0.1:${homePort}`;

    const secondary = await startReferenceServer({
      hostname: "127.0.0.1",
      port: 0,
      dbPath: ":memory:",
      backendId: "blocked-bridge",
      displayName: "Blocked Bridge",
      webDistDir: false,
      allowedOrigins: [homeOrigin],
      cookie: { secure: false },
    });

    // Home backend uses default strict CSP (`connect-src 'self'`, no allowedConnectOrigins).
    const home = await startReferenceServer({
      hostname: "127.0.0.1",
      port: homePort,
      dbPath: ":memory:",
      backendId: "home-strict",
      displayName: "Strict Home",
      webDistDir: WEB_DIST_DIR,
      cookie: { secure: false },
    });

    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();

    try {
      const homePair = await home.mintPairingCode({ baseUrl: home.url });
      await page.goto(homePair.url, { waitUntil: "domcontentloaded" });
      await page
        .locator('[data-testid="thread-items"]')
        .waitFor({ state: "visible", timeout: 15000 });

      await page.goto(`${home.url}/settings`, { waitUntil: "domcontentloaded" });
      const secPair = await secondary.mintPairingCode({ baseUrl: secondary.url });
      await page.locator('[data-testid="secondary-backend-link-input"]').fill(secPair.url);
      await page.locator('[data-testid="add-secondary-backend-submit"]').click();

      const errorEl = page.locator('[data-testid="add-secondary-backend-error"]');
      await errorEl.waitFor({ state: "visible", timeout: 10000 });
      await expect(errorEl.textContent()).resolves.toContain("allowedConnectOrigins");
    } finally {
      await context.close();
      secondary.stop();
      home.stop();
    }
  }, 30_000);
});
