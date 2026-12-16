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

const PNG_1X1 = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  ),
  (c) => c.charCodeAt(0),
);

describe("E2E: inline rich artifact previews and full-screen viewer", () => {
  test("renders image/svg inline via blob <img>, previews diff, keeps html tap-to-open, and opens lightbox", async () => {
    await withScenario(
      browser,
      {
        viewport: { width: 1024, height: 800 },
        async beforeNavigate(server, page) {
          await page.addInitScript(() => {
            (window as unknown as { __svgScriptRan?: boolean }).__svgScriptRan = false;
          });
          const main = server.hub.getSession("main");
          if (!main) throw new Error("main session missing");

          // Active run: Esc on the lightbox must never stop it.
          main.appendDurable("run.started", { run_id: "run_inline_live", trigger: "user" });

          const png = await server.simulator.createArtifact(main, {
            artifact_id: "art_inline_png",
            kind: "image",
            title: "pixel.png",
            mime_type: "image/png",
            body: PNG_1X1,
          });
          const svg = await server.simulator.createArtifact(main, {
            artifact_id: "art_inline_svg",
            kind: "svg",
            title: "logo.svg",
            mime_type: "image/svg+xml",
            body: '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><script>window.__svgScriptRan = true;</script><rect width="40" height="40" fill="teal"/></svg>',
          });
          const diff = await server.simulator.createArtifact(main, {
            artifact_id: "art_inline_diff",
            kind: "diff",
            title: "change.diff",
            mime_type: "text/x-diff",
            body: "--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new\n",
            inline_preview: "--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new\n",
          });
          const html = await server.simulator.createArtifact(main, {
            artifact_id: "art_inline_html",
            kind: "html",
            title: "page.html",
            mime_type: "text/html",
            body: "<h1>Hi</h1><script>window.parent.__htmlScriptRan = true;</script>",
          });

          main.appendDurable("message.created", {
            message_id: "msg_inline_media",
            role: "assistant",
            origin: "user",
            parts: [
              { type: "text", text: "Here are the artifacts." },
              ...[png, svg, diff, html].map((a) => ({
                type: "artifact" as const,
                artifact_id: a.artifact_id,
              })),
            ],
          });
        },
      },
      async ({ page }) => {
        const msg = page.locator('[data-message-id="msg_inline_media"]');
        await msg.waitFor({ state: "visible", timeout: 15000 });

        const pngImg = msg.locator('img[data-inline-artifact-image="img"]');
        const svgImg = msg.locator('img[data-inline-artifact-svg="img"]');
        await pngImg.waitFor({ state: "visible", timeout: 15000 });
        await svgImg.waitFor({ state: "visible", timeout: 15000 });
        expect(await pngImg.getAttribute("src")).toStartWith("blob:");
        expect(await svgImg.getAttribute("src")).toStartWith("blob:");

        // Diff preview card with line colouring; html stays a chip.
        await msg
          .locator('[data-inline-artifact-preview="art_inline_diff"] [data-diff-line="add"]')
          .waitFor({ state: "visible" });
        const htmlChip = msg.locator('button[data-artifact-ref="art_inline_html"]');
        await htmlChip.waitFor({ state: "visible" });
        expect(await msg.locator("svg[data-inline-artifact-svg], iframe").count()).toBe(0);

        const audit = await page.evaluate(() => {
          const row = document.querySelector('[data-message-id="msg_inline_media"]');
          return {
            inlineSvgs: row?.querySelectorAll("svg:not([aria-hidden])").length ?? 0,
            iframes: row?.querySelectorAll("iframe").length ?? 0,
            scripts: row?.querySelectorAll("script").length ?? 0,
            svgRan: (window as unknown as { __svgScriptRan?: boolean }).__svgScriptRan,
            htmlRan: (window as unknown as { __htmlScriptRan?: boolean }).__htmlScriptRan,
          };
        });
        expect(audit.iframes).toBe(0);
        expect(audit.scripts).toBe(0);
        expect(audit.svgRan).toBe(false);
        expect(audit.htmlRan).toBeUndefined();

        // Tapping the image opens the lightbox; Tab traps focus inside; zoom toggles;
        // Esc closes without stopping the run and restores focus to the triggering button.
        await pngImg.click();
        const lightbox = page.locator('[data-testid="artifact-lightbox"]');
        await lightbox.waitFor({ state: "visible" });
        const media = lightbox.locator('img[data-lightbox-media="img"]');
        await media.waitFor({ state: "visible" });
        expect(await media.getAttribute("data-zoomed")).toBe("false");
        for (let i = 0; i < 4; i += 1) {
          await page.keyboard.press("Tab");
          expect(
            await page.evaluate(() =>
              Boolean(
                document
                  .querySelector('[data-testid="artifact-lightbox"]')
                  ?.contains(document.activeElement),
              ),
            ),
          ).toBe(true);
        }
        await page.locator('[data-testid="lightbox-zoom-toggle"]').click();
        expect(await media.getAttribute("data-zoomed")).toBe("true");
        expect(
          await page.locator('[data-testid="lightbox-download"]').getAttribute("href"),
        ).toStartWith("blob:");

        await page.keyboard.press("Escape");
        await lightbox.waitFor({ state: "detached" });
        expect(
          await page.evaluate(() => document.activeElement?.getAttribute("data-artifact-ref")),
        ).toBe("art_inline_png");
        expect(
          await page.locator('[data-testid="composer-action-button"]').getAttribute("data-action"),
        ).toBe("stop");

        // Non-media artifacts expand to a full-screen viewer, trap Tab focus, and restore focus on close.
        const diffExpandBtn = msg.locator(
          '[data-inline-artifact-preview="art_inline_diff"] button[aria-label="View full screen"]',
        );
        await diffExpandBtn.click();
        const viewer = page.locator('[data-testid="artifact-viewer"]');
        await viewer.waitFor({ state: "visible" });
        expect(await viewer.getAttribute("data-fullscreen")).toBe("true");
        for (let i = 0; i < 4; i += 1) {
          await page.keyboard.press("Tab");
          expect(
            await page.evaluate(() =>
              Boolean(
                document
                  .querySelector('[data-testid="artifact-viewer"]')
                  ?.contains(document.activeElement),
              ),
            ),
          ).toBe(true);
        }
        await page.locator('[data-testid="artifact-fullscreen-toggle"]').click();
        expect(await viewer.getAttribute("data-fullscreen")).toBe("false");
        await page.locator('[data-testid="artifact-fullscreen-toggle"]').click();
        expect(await viewer.getAttribute("data-fullscreen")).toBe("true");
        await page.locator('[data-testid="artifact-viewer-close"]').click();
        await viewer.waitFor({ state: "detached" });
        expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe(
          "View full screen",
        );
      },
    );
  }, 45000);
});
