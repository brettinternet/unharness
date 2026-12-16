/**
 * Real headless-Chrome CDP verification for UNH-7 against `packages/reference-server`:
 * 1. `fast-stream` at 4x CPU throttle + Chrome Tracing (no main-thread task > 50 ms, pin-to-end until user scrolls up)
 * 2. `long-thread` (2,000 events): bounded DOM node count + upward history paging with zero scroll jump
 * 3. `offline-resume`: collapsed activity line expand + step detail + `message.partial` dedup on final `message.created`
 * 4. Two connected clients: first-unread landing under divider, viewport-only read cursor advancement, badge clearing on client B
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { startReferenceServer } from "../../../packages/reference-server/src/server";

const CHROME_PATH = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const WEB_DIST_DIR = resolve(import.meta.dirname, "../dist");

interface CdpResponse {
  id?: number;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
  method?: string;
  params?: Record<string, unknown>;
}

class CdpClient {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<
    number,
    { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }
  >();
  private listeners = new Map<string, Array<(params: Record<string, unknown>) => void>>();

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data)) as CdpResponse;
      if (msg.id !== undefined) {
        const entry = this.pending.get(msg.id);
        if (entry) {
          this.pending.delete(msg.id);
          if (msg.error) {
            entry.reject(new Error(`CDP error ${msg.error.code}: ${msg.error.message}`));
          } else {
            entry.resolve(msg.result ?? {});
          }
        }
      } else if (msg.method) {
        const cbs = this.listeners.get(msg.method);
        if (cbs) {
          for (const cb of cbs) cb(msg.params ?? {});
        }
      }
    };
  }

  static async connect(wsUrl: string): Promise<CdpClient> {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((res, rej) => {
      ws.onopen = () => res();
      ws.onerror = (e) => rej(new Error(`WebSocket error: ${String(e)}`));
    });
    return new CdpClient(ws);
  }

  send(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
  ): Promise<Record<string, unknown>> {
    const id = this.nextId++;
    const payload: Record<string, unknown> = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((res, rej) => {
      this.pending.set(id, { resolve: res, reject: rej });
      this.ws.send(JSON.stringify(payload));
    });
  }

  on(method: string, cb: (params: Record<string, unknown>) => void): () => void {
    const list = this.listeners.get(method) ?? [];
    list.push(cb);
    this.listeners.set(method, list);
    return () => {
      const cur = this.listeners.get(method);
      if (cur) {
        this.listeners.set(
          method,
          cur.filter((fn) => fn !== cb),
        );
      }
    };
  }

  close(): void {
    this.ws.close();
  }
}

async function evalInPage<T>(cdp: CdpClient, sessionId: string, expression: string): Promise<T> {
  const res = await cdp.send(
    "Runtime.evaluate",
    { expression, awaitPromise: true, returnByValue: true },
    sessionId,
  );
  const exc = res.exceptionDetails as
    | { text?: string; exception?: { description?: string } }
    | undefined;
  if (exc) {
    throw new Error(`Page eval error: ${exc.exception?.description ?? exc.text ?? "unknown"}`);
  }
  return (res.result as { value?: T } | undefined)?.value as T;
}

async function waitForCondition<T>(
  label: string,
  fn: () => Promise<T | false | null | undefined>,
  timeoutMs = 15000,
  intervalMs = 80,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await fn();
    if (val) return val;
    await Bun.sleep(intervalMs);
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

async function launchChrome(): Promise<{
  cdp: CdpClient;
  close: () => Promise<void>;
}> {
  const userDataDir = mkdtempSync(join(tmpdir(), "unharness-cdp-"));
  const proc = Bun.spawn(
    [
      CHROME_PATH,
      "--headless=new",
      "--no-sandbox",
      "--disable-gpu",
      "--disable-dev-shm-usage",
      "--remote-debugging-port=0",
      `--user-data-dir=${userDataDir}`,
      "about:blank",
    ],
    { stdout: "pipe", stderr: "pipe" },
  );

  // Read DevTools WebSocket URL from stderr
  const reader = proc.stderr.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let wsUrl = "";
  const start = Date.now();
  while (Date.now() - start < 10000) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const m = /DevTools listening on (ws:\/\/[^\s]+)/.exec(buf);
    if (m?.[1]) {
      wsUrl = m[1];
      break;
    }
  }
  reader.releaseLock();

  if (!wsUrl) {
    proc.kill();
    rmSync(userDataDir, { recursive: true, force: true });
    throw new Error(`Chrome failed to expose DevTools WS URL:\n${buf}`);
  }

  const cdp = await CdpClient.connect(wsUrl);
  return {
    cdp,
    async close() {
      try {
        cdp.close();
      } catch {
        // ignore
      }
      proc.kill();
      await proc.exited;
      rmSync(userDataDir, { recursive: true, force: true });
    },
  };
}

async function openIsolatedPage(
  cdp: CdpClient,
  url: string,
  viewport = { width: 1024, height: 700 },
): Promise<{
  sessionId: string;
  contextId: string;
  close: () => Promise<void>;
}> {
  const ctxRes = await cdp.send("Target.createBrowserContext");
  const contextId = String(ctxRes.browserContextId);
  const targetRes = await cdp.send("Target.createTarget", {
    url: "about:blank",
    browserContextId: contextId,
  });
  const targetId = String(targetRes.targetId);
  const attachRes = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const sessionId = String(attachRes.sessionId);

  await cdp.send("Page.enable", {}, sessionId);
  await cdp.send("Runtime.enable", {}, sessionId);
  await cdp.send(
    "Emulation.setDeviceMetricsOverride",
    {
      width: viewport.width,
      height: viewport.height,
      deviceScaleFactor: 1,
      mobile: false,
    },
    sessionId,
  );
  await cdp.send("Page.navigate", { url }, sessionId);

  return {
    sessionId,
    contextId,
    async close() {
      await cdp.send("Target.disposeBrowserContext", { browserContextId: contextId });
    },
  };
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

async function verifyFastStream(cdp: CdpClient): Promise<void> {
  console.log("\n[1/4] Verifying fast-stream at 4x CPU throttle + pin-to-end...");
  const server = await startReferenceServer({
    port: 0,
    scenario: "fast-stream",
    webDistDir: WEB_DIST_DIR,
    stepDelayMs: 10,
    fastStreamTokenDelayMs: 10,
  });

  try {
    const pairLink = await server.mintPairingCode();
    const apiPair = await server.mintPairingCode();
    const apiPairRes = await fetch(`${server.url}/usp/v1/pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: apiPair.code, device_name: "api", credential: "bearer" }),
    });
    const { token } = (await apiPairRes.json()) as { token: string };

    // Use compact viewport height so fast-stream overflows and exercises pin-to-end + user scroll-up unpinning
    const page = await openIsolatedPage(cdp, pairLink.url, { width: 900, height: 340 });
    try {
      await waitForCondition("initial fast-stream thread paint", () =>
        evalInPage<boolean>(
          cdp,
          page.sessionId,
          `Boolean(document.querySelector('[data-testid="thread-items"]'))`,
        ),
      );

      // Apply 4x CPU throttle
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 }, page.sessionId);

      // Collect Chrome trace events for main-thread tasks during streaming
      const traceEvents: Array<{ name?: string; ph?: string; dur?: number; cat?: string }> = [];
      const unsubData = cdp.on("Tracing.dataCollected", (params) => {
        const value = params.value as Array<{
          name?: string;
          ph?: string;
          dur?: number;
          cat?: string;
        }>;
        if (Array.isArray(value)) traceEvents.push(...value);
      });
      let traceCompleteResolve!: () => void;
      const traceCompletePromise = new Promise<void>((res) => {
        traceCompleteResolve = res;
      });
      const unsubComplete = cdp.on("Tracing.tracingComplete", () => traceCompleteResolve());

      await cdp.send("Tracing.start", {
        categories: "devtools.timeline,toplevel",
      });

      // Trigger a 100 tokens/s fast-stream run!
      const sendRes = await fetch(`${server.url}/usp/v1/sessions/main/messages`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          idempotency_key: Bun.randomUUIDv7(),
          text: "fast-stream live benchmark",
        }),
      });
      assert(
        sendRes.status === 202,
        `expected 202 from fast-stream message, got ${sendRes.status}`,
      );

      // Wait until live draft is actively streaming
      await waitForCondition("live streaming draft visible", () =>
        evalInPage<boolean>(
          cdp,
          page.sessionId,
          `Boolean(document.querySelector('[data-live="true"]'))`,
        ),
      );

      // Wait 150ms while streaming and verify view stays pinned to the end
      await Bun.sleep(150);
      const pinnedMetrics = await evalInPage<{
        scrollTop: number;
        scrollHeight: number;
        clientHeight: number;
        distFromBottom: number;
        liveLen: number;
        hasJumpBtn: boolean;
        hasUnreadDivider: boolean;
      }>(
        cdp,
        page.sessionId,
        `(() => {
          const el = document.querySelector('[data-region="thread"]');
          const live = document.querySelector('[data-live="true"]');
          return {
            scrollTop: el.scrollTop,
            scrollHeight: el.scrollHeight,
            clientHeight: el.clientHeight,
            distFromBottom: el.scrollHeight - el.scrollTop - el.clientHeight,
            liveLen: live ? live.textContent.length : 0,
            hasJumpBtn: Boolean(document.querySelector('[data-testid="jump-to-latest"]')),
            hasUnreadDivider: Boolean(document.querySelector('[data-testid="unread-divider"]')),
          };
        })()`,
      );
      assert(
        pinnedMetrics.distFromBottom <= 40,
        `expected view pinned to bottom while streaming, distFromBottom=${pinnedMetrics.distFromBottom}`,
      );

      // Now simulate user scrolling UP mid-stream and verify view stays unpinned
      await evalInPage<void>(
        cdp,
        page.sessionId,
        `(() => {
          const el = document.querySelector('[data-region="thread"]');
          el.scrollTop = Math.max(0, el.scrollTop - 150);
          el.dispatchEvent(new Event('scroll'));
        })()`,
      );
      const scrollTopAfterUserUp = await evalInPage<number>(
        cdp,
        page.sessionId,
        `document.querySelector('[data-region="thread"]').scrollTop`,
      );

      // Wait for stream to finish
      await waitForCondition(
        "fast-stream run finished (live draft replaced by durable message)",
        () =>
          evalInPage<boolean>(
            cdp,
            page.sessionId,
            `!document.querySelector('[data-live="true"]') && document.querySelectorAll('[data-role="assistant"]').length >= 2`,
          ),
        20000,
      );

      const afterFinish = await evalInPage<{
        scrollTop: number;
        scrollHeight: number;
        clientHeight: number;
        hasJumpBtn: boolean;
      }>(
        cdp,
        page.sessionId,
        `(() => {
          const el = document.querySelector('[data-region="thread"]');
          return {
            scrollTop: el.scrollTop,
            scrollHeight: el.scrollHeight,
            clientHeight: el.clientHeight,
            hasJumpBtn: Boolean(document.querySelector('[data-testid="jump-to-latest"]')),
          };
        })()`,
      );

      await cdp.send("Tracing.end");
      await traceCompletePromise;
      unsubData();
      unsubComplete();

      // Analyze renderer main-thread RunTask / FireAnimationFrame durations
      const taskDurationsMs = traceEvents
        .filter(
          (e) =>
            (e.name === "RunTask" || e.name === "FireAnimationFrame") && typeof e.dur === "number",
        )
        .map((e) => (e.dur ?? 0) / 1000);
      const maxTaskMs = taskDurationsMs.length > 0 ? Math.max(...taskDurationsMs) : 0;
      const over50 = taskDurationsMs.filter((d) => d > 50);

      console.log(
        `  fast-stream @ 4x CPU: ${taskDurationsMs.length} tasks traced, max=${maxTaskMs.toFixed(2)}ms, >50ms=${over50.length}`,
      );
      console.log(
        `  pin-to-end: distFromBottom while streaming=${pinnedMetrics.distFromBottom.toFixed(1)}px; after user scroll up: scrollTop stayed at ${afterFinish.scrollTop.toFixed(0)}px (was ${scrollTopAfterUserUp.toFixed(0)}px, scrollHeight=${afterFinish.scrollHeight}), jumpBtn=${afterFinish.hasJumpBtn}`,
      );

      assert(
        over50.length === 0,
        `found ${over50.length} main-thread tasks > 50ms at 4x CPU throttle (max=${maxTaskMs.toFixed(2)}ms)`,
      );
      if (afterFinish.scrollHeight > afterFinish.clientHeight + 60) {
        assert(
          Math.abs(afterFinish.scrollTop - scrollTopAfterUserUp) <= 5,
          `view yanked scrollTop after user scrolled up: ${scrollTopAfterUserUp} -> ${afterFinish.scrollTop}`,
        );
      }
    } finally {
      await page.close();
    }
  } finally {
    await server.stop();
  }
}

async function verifyLongThread(cdp: CdpClient): Promise<void> {
  console.log(
    "\n[2/4] Verifying long-thread (2,000 events) bounded DOM & zero-jump history paging...",
  );
  const server = await startReferenceServer({
    port: 0,
    scenario: "long-thread",
    webDistDir: WEB_DIST_DIR,
  });

  try {
    const pairLink = await server.mintPairingCode();
    const page = await openIsolatedPage(cdp, pairLink.url);
    try {
      await waitForCondition("long-thread initial render", () =>
        evalInPage<boolean>(
          cdp,
          page.sessionId,
          `Number(document.querySelector('[data-testid="thread-items"]')?.dataset.eventCount ?? 0) >= 100`,
        ),
      );

      const initialStats = await evalInPage<{
        eventCount: number;
        renderedRows: number;
        domNodes: number;
      }>(
        cdp,
        page.sessionId,
        `(() => {
          const root = document.querySelector('[data-testid="thread-items"]');
          return {
            eventCount: Number(root.dataset.eventCount),
            renderedRows: Number(root.dataset.renderedRows),
            domNodes: root.querySelectorAll('*').length,
          };
        })()`,
      );

      let maxRenderedRows = initialStats.renderedRows;
      let maxDomNodes = initialStats.domNodes;
      let maxScrollJumpPx = 0;

      // Page upward 6 times, verifying older history loads from /history, DOM stays bounded, and anchor row does not jump
      for (let step = 1; step <= 6; step += 1) {
        const before = await evalInPage<{
          eventCount: number;
          windowStart: number;
          anchorKey: string;
          anchorTop: number;
        }>(
          cdp,
          page.sessionId,
          `(() => {
            const container = document.querySelector('[data-region="thread"]');
            container.scrollTop = 100;
            const cRect = container.getBoundingClientRect();
            const rows = container.querySelectorAll('[data-row-key]');
            let anchorKey = '';
            let anchorTop = 0;
            for (const r of rows) {
              const rect = r.getBoundingClientRect();
              if (rect.bottom > cRect.top + 4) {
                anchorKey = r.dataset.rowKey;
                anchorTop = rect.top - cRect.top;
                break;
              }
            }
            const root = document.querySelector('[data-testid="thread-items"]');
            const eventCount = Number(root.dataset.eventCount);
            const windowStart = Number(root.dataset.windowStart);
            container.dispatchEvent(new Event('scroll'));
            return { eventCount, windowStart, anchorKey, anchorTop };
          })()`,
        );

        // Wait for history page or window shift to settle
        await waitForCondition(`history page step ${step}`, () =>
          evalInPage<boolean>(
            cdp,
            page.sessionId,
            `(() => {
              const root = document.querySelector('[data-testid="thread-items"]');
              return Number(root.dataset.eventCount) > ${before.eventCount} || Number(root.dataset.windowStart) !== ${before.windowStart};
            })()`,
          ),
        );
        await Bun.sleep(100);

        const after = await evalInPage<{
          eventCount: number;
          renderedRows: number;
          domNodes: number;
          newAnchorTop: number | null;
        }>(
          cdp,
          page.sessionId,
          `(() => {
            const container = document.querySelector('[data-region="thread"]');
            const root = document.querySelector('[data-testid="thread-items"]');
            const cRect = container.getBoundingClientRect();
            const anchor = container.querySelector('[data-row-key="${before.anchorKey}"]');
            return {
              eventCount: Number(root.dataset.eventCount),
              renderedRows: Number(root.dataset.renderedRows),
              domNodes: root.querySelectorAll('*').length,
              newAnchorTop: anchor ? anchor.getBoundingClientRect().top - cRect.top : null,
            };
          })()`,
        );

        maxRenderedRows = Math.max(maxRenderedRows, after.renderedRows);
        maxDomNodes = Math.max(maxDomNodes, after.domNodes);
        if (after.newAnchorTop !== null) {
          const jump = Math.abs(after.newAnchorTop - before.anchorTop);
          maxScrollJumpPx = Math.max(maxScrollJumpPx, jump);
        }
      }

      const finalEventCount = await evalInPage<number>(
        cdp,
        page.sessionId,
        `Number(document.querySelector('[data-testid="thread-items"]').dataset.eventCount)`,
      );

      console.log(
        `  long-thread: loaded events ${initialStats.eventCount} -> ${finalEventCount}, maxRenderedRows=${maxRenderedRows} (cap 80), maxDomNodes=${maxDomNodes}, maxScrollJump=${maxScrollJumpPx.toFixed(2)}px`,
      );

      assert(finalEventCount >= 300, `expected >= 300 events paged in, got ${finalEventCount}`);
      assert(maxRenderedRows <= 80, `rendered rows exceeded cap 80: ${maxRenderedRows}`);
      assert(maxScrollJumpPx <= 2, `scroll position jumped by ${maxScrollJumpPx.toFixed(2)}px`);
    } finally {
      await page.close();
    }
  } finally {
    await server.stop();
  }
}

async function verifyOfflineResume(cdp: CdpClient): Promise<void> {
  console.log("\n[3/4] Verifying offline-resume activity line expand & message.partial dedup...");
  const server = await startReferenceServer({
    port: 0,
    scenario: "offline-resume",
    webDistDir: WEB_DIST_DIR,
  });

  try {
    const pairLink = await server.mintPairingCode();
    const page = await openIsolatedPage(cdp, pairLink.url);
    try {
      await waitForCondition("offline-resume partial + activity rendered", () =>
        evalInPage<boolean>(
          cdp,
          page.sessionId,
          `Boolean(document.querySelector('[data-live="true"]') && document.querySelector('[data-row-kind="activity"]'))`,
        ),
      );

      // Verify collapsed activity line merges tool.started + tool.progress + message.partial thinking
      const activityInfo = await evalInPage<{
        stepCount: number;
        summary: string;
        partialText: string;
      }>(
        cdp,
        page.sessionId,
        `(() => {
          const act = document.querySelector('[data-row-kind="activity"]');
          const live = document.querySelector('[data-live="true"]');
          return {
            stepCount: Number(act.dataset.stepCount),
            summary: act.querySelector('button').textContent.trim(),
            partialText: live.textContent.trim(),
          };
        })()`,
      );
      assert(
        activityInfo.stepCount === 2,
        `expected 2 collapsed steps (tool+thinking), got ${activityInfo.stepCount}`,
      );
      assert(
        activityInfo.partialText.includes("3 of 5 folders processed"),
        `expected message.partial content, got: ${activityInfo.partialText}`,
      );

      // Click activity line to expand steps, then click first step to expand detail
      await evalInPage<void>(
        cdp,
        page.sessionId,
        `document.querySelector('[data-row-kind="activity"] button').click()`,
      );
      const expandedSteps = await evalInPage<number>(
        cdp,
        page.sessionId,
        `document.querySelectorAll('[data-activity-steps="true"] [data-activity-step]').length`,
      );
      assert(expandedSteps === 2, `expected 2 expanded step rows, got ${expandedSteps}`);

      await evalInPage<void>(
        cdp,
        page.sessionId,
        `document.querySelector('[data-activity-steps="true"] button').click()`,
      );
      const hasDetail = await evalInPage<boolean>(
        cdp,
        page.sessionId,
        `Boolean(document.querySelector('[data-activity-step-detail]'))`,
      );
      assert(hasDetail, "expected step detail to expand on click");

      // Now complete the in-progress message on the server (`message.created` with same `msg_or_a_05`)
      const mainSession = server.hub.getSession("main");
      assert(mainSession, "main session not found");
      server.simulator.appendDurable(mainSession, "tool.completed", {
        tool_call_id: "tool_or_05",
        run_id: "run_or_05",
        status: "ok",
        summary: "Synced all 5 note folders",
      });
      server.simulator.appendDurable(mainSession, "message.created", {
        message_id: "msg_or_a_05",
        role: "assistant",
        origin: "user",
        parts: [
          { type: "thinking", text: "Reconciling missed offline updates." },
          { type: "text", text: "Synced all 5 note folders cleanly." },
        ],
      });
      server.simulator.appendDurable(mainSession, "run.finished", {
        run_id: "run_or_05",
        status: "completed",
      });

      await waitForCondition("final durable message replaced partial without duplication", () =>
        evalInPage<boolean>(
          cdp,
          page.sessionId,
          `!document.querySelector('[data-live="true"]') && document.querySelectorAll('[data-message-id="msg_or_a_05"]').length === 1`,
        ),
      );

      const finalMsg = await evalInPage<{ count: number; text: string }>(
        cdp,
        page.sessionId,
        `(() => {
          const els = document.querySelectorAll('[data-message-id="msg_or_a_05"]');
          return { count: els.length, text: els[0]?.textContent?.trim() ?? '' };
        })()`,
      );

      console.log(
        `  offline-resume: activity collapsed ${activityInfo.stepCount} steps ("${activityInfo.summary}"), expanded detail=${hasDetail}, final msg_or_a_05 count=${finalMsg.count}`,
      );
      assert(finalMsg.count === 1, `expected exactly 1 msg_or_a_05, got ${finalMsg.count}`);
      assert(
        finalMsg.text.includes("Synced all 5 note folders cleanly."),
        `unexpected final text: ${finalMsg.text}`,
      );
    } finally {
      await page.close();
    }
  } finally {
    await server.stop();
  }
}

async function verifyUnreadAndTwoClients(cdp: CdpClient): Promise<void> {
  console.log(
    "\n[4/4] Verifying unread divider landing, viewport read cursor, & second-client badge clear...",
  );
  const server = await startReferenceServer({
    port: 0,
    webDistDir: WEB_DIST_DIR,
  });

  try {
    const main = server.hub.getSession("main");
    assert(main, "main session missing");

    // Seed 24 tall messages so unread messages span multiple viewports
    for (let i = 1; i <= 24; i += 1) {
      server.simulator.appendDurable(main, "message.created", {
        message_id: `msg_unread_${String(i).padStart(2, "0")}`,
        role: i % 2 === 1 ? "user" : "assistant",
        origin: i === 6 ? "schedule" : "user",
        parts: [
          {
            type: "text",
            text: `Message #${i}\n\n${"Detailed briefing content line for viewport scroll testing. ".repeat(5)}`,
          },
        ],
      });
    }
    // Mark first 5 messages read (seq 1..6), leaving messages 6..24 (19 messages) unread!
    const readCursorSeq = 6;
    main.advanceReadCursor(readCursorSeq);
    server.store.updateSessionReadSeq("main", readCursorSeq);
    const totalLastSeq = main.getLastSeq();

    const pairA = await server.mintPairingCode();
    const pairB = await server.mintPairingCode();

    // Open Client B first (watching the unread badge), then Client A (viewport 600px tall)
    const clientB = await openIsolatedPage(cdp, pairB.url, { width: 900, height: 600 });
    const clientA = await openIsolatedPage(cdp, pairA.url, { width: 900, height: 600 });

    try {
      await waitForCondition("client A landed with unread divider", () =>
        evalInPage<boolean>(
          cdp,
          clientA.sessionId,
          `Boolean(document.querySelector('[data-testid="unread-divider"]'))`,
        ),
      );
      await waitForCondition("client B showing unread badge", () =>
        evalInPage<boolean>(
          cdp,
          clientB.sessionId,
          `Boolean(document.querySelector('[data-testid="unread-badge"]'))`,
        ),
      );

      // Give read-cursor debounce time to fire for initially visible unread rows
      await Bun.sleep(300);

      const landingA = await evalInPage<{
        dividerTop: number;
        scrollTop: number;
        distFromBottom: number;
        badgeText: string | null;
      }>(
        cdp,
        clientA.sessionId,
        `(() => {
          const container = document.querySelector('[data-region="thread"]');
          const divider = document.querySelector('[data-testid="unread-divider"]');
          const badge = document.querySelector('[data-testid="unread-badge"]');
          return {
            dividerTop: divider.getBoundingClientRect().top - container.getBoundingClientRect().top,
            scrollTop: container.scrollTop,
            distFromBottom: container.scrollHeight - container.scrollTop - container.clientHeight,
            badgeText: badge ? badge.textContent.trim() : null,
          };
        })()`,
      );

      const midReadSeq = main.getReadSeq();
      console.log(
        `  Client A landed at dividerTop=${landingA.dividerTop.toFixed(1)}px, distFromBottom=${landingA.distFromBottom.toFixed(0)}px, server read_seq=${midReadSeq}/${totalLastSeq} (started at ${readCursorSeq})`,
      );

      assert(
        landingA.dividerTop >= 0 && landingA.dividerTop <= 80,
        `expected unread divider near top of viewport, got dividerTop=${landingA.dividerTop}`,
      );
      assert(
        landingA.distFromBottom > 200,
        `expected Client A NOT scrolled to bottom on unread landing, distFromBottom=${landingA.distFromBottom}`,
      );
      assert(
        midReadSeq > readCursorSeq && midReadSeq < totalLastSeq,
        `expected read_seq to advance ONLY to visible events (${readCursorSeq} < ${midReadSeq} < ${totalLastSeq})`,
      );

      // Now scroll Client A to the bottom so all remaining unread events scroll into view
      await evalInPage<void>(
        cdp,
        clientA.sessionId,
        `(() => {
          const container = document.querySelector('[data-region="thread"]');
          container.scrollTop = container.scrollHeight;
          container.dispatchEvent(new Event('scroll'));
        })()`,
      );

      // Verify Client B's unread badge clears automatically via live session.updated!
      await waitForCondition("Client B unread badge cleared", () =>
        evalInPage<boolean>(
          cdp,
          clientB.sessionId,
          `!document.querySelector('[data-testid="unread-badge"]')`,
        ),
      );

      const finalReadSeq = main.getReadSeq();
      console.log(
        `  After Client A scrolled to bottom: server read_seq=${finalReadSeq}/${totalLastSeq}, Client B unread badge cleared!`,
      );
      assert(
        finalReadSeq === totalLastSeq,
        `expected final read_seq=${totalLastSeq}, got ${finalReadSeq}`,
      );
    } finally {
      await clientA.close();
      await clientB.close();
    }
  } finally {
    await server.stop();
  }
}

async function verifyMobileSendFollowsScroll(cdp: CdpClient): Promise<void> {
  console.log(
    "\n[5/5] Verifying mobile send follows new message through keyboard/composer resize...",
  );

  const server = await startReferenceServer({
    port: 0,
    webDistDir: WEB_DIST_DIR,
    stepDelayMs: 60,
  });

  try {
    const main = server.hub.getSession("main");
    assert(main, "main session missing");
    for (let i = 1; i <= 14; i += 1) {
      server.simulator.appendDurable(main, "message.created", {
        message_id: `msg_mob_${i}`,
        role: i % 2 === 1 ? "user" : "assistant",
        origin: "user",
        parts: [
          {
            type: "text",
            text: `Mobile scroll test message ${i}: ${"Long enough to wrap across multiple lines on a 390px viewport. ".repeat(3)}`,
          },
        ],
      });
    }
    const lastSeq = main.getLastSeq();
    main.advanceReadCursor(lastSeq);
    server.store.updateSessionReadSeq("main", lastSeq);

    const pair = await server.mintPairingCode();
    const page = await openIsolatedPage(cdp, pair.url, { width: 390, height: 844 });
    try {
      await cdp.send(
        "Emulation.setDeviceMetricsOverride",
        { width: 390, height: 844, deviceScaleFactor: 3, mobile: true },
        page.sessionId,
      );
      await waitForCondition("mobile thread rendered", () =>
        evalInPage<boolean>(
          cdp,
          page.sessionId,
          `document.querySelectorAll('[data-row-kind="message"]').length >= 14`,
        ),
      );
      await Bun.sleep(150);

      // Simulate virtual keyboard opening (viewport shrinks 844 -> 500)
      await cdp.send(
        "Emulation.setDeviceMetricsOverride",
        { width: 390, height: 500, deviceScaleFactor: 3, mobile: true },
        page.sessionId,
      );
      await Bun.sleep(150);

      // Type a multi-line message (grows composer) and tap Send (shrinks composer + lengthens scroll view)
      const sendMultilineResult = await evalInPage<{
        ok: boolean;
      }>(
        cdp,
        page.sessionId,
        `(() => {
          const input = document.getElementById('composer-input');
          if (!(input instanceof HTMLTextAreaElement)) return { ok: false };
          input.focus();
          const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
          setter?.call(input, 'Line 1\\nLine 2\\nLine 3\\nLine 4\\nMobile keyboard send check');
          input.dispatchEvent(new Event('input', { bubbles: true }));
          return { ok: true };
        })()`,
      );
      assert(sendMultilineResult.ok, "expected composer textarea to accept multi-line draft");
      await Bun.sleep(100);

      await evalInPage<void>(
        cdp,
        page.sessionId,
        `(() => {
          const btn = document.querySelector('[data-testid="composer-action-button"]');
          if (!(btn instanceof HTMLButtonElement)) throw new Error('missing send button');
          btn.click();
        })()`,
      );

      await waitForCondition("multi-line mobile message rendered", () =>
        evalInPage<boolean>(
          cdp,
          page.sessionId,
          `document.body.innerText.includes('Mobile keyboard send check')`,
        ),
      );
      await Bun.sleep(150);

      const afterKeyboardSend = await evalInPage<{
        distFromBottom: number;
        hasJumpBtn: boolean;
      }>(
        cdp,
        page.sessionId,
        `(() => {
          const el = document.querySelector('[data-region="thread"]');
          return {
            distFromBottom: el.scrollHeight - el.scrollTop - el.clientHeight,
            hasJumpBtn: Boolean(document.querySelector('[data-testid="jump-to-latest"]')),
          };
        })()`,
      );
      assert(
        afterKeyboardSend.distFromBottom <= 2 && !afterKeyboardSend.hasJumpBtn,
        `expected pinned at bottom after mobile multi-line send, got ${JSON.stringify(afterKeyboardSend)}`,
      );

      // Now scroll UP on mobile (unpinning), then send another message: must re-pin and follow it.
      await evalInPage<void>(
        cdp,
        page.sessionId,
        `(() => {
          const el = document.querySelector('[data-region="thread"]');
          el.scrollTop = Math.max(0, el.scrollTop - 300);
          el.dispatchEvent(new Event('scroll'));
        })()`,
      );
      await waitForCondition("jump-to-latest visible after scrolling up", () =>
        evalInPage<boolean>(
          cdp,
          page.sessionId,
          `Boolean(document.querySelector('[data-testid="jump-to-latest"]'))`,
        ),
      );

      await evalInPage<void>(
        cdp,
        page.sessionId,
        `(() => {
          const input = document.getElementById('composer-input');
          const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
          setter?.call(input, 'Scrolled-up mobile send follow check');
          input.dispatchEvent(new Event('input', { bubbles: true }));
        })()`,
      );
      await Bun.sleep(50);
      await evalInPage<void>(
        cdp,
        page.sessionId,
        `(() => {
          const btn = document.querySelector('[data-testid="composer-action-button"]');
          if (!(btn instanceof HTMLButtonElement)) throw new Error('missing send button');
          btn.click();
        })()`,
      );

      await waitForCondition("scrolled-up mobile message rendered", () =>
        evalInPage<boolean>(
          cdp,
          page.sessionId,
          `document.body.innerText.includes('Scrolled-up mobile send follow check')`,
        ),
      );
      await Bun.sleep(150);

      const afterScrolledUpSend = await evalInPage<{
        distFromBottom: number;
        hasJumpBtn: boolean;
      }>(
        cdp,
        page.sessionId,
        `(() => {
          const el = document.querySelector('[data-region="thread"]');
          return {
            distFromBottom: el.scrollHeight - el.scrollTop - el.clientHeight,
            hasJumpBtn: Boolean(document.querySelector('[data-testid="jump-to-latest"]')),
          };
        })()`,
      );
      console.log(
        `  mobile send: afterKeyboardSend dist=${afterKeyboardSend.distFromBottom.toFixed(1)}px, afterScrolledUpSend dist=${afterScrolledUpSend.distFromBottom.toFixed(1)}px`,
      );
      assert(
        afterScrolledUpSend.distFromBottom <= 2 && !afterScrolledUpSend.hasJumpBtn,
        `expected send while scrolled up to re-pin to bottom, got ${JSON.stringify(afterScrolledUpSend)}`,
      );
    } finally {
      await page.close();
    }
  } finally {
    await server.stop();
  }
}

async function main(): Promise<void> {
  const browser = await launchChrome();
  try {
    await verifyFastStream(browser.cdp);
    await verifyLongThread(browser.cdp);
    await verifyOfflineResume(browser.cdp);
    await verifyUnreadAndTwoClients(browser.cdp);
    await verifyMobileSendFollowsScroll(browser.cdp);
    console.log("\nALL 5 REAL-BROWSER SCENARIOS PASSED!");
  } finally {
    await browser.close();
  }
}

await main();
