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

        // Opening the desktop side drawer must never scroll app-shell horizontally or pull
        // the main thread off the left edge while focusing the pre-transition drawer.
        const initialThreadLeft = await page.evaluate(() => {
          const thread = document.querySelector<HTMLElement>('[data-region="thread"]');
          return thread ? thread.getBoundingClientRect().left : -1;
        });
        expect(initialThreadLeft).toBeGreaterThanOrEqual(0);

        const drawerMotionPromise = page.evaluate(() => {
          return new Promise<{ maxScrollLeft: number; minThreadLeft: number }>((resolve) => {
            const shell = document.querySelector<HTMLElement>('[data-region="app-shell"]');
            const thread = document.querySelector<HTMLElement>('[data-region="thread"]');
            let maxScrollLeft = 0;
            let minThreadLeft = Number.POSITIVE_INFINITY;
            const start = performance.now();
            const sample = () => {
              if (shell) {
                maxScrollLeft = Math.max(maxScrollLeft, shell.scrollLeft);
              }
              if (thread) {
                minThreadLeft = Math.min(minThreadLeft, thread.getBoundingClientRect().left);
              }
              if (performance.now() - start < 260) {
                requestAnimationFrame(sample);
              } else {
                resolve({ maxScrollLeft, minThreadLeft });
              }
            };
            requestAnimationFrame(sample);
          });
        });

        await htmlChip.click();
        await viewer.waitFor({ state: "visible" });
        expect(await viewer.getAttribute("data-fullscreen")).toBe("false");
        const drawerMotion = await drawerMotionPromise;
        expect(drawerMotion.maxScrollLeft).toBe(0);
        expect(drawerMotion.minThreadLeft).toBeGreaterThanOrEqual(initialThreadLeft - 1);
        await page.locator('[data-testid="artifact-viewer-close"]').click();
        await viewer.waitFor({ state: "detached" });
      },
    );
  }, 45000);

  test("supports JSON tree, sortable CSV table, multi-file word diff, lightbox gallery & pinch-pan, session artifact index, and Web Share Target", async () => {
    await withScenario(
      browser,
      {
        viewport: { width: 1024, height: 800 },
        async beforeNavigate(server) {
          const main = server.hub.getSession("main");
          if (!main) throw new Error("main session missing");

          const jsonArt = await server.simulator.createArtifact(main, {
            artifact_id: "art_rich_json",
            kind: "json",
            title: "config.json",
            mime_type: "application/json",
            body: JSON.stringify({
              service: "unharness",
              nodes: [
                { id: 1, name: "alpha" },
                { id: 2, name: "beta" },
              ],
            }),
            inline_preview: '{"service":"unharness"}',
          });
          const csvArt = await server.simulator.createArtifact(main, {
            artifact_id: "art_rich_csv",
            kind: "text",
            title: "metrics.csv",
            mime_type: "text/csv",
            body: "Host,LatencyMs\nzeta,120\nalpha,18\nbeta,45\n",
            inline_preview: "Host,LatencyMs\nzeta,120",
          });
          const diffArt = await server.simulator.createArtifact(main, {
            artifact_id: "art_rich_diff",
            kind: "diff",
            title: "multi.diff",
            mime_type: "text/x-diff",
            body: [
              "diff --git a/src/one.ts b/src/one.ts",
              "--- a/src/one.ts",
              "+++ b/src/one.ts",
              "@@ -1,2 +1,2 @@",
              "-const mode = 'old';",
              "+const mode = 'new';",
              " export { mode };",
              "diff --git a/src/two.ts b/src/two.ts",
              "--- a/src/two.ts",
              "+++ b/src/two.ts",
              "@@ -5,1 +5,2 @@",
              " export const keep = 1;",
              "+export const extra = 2;",
            ].join("\n"),
            inline_preview: "diff --git a/src/one.ts b/src/one.ts",
          });
          const img1 = await server.simulator.createArtifact(main, {
            artifact_id: "art_gal_1",
            kind: "image",
            title: "first.png",
            mime_type: "image/png",
            body: PNG_1X1,
          });
          const img2 = await server.simulator.createArtifact(main, {
            artifact_id: "art_gal_2",
            kind: "svg",
            title: "second.svg",
            mime_type: "image/svg+xml",
            body: '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" fill="royalblue"/></svg>',
          });
          const draftArt = await server.simulator.createArtifact(main, {
            artifact_id: "art_rich_draft",
            kind: "draft",
            title: "Status update",
            mime_type: "text/plain",
            body: "All systems green.",
            inline_preview: "All systems green.",
            draft: { channel: "email", to: "team@example.test", subject: "Status" },
          });

          main.appendDurable("message.created", {
            message_id: "msg_rich_all",
            role: "assistant",
            origin: "user",
            parts: [
              { type: "text", text: "Rich artifacts ready." },
              ...[jsonArt, csvArt, diffArt, img1, img2, draftArt].map((a) => ({
                type: "artifact" as const,
                artifact_id: a.artifact_id,
              })),
            ],
          });
        },
      },
      async ({ page, server }) => {
        const msg = page.locator('[data-message-id="msg_rich_all"]');
        await msg.waitFor({ state: "visible", timeout: 15000 });

        // 1. Collapsible JSON tree with node counts and Raw toggle
        await msg.locator('button[data-artifact-ref="art_rich_json"]').click();
        const viewer = page.locator('[data-testid="artifact-viewer"]');
        await viewer.waitFor({ state: "visible" });
        await viewer.locator('[data-testid="json-tree"]').waitFor({ state: "visible" });
        expect(await viewer.locator('[data-json-count="$"]').textContent()).toContain("2 keys");
        await viewer.locator('[data-json-toggle="$"]').click();
        expect(
          await viewer.locator('[data-json-node="$"]').getAttribute("data-json-expanded"),
        ).toBe("false");
        await viewer.locator('[data-testid="json-mode-raw"]').click();
        await viewer.locator('[data-testid="json-raw"]').waitFor({ state: "visible" });
        await viewer.locator('[data-testid="artifact-viewer-close"]').click();
        await viewer.waitFor({ state: "detached" });

        // 2. Sortable CSV table for text/csv artifact
        await msg.locator('button[data-artifact-ref="art_rich_csv"]').click();
        await viewer.locator('[data-artifact-csv-table="true"]').waitFor({ state: "visible" });
        await viewer.locator('[data-csv-sort-col="1"]').click();
        const firstRowAsc = await viewer
          .locator('[data-artifact-csv-table="true"] tbody tr')
          .first()
          .textContent();
        expect(firstRowAsc).toContain("alpha");
        await viewer.locator('[data-csv-sort-col="1"]').click();
        const firstRowDesc = await viewer
          .locator('[data-artifact-csv-table="true"] tbody tr')
          .first()
          .textContent();
        expect(firstRowDesc).toContain("zeta");
        await viewer.locator('[data-testid="artifact-viewer-close"]').click();
        await viewer.waitFor({ state: "detached" });

        // 3. Multi-file diff with line numbers, intra-line word highlights, file jump nav,
        //    per-file Viewed folding persisted by diff hash, Auto/Unified/Split layout, and j/k/v nav
        await msg.locator('button[data-artifact-ref="art_rich_diff"]').click();
        await viewer.locator('[data-testid="diff-file-nav"]').waitFor({ state: "visible" });
        expect(await viewer.locator("[data-diff-file-jump]").count()).toBe(2);
        expect(await viewer.locator('[data-diff-old-line="1"]').count()).toBeGreaterThan(0);
        expect(await viewer.locator('[data-diff-word-change="true"]').count()).toBeGreaterThan(0);
        expect(await viewer.locator('[data-testid="diff-viewed-summary"]').textContent()).toBe(
          "0/2 viewed",
        );

        // j/k/v keyboard navigation inside ArtifactViewer
        await page.keyboard.press("j");
        expect(
          await viewer
            .locator('section[data-diff-file-index="0"]')
            .getAttribute("data-diff-file-active"),
        ).toBe("true");
        await page.keyboard.press("v");
        expect(await viewer.locator('[data-testid="diff-viewed-summary"]').textContent()).toBe(
          "1/2 viewed",
        );
        expect(
          await viewer
            .locator('section[data-diff-file-index="0"]')
            .getAttribute("data-diff-file-folded"),
        ).toBe("true");
        await page.keyboard.press("j");
        expect(
          await viewer
            .locator('section[data-diff-file-index="1"]')
            .getAttribute("data-diff-file-active"),
        ).toBe("true");
        await page.keyboard.press("k");
        expect(
          await viewer
            .locator('section[data-diff-file-index="0"]')
            .getAttribute("data-diff-file-active"),
        ).toBe("true");

        // Auto / Unified / Split layout switching on wide screen (fullscreen)
        await viewer.locator('[data-testid="artifact-fullscreen-toggle"]').click();
        await viewer
          .locator('[data-artifact-diff="true"][data-diff-layout="split"]')
          .waitFor({ state: "visible" });
        expect(await viewer.locator('[data-diff-split-row="true"]').count()).toBeGreaterThan(0);
        await viewer.locator('[data-diff-layout-option="unified"]').click();
        expect(
          await viewer.locator('[data-artifact-diff="true"]').getAttribute("data-diff-layout"),
        ).toBe("unified");
        await viewer.locator('[data-diff-layout-option="split"]').click();
        expect(
          await viewer.locator('[data-artifact-diff="true"]').getAttribute("data-diff-layout"),
        ).toBe("split");
        await viewer.locator('[data-diff-layout-option="auto"]').click();
        await viewer.locator('[data-diff-file-jump="1"]').click();
        await viewer.locator('[data-testid="artifact-viewer-close"]').click();
        await viewer.waitFor({ state: "detached" });

        // Reopen diff artifact -> Viewed folding state persists by diff hash
        await msg.locator('button[data-artifact-ref="art_rich_diff"]').click();
        await viewer.locator('[data-testid="diff-viewed-summary"]').waitFor({ state: "visible" });
        expect(await viewer.locator('[data-testid="diff-viewed-summary"]').textContent()).toBe(
          "1/2 viewed",
        );
        expect(
          await viewer
            .locator('section[data-diff-file-index="0"]')
            .getAttribute("data-diff-file-folded"),
        ).toBe("true");
        await viewer.locator('[data-testid="diff-file-viewed-0"]').uncheck();
        expect(await viewer.locator('[data-testid="diff-viewed-summary"]').textContent()).toBe(
          "0/2 viewed",
        );
        await viewer.locator('[data-testid="artifact-viewer-close"]').click();
        await viewer.waitFor({ state: "detached" });

        // 4. Multi-media lightbox prev/next stepping + touch pinch-to-zoom & drag pan
        const firstImg = msg.locator('button[data-artifact-ref="art_gal_1"]');
        await firstImg.waitFor({ state: "visible", timeout: 15000 });
        await firstImg.click();
        const lightbox = page.locator('[data-testid="artifact-lightbox"]');
        await lightbox.waitFor({ state: "visible" });
        expect(await lightbox.locator('[data-testid="lightbox-counter"]').textContent()).toBe(
          "1 / 2",
        );
        await lightbox.locator('[data-testid="lightbox-next"]').click();
        expect(await lightbox.locator('[data-testid="lightbox-counter"]').textContent()).toBe(
          "2 / 2",
        );
        expect(await lightbox.getAttribute("data-artifact-viewer")).toBe("art_gal_2");
        await page.keyboard.press("ArrowLeft");
        expect(await lightbox.locator('[data-testid="lightbox-counter"]').textContent()).toBe(
          "1 / 2",
        );
        const media = lightbox.locator('img[data-lightbox-media="img"]');
        await media.waitFor({ state: "visible" });

        // Simulate 2-finger touch pinch-to-zoom, wait for frame, then 1-finger drag pan.
        await page.evaluate(() => {
          const stage = document.querySelector('[data-testid="lightbox-stage"]');
          if (!stage) throw new Error("lightbox-stage missing");
          const mkTouch = (id: number, x: number, y: number) =>
            new Touch({ identifier: id, target: stage, clientX: x, clientY: y });
          const startTouches = [mkTouch(1, 460, 400), mkTouch(2, 560, 400)];
          stage.dispatchEvent(
            new TouchEvent("touchstart", {
              bubbles: true,
              cancelable: true,
              touches: startTouches,
              targetTouches: startTouches,
              changedTouches: startTouches,
            }),
          );
          const moveTouches = [mkTouch(1, 410, 400), mkTouch(2, 610, 400)];
          stage.dispatchEvent(
            new TouchEvent("touchmove", {
              bubbles: true,
              cancelable: true,
              touches: moveTouches,
              targetTouches: moveTouches,
              changedTouches: moveTouches,
            }),
          );
          stage.dispatchEvent(
            new TouchEvent("touchend", {
              bubbles: true,
              cancelable: true,
              touches: [],
              targetTouches: [],
              changedTouches: moveTouches,
            }),
          );
        });

        await page.waitForFunction(
          () =>
            document
              .querySelector('img[data-lightbox-media="img"]')
              ?.getAttribute("data-zoomed") === "true",
          { timeout: 3000 },
        );

        await page.evaluate(() => {
          const stage = document.querySelector('[data-testid="lightbox-stage"]');
          if (!stage) throw new Error("lightbox-stage missing");
          const mkTouch = (id: number, x: number, y: number) =>
            new Touch({ identifier: id, target: stage, clientX: x, clientY: y });
          const panStart = [mkTouch(3, 500, 400)];
          stage.dispatchEvent(
            new TouchEvent("touchstart", {
              bubbles: true,
              cancelable: true,
              touches: panStart,
              targetTouches: panStart,
              changedTouches: panStart,
            }),
          );
          const panMove = [mkTouch(3, 540, 430)];
          stage.dispatchEvent(
            new TouchEvent("touchmove", {
              bubbles: true,
              cancelable: true,
              touches: panMove,
              targetTouches: panMove,
              changedTouches: panMove,
            }),
          );
          stage.dispatchEvent(
            new TouchEvent("touchend", {
              bubbles: true,
              cancelable: true,
              touches: [],
              targetTouches: [],
              changedTouches: panMove,
            }),
          );
        });

        expect(await media.getAttribute("data-zoomed")).toBe("true");
        expect(Number(await media.getAttribute("data-zoom-scale"))).toBeGreaterThan(1.5);
        expect(Math.abs(Number(await media.getAttribute("data-pan-x")))).toBeGreaterThan(10);
        await page.keyboard.press("Escape");
        await lightbox.waitFor({ state: "detached" });

        // 5. Compact session artifact index: open from header, filter, jump to row, and open draft
        const indexBtn = page.locator('[data-testid="artifact-index-button"]');
        await indexBtn.click();
        const indexSheet = page.locator('[data-testid="artifact-index"]');
        await indexSheet.waitFor({ state: "visible" });
        const desktopModalTop = await indexSheet
          .locator(".detent-sheet-panel")
          .evaluate((el) => el.getBoundingClientRect().top);
        expect(desktopModalTop).toBeGreaterThanOrEqual(60);
        expect(await indexSheet.locator('[data-testid="artifact-index-row"]').count()).toBe(6);
        await indexSheet.locator('[data-testid="artifact-index-filter"]').fill("Status");
        expect(await indexSheet.locator('[data-testid="artifact-index-row"]').count()).toBe(1);
        await indexSheet.locator('[data-testid="artifact-index-open"]').click();
        await indexSheet.waitFor({ state: "detached" });
        await viewer.waitFor({ state: "visible" });
        expect(await viewer.getAttribute("data-artifact-viewer")).toBe("art_rich_draft");
        await viewer.locator('[data-testid="artifact-viewer-close"]').click();
        await viewer.waitFor({ state: "detached" });

        // 6. Web Share Target manifest declaration + composer routing
        const manifest = await page.evaluate(async () => {
          const res = await fetch("/manifest.webmanifest");
          return res.json();
        });
        expect(manifest.share_target?.action).toBe("/share-target");
        expect(manifest.share_target?.method).toBe("POST");

        await page.goto(
          `${server.url}/share-target?title=Shared+Doc&text=Check+this&url=https%3A%2F%2Fexample.test%2Fdoc`,
          { waitUntil: "domcontentloaded" },
        );
        const composer = page.locator("#composer-input");
        await composer.waitFor({ state: "visible", timeout: 15000 });
        await page.waitForFunction(
          () =>
            (
              document.getElementById("composer-input") as HTMLTextAreaElement | null
            )?.value.includes("https://example.test/doc") ?? false,
        );
        expect(await composer.inputValue()).toBe(
          "Shared Doc\nCheck this\nhttps://example.test/doc",
        );
        expect(new URL(page.url()).pathname).toBe("/");
      },
    );
  }, 45000);

  test("aligns desktop drawer header border and enforces mobile sheet overflow, touch isolation, and >=16px inputs", async () => {
    await withScenario(
      browser,
      {
        viewport: { width: 1280, height: 800 },
        async beforeNavigate(server) {
          const main = server.hub.getSession("main");
          if (!main) throw new Error("main session missing");

          // Populate enough thread messages to make the background thread scrollable.
          for (let i = 1; i <= 18; i += 1) {
            main.appendDurable("message.created", {
              message_id: `msg_scroll_${i}`,
              role: i % 2 === 0 ? "assistant" : "user",
              origin: "user",
              parts: [
                {
                  type: "text",
                  text: `Thread message ${i}: `.concat("lorem ipsum dolor sit amet ".repeat(6)),
                },
              ],
            });
          }

          const jsonArt = await server.simulator.createArtifact(main, {
            artifact_id: "art_mobile_json",
            kind: "json",
            title: "very-long-configuration-snapshot-for-mobile-sheet-overflow-check.json",
            mime_type: "application/json",
            body: JSON.stringify(
              {
                service: "unharness",
                nested: {
                  long_key_that_must_not_expand_mobile_sheet_beyond_viewport:
                    "https://example.test/very/long/path/that/could/otherwise/push/viewport/width",
                  items: [1, 2, 3, 4, 5],
                },
              },
              null,
              2,
            ),
            inline_preview: '{"service":"unharness"}',
          });

          main.appendDurable("message.created", {
            message_id: "msg_mobile_json",
            role: "assistant",
            origin: "user",
            parts: [
              { type: "text", text: "JSON artifact ready." },
              { type: "artifact", artifact_id: jsonArt.artifact_id },
            ],
          });
        },
      },
      async ({ page }) => {
        const msg = page.locator('[data-message-id="msg_mobile_json"]');
        await msg.waitFor({ state: "visible", timeout: 15000 });

        // 1. Desktop (1280x800): sidebar, main chat, and right ArtifactViewer drawer headers align at 48px (0px offset).
        const sidebar = page.locator('[data-region="session-sidebar"]');
        if (!(await sidebar.isVisible())) {
          await page.locator('[data-testid="nav-drawer-button"]').click();
          await sidebar.waitFor({ state: "visible", timeout: 5000 });
        }

        await msg.locator('button[data-artifact-ref="art_mobile_json"]').click();
        const viewer = page.locator('[data-testid="artifact-viewer"]');
        await viewer.waitFor({ state: "visible", timeout: 5000 });
        await page.waitForFunction(() => {
          const el = document.querySelector<HTMLElement>('[data-testid="artifact-viewer"]');
          return (
            el?.getAttribute("data-state") === "open" &&
            Number.parseFloat(getComputedStyle(el).marginRight) === 0
          );
        });
        const drawerMotion = await page.evaluate(() => {
          const el = document.querySelector<HTMLElement>('[data-testid="artifact-viewer"]');
          if (!el) return null;
          const style = getComputedStyle(el);
          return {
            transitionProperty: style.transitionProperty,
            transitionDuration: style.transitionDuration,
            marginRight: style.marginRight,
            boxShadow: style.boxShadow,
            borderLeftWidth: style.borderLeftWidth,
          };
        });
        expect(drawerMotion?.transitionProperty).toContain("margin-right");
        expect(drawerMotion?.transitionDuration).not.toBe("0s");
        expect(drawerMotion?.marginRight).toBe("0px");
        expect(drawerMotion?.borderLeftWidth).toBe("1px");
        // Tailwind v4's `md:shadow-none` zeroes all shadow layers rather than emitting literal `none`.
        const shadowLayers = (drawerMotion?.boxShadow ?? "")
          .split(/,(?=\s*(?:rgba?|none))/)
          .map((layer) => layer.trim());
        expect(
          shadowLayers.every(
            (layer) => layer === "none" || layer === "rgba(0, 0, 0, 0) 0px 0px 0px 0px",
          ),
        ).toBe(true);

        const headerRects = await page.evaluate(() => {
          const sidebarHeader = document.querySelector<HTMLElement>(
            '[data-region="session-sidebar"] > div:first-child',
          );
          const mainHeader = document.querySelector<HTMLElement>("header");
          const viewerHeader = document.querySelector<HTMLElement>(
            '[data-testid="artifact-viewer"] header',
          );
          if (!sidebarHeader || !mainHeader || !viewerHeader) return null;
          const s = sidebarHeader.getBoundingClientRect();
          const m = mainHeader.getBoundingClientRect();
          const v = viewerHeader.getBoundingClientRect();
          return {
            sidebarHeight: s.height,
            sidebarBottom: s.bottom,
            mainHeight: m.height,
            mainBottom: m.bottom,
            viewerHeight: v.height,
            viewerBottom: v.bottom,
          };
        });
        expect(headerRects).not.toBeNull();
        expect(headerRects?.sidebarHeight).toBe(48);
        expect(headerRects?.mainHeight).toBe(48);
        expect(headerRects?.viewerHeight).toBe(48);
        expect(headerRects?.sidebarBottom).toBe(headerRects?.mainBottom);
        expect(headerRects?.viewerBottom).toBe(headerRects?.mainBottom);

        await viewer.locator('[data-testid="artifact-viewer-close"]').click();
        await viewer.waitFor({ state: "detached" });

        // 2. Mobile (390x844) with coarse pointer: ArtifactIndexSheet filter is >= 16px, skips autofocus, no X overflow.
        await page.setViewportSize({ width: 390, height: 844 });
        await page.evaluate(() => {
          const origMatchMedia = window.matchMedia.bind(window);
          window.matchMedia = ((query: string) => {
            if (query === "(pointer: coarse)") {
              return {
                matches: true,
                media: query,
                onchange: null,
                addEventListener() {},
                removeEventListener() {},
                addListener() {},
                removeListener() {},
                dispatchEvent() {
                  return false;
                },
              } as MediaQueryList;
            }
            return origMatchMedia(query);
          }) as typeof window.matchMedia;
        });

        await page.locator('[data-testid="artifact-index-button"]').click();
        const indexSheet = page.locator('[data-testid="artifact-index"]');
        await indexSheet.waitFor({ state: "visible", timeout: 5000 });

        const indexMetrics = await page.evaluate(() => {
          const filter = document.querySelector<HTMLInputElement>(
            '[data-testid="artifact-index-filter"]',
          );
          const backdrop = document.querySelector<HTMLElement>(
            '[data-testid="artifact-index-backdrop"]',
          );
          const panel = document.querySelector<HTMLElement>('[data-testid="artifact-index"] > div');
          if (!filter || !backdrop || !panel) return null;
          const filterStyle = getComputedStyle(filter);
          const backdropStyle = getComputedStyle(backdrop);
          const panelRect = panel.getBoundingClientRect();
          const touchEvent = new TouchEvent("touchmove", {
            bubbles: true,
            cancelable: true,
            touches: [new Touch({ identifier: 1, target: backdrop, clientX: 100, clientY: 120 })],
          });
          backdrop.dispatchEvent(touchEvent);
          return {
            fontSizePx: Number.parseFloat(filterStyle.fontSize),
            filterFocused: document.activeElement === filter,
            backdropTouchAction: backdropStyle.touchAction,
            backdropOverscroll: backdropStyle.overscrollBehavior,
            backdropMoveCanceled: touchEvent.defaultPrevented,
            docScrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
            panelRight: panelRect.right,
          };
        });
        expect(indexMetrics).not.toBeNull();
        expect(indexMetrics?.fontSizePx ?? 0).toBeGreaterThanOrEqual(16);
        expect(indexMetrics?.filterFocused).toBe(false);
        expect(indexMetrics?.backdropTouchAction).toBe("none");
        expect(indexMetrics?.backdropOverscroll).toBe("none");
        expect(indexMetrics?.backdropMoveCanceled).toBe(true);
        expect(indexMetrics?.docScrollWidth).toBeLessThanOrEqual(indexMetrics?.innerWidth ?? 0);
        expect(indexMetrics?.panelRight).toBeLessThanOrEqual(indexMetrics?.innerWidth ?? 0);

        // Mobile ArtifactIndexSheet animates open via GPU transform only (no height transition)
        // to a stable default detent (~58% viewport), expands to ~90% via its top drag handle,
        // and never shrinks to content height when filtering to 0 rows.
        await page.waitForFunction(
          () =>
            document.querySelector('[data-testid="artifact-index"]')?.getAttribute("data-state") ===
            "open",
          { timeout: 3000 },
        );
        const readVisibleSheetHeight = () =>
          page.evaluate(() => {
            const overlay = document.querySelector<HTMLElement>('[data-testid="artifact-index"]');
            const panel = overlay?.querySelector<HTMLElement>(".detent-sheet-panel");
            if (!overlay || !panel) return 0;
            return overlay.getBoundingClientRect().bottom - panel.getBoundingClientRect().top;
          });
        const panelMotion = await page.evaluate(() => {
          const panel = document.querySelector<HTMLElement>(
            '[data-testid="artifact-index"] .detent-sheet-panel',
          );
          if (!panel) return null;
          const style = getComputedStyle(panel);
          return {
            transitionProperty: style.transitionProperty,
            overflow: style.overflow,
          };
        });
        expect(panelMotion?.transitionProperty).toBe("transform");
        expect(panelMotion?.overflow).toBe("clip");

        await page.waitForFunction(
          () => {
            const overlay = document.querySelector<HTMLElement>('[data-testid="artifact-index"]');
            const panel = overlay?.querySelector<HTMLElement>(".detent-sheet-panel");
            if (!overlay || !panel) return false;
            const visible =
              overlay.getBoundingClientRect().bottom - panel.getBoundingClientRect().top;
            return Math.abs(visible - window.innerHeight * 0.58) < 4;
          },
          { timeout: 3000 },
        );
        const initialHeight = await readVisibleSheetHeight();
        expect(initialHeight).toBeGreaterThan(450);
        expect(initialHeight).toBeLessThan(530);
        expect(await indexSheet.getAttribute("data-sheet-detent")).toBe("default");

        // Tapping the top drag handle expands to ~90% and tapping again collapses to ~58%.
        const handleBtn = indexSheet.locator('[data-testid="artifact-index-handle"]');
        await handleBtn.click();
        expect(await indexSheet.getAttribute("data-sheet-detent")).toBe("expanded");
        await page.waitForFunction(
          () => {
            const overlay = document.querySelector<HTMLElement>('[data-testid="artifact-index"]');
            const panel = overlay?.querySelector<HTMLElement>(".detent-sheet-panel");
            if (!overlay || !panel) return false;
            return overlay.getBoundingClientRect().bottom - panel.getBoundingClientRect().top > 700;
          },
          { timeout: 3000 },
        );
        await handleBtn.click();
        expect(await indexSheet.getAttribute("data-sheet-detent")).toBe("default");
        await page.waitForFunction(
          () => {
            const overlay = document.querySelector<HTMLElement>('[data-testid="artifact-index"]');
            const panel = overlay?.querySelector<HTMLElement>(".detent-sheet-panel");
            if (!overlay || !panel) return false;
            return overlay.getBoundingClientRect().bottom - panel.getBoundingClientRect().top < 540;
          },
          { timeout: 3000 },
        );

        // Focusing/filtering on coarse pointer auto-expands; simulate iOS soft keyboard shrinking
        // visualViewport height with and without offsetTop pan so the expanded sheet top never
        // jumps vertically and extends behind the keyboard with no gap.
        const filterInput = indexSheet.locator('[data-testid="artifact-index-filter"]');
        await filterInput.focus();
        expect(await indexSheet.getAttribute("data-sheet-detent")).toBe("expanded");
        await page.waitForFunction(
          () => {
            const panel = document.querySelector<HTMLElement>(
              '[data-testid="artifact-index"] .detent-sheet-panel',
            );
            if (!panel) return false;
            return Math.abs(panel.getBoundingClientRect().top - window.innerHeight * 0.1) < 4;
          },
          { timeout: 3000 },
        );
        const expandedTopBeforeKeyboard = await page.evaluate(() => {
          const panel = document.querySelector<HTMLElement>(
            '[data-testid="artifact-index"] .detent-sheet-panel',
          );
          return panel ? panel.getBoundingClientRect().top : -1;
        });
        await page.evaluate(() => {
          document.documentElement.style.setProperty("--app-viewport-height", "440px");
          document.documentElement.style.setProperty("--app-viewport-offset-top", "0px");
          document.documentElement.dataset.keyboardOpen = "true";
        });
        const expandedTopWithKeyboard = await page.evaluate(() => {
          const panel = document.querySelector<HTMLElement>(
            '[data-testid="artifact-index"] .detent-sheet-panel',
          );
          return panel ? panel.getBoundingClientRect().top : -1;
        });
        expect(expandedTopWithKeyboard).toBeCloseTo(expandedTopBeforeKeyboard, 0);

        await page.evaluate(() => {
          document.documentElement.style.setProperty("--app-viewport-height", "440px");
          document.documentElement.style.setProperty("--app-viewport-offset-top", "200px");
          document.documentElement.dataset.keyboardOpen = "true";
        });
        await page.waitForFunction(
          () => {
            const panel = document.querySelector<HTMLElement>(
              '[data-testid="artifact-index"] .detent-sheet-panel',
            );
            const filter = document.querySelector<HTMLElement>(
              '[data-testid="artifact-index-filter"]',
            );
            if (!panel || !filter) return false;
            const p = panel.getBoundingClientRect();
            const f = filter.getBoundingClientRect();
            return p.top >= 200 && f.top >= 200 && f.bottom <= 640;
          },
          { timeout: 3000 },
        );
        const keyboardBounds = await page.evaluate(() => {
          const overlay = document.querySelector<HTMLElement>('[data-testid="artifact-index"]');
          const panel = overlay?.querySelector<HTMLElement>(".detent-sheet-panel");
          const handle = document.querySelector<HTMLElement>(
            '[data-testid="artifact-index-handle"]',
          );
          const filter = document.querySelector<HTMLElement>(
            '[data-testid="artifact-index-filter"]',
          );
          if (!overlay || !panel || !handle || !filter) return null;
          return {
            overlayTop: overlay.getBoundingClientRect().top,
            overlayBottom: overlay.getBoundingClientRect().bottom,
            panelTop: panel.getBoundingClientRect().top,
            panelBottom: panel.getBoundingClientRect().bottom,
            handleTop: handle.getBoundingClientRect().top,
            filterTop: filter.getBoundingClientRect().top,
            filterBottom: filter.getBoundingClientRect().bottom,
            innerHeight: window.innerHeight,
          };
        });
        expect(keyboardBounds).not.toBeNull();
        expect(keyboardBounds?.overlayTop).toBeCloseTo(200, 0);
        expect(keyboardBounds?.overlayBottom).toBeCloseTo(keyboardBounds?.innerHeight ?? 844, 0);
        expect(keyboardBounds?.panelTop ?? 0).toBeGreaterThanOrEqual(200);
        expect(keyboardBounds?.panelBottom ?? 0).toBeGreaterThanOrEqual(640);
        expect(keyboardBounds?.handleTop ?? 0).toBeGreaterThanOrEqual(200);
        expect(keyboardBounds?.filterTop ?? 0).toBeGreaterThanOrEqual(200);
        expect(keyboardBounds?.filterBottom ?? 9999).toBeLessThanOrEqual(640);

        // Restore full viewport (keyboard dismissed), then verify collapsing while filtered to 0 rows
        // keeps the exact same default visible height (zero vertical jump).
        await filterInput.fill("zzzz-no-match");
        await filterInput.blur();
        await page.evaluate(() => {
          document.documentElement.style.setProperty(
            "--app-viewport-height",
            `${window.innerHeight}px`,
          );
          document.documentElement.style.setProperty("--app-viewport-offset-top", "0px");
          document.documentElement.dataset.keyboardOpen = "false";
        });
        await handleBtn.click();
        expect(await indexSheet.getAttribute("data-sheet-detent")).toBe("default");
        await page.waitForFunction(
          (target) => {
            const overlay = document.querySelector<HTMLElement>('[data-testid="artifact-index"]');
            const panel = overlay?.querySelector<HTMLElement>(".detent-sheet-panel");
            if (!overlay || !panel) return false;
            const visible =
              overlay.getBoundingClientRect().bottom - panel.getBoundingClientRect().top;
            return Math.abs(visible - target) < 4;
          },
          initialHeight,
          { timeout: 3000 },
        );
        await filterInput.fill("");

        // Open JSON artifact from index into mobile bottom sheet.
        await indexSheet.locator('[data-testid="artifact-index-open"]').click();
        await indexSheet.waitFor({ state: "detached" });
        await viewer.waitFor({ state: "visible", timeout: 5000 });
        await viewer.locator('[data-testid="json-tree"]').waitFor({ state: "visible" });

        // 3. Mobile ArtifactViewer bottom sheet: no horizontal overflow, touch-none on handle/backdrop,
        // non-passive touchmove cancellation prevents background thread scroll.
        const viewerMetrics = await page.evaluate(() => {
          const sheet = document.querySelector<HTMLElement>('[data-testid="artifact-viewer"]');
          const backdrop = document.querySelector<HTMLElement>('[data-testid="artifact-backdrop"]');
          const handleWrap = sheet?.firstElementChild as HTMLElement | null;
          const thread = document.querySelector<HTMLElement>('[data-region="thread"]');
          if (!sheet || !backdrop || !handleWrap || !thread) return null;

          thread.scrollTop = 120;
          const beforeScrollTop = thread.scrollTop;

          const mkTouch = (target: EventTarget, x: number, y: number) =>
            new Touch({ identifier: 7, target, clientX: x, clientY: y });

          const handleMove = new TouchEvent("touchmove", {
            bubbles: true,
            cancelable: true,
            touches: [mkTouch(handleWrap, 180, 260)],
          });
          handleWrap.dispatchEvent(handleMove);

          const backdropMove = new TouchEvent("touchmove", {
            bubbles: true,
            cancelable: true,
            touches: [mkTouch(backdrop, 180, 100)],
          });
          backdrop.dispatchEvent(backdropMove);

          const sheetRect = sheet.getBoundingClientRect();
          return {
            docScrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
            sheetRight: sheetRect.right,
            handleTouchAction: getComputedStyle(handleWrap).touchAction,
            backdropTouchAction: getComputedStyle(backdrop).touchAction,
            backdropOverscroll: getComputedStyle(backdrop).overscrollBehavior,
            handleMoveCanceled: handleMove.defaultPrevented,
            backdropMoveCanceled: backdropMove.defaultPrevented,
            scrollTopUnchanged: thread.scrollTop === beforeScrollTop,
          };
        });
        expect(viewerMetrics).not.toBeNull();
        expect(viewerMetrics?.docScrollWidth).toBeLessThanOrEqual(viewerMetrics?.innerWidth ?? 0);
        expect(viewerMetrics?.sheetRight).toBeLessThanOrEqual(viewerMetrics?.innerWidth ?? 0);
        expect(viewerMetrics?.handleTouchAction).toBe("none");
        expect(viewerMetrics?.backdropTouchAction).toBe("none");
        expect(viewerMetrics?.backdropOverscroll).toBe("none");
        expect(viewerMetrics?.handleMoveCanceled).toBe(true);
        expect(viewerMetrics?.backdropMoveCanceled).toBe(true);
        expect(viewerMetrics?.scrollTopUnchanged).toBe(true);
      },
    );
  }, 45000);

  test("renders declarative card artifacts inline and in ArtifactViewer with Card/Raw JSON toggle and safe composer prefill", async () => {
    await withScenario(browser, { viewport: { width: 1024, height: 800 } }, async ({ page }) => {
      const input = page.locator("#composer-input");
      await input.waitFor({ state: "visible" });
      await input.fill("Show homelab status card");
      await page.keyboard.press("Enter");

      const inlineCard = page.locator('[data-artifact-kind="card"][data-inline-artifact-preview]');
      await inlineCard.waitFor({ state: "visible", timeout: 10000 });
      await inlineCard.locator('[data-artifact-card="true"]').waitFor({ state: "visible" });

      // Collapsible section starts closed and expands on click.
      const sectionToggle = inlineCard.locator('[data-card-section-toggle="Diagnostics"]');
      expect(await sectionToggle.getAttribute("aria-expanded")).toBe("false");
      await sectionToggle.click();
      expect(await sectionToggle.getAttribute("aria-expanded")).toBe("true");
      expect(await inlineCard.textContent()).toContain("systemctl --failed --no-pager");

      // open_url displays destination host and uses safe rel.
      const urlAction = inlineCard.locator('[data-card-action="open_url"]');
      expect(await urlAction.getAttribute("data-card-url-host")).toBe("status.example.test");
      expect(await urlAction.getAttribute("rel")).toBe("noopener noreferrer");

      // send_message prefills composer for review (never blind auto-send).
      await inlineCard.locator('[data-card-action="send_message"]').click();
      expect(await input.inputValue()).toBe(
        "Re-run homelab health checks and report any regressions.",
      );

      // Opening in ArtifactViewer shows Card / Raw JSON toggle.
      await inlineCard.locator("button[data-artifact-ref]").click();
      const viewer = page.locator('[data-testid="artifact-viewer"]');
      await viewer.waitFor({ state: "visible" });
      await viewer.locator('[data-testid="card-mode-card"]').waitFor({ state: "visible" });
      await viewer.locator('[data-testid="card-mode-raw"]').click();
      await viewer.locator('[data-artifact-json="true"]').waitFor({ state: "visible" });
      await viewer.locator('[data-testid="card-mode-card"]').click();
      await viewer.locator('[data-artifact-card="true"]').waitFor({ state: "visible" });
    });
  }, 45000);
});
