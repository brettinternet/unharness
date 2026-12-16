import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Browser } from "playwright";
import { launchE2EBrowser, withScenario } from "./helpers";

// Valid 1x1 transparent PNG (67 bytes)
const TINY_PNG_BYTES = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

let browser: Browser;

beforeAll(async () => {
  browser = await launchE2EBrowser();
});

afterAll(async () => {
  await browser?.close();
});

describe("E2E: composer attachments (picker, camera, paste, drop, 413, offline outbox)", () => {
  test("attaches from picker, camera, paste, and drop as removable chips, refuses oversized files, preserves composer on 413, and delivers offline attachments once", async () => {
    await withScenario(
      browser,
      {
        serverOptions: {
          maxAttachmentBytes: 2048,
          stepDelayMs: 5,
        },
        viewport: { width: 1024, height: 700 },
      },
      async ({ page }) => {
        const composerInput = page.locator("#composer-input");
        const sendButton = page.locator('[data-testid="composer-action-button"]');
        const fileInput = page.locator('[data-testid="attachment-file-input"]');
        const cameraInput = page.locator('[data-testid="attachment-camera-input"]');

        // Verify camera input exposes mobile capture attribute
        expect(await cameraInput.getAttribute("accept")).toBe("image/*");
        expect(await cameraInput.getAttribute("capture")).toBe("environment");

        // 1. Attach a file from the system picker
        await fileInput.setInputFiles({
          name: "notes.txt",
          mimeType: "text/plain",
          buffer: Buffer.from("meeting notes"),
        });

        // 2. Attach an image from the camera input
        await cameraInput.setInputFiles({
          name: "camera.png",
          mimeType: "image/png",
          buffer: Buffer.from(TINY_PNG_BYTES),
        });

        // 3. Attach an image via clipboard paste on the composer textarea
        await page.evaluate((pngArray) => {
          const textarea = document.querySelector<HTMLTextAreaElement>("#composer-input");
          if (!textarea) throw new Error("Missing composer textarea");
          const dt = new DataTransfer();
          dt.items.add(new File([new Uint8Array(pngArray)], "pasted.png", { type: "image/png" }));
          const pasteEvent = new ClipboardEvent("paste", {
            clipboardData: dt,
            bubbles: true,
            cancelable: true,
          });
          textarea.dispatchEvent(pasteEvent);
        }, Array.from(TINY_PNG_BYTES));

        // 4. Attach a file via drag-and-drop onto the composer
        await page.evaluate(() => {
          const footer = document.querySelector<HTMLElement>('[data-region="composer"]');
          if (!footer) throw new Error("Missing composer footer");
          const dt = new DataTransfer();
          dt.items.add(new File(["dropped data"], "dropped.txt", { type: "text/plain" }));
          footer.dispatchEvent(
            new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }),
          );
        });

        // All 4 chips render, and image chips have blob: thumbnails
        await page.waitForFunction(
          () => document.querySelectorAll('[data-testid="attachment-chip"]').length === 4,
          { timeout: 10000 },
        );

        const chipState = await page.evaluate(() => {
          const chips = Array.from(
            document.querySelectorAll<HTMLElement>('[data-testid="attachment-chip"]'),
          );
          const thumbs = Array.from(
            document.querySelectorAll<HTMLImageElement>('[data-testid="attachment-thumbnail"]'),
          );
          return {
            names: chips.map((c) => c.dataset.attachmentName),
            thumbSrcs: thumbs.map((img) => img.src),
          };
        });
        expect(chipState.names).toEqual(["notes.txt", "camera.png", "pasted.png", "dropped.txt"]);
        expect(chipState.thumbSrcs).toHaveLength(2);
        for (const src of chipState.thumbSrcs) {
          expect(src.startsWith("blob:")).toBe(true);
        }

        // Remove one chip (`dropped.txt`) and verify 3 remain
        await page.locator('button[aria-label="Remove dropped.txt"]').click();
        await page.waitForFunction(
          () => document.querySelectorAll('[data-testid="attachment-chip"]').length === 3,
          { timeout: 10000 },
        );

        // 5. Client-side refusal for file over max_attachment_bytes (2048 bytes)
        let messageRequests = 0;
        const onRequest = (req: { method: () => string; url: () => string }) => {
          if (req.method() === "POST" && req.url().includes("/messages")) {
            messageRequests += 1;
          }
        };
        page.on("request", onRequest);

        await fileInput.setInputFiles({
          name: "too-big.bin",
          mimeType: "application/octet-stream",
          buffer: Buffer.alloc(3000, 0x41),
        });
        await page
          .locator('[data-testid="attachment-error"]')
          .waitFor({ state: "visible", timeout: 10000 });
        const errorText = await page.locator('[data-testid="attachment-error"]').textContent();
        expect(errorText).toContain("too-big.bin");
        expect(errorText).toContain("exceeds");
        expect(messageRequests).toBe(0);
        expect(await page.locator('[data-testid="attachment-chip"]').count()).toBe(3);

        // 6. Send inline attachments and verify POST /messages carries all 3 attachments
        let capturedAttachments: Array<{ name: string; mime_type: string; data: string }> = [];
        await page.route("**/usp/v1/sessions/*/messages", async (route) => {
          const body = route.request().postDataJSON() as {
            attachments?: Array<{ name: string; mime_type: string; data: string }>;
          };
          capturedAttachments = body.attachments ?? [];
          await route.continue();
        });

        await composerInput.fill("Here are the files");
        await sendButton.click();

        await page.waitForFunction(
          () =>
            document.body.textContent?.includes("Received 3 attachment(s)") &&
            document.querySelectorAll('[data-testid="attachment-chip"]').length === 0,
          { timeout: 15000 },
        );
        expect(capturedAttachments.map((a) => a.name)).toEqual([
          "notes.txt",
          "camera.png",
          "pasted.png",
        ]);
        await page.unroute("**/usp/v1/sessions/*/messages");

        // 7. Server 413 payload_too_large leaves message text and attachments in the composer
        await page.route("**/usp/v1/sessions/*/messages", async (route) => {
          await route.fulfill({
            status: 413,
            contentType: "application/problem+json",
            body: JSON.stringify({
              type: "https://unharness.dev/problems/payload_too_large",
              title: "Payload Too Large",
              status: 413,
              code: "payload_too_large",
              detail: "Request body exceeds server limit",
            }),
          });
        });

        await fileInput.setInputFiles({
          name: "keep-me.png",
          mimeType: "image/png",
          buffer: Buffer.from(TINY_PNG_BYTES),
        });
        await composerInput.fill("Do not lose this message");
        await sendButton.click();

        await page
          .locator('[data-testid="attachment-error"]')
          .waitFor({ state: "visible", timeout: 10000 });
        expect(await composerInput.inputValue()).toBe("Do not lose this message");
        expect(await page.locator('[data-testid="attachment-chip"]').count()).toBe(1);
        expect(
          await page
            .locator('[data-testid="attachment-chip"]')
            .first()
            .getAttribute("data-attachment-name"),
        ).toBe("keep-me.png");
        expect(await page.locator('[data-optimistic="true"]').count()).toBe(0);
        await page.unroute("**/usp/v1/sessions/*/messages");

        // 8. Offline send with attachment waits in outbox and delivers once when network returns
        let offline = true;
        const offlineDeliveredKeys: string[] = [];
        const offlineDeliveredNames: string[][] = [];

        await page.route("**/usp/v1/sessions/*/messages", async (route) => {
          if (offline) {
            await route.abort("internetdisconnected");
            return;
          }
          const body = route.request().postDataJSON() as {
            idempotency_key: string;
            attachments?: Array<{ name: string }>;
          };
          offlineDeliveredKeys.push(body.idempotency_key);
          offlineDeliveredNames.push((body.attachments ?? []).map((a) => a.name));
          await route.continue();
        });

        await page.evaluate(() => {
          window.dispatchEvent(new Event("offline"));
        });
        await sendButton.click();

        // Waiting optimistic bubble appears immediately with the attachment name
        await page
          .locator('[data-optimistic-status="waiting"]')
          .waitFor({ state: "visible", timeout: 10000 });
        expect(
          await page.locator('[data-testid="optimistic-attachments"]').textContent(),
        ).toContain("keep-me.png");
        expect(offlineDeliveredKeys).toHaveLength(0);

        // Network returns -> outbox flushes and delivers the message with attachment exactly once
        offline = false;
        await page.evaluate(() => {
          window.dispatchEvent(new Event("online"));
        });

        await page.waitForFunction(
          () =>
            document.querySelectorAll('[data-optimistic="true"]').length === 0 &&
            document.body.textContent?.includes("Received 1 attachment(s)"),
          { timeout: 15000 },
        );

        expect(offlineDeliveredKeys).toHaveLength(1);
        expect(offlineDeliveredNames).toEqual([["keep-me.png"]]);

        // Verify the user message appears only once in the thread
        const userBubbles = await page.evaluate(() => {
          return Array.from(document.querySelectorAll('[data-role="user"]')).filter((el) =>
            el.textContent?.includes("Do not lose this message"),
          ).length;
        });
        expect(userBubbles).toBe(1);

        page.off("request", onRequest);
      },
    );
  }, 45000);

  test("full-window drag-and-drop over the thread shows drop-target overlay, attaches files, and enforces max_attachment_bytes", async () => {
    await withScenario(
      browser,
      {
        serverOptions: {
          maxAttachmentBytes: 1024,
          stepDelayMs: 5,
        },
        viewport: { width: 1024, height: 700 },
      },
      async ({ page }) => {
        // Dragging a file over the thread viewport reveals the full-shell drop overlay
        await page.evaluate(() => {
          const thread = document.querySelector<HTMLElement>('[data-region="thread"]');
          if (!thread) throw new Error("Missing thread region");
          const dt = new DataTransfer();
          dt.items.add(new File(["hello"], "thread-drop.txt", { type: "text/plain" }));
          thread.dispatchEvent(
            new DragEvent("dragenter", { dataTransfer: dt, bubbles: true, cancelable: true }),
          );
        });

        await page
          .locator('[data-testid="shell-drop-overlay"]')
          .waitFor({ state: "visible", timeout: 10000 });

        // Dropping on the thread attaches the file to the composer and hides the overlay
        await page.evaluate(() => {
          const thread = document.querySelector<HTMLElement>('[data-region="thread"]');
          if (!thread) throw new Error("Missing thread region");
          const dt = new DataTransfer();
          dt.items.add(new File(["hello"], "thread-drop.txt", { type: "text/plain" }));
          thread.dispatchEvent(
            new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }),
          );
        });

        await page
          .locator('[data-testid="shell-drop-overlay"]')
          .waitFor({ state: "detached", timeout: 10000 });
        await page.waitForFunction(
          () => document.querySelectorAll('[data-testid="attachment-chip"]').length === 1,
          { timeout: 10000 },
        );
        expect(
          await page
            .locator('[data-testid="attachment-chip"]')
            .first()
            .getAttribute("data-attachment-name"),
        ).toBe("thread-drop.txt");

        // Dropping an oversized file over the thread refuses it with an error and does not attach
        await page.evaluate(() => {
          const thread = document.querySelector<HTMLElement>('[data-region="thread"]');
          if (!thread) throw new Error("Missing thread region");
          const dt = new DataTransfer();
          dt.items.add(
            new File([new Uint8Array(2048)], "oversized-drop.bin", {
              type: "application/octet-stream",
            }),
          );
          thread.dispatchEvent(
            new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }),
          );
        });

        await page
          .locator('[data-testid="attachment-error"]')
          .waitFor({ state: "visible", timeout: 10000 });
        const errorText = await page.locator('[data-testid="attachment-error"]').textContent();
        expect(errorText).toContain("oversized-drop.bin");
        expect(errorText).toContain("exceeds");
        expect(await page.locator('[data-testid="attachment-chip"]').count()).toBe(1);
      },
    );
  }, 45000);
});
