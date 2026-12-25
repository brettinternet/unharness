import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Browser, Page, Route } from "playwright";
import { launchE2EBrowser, withScenario } from "./helpers";

let browser: Browser;

beforeAll(async () => {
  browser = await launchE2EBrowser();
});

afterAll(async () => {
  await browser?.close();
});

const VIEWPORTS = [
  { name: "desktop", viewport: { width: 1024, height: 800 } },
  { name: "mobile", viewport: { width: 390, height: 844 } },
] as const;

async function openSettings(page: Page): Promise<void> {
  const visibleSettings = page.locator('[data-testid="open-settings-button"]:visible');
  if ((await visibleSettings.count()) === 0) {
    await page.locator('[data-testid="nav-drawer-button"]').click();
  }
  await visibleSettings.first().click();
  await page.locator('[data-region="settings"]').waitFor({ state: "visible", timeout: 5000 });
}

describe("E2E: Usage view", () => {
  for (const { name, viewport } of VIEWPORTS) {
    test(`[${name}] opens from Settings and the Run Inspector, switches range with one request per range, shows the last response while refetching, opens a session, and closes`, async () => {
      await withScenario(
        browser,
        {
          scenario: "proactive-briefing",
          viewport,
          beforeNavigate: (server) => {
            const ts = new Date().toISOString();
            const alerts = server.hub.getSession("alerts");
            if (!alerts) throw new Error("missing alerts session");
            server.simulator.appendDurable(
              alerts,
              "run.finished",
              {
                run_id: "run_usage_alerts",
                status: "completed",
                usage: {
                  input_tokens: 400,
                  output_tokens: 100,
                  cache_read_tokens: 600,
                  cost_usd: 2.5,
                  model_id: "reference-sim-v0",
                },
              },
              { ts },
            );
          },
        },
        async ({ page }) => {
          const usageRequests: string[] = [];
          page.on("request", (req) => {
            const url = new URL(req.url());
            if (url.pathname === "/usp/v1/usage") usageRequests.push(url.search);
          });

          // 1. Open from Settings: one request for the default 7-day range.
          await openSettings(page);
          await page.locator('[data-testid="settings-open-usage"]').click();
          const sheet = page.locator('[data-testid="usage-sheet"]');
          await sheet.waitFor({ state: "visible", timeout: 10000 });
          const content = sheet.locator('[data-testid="usage-content"]');
          await sheet.locator('[data-testid="usage-headline-cost"]').waitFor({ timeout: 10000 });
          expect(await content.getAttribute("data-days")).toBe("7");
          expect(
            await sheet.locator('[data-testid="usage-range-7"]').getAttribute("aria-checked"),
          ).toBe("true");
          expect(
            await sheet.locator('[data-testid="usage-days"] [data-testid="usage-day"]').count(),
          ).toBe(7);
          await sheet.locator('[data-testid="usage-group"][data-dimension="model"]').waitFor();
          await sheet.locator('[data-testid="usage-cache-ratio"]').waitFor();
          expect(usageRequests).toEqual(["?days=7"]);

          // 2. Range switch: a new range fetches once; returning to a fetched range does not.
          await sheet.locator('[data-testid="usage-range-30"]').click();
          await page.waitForFunction(
            () =>
              document.querySelector('[data-testid="usage-content"]')?.getAttribute("data-days") ===
                "30" && document.querySelectorAll('[data-testid="usage-day"]').length === 30,
            { timeout: 10000 },
          );
          await sheet.locator('[data-testid="usage-range-1"]').click();
          await sheet.locator('[data-testid="usage-headline-cost"]').waitFor({ timeout: 10000 });
          // One day has no strip to draw.
          expect(await sheet.locator('[data-testid="usage-days"]').count()).toBe(0);
          await sheet.locator('[data-testid="usage-range-7"]').click();
          expect(await sheet.locator('[data-testid="usage-day"]').count()).toBe(7);
          expect(usageRequests).toEqual(["?days=7", "?days=30", "?days=1"]);

          // 3. Close; Settings stays underneath and Escape closes only the top layer.
          await page.keyboard.press("Escape");
          await sheet.waitFor({ state: "hidden", timeout: 5000 });
          expect(await page.locator('[data-region="settings"]').isVisible()).toBe(true);
          await page.keyboard.press("Escape");
          await page.locator('[data-region="settings"]').waitFor({ state: "hidden" });

          // 4. Reopen from the Run Inspector Usage tab: the last 7-day response renders at once
          // while the refetch is held.
          let releaseRefetch: (() => void) | undefined;
          await page.route("**/usp/v1/usage?*", async (route: Route) => {
            await new Promise<void>((resolve) => {
              releaseRefetch = resolve;
            });
            await route.continue();
          });
          const trigger = page.locator(
            '[data-testid="run-telemetry-trigger"][data-run-id="run_pb_01"]',
          );
          await trigger.waitFor({ state: "visible", timeout: 10000 });
          await trigger.click();
          const inspector = page.locator('[data-testid="run-inspector-sheet"]');
          await inspector.waitFor({ state: "visible", timeout: 10000 });
          await inspector.locator('[data-testid="run-inspector-tab-usage"]').click();
          await inspector.locator('[data-testid="run-inspector-open-usage"]').click();
          await inspector.waitFor({ state: "hidden", timeout: 5000 });
          await sheet.waitFor({ state: "visible", timeout: 10000 });
          await page.locator('[data-testid="usage-content"][data-refreshing="true"]').waitFor({
            timeout: 10000,
          });
          expect(await sheet.locator('[data-testid="usage-headline-cost"]').isVisible()).toBe(true);
          expect(await sheet.locator('[data-testid="usage-loading"]').count()).toBe(0);
          for (let i = 0; i < 100 && !releaseRefetch; i += 1) await page.waitForTimeout(50);
          expect(releaseRefetch).toBeDefined();
          releaseRefetch?.();
          await page.waitForFunction(
            () =>
              !document
                .querySelector('[data-testid="usage-content"]')
                ?.hasAttribute("data-refreshing"),
            { timeout: 10000 },
          );
          await page.unroute("**/usp/v1/usage?*");
          expect(usageRequests).toEqual(["?days=7", "?days=30", "?days=1", "?days=7"]);

          // 5. No polling while open.
          await page.waitForTimeout(1500);
          expect(usageRequests).toHaveLength(4);

          // 6. A session row opens that session and closes the view.
          const alertsRow = sheet.locator(
            '[data-testid="usage-group"][data-dimension="session"] [data-testid="usage-row"][data-session-id="alerts"]',
          );
          expect(await alertsRow.textContent()).toContain("Proactive Alerts");
          expect(await alertsRow.textContent()).toContain("$2.50");
          await alertsRow.click();
          await sheet.waitFor({ state: "hidden", timeout: 5000 });
          await page.waitForFunction(() => window.location.pathname === "/s/alerts", {
            timeout: 5000,
          });
        },
      );
    }, 60_000);
  }

  test("is not offered when the backend does not advertise usage_summary", async () => {
    await withScenario(
      browser,
      {
        scenario: "proactive-briefing",
        viewport: { width: 1024, height: 800 },
        serverOptions: { capabilities: { usage_summary: false } },
      },
      async ({ page }) => {
        await openSettings(page);
        expect(await page.locator('[data-testid="settings-open-usage"]').count()).toBe(0);
        await page.keyboard.press("Escape");
        const trigger = page.locator(
          '[data-testid="run-telemetry-trigger"][data-run-id="run_pb_01"]',
        );
        await trigger.click();
        const inspector = page.locator('[data-testid="run-inspector-sheet"]');
        await inspector.locator('[data-testid="run-inspector-tab-usage"]').click();
        await inspector.locator('[data-testid="run-inspector-panel-usage"]').waitFor();
        expect(await inspector.locator('[data-testid="run-inspector-open-usage"]').count()).toBe(0);
      },
    );
  }, 60_000);
});
