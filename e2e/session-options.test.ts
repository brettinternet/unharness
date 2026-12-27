import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Browser } from "playwright";
import { launchE2EBrowser, withScenario } from "./helpers";

const USP_BASE_PATH = "/usp/v1";

let browser: Browser;

beforeAll(async () => {
  browser = await launchE2EBrowser();
});

afterAll(async () => {
  await browser?.close();
});

describe("E2E: session options picker, keyboard-only, mobile, live sync, rollback, and gating (UNH-78)", () => {
  test("desktop keyboard-only, dependent options, Cmd+K search, rollback on failure, mid-run mutability, backend fallback, cross-device sync, and New Session options", async () => {
    await withScenario(
      browser,
      {
        scenario: "multi-agent",
        viewport: { width: 1120, height: 740 },
        serverOptions: { stepDelayMs: 60 },
      },
      async ({ page, server }) => {
        page.setDefaultTimeout(5000);
        const optionsBtn = page.locator('[data-testid="composer-options-button"]');
        await optionsBtn.waitFor({ state: "visible", timeout: 5000 });
        expect(await optionsBtn.textContent()).toContain("Sonnet 4");
        expect(await optionsBtn.textContent()).toContain("Medium");

        // Keyboard-only: focus options button, open popover with Enter, switch model with ArrowRight
        await optionsBtn.focus();
        await page.keyboard.press("Enter");
        const picker = page.locator('[data-testid="session-options-picker"]');
        await picker.waitFor({ state: "visible", timeout: 5000 });

        // Grouped by category in backend order
        expect(
          await picker.locator('[data-testid="session-options-group-model"]').isVisible(),
        ).toBe(true);
        expect(
          await picker.locator('[data-testid="session-options-group-effort"]').isVisible(),
        ).toBe(true);
        expect(await picker.locator('[data-testid="session-options-group-mode"]').isVisible()).toBe(
          true,
        );
        expect(
          await picker.locator('[data-testid="session-options-group-speed"]').isVisible(),
        ).toBe(true);

        // Boolean renders as accessible switch
        const fastSwitch = picker.locator('[data-testid="session-option-fast"]');
        expect(await fastSwitch.getAttribute("role")).toBe("switch");
        expect(await fastSwitch.getAttribute("aria-checked")).toBe("false");

        // Keyboard ArrowRight on Model radio switches Sonnet -> Opus and unlocks Max effort
        const sonnetRadio = picker.locator('[data-testid="session-option-model-sonnet"]');
        await sonnetRadio.focus();
        await page.keyboard.press("ArrowRight");
        await picker
          .locator('[data-testid="session-option-effort-max"]')
          .waitFor({ state: "visible", timeout: 5000 });
        expect(await optionsBtn.textContent()).toContain("Opus 4");

        // Esc closes popover cleanly
        await page.keyboard.press("Escape");
        await picker.waitFor({ state: "detached", timeout: 5000 });

        // Cmd+K searchable by option & value
        await page.keyboard.press("ControlOrMeta+k");
        const paletteInput = page.locator('[data-testid="session-palette-input"]');
        await paletteInput.waitFor({ state: "visible", timeout: 5000 });
        await paletteInput.fill("fast");
        const fastEntry = page.locator('[data-testid="palette-option-fast"]');
        await fastEntry.waitFor({ state: "visible", timeout: 5000 });
        await paletteInput.press("Enter");
        await page.waitForFunction(
          () =>
            document
              .querySelector('[data-testid="composer-options-button"]')
              ?.textContent?.includes("Fast mode"),
          { timeout: 5000 },
        );

        // Optimistic failure rolls back with a quiet notice
        await page.route("**/usp/v1/sessions/main/options/model", async (route) => {
          if (route.request().method() === "PUT") {
            await route.fulfill({
              status: 400,
              contentType: "application/problem+json",
              body: JSON.stringify({
                title: "Invalid Option Value",
                status: 400,
                code: "invalid_request",
                detail: "Model switch rejected",
              }),
            });
            return;
          }
          await route.continue();
        });

        await optionsBtn.click({ timeout: 5000 });
        await picker.waitFor({ state: "visible", timeout: 5000 });
        await picker.locator('[data-testid="session-option-model-haiku"]').click({ timeout: 5000 });
        // Notice appears and option rolls back to Opus 4
        await page.waitForFunction(
          () =>
            document.body.textContent?.includes("Model switch rejected") &&
            document
              .querySelector('[data-testid="composer-options-button"]')
              ?.textContent?.includes("Opus 4"),
          { timeout: 5000 },
        );
        await page.unroute("**/usp/v1/sessions/main/options/model");
        await page.keyboard.press("Escape");

        // Mid-run mutability: start slow run -> mode (mutable_during_run: false) disabled, fast enabled
        const composer = page.locator("#composer-input");
        await composer.fill("slow task", { timeout: 5000 });
        await composer.press("Enter");
        await page.waitForTimeout(80);

        await optionsBtn.click({ timeout: 5000 });
        await picker.waitFor({ state: "visible", timeout: 5000 });
        expect(await picker.locator('[data-testid="session-option-mode-plan"]').isDisabled()).toBe(
          true,
        );
        expect(await picker.locator('[data-testid="session-option-fast"]').isDisabled()).toBe(
          false,
        );
        // Toggle fast off while run is active
        await picker.locator('[data-testid="session-option-fast"]').click();
        await page.waitForFunction(
          () =>
            !document
              .querySelector('[data-testid="composer-options-button"]')
              ?.textContent?.includes("Fast mode"),
          { timeout: 5000 },
        );
        await page.keyboard.press("Escape");

        // Stop slow run
        const stopBtn = page.locator('[data-testid="composer-action-button"][data-action="stop"]');
        if (await stopBtn.isVisible()) {
          await stopBtn.click();
        }
        await page.waitForTimeout(100);

        // Server-initiated mid-run fallback updates in place with a quiet notice
        await composer.fill("trigger fallback");
        await composer.press("Enter");
        await page.waitForFunction(
          () =>
            document
              .querySelector('[data-testid="composer-options-button"]')
              ?.textContent?.includes("Sonnet 4") &&
            document.body.textContent?.includes("Model fell back to Sonnet 4"),
          { timeout: 5000 },
        );

        // Cross-device live sync: another paired device updates effort -> updates in place with quiet notice
        const otherCode = await server.mintPairingCode({ scopes: ["read", "send"] });
        const pairRes = await fetch(`${server.url}${USP_BASE_PATH}/pair`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            code: otherCode.code,
            device_name: "Second Device",
            credential: "bearer",
          }),
        });
        const { token } = (await pairRes.json()) as { token: string };
        const putRes = await fetch(`${server.url}${USP_BASE_PATH}/sessions/main/options/effort`, {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ value: "high" }),
        });
        expect(putRes.status).toBe(200);
        await page.waitForFunction(
          () =>
            document
              .querySelector('[data-testid="composer-options-button"]')
              ?.textContent?.includes("High"),
          { timeout: 5000 },
        );

        // New Session opens an immediate local draft inheriting valid options, and edits persist on send
        await page.locator('[data-testid="new-session-button"]').first().click();
        await expect(page.locator('[data-testid="new-session-sheet"]').count()).resolves.toBe(0);
        await page.waitForFunction(
          () =>
            document.querySelector("header h1")?.textContent === "New Session" &&
            document
              .querySelector('[data-testid="composer-options-button"]')
              ?.textContent?.includes("High"),
          { timeout: 5000 },
        );
        await page.locator('[data-testid="header-title-button"]').click();
        const titleInput = page.locator('[data-testid="header-title-input"]');
        await titleInput.waitFor({ state: "visible", timeout: 5000 });
        await titleInput.fill("Options Created");
        await titleInput.press("Enter");
        await page.locator('[data-testid="composer-options-button"]').click();
        const draftPicker = page.locator('[data-testid="session-options-picker"]');
        await draftPicker.waitFor({ state: "visible", timeout: 5000 });
        await draftPicker.locator('[data-testid="session-option-model-opus"]').click();
        await draftPicker.locator('[data-testid="session-option-fast"]').click();
        await page.keyboard.press("Escape");
        await draftPicker.waitFor({ state: "detached", timeout: 5000 });
        await page.waitForFunction(
          () =>
            document.querySelector("header h1")?.textContent === "Options Created" &&
            document
              .querySelector('[data-testid="composer-options-button"]')
              ?.textContent?.includes("Opus 4") &&
            document
              .querySelector('[data-testid="composer-options-button"]')
              ?.textContent?.includes("Fast mode"),
          { timeout: 5000 },
        );
        // Sending materializes the session on the server with the chosen options
        await composer.fill("Materialize with chosen options");
        await composer.press("Enter");
        await page.waitForFunction(
          () =>
            document
              .querySelector('[data-testid="thread-items"]')
              ?.textContent?.includes("Materialize with chosen options") &&
            document
              .querySelector('[data-testid="composer-options-button"]')
              ?.textContent?.includes("Opus 4") &&
            document
              .querySelector('[data-testid="composer-options-button"]')
              ?.textContent?.includes("Fast mode"),
          { timeout: 5000 },
        );
      },
    );
  }, 30_000);

  test("mobile phone flow: + menu opens bottom sheet, toggles boolean switch, and changes select option", async () => {
    await withScenario(
      browser,
      {
        scenario: "multi-agent",
        viewport: { width: 390, height: 844 },
      },
      async ({ page }) => {
        // On mobile idle pill, tap + menu -> Options -> opens bottom sheet
        await page.locator('[data-testid="composer-plus-button"]').click();
        const plusOptions = page.locator('[data-testid="plus-menu-options-button"]');
        await plusOptions.waitFor({ state: "visible", timeout: 5000 });
        await plusOptions.click();

        const picker = page.locator('[data-testid="session-options-picker"]');
        await picker.waitFor({ state: "visible", timeout: 5000 });

        // Toggle boolean switch and change model
        await picker.locator('[data-testid="session-option-fast"]').click();
        await picker.locator('[data-testid="session-option-model-opus"]').click();
        await picker
          .locator('[data-testid="session-option-effort-max"]')
          .waitFor({ state: "visible", timeout: 5000 });

        // Close bottom sheet
        await picker.locator('button[aria-label="Close session options"]').last().click();
        await picker.waitFor({ state: "detached", timeout: 5000 });

        // Verify updated summary in + menu
        await page.locator('[data-testid="composer-plus-button"]').click();
        const updatedSummary = await page
          .locator('[data-testid="plus-menu-options-button"]')
          .textContent();
        expect(updatedSummary).toContain("Opus 4");
        expect(updatedSummary).toContain("Fast mode");
        await page.keyboard.press("Escape");

        // Focused empty mobile composer: tapping the inline options/effort button opens the
        // bottom sheet instead of blurring and hiding the button before click fires.
        const input = page.locator("#composer-input");
        await input.click();
        const optionsBtn = page.locator('[data-testid="composer-options-button"]');
        await optionsBtn.waitFor({ state: "visible", timeout: 5000 });
        await optionsBtn.click();
        await picker.waitFor({ state: "visible", timeout: 5000 });
        await picker.locator('[data-testid="session-option-effort-high"]').click();
        await page.waitForFunction(
          () =>
            document
              .querySelector('[data-testid="composer-options-button"]')
              ?.textContent?.includes("High"),
          { timeout: 5000 },
        );
        await picker.locator('button[aria-label="Close session options"]').last().click();
        await picker.waitFor({ state: "detached", timeout: 5000 });
      },
    );
  }, 25_000);

  test("capability gating: backend declaring no session_options renders no options control anywhere", async () => {
    await withScenario(
      browser,
      {
        scenario: "fast-stream",
        viewport: { width: 1120, height: 740 },
      },
      async ({ page }) => {
        await page.locator("#composer-input").waitFor({ state: "visible", timeout: 5000 });
        expect(await page.locator('[data-testid="composer-options-button"]').count()).toBe(0);

        await page.locator('[data-testid="composer-plus-button"]').click();
        await page
          .locator('[data-testid="composer-plus-menu"]')
          .waitFor({ state: "visible", timeout: 5000 });
        expect(await page.locator('[data-testid="plus-menu-options-button"]').count()).toBe(0);
        await page.keyboard.press("Escape");

        await page.keyboard.press("ControlOrMeta+k");
        await page
          .locator('[data-testid="session-palette-input"]')
          .waitFor({ state: "visible", timeout: 5000 });
        expect(await page.locator('[data-testid="palette-session-options-button"]').count()).toBe(
          0,
        );
      },
    );
  }, 20_000);
});
