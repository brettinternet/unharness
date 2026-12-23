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

describe("E2E: multi-session switcher, pins, Cmd+K, mobile drawer, and single backend stream", () => {
  test(
    "hides switcher completely when backend lists only one session",
    async () => {
      await withScenario(
        browser,
        {
          scenario: "offline-resume",
          serverOptions: { capabilities: { create_session: false } },
        },
        async ({ page }) => {
          await expect(page.locator('[data-region="session-sidebar"]').count()).resolves.toBe(0);
          // Cmd+K opens the command palette with quick actions (and zero session rows) in single-session mode.
          await page.keyboard.press("ControlOrMeta+k");
          const singlePalette = page.locator('[data-testid="session-palette"]');
          await singlePalette.waitFor({ state: "visible", timeout: 5000 });
          await expect(
            singlePalette.locator('[data-testid="session-palette-option"]').count(),
          ).resolves.toBe(0);
          await expect(
            singlePalette.locator('[data-testid="palette-settings-button"]').isVisible(),
          ).resolves.toBe(true);
          await page.keyboard.press("Escape");
          await singlePalette.waitFor({ state: "detached", timeout: 5000 });

          // Menu opens the sidebar: zero session rows, no ⌘K, working Settings, and header toggle hides while open.
          await page.locator('[data-testid="nav-drawer-button"]').click();
          const sidebar = page.locator('[data-region="session-sidebar"]');
          await sidebar.waitFor({ state: "visible", timeout: 5000 });
          await page.waitForFunction(() => {
            const el = document.querySelector<HTMLElement>('[data-region="session-sidebar"]');
            return (
              el?.getAttribute("data-state") === "open" &&
              Number.parseFloat(getComputedStyle(el).marginLeft) === 0
            );
          });
          const sidebarMotion = await page.evaluate(() => {
            const el = document.querySelector<HTMLElement>('[data-region="session-sidebar"]');
            if (!el) return null;
            const style = getComputedStyle(el);
            return {
              transitionProperty: style.transitionProperty,
              transitionDuration: style.transitionDuration,
              marginLeft: style.marginLeft,
            };
          });
          expect(sidebarMotion?.transitionProperty).toContain("margin-left");
          expect(sidebarMotion?.transitionDuration).not.toBe("0s");
          expect(sidebarMotion?.marginLeft).toBe("0px");

          // Sidebar header and main chat header share the exact 3rem (48px) border-box height with 0px bottom-border offset.
          const headerAlignment = await page.evaluate(() => {
            const sidebarHeader = document.querySelector<HTMLElement>(
              '[data-region="session-sidebar"] > div',
            );
            const mainHeader = document.querySelector<HTMLElement>("header");
            if (!sidebarHeader || !mainHeader) return null;
            const sRect = sidebarHeader.getBoundingClientRect();
            const mRect = mainHeader.getBoundingClientRect();
            return {
              sidebarHeight: sRect.height,
              mainHeight: mRect.height,
              bottomDiff: Math.abs(sRect.bottom - mRect.bottom),
            };
          });
          expect(headerAlignment).not.toBeNull();
          expect(headerAlignment?.sidebarHeight).toBe(48);
          expect(headerAlignment?.mainHeight).toBe(48);
          expect(headerAlignment?.bottomDiff).toBe(0);
          await expect(page.locator('[data-testid="nav-drawer-button"]').isVisible()).resolves.toBe(
            false,
          );
          await expect(sidebar.locator('[data-testid="session-row"]').count()).resolves.toBe(0);
          await expect(sidebar.locator('[data-testid="open-cmd-k"]').count()).resolves.toBe(0);
          await sidebar.locator('[data-testid="open-settings-button"]').click();
          const settings = page.locator('[data-region="settings"]');
          await settings.waitFor({ state: "visible", timeout: 5000 });

          // Settings → About renders the built client version (short git SHA).
          const versionText = (
            await settings.locator('[data-testid="settings-client-version"]').textContent()
          )?.trim();
          expect(versionText).toMatch(/^[0-9a-f]{7,12}$/);

          // Theme override and desktop sidebar open state persist across reload.
          await settings.locator('[data-theme-option="dark"]').click();
          await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
          await page.reload({ waitUntil: "domcontentloaded" });
          await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
          expect(await page.evaluate(() => localStorage.getItem("unharness:theme"))).toBe("dark");
          await sidebar.waitFor({ state: "visible", timeout: 5000 });

          // Reloading on /settings keeps Settings open; Unpair requires confirmation; Cancel stays paired; Esc closes Settings.
          await settings.waitFor({ state: "visible", timeout: 5000 });
          await page.locator('[data-testid="unpair-device-button"]').click();
          const confirm = page.locator('[data-testid="unpair-confirm-dialog"]');
          await confirm.waitFor({ state: "visible", timeout: 5000 });
          await confirm.getByRole("button", { name: "Cancel" }).click();
          await confirm.waitFor({ state: "detached", timeout: 5000 });
          await expect(page.locator('[data-region="settings"]').count()).resolves.toBe(1);
          await page.keyboard.press("Escape");
          await page
            .locator('[data-region="settings"]')
            .waitFor({ state: "detached", timeout: 5000 });
          await expect(page.locator("header h1").count()).resolves.toBe(1);

          // Collapsing via the inside-sidebar toggle hides the sidebar and restores the header button.
          await sidebar.locator('[data-testid="sidebar-collapse-button"]').click();
          await sidebar.waitFor({ state: "detached", timeout: 5000 });
          await expect(page.locator('[data-testid="nav-drawer-button"]').isVisible()).resolves.toBe(
            true,
          );
        },
      );
    },
    { timeout: 15000 },
  );

  test("renders desktop sidebar, pins first, stable order during runs, Cmd+K switching, live badges without per-session SSE fan-out, and mobile drawer", async () => {
    const sseRequests: string[] = [];

    await withScenario(
      browser,
      {
        scenario: "offline-resume",
        viewport: { width: 1120, height: 740 },
        beforeNavigate: async (server, page) => {
          const createExtraSession = (id: string, title: string, text: string, ts: string) => {
            const log = server.hub.createSession({ id, title, default: false });
            const initial = log.getSummary();
            server.store.saveSession({
              id: initial.id,
              title: initial.title,
              status: initial.status,
              is_default: false,
              epoch: initial.epoch,
              last_seq: initial.last_seq,
              read_seq: initial.read_seq,
              updated_at: ts,
            });
            server.simulator.appendDurable(
              log,
              "message.created",
              {
                message_id: `msg_${id}_1`,
                role: "assistant",
                origin: "user",
                parts: [{ type: "text", text }],
              },
              { ts },
            );
          };

          createExtraSession(
            "ops",
            "Homelab Ops",
            "Homelab Ops session ready.",
            "2026-12-15T10:00:00.000Z",
          );
          createExtraSession(
            "research",
            "Research Notes",
            "Research Notes session ready.",
            "2026-12-15T09:00:00.000Z",
          );

          page.on("request", (req) => {
            const url = req.url();
            if (url.includes("/usp/v1/") && url.endsWith("/events")) {
              sseRequests.push(new URL(url).pathname);
            }
          });
        },
      },
      async ({ server, page }) => {
        const sidebar = page.locator('[data-region="session-sidebar"]');
        await sidebar.waitFor({ state: "visible", timeout: 10000 });

        // 1. Verify initial order (default/most recent first) and single backend stream + single active session stream.
        const rowIds = async () =>
          sidebar
            .locator('[data-testid="session-row"]')
            .evaluateAll((els) => els.map((el) => el.getAttribute("data-session-id") ?? ""));

        const initialOrder = await rowIds();
        expect(initialOrder).toHaveLength(3);
        expect(sseRequests.filter((p) => p === "/usp/v1/events")).toHaveLength(1);
        expect(sseRequests.some((p) => p === "/usp/v1/sessions/ops/events")).toBe(false);
        expect(sseRequests.some((p) => p === "/usp/v1/sessions/research/events")).toBe(false);

        // 2. Desktop sidebar rows give full width to the title until hovered, then show `⋯`
        //    with Pin inside the overflow menu. Pin `research` — it moves to the top in Pinned.
        const researchRow = sidebar.locator(
          '[data-testid="session-row"][data-session-id="research"]',
        );
        const researchMenuBtn = researchRow.locator('[data-testid="session-row-menu-button"]');
        const idleMenuWidth = await researchMenuBtn.evaluate(
          (el) => el.getBoundingClientRect().width,
        );
        expect(idleMenuWidth).toBe(0);

        await researchRow.hover();
        const hoveredMenuWidth = await researchMenuBtn.evaluate(
          (el) => el.getBoundingClientRect().width,
        );
        expect(hoveredMenuWidth).toBeGreaterThanOrEqual(28);

        await researchMenuBtn.click();
        await researchRow.locator('[data-testid="session-action-pin"]').click();

        await page.waitForFunction(() => {
          const first = document.querySelector(
            '[data-region="session-sidebar"] [data-testid="session-row"]',
          );
          return first?.getAttribute("data-session-id") === "research";
        });
        const pinnedOrder = await rowIds();
        expect(pinnedOrder[0]).toBe("research");

        // 3. Start and stop a run + create an approval in inactive session `ops`:
        //    badges and activity dot update live from `/usp/v1/events` with ZERO row reordering
        //    and ZERO `/usp/v1/sessions/ops/events` SSE request!
        const opsLog = server.hub.getSession("ops");
        if (!opsLog) throw new Error("expected ops session");

        opsLog.appendDurable("run.started", { run_id: "run_ops_live", trigger: "event" });
        opsLog.appendDurable("message.created", {
          message_id: "msg_ops_2",
          role: "assistant",
          origin: "proactive",
          parts: [{ type: "text", text: "Disk check alert on ops." }],
        });
        await server.hub.approvals.createApproval({
          session_id: "ops",
          tool_name: "restart_service",
          title: "Restart Traefik",
          risk: "normal",
          args: { service: "traefik" },
          expires_at: "2030-12-15T12:00:00.000Z",
          options: [
            { id: "allow_once", label: "Approve", kind: "allow_once" },
            { id: "deny", label: "Deny", kind: "reject_once" },
          ],
        });

        const opsRow = sidebar.locator('[data-testid="session-row"][data-session-id="ops"]');
        await sidebar
          .locator('[data-testid="session-row"][data-session-id="ops"][data-status="working"]')
          .waitFor({
            state: "visible",
            timeout: 5000,
          });
        await opsRow
          .locator('[data-testid="session-state-mark"][data-state="needs_you"][data-shape="pause"]')
          .waitFor({
            state: "visible",
            timeout: 5000,
          });
        await opsRow.locator('[data-testid="session-needs-you-badge"]').waitFor({
          state: "visible",
          timeout: 5000,
        });
        await opsRow.locator('[data-testid="session-unread-badge"]').waitFor({
          state: "visible",
          timeout: 5000,
        });

        // Order did NOT change when run started.
        expect(await rowIds()).toEqual(pinnedOrder);

        opsLog.appendDurable("run.finished", { run_id: "run_ops_live", status: "completed" });
        await sidebar
          .locator('[data-testid="session-row"][data-session-id="ops"][data-status="idle"]')
          .waitFor({
            state: "attached",
            timeout: 5000,
          });
        // Order did NOT change when run stopped, and no SSE was opened for `ops` yet.
        expect(await rowIds()).toEqual(pinnedOrder);
        expect(sseRequests.some((p) => p === "/usp/v1/sessions/ops/events")).toBe(false);

        // 4. `Cmd+K` / `Ctrl+K` filters and switches sessions via keyboard; `Esc` closes palette cleanly.
        await page.keyboard.press("ControlOrMeta+k");
        const palette = page.locator('[data-testid="session-palette"]');
        await palette.waitFor({ state: "visible", timeout: 5000 });
        await page.keyboard.press("Escape");
        await palette.waitFor({ state: "detached", timeout: 5000 });

        await page.keyboard.press("ControlOrMeta+k");
        await palette.waitFor({ state: "visible", timeout: 5000 });
        await page.locator('[data-testid="session-palette-input"]').fill("Homelab");
        await page.keyboard.press("Enter");
        await palette.waitFor({ state: "detached", timeout: 5000 });

        await page.waitForFunction(
          () => document.querySelector("header h1")?.textContent?.trim() === "Homelab Ops",
        );

        // 5. Reload reopens the last-viewed session (`ops`) and preserves pin (`research`).
        await page.waitForTimeout(150);
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.waitForFunction(
          () => document.querySelector("header h1")?.textContent?.trim() === "Homelab Ops",
        );
        await sidebar.waitFor({ state: "visible", timeout: 5000 });
        expect(await rowIds()).toEqual(pinnedOrder);

        // 6. Inside-sidebar button collapses the sidebar; header button re-opens it.
        const navBtn = page.locator('[data-testid="nav-drawer-button"]');
        await sidebar.locator('[data-testid="sidebar-collapse-button"]').click();
        await sidebar.waitFor({ state: "detached", timeout: 5000 });
        await navBtn.click();
        await sidebar.waitFor({ state: "visible", timeout: 5000 });

        // 7. Mobile viewport (`390x844`): sidebar hidden, menu button meets >=44px touch target, drawer switches session.
        await page.setViewportSize({ width: 390, height: 844 });
        const mobileBtn = navBtn;
        await mobileBtn.waitFor({ state: "visible", timeout: 5000 });
        const btnBox = await mobileBtn.boundingBox();
        expect(btnBox?.height ?? 0).toBeGreaterThanOrEqual(44);
        expect(btnBox?.width ?? 0).toBeGreaterThanOrEqual(44);

        await mobileBtn.click();
        const drawer = page.locator('[data-region="nav-drawer"]');
        await drawer.waitFor({ state: "visible", timeout: 5000 });

        // Mobile drawer uses an icon button (>=44px) instead of the desktop `⌘K` shortcut label,
        // and opening the command palette dismisses the drawer so palette actions do not leave it open.
        const mobilePaletteBtn = drawer.locator('[data-testid="open-cmd-k"]');
        await expect(mobilePaletteBtn.textContent()).resolves.toBe("");
        await expect(mobilePaletteBtn.locator("svg").count()).resolves.toBe(1);
        const paletteBtnBox = await mobilePaletteBtn.boundingBox();
        expect(paletteBtnBox?.height ?? 0).toBeGreaterThanOrEqual(44);
        expect(paletteBtnBox?.width ?? 0).toBeGreaterThanOrEqual(44);

        await mobilePaletteBtn.click();
        await drawer.waitFor({ state: "detached", timeout: 5000 });
        await palette.waitFor({ state: "visible", timeout: 5000 });
        await palette
          .locator('[data-testid="session-palette-option"][data-session-id="research"]')
          .click();
        await palette.waitFor({ state: "detached", timeout: 5000 });
        await expect(drawer.count()).resolves.toBe(0);
        await page.waitForFunction(
          () => document.querySelector("header h1")?.textContent?.trim() === "Research Notes",
        );

        await mobileBtn.click();
        await drawer.waitFor({ state: "visible", timeout: 5000 });
        await drawer
          .locator('[data-testid="session-row"][data-session-id="ops"] button')
          .first()
          .click();
        await drawer.waitFor({ state: "detached", timeout: 5000 });
        await page.waitForFunction(
          () => document.querySelector("header h1")?.textContent?.trim() === "Homelab Ops",
        );
      },
    );
  }, 30_000);
});
