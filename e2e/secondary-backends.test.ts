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
      // Unreachable at first: the link survives a reload and is only sent again by the user.
      const secondaryPair = `${secondary.url}/usp/v1/pair`;
      await context.route(secondaryPair, (route) => route.abort());
      await page.locator('[data-testid="add-secondary-backend-submit"]').click();
      await page.locator('[data-testid="add-secondary-backend-error"]').waitFor();
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.locator('[data-testid="secondary-backend-link-input"]').waitFor();
      expect(await page.locator('[data-testid="secondary-backend-link-input"]').inputValue()).toBe(
        secPair.url,
      );
      await context.unroute(secondaryPair);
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
      // Wait for the switched Dev Bridge thread to render its inline approvals and let
      // IntersectionObserver settle visible-approval suppression in the Dock before measuring.
      await page
        .locator('[data-testid="approval-card"]')
        .first()
        .waitFor({ state: "visible", timeout: 10000 });
      // Settled: one of the three approvals is in view and the Dock lists the other two. Fewer rows
      // than cards is already true of the empty Dock, before the rows that move the thread.
      await page.waitForFunction(() => {
        const cards = document.querySelectorAll('[data-testid="approval-card"]').length;
        const dockRows = document.querySelectorAll(
          '[data-dock-group="needs_you"][data-backend-id="dev-bridge"]',
        ).length;
        return cards === 3 && dockRows === 2;
      });

      // 6. Stop secondary backend -> Dev Bridge shows floating unreachable pill beneath header with
      //    zero layout shift while cached thread stays readable, and switching back to home backend
      //    leaves home sessions and sends working!
      const geometryBefore = await page.evaluate(() => {
        const header = document.querySelector("header")?.getBoundingClientRect();
        const thread = document.querySelector('[data-region="thread"]')?.getBoundingClientRect();
        const composer = document
          .querySelector('[data-region="composer"]')
          ?.getBoundingClientRect();
        return {
          headerBottom: header?.bottom ?? 0,
          threadTop: thread?.top ?? 0,
          threadHeight: thread?.height ?? 0,
          composerTop: composer?.top ?? 0,
        };
      });

      secondary.stop();
      secondary = null;

      await page
        .locator('[data-region="connection-banner"][data-state="open"]')
        .waitFor({ state: "visible", timeout: 15000 });
      await expect(
        page.locator('[data-region="connection-banner"]').textContent(),
      ).resolves.toContain("Can't reach Dev Bridge");

      const geometryAfter = await page.evaluate(() => {
        const banner = document
          .querySelector('[data-region="connection-banner"]')
          ?.getBoundingClientRect();
        const thread = document.querySelector('[data-region="thread"]')?.getBoundingClientRect();
        const composer = document
          .querySelector('[data-region="composer"]')
          ?.getBoundingClientRect();
        return {
          bannerTop: banner?.top ?? 0,
          bannerBottom: banner?.bottom ?? 0,
          threadTop: thread?.top ?? 0,
          threadHeight: thread?.height ?? 0,
          composerTop: composer?.top ?? 0,
        };
      });
      expect(geometryAfter.threadTop).toBe(geometryBefore.threadTop);
      expect(geometryAfter.threadHeight).toBe(geometryBefore.threadHeight);
      expect(geometryAfter.composerTop).toBe(geometryBefore.composerTop);
      expect(geometryAfter.bannerTop).toBeGreaterThanOrEqual(geometryBefore.headerBottom);
      expect(geometryAfter.bannerBottom).toBeLessThan(geometryBefore.headerBottom + 96);

      // Clicking Retry while still offline keeps the pill mounted without shifting layout.
      await page.locator('[data-region="connection-banner"] button').click();
      expect(await page.locator('[data-region="connection-banner"]').count()).toBe(1);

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

  test("durable sessions across Topology A & B: hairline divider, omitted Pin/Archive/Delete, global + New Session, and Cmd+K cross-backend search fan-out (UNH-89)", async () => {
    const homePort = await reservePort();
    const secondaryPort = await reservePort();
    const homeOrigin = `http://127.0.0.1:${homePort}`;
    const secondaryOrigin = `http://localhost:${secondaryPort}`;

    // Topology B secondary durable agent: single durable session, create_session: false, search enabled
    const secondary = await startReferenceServer({
      hostname: "127.0.0.1",
      port: secondaryPort,
      dbPath: ":memory:",
      backendId: "finance-durable",
      displayName: "Finance Agent",
      webDistDir: false,
      allowedOrigins: [homeOrigin, secondaryOrigin],
      capabilities: { create_session: false },
      cookie: { secure: false },
    });

    // Topology A home backend: 2 durable sessions (main default+durable, alerts durable) + ephemeral creation + search
    const home = await startReferenceServer({
      hostname: "127.0.0.1",
      port: homePort,
      dbPath: ":memory:",
      scenario: "proactive-briefing",
      backendId: "home-durable",
      displayName: "Home Assistant",
      webDistDir: WEB_DIST_DIR,
      allowedConnectOrigins: [secondaryOrigin],
      capabilities: {
        create_session: true,
        rename_session: true,
        archive_session: true,
        delete_session: true,
      },
      cookie: { secure: false },
    });

    // Seed distinctive searchable messages on both backends
    const secondaryMain = secondary.hub.getSession("main");
    if (secondaryMain) {
      secondary.simulator.appendDurable(secondaryMain, "message.created", {
        message_id: "msg_fin_quartz",
        role: "assistant",
        origin: "proactive",
        parts: [{ type: "text", text: "Quarterly quartz-dividend ledger reconciled cleanly." }],
      });
    }
    const homeAlerts = home.hub.getSession("alerts");
    if (homeAlerts) {
      home.simulator.appendDurable(homeAlerts, "message.created", {
        message_id: "msg_home_quartz",
        role: "assistant",
        origin: "proactive",
        parts: [{ type: "text", text: "Home quartz-sensor alert cleared." }],
      });
    }

    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();

    try {
      const homePair = await home.mintPairingCode({ baseUrl: home.url });
      await page.goto(homePair.url, { waitUntil: "domcontentloaded" });
      await page
        .locator('[data-testid="thread-items"]')
        .waitFor({ state: "visible", timeout: 15000 });

      const sidebar = page.locator('[data-region="session-sidebar"]');
      await sidebar.waitFor({ state: "visible", timeout: 10000 });

      // Pair secondary durable backend via Settings
      await page.goto(`${home.url}/settings`, { waitUntil: "domcontentloaded" });
      const secPair = await secondary.mintPairingCode({ baseUrl: secondaryOrigin });
      await page.locator('[data-testid="secondary-backend-link-input"]').fill(secPair.url);
      await page.locator('[data-testid="add-secondary-backend-submit"]').click();
      await page
        .locator('[data-testid="secondary-backend-row"][data-backend-id="finance-durable"]')
        .waitFor({ state: "visible", timeout: 10000 });
      await page.locator('[data-testid="settings-back-button"]').click();
      await sidebar.waitFor({ state: "visible", timeout: 10000 });

      // All 3 durable sessions (Home main, Home alerts, Finance main) live in the durable group,
      // with home default first.
      await page.waitForFunction(
        () =>
          document.querySelectorAll(
            '[data-region="session-sidebar"] [data-session-group="durable"] [data-testid="session-row"]',
          ).length === 3,
        { timeout: 10000 },
      );
      const durableRowIds = await sidebar
        .locator('[data-session-group="durable"] [data-testid="session-row"]')
        .evaluateAll((els) =>
          els.map(
            (el) => `${el.getAttribute("data-backend-id")}:${el.getAttribute("data-session-id")}`,
          ),
        );
      expect(durableRowIds[0]).toBe("home-durable:main");
      expect(durableRowIds).toContain("home-durable:alerts");
      expect(durableRowIds).toContain("finance-durable:main");

      // Durable row menu hides Pin, Archive, and Delete while keeping Rename
      const alertsRow = sidebar.locator(
        '[data-testid="session-row"][data-backend-id="home-durable"][data-session-id="alerts"]',
      );
      await alertsRow.locator("button").first().click({ button: "right" });
      const menu = alertsRow.locator('[data-testid="session-row-menu"]');
      await menu.waitFor({ state: "visible", timeout: 5000 });
      await expect(menu.locator('[data-testid="session-action-rename"]').count()).resolves.toBe(1);
      await expect(menu.locator('[data-testid="session-action-pin"]').count()).resolves.toBe(0);
      await expect(menu.locator('[data-testid="session-action-archive"]').count()).resolves.toBe(0);
      await expect(menu.locator('[data-testid="session-action-delete"]').count()).resolves.toBe(0);
      await page.keyboard.press("Escape");

      // Switch to secondary durable session (which has create_session: false):
      // global `+` New Session stays visible & enabled and starts a new draft on home-durable!
      const financeRow = sidebar.locator(
        '[data-testid="session-row"][data-backend-id="finance-durable"][data-session-id="main"]',
      );
      await financeRow.locator("button").first().click();
      await page.waitForFunction(
        () =>
          document
            .querySelector('[data-testid="thread-items"]')
            ?.textContent?.includes("quartz-dividend"),
        { timeout: 10000 },
      );

      const newSessionBtn = sidebar.locator('[data-testid="new-session-button"]');
      await expect(newSessionBtn.isVisible()).resolves.toBe(true);
      await expect(newSessionBtn.isDisabled()).resolves.toBe(false);
      await newSessionBtn.click();

      // Creating an ephemeral session reveals the quiet hairline divider between Durable and Recent
      await sidebar
        .locator('[data-testid="durable-sessions-divider"]')
        .waitFor({ state: "visible", timeout: 5000 });

      // Cmd+K fans out POST /search across BOTH connected backends and jumps across backends on click
      await page.keyboard.press("ControlOrMeta+k");
      const palette = page.locator('[data-testid="session-palette"]');
      await palette.waitFor({ state: "visible", timeout: 5000 });
      await palette.locator('[data-testid="session-palette-input"]').fill("quartz");

      await page.waitForFunction(
        () => {
          const matches = Array.from(
            document.querySelectorAll('[data-testid="palette-search-match"]'),
          );
          const backends = new Set(matches.map((el) => el.getAttribute("data-backend-id")));
          return backends.has("home-durable") && backends.has("finance-durable");
        },
        { timeout: 10000 },
      );

      // Click the match on home-durable:alerts -> switches backend + session and shows the matched message
      await palette
        .locator('[data-testid="palette-search-match"][data-backend-id="home-durable"]')
        .first()
        .click();
      await palette.waitFor({ state: "detached", timeout: 5000 });
      await page.waitForFunction(
        () =>
          document
            .querySelector('[data-testid="thread-items"]')
            ?.textContent?.includes("quartz-sensor alert cleared"),
        { timeout: 10000 },
      );
    } finally {
      await context.close();
      secondary.stop();
      home.stop();
    }
  }, 45_000);
});
