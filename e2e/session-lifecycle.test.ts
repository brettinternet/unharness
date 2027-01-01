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

describe("E2E: session lifecycle, multi-agent metadata/overrides, keyboard-only, mobile, and capability gating (UNH-77)", () => {
  test(
    "desktop multi-agent: create with declared options, send, per-session commands/capabilities, metadata, rename, archive with Undo, folded archived group, and restore",
    async () => {
      await withScenario(
        browser,
        {
          scenario: "multi-agent",
          viewport: { width: 1120, height: 740 },
          serverOptions: { stepDelayMs: 60 },
        },
        async ({ page }) => {
          const sidebar = page.locator('[data-region="session-sidebar"]');
          await sidebar.waitFor({ state: "visible", timeout: 5000 });

          // Listed sessions differ in agent and context -> metadata lines are shown
          const metaCount = await sidebar.locator('[data-testid="session-row-meta"]').count();
          expect(metaCount).toBeGreaterThanOrEqual(3);

          // Per-session commands: Pi (main) has /diff, not /review
          const composer = page.locator("#composer-input");
          await composer.fill("/");
          await page
            .locator('[data-testid="command-palette"]')
            .waitFor({ state: "visible", timeout: 5000 });
          const piCommandsText = await page
            .locator('[data-testid="command-palette"]')
            .textContent();
          expect(piCommandsText).toContain("/diff");
          expect(piCommandsText).not.toContain("/review");
          await composer.fill("");

          // Switch to Claude Code session -> commands switch to /review (not /diff)
          await sidebar
            .locator('[data-testid="session-row"][data-session-id="claude-unharness"] button')
            .first()
            .click();
          await expect(page.locator("header h1")).toBeTruthy();
          await page.waitForFunction(
            () => document.querySelector("header h1")?.textContent?.includes("Claude"),
            { timeout: 5000 },
          );
          await composer.fill("/");
          await page
            .locator('[data-testid="command-palette"]')
            .waitFor({ state: "visible", timeout: 5000 });
          const claudeCommandsText = await page
            .locator('[data-testid="command-palette"]')
            .textContent();
          expect(claudeCommandsText).toContain("/review");
          expect(claudeCommandsText).not.toContain("/diff");
          await composer.fill("");

          // Per-session capability override: Claude cannot steer -> queued follow-up in Dock has no Steer button
          await composer.fill("deep work");
          await composer.press("Enter");
          await page.waitForTimeout(80);
          await composer.fill("follow up after run");
          await composer.press("Alt+Enter");
          const queuedRow = page.locator('[data-dock-group="queued"]').first();
          await queuedRow.waitFor({ state: "visible", timeout: 5000 });
          await expect(
            queuedRow.locator('[data-testid="queued-item-steer-button"]').count(),
          ).resolves.toBe(0);
          // Cancel queued item and stop active run cleanly
          await queuedRow.locator('[data-testid="queued-item-cancel-button"]').click();
          const stopBtn = page.locator(
            '[data-testid="composer-action-button"][data-action="stop"]',
          );
          if (await stopBtn.isVisible()) {
            await stopBtn.click();
          }

          // New Session opens an immediate local draft with inline agent/context pickers, header rename, and composer options
          await sidebar.locator('[data-testid="new-session-button"]').click();
          await expect(page.locator('[data-testid="new-session-sheet"]').count()).resolves.toBe(0);
          const draftBar = page.locator('[data-testid="draft-session-bar"]');
          await draftBar.waitFor({ state: "visible", timeout: 5000 });
          await draftBar.locator('[data-testid="draft-session-agent"]').selectOption("pi");
          await draftBar.locator('[data-testid="draft-session-context"]').selectOption("homelab");
          await page.locator('[data-testid="header-title-button"]').click();
          const draftTitleInput = page.locator('[data-testid="header-title-input"]');
          await draftTitleInput.waitFor({ state: "visible", timeout: 5000 });
          await draftTitleInput.fill("Lifecycle E2E");
          await draftTitleInput.press("Enter");
          await page.locator('[data-testid="composer-options-button"]').click();
          const draftOptionsPicker = page.locator('[data-testid="session-options-picker"]');
          await draftOptionsPicker.waitFor({ state: "visible", timeout: 5000 });
          await draftOptionsPicker.locator('[data-testid="session-option-model-opus"]').click();
          await page.keyboard.press("Escape");
          await draftOptionsPicker.waitFor({ state: "detached", timeout: 5000 });
          await composer.fill("Hello new session");
          await composer.press("Enter");
          await draftBar.waitFor({ state: "detached", timeout: 5000 });

          await page.waitForFunction(
            () => document.querySelector("header h1")?.textContent === "Lifecycle E2E",
            { timeout: 5000 },
          );
          await page.waitForFunction(
            () =>
              document
                .querySelector('[data-testid="thread-items"]')
                ?.textContent?.includes("Hello new session"),
            { timeout: 5000 },
          );

          // Send another message in the newly created session
          await composer.fill("Second turn check");
          await composer.press("Enter");
          await page.waitForFunction(
            () =>
              document
                .querySelector('[data-testid="thread-items"]')
                ?.textContent?.includes("Second turn check"),
            { timeout: 5000 },
          );

          // Rename in place via desktop context menu
          const createdRow = sidebar
            .locator('[data-testid="session-row"]')
            .filter({ hasText: "Lifecycle E2E" })
            .first();
          await createdRow.locator("button").first().click({ button: "right" });
          const rowMenu = createdRow.locator('[data-testid="session-row-menu"]');
          await rowMenu.waitFor({ state: "visible", timeout: 5000 });
          await rowMenu.locator('[data-testid="session-action-rename"]').click();
          const renameInput = sidebar.locator('[data-testid="session-rename-input"]');
          await renameInput.waitFor({ state: "visible", timeout: 5000 });
          await renameInput.fill("Lifecycle Renamed");
          await renameInput.press("Enter");
          await page.waitForFunction(
            () => document.querySelector("header h1")?.textContent === "Lifecycle Renamed",
            { timeout: 5000 },
          );

          // Reload confirms rename survived
          await page.reload({ waitUntil: "domcontentloaded" });
          await page.waitForFunction(
            () => document.querySelector("header h1")?.textContent === "Lifecycle Renamed",
            { timeout: 10000 },
          );

          // Reset custom title via context menu -> restores derived default title
          const customTitledRow = sidebar
            .locator('[data-testid="session-row"]')
            .filter({ hasText: "Lifecycle Renamed" })
            .first();
          await customTitledRow.locator("button").first().click({ button: "right" });
          await customTitledRow.locator('[data-testid="session-action-reset-title"]').click();
          await page.waitForFunction(
            () => document.querySelector("header h1")?.textContent === "Pi · homelab",
            { timeout: 5000 },
          );

          // Rename via header title, then clear to reset back to derived title, then rename again for archive checks
          await page.locator('[data-testid="header-title-button"]').click();
          const headerInput = page.locator('[data-testid="header-title-input"]');
          await headerInput.waitFor({ state: "visible", timeout: 5000 });
          await headerInput.fill("Header Custom");
          await headerInput.press("Enter");
          await page.waitForFunction(
            () => document.querySelector("header h1")?.textContent === "Header Custom",
            { timeout: 5000 },
          );

          await page.locator('[data-testid="header-title-button"]').click();
          await headerInput.waitFor({ state: "visible", timeout: 5000 });
          await headerInput.fill("");
          await headerInput.press("Enter");
          await page.waitForFunction(
            () => document.querySelector("header h1")?.textContent === "Pi · homelab",
            { timeout: 5000 },
          );

          await page.locator('[data-testid="header-title-button"]').click();
          await headerInput.waitFor({ state: "visible", timeout: 5000 });
          await headerInput.fill("Lifecycle Renamed");
          await headerInput.press("Enter");
          await page.waitForFunction(
            () => document.querySelector("header h1")?.textContent === "Lifecycle Renamed",
            { timeout: 5000 },
          );

          // Archive via context menu -> Undo notice restores it
          const renamedRow = sidebar
            .locator('[data-testid="session-row"]')
            .filter({ hasText: "Lifecycle Renamed" })
            .first();
          await renamedRow.locator("button").first().click({ button: "right" });
          await renamedRow.locator('[data-testid="session-action-archive"]').click();

          // Archived session leaves active list and Undo notice appears
          const undoBtn = page.getByRole("button", { name: "Undo" });
          await undoBtn.waitFor({ state: "visible", timeout: 5000 });
          await sidebar
            .locator('[data-testid="archived-sessions-toggle"]')
            .waitFor({ state: "visible", timeout: 5000 });
          await undoBtn.click();

          // After Undo, session is back in active list and folded Archived group disappears
          await sidebar
            .locator('[data-testid="archived-sessions-toggle"]')
            .waitFor({ state: "detached", timeout: 5000 });

          // Archive again, then inspect folded Archived group, Cmd+K reachability, and Restore bar
          const restoredRow = sidebar
            .locator('[data-testid="session-row"]')
            .filter({ hasText: "Lifecycle Renamed" })
            .first();
          await restoredRow.locator("button").first().click({ button: "right" });
          await restoredRow.locator('[data-testid="session-action-archive"]').click();

          const archivedToggle = sidebar.locator('[data-testid="archived-sessions-toggle"]');
          await archivedToggle.waitFor({ state: "visible", timeout: 5000 });
          await expect(archivedToggle.getAttribute("aria-expanded")).resolves.toBe("false");
          await archivedToggle.click();
          await expect(archivedToggle.getAttribute("aria-expanded")).resolves.toBe("true");

          const archivedRow = sidebar
            .locator('[data-session-group="archived"] [data-testid="session-row"]')
            .filter({ hasText: "Lifecycle Renamed" })
            .first();
          await archivedRow.locator("button").first().click();

          // Viewing archived session shows read-only Restore bar instead of composer
          const restoreBar = page.locator('[data-testid="archived-session-bar"]');
          await restoreBar.waitFor({ state: "visible", timeout: 5000 });

          // Cmd+K also lists the archived session with an Archived badge
          await page.keyboard.press("ControlOrMeta+k");
          const palette = page.locator('[data-testid="session-palette"]');
          await palette.waitFor({ state: "visible", timeout: 5000 });
          await expect(
            palette.locator('[data-testid="session-palette-option"][data-archived="true"]').count(),
          ).resolves.toBe(1);
          await page.keyboard.press("Escape");
          await palette.waitFor({ state: "detached", timeout: 5000 });

          // Restore from the archived bar brings composer back
          await restoreBar.locator('[data-testid="archived-session-restore-button"]').click();
          await restoreBar.waitFor({ state: "detached", timeout: 5000 });
          await composer.waitFor({ state: "visible", timeout: 5000 });
        },
      );
    },
    { timeout: 30000 },
  );

  test(
    "immediate creation (create_session: true) skips form and focuses composer",
    async () => {
      await withScenario(
        browser,
        {
          viewport: { width: 1024, height: 700 },
          serverOptions: { stepDelayMs: 15 },
        },
        async ({ page }) => {
          await page.locator('[data-testid="nav-drawer-button"]').click();
          const sidebar = page.locator('[data-region="session-sidebar"]');
          await sidebar.waitFor({ state: "visible", timeout: 5000 });

          // Even with only one session, a create_session backend shows the default thread in the sidebar.
          await expect(sidebar.locator('[data-testid="session-row"]').count()).resolves.toBe(1);
          await expect(
            sidebar.locator('[data-testid="session-row"]').first().getAttribute("data-session-id"),
          ).resolves.toBe("main");

          await sidebar.locator('[data-testid="new-session-button"]').click();

          // No form sheet opens; composer is focused immediately; default session stays anchored at top.
          await expect(page.locator('[data-testid="new-session-sheet"]').count()).resolves.toBe(0);
          await page.waitForFunction(
            () => document.querySelector("header h1")?.textContent === "New Session",
            { timeout: 5000 },
          );
          await page.waitForFunction(() => document.activeElement?.id === "composer-input", {
            timeout: 5000,
          });
          const orderedIds = await sidebar
            .locator('[data-testid="session-row"]')
            .evaluateAll((els) => els.map((el) => el.getAttribute("data-session-id") ?? ""));
          expect(orderedIds[0]).toBe("main");
          expect(orderedIds).toHaveLength(2);

          // Inline header title rename: Esc cancels, Enter saves (>= 16px input to avoid iOS zoom).
          await page.locator('[data-testid="header-title-button"]').click();
          const headerInput = page.locator('[data-testid="header-title-input"]');
          await headerInput.waitFor({ state: "visible", timeout: 5000 });
          const headerFontSize = await headerInput.evaluate((el) =>
            Number.parseFloat(getComputedStyle(el).fontSize),
          );
          expect(headerFontSize).toBeGreaterThanOrEqual(16);
          await headerInput.fill("Abandoned Rename");
          await headerInput.press("Escape");
          await headerInput.waitFor({ state: "detached", timeout: 5000 });
          expect(await page.locator("header h1").textContent()).toBe("New Session");

          await page.locator('[data-testid="header-title-button"]').click();
          await headerInput.waitFor({ state: "visible", timeout: 5000 });
          await headerInput.fill("Kyoto Planning");
          await headerInput.press("Enter");
          await headerInput.waitFor({ state: "detached", timeout: 5000 });
          await page.waitForFunction(
            () => document.querySelector("header h1")?.textContent === "Kyoto Planning",
            { timeout: 5000 },
          );
          const desktopTitleBox = await page
            .locator('[data-testid="header-title-button"]')
            .evaluate((el) => ({
              scrollWidth: el.scrollWidth,
              clientWidth: el.clientWidth,
            }));
          expect(desktopTitleBox.scrollWidth).toBeLessThanOrEqual(desktopTitleBox.clientWidth);
          await expect(
            sidebar
              .locator('[data-testid="session-row"]')
              .filter({ hasText: "Kyoto Planning" })
              .count(),
          ).resolves.toBe(1);
        },
      );
    },
    { timeout: 15000 },
  );

  test(
    "mobile viewport: drawer New Session, send, rename, archive, and restore",
    async () => {
      await withScenario(
        browser,
        {
          scenario: "multi-agent",
          viewport: { width: 390, height: 844 },
          serverOptions: { stepDelayMs: 15 },
        },
        async ({ page }) => {
          // Open mobile drawer and start New Session (opens immediate local draft, no modal)
          await page.locator('[data-testid="nav-drawer-button"]').click();
          const drawer = page.locator('[data-region="nav-drawer"]');
          await drawer.waitFor({ state: "visible", timeout: 5000 });
          await drawer.locator('[data-testid="new-session-button"]').click();

          await expect(page.locator('[data-testid="new-session-sheet"]').count()).resolves.toBe(0);
          const draftBar = page.locator('[data-testid="draft-session-bar"]');
          await draftBar.waitFor({ state: "visible", timeout: 5000 });

          // Regression check: every select in DraftSessionBar must compute >= 16px
          // (including under coarse pointer + Small text size) so iOS Safari never auto-zooms.
          const cdp = await page.context().newCDPSession(page);
          await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true });
          const barFontSizes = await page.evaluate(() => {
            const controls = Array.from(
              document.querySelectorAll<HTMLElement>(
                '[data-testid="draft-session-bar"] select, #composer-input',
              ),
            );
            const defaultSizes = controls.map((el) =>
              Number.parseFloat(getComputedStyle(el).fontSize),
            );
            document.documentElement.dataset.textSize = "small";
            const smallSizes = controls.map((el) =>
              Number.parseFloat(getComputedStyle(el).fontSize),
            );
            delete document.documentElement.dataset.textSize;
            return { count: controls.length, defaultSizes, smallSizes };
          });
          expect(barFontSizes.count).toBeGreaterThanOrEqual(3);
          for (const size of [...barFontSizes.defaultSizes, ...barFontSizes.smallSizes]) {
            expect(size).toBeGreaterThanOrEqual(16);
          }

          await page.locator('[data-testid="header-title-button"]').click();
          const mobileTitleInput = page.locator('[data-testid="header-title-input"]');
          await mobileTitleInput.waitFor({ state: "visible", timeout: 5000 });
          await mobileTitleInput.fill("Mobile Session");
          await mobileTitleInput.press("Enter");
          await mobileTitleInput.waitFor({ state: "detached", timeout: 5000 });

          await page.waitForFunction(
            () => document.querySelector("header h1")?.textContent === "Mobile Session",
            { timeout: 5000 },
          );
          const mobileTitleMetrics = await page.evaluate(() => {
            const titleBtn = document.querySelector<HTMLElement>(
              '[data-testid="header-title-button"]',
            );
            const navBtn = document.querySelector<HTMLElement>('[data-testid="nav-drawer-button"]');
            const searchBtn = document.querySelector<HTMLElement>(
              '[data-testid="thread-search-button"]',
            );
            if (!titleBtn || !navBtn || !searchBtn) return null;
            const titleRect = titleBtn.getBoundingClientRect();
            const navRect = navBtn.getBoundingClientRect();
            const searchRect = searchBtn.getBoundingClientRect();
            return {
              scrollWidth: titleBtn.scrollWidth,
              clientWidth: titleBtn.clientWidth,
              titleLeft: titleRect.left,
              titleRight: titleRect.right,
              navRight: navRect.right,
              searchLeft: searchRect.left,
            };
          });
          if (!mobileTitleMetrics) {
            throw new Error("Expected header title, nav, and search buttons on mobile");
          }
          expect(mobileTitleMetrics.scrollWidth).toBeLessThanOrEqual(
            mobileTitleMetrics.clientWidth,
          );
          expect(mobileTitleMetrics.titleLeft).toBeGreaterThanOrEqual(mobileTitleMetrics.navRight);
          expect(mobileTitleMetrics.titleRight).toBeLessThanOrEqual(mobileTitleMetrics.searchLeft);

          // Send a message on mobile
          const composer = page.locator("#composer-input");
          await composer.fill("Ping from phone");
          await composer.press("Enter");
          await page.waitForFunction(
            () =>
              document
                .querySelector('[data-testid="thread-items"]')
                ?.textContent?.includes("Ping from phone"),
            { timeout: 5000 },
          );

          // Re-open drawer, rename and archive via row menu, then restore from Archived group
          await page.locator('[data-testid="nav-drawer-button"]').click();
          await drawer.waitFor({ state: "visible", timeout: 5000 });
          const mobileRow = drawer
            .locator('[data-testid="session-row"]')
            .filter({ hasText: "Mobile Session" })
            .first();
          await mobileRow.locator('[data-testid="session-row-menu-button"]').click();
          await mobileRow.locator('[data-testid="session-action-rename"]').click();
          const renameInput = drawer.locator('[data-testid="session-rename-input"]');
          await renameInput.waitFor({ state: "visible", timeout: 5000 });
          const renameFontSize = await renameInput.evaluate((el) =>
            Number.parseFloat(getComputedStyle(el).fontSize),
          );
          expect(renameFontSize).toBeGreaterThanOrEqual(16);
          await renameInput.fill("Mobile Renamed");
          await renameInput.press("Enter");
          await page.waitForFunction(
            () => document.querySelector("header h1")?.textContent === "Mobile Renamed",
            { timeout: 5000 },
          );

          const renamedRow = drawer
            .locator('[data-testid="session-row"]')
            .filter({ hasText: "Mobile Renamed" })
            .first();
          await renamedRow.locator('[data-testid="session-row-menu-button"]').click();
          await renamedRow.locator('[data-testid="session-action-archive"]').click();

          const archivedToggle = drawer.locator('[data-testid="archived-sessions-toggle"]');
          await archivedToggle.waitFor({ state: "visible", timeout: 5000 });
          await archivedToggle.click();
          const archivedRow = drawer
            .locator('[data-session-group="archived"] [data-testid="session-row"]')
            .filter({ hasText: "Mobile Renamed" })
            .first();
          await archivedRow.locator('[data-testid="session-row-menu-button"]').click();
          await archivedRow.locator('[data-testid="session-action-restore"]').click();
          await archivedToggle.waitFor({ state: "detached", timeout: 5000 });
        },
      );
    },
    { timeout: 25000 },
  );

  test(
    "header rename opened right after New Session is not closed by deferred composer focus",
    async () => {
      await withScenario(
        browser,
        {
          scenario: "multi-agent",
          viewport: { width: 1120, height: 740 },
          beforeNavigate: async (_server, page) => {
            // Stretch animation frames so a second deferred focus would land after the rename opens.
            await page.addInitScript(() => {
              const frames = window as never as { pendingFrames: number };
              frames.pendingFrames = 0;
              window.requestAnimationFrame = (callback) => {
                frames.pendingFrames += 1;
                return window.setTimeout(() => {
                  frames.pendingFrames -= 1;
                  callback(performance.now());
                }, 200);
              };
            });
          },
        },
        async ({ page }) => {
          await page.locator('[data-testid="new-session-button"]').click();
          await page.waitForFunction(() => document.activeElement?.id === "composer-input");
          await page.locator('[data-testid="header-title-button"]').press("Enter");
          await page.waitForFunction(
            () => (window as never as { pendingFrames: number }).pendingFrames === 0,
          );
          expect(await page.locator('[data-testid="header-title-input"]').count()).toBe(1);
        },
      );
    },
    { timeout: 25000 },
  );

  test(
    "keyboard-only operation: Cmd+K -> New Session -> Rename -> Archive -> Restore",
    async () => {
      await withScenario(
        browser,
        {
          scenario: "multi-agent",
          viewport: { width: 1120, height: 740 },
          serverOptions: { stepDelayMs: 15 },
        },
        async ({ page }) => {
          const sidebar = page.locator('[data-region="session-sidebar"]');
          await sidebar.waitFor({ state: "visible", timeout: 5000 });

          // Cmd+K -> filter "New session" -> Enter immediately opens local draft and focuses composer
          await page.keyboard.press("ControlOrMeta+k");
          const palette = page.locator('[data-testid="session-palette"]');
          await palette.waitFor({ state: "visible", timeout: 5000 });
          await page.keyboard.type("New session");
          await page.keyboard.press("Enter");

          await expect(page.locator('[data-testid="new-session-sheet"]').count()).resolves.toBe(0);
          await page.waitForFunction(
            () => document.querySelector("header h1")?.textContent === "New Session",
            { timeout: 5000 },
          );
          await page.waitForFunction(() => document.activeElement?.id === "composer-input", {
            timeout: 5000,
          });
          // Rename inline via header before sending, then focus composer and send to materialize
          await page.locator('[data-testid="header-title-button"]').focus();
          await page.keyboard.press("Enter");
          await page
            .locator('[data-testid="header-title-input"]')
            .waitFor({ state: "visible", timeout: 5000 });
          await page.keyboard.type("Keyboard Session");
          await page.keyboard.press("Enter");

          await page.waitForFunction(
            () => document.querySelector("header h1")?.textContent === "Keyboard Session",
            { timeout: 5000 },
          );
          await page.locator("#composer-input").focus();
          await page.keyboard.type("Keyboard turn");
          await page.keyboard.press("Enter");
          await page.waitForFunction(
            () =>
              document
                .querySelector('[data-testid="thread-items"]')
                ?.textContent?.includes("Keyboard turn"),
            { timeout: 5000 },
          );

          // Focus row action button and rename using keyboard only
          const row = sidebar
            .locator('[data-testid="session-row"]')
            .filter({ hasText: "Keyboard Session" })
            .first();
          await row.locator('[data-testid="session-row-menu-button"]').focus();
          await page.keyboard.press("Enter");
          await row
            .locator('[data-testid="session-row-menu"]')
            .waitFor({ state: "visible", timeout: 5000 });
          await page.keyboard.press("Enter"); // First item is Rename
          await sidebar
            .locator('[data-testid="session-rename-input"]')
            .waitFor({ state: "visible", timeout: 5000 });
          await page.keyboard.type("Keyboard Renamed");
          await page.keyboard.press("Enter");
          await page.waitForFunction(
            () => document.querySelector("header h1")?.textContent === "Keyboard Renamed",
            { timeout: 5000 },
          );

          // Archive using keyboard only (ArrowDown -> Reset title -> ArrowDown -> Pin -> ArrowDown -> Archive -> Enter)
          const renamedRow = sidebar
            .locator('[data-testid="session-row"]')
            .filter({ hasText: "Keyboard Renamed" })
            .first();
          await renamedRow.locator('[data-testid="session-row-menu-button"]').focus();
          await page.keyboard.press("Enter");
          await renamedRow
            .locator('[data-testid="session-row-menu"]')
            .waitFor({ state: "visible", timeout: 5000 });
          await page.keyboard.press("ArrowDown");
          await page.keyboard.press("ArrowDown");
          await page.keyboard.press("ArrowDown");
          await page.keyboard.press("Enter");

          // Expand Archived group and restore via keyboard
          const toggle = sidebar.locator('[data-testid="archived-sessions-toggle"]');
          await toggle.waitFor({ state: "visible", timeout: 5000 });
          await toggle.focus();
          await page.keyboard.press("Enter");

          const archivedRow = sidebar
            .locator('[data-session-group="archived"] [data-testid="session-row"]')
            .filter({ hasText: "Keyboard Renamed" })
            .first();
          await archivedRow.locator('[data-testid="session-row-menu-button"]').focus();
          await page.keyboard.press("Enter");
          await archivedRow
            .locator('[data-testid="session-row-menu"]')
            .waitFor({ state: "visible", timeout: 5000 });
          await page.keyboard.press("ArrowDown"); // Rename -> Reset title
          await page.keyboard.press("ArrowDown"); // Reset title -> Restore
          await page.keyboard.press("Enter");
          await toggle.waitFor({ state: "detached", timeout: 5000 });
        },
      );
    },
    { timeout: 25000 },
  );

  test(
    "backend without lifecycle capabilities hides New Session, Rename, Archive, and metadata on single-assistant rows",
    async () => {
      await withScenario(
        browser,
        {
          scenario: "long-thread",
          viewport: { width: 1120, height: 740 },
          serverOptions: {
            capabilities: {
              create_session: false,
              rename_session: false,
              archive_session: false,
              delete_session: false,
            },
          },
        },
        async ({ page }) => {
          const sidebar = page.locator('[data-region="session-sidebar"]');
          await sidebar.waitFor({ state: "visible", timeout: 5000 });

          await expect(sidebar.locator('[data-testid="new-session-button"]').count()).resolves.toBe(
            0,
          );
          await expect(sidebar.locator('[data-testid="session-row-meta"]').count()).resolves.toBe(
            0,
          );

          // Right-clicking a session row shows only Pin (no Rename, Archive, or Restore)
          await sidebar.locator('[data-testid="session-row"] button').first().click({
            button: "right",
          });
          const rowMenu = sidebar.locator('[data-testid="session-row-menu"]');
          await rowMenu.waitFor({ state: "visible", timeout: 5000 });
          await expect(rowMenu.locator('[data-testid="session-action-pin"]').count()).resolves.toBe(
            1,
          );
          await expect(
            rowMenu.locator('[data-testid="session-action-rename"]').count(),
          ).resolves.toBe(0);
          await expect(
            rowMenu.locator('[data-testid="session-action-archive"]').count(),
          ).resolves.toBe(0);
          await expect(
            rowMenu.locator('[data-testid="session-action-restore"]').count(),
          ).resolves.toBe(0);
          await expect(
            rowMenu.locator('[data-testid="session-action-delete"]').count(),
          ).resolves.toBe(0);
          await page.keyboard.press("Escape");

          // Cmd+K also omits New session
          await page.keyboard.press("ControlOrMeta+k");
          const palette = page.locator('[data-testid="session-palette"]');
          await palette.waitFor({ state: "visible", timeout: 5000 });
          await expect(
            palette.locator('[data-testid="palette-new-session-button"]').count(),
          ).resolves.toBe(0);
        },
      );
    },
    { timeout: 15000 },
  );

  test(
    "lazy draft sessions: empty disappears on navigate/reload, drafted persists until send, and delete_session removes active & archived sessions",
    async () => {
      await withScenario(
        browser,
        {
          viewport: { width: 1120, height: 740 },
          serverOptions: { stepDelayMs: 15 },
        },
        async ({ page }) => {
          await page.locator('[data-testid="nav-drawer-button"]').click();
          const sidebar = page.locator('[data-region="session-sidebar"]');
          await sidebar.waitFor({ state: "visible", timeout: 5000 });

          // 1. Start a new session, leave composer empty, navigate back to main -> draft disappears
          await sidebar.locator('[data-testid="new-session-button"]').click();
          await expect(sidebar.locator('[data-testid="session-row"]').count()).resolves.toBe(2);
          await sidebar
            .locator('[data-testid="session-row"][data-session-id="main"] button')
            .first()
            .click();
          await expect(sidebar.locator('[data-testid="session-row"]').count()).resolves.toBe(1);

          // 2. Start a new session, type a composer draft, navigate away & reload -> draft is kept
          await sidebar.locator('[data-testid="new-session-button"]').click();
          const composer = page.locator("#composer-input");
          await composer.fill("Keep this unsent prompt");
          await sidebar
            .locator('[data-testid="session-row"][data-session-id="main"] button')
            .first()
            .click();
          await expect(sidebar.locator('[data-testid="session-row"]').count()).resolves.toBe(2);

          await page.reload({ waitUntil: "domcontentloaded" });
          await sidebar.waitFor({ state: "visible", timeout: 5000 });
          await expect(sidebar.locator('[data-testid="session-row"]').count()).resolves.toBe(2);

          // Return to the drafted session, verify draft text survived, and send -> materializes on server
          const draftRow = sidebar
            .locator('[data-testid="session-row"]')
            .filter({ hasText: "New Session" })
            .first();
          await draftRow.locator("button").first().click();
          expect(await composer.inputValue()).toBe("Keep this unsent prompt");
          await composer.press("Enter");
          await page.waitForFunction(
            () =>
              document
                .querySelector('[data-testid="thread-items"]')
                ?.textContent?.includes("Keep this unsent prompt"),
            { timeout: 5000 },
          );
          const materializedId = await sidebar
            .locator('[data-testid="session-row"]')
            .filter({ hasText: "New Session" })
            .first()
            .getAttribute("data-session-id");
          expect(materializedId).toBeTruthy();
          expect(materializedId?.startsWith("draft:")).toBe(false);

          // 3. Deleting a non-empty session prompts confirmation; Cancel keeps it, Confirm deletes it
          const savedRow = sidebar
            .locator(`[data-testid="session-row"][data-session-id="${materializedId}"]`)
            .first();
          await savedRow.locator("button").first().click({ button: "right" });
          await savedRow.locator('[data-testid="session-action-delete"]').click();
          const dialog = page.locator('[data-testid="delete-session-dialog"]');
          await dialog.waitFor({ state: "visible", timeout: 5000 });
          await dialog.locator('[data-testid="delete-session-cancel"]').click();
          await dialog.waitFor({ state: "detached", timeout: 5000 });
          await expect(sidebar.locator('[data-testid="session-row"]').count()).resolves.toBe(2);

          // Archive it, then delete from the Archived bar
          await savedRow.locator("button").first().click({ button: "right" });
          await savedRow.locator('[data-testid="session-action-archive"]').click();
          const archivedToggle = sidebar.locator('[data-testid="archived-sessions-toggle"]');
          await archivedToggle.waitFor({ state: "visible", timeout: 5000 });
          await archivedToggle.click();
          await sidebar
            .locator('[data-session-group="archived"] [data-testid="session-row"] button')
            .first()
            .click();
          await page.locator('[data-testid="archived-session-delete-button"]').click();
          await dialog.waitFor({ state: "visible", timeout: 5000 });
          await dialog.locator('[data-testid="delete-session-confirm"]').click();
          await dialog.waitFor({ state: "detached", timeout: 5000 });

          // Session is permanently gone (even after reload)
          await archivedToggle.waitFor({ state: "detached", timeout: 5000 });
          await expect(sidebar.locator('[data-testid="session-row"]').count()).resolves.toBe(1);
          await page.reload({ waitUntil: "domcontentloaded" });
          await sidebar.waitFor({ state: "visible", timeout: 5000 });
          await expect(sidebar.locator('[data-testid="session-row"]').count()).resolves.toBe(1);
        },
      );
    },
    { timeout: 25000 },
  );

  test("a new-session draft typed offline survives a reload and a second tab, then sends once", async () => {
    await withScenario(
      browser,
      { viewport: { width: 1120, height: 740 }, serverOptions: { keepaliveIntervalMs: 20000 } },
      async ({ server, context, page }) => {
        const composer = page.locator("#composer-input");
        const newSession = '[data-testid="new-session-button"]:visible';

        await page.locator('[data-testid="nav-drawer-button"]').click();
        await context.setOffline(true);
        await page.locator(newSession).first().click();
        await composer.fill("written offline");
        await composer.press("Enter");
        await page.getByRole("alert").filter({ hasText: "Offline" }).waitFor();
        await context.setOffline(false);

        // Another tab's draft must neither erase this one nor take its place.
        const other = await context.newPage();
        await other.goto(server.url);
        // The open sidebar is remembered, so the second tab has it already.
        await other.locator(newSession).first().click();
        await other.locator("#composer-input").fill("second tab");

        await page.reload();
        await page.waitForFunction(
          () =>
            document.querySelector<HTMLTextAreaElement>("#composer-input")?.value ===
            "written offline",
        );
        await composer.press("Enter");
        await page.waitForURL(/\/s\//);
        await page.locator('[data-row-kind="message"][data-role="user"]').waitFor();
        const sessionId = new URL(page.url()).pathname.split("/")[2] ?? "";
        const sent = server.hub
          .getSession(sessionId)
          ?.getHistory({ limit: 50 })
          .events.filter((e) => e.event === "message.created" && e.data.role === "user");
        expect(sent?.length).toBe(1);
      },
    );
  }, 30000);
});
