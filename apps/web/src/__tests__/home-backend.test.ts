import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { PairRequestSchema, USP_BASE_PATH, USP_PROTOCOL_VERSION } from "@unharness/protocol";
import {
  buildClearCookieHeader,
  DeviceRegistry,
  jsonResponse,
  problemResponse,
} from "@unharness/protocol/server";
import { fetchHomeInfo } from "../lib/api";
import { pairHomeBackend, unpairHomeBackend } from "../lib/pairing";
import { DEFAULT_SESSION_ID, useAppStore } from "../state/store";

describe("home backend cookie pairing, revocation, and backend-keyed state", () => {
  let server: ReturnType<typeof Bun.serve>;
  let origin: string;
  let registry: DeviceRegistry;

  beforeAll(() => {
    registry = new DeviceRegistry({ cookie: { secure: false } });
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const url = new URL(request.url);
        const subPath = url.pathname.startsWith(USP_BASE_PATH)
          ? url.pathname.slice(USP_BASE_PATH.length)
          : "";

        if (request.method === "POST" && subPath === "/pair") {
          const parsed = PairRequestSchema.safeParse(await request.json());
          if (!parsed.success) {
            return problemResponse(400, "invalid_request", { title: "Invalid Pair Request" });
          }
          const result = await registry.exchangePairingCode(parsed.data);
          if (!result.ok) {
            return problemResponse(result.problem.status, result.problem.code, result.problem);
          }
          const headers = new Headers();
          if (result.setCookieHeader) {
            headers.set("Set-Cookie", result.setCookieHeader);
          }
          return jsonResponse(result.response, 200, headers);
        }

        const auth = await registry.authenticateRequest(request, {
          allowedOrigins: [origin],
        });
        if (!auth.ok) {
          return problemResponse(auth.problem.status, auth.problem.code, auth.problem);
        }

        if (request.method === "GET" && subPath === "/info") {
          return jsonResponse({
            protocol: USP_PROTOCOL_VERSION,
            backend_id: "home-acme",
            display_name: "Personal Assistant",
            default_busy_mode: "steer",
            scopes: auth.device.scopes,
            capabilities: {
              steer: true,
              follow_up: true,
              stop: true,
              approvals: true,
              questions: true,
            },
          });
        }

        if (request.method === "DELETE" && subPath === "/devices/current") {
          registry.revokeDevice(auth.device.device_id);
          return new Response(null, {
            status: 204,
            headers: { "Set-Cookie": buildClearCookieHeader({ secure: false }) },
          });
        }

        return problemResponse(404, "not_found", { title: "Not Found" });
      },
    });
    origin = `http://127.0.0.1:${server.port}`;
  });

  afterAll(() => {
    server.stop(true);
  });

  beforeEach(() => {
    useAppStore.getState().resetAll();
  });

  test("pairs via cookie credential, authenticates /info, and revokes on unpair", async () => {
    let cookieJar = "";
    const cookieFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      headers.set("Origin", origin);
      headers.set("Sec-Fetch-Site", "same-origin");
      if (cookieJar) {
        headers.set("Cookie", cookieJar);
      }
      const res = await fetch(input, { ...init, headers });
      const setCookie = res.headers.get("set-cookie");
      if (setCookie) {
        const pair = setCookie.split(";")[0] ?? "";
        cookieJar = pair.endsWith("=") ? "" : pair;
      }
      return res;
    };

    // Unauthenticated /info fails closed with 401
    const before = await fetchHomeInfo(origin, cookieFetch);
    expect(before).toEqual({ status: "unauthorized" });

    // Pair with cookie credential (token omitted from JSON body)
    const minted = await registry.mintPairingCode({ scopes: ["read", "send", "approve"] });
    const pairRes = await pairHomeBackend(
      origin,
      { code: minted.code, deviceName: "Test Phone" },
      cookieFetch,
    );
    expect(pairRes.token).toBeUndefined();
    expect(pairRes.scopes).toEqual(["read", "send", "approve"]);
    expect(cookieJar.length).toBeGreaterThan(0);

    // Authenticated /info succeeds and hydrates backend-keyed store state
    const afterPair = await fetchHomeInfo(origin, cookieFetch);
    expect(afterPair.status).toBe("ok");
    if (afterPair.status !== "ok") return;

    const backend = useAppStore.getState().upsertHomeBackendFromInfo(origin, afterPair.info, {
      deviceId: pairRes.device_id,
    });
    expect(useAppStore.getState().homeBackendId).toBe("home-acme");
    expect(useAppStore.getState().backends["home-acme"]?.displayName).toBe("Personal Assistant");

    // Composer drafts are keyed under backends[backendId].composerDrafts[sessionId]
    useAppStore.getState().setComposerDraft(backend.backendId, DEFAULT_SESSION_ID, "Draft reply");
    expect(useAppStore.getState().backends["home-acme"]?.composerDrafts[DEFAULT_SESSION_ID]).toBe(
      "Draft reply",
    );

    // Unpairing revokes the device credential server-side and purges local state
    const revokeResult = await unpairHomeBackend(origin, cookieFetch);
    expect(revokeResult).toBe("revoked");
    useAppStore.getState().purgeBackend("home-acme");

    expect(useAppStore.getState().homeBackendId).toBeNull();
    expect(useAppStore.getState().backends["home-acme"]).toBeUndefined();
    expect(useAppStore.getState().phase).toBe("unpaired");

    // Subsequent /info fails closed again
    const afterUnpair = await fetchHomeInfo(origin, cookieFetch);
    expect(afterUnpair).toEqual({ status: "unauthorized" });
  });
});
