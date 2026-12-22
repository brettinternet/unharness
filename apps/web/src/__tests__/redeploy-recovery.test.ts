import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  CHUNK_RELOAD_COOLDOWN_MS,
  CHUNK_RELOAD_STORAGE_KEY,
  canAutoReload,
  isChunkLoadError,
  recoverFromChunkError,
} from "../lib/recovery";

function createSwHarness(options: {
  hasActiveWorker?: boolean;
  openWindowCount?: number;
  fetchImpl?: (input: RequestInfo | URL) => Promise<Response>;
}) {
  const swPath = resolve(import.meta.dirname, "../../public/sw.js");
  const swSource = readFileSync(swPath, "utf8");
  const listeners = new Map<string, Array<(event: unknown) => void>>();
  const buckets = new Map<string, Map<string, Response>>();
  let skipWaitingCount = 0;

  const memoryCaches = {
    buckets,
    async open(name: string) {
      let bucket = buckets.get(name);
      if (!bucket) {
        bucket = new Map<string, Response>();
        buckets.set(name, bucket);
      }
      return {
        async addAll(urls: string[]) {
          for (const url of urls) {
            bucket.set(url, new Response(`cached:${url}`, { status: 200 }));
          }
        },
        async put(req: RequestInfo | URL, res: Response) {
          const key = typeof req === "string" ? req : req instanceof URL ? req.pathname : req.url;
          bucket.set(key, res);
        },
        async match(req: RequestInfo | URL) {
          const key = typeof req === "string" ? req : req instanceof URL ? req.pathname : req.url;
          const found = bucket.get(key);
          return found ? found.clone() : undefined;
        },
      };
    },
    async keys() {
      return Array.from(buckets.keys());
    },
    async delete(name: string) {
      return buckets.delete(name);
    },
  };

  const mockSelf = {
    location: new URL("https://agent.example.test/sw.js"),
    registration: {
      active: options.hasActiveWorker ? { state: "activated" } : null,
    },
    addEventListener(type: string, fn: (event: unknown) => void) {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    skipWaiting: async () => {
      skipWaitingCount += 1;
    },
    clients: {
      claim: async () => {},
      matchAll: async () =>
        Array.from({ length: options.openWindowCount ?? 0 }, (_, idx) => ({
          id: `win-${idx}`,
          url: "https://agent.example.test/",
        })),
    },
  };

  const mockFetch =
    options.fetchImpl ??
    (async () =>
      new Response("<html>ok</html>", { status: 200, headers: { "content-type": "text/html" } }));

  const runner = new Function("self", "caches", "fetch", swSource);
  runner(mockSelf, memoryCaches, mockFetch);

  return {
    listeners,
    memoryCaches,
    getSkipWaitingCount: () => skipWaitingCount,
  };
}

function createMemoryStorage(): Pick<Storage, "getItem" | "setItem"> {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

describe("Redeploy recovery: service worker and stale-chunk handling", () => {
  test("sw.js serves cached app shell on 502/503 navigate responses during container redeploy", async () => {
    const harness = createSwHarness({
      fetchImpl: async () => new Response("Bad Gateway", { status: 502 }),
    });

    const cache = await harness.memoryCaches.open("unharness-shell-dev");
    await cache.put(
      "/index.html",
      new Response("<!doctype html><div id='root'>cached-shell</div>", {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
    );

    const request = {
      url: "https://agent.example.test/s/main",
      method: "GET",
      mode: "navigate",
    };

    const responsePromises: Array<Promise<Response>> = [];
    for (const handler of harness.listeners.get("fetch") ?? []) {
      handler({
        request,
        respondWith(p: Promise<Response> | Response) {
          responsePromises.push(Promise.resolve(p));
        },
        waitUntil() {},
      });
    }

    const firstResponse = responsePromises[0];
    if (!firstResponse) {
      throw new Error("Expected sw.js fetch handler to respond to navigate request");
    }
    const res = await firstResponse;
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("cached-shell");
  });

  test("sw.js defers skipWaiting when an active worker controls open tabs and activates on message", async () => {
    const withOpenTab = createSwHarness({
      hasActiveWorker: true,
      openWindowCount: 1,
    });

    const installPromises: Promise<unknown>[] = [];
    for (const handler of withOpenTab.listeners.get("install") ?? []) {
      handler({
        waitUntil(p: Promise<unknown>) {
          installPromises.push(Promise.resolve(p));
        },
      });
    }
    await Promise.all(installPromises);
    expect(withOpenTab.getSkipWaitingCount()).toBe(0);

    for (const handler of withOpenTab.listeners.get("message") ?? []) {
      handler({ data: { type: "unharness:skip-waiting" } });
    }
    expect(withOpenTab.getSkipWaitingCount()).toBe(1);

    // When no window clients are open, install activates immediately.
    const noOpenTabs = createSwHarness({
      hasActiveWorker: true,
      openWindowCount: 0,
    });
    const noTabPromises: Promise<unknown>[] = [];
    for (const handler of noOpenTabs.listeners.get("install") ?? []) {
      handler({
        waitUntil(p: Promise<unknown>) {
          noTabPromises.push(Promise.resolve(p));
        },
      });
    }
    await Promise.all(noTabPromises);
    expect(noTabPromises.length).toBe(1);
    expect(noOpenTabs.getSkipWaitingCount()).toBe(1);
  });

  test("isChunkLoadError identifies Safari, Chromium, Firefox, and Vite preload failures without false positives", () => {
    expect(isChunkLoadError(new TypeError("Importing a module script failed."))).toBe(true);
    expect(isChunkLoadError(new TypeError("Load failed"))).toBe(true);
    expect(
      isChunkLoadError(
        new TypeError(
          "Failed to fetch dynamically imported module: https://agent.example.test/assets/foo.js",
        ),
      ),
    ).toBe(true);
    expect(isChunkLoadError(new Error("error loading dynamically imported module"))).toBe(true);
    expect(isChunkLoadError(new Error("Unable to preload CSS for assets/index.css"))).toBe(true);

    expect(isChunkLoadError(new Error("Cannot read properties of undefined"))).toBe(false);
    expect(isChunkLoadError(null)).toBe(false);
  });

  test("recoverFromChunkError polls while origin returns 502/network error, reloads once reachable, and enforces cooldown", async () => {
    const storage = createMemoryStorage();
    let probeCalls = 0;
    let waitingCalls = 0;
    let reloadCalls = 0;
    let exhaustedCalls = 0;

    const fetchFn = async () => {
      probeCalls += 1;
      if (probeCalls === 1) {
        throw new TypeError("Network error");
      }
      if (probeCalls === 2) {
        return new Response("Bad Gateway", { status: 502 });
      }
      // 401 or 200 both prove the container is back online and serving USP.
      return new Response("Unauthorized", { status: 401 });
    };

    const stop = recoverFromChunkError({
      origin: "https://agent.example.test",
      fetchFn,
      storage,
      backoffStepsMs: [5, 5],
      checkUpdate: async () => {},
      activateWaiting: () => false,
      reload: () => {
        reloadCalls += 1;
      },
      onWaiting: () => {
        waitingCalls += 1;
      },
      onExhausted: () => {
        exhaustedCalls += 1;
      },
    });

    await new Promise((r) => setTimeout(r, 80));
    stop();

    expect(probeCalls).toBe(3);
    expect(waitingCalls).toBe(1);
    expect(reloadCalls).toBe(1);
    expect(exhaustedCalls).toBe(0);
    expect(canAutoReload(Date.now(), storage)).toBe(false);

    // Immediate second failure within the cooldown must not loop-reload; it reports exhausted.
    let secondReloads = 0;
    let secondExhausted = 0;
    const stopSecond = recoverFromChunkError({
      origin: "https://agent.example.test",
      fetchFn: async () => new Response("{}", { status: 200 }),
      storage,
      backoffStepsMs: [5],
      checkUpdate: async () => {},
      activateWaiting: () => false,
      reload: () => {
        secondReloads += 1;
      },
      onExhausted: () => {
        secondExhausted += 1;
      },
    });

    await new Promise((r) => setTimeout(r, 40));
    stopSecond();

    expect(secondReloads).toBe(0);
    expect(secondExhausted).toBe(1);

    // After the cooldown elapses, auto-reload is permitted again.
    const storedTs = Number(storage.getItem(CHUNK_RELOAD_STORAGE_KEY));
    expect(canAutoReload(storedTs + CHUNK_RELOAD_COOLDOWN_MS + 1, storage)).toBe(true);
  });
});
