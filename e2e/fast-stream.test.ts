import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Browser } from "playwright";
import {
  launchE2EBrowser,
  mintBearerToken,
  PERF_BUDGETS,
  traceMainThreadTasks,
  withScenario,
} from "./helpers";

let browser: Browser;

beforeAll(async () => {
  browser = await launchE2EBrowser();
});

afterAll(async () => {
  await browser?.close();
});

describe("E2E: fast-stream performance & pin-to-end", () => {
  test("stays under 50ms main-thread task budget at 4x CPU throttle and respects pin-to-end", async () => {
    await withScenario(
      browser,
      {
        scenario: "fast-stream",
        viewport: { width: 900, height: 340 },
        serverOptions: {
          stepDelayMs: 10,
          fastStreamTokenDelayMs: 10,
        },
      },
      async ({ server, context, page }) => {
        const token = await mintBearerToken(server);

        let pinnedDistFromBottom = Number.POSITIVE_INFINITY;
        let scrollTopAfterUserUp = 0;
        let afterFinish = {
          scrollTop: 0,
          scrollHeight: 0,
          clientHeight: 0,
          hasJumpBtn: false,
        };

        const trace = await traceMainThreadTasks(browser, context, page, 4, async () => {
          const sendRes = await fetch(`${server.url}/usp/v0/sessions/main/messages`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({
              idempotency_key: Bun.randomUUIDv7(),
              text: "fast-stream e2e benchmark",
            }),
          });
          expect(sendRes.status).toBe(202);

          await page.locator('[data-live="true"]').waitFor({ state: "visible", timeout: 15000 });
          await page.waitForTimeout(150);

          const pinnedMetrics = await page.evaluate(() => {
            const el = document.querySelector('[data-region="thread"]');
            if (!el) throw new Error("thread scroll container missing");
            return {
              distFromBottom: el.scrollHeight - el.scrollTop - el.clientHeight,
            };
          });
          pinnedDistFromBottom = pinnedMetrics.distFromBottom;

          // Simulate user scrolling up mid-stream to verify unpinning
          scrollTopAfterUserUp = await page.evaluate(() => {
            const el = document.querySelector('[data-region="thread"]');
            if (!el) throw new Error("thread scroll container missing");
            el.scrollTop = Math.max(0, el.scrollTop - 150);
            el.dispatchEvent(new Event("scroll"));
            return el.scrollTop;
          });

          // Wait for streaming draft to settle into a durable assistant message
          await page.waitForFunction(
            () =>
              !document.querySelector('[data-live="true"]') &&
              document.querySelectorAll('[data-role="assistant"]').length >= 2,
            { timeout: 20000 },
          );

          afterFinish = await page.evaluate(() => {
            const el = document.querySelector('[data-region="thread"]');
            if (!el) throw new Error("thread scroll container missing");
            return {
              scrollTop: el.scrollTop,
              scrollHeight: el.scrollHeight,
              clientHeight: el.clientHeight,
              hasJumpBtn: Boolean(document.querySelector('[data-testid="jump-to-latest"]')),
            };
          });
        });

        console.log(
          `[perf] fast-stream @ 4x CPU: tasks=${trace.taskCount}, max=${trace.maxTaskMs.toFixed(2)}ms, >${PERF_BUDGETS.maxStreamingTaskMs}ms=${trace.longTasksMs.length}, distFromBottom=${pinnedDistFromBottom.toFixed(1)}px`,
        );

        expect(trace.taskCount).toBeGreaterThan(0);
        expect(trace.longTasksMs.length).toBe(0);
        expect(pinnedDistFromBottom).toBeLessThanOrEqual(40);

        if (afterFinish.scrollHeight > afterFinish.clientHeight + 60) {
          expect(Math.abs(afterFinish.scrollTop - scrollTopAfterUserUp)).toBeLessThanOrEqual(5);
        }
      },
    );
  }, 30000);
});
