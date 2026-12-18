import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Browser } from "playwright";
import { launchE2EBrowser, PERF_BUDGETS, withScenario } from "./helpers";

let browser: Browser;

beforeAll(async () => {
  browser = await launchE2EBrowser();
});

afterAll(async () => {
  await browser?.close();
});

describe("E2E: long-thread DOM budget & history paging", () => {
  test("keeps rendered DOM node count bounded and avoids scroll jumps across 2,000 events", async () => {
    await withScenario(
      browser,
      {
        scenario: "long-thread",
        viewport: { width: 1024, height: 700 },
      },
      async ({ page }) => {
        await page.waitForFunction(
          () =>
            Number(
              document.querySelector<HTMLElement>('[data-testid="thread-items"]')?.dataset
                .eventCount ?? 0,
            ) >= 100,
          { timeout: 15000 },
        );

        const initial = await page.evaluate(() => {
          const root = document.querySelector<HTMLElement>('[data-testid="thread-items"]');
          if (!root) throw new Error("thread-items missing");
          return {
            eventCount: Number(root.dataset.eventCount ?? 0),
            renderedRows: Number(root.dataset.renderedRows ?? 0),
            domNodes: root.querySelectorAll("*").length,
          };
        });

        let maxRenderedRows = initial.renderedRows;
        let maxDomNodes = initial.domNodes;
        let maxScrollJumpPx = 0;

        for (let step = 1; step <= 6; step += 1) {
          const before = await page.evaluate(() => {
            const container = document.querySelector<HTMLElement>('[data-region="thread"]');
            const root = document.querySelector<HTMLElement>('[data-testid="thread-items"]');
            if (!container || !root) throw new Error("thread elements missing");
            container.dispatchEvent(new WheelEvent("wheel", { deltaY: -200, bubbles: true }));
            container.scrollTop = 100;
            const containerRect = container.getBoundingClientRect();
            const rows = container.querySelectorAll<HTMLElement>("[data-row-key]");
            let anchorKey = "";
            let anchorTop = 0;
            for (const row of rows) {
              const rect = row.getBoundingClientRect();
              if (rect.bottom > containerRect.top + 4) {
                anchorKey = row.dataset.rowKey ?? "";
                anchorTop = rect.top - containerRect.top;
                break;
              }
            }
            const eventCount = Number(root.dataset.eventCount ?? 0);
            const windowStart = Number(root.dataset.windowStart ?? 0);
            container.dispatchEvent(new Event("scroll"));
            return { eventCount, windowStart, anchorKey, anchorTop };
          });

          await page.waitForFunction(
            ({ prevEventCount, prevWindowStart }) => {
              const root = document.querySelector<HTMLElement>('[data-testid="thread-items"]');
              if (!root) return false;
              return (
                Number(root.dataset.eventCount ?? 0) > prevEventCount ||
                Number(root.dataset.windowStart ?? 0) !== prevWindowStart
              );
            },
            { prevEventCount: before.eventCount, prevWindowStart: before.windowStart },
            { timeout: 15000 },
          );

          await page.waitForTimeout(80);

          const after = await page.evaluate((anchorKey) => {
            const container = document.querySelector<HTMLElement>('[data-region="thread"]');
            const root = document.querySelector<HTMLElement>('[data-testid="thread-items"]');
            if (!container || !root) throw new Error("thread elements missing");
            const containerRect = container.getBoundingClientRect();
            const anchor = anchorKey
              ? container.querySelector<HTMLElement>(`[data-row-key="${anchorKey}"]`)
              : null;
            return {
              eventCount: Number(root.dataset.eventCount ?? 0),
              renderedRows: Number(root.dataset.renderedRows ?? 0),
              domNodes: root.querySelectorAll("*").length,
              newAnchorTop: anchor ? anchor.getBoundingClientRect().top - containerRect.top : null,
            };
          }, before.anchorKey);

          maxRenderedRows = Math.max(maxRenderedRows, after.renderedRows);
          maxDomNodes = Math.max(maxDomNodes, after.domNodes);
          if (after.newAnchorTop !== null) {
            maxScrollJumpPx = Math.max(
              maxScrollJumpPx,
              Math.abs(after.newAnchorTop - before.anchorTop),
            );
          }
        }

        const finalEventCount = await page.evaluate(() =>
          Number(
            document.querySelector<HTMLElement>('[data-testid="thread-items"]')?.dataset
              .eventCount ?? 0,
          ),
        );

        console.log(
          `[perf] long-thread: events=${initial.eventCount}->${finalEventCount}, maxRenderedRows=${maxRenderedRows} (budget <=${PERF_BUDGETS.maxLongThreadRows}), maxDomNodes=${maxDomNodes} (budget <=${PERF_BUDGETS.maxLongThreadDomNodes}), maxScrollJump=${maxScrollJumpPx.toFixed(2)}px`,
        );

        expect(finalEventCount).toBeGreaterThanOrEqual(300);
        expect(maxRenderedRows).toBeLessThanOrEqual(PERF_BUDGETS.maxLongThreadRows);
        expect(maxDomNodes).toBeLessThanOrEqual(PERF_BUDGETS.maxLongThreadDomNodes);
        expect(maxScrollJumpPx).toBeLessThanOrEqual(PERF_BUDGETS.maxHistoryScrollJumpPx);
      },
    );
  }, 30000);
});
