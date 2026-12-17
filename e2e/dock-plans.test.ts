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

describe("E2E: Agent plans in the dock (UNH-79)", () => {
  test("desktop: snapshot restore, in-place expand, zero-jump updates, polite completion announcement, 1/3 viewport cap, removal, and reduced motion", async () => {
    await withScenario(
      browser,
      {
        scenario: "multi-agent",
        viewport: { width: 1280, height: 800 },
      },
      async ({ server, page }) => {
        await page.emulateMedia({ reducedMotion: "reduce" });
        const sidebar = page.locator('[data-region="session-sidebar"]');
        await sidebar.waitFor({ state: "visible", timeout: 5000 });

        // 1. Switch to claude-unharness -> seeded plan restored from session.snapshot
        await sidebar
          .locator('[data-testid="session-row"][data-session-id="claude-unharness"] button')
          .first()
          .click();

        const planToggle = page.locator('[data-testid="dock-plan-toggle"]');
        await planToggle.waitFor({ state: "visible", timeout: 5000 });
        expect(await page.locator('[data-testid="dock-plan-progress"]').textContent()).toBe(
          "Plan · 2 of 4",
        );
        expect(await page.locator('[data-testid="dock-plan-current"]').textContent()).toContain(
          "Audit archive and restore paths",
        );

        // Expand in place on desktop (not a bottom sheet)
        await planToggle.click();
        const planPanel = page.locator('[data-testid="dock-plan-panel"]');
        await planPanel.waitFor({ state: "visible", timeout: 5000 });
        expect(await page.locator('[data-testid="plan-bottom-sheet"]').count()).toBe(0);

        const planList = planPanel.locator('ol[data-testid="dock-plan-list"]');
        expect(await planList.getAttribute("aria-label")).toBe("Plan: Review session lifecycle");
        expect(await planList.locator('[data-testid="dock-plan-entry"]').count()).toBe(4);
        expect(
          await planList
            .locator('[data-testid="dock-plan-entry"][data-plan-status="in_progress"]')
            .count(),
        ).toBe(1);

        // Under prefers-reduced-motion: reduce, no CSS animations run on the plan surface
        const runningAnimations = await planPanel.evaluate(
          (el) =>
            el.getAnimations({ subtree: true }).filter((a) => a.playState === "running").length,
        );
        expect(runningAnimations).toBe(0);

        // Collapse via Escape in the dock
        await planToggle.focus();
        await page.keyboard.press("Escape");
        await planPanel.waitFor({ state: "hidden", timeout: 5000 });

        // 2. Switch back to main and test live updates without layout jump, scroll movement, or thread rows
        await sidebar
          .locator('[data-testid="session-row"][data-session-id="main"] button')
          .first()
          .click();
        await planToggle.waitFor({ state: "hidden", timeout: 5000 });

        const mainSession = server.hub.getSession("main");
        if (!mainSession) throw new Error("Expected main session");

        const threadRowsBefore = await page.locator('[data-testid="thread-items"] > *').count();
        const threadScroller = page.locator('[data-region="thread"]');

        // Create plan
        server.simulator.setPlan(mainSession, {
          plan_id: "plan_e2e_1",
          title: "Deploy checks",
          entries: [
            { id: "e1", content: "Inspect diff", status: "in_progress" },
            { id: "e2", content: "Run test suite", status: "pending" },
            { id: "e3", content: "Verify bundle budget", status: "pending" },
          ],
          updated_at: new Date().toISOString(),
        });

        await planToggle.waitFor({ state: "visible", timeout: 5000 });
        expect(await page.locator('[data-testid="dock-plan-progress"]').textContent()).toBe(
          "Plan · 0 of 3",
        );

        const initialBox = await planToggle.boundingBox();
        const scrollTopBefore = await threadScroller.evaluate((el) => el.scrollTop);
        const liveRegion = page.locator('[aria-live="polite"]');
        expect((await liveRegion.textContent())?.trim() ?? "").toBe("");

        // Progress update + mid-run rewrite -> in-place update with zero height jump, zero scroll movement, no announcement
        server.simulator.setPlan(mainSession, {
          plan_id: "plan_e2e_1",
          title: "Deploy checks",
          entries: [
            { id: "e1", content: "Inspect diff", status: "completed" },
            {
              id: "e2_rev",
              content:
                "Run revised integration checks across a very long step description that truncates cleanly on one line",
              status: "in_progress",
              priority: "high",
            },
            { id: "e3", content: "Verify bundle budget", status: "pending" },
            { id: "e4", content: "Ship release notes", status: "pending" },
          ],
          updated_at: new Date().toISOString(),
        });

        await page.waitForFunction(
          () =>
            document.querySelector('[data-testid="dock-plan-progress"]')?.textContent ===
            "Plan · 1 of 4",
          { timeout: 5000 },
        );
        const updatedBox = await planToggle.boundingBox();
        const scrollTopAfter = await threadScroller.evaluate((el) => el.scrollTop);
        expect(updatedBox?.height).toBe(initialBox?.height);
        expect(scrollTopAfter).toBe(scrollTopBefore);
        expect(await page.locator('[data-testid="thread-items"] > *').count()).toBe(
          threadRowsBefore,
        );
        expect((await liveRegion.textContent())?.trim() ?? "").toBe("");

        // Completion triggers polite announcement once
        server.simulator.setPlan(mainSession, {
          plan_id: "plan_e2e_1",
          title: "Deploy checks",
          entries: Array.from({ length: 12 }, (_, idx) => ({
            id: `done_${idx}`,
            content: `Completed step ${idx + 1}`,
            status: "completed" as const,
          })),
          updated_at: new Date().toISOString(),
        });

        await page.waitForFunction(
          () =>
            document.querySelector('[data-testid="dock-plan-progress"]')?.textContent ===
            "Plan · 12 of 12",
          { timeout: 5000 },
        );
        expect(await liveRegion.textContent()).toContain("Plan completed: Deploy checks");

        // Expanding a 12-entry plan respects the dock's one-third viewport height limit
        await planToggle.click();
        await planPanel.waitFor({ state: "visible", timeout: 5000 });
        const dockBox = await page.locator('[data-region="dock"]').boundingBox();
        if (!dockBox) throw new Error("Expected dock bounding box");
        expect(dockBox.height).toBeLessThanOrEqual(Math.ceil(800 / 3) + 2);

        // Explicit removal clears the plan from the dock and adds zero thread rows
        server.simulator.removePlan(mainSession, { plan_id: "plan_e2e_1" });
        await planToggle.waitFor({ state: "hidden", timeout: 5000 });
        expect(await page.locator('[data-testid="thread-items"] > *').count()).toBe(
          threadRowsBefore,
        );
      },
    );
  }, 30000);

  test("mobile: expanding the plan opens a bottom sheet with labeled entries and dismisses on plan.removed", async () => {
    await withScenario(
      browser,
      {
        scenario: "multi-agent",
        viewport: { width: 390, height: 844 },
      },
      async ({ server, page }) => {
        const mainSession = server.hub.getSession("main");
        if (!mainSession) throw new Error("Expected main session");

        await page.locator("#composer-input").waitFor({ state: "visible", timeout: 5000 });

        server.simulator.setPlan(mainSession, {
          plan_id: "plan_mobile_1",
          title: "Mobile checklist",
          entries: [
            { id: "m1", content: "Check inbox", status: "completed" },
            { id: "m2", content: "Summarize unread", status: "in_progress" },
            { id: "m3", content: "Draft reply", status: "pending" },
          ],
          updated_at: new Date().toISOString(),
        });

        const planToggle = page.locator('[data-testid="dock-plan-toggle"]');
        await planToggle.waitFor({ state: "visible", timeout: 5000 });
        expect(await page.locator('[data-testid="dock-plan-progress"]').textContent()).toBe(
          "Plan · 1 of 3",
        );

        // Tapping the plan line on mobile opens a bottom sheet (not an inline panel)
        await planToggle.click();
        const sheet = page.locator('[data-testid="plan-bottom-sheet"]');
        await sheet.waitFor({ state: "visible", timeout: 5000 });
        expect(await page.locator('[data-testid="dock-plan-panel"]').count()).toBe(0);

        const list = sheet.locator('ol[data-testid="dock-plan-list"]');
        expect(await list.getAttribute("aria-label")).toBe("Plan: Mobile checklist");
        expect(await list.locator('[data-testid="dock-plan-entry"]').count()).toBe(3);

        // Removal closes the sheet and clears the dock line
        server.simulator.removePlan(mainSession, { plan_id: "plan_mobile_1" });
        await sheet.waitFor({ state: "hidden", timeout: 5000 });
        await planToggle.waitFor({ state: "hidden", timeout: 5000 });
      },
    );
  }, 30000);
});
