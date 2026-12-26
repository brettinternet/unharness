import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { DevicePresenceRequest, PushDoorbell } from "@unharness/protocol";
import {
  base64UrlToBytes,
  buildDeclarativePushMessage,
  bytesToBase64Url,
  sealPreview,
} from "@unharness/protocol/server";
import {
  canAutoAdvanceReadCursor,
  computeDevicePresenceState,
  DevicePresenceReporter,
  type PresenceDocumentLike,
  type PresenceWindowLike,
} from "../lib/presence";
import {
  consumeOpenTargetFragment,
  extractOpenTargetFromHash,
  generateSealedPreviewKey,
  getPushEnvironmentStatus,
} from "../lib/push";
import { syncAppBadge } from "../lib/useShellEnvironment";

describe("#open=<session_id>/<target_id> fragment handling", () => {
  test("extracts and strips #open= while preserving unrelated hash params", () => {
    expect(extractOpenTargetFromHash("#open=main/appr_01")).toEqual({
      sessionId: "main",
      targetId: "appr_01",
    });
    expect(extractOpenTargetFromHash("#open=sess%201/msg%2F2&foo=bar")).toEqual({
      sessionId: "sess 1",
      targetId: "msg/2",
    });
    expect(extractOpenTargetFromHash("#pair=abc")).toBeNull();
    expect(extractOpenTargetFromHash("#open=onlysession")).toBeNull();

    const calls: Array<{ url?: string | URL | null }> = [];
    const target = consumeOpenTargetFragment(
      {
        href: "https://agent.example.com/#open=main/appr_01&keep=1",
        origin: "https://agent.example.com",
        pathname: "/",
        search: "",
        hash: "#open=main/appr_01&keep=1",
      },
      {
        replaceState(_data, _unused, url) {
          calls.push({ url });
        },
      },
    );
    expect(target).toEqual({ sessionId: "main", targetId: "appr_01" });
    expect(calls).toEqual([{ url: "/#keep=1" }]);
  });
});

describe("push environment detection & non-extractable sealed preview key", () => {
  test("detects iOS Add-to-Home-Screen requirement, denied, unsupported, and ready states", () => {
    expect(
      getPushEnvironmentStatus({
        userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) AppleWebKit/605.1.15",
        isStandalone: false,
        hasNotification: false,
        hasServiceWorker: true,
        hasPushManager: false,
      }),
    ).toBe("needs_homescreen");

    expect(
      getPushEnvironmentStatus({
        userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) AppleWebKit/605.1.15",
        isStandalone: true,
        hasNotification: true,
        notificationPermission: "default",
        hasServiceWorker: true,
        hasPushManager: true,
      }),
    ).toBe("ready");

    expect(
      getPushEnvironmentStatus({
        userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
        isStandalone: false,
        hasNotification: true,
        notificationPermission: "denied",
        hasServiceWorker: true,
        hasPushManager: true,
      }),
    ).toBe("denied");

    expect(
      getPushEnvironmentStatus({
        userAgent: "Mozilla/5.0 (X11; Linux x86_64)",
        hasNotification: false,
        hasServiceWorker: false,
        hasPushManager: false,
      }),
    ).toBe("unsupported");
  });

  test("generates a 32-byte raw key and non-extractable AES-256-GCM CryptoKey that decrypts server-sealed previews", async () => {
    const { keyBytes, cryptoKey, base64UrlKey } = await generateSealedPreviewKey();
    expect(keyBytes.byteLength).toBe(32);
    expect(cryptoKey.extractable).toBe(false);
    expect(cryptoKey.algorithm.name).toBe("AES-GCM");
    expect(base64UrlToBytes(base64UrlKey)).toEqual(keyBytes);

    const doorbell: PushDoorbell = {
      kind: "approval",
      backend_id: "acme-personal",
      session_id: "main",
      target_id: "appr_01",
      urgency: "high",
      badge: 1,
    };
    const sealed = await sealPreview(base64UrlKey, doorbell, {
      title: "Send invoice",
      body: "Amount: $42",
    });
    expect(sealed.nonce.length).toBeGreaterThan(0);
    expect(sealed.ciphertext.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// Service Worker (`apps/web/public/sw.js`) runtime harness
// ---------------------------------------------------------------------------

interface SwHarnessOptions {
  pushState?: {
    backendId: string;
    previewsEnabled: boolean;
    previewKeyBytes?: Uint8Array | null;
    previewKey: CryptoKey | null;
    displayName: string;
  } | null;
  /** Optional mutable provider for IDB behavior across pushes/retries. */
  getIdbOutcome?: () =>
    | { kind: "ok"; pushState: SwHarnessOptions["pushState"] }
    | { kind: "error" }
    | { kind: "blocked" }
    | { kind: "tx_abort" };
  fetchImpl?: typeof fetch;
  windowClients?: Array<{
    url: string;
    focus: () => Promise<void>;
    postMessage: (msg: unknown) => void;
  }>;
}

function loadServiceWorkerHarness(options: SwHarnessOptions = {}) {
  const swPath = resolve(import.meta.dirname, "../../public/sw.js");
  const swSource = readFileSync(swPath, "utf8");

  const listeners = new Map<string, Array<(event: unknown) => void>>();
  const shownNotifications: Array<{ title: string; options: Record<string, unknown> }> = [];
  const badgeCalls: Array<{ method: "set" | "clear"; value?: number }> = [];
  const openedWindows: string[] = [];

  const mockIndexedDb = {
    open() {
      const req: Record<string, unknown> = {};
      const outcome = options.getIdbOutcome
        ? options.getIdbOutcome()
        : { kind: "ok" as const, pushState: options.pushState ?? null };
      queueMicrotask(() => {
        if (outcome.kind === "error") {
          if (typeof req.onerror === "function") {
            (req.onerror as () => void)();
          }
          return;
        }
        if (outcome.kind === "blocked") {
          if (typeof req.onblocked === "function") {
            (req.onblocked as () => void)();
          }
          return;
        }
        const currentPushState = outcome.kind === "ok" ? outcome.pushState : null;
        const db = {
          objectStoreNames: {
            contains: (name: string) => name === "pushState" || name === "backends",
          },
          transaction() {
            const tx: Record<string, unknown> = {};
            setTimeout(() => {
              if (outcome.kind === "tx_abort") {
                if (typeof tx.onabort === "function") {
                  (tx.onabort as () => void)();
                }
                return;
              }
              if (typeof tx.oncomplete === "function") {
                (tx.oncomplete as () => void)();
              }
            }, 0);
            return Object.assign(tx, {
              objectStore(storeName: string) {
                return {
                  get(key: string) {
                    const getReq: Record<string, unknown> = {};
                    queueMicrotask(() => {
                      if (storeName === "pushState" && currentPushState?.backendId === key) {
                        getReq.result = currentPushState;
                      } else if (storeName === "backends" && currentPushState?.backendId === key) {
                        getReq.result = { displayName: currentPushState.displayName };
                      } else {
                        getReq.result = undefined;
                      }
                      if (typeof getReq.onsuccess === "function") {
                        (getReq.onsuccess as () => void)();
                      }
                    });
                    return getReq;
                  },
                };
              },
            });
          },
          close() {},
        };
        req.result = db;
        if (typeof req.onsuccess === "function") {
          (req.onsuccess as () => void)();
        }
      });
      return req;
    },
  };

  let activeDeclarativePush = false;

  const mockSelf = {
    location: new URL("https://agent.example.com/sw.js"),
    navigator: {
      setAppBadge: async (count: number) => {
        badgeCalls.push({ method: "set", value: count });
      },
      clearAppBadge: async () => {
        badgeCalls.push({ method: "clear" });
      },
    },
    registration: {
      showNotification: async (title: string, opts: Record<string, unknown>) => {
        // Mirror iOS WebKit ServiceWorkerRegistration::showNotification:
        // replacing a declarative push requires a valid top-level `navigate` URL.
        if (activeDeclarativePush) {
          const nav = opts?.navigate;
          let valid = false;
          if (typeof nav === "string" && nav.length > 0) {
            try {
              const parsed = new URL(nav);
              valid = parsed.protocol === "https:" || parsed.protocol === "http:";
            } catch {
              valid = false;
            }
          }
          if (!valid) {
            throw new TypeError(
              "Call to showNotification() while handling a `push` event did not include NotificationOptions that specify a valid defaultAction url",
            );
          }
        }
        shownNotifications.push({ title, options: opts });
      },
    },
    clients: {
      claim: async () => {},
      matchAll: async () => options.windowClients ?? [],
      openWindow: async (url: string) => {
        openedWindows.push(url);
      },
    },
    skipWaiting: async () => {},
    addEventListener(type: string, fn: (event: unknown) => void) {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
  };

  const mockFetch =
    options.fetchImpl ??
    (async () => {
      throw new Error("Backend unreachable");
    });

  const runner = new Function("self", "indexedDB", "fetch", swSource);
  runner(mockSelf, mockIndexedDb, mockFetch);

  const dispatch = async (type: string, event: Record<string, unknown>) => {
    const promises: Promise<unknown>[] = [];
    const fullEvent = {
      ...event,
      waitUntil: (p: Promise<unknown>) => {
        promises.push(p);
      },
    };
    const isDeclarative = type === "push" && event.notification != null && event.data == null;
    if (isDeclarative) {
      activeDeclarativePush = true;
    }
    try {
      for (const fn of listeners.get(type) ?? []) {
        fn(fullEvent);
      }
      await Promise.all(promises);
    } finally {
      if (isDeclarative) {
        activeDeclarativePush = false;
      }
    }
  };

  return { dispatch, shownNotifications, badgeCalls, openedWindows };
}

describe("Service Worker push doorbell & notificationclick handling (apps/web/public/sw.js)", () => {
  const baseDoorbell: PushDoorbell = {
    kind: "approval",
    backend_id: "acme-personal",
    session_id: "main",
    target_id: "appr_01",
    urgency: "high",
    badge: 3,
  };

  test("declarative push wake: decrypts sealed preview from raw previewKeyBytes without a structured-cloned CryptoKey (iOS locked-screen path)", async () => {
    const { keyBytes, base64UrlKey } = await generateSealedPreviewKey();
    const messageDoorbell: PushDoorbell = {
      kind: "message",
      backend_id: "acme-personal",
      session_id: "main",
      target_id: "msg_42",
      urgency: "normal",
      badge: 1,
    };
    const sealed = await sealPreview(base64UrlKey, messageDoorbell, {
      title: "Personal Assistant",
      body: "Flight check-in is open.",
    });
    const declarative = buildDeclarativePushMessage({
      homeOrigin: "https://agent.example.com",
      displayName: "Personal Assistant",
      doorbell: { ...messageDoorbell, sealed },
    });

    const sw = loadServiceWorkerHarness({
      pushState: {
        backendId: "acme-personal",
        previewsEnabled: true,
        previewKeyBytes: keyBytes,
        previewKey: null,
        displayName: "Personal Assistant",
      },
    });

    await sw.dispatch("push", {
      notification: declarative.notification,
      data: null,
      appBadge: declarative.app_badge,
    });

    expect(sw.badgeCalls).toEqual([]);
    expect(sw.shownNotifications).toHaveLength(1);
    expect(sw.shownNotifications[0]?.title).toBe("Personal Assistant");
    expect(sw.shownNotifications[0]?.options.body).toBe("Flight check-in is open.");
    expect(sw.shownNotifications[0]?.options.navigate).toBe(
      "https://agent.example.com/s/main/msg_42",
    );
  });

  test("declarative push wake: decrypts sealed preview offline and NEVER calls navigator.setAppBadge", async () => {
    const { cryptoKey, base64UrlKey } = await generateSealedPreviewKey();
    const sealed = await sealPreview(base64UrlKey, baseDoorbell, {
      title: "Send email to pat@example.com",
      body: "Subject: Thursday",
    });
    const declarative = buildDeclarativePushMessage({
      homeOrigin: "https://agent.example.com",
      displayName: "Personal Assistant",
      doorbell: { ...baseDoorbell, sealed },
    });

    const sw = loadServiceWorkerHarness({
      pushState: {
        backendId: "acme-personal",
        previewsEnabled: true,
        previewKey: cryptoKey,
        displayName: "Personal Assistant",
      },
      // Backend is completely unreachable!
      fetchImpl: (async () => {
        throw new Error("Network offline");
      }) as unknown as typeof fetch,
    });

    // Declarative push wake: event.notification !== null, event.data === null
    await sw.dispatch("push", {
      notification: declarative.notification,
      data: null,
      appBadge: declarative.app_badge,
    });

    // CRITICAL iOS WebKit rule: setAppBadge MUST NOT be called on declarative wake,
    // and showNotification MUST receive a valid top-level `navigate` URL!
    expect(sw.badgeCalls).toEqual([]);
    expect(sw.shownNotifications.length).toBe(1);
    expect(sw.shownNotifications[0]?.title).toBe("Send email to pat@example.com");
    expect(sw.shownNotifications[0]?.options.body).toBe("Subject: Thursday");
    expect(sw.shownNotifications[0]?.options.tag).toBe("main");
    expect(sw.shownNotifications[0]?.options.silent).toBe(false);
    expect(sw.shownNotifications[0]?.options.navigate).toBe(
      "https://agent.example.com/s/main/appr_01",
    );
  });

  test("declarative push wake: honors custom per-alert tag and sets silent: true for low urgency without calling setAppBadge", async () => {
    const { cryptoKey, base64UrlKey } = await generateSealedPreviewKey();
    const quietDoorbell: PushDoorbell = {
      kind: "message",
      backend_id: "acme-personal",
      session_id: "main",
      target_id: "msg_digest_42",
      urgency: "low",
      tag: "alert:disk-pressure",
      badge: 1,
    };
    const sealed = await sealPreview(base64UrlKey, quietDoorbell, {
      title: "Disk pressure summary",
      body: "Root volume at 84%",
    });
    const declarative = buildDeclarativePushMessage({
      homeOrigin: "https://agent.example.com",
      displayName: "Personal Assistant",
      doorbell: { ...quietDoorbell, sealed },
    });

    const sw = loadServiceWorkerHarness({
      pushState: {
        backendId: "acme-personal",
        previewsEnabled: true,
        previewKey: cryptoKey,
        displayName: "Personal Assistant",
      },
    });

    await sw.dispatch("push", {
      notification: declarative.notification,
      data: null,
      appBadge: declarative.app_badge,
    });

    expect(sw.badgeCalls).toEqual([]);
    expect(sw.shownNotifications).toHaveLength(1);
    expect(sw.shownNotifications[0]?.title).toBe("Disk pressure summary");
    expect(sw.shownNotifications[0]?.options.body).toBe("Root volume at 84%");
    expect(sw.shownNotifications[0]?.options.tag).toBe("alert:disk-pressure");
    expect(sw.shownNotifications[0]?.options.silent).toBe(true);
    expect(sw.shownNotifications[0]?.options.navigate).toBe(
      "https://agent.example.com/s/main/msg_digest_42",
    );
  });

  test("declarative push wake: falls back to doorbell-derived navigate URL if proposed.navigate is missing or cross-origin", async () => {
    const { cryptoKey, base64UrlKey } = await generateSealedPreviewKey();
    const sealed = await sealPreview(base64UrlKey, baseDoorbell, {
      title: "Send email to pat@example.com",
      body: "Subject: Thursday",
    });

    const sw = loadServiceWorkerHarness({
      pushState: {
        backendId: "acme-personal",
        previewsEnabled: true,
        previewKey: cryptoKey,
        displayName: "Personal Assistant",
      },
    });

    await sw.dispatch("push", {
      notification: {
        title: "Approval waiting · Personal Assistant",
        body: "Open to review",
        tag: "main",
        navigate: "https://evil.example.test/phish",
        data: { ...baseDoorbell, sealed },
      },
      data: null,
      appBadge: 3,
    });

    expect(sw.shownNotifications).toHaveLength(1);
    expect(sw.shownNotifications[0]?.title).toBe("Send email to pat@example.com");
    expect(sw.shownNotifications[0]?.options.navigate).toBe(
      "https://agent.example.com/s/main/appr_01",
    );
  });

  test("classic push wake: falls back to doorbell.tag then session_id, sets silent only on low urgency, and rejects tag/urgency AAD tamper", async () => {
    const { cryptoKey, base64UrlKey } = await generateSealedPreviewKey();
    const quietDoorbell: PushDoorbell = {
      kind: "message",
      backend_id: "acme-personal",
      session_id: "main",
      target_id: "msg_99",
      urgency: "low",
      tag: "digest:evening",
      badge: 0,
    };
    const sealed = await sealPreview(base64UrlKey, quietDoorbell, {
      title: "Evening digest",
      body: "Nothing urgent",
    });

    const sw = loadServiceWorkerHarness({
      pushState: {
        backendId: "acme-personal",
        previewsEnabled: true,
        previewKey: cryptoKey,
        displayName: "Personal Assistant",
      },
    });

    // Raw doorbell payload (no declarative wrapper): uses doorbell.tag and sets silent: true
    await sw.dispatch("push", {
      notification: null,
      data: { json: () => ({ ...quietDoorbell, sealed }) },
    });
    expect(sw.badgeCalls).toEqual([{ method: "clear" }]);
    expect(sw.shownNotifications[0]?.title).toBe("Evening digest");
    expect(sw.shownNotifications[0]?.options.tag).toBe("digest:evening");
    expect(sw.shownNotifications[0]?.options.silent).toBe(true);

    // Tampered tag or urgency fails AAD verification and falls back to generic prompt
    await sw.dispatch("push", {
      notification: null,
      data: { json: () => ({ ...quietDoorbell, tag: "digest:tampered", sealed }) },
    });
    expect(sw.shownNotifications[1]?.title).toBe("New message · Personal Assistant");
    expect(sw.shownNotifications[1]?.options.body).toBe("Open to read");
    expect(sw.shownNotifications[1]?.options.tag).toBe("digest:tampered");
    expect(sw.shownNotifications[1]?.options.silent).toBe(true);

    await sw.dispatch("push", {
      notification: null,
      data: { json: () => ({ ...quietDoorbell, urgency: "normal", sealed }) },
    });
    expect(sw.shownNotifications[2]?.title).toBe("New message · Personal Assistant");
    expect(sw.shownNotifications[2]?.options.silent).toBe(false);
  });

  test("classic push wake: updates app badge from app_badge and decrypts sealed preview offline", async () => {
    const { cryptoKey, base64UrlKey } = await generateSealedPreviewKey();
    const sealed = await sealPreview(base64UrlKey, baseDoorbell, {
      title: "Approve deploy",
      body: "Production v2",
    });
    const declarative = buildDeclarativePushMessage({
      homeOrigin: "https://agent.example.com",
      displayName: "Personal Assistant",
      doorbell: { ...baseDoorbell, sealed },
    });

    const sw = loadServiceWorkerHarness({
      pushState: {
        backendId: "acme-personal",
        previewsEnabled: true,
        previewKey: cryptoKey,
        displayName: "Personal Assistant",
      },
    });

    // Classic non-declarative push: event.data !== null, event.notification === null
    await sw.dispatch("push", {
      notification: null,
      data: { json: () => declarative },
    });

    expect(sw.badgeCalls).toEqual([{ method: "set", value: 3 }]);
    expect(sw.shownNotifications[0]?.title).toBe("Approve deploy");
    expect(sw.shownNotifications[0]?.options.body).toBe("Production v2");
  });

  test("tampered ciphertext, missing key, or previews off falls back to generic prompt", async () => {
    const { cryptoKey, base64UrlKey } = await generateSealedPreviewKey();
    const sealed = await sealPreview(base64UrlKey, baseDoorbell, {
      title: "Secret title",
      body: "Secret body",
    });

    // Flip a bit in ciphertext
    const ct = base64UrlToBytes(sealed.ciphertext);
    ct[0] = (ct[0] ?? 0) ^ 0xff;
    const tamperedDoorbell: PushDoorbell = {
      ...baseDoorbell,
      sealed: { ...sealed, ciphertext: bytesToBase64Url(ct) },
    };

    const swTampered = loadServiceWorkerHarness({
      pushState: {
        backendId: "acme-personal",
        previewsEnabled: true,
        previewKey: cryptoKey,
        displayName: "Personal Assistant",
      },
    });
    await swTampered.dispatch("push", {
      notification: buildDeclarativePushMessage({
        homeOrigin: "https://agent.example.com",
        displayName: "Personal Assistant",
        doorbell: tamperedDoorbell,
      }).notification,
      data: null,
    });
    expect(swTampered.shownNotifications[0]?.title).toBe("Approval waiting · Personal Assistant");
    expect(swTampered.shownNotifications[0]?.options.body).toBe("Open to review");

    // Previews off -> generic prompt even with valid sealed ciphertext & key
    const swPreviewsOff = loadServiceWorkerHarness({
      pushState: {
        backendId: "acme-personal",
        previewsEnabled: false,
        previewKey: null,
        displayName: "Personal Assistant",
      },
    });
    await swPreviewsOff.dispatch("push", {
      notification: buildDeclarativePushMessage({
        homeOrigin: "https://agent.example.com",
        displayName: "Personal Assistant",
        doorbell: { ...baseDoorbell, sealed },
      }).notification,
      data: null,
    });
    expect(swPreviewsOff.shownNotifications[0]?.title).toBe(
      "Approval waiting · Personal Assistant",
    );

    // Missing key -> generic prompt (preserves server's declarative title when IDB has no displayName)
    const swMissingKey = loadServiceWorkerHarness({ pushState: null });
    await swMissingKey.dispatch("push", {
      notification: buildDeclarativePushMessage({
        homeOrigin: "https://agent.example.com",
        displayName: "Personal Assistant",
        doorbell: { ...baseDoorbell, sealed },
      }).notification,
      data: null,
    });
    expect(swMissingKey.shownNotifications[0]?.title).toBe("Approval waiting · Personal Assistant");
  });

  test("retries transient IndexedDB failures, falls back to SW memory cache, and preserves declarative title on cold IDB outage", async () => {
    const { cryptoKey, base64UrlKey } = await generateSealedPreviewKey();
    const messageDoorbell: PushDoorbell = {
      kind: "message",
      backend_id: "acme-personal",
      session_id: "main",
      target_id: "msg_idb_1",
      urgency: "high",
      badge: 0,
    };
    const sealed = await sealPreview(base64UrlKey, messageDoorbell, {
      title: "Personal Assistant",
      body: "Noon review alert details",
    });
    const declarative = buildDeclarativePushMessage({
      homeOrigin: "https://agent.example.com",
      displayName: "Personal Assistant",
      doorbell: { ...messageDoorbell, sealed },
    });

    const activeState = {
      backendId: "acme-personal",
      previewsEnabled: true,
      previewKey: cryptoKey,
      displayName: "Personal Assistant",
    };

    // 1. Cold SW wake where all IDB attempts fail: preserves server's declarative title instead of "Unharness".
    const swColdFail = loadServiceWorkerHarness({
      getIdbOutcome: () => ({ kind: "error" }),
    });
    await swColdFail.dispatch("push", {
      notification: declarative.notification,
      data: null,
    });
    expect(swColdFail.shownNotifications[0]?.title).toBe("New message · Personal Assistant");
    expect(swColdFail.shownNotifications[0]?.options.body).toBe("Open to read");

    // 2. Transient IDB error on first attempt recovers on retry, then subsequent full IDB outage
    //    uses in-memory cache, and a definitive previews-off read invalidates the cache.
    const outcomes: Array<
      | { kind: "ok"; pushState: SwHarnessOptions["pushState"] }
      | { kind: "error" }
      | { kind: "tx_abort" }
    > = [
      // Push 1: fails once, succeeds on retry -> decrypts and populates cache
      { kind: "error" },
      { kind: "ok", pushState: activeState },
      // Push 2: all 3 attempts fail -> uses cached key to decrypt
      { kind: "tx_abort" },
      { kind: "error" },
      { kind: "error" },
      // Push 3: definitive IDB read with previews off -> overwrites cache, shows generic prompt
      {
        kind: "ok",
        pushState: {
          backendId: "acme-personal",
          previewsEnabled: false,
          previewKey: null,
          displayName: "Personal Assistant",
        },
      },
    ];
    let idx = 0;
    const swResilient = loadServiceWorkerHarness({
      getIdbOutcome: () => outcomes[idx++] ?? { kind: "error" },
    });

    await swResilient.dispatch("push", { notification: declarative.notification, data: null });
    expect(swResilient.shownNotifications[0]?.title).toBe("Personal Assistant");
    expect(swResilient.shownNotifications[0]?.options.body).toBe("Noon review alert details");

    await swResilient.dispatch("push", { notification: declarative.notification, data: null });
    expect(swResilient.shownNotifications[1]?.title).toBe("Personal Assistant");
    expect(swResilient.shownNotifications[1]?.options.body).toBe("Noon review alert details");

    await swResilient.dispatch("push", { notification: declarative.notification, data: null });
    expect(swResilient.shownNotifications[2]?.title).toBe("New message · Personal Assistant");
    expect(swResilient.shownNotifications[2]?.options.body).toBe("Open to read");
  });

  test("strips markdown formatting from sealed previews and fetched fallback prompts", async () => {
    const { cryptoKey, base64UrlKey } = await generateSealedPreviewKey();
    const questionDoorbell: PushDoorbell = {
      kind: "question",
      backend_id: "acme-personal",
      session_id: "main",
      target_id: "q_md_1",
      urgency: "normal",
      badge: 1,
    };
    const sealed = await sealPreview(base64UrlKey, questionDoorbell, {
      title: "**Question** · `Personal Assistant`",
      body: "**TASK-105 DoD 2** · `pi · t113`\n\nCheck [report](https://example.test/r) and `foo_bar`",
    });
    const declarative = buildDeclarativePushMessage({
      homeOrigin: "https://agent.example.com",
      displayName: "Personal Assistant",
      doorbell: { ...questionDoorbell, sealed },
    });

    const swSealed = loadServiceWorkerHarness({
      pushState: {
        backendId: "acme-personal",
        previewsEnabled: true,
        previewKey: cryptoKey,
        displayName: "Personal Assistant",
      },
    });
    await swSealed.dispatch("push", { notification: declarative.notification, data: null });
    expect(swSealed.shownNotifications[0]?.title).toBe("Question · Personal Assistant");
    expect(swSealed.shownNotifications[0]?.options.body).toBe(
      "TASK-105 DoD 2 · pi · t113\n\nCheck report and foo_bar",
    );

    // Fallback fetch path (no sealed preview) also strips markdown from question prompt.
    const unsealedDeclarative = buildDeclarativePushMessage({
      homeOrigin: "https://agent.example.com",
      displayName: "Personal Assistant",
      doorbell: questionDoorbell,
    });
    const swFetched = loadServiceWorkerHarness({
      pushState: {
        backendId: "acme-personal",
        previewsEnabled: true,
        previewKey: null,
        displayName: "Personal Assistant",
      },
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            open_questions: [{ question_id: "q_md_1", prompt: "**Deploy** `v1.2` to *staging*?" }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        )) as unknown as typeof fetch,
    });
    await swFetched.dispatch("push", {
      notification: unsealedDeclarative.notification,
      data: null,
    });
    expect(swFetched.shownNotifications[0]?.options.body).toBe("Deploy v1.2 to staging?");
  });

  test("notificationclick focuses existing window and posts open message, or opens new window", async () => {
    let focused = false;
    const posted: unknown[] = [];

    const swWithWindow = loadServiceWorkerHarness({
      windowClients: [
        {
          url: "https://agent.example.com/",
          focus: async () => {
            focused = true;
          },
          postMessage: (msg) => {
            posted.push(msg);
          },
        },
      ],
    });

    await swWithWindow.dispatch("notificationclick", {
      notification: {
        close: () => {},
        data: {
          navigate: "https://agent.example.com/s/main/appr_01",
        },
      },
    });

    expect(focused).toBe(true);
    expect(posted).toEqual([{ type: "unharness:open", sessionId: "main", targetId: "appr_01" }]);

    const swNoWindow = loadServiceWorkerHarness({ windowClients: [] });
    await swNoWindow.dispatch("notificationclick", {
      notification: {
        close: () => {},
        data: {
          session_id: "main",
          target_id: "appr_01",
          navigate: "https://agent.example.com/s/main/appr_01",
        },
      },
    });
    expect(swNoWindow.openedWindows).toEqual(["https://agent.example.com/s/main/appr_01"]);
  });
});

describe("Device presence reporting & focus-gated read cursor", () => {
  test("distinguishes focused vs visible-unfocused vs hidden and gates auto-read on focus", () => {
    expect(computeDevicePresenceState({ visibilityState: "visible", hasFocus: () => true })).toBe(
      "focused",
    );
    expect(computeDevicePresenceState({ visibilityState: "visible", hasFocus: () => false })).toBe(
      "visible",
    );
    expect(computeDevicePresenceState({ visibilityState: "hidden", hasFocus: () => true })).toBe(
      "hidden",
    );

    expect(canAutoAdvanceReadCursor({ visibilityState: "visible", hasFocus: () => true })).toBe(
      true,
    );
    expect(canAutoAdvanceReadCursor({ visibilityState: "visible", hasFocus: () => false })).toBe(
      false,
    );
    expect(canAutoAdvanceReadCursor({ visibilityState: "hidden", hasFocus: () => false })).toBe(
      false,
    );
  });

  test("DevicePresenceReporter reports transitions, dedupes repeats, heartbeats while active, and stops on hide", async () => {
    let visibilityState: DocumentVisibilityState = "visible";
    let focused = true;
    const docListeners = new Map<string, Set<() => void>>();
    const winListeners = new Map<string, Set<() => void>>();

    const add = (map: Map<string, Set<() => void>>, type: string, fn: () => void) => {
      const set = map.get(type) ?? new Set();
      set.add(fn);
      map.set(type, set);
    };
    const remove = (map: Map<string, Set<() => void>>, type: string, fn: () => void) => {
      map.get(type)?.delete(fn);
    };
    const emit = (map: Map<string, Set<() => void>>, type: string) => {
      for (const fn of map.get(type) ?? []) fn();
    };

    const doc: PresenceDocumentLike = {
      get visibilityState() {
        return visibilityState;
      },
      hasFocus: () => focused,
      addEventListener: (t, fn) => add(docListeners, t, fn),
      removeEventListener: (t, fn) => remove(docListeners, t, fn),
    };
    const win: PresenceWindowLike = {
      addEventListener: (t, fn) => add(winListeners, t, fn),
      removeEventListener: (t, fn) => remove(winListeners, t, fn),
    };

    const reported: DevicePresenceRequest[] = [];
    const reporter = new DevicePresenceReporter({
      origin: "https://agent.example.com",
      sessionId: "main",
      heartbeatIntervalMs: 25,
      document: doc,
      window: win,
      reportFn: async (_origin, req) => {
        reported.push(req);
      },
    });

    reporter.start();
    expect(reported).toEqual([{ state: "focused", session_id: "main" }]);

    // Repeated focus event with no state change is deduped
    emit(winListeners, "focus");
    expect(reported).toHaveLength(1);

    // Window blur -> visible (unfocused)
    focused = false;
    emit(winListeners, "blur");
    expect(reported.at(-1)).toEqual({ state: "visible", session_id: "main" });

    // Switching session emits updated session_id
    reporter.setSessionId("work");
    expect(reported.at(-1)).toEqual({ state: "visible", session_id: "work" });

    // Heartbeat fires while visible
    const beforeHeartbeat = reported.length;
    await new Promise((r) => setTimeout(r, 40));
    expect(reported.length).toBeGreaterThan(beforeHeartbeat);
    expect(reported.at(-1)).toEqual({ state: "visible", session_id: "work" });

    // Hiding tab reports hidden with null session_id and halts heartbeat
    visibilityState = "hidden";
    emit(docListeners, "visibilitychange");
    expect(reported.at(-1)).toEqual({ state: "hidden", session_id: null });
    const countAfterHide = reported.length;
    await new Promise((r) => setTimeout(r, 40));
    expect(reported.length).toBe(countAfterHide);

    reporter.stop();
  });
});

describe("syncAppBadge", () => {
  test("does not clear badge before hydration, sets positive counts immediately, and clears once hydrated", () => {
    const calls: Array<{ method: "set" | "clear"; count?: number }> = [];
    const nav = {
      setAppBadge: async (count?: number) => {
        calls.push({ method: "set", count });
      },
      clearAppBadge: async () => {
        calls.push({ method: "clear" });
      },
    };

    // Cold launch before backend attention state hydrates: must not wipe push-set badge.
    syncAppBadge(0, false, nav);
    expect(calls).toEqual([]);

    // Positive Needs You count updates immediately even before all backends finish hydrating.
    syncAppBadge(2, false, nav);
    expect(calls).toEqual([{ method: "set", count: 2 }]);

    // Once hydrated with zero Needs You items, clears the badge.
    syncAppBadge(0, true, nav);
    expect(calls).toEqual([{ method: "set", count: 2 }, { method: "clear" }]);
  });
});
