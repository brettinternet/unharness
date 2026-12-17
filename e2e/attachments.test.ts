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

  test("round-trips sent images and files into user bubbles across reload and second device without refetching local bytes, and works with Artifacts index and Remove from thread", async () => {
    await withScenario(
      browser,
      {
        serverOptions: {
          maxAttachmentBytes: 64 * 1024,
          stepDelayMs: 5,
        },
        viewport: { width: 1024, height: 700 },
      },
      async ({ page, server }) => {
        const composerInput = page.locator("#composer-input");
        const sendButton = page.locator('[data-testid="composer-action-button"]');
        const fileInput = page.locator('[data-testid="attachment-file-input"]');

        const artifactFetchUrls: string[] = [];
        page.on("request", (req) => {
          if (req.method() === "GET" && req.url().includes("/usp/v1/artifacts/")) {
            artifactFetchUrls.push(req.url());
          }
        });

        // Attach an image, a binary PDF, and a text file
        await fileInput.setInputFiles([
          {
            name: "photo.png",
            mimeType: "image/png",
            buffer: Buffer.from(TINY_PNG_BYTES),
          },
          {
            name: "report.pdf",
            mimeType: "application/pdf",
            buffer: Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF\n"),
          },
          {
            name: "notes.txt",
            mimeType: "text/plain",
            buffer: Buffer.from("quarterly notes"),
          },
        ]);

        await composerInput.fill("Review these files");
        await sendButton.click();

        // Wait for echo reconciliation into a durable user bubble with thumbnail + file chips
        const userRow = page
          .locator('[data-row-kind="message"][data-role="user"]:not([data-optimistic="true"])')
          .filter({ hasText: "Review these files" });
        await userRow.waitFor({ state: "visible", timeout: 15000 });

        const thumbImg = userRow.locator('[data-user-attachment-thumbnail="true"] img');
        await thumbImg.waitFor({ state: "visible", timeout: 10000 });
        expect((await thumbImg.getAttribute("src"))?.startsWith("blob:")).toBe(true);

        const fileChips = userRow.locator('[data-testid="user-attachment-files"] button');
        expect(await fileChips.count()).toBe(2);
        const chipTexts = await fileChips.allTextContents();
        expect(chipTexts.some((t) => t.includes("report.pdf"))).toBe(true);
        expect(chipTexts.some((t) => t.includes("notes.txt"))).toBe(true);

        // Open image thumbnail in full-screen lightbox without refetching local bytes
        await userRow.locator('[data-user-attachment-thumbnail="true"]').click();
        const lightboxDialog = page.locator('[role="dialog"]');
        await lightboxDialog.waitFor({ state: "visible", timeout: 10000 });
        expect(
          (await lightboxDialog.locator("img").first().getAttribute("src"))?.startsWith("blob:"),
        ).toBe(true);
        await page.keyboard.press("Escape");
        await lightboxDialog.waitFor({ state: "detached", timeout: 10000 });

        // Open binary PDF chip in ArtifactViewer -> renders BinaryArtifactCard without refetching
        await fileChips.filter({ hasText: "report.pdf" }).click();
        await page
          .locator('[data-artifact-binary="true"]')
          .waitFor({ state: "visible", timeout: 10000 });
        expect(
          await page.locator('[data-artifact-binary="true"]').getAttribute("data-artifact-mime"),
        ).toBe("application/pdf");
        await page.keyboard.press("Escape");
        await page
          .locator('[data-artifact-binary="true"]')
          .waitFor({ state: "detached", timeout: 10000 });

        // Zero GET /artifacts/:id requests were made for locally sent bytes!
        expect(artifactFetchUrls).toEqual([]);

        // Artifacts index lists the sent attachments
        await page.locator('[data-testid="artifact-index-button"]').click();
        const indexSheet = page.locator('[data-testid="artifact-index"]');
        await indexSheet.waitFor({ state: "visible", timeout: 10000 });
        const indexText = await indexSheet.textContent();
        expect(indexText).toContain("photo.png");
        expect(indexText).toContain("report.pdf");
        expect(indexText).toContain("notes.txt");
        await page.keyboard.press("Escape");
        await indexSheet.waitFor({ state: "detached", timeout: 10000 });

        // Reload sender page -> thumbnail and file chips still render and open cleanly
        await page.reload({ waitUntil: "domcontentloaded" });
        const reloadedRow = page
          .locator('[data-row-kind="message"][data-role="user"]:not([data-optimistic="true"])')
          .filter({ hasText: "Review these files" });
        await reloadedRow
          .locator('[data-user-attachment-thumbnail="true"] img')
          .waitFor({ state: "visible", timeout: 15000 });
        expect(
          (
            await reloadedRow
              .locator('[data-user-attachment-thumbnail="true"] img')
              .getAttribute("src")
          )?.startsWith("blob:"),
        ).toBe(true);
        expect(
          await reloadedRow.locator('[data-testid="user-attachment-files"] button').count(),
        ).toBe(2);

        // Second device sees the same thumbnail (opens lightbox) and PDF chip (opens ArtifactViewer)
        const secondContext = await browser.newContext({
          viewport: { width: 1024, height: 700 },
        });
        try {
          const secondPage = await secondContext.newPage();
          const secondPairing = await server.mintPairingCode({
            scopes: ["read", "send", "approve"],
            baseUrl: server.url,
          });
          await secondPage.goto(secondPairing.url, { waitUntil: "domcontentloaded" });
          const secondRow = secondPage
            .locator('[data-row-kind="message"][data-role="user"]:not([data-optimistic="true"])')
            .filter({ hasText: "Review these files" });
          await secondRow
            .locator('[data-user-attachment-thumbnail="true"] img')
            .waitFor({ state: "visible", timeout: 15000 });
          expect(
            (
              await secondRow
                .locator('[data-user-attachment-thumbnail="true"] img')
                .getAttribute("src")
            )?.startsWith("blob:"),
          ).toBe(true);

          await secondRow
            .locator('[data-testid="user-attachment-files"] button')
            .filter({ hasText: "report.pdf" })
            .click();
          await secondPage
            .locator('[data-artifact-binary="true"]')
            .waitFor({ state: "visible", timeout: 10000 });
        } finally {
          await secondContext.close();
        }

        // Remove from thread removes the message and its attachment artifacts from thread & Artifacts index
        await reloadedRow.hover();
        await reloadedRow.locator('[data-testid="message-overflow-button"]').click();
        await page.locator('[role="menuitem"]', { hasText: "Remove from thread" }).click();
        await reloadedRow.waitFor({ state: "detached", timeout: 10000 });

        await page.reload({ waitUntil: "domcontentloaded" });
        await page.locator("#composer-input").waitFor({ state: "visible", timeout: 15000 });
        expect(
          await page
            .locator('[data-row-kind="message"][data-role="user"]')
            .filter({ hasText: "Review these files" })
            .count(),
        ).toBe(0);
        // Artifacts button should not list the removed attachments
        const artifactsBtnCount = await page
          .locator('[data-testid="artifact-index-button"]')
          .count();
        if (artifactsBtnCount > 0) {
          await page.locator('[data-testid="artifact-index-button"]').click();
          const afterRemoveText = await page
            .locator('[data-testid="artifact-index"]')
            .textContent();
          expect(afterRemoveText).not.toContain("photo.png");
          expect(afterRemoveText).not.toContain("report.pdf");
        }
      },
    );
  }, 60000);

  test("refuses unaccepted attachment types across picker, camera, paste, drop, and share target, recovers from server 415, and supports failed-send recovery with attachments", async () => {
    await withScenario(
      browser,
      {
        serverOptions: {
          maxAttachmentBytes: 64 * 1024,
          acceptedAttachmentTypes: ["image/png", "text/plain"],
          stepDelayMs: 5,
        },
        viewport: { width: 1024, height: 700 },
      },
      async ({ page, server }) => {
        const composerInput = page.locator("#composer-input");
        const sendButton = page.locator('[data-testid="composer-action-button"]');
        const fileInput = page.locator('[data-testid="attachment-file-input"]');
        const cameraInput = page.locator('[data-testid="attachment-camera-input"]');
        const errorBanner = page.locator('[data-testid="attachment-error"]');

        let messagePostCount = 0;
        page.on("request", (req) => {
          if (req.method() === "POST" && req.url().includes("/messages")) {
            messagePostCount += 1;
          }
        });

        // 1. Picker refuses unaccepted application/pdf
        await fileInput.setInputFiles({
          name: "picked.pdf",
          mimeType: "application/pdf",
          buffer: Buffer.from("%PDF-1.4\n"),
        });
        await errorBanner.waitFor({ state: "visible", timeout: 10000 });
        expect(await errorBanner.textContent()).toContain("picked.pdf");
        expect(await page.locator('[data-testid="attachment-chip"]').count()).toBe(0);

        // 2. Camera refuses unaccepted image/jpeg (only image/png is accepted)
        await cameraInput.setInputFiles({
          name: "camera.jpg",
          mimeType: "image/jpeg",
          buffer: Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
        });
        await page.waitForFunction(
          () =>
            document
              .querySelector('[data-testid="attachment-error"]')
              ?.textContent?.includes("camera.jpg"),
          { timeout: 10000 },
        );
        expect(await page.locator('[data-testid="attachment-chip"]').count()).toBe(0);

        // 3. Paste refuses unaccepted application/zip
        await page.evaluate(() => {
          const textarea = document.querySelector<HTMLTextAreaElement>("#composer-input");
          if (!textarea) throw new Error("Missing composer textarea");
          const dt = new DataTransfer();
          dt.items.add(new File(["PK\x03\x04"], "pasted.zip", { type: "application/zip" }));
          textarea.dispatchEvent(
            new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }),
          );
        });
        await page.waitForFunction(
          () =>
            document
              .querySelector('[data-testid="attachment-error"]')
              ?.textContent?.includes("pasted.zip"),
          { timeout: 10000 },
        );
        expect(await page.locator('[data-testid="attachment-chip"]').count()).toBe(0);

        // 4. Drag-and-drop refuses unaccepted application/pdf
        await page.evaluate(() => {
          const thread = document.querySelector<HTMLElement>('[data-region="thread"]');
          if (!thread) throw new Error("Missing thread region");
          const dt = new DataTransfer();
          dt.items.add(new File(["%PDF-1.4\n"], "dropped.pdf", { type: "application/pdf" }));
          thread.dispatchEvent(
            new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }),
          );
        });
        await page.waitForFunction(
          () =>
            document
              .querySelector('[data-testid="attachment-error"]')
              ?.textContent?.includes("dropped.pdf"),
          { timeout: 10000 },
        );
        expect(await page.locator('[data-testid="attachment-chip"]').count()).toBe(0);

        // 5. Web Share Target refuses unaccepted application/pdf before sending
        await page.evaluate(async () => {
          const cache = await caches.open("unharness-share-target-v1");
          await cache.put(
            "/__share-target/share-unaccepted/meta.json",
            new Response(
              JSON.stringify({
                title: "",
                text: "",
                url: "",
                files: [{ name: "shared.pdf", type: "application/pdf" }],
              }),
              { headers: { "Content-Type": "application/json" } },
            ),
          );
          await cache.put(
            "/__share-target/share-unaccepted/file/0",
            new Response("%PDF-1.4\n", { headers: { "Content-Type": "application/pdf" } }),
          );
        });
        await page.goto("about:blank");
        await page.goto(`${server.url}/#share=share-unaccepted`, {
          waitUntil: "domcontentloaded",
        });
        await page.waitForFunction(
          () =>
            document
              .querySelector('[data-testid="attachment-error"]')
              ?.textContent?.includes("shared.pdf"),
          { timeout: 15000 },
        );
        expect(await page.locator('[data-testid="attachment-chip"]').count()).toBe(0);
        expect(messagePostCount).toBe(0);

        // 6. Server 415 unsupported_media_type restores message and attachments to the composer
        await page.route("**/usp/v1/sessions/*/messages", async (route) => {
          await route.fulfill({
            status: 415,
            contentType: "application/problem+json",
            body: JSON.stringify({
              title: "Unsupported Media Type",
              status: 415,
              code: "unsupported_media_type",
              detail: "Server refused attachment MIME type",
            }),
          });
        });

        await fileInput.setInputFiles({
          name: "recover.png",
          mimeType: "image/png",
          buffer: Buffer.from(TINY_PNG_BYTES),
        });
        await composerInput.fill("Keep on 415");
        await sendButton.click();

        await page.waitForFunction(
          () =>
            document
              .querySelector('[data-testid="attachment-error"]')
              ?.textContent?.includes("Server refused attachment MIME type"),
          { timeout: 10000 },
        );
        expect(await composerInput.inputValue()).toBe("Keep on 415");
        expect(await page.locator('[data-testid="attachment-chip"]').count()).toBe(1);
        expect(await page.locator('[data-optimistic="true"]').count()).toBe(0);
        await page.unroute("**/usp/v1/sessions/*/messages");

        // 7. Failed-send recovery (Edit in composer + Retry with same idempotency_key) with attachments
        const seenKeys: string[] = [];
        let failOnce = true;
        await page.route("**/usp/v1/sessions/*/messages", async (route) => {
          const body = route.request().postDataJSON() as { idempotency_key: string };
          seenKeys.push(body.idempotency_key);
          if (failOnce) {
            await route.fulfill({
              status: 400,
              contentType: "application/problem+json",
              body: JSON.stringify({
                title: "Invalid Request",
                status: 400,
                code: "invalid_request",
                detail: "Transient validation failure",
              }),
            });
            return;
          }
          await route.continue();
        });

        await sendButton.click();
        await page
          .locator('[data-optimistic-status="failed"]')
          .waitFor({ state: "visible", timeout: 10000 });
        expect(
          await page.locator('[data-optimistic-thumbnail="true"]').getAttribute("src"),
        ).toMatch(/^blob:/);

        // Edit in composer restores text and attachment
        await page.locator('[data-testid="optimistic-edit"]').click();
        await page.waitForFunction(
          () =>
            (document.querySelector<HTMLTextAreaElement>("#composer-input")?.value ?? "") ===
              "Keep on 415" &&
            document.querySelectorAll('[data-testid="attachment-chip"]').length === 1,
          { timeout: 10000 },
        );

        // Send again (fails with 400), then Retry succeeds with the same idempotency_key
        seenKeys.length = 0;
        await sendButton.click();
        await page
          .locator('[data-optimistic-status="failed"]')
          .waitFor({ state: "visible", timeout: 10000 });
        failOnce = false;
        await page.locator('[data-testid="optimistic-retry"]').click();

        const deliveredRow = page
          .locator('[data-row-kind="message"][data-role="user"]:not([data-optimistic="true"])')
          .filter({ hasText: "Keep on 415" });
        await deliveredRow
          .locator('[data-user-attachment-thumbnail="true"] img')
          .waitFor({ state: "visible", timeout: 15000 });
        expect(seenKeys).toHaveLength(2);
        expect(seenKeys[0]).toBe(seenKeys[1]);
        await page.unroute("**/usp/v1/sessions/*/messages");
      },
    );
  }, 60000);
});
