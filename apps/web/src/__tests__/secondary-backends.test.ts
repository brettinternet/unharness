import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  computeActionHash,
  generateUuidV7,
  PairRequestSchema,
  SendMessageRequestSchema,
  USP_BASE_PATH,
  USP_PROTOCOL_VERSION,
} from "@unharness/protocol";
import {
  applyCorsHeaders,
  buildClearCookieHeader,
  createCorsOriginSet,
  DeviceRegistry,
  handleCorsPreflight,
  jsonResponse,
  problemResponse,
  UspSessionHub,
} from "@unharness/protocol/server";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Dock } from "../components/Dock";
import { searchAcrossBackends } from "../components/SessionPalette";
import { SettingsView } from "../components/SettingsView";
import { type FetchLike, fetchBackendInfo, sendSessionMessage } from "../lib/api";
import {
  pairHomeBackend,
  pairSecondaryBackend,
  parseSecondaryPairingInput,
  SecondaryBackendCspError,
  unpairSecondaryBackend,
} from "../lib/pairing";
import { enablePushNotifications } from "../lib/push";
import { orderMultiBackendSessions } from "../lib/sessions";
import { BackendStreamManager } from "../lib/stream-manager";
import { toPersistedBackendRecord, useAppStore } from "../state/store";

interface TestBackendHandle {
  url: string;
  hub: UspSessionHub;
  mintPairingCode: (baseUrl?: string) => Promise<{ code: string; url: string }>;
  stop: () => void;
}

function startTestUspBackend(options: {
  backendId: string;
  displayName: string;
  sessionTitle: string;
  allowedOrigins?: string[];
}): TestBackendHandle {
  const registry = new DeviceRegistry({ cookie: { secure: false } });
  const hub = new UspSessionHub();
  hub.createSession({ id: "default", title: options.sessionTitle, default: true });
  const allowedOrigins = createCorsOriginSet(options.allowedOrigins);
  let origin = "";

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      const method = request.method.toUpperCase();
      const subPath = url.pathname.startsWith(USP_BASE_PATH)
        ? url.pathname.slice(USP_BASE_PATH.length)
        : "";

      if (method === "OPTIONS" && url.pathname.startsWith(`${USP_BASE_PATH}/`)) {
        return handleCorsPreflight(request, allowedOrigins);
      }

      const finish = (res: Response) => applyCorsHeaders(request, res, allowedOrigins);

      if (method === "POST" && subPath === "/pair") {
        const parsed = PairRequestSchema.safeParse(await request.json());
        if (!parsed.success) {
          return finish(problemResponse(400, "invalid_request", { title: "Invalid Pair Request" }));
        }
        const result = await registry.exchangePairingCode(parsed.data);
        if (!result.ok) {
          return finish(
            problemResponse(result.problem.status, result.problem.code, result.problem),
          );
        }
        const headers = new Headers();
        if (result.setCookieHeader) {
          headers.set("Set-Cookie", result.setCookieHeader);
        }
        return finish(jsonResponse(result.response, 200, headers));
      }

      const auth = await registry.authenticateRequest(request, {
        allowedOrigins: Array.from(allowedOrigins),
      });
      if (!auth.ok) {
        return finish(problemResponse(auth.problem.status, auth.problem.code, auth.problem));
      }

      if (method === "GET" && subPath === "/info") {
        return finish(
          jsonResponse({
            protocol: USP_PROTOCOL_VERSION,
            backend_id: options.backendId,
            display_name: options.displayName,
            default_busy_mode: "steer",
            scopes: auth.device.scopes,
            capabilities: {
              steer: true,
              follow_up: true,
              stop: true,
              approvals: true,
              questions: true,
            },
            commands: [],
          }),
        );
      }

      if (method === "DELETE" && subPath === "/devices/current") {
        await registry.revokeDevice(auth.device.device_id);
        const headers = new Headers();
        if (!request.headers.has("authorization")) {
          headers.set("Set-Cookie", buildClearCookieHeader({ secure: false }));
        }
        return finish(new Response(null, { status: 204, headers }));
      }

      if (method === "GET" && subPath === "/events") {
        return finish(hub.openBackendStream({ signal: request.signal }));
      }

      const sessionEventsMatch = /^\/sessions\/([^/]+)\/events$/.exec(subPath);
      if (method === "GET" && sessionEventsMatch?.[1]) {
        const log = hub.getSession(decodeURIComponent(sessionEventsMatch[1]));
        if (!log) return finish(problemResponse(404, "not_found", { title: "Session not found" }));
        return finish(
          log.openStream(request.headers.get("last-event-id"), { signal: request.signal }),
        );
      }

      const sendMsgMatch = /^\/sessions\/([^/]+)\/messages$/.exec(subPath);
      if (method === "POST" && sendMsgMatch?.[1]) {
        const log = hub.getSession(decodeURIComponent(sendMsgMatch[1]));
        if (!log) return finish(problemResponse(404, "not_found", { title: "Session not found" }));
        const parsed = SendMessageRequestSchema.safeParse(await request.json());
        if (!parsed.success) {
          return finish(problemResponse(400, "invalid_request", { title: "Invalid message" }));
        }
        const messageId = `msg_${generateUuidV7()}`;
        log.appendDurable("message.created", {
          message_id: messageId,
          idempotency_key: parsed.data.idempotency_key,
          role: "user",
          origin: "user",
          parts: parsed.data.text ? [{ type: "text", text: parsed.data.text }] : [],
        });
        return finish(
          jsonResponse({ message_id: messageId, disposition: "started", run_id: "run_1" }, 202),
        );
      }

      return finish(problemResponse(404, "not_found", { title: "Not found" }));
    },
  });

  origin = `http://127.0.0.1:${server.port}`;
  allowedOrigins.add(origin);

  return {
    url: origin,
    hub,
    async mintPairingCode(baseUrl = origin) {
      const minted = await registry.mintPairingCode();
      return { code: minted.code, url: `${baseUrl}/#pair=${minted.code}` };
    },
    stop() {
      hub.closeAllStreams();
      server.stop(true);
    },
  };
}

function createCookieFetch(origin: string): typeof fetch {
  let cookieHeader = "";
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    headers.set("Origin", origin);
    if (cookieHeader) {
      headers.set("Cookie", cookieHeader);
    }
    const response = await fetch(input, { ...init, headers });
    const setCookie = response.headers.get("set-cookie");
    if (setCookie) {
      const pair = setCookie.split(";")[0] ?? "";
      cookieHeader = pair.endsWith("=") ? "" : pair;
    }
    return response;
  }) as typeof fetch;
}

async function waitFor(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("Timed out waiting for condition");
}

describe("secondary cross-origin backends with bearer credentials (UNH-25)", () => {
  let homeServer: TestBackendHandle | null = null;
  let secondaryServer: TestBackendHandle | null = null;
  const activeManagers: BackendStreamManager[] = [];

  beforeEach(() => {
    useAppStore.getState().resetAll();
  });

  afterEach(async () => {
    for (const manager of activeManagers.splice(0)) {
      manager.close();
      await manager.waitUntilClosed();
    }
    homeServer?.stop();
    homeServer = null;
    secondaryServer?.stop();
    secondaryServer = null;
    useAppStore.getState().resetAll();
  });

  test("refuses plaintext http:// for non-loopback backends and rejects same-origin or malformed links", () => {
    const homeOrigin = "https://home.example.test";

    const plaintext = parseSecondaryPairingInput(
      "http://bridge.example.test/#pair=secret-code",
      homeOrigin,
    );
    expect(plaintext.ok).toBe(false);
    if (!plaintext.ok) {
      expect(plaintext.code).toBe("insecure_transport");
    }

    const sameOrigin = parseSecondaryPairingInput(
      "https://home.example.test/#pair=secret-code",
      homeOrigin,
    );
    expect(sameOrigin.ok).toBe(false);
    if (!sameOrigin.ok) {
      expect(sameOrigin.code).toBe("same_origin");
    }

    const missingHash = parseSecondaryPairingInput("https://bridge.example.test/", homeOrigin);
    expect(missingHash.ok).toBe(false);

    const credInQuery = parseSecondaryPairingInput(
      "https://bridge.example.test/?token=leak#pair=secret-code",
      homeOrigin,
    );
    expect(credInQuery.ok).toBe(false);
    if (!credInQuery.ok) {
      expect(credInQuery.code).toBe("insecure_transport");
    }

    const validHttps = parseSecondaryPairingInput(
      "https://bridge.example.test/#pair=secret-code-123",
      homeOrigin,
    );
    expect(validHttps).toEqual({
      ok: true,
      origin: "https://bridge.example.test",
      code: "secret-code-123",
    });

    const validLoopback = parseSecondaryPairingInput(
      "http://127.0.0.1:8788/#pair=local-code",
      homeOrigin,
    );
    expect(validLoopback).toEqual({
      ok: true,
      origin: "http://127.0.0.1:8788",
      code: "local-code",
    });
  });

  test("pairs a secondary backend via #pair= link with bearer auth, merges sessions & Needs You labeled by backend, revokes cleanly on remove, and isolates unreachable failures", async () => {
    homeServer = startTestUspBackend({
      backendId: "home-assistant",
      displayName: "Personal Assistant",
      sessionTitle: "Main Assistant",
    });

    secondaryServer = startTestUspBackend({
      backendId: "bridge-workstation",
      displayName: "Dev Bridge",
      sessionTitle: "Repo Work",
      allowedOrigins: [homeServer.url],
    });

    const homeFetch = createCookieFetch(homeServer.url);
    const homeMinted = await homeServer.mintPairingCode();
    const homePair = await pairHomeBackend(
      homeServer.url,
      { code: homeMinted.code, deviceName: "Test Browser" },
      homeFetch,
    );
    const homeInfo = await fetchBackendInfo(homeServer.url, homeFetch);
    expect(homeInfo.status).toBe("ok");
    if (homeInfo.status !== "ok") return;

    useAppStore.getState().upsertHomeBackendFromInfo(homeServer.url, homeInfo.info, {
      deviceId: homePair.device_id,
      connectionState: "reconnecting",
    });

    // Pair secondary backend from its #pair= link with exact-origin CORS and verify bearer auth never leaks into URLs.
    const secMinted = await secondaryServer.mintPairingCode(secondaryServer.url);
    const parsedLink = parseSecondaryPairingInput(secMinted.url, homeServer.url);
    expect(parsedLink.ok).toBe(true);
    if (!parsedLink.ok) return;

    const observedUrls: string[] = [];
    const observedCredentials: Array<RequestCredentials | undefined> = [];
    const observedAuthHeaders: Array<string | null> = [];
    const homeOrigin = homeServer.url;
    const secondaryFetch: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = typeof input === "string" ? input : input.toString();
      observedUrls.push(urlStr);
      observedCredentials.push(init?.credentials);
      const headers = new Headers(init?.headers);
      observedAuthHeaders.push(headers.get("authorization"));
      headers.set("Origin", homeOrigin);
      return fetch(input, { ...init, headers });
    }) as typeof fetch;

    const secPair = await pairSecondaryBackend(
      parsedLink.origin,
      { code: parsedLink.code, deviceName: "Test Browser" },
      secondaryFetch,
    );
    expect(secPair.token.length).toBeGreaterThan(16);

    const secInfo = await fetchBackendInfo(parsedLink.origin, secondaryFetch, {
      mode: "bearer",
      token: secPair.token,
    });
    expect(secInfo.status).toBe("ok");
    if (secInfo.status !== "ok") return;

    const secBackend = useAppStore
      .getState()
      .upsertSecondaryBackendFromInfo(parsedLink.origin, secInfo.info, {
        bearerToken: secPair.token,
        deviceId: secPair.device_id,
        connectionState: "reconnecting",
      });

    // Bearer token is never sent in any URL and cross-origin requests use credentials: "omit".
    for (const u of observedUrls) {
      expect(u).not.toContain(secPair.token);
      expect(u).not.toContain("token=");
    }
    expect(observedCredentials.every((c) => c === "omit")).toBe(true);
    expect(observedAuthHeaders).toContain(`Bearer ${secPair.token}`);

    // Persisted record stores bearerToken ONLY for secondary backend (never home).
    const initialHome = useAppStore.getState().backends[homeInfo.info.backend_id];
    expect(initialHome).toBeDefined();
    if (!initialHome) return;
    const persistedHome = toPersistedBackendRecord(initialHome);
    const persistedSec = toPersistedBackendRecord(secBackend);
    expect(persistedHome.isHome).toBe(true);
    expect(persistedHome.bearerToken).toBeNull();
    expect(persistedSec.isHome).toBe(false);
    expect(persistedSec.bearerToken).toBe(secPair.token);

    // Start independent stream managers for both backends.
    const homeManager = new BackendStreamManager({
      backendId: homeInfo.info.backend_id,
      origin: homeServer.url,
      auth: { mode: "cookie" },
      fetch: homeFetch,
      attachBrowserEvents: false,
    });
    const secManager = new BackendStreamManager({
      backendId: secInfo.info.backend_id,
      origin: secondaryServer.url,
      auth: { mode: "bearer", token: secPair.token },
      fetch: secondaryFetch,
      attachBrowserEvents: false,
      reconnectBaseDelayMs: 25,
      reconnectMaxDelayMs: 50,
      unreachableThreshold: 1,
      unreachableGraceMs: 0,
    });
    activeManagers.push(homeManager, secManager);
    homeManager.start();
    secManager.start();

    await waitFor(() => {
      const state = useAppStore.getState();
      const h = state.backends[homeInfo.info.backend_id];
      const s = state.backends[secInfo.info.backend_id];
      return (
        h?.connectionState === "live" &&
        s?.connectionState === "live" &&
        Object.keys(h.sessions).length > 0 &&
        Object.keys(s.sessions).length > 0
      );
    });

    // Inject a pending approval on the secondary backend so Needs You merges across both backends.
    const args = { command: "git status" };
    const hash = await computeActionHash("shell", args);
    useAppStore.getState().applyStreamEvent(secInfo.info.backend_id, {
      stream: "backend",
      event: {
        known: true,
        event: "approval.requested",
        data: {
          seq: 99,
          ts: new Date().toISOString(),
          session_id: "default",
          approval_id: "appr_sec_01",
          tool_name: "shell",
          title: "Run git status",
          risk: "normal",
          args,
          action_hash: hash,
          warnings: [],
          options: [
            { id: "allow", label: "Allow", kind: "allow_once" },
            { id: "deny", label: "Deny", kind: "reject_once" },
          ],
          expires_at: new Date(Date.now() + 60_000).toISOString(),
        },
      },
    });

    // Verify merged sessions & backend filtering.
    const homeState = useAppStore.getState().backends[homeInfo.info.backend_id];
    const secState = useAppStore.getState().backends[secInfo.info.backend_id];
    expect(homeState).toBeDefined();
    expect(secState).toBeDefined();
    if (!homeState || !secState) return;
    const allBackends = [homeState, secState];
    const merged = orderMultiBackendSessions(allBackends);
    expect(merged.all.some((item) => item.backendName === "Personal Assistant")).toBe(true);
    expect(merged.all.some((item) => item.backendName === "Dev Bridge")).toBe(true);

    const filteredBridge = orderMultiBackendSessions(allBackends, secInfo.info.backend_id);
    expect(filteredBridge.all.every((item) => item.backendId === secInfo.info.backend_id)).toBe(
      true,
    );

    // Verify Dock merges Needs You from secondary backend labeled by backend name while viewing home backend.
    const dockHtml = renderToStaticMarkup(
      createElement(Dock, {
        backend: homeState,
        allBackends,
        sessionId: homeState.activeSessionId,
        approvalsInView: new Set<string>(),
        replyTargetQuestionId: null,
        onBindQuestionToComposer: () => {},
      }),
    );
    expect(dockHtml).toContain("Dev Bridge");
    expect(dockHtml).toContain("Run git status");

    // AC 5: Stop secondary server -> ONLY secondary becomes unreachable; its cached sessions remain readable;
    // home backend stays live and sends keep working!
    secondaryServer.stop();
    await waitFor(
      () =>
        useAppStore.getState().backends[secInfo.info.backend_id]?.connectionState === "unreachable",
    );
    expect(useAppStore.getState().backends[homeInfo.info.backend_id]?.connectionState).toBe("live");
    expect(
      Object.keys(useAppStore.getState().backends[secInfo.info.backend_id]?.sessions ?? {}).length,
    ).toBeGreaterThan(0);

    const homeSendRes = await sendSessionMessage(
      homeServer.url,
      homeState.activeSessionId,
      { idempotency_key: generateUuidV7(), text: "Still working while bridge is offline" },
      homeFetch,
    );
    expect(homeSendRes.message_id).toBeTruthy();

    // AC 3: Pair a fresh secondary backend and verify Remove revokes credential & purges local data
    // without touching the home backend.
    secManager.close();
    await secManager.waitUntilClosed();
    useAppStore.getState().purgeBackend(secInfo.info.backend_id);

    secondaryServer = startTestUspBackend({
      backendId: "bridge-revoke-test",
      displayName: "Revoke Bridge",
      sessionTitle: "Work",
      allowedOrigins: [homeServer.url],
    });
    const revokeMint = await secondaryServer.mintPairingCode(secondaryServer.url);
    const revokePair = await pairSecondaryBackend(
      secondaryServer.url,
      { code: revokeMint.code, deviceName: "Test Browser" },
      secondaryFetch,
    );
    const revokeInfo = await fetchBackendInfo(secondaryServer.url, secondaryFetch, {
      mode: "bearer",
      token: revokePair.token,
    });
    expect(revokeInfo.status).toBe("ok");
    if (revokeInfo.status !== "ok") return;
    useAppStore.getState().upsertSecondaryBackendFromInfo(secondaryServer.url, revokeInfo.info, {
      bearerToken: revokePair.token,
      deviceId: revokePair.device_id,
      connectionState: "live",
    });

    const unpairStatus = await unpairSecondaryBackend(
      secondaryServer.url,
      revokePair.token,
      secondaryFetch,
    );
    expect(unpairStatus).toBe("revoked");
    useAppStore.getState().purgeBackend("bridge-revoke-test");

    // Token is now rejected server-side, local store entry is purged, and home backend is untouched!
    const afterRevokeInfo = await fetchBackendInfo(secondaryServer.url, secondaryFetch, {
      mode: "bearer",
      token: revokePair.token,
    });
    expect(afterRevokeInfo.status).toBe("unauthorized");
    expect(useAppStore.getState().backends["bridge-revoke-test"]).toBeUndefined();
    expect(useAppStore.getState().homeBackendId).toBe(homeInfo.info.backend_id);
    expect(useAppStore.getState().backends[homeInfo.info.backend_id]).toBeDefined();
    expect(useAppStore.getState().phase).toBe("ready");
  });

  test("only the home backend can hold a push subscription", async () => {
    await expect(
      enablePushNotifications({
        backendId: "bridge-1",
        origin: "https://bridge.example.test",
        displayName: "Bridge",
        vapidPublicKey:
          "BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U",
        sealedPreviewsSupported: true,
        isHome: false,
      }),
    ).rejects.toThrow(/only permitted on the home backend/i);

    const secondaryBackend = {
      backendId: "bridge-1",
      origin: "https://bridge.example.test",
      isHome: false,
      bearerToken: "sec-token",
      displayName: "Bridge",
      deviceId: "dev_1",
      scopes: ["read", "send", "approve"] as const,
      capabilities: {
        push: {
          vapid_public_key:
            "BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U",
          sealed_previews: true,
        },
      },
      commands: [],
      defaultBusyMode: "steer" as const,
      maxAttachmentBytes: null,
      acceptedAttachmentTypes: null,
      connectionState: "live" as const,
      activeSessionId: "default",
      pinnedSessionIds: [],
      sessionRecency: {},
      sessions: {},
      threads: {},
      pendingApprovals: {},
      openQuestions: {},
      localDraftSessions: {},
      composerDrafts: {},
      composerAttachments: {},
      composerErrors: {},
      dockItems: [],
    };

    const html = renderToStaticMarkup(
      createElement(SettingsView, {
        backend: { ...secondaryBackend, scopes: [...secondaryBackend.scopes] },
        unpairBusy: false,
        unpairError: null,
        onUnpair: () => {},
        onClose: () => {},
      }),
    );
    expect(html).not.toContain("push-settings");
  });

  test("surfaces actionable allowedConnectOrigins notice when home backend CSP blocks a secondary pairing origin", async () => {
    const listeners = new Set<(event: Event) => void>();
    const prevDoc = globalThis.document;
    (globalThis as unknown as { document: unknown }).document = {
      addEventListener: (_type: string, fn: (event: Event) => void) => listeners.add(fn),
      removeEventListener: (_type: string, fn: (event: Event) => void) => listeners.delete(fn),
    };
    try {
      const blockedFetch: FetchLike = async () => {
        for (const fn of listeners) {
          fn({
            effectiveDirective: "connect-src",
            violatedDirective: "connect-src 'self'",
          } as unknown as Event);
        }
        throw new TypeError("Failed to fetch");
      };

      await expect(
        pairSecondaryBackend(
          "https://bridge.example.test",
          { code: "abc", deviceName: "Test" },
          blockedFetch,
        ),
      ).rejects.toBeInstanceOf(SecondaryBackendCspError);

      await expect(
        pairSecondaryBackend(
          "https://bridge.example.test",
          { code: "abc", deviceName: "Test" },
          blockedFetch,
        ),
      ).rejects.toThrow(/allowedConnectOrigins/);
    } finally {
      (globalThis as unknown as { document: unknown }).document = prevDoc;
    }
  });

  test("searchAcrossBackends fans out POST /search across connected backends, merges newest-first, and tolerates individual backend failures", async () => {
    const queriedOrigins: string[] = [];
    const results = await searchAcrossBackends(
      [
        { backendId: "home", displayName: "Home", origin: "https://home.example.test" },
        { backendId: "offline", displayName: "Offline", origin: "https://offline.example.test" },
        { backendId: "finance", displayName: "Finance", origin: "https://finance.example.test" },
      ],
      "quarterly",
      {
        searchFn: async (origin) => {
          queriedOrigins.push(origin);
          if (origin === "https://offline.example.test") {
            throw new TypeError("Failed to fetch");
          }
          if (origin === "https://home.example.test") {
            return {
              matches: [
                {
                  session_id: "main",
                  session_title: "Personal Assistant",
                  seq: 12,
                  kind: "message",
                  ts: "2026-12-15T10:00:00.000Z",
                  snippet: "Home quarterly note",
                },
              ],
            };
          }
          return {
            matches: [
              {
                session_id: "advisor",
                session_title: "Financial Advisor",
                seq: 4,
                kind: "message",
                ts: "2026-12-15T12:00:00.000Z",
                snippet: "Finance quarterly report",
              },
            ],
          };
        },
      },
    );

    expect(queriedOrigins).toEqual([
      "https://home.example.test",
      "https://offline.example.test",
      "https://finance.example.test",
    ]);
    expect(results.map((r) => `${r.backendId}:${r.match.session_id}:${r.match.seq}`)).toEqual([
      "finance:advisor:4",
      "home:main:12",
    ]);
    expect(results[0]?.backendName).toBe("Finance");
    expect(results[1]?.backendName).toBe("Home");
  });
});
