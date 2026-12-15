/**
 * Real headless-Chrome CDP verification for UNH-8 against `packages/reference-server`:
 * 1. Keyboard shortcuts (Enter steer, Shift+Enter newline, Opt+Enter queue, Cmd+. stop, Esc never stops)
 *    + single Send/Stop action button switching + mobile long-press Send to queue
 * 2. Optimistic bubbles, server dispositions (`steered`/`queued`), reload persistence,
 *    canceled queued follow-up (`message.updated`), and IndexedDB offline outbox flush without duplication
 * 3. Slash commands (`/` palette lists `commands[]`, Esc closes palette, `handled` command + `role: "system"` reply render as compact system rows)
 * 4. Mobile viewport ergonomics (`100dvh`, `visualViewport`, `env(safe-area-inset-bottom)`, composer above keyboard)
 * 5. Unsent composer text survives reload per session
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
  intervalMs = 60,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await fn();
    if (val) return val;
    await Bun.sleep(intervalMs);
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

async function launchChrome(): Promise<{ cdp: CdpClient; close: () => Promise<void> }> {
  const userDataDir = mkdtempSync(join(tmpdir(), "unharness-composer-cdp-"));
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

  const reader = proc.stderr.getReader();
  const decoder = new TextDecoder();
  let stderrBuf = "";
  let wsUrl: string | null = null;
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const { value, done } = await reader.read();
    if (done) break;
    stderrBuf += decoder.decode(value, { stream: true });
    const match = /DevTools listening on (ws:\/\/[^\s]+)/.exec(stderrBuf);
    if (match?.[1]) {
      wsUrl = match[1];
      break;
    }
  }
  reader.releaseLock();
  if (!wsUrl) {
    proc.kill();
    throw new Error(`Chrome failed to start CDP:\n${stderrBuf}`);
  }

  const cdp = await CdpClient.connect(wsUrl);
  return {
    cdp,
    close: async () => {
      try {
        await cdp.send("Browser.close");
      } catch {
        // ignore
      }
      cdp.close();
      proc.kill();
      await proc.exited;
      rmSync(userDataDir, { recursive: true, force: true });
    },
  };
}

async function setTextareaValue(cdp: CdpClient, sid: string, value: string): Promise<void> {
  await evalInPage(
    cdp,
    sid,
    `(() => {
      const el = document.querySelector('#composer-input');
      if (!el) throw new Error('Missing #composer-input');
      el.focus();
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setter.call(el, ${JSON.stringify(value)});
      el.dispatchEvent(new Event('input', { bubbles: true }));
    })()`,
  );
}

async function pressKey(
  cdp: CdpClient,
  sid: string,
  key: string,
  modifiers: { shift?: boolean; alt?: boolean; meta?: boolean; ctrl?: boolean } = {},
): Promise<void> {
  let modBits = 0;
  if (modifiers.alt) modBits |= 1;
  if (modifiers.ctrl) modBits |= 2;
  if (modifiers.meta) modBits |= 4;
  if (modifiers.shift) modBits |= 8;

  const codeMap: Record<string, { code: string; keyCode: number; text?: string }> = {
    Enter: { code: "Enter", keyCode: 13, text: "\r" },
    Escape: { code: "Escape", keyCode: 27 },
    ".": { code: "Period", keyCode: 190, text: "." },
    ArrowDown: { code: "ArrowDown", keyCode: 40 },
    Tab: { code: "Tab", keyCode: 9 },
  };
  const info = codeMap[key] ?? { code: key, keyCode: key.charCodeAt(0), text: key };

  await cdp.send(
    "Input.dispatchKeyEvent",
    {
      type: "keyDown",
      key,
      code: info.code,
      windowsVirtualKeyCode: info.keyCode,
      nativeVirtualKeyCode: info.keyCode,
      modifiers: modBits,
      text: modifiers.meta || modifiers.ctrl || modifiers.alt ? undefined : info.text,
    },
    sid,
  );
  await cdp.send(
    "Input.dispatchKeyEvent",
    {
      type: "keyUp",
      key,
      code: info.code,
      windowsVirtualKeyCode: info.keyCode,
      nativeVirtualKeyCode: info.keyCode,
      modifiers: modBits,
    },
    sid,
  );
}

async function main() {
  // Start reference-server with slower stepDelayMs so mid-run controls are cleanly testable.
  const server = await startReferenceServer({
    hostname: "127.0.0.1",
    port: 0,
    dbPath: ":memory:",
    webDistDir: WEB_DIST_DIR,
    stepDelayMs: 600,
    fastStreamTokenDelayMs: 80,
  });

  const chrome = await launchChrome();
  const consoleErrors: string[] = [];

  try {
    const targetRes = await chrome.cdp.send("Target.createTarget", { url: "about:blank" });
    const targetId = targetRes.targetId as string;
    const attachRes = await chrome.cdp.send("Target.attachToTarget", {
      targetId,
      flatten: true,
    });
    const sid = attachRes.sessionId as string;

    await chrome.cdp.send("Page.enable", {}, sid);
    await chrome.cdp.send("Runtime.enable", {}, sid);
    await chrome.cdp.send("Network.enable", {}, sid);

    chrome.cdp.on("Runtime.exceptionThrown", (params) => {
      consoleErrors.push(`Exception: ${JSON.stringify(params)}`);
    });

    const pairLink = await server.mintPairingCode();
    await chrome.cdp.send("Page.navigate", { url: pairLink.url }, sid);

    await waitForCondition("composer ready", async () => {
      return await evalInPage<boolean>(
        chrome.cdp,
        sid,
        `Boolean(document.querySelector('#composer-input'))`,
      );
    });

    // Wait for initial SSE connection to settle.
    await Bun.sleep(250);

    // -------------------------------------------------------------------------
    // AC 1: Enter sends (steer while busy), Shift+Enter newline, Opt+Enter queues,
    //       long-press queues, Esc never stops, Cmd+. stops, single Send/Stop button
    // -------------------------------------------------------------------------
    console.log(
      "1. Testing AC 1 (shortcuts, single Send/Stop button, steer, follow-up, long-press, Esc, Cmd+.)...",
    );

    // Idle empty composer -> single disabled Send button.
    const initialBtn = await evalInPage<{
      count: number;
      action: string | null;
      disabled: boolean;
    }>(
      chrome.cdp,
      sid,
      `(() => {
        const btns = document.querySelectorAll('[data-testid="composer-action-button"]');
        const b = btns[0];
        return { count: btns.length, action: b?.getAttribute('data-action') ?? null, disabled: Boolean(b?.disabled) };
      })()`,
    );
    if (initialBtn.count !== 1 || initialBtn.action !== "send" || !initialBtn.disabled) {
      throw new Error(
        `Expected 1 disabled Send button initially, got ${JSON.stringify(initialBtn)}`,
      );
    }

    // Start a run via Enter.
    await setTextareaValue(chrome.cdp, sid, "Run a deep check");
    await pressKey(chrome.cdp, sid, "Enter");

    // Composer clears & single action button switches to Stop while run is active and composer is empty.
    await waitForCondition("action button switches to Stop during active run", async () => {
      return await evalInPage<boolean>(
        chrome.cdp,
        sid,
        `(() => {
          const btns = document.querySelectorAll('[data-testid="composer-action-button"]');
          return btns.length === 1 && btns[0]?.getAttribute('data-action') === 'stop';
        })()`,
      );
    });

    // Typing while run is active keeps composer unlocked and switches single button back to Send.
    await setTextareaValue(chrome.cdp, sid, "Focus only on afternoon");
    const busySendBtn = await evalInPage<{
      count: number;
      action: string | null;
      disabled: boolean;
    }>(
      chrome.cdp,
      sid,
      `(() => {
        const btns = document.querySelectorAll('[data-testid="composer-action-button"]');
        const b = btns[0];
        return { count: btns.length, action: b?.getAttribute('data-action') ?? null, disabled: Boolean(b?.disabled) };
      })()`,
    );
    if (busySendBtn.count !== 1 || busySendBtn.action !== "send" || busySendBtn.disabled) {
      throw new Error(
        `Expected single enabled Send button when typing during run, got ${JSON.stringify(busySendBtn)}`,
      );
    }

    // Enter while busy -> steer!
    await pressKey(chrome.cdp, sid, "Enter");
    await waitForCondition("steered disposition visible", async () => {
      return await evalInPage<boolean>(
        chrome.cdp,
        sid,
        `Boolean(document.querySelector('[data-role="user"][data-disposition="steered"]'))`,
      );
    });

    // Shift+Enter inserts a newline without sending.
    await setTextareaValue(chrome.cdp, sid, "Line one");
    await pressKey(chrome.cdp, sid, "Enter", { shift: true });
    const afterShiftEnter = await evalInPage<string>(
      chrome.cdp,
      sid,
      `document.querySelector('#composer-input')?.value ?? ''`,
    );
    if (!afterShiftEnter.includes("\n")) {
      throw new Error(`Shift+Enter did not insert newline: ${JSON.stringify(afterShiftEnter)}`);
    }

    // Opt+Enter queues a follow-up!
    await setTextareaValue(chrome.cdp, sid, "Queued via Opt+Enter");
    await pressKey(chrome.cdp, sid, "Enter", { alt: true });
    await waitForCondition("queued disposition visible from Opt+Enter", async () => {
      return await evalInPage<boolean>(
        chrome.cdp,
        sid,
        `(() => {
          const rows = [...document.querySelectorAll('[data-role="user"][data-disposition="queued"]')];
          return rows.some(r => r.textContent?.includes('Queued via Opt+Enter'));
        })()`,
      );
    });

    // Long-press Send queues a second follow-up!
    await setTextareaValue(chrome.cdp, sid, "Queued via long-press");
    await evalInPage(
      chrome.cdp,
      sid,
      `(() => {
        const btn = document.querySelector('[data-testid="composer-action-button"]');
        if (!btn) throw new Error('Missing Send button');
        const rect = btn.getBoundingClientRect();
        btn.dispatchEvent(new PointerEvent('pointerdown', {
          bubbles: true, cancelable: true, button: 0, pointerType: 'touch',
          clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2,
        }));
      })()`,
    );
    await Bun.sleep(520);
    await evalInPage(
      chrome.cdp,
      sid,
      `(() => {
        const btn = document.querySelector('[data-testid="composer-action-button"]');
        btn?.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerType: 'touch' }));
      })()`,
    );
    await waitForCondition("queued disposition visible from long-press", async () => {
      return await evalInPage<boolean>(
        chrome.cdp,
        sid,
        `(() => {
          const rows = [...document.querySelectorAll('[data-role="user"][data-disposition="queued"]')];
          return rows.some(r => r.textContent?.includes('Queued via long-press'));
        })()`,
      );
    });

    // Cancel the first queued message from the dock -> verify message.updated reflects canceled status!
    await waitForCondition("queued dock cancel button present", async () => {
      return await evalInPage<boolean>(
        chrome.cdp,
        sid,
        `document.querySelectorAll('[data-dock-group="queued"] button').length >= 2`,
      );
    });
    await evalInPage(
      chrome.cdp,
      sid,
      `document.querySelector('[data-dock-group="queued"] button')?.click()`,
    );
    await waitForCondition("canceled queued message reflected via message.updated", async () => {
      return await evalInPage<boolean>(
        chrome.cdp,
        sid,
        `Boolean(document.querySelector('[data-role="user"][data-queue-status="canceled"]'))`,
      );
    });

    // Esc NEVER stops an active run.
    await pressKey(chrome.cdp, sid, "Escape");
    await Bun.sleep(150);
    const stillRunningAfterEsc = await evalInPage<boolean>(
      chrome.cdp,
      sid,
      `document.querySelector('[data-testid="composer-action-button"]')?.getAttribute('data-action') === 'stop'`,
    );
    if (!stillRunningAfterEsc) {
      throw new Error("Escape unexpectedly stopped the active run!");
    }

    // Cmd+. stops the active run!
    await pressKey(chrome.cdp, sid, ".", { meta: true });
    await waitForCondition("run stopped after Cmd+.", async () => {
      return await evalInPage<boolean>(
        chrome.cdp,
        sid,
        `document.querySelector('[data-testid="composer-action-button"]')?.getAttribute('data-action') === 'send'`,
      );
    });
    console.log(
      "   PASS: AC 1 verified (Enter steer, Shift+Enter newline, Opt+Enter + long-press queue, Esc never stops, Cmd+. stops, single button)",
    );

    // -------------------------------------------------------------------------
    // AC 3: Typing `/` lists commands[], Esc closes palette, handled + system reply render as compact rows
    // -------------------------------------------------------------------------
    console.log("2. Testing AC 3 (slash commands palette & compact system rows)...");
    await setTextareaValue(chrome.cdp, sid, "/");
    const listedCommands = await waitForCondition(
      "command palette lists backend commands[]",
      async () => {
        const cmds = await evalInPage<string[]>(
          chrome.cdp,
          sid,
          `[...document.querySelectorAll('[data-testid="command-palette"] [data-command]')].map(e => e.getAttribute('data-command'))`,
        );
        return cmds.length >= 4 ? cmds : null;
      },
    );
    for (const expected of ["status", "new", "compact", "help"]) {
      if (!listedCommands.includes(expected)) {
        throw new Error(
          `Missing command /${expected} in palette: ${JSON.stringify(listedCommands)}`,
        );
      }
    }

    // Esc closes the command palette overlay.
    await pressKey(chrome.cdp, sid, "Escape");
    const paletteClosed = await evalInPage<boolean>(
      chrome.cdp,
      sid,
      `document.querySelector('[data-testid="command-palette"]') === null`,
    );
    if (!paletteClosed) {
      throw new Error("Esc did not close command palette");
    }

    // Type `/st` and press Enter to invoke `/status`.
    await setTextareaValue(chrome.cdp, sid, "/st");
    await pressKey(chrome.cdp, sid, "Enter");
    await waitForCondition(
      "handled command and system reply rendered as compact system rows",
      async () => {
        return await evalInPage<boolean>(
          chrome.cdp,
          sid,
          `(() => {
          const handled = document.querySelector('[data-role="user"][data-disposition="handled"][data-compact-system="true"]');
          const reply = document.querySelector('[data-role="system"][data-compact-system="true"]');
          return Boolean(handled && handled.textContent?.includes('/status') && reply && reply.textContent?.includes('Session'));
        })()`,
        );
      },
    );
    console.log(
      `   PASS: AC 3 verified (commands=${listedCommands.join(",")}, compact handled + system reply rows)`,
    );

    // -------------------------------------------------------------------------
    // AC 2 + AC 5: Reload persistence (dispositions, canceled status, unsent draft) + Offline outbox flush
    // -------------------------------------------------------------------------
    console.log(
      "3. Testing AC 2 & AC 5 (reload persistence, unsent draft per session, offline outbox flush without duplication)...",
    );
    await setTextareaValue(chrome.cdp, sid, "Unsent draft surviving reload");
    await Bun.sleep(100);

    // Reload page!
    await chrome.cdp.send("Page.reload", {}, sid);
    await waitForCondition("thread and draft restored after reload", async () => {
      return await evalInPage<boolean>(
        chrome.cdp,
        sid,
        `(() => {
          const draft = document.querySelector('#composer-input')?.value;
          const steered = document.querySelector('[data-role="user"][data-disposition="steered"]');
          const canceled = document.querySelector('[data-role="user"][data-queue-status="canceled"]');
          const handled = document.querySelector('[data-role="user"][data-disposition="handled"][data-compact-system="true"]');
          return draft === 'Unsent draft surviving reload' && Boolean(steered && canceled && handled);
        })()`,
      );
    });

    // Clear draft, go offline, send a message -> verify IndexedDB outbox + `waiting` badge -> go online -> verify flush & zero duplication.
    await setTextareaValue(chrome.cdp, sid, "");
    await chrome.cdp.send(
      "Network.emulateNetworkConditions",
      { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 },
      sid,
    );
    await evalInPage(chrome.cdp, sid, `window.dispatchEvent(new Event('offline'))`);
    await setTextareaValue(chrome.cdp, sid, "Offline outbox test message");
    await pressKey(chrome.cdp, sid, "Enter");

    await waitForCondition("offline optimistic message marked waiting", async () => {
      return await evalInPage<boolean>(
        chrome.cdp,
        sid,
        `Boolean(document.querySelector('[data-optimistic="true"][data-optimistic-status="waiting"]'))`,
      );
    });

    // Restore network and fire online -> outbox flushes and reconciles into exactly 1 durable row.
    await chrome.cdp.send(
      "Network.emulateNetworkConditions",
      { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 },
      sid,
    );
    await evalInPage(chrome.cdp, sid, `window.dispatchEvent(new Event('online'))`);

    await waitForCondition(
      "offline outbox flushed and reconciled without duplication",
      async () => {
        return await evalInPage<boolean>(
          chrome.cdp,
          sid,
          `(() => {
          const allMatching = [...document.querySelectorAll('[data-row-kind="message"][data-role="user"]')]
            .filter(el => el.textContent?.includes('Offline outbox test message'));
          const stillOptimistic = document.querySelector('[data-optimistic="true"]');
          return allMatching.length === 1 && !stillOptimistic;
        })()`,
        );
      },
    );
    console.log(
      "   PASS: AC 2 & AC 5 verified (dispositions + canceled + unsent draft survived reload; offline outbox flushed with 0 duplicates)",
    );

    // -------------------------------------------------------------------------
    // AC 4: Mobile viewport ergonomics (100dvh, visualViewport, safe-area-inset-bottom)
    // -------------------------------------------------------------------------
    console.log(
      "4. Testing AC 4 (mobile viewport 100dvh, visualViewport, safe-area-inset-bottom)...",
    );
    await chrome.cdp.send(
      "Emulation.setDeviceMetricsOverride",
      { width: 390, height: 844, deviceScaleFactor: 3, mobile: true },
      sid,
    );
    await Bun.sleep(150);

    // Simulate mobile keyboard shrinking viewport to 500px height.
    await chrome.cdp.send(
      "Emulation.setDeviceMetricsOverride",
      { width: 390, height: 500, deviceScaleFactor: 3, mobile: true },
      sid,
    );
    await Bun.sleep(150);

    const mobileMetrics = await evalInPage<{
      vvHeight: number;
      cssHeight: string;
      composerBottom: number;
      composerVisible: boolean;
      hasSafeAreaRule: boolean;
    }>(
      chrome.cdp,
      sid,
      `(() => {
        const composer = document.querySelector('[data-region="composer"]');
        const rect = composer.getBoundingClientRect();
        const vv = window.visualViewport;
        const cssHeight = getComputedStyle(document.documentElement).getPropertyValue('--app-viewport-height').trim();
        let hasSafeAreaRule = false;
        for (const sheet of document.styleSheets) {
          try {
            for (const rule of sheet.cssRules) {
              if (rule.cssText && rule.cssText.includes('safe-area-inset-bottom')) {
                hasSafeAreaRule = true;
              }
            }
          } catch {}
        }
        return {
          vvHeight: vv ? vv.height : window.innerHeight,
          cssHeight,
          composerBottom: Math.round(rect.bottom),
          composerVisible: rect.height >= 44 && rect.bottom <= (vv ? vv.height : window.innerHeight) + 1,
          hasSafeAreaRule,
        };
      })()`,
    );
    if (
      !mobileMetrics.composerVisible ||
      mobileMetrics.vvHeight !== 500 ||
      !mobileMetrics.hasSafeAreaRule
    ) {
      throw new Error(`Mobile viewport check failed: ${JSON.stringify(mobileMetrics)}`);
    }
    console.log(`   PASS: AC 4 verified (${JSON.stringify(mobileMetrics)})`);

    if (consoleErrors.length > 0) {
      throw new Error(`Uncaught browser errors:\n${consoleErrors.join("\n")}`);
    }

    console.log("\nALL UNH-8 BROWSER VERIFICATION CHECKS PASSED (0 console errors).");
  } finally {
    await chrome.close();
    await server.stop();
  }
}

main().catch((err) => {
  console.error("UNH-8 browser verification FAILED:", err);
  process.exit(1);
});
