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

describe("E2E: push doorbells, sealed preview key lifecycle, #open= tap-through, and visibilitychange resume", () => {
  test("opt-in requires explicit gesture, toggles non-extractable sealed preview key, and deletes keys on off/unsubscribe", async () => {
    await withScenario(
      browser,
      {
        scenario: "proactive-briefing",
        viewport: { width: 1024, height: 700 },
        beforeNavigate: async (_server, page) => {
          // Provide deterministic browser PushManager + Notification mocks without auto-granting on load.
          await page.addInitScript(() => {
            const state = {
              permissionCalls: 0,
              permission: "default" as NotificationPermission,
              subscription: null as null | {
                endpoint: string;
                expirationTime: number | null;
                toJSON: () => {
                  endpoint: string;
                  expirationTime: number | null;
                  keys: { p256dh: string; auth: string };
                };
                unsubscribe: () => Promise<boolean>;
              },
            };
            (window as unknown as Record<string, unknown>).__pushTestState = state;

            Object.defineProperty(window, "Notification", {
              configurable: true,
              value: {
                get permission() {
                  return state.permission;
                },
                async requestPermission() {
                  state.permissionCalls += 1;
                  state.permission = "granted";
                  return "granted";
                },
              },
            });

            if (!("PushManager" in window)) {
              Object.defineProperty(window, "PushManager", {
                configurable: true,
                value: function PushManager() {},
              });
            }

            const mockRegistration = {
              pushManager: {
                async getSubscription() {
                  return state.subscription;
                },
                async subscribe() {
                  state.subscription = {
                    endpoint: "https://push.example.com/e2e-sub-1",
                    expirationTime: null,
                    toJSON() {
                      return {
                        endpoint: "https://push.example.com/e2e-sub-1",
                        expirationTime: null,
                        keys: { p256dh: "BE2eP256dhKey", auth: "E2eAuthSecret" },
                      };
                    },
                    async unsubscribe() {
                      state.subscription = null;
                      return true;
                    },
                  };
                  return state.subscription;
                },
              },
            };

            Object.defineProperty(navigator, "serviceWorker", {
              configurable: true,
              value: {
                ready: Promise.resolve(mockRegistration),
                register: async () => mockRegistration,
                getRegistration: async () => mockRegistration,
                addEventListener: () => {},
                removeEventListener: () => {},
              },
            });
          });
        },
      },
      async ({ server, page }) => {
        // 1. Before any user gesture: zero permission prompts, zero push subscriptions registered.
        const initialCalls = await page.evaluate(
          () =>
            (window as unknown as { __pushTestState: { permissionCalls: number } }).__pushTestState
              .permissionCalls,
        );
        expect(initialCalls).toBe(0);
        expect(server.pushRegistry.listAll().length).toBe(0);

        // 2. Open Settings via the nav menu -> click Enable notifications (explicit user gesture).
        const settingsButton = page.locator('[data-testid="open-settings-button"]');
        if (!(await settingsButton.isVisible())) {
          await page.locator('[data-testid="nav-drawer-button"]').click();
        }
        await settingsButton.click();
        const enableSwitch = page.locator('[data-testid="push-toggle"]');
        await enableSwitch.waitFor({ state: "visible", timeout: 10000 });
        expect(await enableSwitch.getAttribute("role")).toBe("switch");
        expect(await enableSwitch.getAttribute("aria-checked")).toBe("false");
        await enableSwitch.click();

        await page.waitForFunction(
          () =>
            document.querySelector('[data-testid="push-toggle"]')?.getAttribute("aria-checked") ===
            "true",
          { timeout: 10000 },
        );

        const afterEnable = server.pushRegistry.listAll();
        expect(afterEnable.length).toBe(1);
        const subId = afterEnable[0]?.subscription_id ?? "";
        expect(subId.length).toBeGreaterThan(0);
        expect(afterEnable[0]?.preview_key).toBeNull();

        // 3. Toggle Message previews ON -> registers 32-byte key idempotently and stores raw key bytes (not CryptoKey) in IDB.
        const previewsToggle = page.locator('[data-testid="push-previews-toggle"]');
        await previewsToggle.waitFor({ state: "visible", timeout: 10000 });
        expect(await previewsToggle.getAttribute("role")).toBe("switch");
        expect(await previewsToggle.getAttribute("aria-checked")).toBe("false");
        await previewsToggle.click();

        await page.waitForFunction(
          () =>
            document
              .querySelector('[data-testid="push-previews-toggle"]')
              ?.getAttribute("aria-checked") === "true",
          { timeout: 10000 },
        );

        const afterPreviewsOn = server.pushRegistry.listAll();
        expect(afterPreviewsOn.length).toBe(1);
        expect(afterPreviewsOn[0]?.subscription_id).toBe(subId);
        expect(typeof afterPreviewsOn[0]?.preview_key).toBe("string");
        expect((afterPreviewsOn[0]?.preview_key ?? "").length).toBe(43);

        const idbKeyInfo = await page.evaluate(async () => {
          return new Promise<{
            keyByteLength: number;
            hasLegacyCryptoKey: boolean;
            previewsEnabled: boolean;
          }>((resolve) => {
            const req = indexedDB.open("unharness-client");
            req.onsuccess = () => {
              const db = req.result;
              const tx = db.transaction("pushState", "readonly");
              const getAll = tx.objectStore("pushState").getAll();
              getAll.onsuccess = () => {
                const rec = (
                  getAll.result as Array<{
                    previewKeyBytes?: Uint8Array | null;
                    previewKey?: CryptoKey | null;
                    previewsEnabled?: boolean;
                  }>
                )[0];
                db.close();
                resolve({
                  keyByteLength: rec?.previewKeyBytes?.byteLength ?? 0,
                  hasLegacyCryptoKey: rec?.previewKey != null,
                  previewsEnabled: Boolean(rec?.previewsEnabled),
                });
              };
            };
          });
        });
        expect(idbKeyInfo).toEqual({
          keyByteLength: 32,
          hasLegacyCryptoKey: false,
          previewsEnabled: true,
        });

        // 4. Toggle Message previews OFF -> deletes server preview_key AND local IDB key immediately.
        await previewsToggle.click();
        await page.waitForFunction(
          () =>
            document
              .querySelector('[data-testid="push-previews-toggle"]')
              ?.getAttribute("aria-checked") === "false",
          { timeout: 10000 },
        );
        expect(server.pushRegistry.get(subId)?.preview_key).toBeNull();

        const idbAfterOff = await page.evaluate(async () => {
          return new Promise<{ hasKey: boolean; previewsEnabled: boolean }>((resolve) => {
            const req = indexedDB.open("unharness-client");
            req.onsuccess = () => {
              const db = req.result;
              const tx = db.transaction("pushState", "readonly");
              const getAll = tx.objectStore("pushState").getAll();
              getAll.onsuccess = () => {
                const rec = (
                  getAll.result as Array<{
                    previewKeyBytes?: Uint8Array | null;
                    previewKey?: CryptoKey | null;
                    previewsEnabled?: boolean;
                  }>
                )[0];
                db.close();
                resolve({
                  hasKey: rec?.previewKeyBytes != null || rec?.previewKey != null,
                  previewsEnabled: Boolean(rec?.previewsEnabled),
                });
              };
            };
          });
        });
        expect(idbAfterOff).toEqual({ hasKey: false, previewsEnabled: false });

        // 5. Disable push -> DELETE /usp/v1/push/subscriptions/:id removes server record + IDB record.
        await enableSwitch.click();
        await page.waitForFunction(
          () =>
            document.querySelector('[data-testid="push-toggle"]')?.getAttribute("aria-checked") ===
            "false",
          { timeout: 10000 },
        );
        expect(server.pushRegistry.listAll().length).toBe(0);
      },
    );
  }, 30_000);

  test("#open=<session_id>/<target_id> opens target dock approval card, strips hash from history, and syncs app badge", async () => {
    await withScenario(
      browser,
      {
        scenario: "approval-race",
        viewport: { width: 1024, height: 700 },
        beforeNavigate: async (_server, page) => {
          await page.addInitScript(() => {
            const badgeLog: Array<number | null> = [];
            (window as unknown as Record<string, unknown>).__badgeLog = badgeLog;
            Object.defineProperty(navigator, "setAppBadge", {
              configurable: true,
              value: async (n: number) => {
                badgeLog.push(n);
              },
            });
            Object.defineProperty(navigator, "clearAppBadge", {
              configurable: true,
              value: async () => {
                badgeLog.push(0);
              },
            });
          });
        },
      },
      async ({ server, page }) => {
        const attention = server.hub.getAttention();
        const expectedBadge = attention.pending_approvals.length + attention.open_questions.length;
        const targetApproval = attention.pending_approvals[0];
        expect(targetApproval).toBeDefined();
        if (!targetApproval) return;

        // Wait for dock to populate and badge to sync to Needs You count.
        await page.waitForFunction(
          (expected) => {
            const log = (window as unknown as { __badgeLog?: number[] }).__badgeLog ?? [];
            return log.at(-1) === expected;
          },
          expectedBadge,
          { timeout: 10000 },
        );

        // Trigger notification tap-through via #open=<session_id>/<approval_id>
        await page.evaluate(
          ({ sid, aid }) => {
            window.location.hash = `#open=${encodeURIComponent(sid)}/${encodeURIComponent(aid)}`;
          },
          { sid: targetApproval.session_id, aid: targetApproval.approval_id },
        );

        // Hash is stripped via history.replaceState and target approval card opens in dock.
        await page.waitForFunction(() => window.location.hash === "", { timeout: 10000 });
        await page
          .locator(
            `[data-testid="approval-card"][data-approval-surface="dock"][data-approval-id="${targetApproval.approval_id}"]`,
          )
          .waitFor({ state: "visible", timeout: 10000 });
      },
    );
  }, 30_000);

  test("visibilitychange -> visible resumes SSE from Last-Event-ID without duplicate events or stuck spinners", async () => {
    await withScenario(
      browser,
      {
        scenario: "proactive-briefing",
        viewport: { width: 1024, height: 700 },
      },
      async ({ server, page }) => {
        const sessionEventRequests: Array<string | null> = [];
        page.on("request", (req) => {
          if (req.url().includes("/usp/v1/sessions/main/events")) {
            sessionEventRequests.push(req.headers()["last-event-id"] ?? null);
          }
        });

        const mainSession = server.hub.getSession("main");
        expect(mainSession).toBeDefined();
        if (!mainSession) return;

        // Wait for initial stream to settle
        await page.waitForFunction(() => !document.querySelector('[aria-label="Reconnecting"]'), {
          timeout: 10000,
        });

        // Simulate backgrounding (`hidden`), append a durable event on the server, then return (`visible`).
        await page.evaluate(() => {
          Object.defineProperty(document, "visibilityState", {
            configurable: true,
            get: () => "hidden",
          });
          document.dispatchEvent(new Event("visibilitychange"));
        });

        server.simulator.appendDurable(mainSession, "message.created", {
          message_id: "msg_bg_resume_01",
          role: "assistant",
          origin: "proactive",
          parts: [{ type: "text", text: "Arrived while backgrounded." }],
        });

        const resumeRequestPromise = page.waitForRequest(
          (req) =>
            req.url().includes("/usp/v1/sessions/main/events") &&
            Boolean(req.headers()["last-event-id"]?.includes(":")),
          { timeout: 10000 },
        );

        await page.evaluate(() => {
          Object.defineProperty(document, "visibilityState", {
            configurable: true,
            get: () => "visible",
          });
          document.dispatchEvent(new Event("visibilitychange"));
        });

        await resumeRequestPromise;

        // Message appears exactly once, Last-Event-ID was sent on reconnect, and no stuck reconnecting indicator.
        await page
          .locator('[data-message-id="msg_bg_resume_01"]')
          .waitFor({ state: "visible", timeout: 10000 });

        await page.waitForFunction(() => !document.querySelector('[aria-label="Reconnecting"]'), {
          timeout: 10000,
        });

        const count = await page.locator('[data-message-id="msg_bg_resume_01"]').count();
        expect(count).toBe(1);
        expect(sessionEventRequests.some((id) => id?.includes(":"))).toBe(true);
      },
    );
  }, 30_000);
});
