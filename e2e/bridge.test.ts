import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Browser } from "playwright";
import { startBridgeServer } from "../packages/bridge/src/server";
import { launchE2EBrowser, WEB_DIST_DIR } from "./helpers";

const FAKE_AGENT_SCRIPT = resolve(import.meta.dirname, "../packages/bridge/src/acp/fake-agent.ts");
const FAKE_PI_PEER_SCRIPT = resolve(import.meta.dirname, "../packages/bridge/src/pi/fake-peer.ts");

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

      // Open session palette (Ctrl+K) and start a new daemon session immediately
      await page.keyboard.press("ControlOrMeta+k");
      await page
        .locator('[data-testid="palette-new-session-button"]')
        .waitFor({ state: "visible", timeout: 10_000 });
      await page.locator('[data-testid="palette-new-session-button"]').click();
      await page.locator('[data-testid="header-title-button"]').click();
      const titleInput = page.locator('[data-testid="header-title-input"]');
      await titleInput.waitFor({ state: "visible", timeout: 5_000 });
      await titleInput.fill("Bridge E2E Session");
      await titleInput.press("Enter");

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

  test("works in apps/web with Pi RPC and text-only exec adapters with zero adapter-specific client code", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "unh-bridge-pi-exec-e2e-"));
    const piSessionsDir = mkdtempSync(join(tmpdir(), "unh-bridge-pi-e2e-sess-"));
    const execScript = join(tmpDir, "echo-exec.ts");
    writeFileSync(
      execScript,
      `const text = await new Response(Bun.stdin.stream()).text(); process.stdout.write("Exec replied: " + text);`,
      "utf8",
    );

    const handle = await startBridgeServer({
      config: {
        backend_id: "bridge-pi-exec-e2e",
        backend_name: "Bridge Pi+Exec E2E",
        db_path: ":memory:",
        web_dist_dir: WEB_DIST_DIR,
        roots: [{ id: "app", label: "acme/app", path: tmpDir }],
        agents: [
          {
            id: "pi-rpc",
            label: "Pi (RPC)",
            tier: "pi_rpc",
            argv: [process.execPath, "run", FAKE_PI_PEER_SCRIPT],
            session_dir: piSessionsDir,
            permission_policy: { mode: "safe", allow_unprompted_tools: true },
          },
          {
            id: "exec-cli",
            label: "Text CLI (exec)",
            tier: "exec",
            argv: [process.execPath, "run", execScript],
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
      const apiPair = await handle.mintPairingCode({ scopes: ["read", "send", "approve"] });
      const apiPairRes = await fetch(`${handle.url}/usp/v1/pair`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: apiPair.code, device_name: "e2e-seed", credential: "bearer" }),
      });
      const { token } = (await apiPairRes.json()) as { token: string };

      // Create one Pi RPC session and one exec session
      await fetch(`${handle.url}/usp/v1/sessions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          idempotency_key: "01945c90-7a10-7000-8000-000000000101",
          agent_id: "pi-rpc",
          context_id: "app",
          title: "Pi E2E Session",
        }),
      });

      await fetch(`${handle.url}/usp/v1/sessions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          idempotency_key: "01945c90-7a10-7000-8000-000000000102",
          agent_id: "exec-cli",
          context_id: "app",
          title: "Exec E2E Session",
        }),
      });

      // Pair PWA and open Pi RPC session
      const pairLink = await handle.mintPairingCode({ scopes: ["read", "send", "approve"] });
      await page.goto(pairLink.url, { waitUntil: "domcontentloaded" });
      await page.locator("#composer-input").waitFor({ state: "visible", timeout: 15_000 });

      // Select Pi E2E Session via session palette (Ctrl+K)
      await page.keyboard.press("ControlOrMeta+k");
      await page
        .locator('[data-testid="session-palette"]')
        .getByText("Pi E2E Session")
        .first()
        .click();
      await page.waitForFunction(
        () => document.querySelector("header h1")?.textContent?.includes("Pi E2E Session"),
        { timeout: 10_000 },
      );

      await page.locator("#composer-input").fill("Hello Pi [tool] [compaction]");
      await page.locator("#composer-input").press("Enter");

      await page
        .locator('[data-testid="thread-items"]')
        .getByText("Fake Pi reply to: Hello Pi [tool] [compaction]")
        .waitFor({ state: "visible", timeout: 15_000 });

      // Switch to Exec E2E Session via session palette (Ctrl+K) and send a prompt
      await page.keyboard.press("ControlOrMeta+k");
      await page
        .locator('[data-testid="session-palette"]')
        .getByText("Exec E2E Session")
        .first()
        .click();
      await page.waitForFunction(
        () => document.querySelector("header h1")?.textContent?.includes("Exec E2E Session"),
        { timeout: 10_000 },
      );

      await page.locator("#composer-input").fill("Hello Exec");
      await page.locator("#composer-input").press("Enter");

      await page
        .locator('[data-testid="thread-items"]')
        .getByText("Exec replied: Hello Exec")
        .waitFor({ state: "visible", timeout: 15_000 });
    } finally {
      await context.close();
      await handle.stop();
      rmSync(tmpDir, { recursive: true, force: true });
      rmSync(piSessionsDir, { recursive: true, force: true });
    }
  }, 30_000);
});
