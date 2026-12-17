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

describe("E2E wait-and-errors scenario: provider waits & actionable session errors (UNH-69)", () => {
  test("enters, displays, reconnects during, retries, and aborts rate-limit and retry-backoff waits with unlocked composer", async () => {
    await withScenario(
      browser,
      {
        scenario: "wait-and-errors",
        viewport: { width: 1280, height: 800 },
      },
      async ({ server, page }) => {
        await page
          .locator('[data-region="session-sidebar"]')
          .waitFor({ state: "visible", timeout: 5000 });

        const composer = page.locator("#composer-input");
        await composer.waitFor({ state: "visible", timeout: 5000 });

        // 1. Trigger rate-limit wait
        await composer.fill("wait-rate-limit");
        await page.locator('[data-testid="composer-action-button"]').click({ timeout: 5000 });

        const waitLine = page.locator('[data-testid="provider-wait-line"]');
        await waitLine.waitFor({ state: "visible", timeout: 5000 });
        expect(await waitLine.getAttribute("data-wait-kind")).toBe("rate_limit");

        const headline = await page.locator('[data-testid="provider-wait-headline"]').textContent();
        expect(headline).toContain("Waiting for Acme Cloud limit");
        expect(headline).toContain("resets ");

        const reason = await page.locator('[data-testid="provider-wait-reason"]').textContent();
        expect(reason).toContain("Rate limit reached for Acme Cloud");

        // Session list reflects waiting state with distinct clock mark
        const mainRow = page.locator('[data-testid="session-row"][data-session-id="main"]');
        await mainRow.waitFor({ state: "visible" });
        expect(await mainRow.getAttribute("data-status")).toBe("waiting");
        expect(
          await mainRow.locator('[data-testid="session-state-mark"]').getAttribute("data-state"),
        ).toBe("waiting");

        // Composer remains unlocked during wait
        expect(await composer.isEnabled()).toBe(true);

        // 2. Reload during wait -> snapshot reconnect restores wait line and session mark
        await page.reload({ waitUntil: "domcontentloaded" });
        await waitLine.waitFor({ state: "visible", timeout: 10000 });
        expect(await waitLine.getAttribute("data-wait-kind")).toBe("rate_limit");
        expect(await mainRow.getAttribute("data-status")).toBe("waiting");

        // 3. Click Retry now -> wait clears and run completes
        const retryBtn = page.locator('[data-testid="wait-retry-button"]');
        await retryBtn.waitFor({ state: "visible" });
        await retryBtn.click();

        await waitLine.waitFor({ state: "hidden", timeout: 10000 });
        await page
          .locator('[data-testid="thread-items"]')
          .getByText("Resumed immediately after rate_limit wait and completed.")
          .waitFor({ state: "visible", timeout: 10000 });

        // 4. Trigger retry-backoff wait -> displays attempt count, never pushes, and aborts via Stop
        const pushesBefore = server.sentPushes.length;
        await composer.fill("wait-retry-backoff");
        await page.locator('[data-testid="composer-action-button"]').click({ timeout: 5000 });

        await waitLine.waitFor({ state: "visible", timeout: 10000 });
        expect(await waitLine.getAttribute("data-wait-kind")).toBe("retry_backoff");
        const backoffHeadline = await page
          .locator('[data-testid="provider-wait-headline"]')
          .textContent();
        expect(backoffHeadline).toContain("Retrying Acme Cloud (1/3)");
        expect(server.sentPushes.length).toBe(pushesBefore);

        const stopBtn = page.locator('[data-testid="wait-stop-button"]');
        await stopBtn.waitFor({ state: "visible" });
        await stopBtn.click();

        await waitLine.waitFor({ state: "hidden", timeout: 10000 });
      },
    );
  }, 30000);

  test("renders actionable session error calmly in plain text alongside session list error mark and clears live", async () => {
    await withScenario(
      browser,
      {
        scenario: "wait-and-errors",
        viewport: { width: 1280, height: 800 },
      },
      async ({ server, page }) => {
        await page
          .locator('[data-region="session-sidebar"]')
          .waitFor({ state: "visible", timeout: 5000 });

        // Session list shows error mark for signed-out agent session
        const authRow = page.locator('[data-testid="session-row"][data-session-id="agent-auth"]');
        await authRow.waitFor({ state: "visible", timeout: 10000 });
        expect(await authRow.getAttribute("data-status")).toBe("error");
        expect(
          await authRow.locator('[data-testid="session-state-mark"]').getAttribute("data-state"),
        ).toBe("error");

        // Switch to signed-out agent session
        await authRow.locator("button").first().click();

        const errorNotice = page.locator('[data-testid="session-error-notice"]');
        await errorNotice.waitFor({ state: "visible", timeout: 10000 });
        expect(await errorNotice.getAttribute("data-error-kind")).toBe("auth_required");
        expect(await errorNotice.textContent()).toContain("Sign-in required");
        expect(await page.locator('[data-testid="session-error-message"]').textContent()).toContain(
          "Coding agent CLI is signed out on this host.",
        );
        expect(await page.locator('[data-testid="session-error-hint"]').textContent()).toContain(
          "Run `agent auth login` on the host machine, then send a message to reconnect.",
        );
        // Never renders links or raw HTML inside the notice
        expect(await errorNotice.locator("a").count()).toBe(0);

        // Composer remains unlocked
        const composer = page.locator("#composer-input");
        expect(await composer.isEnabled()).toBe(true);

        // Clearing error on server clears notice and error mark live
        const authSession = server.hub.getSession("agent-auth");
        if (authSession === null) {
          throw new Error("Expected agent-auth session to exist");
        }
        server.simulator.setSessionError(authSession, null);

        await errorNotice.waitFor({ state: "hidden", timeout: 10000 });
        await page.waitForFunction(() => {
          const row = document.querySelector(
            '[data-testid="session-row"][data-session-id="agent-auth"]',
          );
          return row?.getAttribute("data-status") === "idle";
        });
      },
    );
  }, 30000);
});
