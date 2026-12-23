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

const VIEWPORTS = [
  { name: "desktop", viewport: { width: 1024, height: 800 } },
  { name: "mobile", viewport: { width: 390, height: 844 } },
] as const;

describe("E2E: Run Inspector Sheet (Trace, Usage, Diffs)", () => {
  for (const { name, viewport } of VIEWPORTS) {
    test(`[${name}] opens lazy-loaded Run Inspector Sheet, inspects Trace (including unknown span kind), Usage, and multi-file Diffs, toggles in Settings, and closes`, async () => {
      await withScenario(
        browser,
        {
          scenario: "proactive-briefing",
          viewport,
        },
        async ({ server, page }) => {
          const main = server.hub.getSession("main");
          expect(main).toBeDefined();
          if (!main) return;

          // Seed a second completed run with two run-linked diff artifacts and a 3-level trace.
          const runId = "run_inspector_02";
          server.simulator.appendDurable(main, "run.started", {
            run_id: runId,
            trigger: "user",
            model: "claude-sonnet-4",
          });

          const diffConfig = await server.simulator.createArtifact(main, {
            artifact_id: "art_insp_diff_cfg",
            run_id: runId,
            kind: "diff",
            title: "src/config.ts",
            mime_type: "text/x-diff",
            body: [
              "diff --git a/src/config.ts b/src/config.ts",
              "--- a/src/config.ts",
              "+++ b/src/config.ts",
              "@@ -1,3 +1,3 @@",
              " export const CONFIG = {",
              "-  timeoutMs: 1000,",
              "+  timeoutMs: 2500,",
              " };",
            ].join("\n"),
          });

          const diffRouter = await server.simulator.createArtifact(main, {
            artifact_id: "art_insp_diff_rtr",
            run_id: runId,
            kind: "diff",
            title: "src/router.ts",
            mime_type: "text/x-diff",
            body: [
              "diff --git a/src/router.ts b/src/router.ts",
              "--- a/src/router.ts",
              "+++ b/src/router.ts",
              "@@ -1,3 +1,3 @@",
              " export function routePath(id: string) {",
              '-  return "/old/" + id;',
              '+  return "/runs/" + id;',
              " }",
            ].join("\n"),
          });

          server.simulator.appendDurable(main, "message.created", {
            message_id: "msg_insp_02",
            role: "assistant",
            origin: "user",
            parts: [{ type: "text", text: "Updated timeout config and run route." }],
          });

          server.simulator.appendDurable(main, "run.finished", {
            run_id: runId,
            status: "completed",
            usage: {
              input_tokens: 120,
              output_tokens: 80,
              cache_read_tokens: 880,
              cache_write_tokens: 40,
              cost_usd: 0.012,
              duration_ms: 3800,
              model_id: "claude-sonnet-4",
              thinking_level: "high",
              tool_calls_count: 3,
              budget_remaining_usd: 4.988,
            },
          });

          server.store.saveRunTrace(main.id, {
            run_id: runId,
            trace_id: "trace_insp_02",
            truncated: false,
            spans: [
              {
                span_id: "sp_root",
                kind: "chat",
                name: "claude-sonnet-4",
                started_at: "2026-12-19T12:00:00.000Z",
                duration_ms: 3800,
                status: "ok",
              },
              {
                span_id: "sp_custom",
                parent_span_id: "sp_root",
                kind: "custom.policy_check",
                name: "budget_guard",
                started_at: "2026-12-19T12:00:00.100Z",
                duration_ms: 65,
                status: "ok",
              },
              {
                span_id: "sp_subagent",
                parent_span_id: "sp_root",
                kind: "invoke_agent",
                name: "code_editor",
                started_at: "2026-12-19T12:00:00.400Z",
                duration_ms: 1900,
                status: "ok",
              },
              {
                span_id: "sp_tool_err",
                parent_span_id: "sp_subagent",
                kind: "execute_tool",
                name: "fs.patch",
                started_at: "2026-12-19T12:00:00.600Z",
                duration_ms: 240,
                status: "error",
                error_code: "PATCH_RETRY",
              },
            ],
          });

          // 1. Pre-seeded proactive-briefing run (`run_pb_01`) shows quiet trigger and unknown `memory.recall` span kind.
          const pbTrigger = page.locator(
            '[data-testid="run-telemetry-trigger"][data-run-id="run_pb_01"]',
          );
          await pbTrigger.waitFor({ state: "visible", timeout: 10000 });
          expect((await pbTrigger.textContent())?.trim()).toBe("2.8s · $0.0032");
          expect(await pbTrigger.getAttribute("title")).toBe("2.8s · 40% cache · $0.0032");
          await pbTrigger.click();

          const sheet = page.locator('[data-testid="run-inspector-sheet"]');
          await sheet.waitFor({ state: "visible", timeout: 10000 });
          await sheet.locator('[data-testid="trace-waterfall"]').waitFor({ state: "visible" });
          expect(
            (await sheet.locator('[data-testid="trace-cache-ratio"]').textContent())?.trim(),
          ).toBe("40% cache");

          const unknownMemorySpan = sheet.locator(
            '[data-testid="trace-span-row"][data-span-id="span_pb_01_memory"]',
          );
          await unknownMemorySpan.waitFor({ state: "visible" });
          expect(await unknownMemorySpan.getAttribute("data-span-kind")).toBe("memory.recall");
          expect(await unknownMemorySpan.getAttribute("data-span-known")).toBe("false");
          expect(await unknownMemorySpan.getAttribute("data-span-depth")).toBe("1");

          await sheet.locator('[data-testid="run-inspector-close"]').click();
          await sheet.waitFor({ state: "hidden", timeout: 5000 });

          // 2. Open the seeded multi-diff run (`run_inspector_02`).
          const diffRunTrigger = page.locator(
            `[data-testid="run-telemetry-trigger"][data-run-id="${runId}"]`,
          );
          await diffRunTrigger.waitFor({ state: "visible", timeout: 10000 });
          expect((await diffRunTrigger.textContent())?.trim()).toBe("3.8s · $0.012 · 2 diffs");
          expect(await diffRunTrigger.getAttribute("title")).toBe(
            "3.8s · 88% cache · $0.012 · 2 diffs",
          );
          await diffRunTrigger.click();

          await sheet.waitFor({ state: "visible", timeout: 10000 });
          await sheet.locator('[data-testid="trace-waterfall"]').waitFor({ state: "visible" });
          expect(
            (await sheet.locator('[data-testid="trace-cache-ratio"]').textContent())?.trim(),
          ).toBe("88% cache");

          // Verify 3-level nested waterfall + status badge + unknown kind row.
          expect(
            await sheet
              .locator('[data-testid="trace-span-row"][data-span-id="sp_root"]')
              .getAttribute("data-span-depth"),
          ).toBe("0");
          expect(
            await sheet
              .locator('[data-testid="trace-span-row"][data-span-id="sp_custom"]')
              .getAttribute("data-span-known"),
          ).toBe("false");
          expect(
            await sheet
              .locator('[data-testid="trace-span-row"][data-span-id="sp_tool_err"]')
              .getAttribute("data-span-depth"),
          ).toBe("2");
          expect(
            await sheet
              .locator(
                '[data-testid="trace-span-row"][data-span-id="sp_tool_err"] [data-testid="trace-span-status"]',
              )
              .textContent(),
          ).toContain("PATCH_RETRY");

          // 3. Usage tab: cache hit ratio, USD cost, model, thinking level, budget, tokens.
          await sheet.locator('[data-testid="run-inspector-tab-usage"]').click();
          await sheet.locator('[data-testid="run-inspector-panel-usage"]').waitFor({
            state: "visible",
          });
          expect(
            (await sheet.locator('[data-testid="usage-cache-ratio-value"]').textContent())?.trim(),
          ).toBe("88%");
          expect(await sheet.locator('[data-testid="usage-metric-cost"]').textContent()).toContain(
            "$0.012",
          );
          expect(await sheet.locator('[data-testid="usage-metric-model"]').textContent()).toContain(
            "claude-sonnet-4",
          );
          expect(
            await sheet.locator('[data-testid="usage-metric-thinking"]').textContent(),
          ).toContain("high");
          expect(
            await sheet.locator('[data-testid="usage-metric-budget"]').textContent(),
          ).toContain("$4.99");
          expect(
            await sheet.locator('[data-testid="usage-tokens-cache-read"]').textContent(),
          ).toContain("880");

          // 4. Diffs tab: switch across both diff artifacts via DiffView.
          await sheet.locator('[data-testid="run-inspector-tab-diffs"]').click();
          await sheet.locator('[data-testid="run-inspector-diff-switcher"]').waitFor({
            state: "visible",
          });
          const diffView = sheet.locator('[data-artifact-diff="true"]');
          await diffView.waitFor({ state: "visible", timeout: 10000 });
          expect(await diffView.textContent()).toContain("timeoutMs: 2500");

          const routerOption = sheet.locator(
            `[data-testid="run-inspector-diff-option"][data-artifact-id="${diffRouter.artifact_id}"]`,
          );
          await routerOption.click();
          await page.waitForFunction(
            () =>
              document
                .querySelector('[data-testid="run-inspector-sheet"] [data-artifact-diff="true"]')
                ?.textContent?.includes('"/runs/" + id') ?? false,
            { timeout: 10000 },
          );
          expect(await routerOption.getAttribute("aria-pressed")).toBe("true");
          expect(
            await sheet
              .locator(
                `[data-testid="run-inspector-diff-option"][data-artifact-id="${diffConfig.artifact_id}"]`,
              )
              .getAttribute("aria-pressed"),
          ).toBe("false");

          // Close via Escape key.
          await page.keyboard.press("Escape");
          await sheet.waitFor({ state: "hidden", timeout: 5000 });

          // 5. Toggle Run telemetry off in Settings -> trigger hides; toggle back on -> trigger returns.
          const openSettings = async () => {
            const visibleSettings = page.locator('[data-testid="open-settings-button"]:visible');
            if ((await visibleSettings.count()) === 0) {
              await page.locator('[data-testid="nav-drawer-button"]').click();
            }
            await visibleSettings.first().click();
            await page.locator('[data-region="settings"]').waitFor({
              state: "visible",
              timeout: 5000,
            });
          };

          await openSettings();
          await page.locator('[data-testid="run-telemetry-selector"]').waitFor({
            state: "visible",
            timeout: 5000,
          });
          await page.locator('[data-run-telemetry-option="off"]').click();
          await page.keyboard.press("Escape");
          await page.locator('[data-region="settings"]').waitFor({ state: "hidden" });

          expect(await page.locator('[data-testid="run-telemetry-trigger"]').count()).toBe(0);

          // Even when inline Run telemetry is hidden, Inspect run stays reachable from the ⋯ menu.
          const hiddenRunOverflow = page
            .locator('[data-row-kind="message"][data-role="assistant"]')
            .last()
            .locator('[data-testid="message-overflow-button"]');
          await hiddenRunOverflow.click();
          await page
            .locator('[data-testid="message-overflow-menu"] [data-testid="inspect-run-menu-item"]')
            .click();
          await sheet.waitFor({ state: "visible", timeout: 10000 });
          await page.keyboard.press("Escape");
          await sheet.waitFor({ state: "hidden", timeout: 5000 });

          // Re-enable Run telemetry in Settings.
          await openSettings();
          await page.locator('[data-run-telemetry-option="on"]').click();
          await page.keyboard.press("Escape");
          await page.locator('[data-region="settings"]').waitFor({ state: "hidden" });
          await diffRunTrigger.waitFor({ state: "visible", timeout: 5000 });
        },
      );
    }, 60_000);
  }

  test("[mobile] does not re-fetch or flicker the Run Inspector Sheet while an assistant message streams", async () => {
    await withScenario(
      browser,
      {
        scenario: "proactive-briefing",
        viewport: { width: 390, height: 844 },
      },
      async ({ server, page }) => {
        const main = server.hub.getSession("main");
        expect(main).toBeDefined();
        if (!main) return;

        const pbTrigger = page.locator(
          '[data-testid="run-telemetry-trigger"][data-run-id="run_pb_01"]',
        );
        await pbTrigger.waitFor({ state: "visible", timeout: 10000 });
        await pbTrigger.click();

        const sheet = page.locator('[data-testid="run-inspector-sheet"]');
        await sheet.waitFor({ state: "visible", timeout: 10000 });
        await sheet.locator('[data-testid="trace-waterfall"]').waitFor({ state: "visible" });

        // Track any extra trace requests and DOM flicker while streaming deltas arrive.
        let extraTraceRequests = 0;
        const onRequest = (req: { url(): string }) => {
          if (req.url().includes("/runs/run_pb_01/trace")) {
            extraTraceRequests += 1;
          }
        };
        page.on("request", onRequest);

        await page.evaluate(() => {
          const el = document.querySelector('[data-testid="run-inspector-sheet"]');
          if (!el) throw new Error("missing run-inspector-sheet");
          const stats = { loadingFlashes: 0, waterfallRemoved: 0 };
          (window as unknown as Record<string, unknown>).__runInspectorFlickerStats = stats;
          const observer = new MutationObserver(() => {
            if (el.querySelector('[data-testid="run-inspector-trace-loading"]')) {
              stats.loadingFlashes += 1;
            }
            if (!el.querySelector('[data-testid="trace-waterfall"]')) {
              stats.waterfallRemoved += 1;
            }
          });
          observer.observe(el, { childList: true, subtree: true });
          (window as unknown as Record<string, unknown>).__runInspectorObserver = observer;
        });

        const streamRunId = "run_stream_live";
        const streamMsgId = "msg_stream_live";
        server.simulator.appendDurable(main, "run.started", {
          run_id: streamRunId,
          trigger: "user",
          model: "claude-sonnet-4",
        });

        for (let i = 1; i <= 12; i += 1) {
          main.emitTextDelta({
            run_id: streamRunId,
            message_id: streamMsgId,
            delta: `chunk-${i} `,
          });
          await new Promise((resolve) => setTimeout(resolve, 25));
        }

        await page.waitForFunction(() => document.body.textContent?.includes("chunk-12") ?? false, {
          timeout: 10000,
        });

        page.off("request", onRequest);
        const stats = await page.evaluate(() => {
          const w = window as unknown as Record<string, unknown>;
          (w.__runInspectorObserver as MutationObserver | undefined)?.disconnect();
          return w.__runInspectorFlickerStats as {
            loadingFlashes: number;
            waterfallRemoved: number;
          };
        });

        expect(extraTraceRequests).toBe(0);
        expect(stats.loadingFlashes).toBe(0);
        expect(stats.waterfallRemoved).toBe(0);
        expect(await sheet.locator('[data-testid="trace-waterfall"]').isVisible()).toBe(true);
      },
    );
  }, 60_000);
});
