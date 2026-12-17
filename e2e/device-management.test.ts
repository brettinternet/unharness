import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Browser } from "playwright";
import { startReferenceServer } from "../packages/reference-server/src/server";
import { launchE2EBrowser, WEB_DIST_DIR } from "./helpers";

let browser: Browser;

beforeAll(async () => {
  browser = await launchE2EBrowser();
});

afterAll(async () => {
  await browser?.close();
});

async function openSettings(page: import("playwright").Page): Promise<void> {
  const settingsButton = page.locator('[data-testid="open-settings-button"]');
  if (!(await settingsButton.isVisible())) {
    await page.locator('[data-testid="nav-drawer-button"]').click();
  }
  await settingsButton.click();
  await page.locator('[data-region="settings"]').waitFor({ state: "visible", timeout: 5000 });
}

describe("E2E: In-app device management (list, pair second browser context, revoke)", () => {
  test("Devices surface is absent without admin scope or without device_admin capability", async () => {
    // 1. Backend advertises device_admin, but device has no admin scope (default pairing)
    const serverWithCap = await startReferenceServer({
      port: 0,
      dbPath: ":memory:",
      webDistDir: WEB_DIST_DIR,
      deviceAdmin: true,
    });
    const ctxNoScope = await browser.newContext({ viewport: { width: 1024, height: 700 } });
    const pageNoScope = await ctxNoScope.newPage();
    try {
      const pair = await serverWithCap.mintPairingCode();
      expect(pair.scopes).not.toContain("admin");
      await pageNoScope.goto(pair.url, { waitUntil: "domcontentloaded" });
      await pageNoScope
        .locator('[data-testid="thread-items"]')
        .waitFor({ state: "visible", timeout: 15000 });

      await openSettings(pageNoScope);
      expect(await pageNoScope.locator('[data-testid="devices-settings-section"]').count()).toBe(0);
    } finally {
      await ctxNoScope.close();
      serverWithCap.stop();
    }

    // 2. Device has admin scope, but backend disables device_admin capability
    const serverNoCap = await startReferenceServer({
      port: 0,
      dbPath: ":memory:",
      webDistDir: WEB_DIST_DIR,
      deviceAdmin: false,
    });
    const ctxNoCap = await browser.newContext({ viewport: { width: 1024, height: 700 } });
    const pageNoCap = await ctxNoCap.newPage();
    try {
      const pair = await serverNoCap.mintPairingCode({
        scopes: ["read", "send", "approve", "admin"],
      });
      await pageNoCap.goto(pair.url, { waitUntil: "domcontentloaded" });
      await pageNoCap
        .locator('[data-testid="thread-items"]')
        .waitFor({ state: "visible", timeout: 15000 });

      await openSettings(pageNoCap);
      expect(await pageNoCap.locator('[data-testid="devices-settings-section"]').count()).toBe(0);
    } finally {
      await ctxNoCap.close();
      serverNoCap.stop();
    }
  }, 30_000);

  test("pairs a second browser context from the first via locally rendered QR/link, clears when hidden, and revokes it with confirmation", async () => {
    const server = await startReferenceServer({
      port: 0,
      dbPath: ":memory:",
      webDistDir: WEB_DIST_DIR,
      deviceAdmin: true,
    });

    const contextA = await browser.newContext({ viewport: { width: 1024, height: 700 } });
    const pageA = await contextA.newPage();
    const contextB = await browser.newContext({ viewport: { width: 1024, height: 700 } });
    const pageB = await contextB.newPage();

    try {
      // Pair Device A with admin scope
      const pairA = await server.mintPairingCode({
        scopes: ["read", "send", "approve", "admin"],
      });
      await pageA.goto(pairA.url, { waitUntil: "domcontentloaded" });
      await pageA
        .locator('[data-testid="thread-items"]')
        .waitFor({ state: "visible", timeout: 15000 });

      // Open Settings on Device A
      await openSettings(pageA);
      await pageA.locator('[data-testid="devices-settings-section"]').waitFor({
        state: "visible",
        timeout: 5000,
      });

      // Wait for Device A to appear with "This device" badge and last-seen time
      await pageA.locator('[data-testid="device-row"]').first().waitFor({
        state: "visible",
        timeout: 5000,
      });
      expect(await pageA.locator('[data-testid="device-row"]').count()).toBe(1);
      expect(await pageA.locator('[data-testid="device-current-badge"]').textContent()).toBe(
        "This device",
      );
      expect(
        ((await pageA.locator('[data-testid="device-last-seen"]').textContent()) ?? "").length,
      ).toBeGreaterThan(0);
      expect(await pageA.locator('[data-testid="device-revoke-button"]').count()).toBe(0);

      // Open Add device dialog: deliberate gesture required before QR/link is minted
      await pageA.locator('[data-testid="add-device-button"]').click();
      await pageA
        .locator('[data-testid="add-device-dialog"]')
        .waitFor({ state: "visible", timeout: 5000 });
      expect(await pageA.locator('[data-testid="pairing-qr-code"]').count()).toBe(0);
      expect(await pageA.locator('[data-testid="pairing-link-value"]').count()).toBe(0);

      // Click deliberate gesture -> mints code and lazy-loads local SVG QR
      await pageA.locator('[data-testid="generate-pairing-link-button"]').click();
      await pageA
        .locator('[data-testid="pairing-qr-code"]')
        .waitFor({ state: "visible", timeout: 5000 });

      const qrPath = await pageA.locator('[data-testid="pairing-qr-code"] path').getAttribute("d");
      expect(qrPath).toBeTruthy();
      expect((qrPath ?? "").length).toBeGreaterThan(50);

      const countdownText = await pageA.locator('[data-testid="pairing-countdown"]').textContent();
      expect(countdownText).toMatch(/^Expires in \d+s$/);

      const pairUrl = (
        (await pageA.locator('[data-testid="pairing-link-value"]').textContent()) ?? ""
      ).trim();
      expect(pairUrl).toContain("#pair=");

      // Hiding the app immediately clears the QR and pairing link
      await pageA.evaluate(() => {
        Object.defineProperty(document, "visibilityState", {
          configurable: true,
          get: () => "hidden",
        });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await pageA
        .locator('[data-testid="pairing-cleared-status"]')
        .waitFor({ state: "visible", timeout: 5000 });
      expect(await pageA.locator('[data-testid="pairing-qr-code"]').count()).toBe(0);
      expect(await pageA.locator('[data-testid="pairing-link-value"]').count()).toBe(0);

      // Close Add device dialog on Device A
      await pageA.keyboard.press("Escape");
      await pageA
        .locator('[data-testid="add-device-dialog"]')
        .waitFor({ state: "detached", timeout: 5000 });

      // Pair Device B in a second isolated browser context using the link minted by Device A
      await pageB.goto(pairUrl, { waitUntil: "domcontentloaded" });
      await pageB
        .locator('[data-testid="thread-items"]')
        .waitFor({ state: "visible", timeout: 15000 });

      // Device B did not request admin scope -> Devices section is absent on Device B
      await openSettings(pageB);
      expect(await pageB.locator('[data-testid="devices-settings-section"]').count()).toBe(0);
      await pageB.keyboard.press("Escape");
      await pageB.locator('[data-region="settings"]').waitFor({ state: "detached", timeout: 5000 });

      // Refresh Devices list on Device A -> both devices listed, Device B has Revoke button
      await pageA.locator('[data-testid="devices-refresh-button"]').click();
      await pageA.waitForFunction(
        () => document.querySelectorAll('[data-testid="device-row"]').length === 2,
        { timeout: 5000 },
      );
      expect(await pageA.locator('[data-testid="device-revoke-button"]').count()).toBe(1);

      // Click Revoke -> confirmation dialog -> confirm
      await pageA.locator('[data-testid="device-revoke-button"]').click();
      await pageA
        .locator('[data-testid="revoke-device-confirm-dialog"]')
        .waitFor({ state: "visible", timeout: 5000 });
      await pageA.locator('[data-testid="revoke-device-confirm-button"]').click();

      // Device B is removed from Device A's list
      await pageA.waitForFunction(
        () => document.querySelectorAll('[data-testid="device-row"]').length === 1,
        { timeout: 5000 },
      );

      // Device B's live stream closes and it transitions to the unpaired pairing screen
      await pageB
        .getByRole("button", { name: "Pair" })
        .waitFor({ state: "visible", timeout: 15000 });
    } finally {
      await contextB.close();
      await contextA.close();
      server.stop();
    }
  }, 30_000);
});
