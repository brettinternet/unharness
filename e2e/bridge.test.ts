import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Browser } from "playwright";
import { startBridgeServer } from "../packages/bridge/src/server";
import { launchE2EBrowser, WEB_DIST_DIR } from "./helpers";

const FAKE_AGENT_SCRIPT = resolve(import.meta.dirname, "../packages/bridge/src/acp/fake-agent.ts");

let browser: Browser;

beforeAll(async () => {
  browser = await launchE2EBrowser();
}, 30_000);

afterAll(async () => {
  await browser?.close();
});

describe("Bridge E2E in apps/web (zero bridge-specific client code)", () => {
  test("pairs same-origin, creates a daemon session, streams tool diff + plan + content-bound approval, and resolves approval in the PWA", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "unh-bridge-e2e-"));
    const handle = await startBridgeServer({
      config: {
        backend_id: "bridge-e2e",
        backend_name: "Bridge E2E",
        db_path: ":memory:",
        web_dist_dir: WEB_DIST_DIR,
        roots: [{ id: "app", label: "acme/app", path: tmpDir }],
        agents: [
          {
            id: "fake-acp",
            label: "Fake ACP Agent",
            tier: "acp",
            argv: [process.execPath, "run", FAKE_AGENT_SCRIPT, "--version", "2"],
            permission_policy: { mode: "safe" },
          },
        ],
      },
    });

    const context = await browser.newContext({
      viewport: { width: 1120, height: 760 },
      reducedMotion: "reduce",
    });
    const page = await context.newPage();

    try {
      // Seed one initial session so the paired PWA opens into the main workspace shell
      const apiPair = await handle.mintPairingCode({ scopes: ["read", "send", "approve"] });
      const apiPairRes = await fetch(`${handle.url}/usp/v1/pair`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: apiPair.code, device_name: "e2e-seed", credential: "bearer" }),
      });
      const { token } = (await apiPairRes.json()) as { token: string };
      await fetch(`${handle.url}/usp/v1/sessions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          idempotency_key: "01945c90-7a10-7000-8000-000000000099",
          agent_id: "fake-acp",
          context_id: "app",
          title: "Initial Bridge Session",
        }),
      });

      const pairLink = await handle.mintPairingCode({ scopes: ["read", "send", "approve"] });
      await page.goto(pairLink.url, { waitUntil: "domcontentloaded" });
      await page.locator("#composer-input").waitFor({ state: "visible", timeout: 15_000 });

      // Open session palette (Ctrl+K) and create a new daemon session from configured agent + root
      await page.keyboard.press("Control+k");
      await page
        .locator('[data-testid="palette-new-session-button"]')
        .waitFor({ state: "visible", timeout: 10_000 });
      await page.locator('[data-testid="palette-new-session-button"]').click();
      await page.locator('[data-testid="new-session-sheet"]').waitFor({ state: "visible" });
      await page.locator('[data-testid="new-session-title"]').fill("Bridge E2E Session");
      await page.locator('[data-testid="new-session-submit"]').click();

      await page.waitForFunction(
        () => document.querySelector("header h1")?.textContent?.includes("Bridge E2E Session"),
        { timeout: 10_000 },
      );

      // Send prompt triggering diff artifact, plan, and content-bound approval
      const composer = page.locator("#composer-input");
      await composer.fill("Fix greeting [tool-diff] [plan] [approval]");
      await composer.press("Enter");

      await page
        .locator('[data-testid="thread-items"]')
        .waitFor({ state: "visible", timeout: 15_000 });

      // Approval card renders with verified action_hash (no mismatch banner)
      const approvalCard = page.locator('[data-testid="approval-card"]').first();
      await approvalCard.waitFor({ state: "visible", timeout: 15_000 });
      await expect(page.locator('[data-testid="approval-hash-mismatch"]').count()).resolves.toBe(0);

      // Approve once (high-risk uses two-step arm + confirm)
      await approvalCard
        .locator('[data-testid="approval-option-button"]', { hasText: "Allow once" })
        .click();
      const confirmBtn = approvalCard.locator('[data-testid="approval-confirm-button"]');
      await confirmBtn.waitFor({ state: "visible", timeout: 3_000 });
      await confirmBtn.click();

      // Final assistant reply reflecting the approved permission streams into the thread
      await page
        .locator('[data-testid="thread-items"]')
        .getByText("[permission:allow_once]")
        .waitFor({ state: "visible", timeout: 15_000 });

      // Diff artifact is accessible from the Artifact Index
      await page.locator('[data-testid="artifact-index-button"]').click();
      await page
        .locator('[data-testid="artifact-index"]')
        .getByText("Diff: src/hello.ts")
        .waitFor({ state: "visible", timeout: 10_000 });
    } finally {
      await context.close();
      await handle.stop();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  }, 30_000);
});
