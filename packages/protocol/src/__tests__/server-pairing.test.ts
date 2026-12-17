import { describe, expect, test } from "bun:test";
import {
  buildClearCookieHeader,
  buildRefreshCookieHeader,
  buildSessionCookieHeader,
  constantTimeEqual,
  constantTimeEqualBytes,
  DEFAULT_SESSION_COOKIE_MAX_AGE_SECONDS,
  DEFAULT_SESSION_COOKIE_PATH,
  DeviceRegistry,
  formatPairingUrl,
  InMemoryDeviceStore,
  InMemoryPairingCodeStore,
  sha256Hex,
  validateCookieOrigin,
} from "../server/index";

describe("constant-time comparison", () => {
  test("compares identical, single-bit-different, and different-length inputs accurately", () => {
    expect(constantTimeEqual("", "")).toBe(true);
    expect(constantTimeEqual("abc123", "abc123")).toBe(true);
    expect(constantTimeEqual("abc123", "Abc123")).toBe(false);
    expect(constantTimeEqual("abc123", "abc124")).toBe(false);
    expect(constantTimeEqual("abc123", "abc12")).toBe(false);
    expect(constantTimeEqual("abc", "abcdef")).toBe(false);
    expect(constantTimeEqual("café", "café")).toBe(true);
    expect(constantTimeEqual("café", "cafe")).toBe(false);

    const a = new Uint8Array([0x01, 0x02, 0x03, 0x04]);
    const b = new Uint8Array([0x01, 0x02, 0x03, 0x04]);
    const c = new Uint8Array([0x01, 0x02, 0x03, 0x05]);
    const d = new Uint8Array([0x01, 0x02, 0x03]);
    expect(constantTimeEqualBytes(a, b)).toBe(true);
    expect(constantTimeEqualBytes(a, c)).toBe(false);
    expect(constantTimeEqualBytes(a, d)).toBe(false);
  });
});

describe("pairing codes and device registry", () => {
  test("mints single-use expiring 256-bit codes carrying scopes and stores only SHA-256(token)", async () => {
    let now = 1_700_000_000_000;
    const store = new InMemoryDeviceStore();
    const registry = new DeviceRegistry({ store, now: () => now });

    const minted = await registry.mintPairingCode({ scopes: ["read", "send"] });
    // 32 random bytes as unpadded base64url is always 43 characters.
    expect(minted.code).toHaveLength(43);
    expect(minted.scopes).toEqual(["read", "send"]);
    expect(minted.pair_fragment).toBe(`#pair=${minted.code}`);
    expect(formatPairingUrl("https://agent.example.ts.net/", minted.code)).toBe(
      `https://agent.example.ts.net/#pair=${minted.code}`,
    );

    const first = await registry.exchangePairingCode({
      code: minted.code,
      device_name: "Phone",
      credential: "bearer",
    });
    expect(first.ok).toBe(true);
    if (!first.ok) {
      throw new Error("Expected pairing to succeed");
    }
    expect(first.token).toHaveLength(43);
    expect(first.response.token).toBe(first.token);
    expect(first.response.scopes).toEqual(["read", "send"]);
    expect(first.setCookieHeader).toBeUndefined();

    // Stored record holds only SHA-256(token), never plaintext token.
    const rawRecords = store.list(true);
    expect(rawRecords).toHaveLength(1);
    const stored = rawRecords[0];
    if (stored === undefined) {
      throw new Error("Expected stored device record");
    }
    expect(stored.token_hash).toBe(await sha256Hex(first.token));
    expect(JSON.stringify(stored)).not.toContain(first.token);

    // Single-use: second exchange with the same code fails with 401 pairing_invalid.
    const replay = await registry.exchangePairingCode({
      code: minted.code,
      device_name: "Attacker",
      credential: "bearer",
    });
    expect(replay.ok).toBe(false);
    if (replay.ok) {
      throw new Error("Expected replay to fail");
    }
    expect(replay.status).toBe(401);
    expect(replay.problem.code).toBe("pairing_invalid");

    // Expiring: code minted with 90s TTL fails once expired.
    const expiring = await registry.mintPairingCode({ ttlMs: 90_000 });
    now += 90_000;
    const expiredResult = await registry.exchangePairingCode({
      code: expiring.code,
      device_name: "Late Device",
      credential: "bearer",
    });
    expect(expiredResult.ok).toBe(false);
    if (expiredResult.ok) {
      throw new Error("Expected expired code to fail");
    }
    expect(expiredResult.status).toBe(401);
    expect(expiredResult.problem.code).toBe("pairing_invalid");
  });

  test("concurrent exchanges of the same pairing code succeed at most once", async () => {
    const registry = new DeviceRegistry();
    const minted = await registry.mintPairingCode();

    const outcomes = await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        registry.exchangePairingCode({
          code: minted.code,
          device_name: `Device ${idx}`,
          credential: "bearer",
        }),
      ),
    );

    const successes = outcomes.filter((o) => o.ok);
    const failures = outcomes.filter((o) => !o.ok);
    expect(successes).toHaveLength(1);
    expect(failures).toHaveLength(9);
    for (const fail of failures) {
      if (!fail.ok) {
        expect(fail.problem.code).toBe("pairing_invalid");
      }
    }
  });

  test("cookie pairing omits token from response body and issues HttpOnly Secure SameSite=Strict cookie", async () => {
    const registry = new DeviceRegistry();
    const minted = await registry.mintPairingCode();
    const result = await registry.exchangePairingCode({
      code: minted.code,
      device_name: "Home PWA",
      credential: "cookie",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error("Expected cookie pairing to succeed");
    }
    expect(result.response.token).toBeUndefined();
    expect(result.setCookieHeader).toContain(`usp_session=${result.token}`);
    expect(result.setCookieHeader).toContain(`Path=${DEFAULT_SESSION_COOKIE_PATH}`);
    expect(result.setCookieHeader).toContain(`Max-Age=${DEFAULT_SESSION_COOKIE_MAX_AGE_SECONDS}`);
    expect(result.setCookieHeader).toContain("HttpOnly");
    expect(result.setCookieHeader).toContain("Secure");
    expect(result.setCookieHeader).toContain("SameSite=Strict");
    expect(
      buildSessionCookieHeader(result.token, { maxAgeSeconds: null }).includes("Max-Age="),
    ).toBe(false);
    const refreshed = buildRefreshCookieHeader(
      new Request("https://agent.example.test/usp/v1/info", {
        headers: { Cookie: `usp_session=${result.token}` },
      }),
    );
    expect(refreshed).toBe(result.setCookieHeader ?? null);
    expect(buildRefreshCookieHeader(new Request("https://agent.example.test/usp/v1/info"))).toBe(
      null,
    );
    const cleared = buildClearCookieHeader();
    expect(cleared).toContain(`Path=${DEFAULT_SESSION_COOKIE_PATH}`);
    expect(cleared).toContain("Max-Age=0");
  });

  test("enforces scopes with 403 forbidden, rejects query-string tokens, and supports admin list/revoke", async () => {
    const registry = new DeviceRegistry();

    const shortcutCode = await registry.mintPairingCode({ scopes: ["send"] });
    const shortcut = await registry.exchangePairingCode({
      code: shortcutCode.code,
      device_name: "iOS Shortcut",
      credential: "bearer",
    });
    expect(shortcut.ok).toBe(true);
    if (!shortcut.ok) {
      throw new Error("Expected shortcut pairing to succeed");
    }

    // Query-string token is never accepted.
    const queryTokenReq = new Request(
      `https://agent.example.ts.net/usp/v1/info?token=${shortcut.token}`,
    );
    const queryAuth = await registry.authenticateRequest(queryTokenReq);
    expect(queryAuth.ok).toBe(false);
    if (!queryAuth.ok) {
      expect(queryAuth.status).toBe(401);
      expect(queryAuth.problem.code).toBe("unauthorized");
    }

    // Valid bearer token: allowed for `send` and scope-free endpoints, 403 forbidden for `read`/`approve`.
    const sendReq = new Request("https://agent.example.ts.net/usp/v1/sessions/main/messages", {
      method: "POST",
      headers: { Authorization: `Bearer ${shortcut.token}` },
    });
    const sendAuth = await registry.authenticateRequest(sendReq, { requiredScope: "send" });
    expect(sendAuth.ok).toBe(true);

    const readAuth = await registry.authenticateRequest(sendReq, { requiredScope: "read" });
    expect(readAuth.ok).toBe(false);
    if (!readAuth.ok) {
      expect(readAuth.status).toBe(403);
      expect(readAuth.problem.code).toBe("forbidden");
      const resp = readAuth.response();
      expect(resp.status).toBe(403);
      expect(resp.headers.get("content-type")).toContain("application/problem+json");
    }

    const approveAuth = await registry.authenticateRequest(sendReq, { requiredScope: "approve" });
    expect(approveAuth.ok).toBe(false);
    if (!approveAuth.ok) {
      expect(approveAuth.status).toBe(403);
      expect(approveAuth.problem.code).toBe("forbidden");
    }

    // Multi-scope enforcement (`requiredScopes: ["read", "send"]`) rejects send-only credentials.
    const multiScopeDenied = await registry.authenticateRequest(sendReq, {
      requiredScopes: ["read", "send"],
    });
    expect(multiScopeDenied.ok).toBe(false);
    if (!multiScopeDenied.ok) {
      expect(multiScopeDenied.status).toBe(403);
      expect(multiScopeDenied.problem.code).toBe("forbidden");
      expect(multiScopeDenied.problem.detail).toContain('"read"');
    }

    // Admin list omits token_hash; revoke invalidates credential immediately.
    const listed = registry.listDevices();
    expect(listed).toHaveLength(1);
    expect(listed[0]?.device_id).toBe(shortcut.device.device_id);
    expect("token_hash" in (listed[0] as Record<string, unknown>)).toBe(false);

    expect(registry.revokeDevice(shortcut.device.device_id)).toBe(true);
    expect(registry.revokeDevice(shortcut.device.device_id)).toBe(false);
    expect(registry.listDevices()).toHaveLength(0);
    expect(registry.listDevices({ includeRevoked: true })).toHaveLength(1);

    const afterRevoke = await registry.authenticateRequest(sendReq, { requiredScope: "send" });
    expect(afterRevoke.ok).toBe(false);
    if (!afterRevoke.ok) {
      expect(afterRevoke.status).toBe(401);
      expect(afterRevoke.problem.code).toBe("unauthorized");
    }
  });
});

describe("cookie-authenticated Origin CSRF validation", () => {
  const ALLOWED = ["https://agent.acme.ts.net"];

  test("fails closed on sibling-host Origin mismatch, bad Sec-Fetch-Site, missing Origin on POST, or empty allowlist", async () => {
    const registry = new DeviceRegistry();
    const minted = await registry.mintPairingCode();
    const paired = await registry.exchangePairingCode({
      code: minted.code,
      device_name: "Home Browser",
      credential: "cookie",
    });
    if (!paired.ok) {
      throw new Error("Expected pairing to succeed");
    }

    // Exact matching Origin + Sec-Fetch-Site: same-origin passes.
    const okPost = new Request("https://agent.acme.ts.net/usp/v1/sessions/main/messages", {
      method: "POST",
      headers: {
        Cookie: `usp_session=${paired.token}`,
        Origin: "https://agent.acme.ts.net",
        "Sec-Fetch-Site": "same-origin",
      },
    });
    const okRes = await registry.authenticateRequest(okPost, {
      requiredScope: "send",
      allowedOrigins: ALLOWED,
    });
    expect(okRes.ok).toBe(true);
    if (okRes.ok) {
      expect(okRes.authMode).toBe("cookie");
    }

    // Sibling tailnet host Origin (same-site CSRF on *.ts.net) fails closed with 403.
    const siblingPost = new Request("https://agent.acme.ts.net/usp/v1/sessions/main/messages", {
      method: "POST",
      headers: {
        Cookie: `usp_session=${paired.token}`,
        Origin: "https://evil.acme.ts.net",
        "Sec-Fetch-Site": "same-site",
      },
    });
    const siblingRes = await registry.authenticateRequest(siblingPost, {
      requiredScope: "send",
      allowedOrigins: ALLOWED,
    });
    expect(siblingRes.ok).toBe(false);
    if (!siblingRes.ok) {
      expect(siblingRes.status).toBe(403);
      expect(siblingRes.problem.code).toBe("forbidden");
    }

    // Matching Origin but Sec-Fetch-Site: cross-site fails closed.
    const badFetchSite = new Request("https://agent.acme.ts.net/usp/v1/info", {
      method: "GET",
      headers: {
        Cookie: `usp_session=${paired.token}`,
        Origin: "https://agent.acme.ts.net",
        "Sec-Fetch-Site": "cross-site",
      },
    });
    expect(validateCookieOrigin(badFetchSite, ALLOWED).ok).toBe(false);

    // Mutating cookie request omitting Origin fails closed.
    const missingOriginPost = new Request("https://agent.acme.ts.net/usp/v1/approvals/resolve", {
      method: "POST",
      headers: {
        Cookie: `usp_session=${paired.token}`,
        "Sec-Fetch-Site": "same-origin",
      },
    });
    const missingRes = await registry.authenticateRequest(missingOriginPost, {
      requiredScope: "approve",
      allowedOrigins: ALLOWED,
    });
    expect(missingRes.ok).toBe(false);
    if (!missingRes.ok) {
      expect(missingRes.status).toBe(403);
      expect(missingRes.problem.code).toBe("forbidden");
    }

    // GET omitting Origin is allowed when Sec-Fetch-Site is same-origin (or absent),
    // but fails when allowedOrigins is empty or wildcard.
    const safeGet = new Request("https://agent.acme.ts.net/usp/v1/sessions", {
      method: "GET",
      headers: {
        Cookie: `usp_session=${paired.token}`,
        "Sec-Fetch-Site": "same-origin",
      },
    });
    expect(validateCookieOrigin(safeGet, ALLOWED).ok).toBe(true);
    expect(validateCookieOrigin(safeGet, []).ok).toBe(false);
    expect(validateCookieOrigin(safeGet, ["*"]).ok).toBe(false);

    // Origin header with path/trailing slash is rejected strictly.
    const pathOrigin = new Request("https://agent.acme.ts.net/usp/v1/info", {
      method: "GET",
      headers: {
        Cookie: `usp_session=${paired.token}`,
        Origin: "https://agent.acme.ts.net/evil",
      },
    });
    expect(validateCookieOrigin(pathOrigin, ALLOWED).ok).toBe(false);
  });

  test("shares single-use pairing codes across processes via pluggable PairingCodeStore", async () => {
    const sharedPairingStore = new InMemoryPairingCodeStore();
    const sharedDevices = new InMemoryDeviceStore();
    const cliRegistry = new DeviceRegistry({
      store: sharedDevices,
      pairingStore: sharedPairingStore,
    });
    const daemonRegistry = new DeviceRegistry({
      store: sharedDevices,
      pairingStore: sharedPairingStore,
    });

    const minted = await cliRegistry.mintPairingCode({ scopes: ["read", "send"] });
    const exchanged = await daemonRegistry.exchangePairingCode({
      code: minted.code,
      device_name: "Out-of-band CLI phone",
      credential: "bearer",
    });
    expect(exchanged.ok).toBe(true);
    if (exchanged.ok) {
      expect(exchanged.device.scopes).toEqual(["read", "send"]);
    }

    // Replaying the same code fails closed even through the original minter.
    const replay = await cliRegistry.exchangePairingCode({
      code: minted.code,
      device_name: "Replay",
      credential: "bearer",
    });
    expect(replay.ok).toBe(false);
  });

  test("device_admin helpers enforce admin scope, scope ceiling, implicit non-admin default, rate limit, and onRevoke", async () => {
    let nowMs = 1_700_000_000_000;
    const revokedIds: string[] = [];
    const registry = new DeviceRegistry({
      now: () => nowMs,
      pairingMintRateLimit: { maxRequests: 2, windowMs: 60_000 },
      onRevoke: (deviceId) => revokedIds.push(deviceId),
    });

    // Default mintPairingCode omits admin unless requested explicitly
    const defaultCode = await registry.mintPairingCode();
    expect(defaultCode.scopes).toEqual(["read", "send", "approve"]);
    expect(defaultCode.scopes).not.toContain("admin");

    const regularPair = await registry.exchangePairingCode({
      code: defaultCode.code,
      device_name: "Regular Phone",
      credential: "bearer",
    });
    expect(regularPair.ok).toBe(true);
    if (!regularPair.ok) return;

    // Non-admin caller cannot mint pairing codes
    const forbiddenMint = await registry.mintPairingCodeForDevice(regularPair.device, {
      baseUrl: "https://agent.example.ts.net",
    });
    expect(forbiddenMint.ok).toBe(false);
    if (!forbiddenMint.ok) {
      expect(forbiddenMint.status).toBe(403);
      expect(forbiddenMint.problem.code).toBe("forbidden");
    }

    // Restricted admin (read + admin only) cannot escalate to send or approve
    const restrictedAdminCode = await registry.mintPairingCode({ scopes: ["read", "admin"] });
    const restrictedAdmin = await registry.exchangePairingCode({
      code: restrictedAdminCode.code,
      device_name: "Restricted Admin",
      credential: "bearer",
    });
    expect(restrictedAdmin.ok).toBe(true);
    if (!restrictedAdmin.ok) return;

    const escalated = await registry.mintPairingCodeForDevice(restrictedAdmin.device, {
      scopes: ["read", "send"],
      baseUrl: "https://agent.example.ts.net",
    });
    expect(escalated.ok).toBe(false);
    if (!escalated.ok) {
      expect(escalated.status).toBe(403);
      expect(escalated.problem.code).toBe("forbidden");
    }

    // Default scopes for restricted admin omit admin (yields ["read"])
    const implicitOk = await registry.mintPairingCodeForDevice(restrictedAdmin.device, {
      baseUrl: "https://agent.example.ts.net",
    });
    expect(implicitOk.ok).toBe(true);
    if (implicitOk.ok) {
      expect(implicitOk.minted.scopes).toEqual(["read"]);
      expect(implicitOk.pair_url).toBe(
        `https://agent.example.ts.net/#pair=${implicitOk.minted.code}`,
      );
    }

    // Explicit admin request succeeds when caller holds admin
    const explicitAdmin = await registry.mintPairingCodeForDevice(restrictedAdmin.device, {
      scopes: ["read", "admin"],
      baseUrl: "https://agent.example.ts.net",
    });
    expect(explicitAdmin.ok).toBe(true);
    if (explicitAdmin.ok) {
      expect(explicitAdmin.minted.scopes).toEqual(["read", "admin"]);
    }

    // 3rd mint within 60s window hits rate limit (429)
    const rateLimited = await registry.mintPairingCodeForDevice(restrictedAdmin.device, {
      baseUrl: "https://agent.example.ts.net",
    });
    expect(rateLimited.ok).toBe(false);
    if (!rateLimited.ok) {
      expect(rateLimited.status).toBe(429);
      expect(rateLimited.problem.code).toBe("rate_limited");
      expect(rateLimited.retryAfterSeconds).toBeGreaterThanOrEqual(1);
    }

    // Advance past window -> minting works again
    nowMs += 61_000;
    const afterWindow = await registry.mintPairingCodeForDevice(restrictedAdmin.device, {
      baseUrl: "https://agent.example.ts.net",
    });
    expect(afterWindow.ok).toBe(true);

    // listDeviceSummaries marks current device and never leaks token material
    const summaries = registry.listDeviceSummaries(restrictedAdmin.device.device_id);
    expect(summaries).toHaveLength(2);
    expect(summaries.find((d) => d.device_id === restrictedAdmin.device.device_id)?.current).toBe(
      true,
    );
    expect(summaries.find((d) => d.device_id === regularPair.device.device_id)?.current).toBe(
      false,
    );
    expect(JSON.stringify(summaries)).not.toContain("token_hash");
    expect(JSON.stringify(summaries)).not.toContain(regularPair.token);

    // revokeDevice fires onRevoke exactly once
    expect(registry.revokeDevice(regularPair.device.device_id)).toBe(true);
    expect(registry.revokeDevice(regularPair.device.device_id)).toBe(false);
    expect(revokedIds).toEqual([regularPair.device.device_id]);
  });
});
