import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { type Browser, type BrowserContext, chromium, type Locator, type Page } from "playwright";
import type { ScenarioName } from "../packages/reference-server/src/scenarios";
import {
  type ReferenceServerHandle,
  type ReferenceServerOptions,
  startReferenceServer,
} from "../packages/reference-server/src/server";

export const WEB_DIST_DIR = resolve(import.meta.dirname, "../apps/web/dist");

/** Performance budgets from `docs/architecture.md` §4. */
export const PERF_BUDGETS = {
  /** Streaming smoothness: no main-thread task over 50 ms at 4x CPU throttle. */
  maxStreamingTaskMs: 50,
  /** Long thread: settled DOM rows capped by bounded thread window. */
  maxLongThreadRows: 80,
  /** Long thread: rendered DOM node count inside the thread stays bounded as history grows. */
  maxLongThreadDomNodes: 1500,
  /** Long thread: upward history paging keeps the visible anchor row stable. */
  maxHistoryScrollJumpPx: 2,
} as const;

export interface ScenarioSession {
  server: ReferenceServerHandle;
  context: BrowserContext;
  page: Page;
}

export interface OpenScenarioOptions {
  scenario?: ScenarioName;
  viewport?: { width: number; height: number };
  hasTouch?: boolean;
  serverOptions?: Omit<ReferenceServerOptions, "port" | "scenario" | "webDistDir">;
  /** Optional hook executed after the server starts and before the page navigates. */
  beforeNavigate?: (server: ReferenceServerHandle, page: Page) => Promise<void> | void;
}

export interface StreamingTraceSummary {
  taskCount: number;
  maxTaskMs: number;
  longTasksMs: number[];
}

export async function launchE2EBrowser(): Promise<Browser> {
  if (!existsSync(resolve(WEB_DIST_DIR, "index.html"))) {
    throw new Error(
      `Built web bundle not found at ${WEB_DIST_DIR}. Run \`task e2e\` or \`bun run --cwd apps/web build\` first.`,
    );
  }
  try {
    return await chromium.launch({ headless: true });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Failed to launch Playwright Chromium (${detail}). Install it with \`task setup:browsers\`.`,
    );
  }
}

export async function mintBearerToken(
  server: ReferenceServerHandle,
  deviceName = "e2e-api",
): Promise<string> {
  const pair = await server.mintPairingCode();
  const response = await fetch(`${server.url}/usp/v1/pair`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      code: pair.code,
      device_name: deviceName,
      credential: "bearer",
    }),
  });
  if (!response.ok) {
    throw new Error(`Failed to mint E2E bearer token: HTTP ${response.status}`);
  }
  const payload = (await response.json()) as { token: string };
  return payload.token;
}

/**
 * Starts `packages/reference-server` in a named scenario serving `apps/web/dist` same-origin,
 * opens an isolated Playwright context, pairs via `#pair=<code>`, waits for the thread to paint,
 * runs `fn`, and tears down both the context and the server.
 */
export async function withScenario<T>(
  browser: Browser,
  options: OpenScenarioOptions,
  fn: (session: ScenarioSession) => Promise<T>,
): Promise<T> {
  const server = await startReferenceServer({
    port: 0,
    dbPath: ":memory:",
    scenario: options.scenario,
    webDistDir: WEB_DIST_DIR,
    ...options.serverOptions,
  });

  const context = await browser.newContext({
    viewport: options.viewport ?? { width: 1024, height: 700 },
    hasTouch: options.hasTouch,
    timezoneId: Intl.DateTimeFormat().resolvedOptions().timeZone,
  });
  const page = await context.newPage();

  try {
    if (options.beforeNavigate) {
      await options.beforeNavigate(server, page);
    }
    const pairLink = await server.mintPairingCode();
    await page.goto(pairLink.url, { waitUntil: "domcontentloaded" });
    await page
      .locator('[data-testid="thread-items"]')
      .waitFor({ state: "visible", timeout: 15000 });
    return await fn({ server, context, page });
  } finally {
    await context.close();
    server.stop();
  }
}

interface TraceEvent {
  name?: string;
  dur?: number;
}

/**
 * Open a pending approval of the active session the way a user does and return its card: the thread
 * card on desktop (via its dock line when off screen), or the dock's bottom sheet on a phone.
 */
export async function openApproval(page: Page, approvalId: string): Promise<Locator> {
  const desktop = (page.viewportSize()?.width ?? 0) >= 768;
  const row = page.locator(
    `[data-region="dock"] [data-testid="dock-approval-row"][data-approval-id="${approvalId}"]`,
  );
  const card = page.locator(
    `[data-testid="approval-card"][data-approval-surface="${desktop ? "thread" : "dock"}"][data-approval-id="${approvalId}"]`,
  );
  if (desktop) {
    await card.waitFor({ state: "visible", timeout: 15000 });
    // The dock line is hidden once the card is fully on screen, or folded into the overflow count.
    await Bun.sleep(150);
    if (await row.isVisible()) await row.click();
  } else {
    await row.waitFor({ state: "visible", timeout: 15000 });
    await row.click();
    await card.waitFor({ state: "visible", timeout: 5000 });
  }
  return card;
}

/** Wait until an approval of the active session has collapsed into its resolved thread row. */
export async function waitForResolvedApproval(page: Page, approvalId: string): Promise<void> {
  await page
    .locator(
      `[data-region="thread"] [data-row-kind="approval"][data-approval-id="${approvalId}"][data-approval-status="resolved"]`,
    )
    .waitFor({ state: "visible", timeout: 10000 });
}

export async function waitForHashStatus(
  card: Locator,
  status: "verified" | "mismatch",
): Promise<void> {
  await card.and(card.page().locator(`[data-hash-status="${status}"]`)).waitFor({ timeout: 5000 });
}

/**
 * Applies `cpuThrottleRate` on `page`, captures a Chromium trace (`devtools.timeline,toplevel`)
 * while `fn` runs, and returns main-thread `RunTask` / `FireAnimationFrame` duration metrics.
 */
export async function traceMainThreadTasks(
  browser: Browser,
  context: BrowserContext,
  page: Page,
  cpuThrottleRate: number,
  fn: () => Promise<void>,
): Promise<StreamingTraceSummary> {
  const pageCdp = await context.newCDPSession(page);
  const browserCdp = await browser.newBrowserCDPSession();
  const traceEvents: TraceEvent[] = [];

  const onData = (params: { value?: unknown }) => {
    if (Array.isArray(params.value)) {
      for (const item of params.value) {
        if (item && typeof item === "object") {
          traceEvents.push(item as TraceEvent);
        }
      }
    }
  };

  let resolveComplete!: () => void;
  const completePromise = new Promise<void>((res) => {
    resolveComplete = res;
  });
  const onComplete = () => resolveComplete();

  browserCdp.on("Tracing.dataCollected", onData);
  browserCdp.on("Tracing.tracingComplete", onComplete);

  let tracingActive = false;
  try {
    await pageCdp.send("Emulation.setCPUThrottlingRate", { rate: cpuThrottleRate });
    await browserCdp.send("Tracing.start", {
      categories: "devtools.timeline,toplevel",
    });
    tracingActive = true;

    await fn();

    await browserCdp.send("Tracing.end");
    tracingActive = false;
    await completePromise;
  } finally {
    if (tracingActive) {
      try {
        await browserCdp.send("Tracing.end");
        await completePromise;
      } catch {
        // Ignore teardown tracing errors
      }
    }
    browserCdp.off("Tracing.dataCollected", onData);
    browserCdp.off("Tracing.tracingComplete", onComplete);
    try {
      await pageCdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    } catch {
      // Ignore if page already closed
    }
    await pageCdp.detach().catch(() => {});
    await browserCdp.detach().catch(() => {});
  }

  const taskDurationsMs = traceEvents
    .filter(
      (event) =>
        (event.name === "RunTask" || event.name === "FireAnimationFrame") &&
        typeof event.dur === "number",
    )
    .map((event) => (event.dur ?? 0) / 1000);

  const maxTaskMs = taskDurationsMs.length > 0 ? Math.max(...taskDurationsMs) : 0;
  const longTasksMs = taskDurationsMs.filter((ms) => ms > PERF_BUDGETS.maxStreamingTaskMs);

  return {
    taskCount: taskDurationsMs.length,
    maxTaskMs,
    longTasksMs,
  };
}
