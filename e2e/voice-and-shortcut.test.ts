import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { launchE2EBrowser, withScenario } from "./helpers";

const USP_BASE_PATH = "/usp/v1";

let browser: Browser;

beforeAll(async () => {
  browser = await launchE2EBrowser();
});

afterAll(async () => {
  await browser?.close();
});

async function installMockVoiceApis(
  page: Page,
  options: {
    supportedTypes: string[];
    denyPermission?: boolean;
    startDelayMs?: number;
  },
): Promise<void> {
  await page.addInitScript(
    ({ supportedTypes, denyPermission, startDelayMs }) => {
      const state = {
        stoppedTracks: 0,
        lastMimeType: "",
        startCount: 0,
        wakeLockRequests: 0,
        wakeLockReleases: 0,
      };
      (window as unknown as Record<string, unknown>).__voiceMockState = state;

      class MockMediaRecorder {
        static isTypeSupported(type: string): boolean {
          return supportedTypes.includes(type);
        }

        readonly mimeType: string;
        state: "inactive" | "recording" = "inactive";
        onstart: (() => void) | null = null;
        ondataavailable: ((event: { data: Blob }) => void) | null = null;
        onstop: (() => void) | null = null;
        onerror: ((event: Event) => void) | null = null;

        constructor(_stream: MediaStream, opts?: { mimeType?: string }) {
          this.mimeType = opts?.mimeType ?? supportedTypes[0] ?? "audio/webm;codecs=opus";
          state.lastMimeType = this.mimeType;
        }

        start(): void {
          state.startCount += 1;
          if (startDelayMs > 0) {
            setTimeout(() => {
              this.state = "recording";
              this.onstart?.();
            }, startDelayMs);
            return;
          }
          this.state = "recording";
          this.onstart?.();
        }

        stop(): void {
          if (this.state === "inactive") return;
          this.state = "inactive";
          const payload = new Blob([new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])], {
            type: this.mimeType,
          });
          this.ondataavailable?.({ data: payload });
          this.onstop?.();
        }
      }

      (window as unknown as Record<string, unknown>).MediaRecorder = MockMediaRecorder;

      const mockGetUserMedia = async () => {
        if (denyPermission) {
          const err = new Error("User denied microphone access");
          err.name = "NotAllowedError";
          throw err;
        }
        return {
          getTracks: () => [
            {
              stop: () => {
                state.stoppedTracks += 1;
              },
            },
          ],
        } as unknown as MediaStream;
      };

      Object.defineProperty(navigator, "mediaDevices", {
        configurable: true,
        value: { getUserMedia: mockGetUserMedia },
      });

      Object.defineProperty(navigator, "wakeLock", {
        configurable: true,
        value: {
          request: async () => {
            state.wakeLockRequests += 1;
            return {
              released: false,
              release: async () => {
                state.wakeLockReleases += 1;
              },
              addEventListener: () => {},
              removeEventListener: () => {},
            };
          },
        },
      });
    },
    {
      supportedTypes: options.supportedTypes,
      denyPermission: options.denyPermission ?? false,
      startDelayMs: options.startDelayMs ?? 0,
    },
  );
}

describe("E2E: voice recording and send-scoped Shortcut", () => {
  test("probes codec (audio/mp4 fallback), uploads to /usp/v1/transcribe, reviews transcript in composer, and handles cancel", async () => {
    const transcribeContentTypes: string[] = [];
    const transcribeModels: (string | null)[] = [];

    await withScenario(
      browser,
      {
        scenario: "fast-stream",
        serverOptions: { stepDelayMs: 10 },
        beforeNavigate: async (_server, page) => {
          // Simulate Safari/iOS WebKit where only audio/mp4 is supported.
          await installMockVoiceApis(page, { supportedTypes: ["audio/mp4"] });
          page.on("request", (req) => {
            const url = new URL(req.url());
            if (url.pathname.endsWith("/usp/v1/transcribe") && req.method() === "POST") {
              transcribeContentTypes.push(req.headers()["content-type"] ?? "");
              transcribeModels.push(url.searchParams.get("model"));
            }
          });
        },
      },
      async ({ page }) => {
        const micButton = page.locator('[data-testid="voice-record-button"]');
        await micButton.waitFor({ state: "visible", timeout: 10000 });

        // 1. Tap-to-record -> Cancel cleanly releases tracks without calling /transcribe
        await micButton.click();
        await page
          .locator('[data-testid="voice-recorder-active"]')
          .waitFor({ state: "visible", timeout: 5000 });
        expect(await page.locator('[data-testid="voice-level-meter"]').isVisible()).toBe(true);

        await page.locator('[data-testid="voice-cancel-button"]').click();
        await micButton.waitFor({ state: "visible", timeout: 5000 });
        expect(transcribeContentTypes).toHaveLength(0);
        const afterCancel = await page.evaluate(
          () =>
            (window as unknown as { __voiceMockState: { stoppedTracks: number } }).__voiceMockState,
        );
        expect(afterCancel.stoppedTracks).toBeGreaterThanOrEqual(1);

        // Settings Dictation picker selects among the advertised STT models.
        const visibleSettings = page.locator('[data-testid="open-settings-button"]:visible');
        if ((await visibleSettings.count()) === 0) {
          await page.locator('[data-testid="nav-drawer-button"]').click();
        }
        await visibleSettings.first().click({ timeout: 5000 });
        const sttPicker = page.locator('[data-testid="voice-stt-model-picker"]');
        await sttPicker.waitFor({ state: "visible", timeout: 5000 });
        expect(await sttPicker.inputValue()).toBe("reference/stt-standard");
        await sttPicker.selectOption("reference/stt-fast", { timeout: 5000 });
        await page.locator('[data-testid="settings-back-button"]').click({ timeout: 5000 });

        // 2. Tap-to-record -> Done uploads with probed audio/mp4 codec and places transcript in composer for review
        await micButton.waitFor({ state: "visible", timeout: 5000 });
        await micButton.click();
        await page
          .locator('[data-testid="voice-stop-button"]')
          .waitFor({ state: "visible", timeout: 5000 });
        await page.locator('[data-testid="voice-stop-button"]').click();

        const textarea = page.locator("#composer-input");
        await textarea.waitFor({ state: "visible", timeout: 10000 });
        await page.waitForFunction(() => {
          const el = document.querySelector("#composer-input") as HTMLTextAreaElement | null;
          return Boolean(el?.value.includes("calendar conflicts"));
        });

        expect(transcribeContentTypes).toEqual(["audio/mp4"]);
        expect(transcribeModels).toEqual(["reference/stt-fast"]);

        // Transcript is in the composer for review and has NOT been auto-sent yet.
        const reviewedDraft = await textarea.inputValue();
        expect(reviewedDraft).toContain("Check this afternoon's calendar conflicts");

        // Voice transcription should not auto-focus the composer when the keyboard was closed.
        expect(await page.evaluate(() => document.activeElement?.id === "composer-input")).toBe(
          false,
        );

        // User sends the reviewed transcript; client_context.input = "voice" is sent.
        const messageRequestPromise = page.waitForRequest(
          (req) => req.url().includes("/messages") && req.method() === "POST",
        );

        await page.locator('[data-testid="composer-action-button"]').click();
        const messageReq = await messageRequestPromise;
        const messagePayload = JSON.parse(messageReq.postData() ?? "{}") as {
          client_context?: { input?: string };
        };
        expect(messagePayload.client_context?.input).toBe("voice");

        // Sending an unfocused voice draft keeps the composer unfocused (mobile keyboard closed).
        expect(await page.evaluate(() => document.activeElement?.id === "composer-input")).toBe(
          false,
        );

        await page.waitForFunction(
          () =>
            Boolean(
              document.body.textContent?.includes("Check this afternoon's calendar conflicts"),
            ),
          undefined,
          { timeout: 10000 },
        );
      },
    );
  });

  test("handles microphone permission denial calmly without disabling the composer", async () => {
    await withScenario(
      browser,
      {
        scenario: "fast-stream",
        serverOptions: { stepDelayMs: 10 },
        beforeNavigate: async (_server, page) => {
          await installMockVoiceApis(page, {
            supportedTypes: ["audio/webm;codecs=opus"],
            denyPermission: true,
          });
        },
      },
      async ({ page }) => {
        const micButton = page.locator('[data-testid="voice-record-button"]');
        await micButton.waitFor({ state: "visible", timeout: 10000 });

        await micButton.click();
        const errorBanner = page.locator('[data-testid="voice-error"]');
        await errorBanner.waitFor({ state: "visible", timeout: 5000 });
        expect(await errorBanner.textContent()).toContain("Microphone permission denied");

        // Composer remains fully usable for typing.
        const textarea = page.locator("#composer-input");
        expect(await textarea.isDisabled()).toBe(false);
        await textarea.fill("Typing still works");
        expect(await textarea.inputValue()).toBe("Typing still works");
      },
    );
  });

  test("send-scoped Shortcut token posts share message into live PWA while session reads and approval resolves return 403 forbidden", async () => {
    await withScenario(
      browser,
      {
        scenario: "approval-race",
        serverOptions: { stepDelayMs: 10 },
      },
      async ({ server, page }) => {
        // Mint a send-only Shortcut token
        const minted = await server.mintPairingCode({ scopes: ["send"] });
        const pairRes = await fetch(`${server.url}${USP_BASE_PATH}/pair`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            code: minted.code,
            device_name: "iPhone Shortcut",
            credential: "bearer",
          }),
        });
        expect(pairRes.status).toBe(200);
        const { token, scopes } = (await pairRes.json()) as { token: string; scopes: string[] };
        expect(scopes).toEqual(["send"]);

        // Post a shared link with client_context.input = "share"
        const shareText = "Shared from iOS: https://example.com/unh-11";
        const postRes = await fetch(`${server.url}${USP_BASE_PATH}/sessions/main/messages`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            idempotency_key: "01945c90-7a10-7000-8000-000000000011",
            text: shareText,
            client_context: { device: "mobile", input: "share", timezone: "UTC" },
          }),
        });
        expect(postRes.status).toBe(202);

        // Live paired PWA receives the shared message on its SSE stream
        await page.waitForFunction(
          (needle) => Boolean(document.body.textContent?.includes(needle)),
          shareText,
          { timeout: 10000 },
        );

        // Reading a session with the send-only token returns 403 forbidden
        const readRes = await fetch(`${server.url}${USP_BASE_PATH}/sessions/main/history`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        expect(readRes.status).toBe(403);
        expect(((await readRes.json()) as { code: string }).code).toBe("forbidden");

        // Resolving an approval with the send-only token returns 403 forbidden
        const approveRes = await fetch(`${server.url}${USP_BASE_PATH}/approvals/resolve`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            idempotency_key: "01945c90-7a10-7000-8000-000000000012",
            resolutions: [
              {
                approval_id: "appr_direct_01",
                option_id: "allow",
                action_hash: `sha256:${"0".repeat(64)}`,
              },
            ],
          }),
        });
        expect(approveRes.status).toBe(403);
        expect(((await approveRes.json()) as { code: string }).code).toBe("forbidden");
      },
    );
  });

  test("preserves failed voice recording across reload for Retry, Replay, Save, and Discard", async () => {
    let failNextTranscribe = true;
    let transcribeAttempts = 0;

    await withScenario(
      browser,
      {
        scenario: "fast-stream",
        serverOptions: { stepDelayMs: 10 },
        beforeNavigate: async (_server, page) => {
          await installMockVoiceApis(page, { supportedTypes: ["audio/mp4"] });
          await page.route("**/usp/v1/transcribe*", async (route) => {
            transcribeAttempts += 1;
            if (failNextTranscribe) {
              await route.fulfill({
                status: 503,
                contentType: "application/problem+json",
                body: JSON.stringify({
                  type: "about:blank",
                  title: "Service Unavailable",
                  status: 503,
                  code: "internal_error",
                  detail: "STT backend unreachable",
                }),
              });
              return;
            }
            await route.continue();
          });
        },
      },
      async ({ page }) => {
        const micButton = page.locator('[data-testid="voice-record-button"]');
        await micButton.waitFor({ state: "visible", timeout: 10000 });

        // 1. Record -> first upload fails -> recovery bar appears with Retry, Play, Save, Discard
        await micButton.click();
        await page
          .locator('[data-testid="voice-stop-button"]')
          .waitFor({ state: "visible", timeout: 5000 });
        await page.locator('[data-testid="voice-stop-button"]').click();

        const recovery = page.locator('[data-testid="voice-recovery"]');
        await recovery.waitFor({ state: "visible", timeout: 5000 });
        expect(await page.locator('[data-testid="voice-error"]').textContent()).toContain(
          "Transcription failed (HTTP 503)",
        );
        expect(await page.locator('[data-testid="voice-replay-button"]').isVisible()).toBe(true);
        const downloadLink = page.locator('[data-testid="voice-download-button"]');
        expect(await downloadLink.getAttribute("download")).toBe("voice-recording.m4a");
        expect(await downloadLink.getAttribute("href")).toMatch(/^blob:/);

        // Composer remains usable while failed clip is retained.
        const textarea = page.locator("#composer-input");
        expect(await textarea.isDisabled()).toBe(false);

        // 2. Reload page -> persisted failed clip restores from IndexedDB without losing audio
        await page.reload({ waitUntil: "domcontentloaded" });
        await recovery.waitFor({ state: "visible", timeout: 10000 });

        // 3. Retry succeeds -> transcript lands in composer and recovery bar disappears
        failNextTranscribe = false;
        await page.locator('[data-testid="voice-retry-button"]').click();
        await page.waitForFunction(() => {
          const el = document.querySelector("#composer-input") as HTMLTextAreaElement | null;
          return Boolean(el?.value.includes("calendar conflicts"));
        });
        await recovery.waitFor({ state: "hidden", timeout: 5000 });
        expect(transcribeAttempts).toBe(2);

        // 4. Subsequent failure + Discard removes persisted clip across reload
        failNextTranscribe = true;
        await micButton.click();
        await page
          .locator('[data-testid="voice-stop-button"]')
          .waitFor({ state: "visible", timeout: 5000 });
        await page.locator('[data-testid="voice-stop-button"]').click();
        await recovery.waitFor({ state: "visible", timeout: 5000 });

        await page.locator('[data-testid="voice-discard-button"]').click();
        await recovery.waitFor({ state: "hidden", timeout: 5000 });
        await page.waitForFunction(async () => {
          return await new Promise<boolean>((resolve) => {
            const req = indexedDB.open("unharness-client");
            req.onerror = () => resolve(false);
            req.onsuccess = () => {
              const db = req.result;
              const tx = db.transaction(["failedVoice"], "readonly");
              const countReq = tx.objectStore("failedVoice").count();
              countReq.onsuccess = () => {
                db.close();
                resolve(countReq.result === 0);
              };
              countReq.onerror = () => {
                db.close();
                resolve(false);
              };
            };
          });
        });

        await page.reload({ waitUntil: "domcontentloaded" });
        await micButton.waitFor({ state: "visible", timeout: 10000 });
        expect(await recovery.isVisible()).toBe(false);
      },
    );
  });

  test("waits for Bluetooth start handoff, manages wake lock, and merges multiple voice takes into one reviewable draft", async () => {
    let takeNumber = 0;

    await withScenario(
      browser,
      {
        scenario: "fast-stream",
        serverOptions: { stepDelayMs: 10 },
        beforeNavigate: async (_server, page) => {
          await installMockVoiceApis(page, {
            supportedTypes: ["audio/webm;codecs=opus"],
            startDelayMs: 120,
          });
          await page.route("**/usp/v1/transcribe*", async (route) => {
            takeNumber += 1;
            await route.fulfill({
              status: 200,
              contentType: "application/json",
              body: JSON.stringify({
                text: takeNumber === 1 ? "First thought about Unharness." : "Second follow-up.",
              }),
            });
          });
        },
      },
      async ({ page }) => {
        const micButton = page.locator('[data-testid="voice-record-button"]');
        await micButton.waitFor({ state: "visible", timeout: 10000 });

        // Take 1: shows starting phase during delayed Bluetooth handoff, then transitions to recording
        await micButton.click();
        await page
          .locator('[data-testid="voice-starting-status"]')
          .waitFor({ state: "visible", timeout: 5000 });
        await page
          .locator('[data-testid="voice-stop-button"]')
          .waitFor({ state: "visible", timeout: 5000 });
        await page.locator('[data-testid="voice-stop-button"]').click();

        await page.waitForFunction(() => {
          const el = document.querySelector("#composer-input") as HTMLTextAreaElement | null;
          return el?.value === "First thought about Unharness.";
        });

        // Take 2: appends cleanly without overwriting take 1
        await micButton.click();
        await page
          .locator('[data-testid="voice-stop-button"]')
          .waitFor({ state: "visible", timeout: 5000 });
        await page.locator('[data-testid="voice-stop-button"]').click();

        await page.waitForFunction(() => {
          const el = document.querySelector("#composer-input") as HTMLTextAreaElement | null;
          return el?.value === "First thought about Unharness. Second follow-up.";
        });

        // Wake lock was acquired and released for each recording, and tracks stopped cleanly.
        const mockState = await page.evaluate(
          () =>
            (
              window as unknown as {
                __voiceMockState: {
                  wakeLockRequests: number;
                  wakeLockReleases: number;
                  stoppedTracks: number;
                };
              }
            ).__voiceMockState,
        );
        expect(mockState.wakeLockRequests).toBe(2);
        expect(mockState.wakeLockReleases).toBe(2);
        expect(mockState.stoppedTracks).toBeGreaterThanOrEqual(2);

        // Submitting sends merged text-only message with client_context.input = "voice".
        const msgReqPromise = page.waitForRequest(
          (req) => req.url().includes("/messages") && req.method() === "POST",
        );
        await page.locator('[data-testid="composer-action-button"]').click();
        const msgPayload = JSON.parse((await msgReqPromise).postData() ?? "{}") as {
          text?: string;
          attachments?: unknown[];
          client_context?: { input?: string };
        };
        expect(msgPayload.text).toBe("First thought about Unharness. Second follow-up.");
        expect(msgPayload.attachments).toBeUndefined();
        expect(msgPayload.client_context?.input).toBe("voice");
      },
    );
  });
});
