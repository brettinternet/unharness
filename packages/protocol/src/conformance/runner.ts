import { computeActionHash } from "../action-hash";
import { type ApprovalRequest, ResolveApprovalsResponseSchema } from "../schemas/approvals";
import {
  type ErrorCode,
  formatEventId,
  ProblemDetailsSchema,
  parseEventId,
  USP_BASE_PATH,
  USP_PROTOCOL_VERSION,
} from "../schemas/common";
import {
  ApprovalResolvedEventSchema,
  MessageCreatedEventSchema,
  MessageUpdatedEventSchema,
  ReplayCompleteEventSchema,
  RunFinishedEventSchema,
  SessionSnapshotEventSchema,
  SessionsSnapshotEventSchema,
  SessionUpdatedEventSchema,
} from "../schemas/events";
import { type InfoResponse, InfoResponseSchema } from "../schemas/info";
import { SendMessageResponseSchema, StopResponseSchema } from "../schemas/messages";
import { PairResponseSchema } from "../schemas/pairing";
import {
  AttentionResponseSchema,
  ListSessionsResponseSchema,
  ReadCursorResponseSchema,
  type SessionSummary,
} from "../schemas/sessions";
import { parseSseStream, type RawSseFrame } from "../sse-client";
import { assertSecureUspUrl } from "../transport";
import { probeTlsX25519Mlkem768 } from "./tls-probe";
import type {
  ConformanceCheckResult,
  ConformanceReport,
  ConformanceRunnerOptions,
  ExpiredApprovalHandle,
} from "./types";

const LIVE_EVENT_NAMES = new Set([
  "message.partial",
  "text.delta",
  "thinking.delta",
  "tool.progress",
  "session.updated",
  "replay.complete",
]);

const WRONG_ACTION_HASH = "sha256:0000000000000000000000000000000000000000000000000000000000000000";

/** Extract the pairing code from a `#pair=<code>` link or return a bare code as-is. */
export function extractPairingCode(linkOrCode: string): string {
  const trimmed = linkOrCode.trim();
  if (trimmed.length === 0) {
    throw new TypeError("Pairing link or code must be non-empty");
  }
  const hashIndex = trimmed.indexOf("#pair=");
  if (hashIndex !== -1) {
    const code = trimmed.slice(hashIndex + "#pair=".length).split("&")[0] ?? "";
    if (code.length === 0) {
      throw new TypeError(`Pairing link "${linkOrCode}" has an empty #pair= fragment`);
    }
    return decodeURIComponent(code);
  }
  return trimmed;
}

/** Derive base URL from a pairing link when `--url` is omitted. */
export function extractBaseUrlFromPairingLink(link: string): string | null {
  try {
    const parsed = new URL(link);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.origin;
    }
    return null;
  } catch {
    return null;
  }
}

/** Generate a portable RFC 9562 UUIDv7 string for `idempotency_key`. */
export function generateUuidV7(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const now = BigInt(Date.now());
  bytes[0] = Number((now >> 40n) & 0xffn);
  bytes[1] = Number((now >> 32n) & 0xffn);
  bytes[2] = Number((now >> 24n) & 0xffn);
  bytes[3] = Number((now >> 16n) & 0xffn);
  bytes[4] = Number((now >> 8n) & 0xffn);
  bytes[5] = Number(now & 0xffn);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x70;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;

  let hex = "";
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, "0");
  }
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

class CheckSkipError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "CheckSkipError";
  }
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function assertProblem(
  response: Response,
  expectedStatus: number,
  expectedCode: ErrorCode,
  context: string,
): Promise<void> {
  const text = await response.text();
  assert(
    response.status === expectedStatus,
    `${context}: expected HTTP ${expectedStatus}, got ${response.status} (${text.slice(0, 200)})`,
  );
  const contentType = response.headers.get("content-type") ?? "";
  assert(
    contentType.toLowerCase().includes("application/problem+json"),
    `${context}: expected application/problem+json Content-Type, got "${contentType}"`,
  );
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(text);
  } catch {
    throw new Error(`${context}: response body is not valid JSON: ${text.slice(0, 200)}`);
  }
  const parsed = ProblemDetailsSchema.safeParse(parsedJson);
  assert(
    parsed.success,
    `${context}: response did not match RFC 9457 ProblemDetailsSchema: ${parsed.success ? "" : parsed.error.message}`,
  );
  assert(
    parsed.data.code === expectedCode,
    `${context}: expected problem code "${expectedCode}", got "${parsed.data.code}"`,
  );
}

interface CollectedStream {
  readonly frames: RawSseFrame[];
  waitFor: (
    predicate: (frame: RawSseFrame) => boolean,
    label: string,
    timeoutMs?: number,
  ) => Promise<RawSseFrame>;
  close: () => void;
}

async function openCollectedStream(
  url: string,
  headers: Record<string, string>,
  defaultTimeoutMs: number,
): Promise<CollectedStream> {
  const controller = new AbortController();
  const response = await fetch(url, {
    method: "GET",
    headers: {
      Accept: "text/event-stream",
      "Cache-Control": "no-cache",
      ...headers,
    },
    signal: controller.signal,
  });
  if (!response.ok || response.body === null) {
    const bodyText = await response.text().catch(() => "");
    controller.abort();
    throw new Error(
      `Failed to open SSE stream ${url}: HTTP ${response.status} (${bodyText.slice(0, 200)})`,
    );
  }

  const frames: RawSseFrame[] = [];
  const waiters: Array<{
    predicate: (frame: RawSseFrame) => boolean;
    resolve: (frame: RawSseFrame) => void;
  }> = [];

  void parseSseStream(
    response.body,
    (frame) => {
      frames.push(frame);
      for (let i = waiters.length - 1; i >= 0; i -= 1) {
        const waiter = waiters[i];
        if (waiter?.predicate(frame)) {
          waiters.splice(i, 1);
          waiter.resolve(frame);
        }
      }
    },
    undefined,
    controller.signal,
  ).catch(() => {
    // Stream aborted/closed cleanly.
  });

  return {
    frames,
    waitFor(predicate, label, timeoutMs = defaultTimeoutMs): Promise<RawSseFrame> {
      const existing = frames.find(predicate);
      if (existing !== undefined) {
        return Promise.resolve(existing);
      }
      return new Promise<RawSseFrame>((resolve, reject) => {
        const entry = {
          predicate,
          resolve: (frame: RawSseFrame) => {
            clearTimeout(timer);
            resolve(frame);
          },
        };
        const timer = setTimeout(() => {
          const idx = waiters.indexOf(entry);
          if (idx !== -1) {
            waiters.splice(idx, 1);
          }
          reject(
            new Error(
              `Timed out after ${timeoutMs}ms waiting for SSE frame (${label}); received ${frames.length} frames [${frames.map((f) => f.event).join(", ")}]`,
            ),
          );
        }, timeoutMs);
        waiters.push(entry);
      });
    },
    close(): void {
      controller.abort();
    },
  };
}

function parseFrameJson(frame: RawSseFrame): Record<string, unknown> {
  return JSON.parse(frame.data) as Record<string, unknown>;
}

/**
 * Execute the full USP v0 conformance suite against a target backend URL and pairing link.
 *
 * Returns a machine-readable `ConformanceReport` with per-check pass/fail/skip outcomes.
 */
export async function runConformanceSuite(
  options: ConformanceRunnerOptions,
): Promise<ConformanceReport> {
  const startedAtMs = Date.now();
  const startedAt = new Date(startedAtMs).toISOString();
  const timeoutMs = options.timeoutMs ?? 5_000;
  const checks: ConformanceCheckResult[] = [];

  const recordCheck = async (
    id: string,
    name: string,
    fn: () => Promise<string | undefined>,
  ): Promise<boolean> => {
    const t0 = Date.now();
    try {
      const detail = await fn();
      checks.push({
        id,
        name,
        status: "pass",
        duration_ms: Date.now() - t0,
        ...(detail !== undefined ? { detail } : {}),
      });
      return true;
    } catch (err) {
      if (err instanceof CheckSkipError) {
        checks.push({
          id,
          name,
          status: "skip",
          duration_ms: Date.now() - t0,
          detail: err.message,
        });
        return true;
      }
      checks.push({
        id,
        name,
        status: "fail",
        duration_ms: Date.now() - t0,
        detail: err instanceof Error ? err.message : String(err),
      });
      return false;
    }
  };

  let normalizedBaseUrl = options.baseUrl.replace(/\/+$/, "");
  let secureOrigin = "";

  // 1. Transport security + native TCP TLS 1.3 X25519MLKEM768 (0x11ec) probe
  const transportOk = await recordCheck(
    "transport.tls_x25519mlkem768",
    "Transport URL security and native TCP TLS 1.3 X25519MLKEM768 (0x11ec) probe",
    async () => {
      const parsed = assertSecureUspUrl(options.baseUrl);
      normalizedBaseUrl = parsed.origin + parsed.pathname.replace(/\/+$/, "");
      secureOrigin = parsed.origin;

      if (options.skipTlsProbe) {
        throw new CheckSkipError("TLS probe skipped via --skip-tls-probe");
      }
      const probe = await probeTlsX25519Mlkem768(parsed, { timeoutMs });
      if (probe.skipped) {
        throw new CheckSkipError(probe.detail);
      }
      assert(probe.ok, probe.detail);
      return probe.detail;
    },
  );

  const apiUrl = (path: string): string => `${normalizedBaseUrl}${USP_BASE_PATH}${path}`;

  // Helper to build final report early if foundational steps fail
  const buildReport = (): ConformanceReport => {
    const finishedAtMs = Date.now();
    let passed = 0;
    let failed = 0;
    let skipped = 0;
    for (const check of checks) {
      if (check.status === "pass") passed += 1;
      else if (check.status === "fail") failed += 1;
      else skipped += 1;
    }
    return {
      protocol: USP_PROTOCOL_VERSION,
      target: normalizedBaseUrl,
      started_at: startedAt,
      finished_at: new Date(finishedAtMs).toISOString(),
      duration_ms: finishedAtMs - startedAtMs,
      ok: failed === 0,
      summary: {
        total: checks.length,
        passed,
        failed,
        skipped,
      },
      checks,
    };
  };

  if (!transportOk) {
    return buildReport();
  }

  // 2. Fail-closed 401 on GET /info and all routes except POST /pair
  await recordCheck(
    "auth.fail_closed_401",
    "Fail-closed 401 unauthorized on GET /info and all routes except POST /pair",
    async () => {
      const unauthRoutes: Array<{ method: string; path: string; body?: unknown }> = [
        { method: "GET", path: "/info" },
        { method: "DELETE", path: "/devices/current" },
        { method: "GET", path: "/sessions" },
        { method: "POST", path: "/sessions", body: { idempotency_key: generateUuidV7() } },
        { method: "GET", path: "/attention" },
        { method: "GET", path: "/events" },
        { method: "GET", path: "/sessions/main/events" },
        { method: "GET", path: "/sessions/main/history" },
        {
          method: "POST",
          path: "/sessions/main/messages",
          body: { idempotency_key: generateUuidV7(), text: "unauth" },
        },
        { method: "POST", path: "/sessions/main/read", body: { seq: 1 } },
        {
          method: "POST",
          path: "/sessions/main/stop",
          body: { idempotency_key: generateUuidV7() },
        },
        {
          method: "POST",
          path: "/approvals/resolve",
          body: { idempotency_key: generateUuidV7(), resolutions: [] },
        },
        { method: "GET", path: "/artifacts/art_unauth_probe" },
        { method: "POST", path: "/transcribe" },
      ];

      for (const route of unauthRoutes) {
        const res = await fetch(apiUrl(route.path), {
          method: route.method,
          headers: route.body !== undefined ? { "Content-Type": "application/json" } : undefined,
          body: route.body !== undefined ? JSON.stringify(route.body) : undefined,
        });
        await assertProblem(res, 401, "unauthorized", `${route.method} ${route.path}`);
      }
      return `Verified fail-closed 401 unauthorized on ${unauthRoutes.length} routes`;
    },
  );

  // 3. Single-use expiring pairing codes
  let primaryToken = "";
  let primaryDeviceId = "";
  const pairOk = await recordCheck(
    "auth.pairing_single_use_and_expiry",
    "Single-use pairing code exchange, replay rejection, and expiration enforcement",
    async () => {
      const code = extractPairingCode(options.pairingLink);

      // Exchange primary pairing code
      const pairRes = await fetch(apiUrl("/pair"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code,
          device_name: "USP Conformance Runner",
          credential: "bearer",
        }),
      });
      const pairText = await pairRes.text();
      assert(pairRes.status === 200, `POST /pair failed: HTTP ${pairRes.status} (${pairText})`);
      const parsedPair = PairResponseSchema.safeParse(JSON.parse(pairText));
      assert(
        parsedPair.success,
        `POST /pair response invalid: ${parsedPair.success ? "" : parsedPair.error.message}`,
      );
      assert(
        parsedPair.data.token !== undefined && parsedPair.data.token.length > 0,
        "POST /pair with credential='bearer' must return non-empty token",
      );
      primaryToken = parsedPair.data.token;
      primaryDeviceId = parsedPair.data.device_id;

      // Single-use replay check
      const replayRes = await fetch(apiUrl("/pair"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code,
          device_name: "Replay Attempt",
          credential: "bearer",
        }),
      });
      await assertProblem(replayRes, 401, "pairing_invalid", "POST /pair single-use replay");

      // Invalid synthetic code check
      const badRes = await fetch(apiUrl("/pair"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code: "invalid_conformance_pairing_code_00000000000",
          device_name: "Unknown Code",
          credential: "bearer",
        }),
      });
      await assertProblem(badRes, 401, "pairing_invalid", "POST /pair unknown code");

      // Expiring pairing code check (when link or mintPairingCode callback is available)
      let expiredCode: string | null = null;
      if (options.expiredPairingLink !== undefined) {
        expiredCode = extractPairingCode(options.expiredPairingLink);
      } else if (options.mintPairingCode !== undefined) {
        const minted = await options.mintPairingCode({ ttlMs: 30 });
        await sleep(50);
        expiredCode = minted.code;
      }

      if (expiredCode !== null) {
        const expRes = await fetch(apiUrl("/pair"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            code: expiredCode,
            device_name: "Expired Code Device",
            credential: "bearer",
          }),
        });
        await assertProblem(expRes, 401, "pairing_invalid", "POST /pair expired code");
        return `Paired ${primaryDeviceId}, rejected replay, unknown, and expired codes`;
      }

      return `Paired ${primaryDeviceId}, rejected replay and unknown codes`;
    },
  );

  if (!pairOk || primaryToken === "") {
    return buildReport();
  }

  const bearerHeaders = (extra?: Record<string, string>): Record<string, string> => ({
    Authorization: `Bearer ${primaryToken}`,
    ...extra,
  });

  // 4. GET /info capability schema
  let info!: InfoResponse;
  const infoOk = await recordCheck(
    "info.capability_schema",
    "GET /info conforms to USP v0 capability schema",
    async () => {
      const res = await fetch(apiUrl("/info"), { headers: bearerHeaders() });
      const text = await res.text();
      assert(res.status === 200, `GET /info returned HTTP ${res.status}: ${text}`);
      const parsed = InfoResponseSchema.safeParse(JSON.parse(text));
      assert(
        parsed.success,
        `GET /info schema mismatch: ${parsed.success ? "" : parsed.error.message}`,
      );
      info = parsed.data;
      assert(info.scopes.length > 0, "GET /info must return at least one scope");
      return `backend_id=${info.backend_id}, scopes=[${info.scopes.join(",")}]`;
    },
  );

  if (!infoOk) {
    return buildReport();
  }

  // Discover target session
  let sessionId = options.sessionId ?? "";
  let initialSession!: SessionSummary;
  const discoverSession = async (): Promise<SessionSummary> => {
    const res = await fetch(apiUrl("/sessions"), { headers: bearerHeaders() });
    const text = await res.text();
    assert(res.status === 200, `GET /sessions returned HTTP ${res.status}: ${text}`);
    const parsed = ListSessionsResponseSchema.safeParse(JSON.parse(text));
    assert(
      parsed.success,
      `GET /sessions schema invalid: ${parsed.success ? "" : parsed.error.message}`,
    );
    assert(parsed.data.sessions.length > 0, "Backend must expose at least one session");
    const chosen =
      (sessionId !== ""
        ? parsed.data.sessions.find((s) => s.id === sessionId)
        : parsed.data.sessions.find((s) => s.default === true)) ?? parsed.data.sessions[0];
    assert(chosen !== undefined, `Target session "${sessionId}" not found`);
    sessionId = chosen.id;
    return chosen;
  };

  try {
    initialSession = await discoverSession();
  } catch (err) {
    checks.push({
      id: "sessions.index",
      name: "GET /sessions index discovery",
      status: "fail",
      duration_ms: 0,
      detail: err instanceof Error ? err.message : String(err),
    });
    return buildReport();
  }

  // 5. Query-string credential rejection
  await recordCheck(
    "auth.query_string_credential_rejected",
    "Query-string credentials (?token=, ?access_token=, ?bearer=) are always rejected with 401",
    async () => {
      const targets = [
        `/info?token=${encodeURIComponent(primaryToken)}`,
        `/sessions?access_token=${encodeURIComponent(primaryToken)}`,
        `/events?token=${encodeURIComponent(primaryToken)}`,
        `/sessions/${encodeURIComponent(sessionId)}/events?bearer=${encodeURIComponent(primaryToken)}`,
      ];
      for (const path of targets) {
        const res = await fetch(apiUrl(path));
        await assertProblem(res, 401, "unauthorized", `GET ${path.split("?")[0]}?<query_cred>`);
      }
      return `Rejected query-string credentials across ${targets.length} endpoints`;
    },
  );

  // 6. Cookie same-site Origin CSRF enforcement
  await recordCheck(
    "auth.cookie_origin_csrf",
    "Cookie pairing (HttpOnly; SameSite=Strict) and exact Origin / Sec-Fetch-Site CSRF enforcement",
    async () => {
      let cookieCode: string | null = null;
      if (options.cookiePairingLink !== undefined) {
        cookieCode = extractPairingCode(options.cookiePairingLink);
      } else if (options.mintPairingCode !== undefined) {
        const minted = await options.mintPairingCode({ scopes: ["read", "send", "approve"] });
        cookieCode = minted.code;
      }
      if (cookieCode === null) {
        throw new CheckSkipError(
          "No --cookie-pair link provided; pass --cookie-pair to test cookie Origin CSRF",
        );
      }

      const pairRes = await fetch(apiUrl("/pair"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code: cookieCode,
          device_name: "Conformance Cookie Device",
          credential: "cookie",
        }),
      });
      const pairText = await pairRes.text();
      assert(pairRes.status === 200, `Cookie POST /pair failed: HTTP ${pairRes.status}`);
      const parsed = PairResponseSchema.safeParse(JSON.parse(pairText));
      assert(parsed.success, "Cookie POST /pair response schema invalid");
      assert(
        parsed.data.token === undefined,
        "Cookie POST /pair must omit token from JSON response body",
      );

      const setCookie = pairRes.headers.get("set-cookie") ?? "";
      assert(setCookie.includes("HttpOnly"), `Set-Cookie missing HttpOnly: ${setCookie}`);
      assert(
        setCookie.includes("SameSite=Strict"),
        `Set-Cookie missing SameSite=Strict: ${setCookie}`,
      );
      const cookiePair = setCookie.split(";")[0]?.trim() ?? "";
      assert(cookiePair.includes("="), "Set-Cookie missing name=value pair");

      try {
        // Exact matching Origin succeeds
        const okRes = await fetch(apiUrl("/info"), {
          headers: {
            Cookie: cookiePair,
            Origin: secureOrigin,
            "Sec-Fetch-Site": "same-origin",
          },
        });
        assert(okRes.status === 200, `Cookie GET /info with valid Origin returned ${okRes.status}`);

        // Sibling tailnet host Origin fails closed with 403 forbidden
        const siblingRes = await fetch(apiUrl("/info"), {
          headers: {
            Cookie: cookiePair,
            Origin: "https://sibling-host.example.ts.net",
          },
        });
        await assertProblem(siblingRes, 403, "forbidden", "Cookie GET /info sibling Origin");

        // Sec-Fetch-Site: same-site fails closed with 403 forbidden
        const fetchSiteRes = await fetch(apiUrl("/info"), {
          headers: {
            Cookie: cookiePair,
            Origin: secureOrigin,
            "Sec-Fetch-Site": "same-site",
          },
        });
        await assertProblem(
          fetchSiteRes,
          403,
          "forbidden",
          "Cookie GET /info Sec-Fetch-Site: same-site",
        );

        // Mutating POST without Origin fails closed with 403 forbidden
        const noOriginPost = await fetch(
          apiUrl(`/sessions/${encodeURIComponent(sessionId)}/read`),
          {
            method: "POST",
            headers: {
              Cookie: cookiePair,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ seq: 0 }),
          },
        );
        await assertProblem(
          noOriginPost,
          403,
          "forbidden",
          "Cookie POST /read without Origin header",
        );
      } finally {
        await fetch(apiUrl("/devices/current"), {
          method: "DELETE",
          headers: {
            Cookie: cookiePair,
            Origin: secureOrigin,
            "Sec-Fetch-Site": "same-origin",
          },
        });
      }

      return "Verified HttpOnly/SameSite=Strict cookie + Origin/Sec-Fetch-Site CSRF checks";
    },
  );

  // 7. Scope enforcement (`403 forbidden` outside a credential's scopes)
  await recordCheck(
    "auth.scope_enforcement",
    "Scope enforcement returns 403 forbidden outside a credential's minted scopes",
    async () => {
      let readCode: string | null = options.readOnlyPairingLink
        ? extractPairingCode(options.readOnlyPairingLink)
        : null;
      let sendCode: string | null = options.sendOnlyPairingLink
        ? extractPairingCode(options.sendOnlyPairingLink)
        : null;

      if (readCode === null && options.mintPairingCode !== undefined) {
        readCode = (await options.mintPairingCode({ scopes: ["read"] })).code;
      }
      if (sendCode === null && options.mintPairingCode !== undefined) {
        sendCode = (await options.mintPairingCode({ scopes: ["send"] })).code;
      }

      if (readCode === null && sendCode === null) {
        throw new CheckSkipError(
          "No scoped pairing links provided; pass --read-only-pair / --send-only-pair",
        );
      }

      const verified: string[] = [];

      if (readCode !== null) {
        const pairRes = await fetch(apiUrl("/pair"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            code: readCode,
            device_name: "Read-Only Device",
            credential: "bearer",
          }),
        });
        assert(pairRes.status === 200, `read-only pair failed: HTTP ${pairRes.status}`);
        const { token } = PairResponseSchema.parse(await pairRes.json());
        assert(token !== undefined, "read-only bearer token missing");
        const h = { Authorization: `Bearer ${token}` };

        try {
          const infoRes = await fetch(apiUrl("/info"), { headers: h });
          assert(infoRes.status === 200, "read-only GET /info should succeed");
          const readInfo = InfoResponseSchema.parse(await infoRes.json());
          assert(
            readInfo.scopes.length === 1 && readInfo.scopes[0] === "read",
            `Expected scopes=['read'], got [${readInfo.scopes.join(",")}]`,
          );

          const msgRes = await fetch(
            apiUrl(`/sessions/${encodeURIComponent(sessionId)}/messages`),
            {
              method: "POST",
              headers: { ...h, "Content-Type": "application/json" },
              body: JSON.stringify({ idempotency_key: generateUuidV7(), text: "denied" }),
            },
          );
          await assertProblem(msgRes, 403, "forbidden", "read-only POST /messages");

          const approveRes = await fetch(apiUrl("/approvals/resolve"), {
            method: "POST",
            headers: { ...h, "Content-Type": "application/json" },
            body: JSON.stringify({
              idempotency_key: generateUuidV7(),
              resolutions: [
                {
                  approval_id: "appr_scope_probe",
                  option_id: "allow",
                  action_hash: WRONG_ACTION_HASH,
                },
              ],
            }),
          });
          await assertProblem(approveRes, 403, "forbidden", "read-only POST /approvals/resolve");
          verified.push("read-only");
        } finally {
          await fetch(apiUrl("/devices/current"), { method: "DELETE", headers: h });
        }
      }

      if (sendCode !== null) {
        const pairRes = await fetch(apiUrl("/pair"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            code: sendCode,
            device_name: "Send-Only Device",
            credential: "bearer",
          }),
        });
        assert(pairRes.status === 200, `send-only pair failed: HTTP ${pairRes.status}`);
        const { token } = PairResponseSchema.parse(await pairRes.json());
        assert(token !== undefined, "send-only bearer token missing");
        const h = { Authorization: `Bearer ${token}` };

        try {
          const infoRes = await fetch(apiUrl("/info"), { headers: h });
          assert(infoRes.status === 200, "send-only GET /info should succeed");
          const sendInfo = InfoResponseSchema.parse(await infoRes.json());
          assert(
            sendInfo.scopes.length === 1 && sendInfo.scopes[0] === "send",
            `Expected scopes=['send'], got [${sendInfo.scopes.join(",")}]`,
          );

          const sessRes = await fetch(apiUrl("/sessions"), { headers: h });
          await assertProblem(sessRes, 403, "forbidden", "send-only GET /sessions");

          const attnRes = await fetch(apiUrl("/attention"), { headers: h });
          await assertProblem(attnRes, 403, "forbidden", "send-only GET /attention");

          const evRes = await fetch(apiUrl("/events"), { headers: h });
          await assertProblem(evRes, 403, "forbidden", "send-only GET /events");

          const approveRes = await fetch(apiUrl("/approvals/resolve"), {
            method: "POST",
            headers: { ...h, "Content-Type": "application/json" },
            body: JSON.stringify({
              idempotency_key: generateUuidV7(),
              resolutions: [
                {
                  approval_id: "appr_scope_probe",
                  option_id: "allow",
                  action_hash: WRONG_ACTION_HASH,
                },
              ],
            }),
          });
          await assertProblem(approveRes, 403, "forbidden", "send-only POST /approvals/resolve");
          verified.push("send-only");
        } finally {
          await fetch(apiUrl("/devices/current"), { method: "DELETE", headers: h });
        }
      }

      return `Verified 403 forbidden scope boundaries for ${verified.join(" & ")} credentials`;
    },
  );

  // 8. Tolerance of unknown request fields (USP §1 forward compatibility)
  await recordCheck(
    "compat.unknown_request_fields",
    "Server ignores unrecognized request fields (forward compatibility)",
    async () => {
      const readRes = await fetch(apiUrl(`/sessions/${encodeURIComponent(sessionId)}/read`), {
        method: "POST",
        headers: bearerHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          seq: initialSession.read_seq,
          _usp_future_field: { version: 99, enabled: true },
        }),
      });
      assert(
        readRes.status === 200,
        `POST /read rejected unknown request field with HTTP ${readRes.status}`,
      );

      if (info.capabilities.stop) {
        const stopRes = await fetch(apiUrl(`/sessions/${encodeURIComponent(sessionId)}/stop`), {
          method: "POST",
          headers: bearerHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({
            idempotency_key: generateUuidV7(),
            target_id: "nonexistent_unknown_field_probe",
            _usp_future_stop_reason: "conformance_probe",
          }),
        });
        assert(
          stopRes.status === 200 || stopRes.status === 501,
          `POST /stop rejected unknown request field with HTTP ${stopRes.status}`,
        );
      }

      return "Verified unknown request fields tolerated on POST /read and POST /stop";
    },
  );

  // 9. GET /attention and backend stream (`GET /events`) snapshot
  await recordCheck(
    "attention.endpoint_and_backend_stream",
    "GET /attention schema and GET /events initial sessions.snapshot",
    async () => {
      const attnRes = await fetch(apiUrl("/attention"), { headers: bearerHeaders() });
      const attnText = await attnRes.text();
      assert(attnRes.status === 200, `GET /attention returned HTTP ${attnRes.status}: ${attnText}`);
      const parsedAttn = AttentionResponseSchema.safeParse(JSON.parse(attnText));
      assert(
        parsedAttn.success,
        `GET /attention schema invalid: ${parsedAttn.success ? "" : parsedAttn.error.message}`,
      );

      const backendStream = await openCollectedStream(
        apiUrl("/events"),
        bearerHeaders(),
        timeoutMs,
      );
      try {
        const snapFrame = await backendStream.waitFor(
          (f) => f.event === "sessions.snapshot",
          "sessions.snapshot",
        );
        assert(snapFrame.id === undefined, "sessions.snapshot must not carry an SSE id");
        const parsedSnap = SessionsSnapshotEventSchema.safeParse(parseFrameJson(snapFrame));
        assert(
          parsedSnap.success,
          `sessions.snapshot invalid: ${parsedSnap.success ? "" : parsedSnap.error.message}`,
        );
      } finally {
        backendStream.close();
      }

      return `pending_approvals=${parsedAttn.data.pending_approvals.length}, open_questions=${parsedAttn.data.open_questions.length}`;
    },
  );

  // Helper to emit a quick durable event (prefers a listed command so no long run is started)
  const firstCommand = info.commands?.[0];
  const emitQuickDurableEvent = async (): Promise<void> => {
    const text = firstCommand !== undefined ? `/${firstCommand.name}` : "conformance ping";
    const res = await fetch(apiUrl(`/sessions/${encodeURIComponent(sessionId)}/messages`), {
      method: "POST",
      headers: bearerHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        idempotency_key: generateUuidV7(),
        text,
        _usp_unknown_ok: true,
      }),
    });
    assert(res.status === 202, `emitQuickDurableEvent POST /messages returned HTTP ${res.status}`);
  };

  // 10. SSE snapshot, replay via Last-Event-ID, epoch mismatch fallback, and replay.complete framing
  await recordCheck(
    "stream.snapshot_replay_and_framing",
    "Cold snapshot, epoch-mismatch snapshot fallback, Last-Event-ID replay, and replay.complete framing",
    async () => {
      // Cold connect (no Last-Event-ID) -> session.snapshot + replay.complete
      const coldStream = await openCollectedStream(
        apiUrl(`/sessions/${encodeURIComponent(sessionId)}/events`),
        bearerHeaders(),
        timeoutMs,
      );
      let epoch = "";
      let beforeSeq = 0;
      try {
        const snapFrame = await coldStream.waitFor(
          (f) => f.event === "session.snapshot",
          "cold session.snapshot",
        );
        const snapData = SessionSnapshotEventSchema.parse(parseFrameJson(snapFrame));
        epoch = snapData.epoch;
        beforeSeq = snapData.last_seq;
        assert(
          snapFrame.id === formatEventId(epoch, beforeSeq),
          `Expected session.snapshot SSE id "${formatEventId(epoch, beforeSeq)}", got "${String(snapFrame.id)}"`,
        );

        const completeFrame = await coldStream.waitFor(
          (f) => f.event === "replay.complete",
          "cold replay.complete",
        );
        assert(completeFrame.id === undefined, "replay.complete must not carry an SSE id");
        const completeData = ReplayCompleteEventSchema.parse(parseFrameJson(completeFrame));
        assert(
          completeData.last_seq === beforeSeq,
          `replay.complete last_seq (${completeData.last_seq}) !== snapshot last_seq (${beforeSeq})`,
        );
      } finally {
        coldStream.close();
      }

      // Epoch mismatch -> must fall back to session.snapshot + replay.complete
      const mismatchStream = await openCollectedStream(
        apiUrl(`/sessions/${encodeURIComponent(sessionId)}/events`),
        bearerHeaders({ "Last-Event-ID": "mismatched_epoch_0000:1" }),
        timeoutMs,
      );
      try {
        const snapFrame = await mismatchStream.waitFor(
          (f) => f.event === "session.snapshot",
          "epoch-mismatch session.snapshot",
        );
        const snapData = SessionSnapshotEventSchema.parse(parseFrameJson(snapFrame));
        assert(snapData.epoch === epoch, "Epoch-mismatch snapshot returned unexpected epoch");
        await mismatchStream.waitFor(
          (f) => f.event === "replay.complete",
          "epoch-mismatch replay.complete",
        );
      } finally {
        mismatchStream.close();
      }

      // Emit at least one new durable event, then replay from <epoch>:<beforeSeq>
      await emitQuickDurableEvent();

      const replayStream = await openCollectedStream(
        apiUrl(`/sessions/${encodeURIComponent(sessionId)}/events`),
        bearerHeaders({ "Last-Event-ID": formatEventId(epoch, beforeSeq) }),
        timeoutMs,
      );
      try {
        const completeFrame = await replayStream.waitFor(
          (f) => f.event === "replay.complete",
          "incremental replay.complete",
        );
        const completeData = ReplayCompleteEventSchema.parse(parseFrameJson(completeFrame));
        const preComplete = replayStream.frames.slice(
          0,
          replayStream.frames.indexOf(completeFrame),
        );
        assert(
          !preComplete.some((f) => f.event === "session.snapshot"),
          "Incremental Last-Event-ID replay unexpectedly sent session.snapshot",
        );
        const replayedDurable = preComplete.filter((f) => !LIVE_EVENT_NAMES.has(f.event));
        assert(
          replayedDurable.length > 0,
          "Expected at least one replayed durable event after beforeSeq",
        );

        let prevSeq = beforeSeq;
        for (const frame of replayedDurable) {
          assert(frame.id !== undefined, `Replayed durable event ${frame.event} missing SSE id`);
          const parsedId = parseEventId(frame.id);
          assert(
            parsedId !== null && parsedId.epoch === epoch,
            `Replayed event id "${frame.id}" has wrong epoch`,
          );
          const payload = parseFrameJson(frame);
          assert(
            payload.seq === parsedId.seq,
            `Replayed event seq (${String(payload.seq)}) !== SSE id seq (${parsedId.seq})`,
          );
          assert(
            parsedId.seq > prevSeq,
            "Replayed durable events must have strictly increasing seq",
          );
          prevSeq = parsedId.seq;
        }
        assert(
          completeData.last_seq >= prevSeq,
          `replay.complete last_seq (${completeData.last_seq}) < last replayed seq (${prevSeq})`,
        );
      } finally {
        replayStream.close();
      }

      return `Verified cold snapshot, epoch-mismatch fallback, and Last-Event-ID replay after seq ${beforeSeq}`;
    },
  );

  // 11. Commands (`handled` disposition + durable system reply)
  await recordCheck(
    "messages.commands_handled_disposition",
    "Listed slash commands return disposition='handled' and emit durable role='system' reply",
    async () => {
      if (firstCommand === undefined) {
        throw new CheckSkipError("Backend advertises no commands[] in GET /info");
      }

      const stream = await openCollectedStream(
        apiUrl(`/sessions/${encodeURIComponent(sessionId)}/events`),
        bearerHeaders(),
        timeoutMs,
      );
      try {
        await stream.waitFor((f) => f.event === "replay.complete", "command replay.complete");
        const startCount = stream.frames.length;

        const res = await fetch(apiUrl(`/sessions/${encodeURIComponent(sessionId)}/messages`), {
          method: "POST",
          headers: bearerHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({
            idempotency_key: generateUuidV7(),
            text: `/${firstCommand.name}`,
          }),
        });
        assert(res.status === 202, `Command POST /messages returned HTTP ${res.status}`);
        const body = SendMessageResponseSchema.parse(await res.json());
        assert(
          body.disposition === "handled",
          `Expected disposition="handled" for /${firstCommand.name}, got "${body.disposition}"`,
        );

        const sysFrame = await stream.waitFor((f) => {
          if (stream.frames.indexOf(f) < startCount || f.event !== "message.created") {
            return false;
          }
          const parsed = MessageCreatedEventSchema.safeParse(parseFrameJson(f));
          return parsed.success && parsed.data.role === "system";
        }, "system message.created reply");
        assert(sysFrame.id !== undefined, "System reply message.created must be durable (have id)");
      } finally {
        stream.close();
      }

      return `Verified /${firstCommand.name} -> disposition="handled" + durable system reply`;
    },
  );

  // 12. Live events (`text.delta`, `thinking.delta`, `tool.progress`, `session.updated`)
  //     are never replayed and never advance `last_seq`
  await recordCheck(
    "stream.live_events_never_replayed_or_advance_last_seq",
    "Live deltas and session.updated carry no SSE id, are never replayed, and never advance last_seq",
    async () => {
      const beforeSummary = await discoverSession();
      const beforeSeq = beforeSummary.last_seq;
      const epoch = beforeSummary.epoch;

      const liveStream = await openCollectedStream(
        apiUrl(`/sessions/${encodeURIComponent(sessionId)}/events`),
        bearerHeaders({ "Last-Event-ID": formatEventId(epoch, beforeSeq) }),
        timeoutMs,
      );
      let sawLiveDelta = false;
      try {
        await liveStream.waitFor((f) => f.event === "replay.complete", "live replay.complete");

        const sendRes = await fetch(apiUrl(`/sessions/${encodeURIComponent(sessionId)}/messages`), {
          method: "POST",
          headers: bearerHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({
            idempotency_key: generateUuidV7(),
            text: "conformance streaming delta check",
          }),
        });
        assert(sendRes.status === 202, `Streaming POST /messages returned HTTP ${sendRes.status}`);

        await liveStream.waitFor((f) => f.event === "run.finished", "run.finished", timeoutMs * 2);

        for (const frame of liveStream.frames) {
          if (LIVE_EVENT_NAMES.has(frame.event)) {
            assert(
              frame.id === undefined,
              `Live event "${frame.event}" must not carry an SSE id (got "${String(frame.id)}")`,
            );
            const payload = parseFrameJson(frame);
            assert(
              payload.seq === undefined,
              `Live event "${frame.event}" must not carry durable seq`,
            );
            if (
              frame.event === "text.delta" ||
              frame.event === "thinking.delta" ||
              frame.event === "tool.progress"
            ) {
              sawLiveDelta = true;
            }
          }
        }
      } finally {
        liveStream.close();
      }

      // Replay from beforeSeq and verify ZERO live deltas or session.updated are replayed
      const replayStream = await openCollectedStream(
        apiUrl(`/sessions/${encodeURIComponent(sessionId)}/events`),
        bearerHeaders({ "Last-Event-ID": formatEventId(epoch, beforeSeq) }),
        timeoutMs,
      );
      try {
        const complete = await replayStream.waitFor(
          (f) => f.event === "replay.complete",
          "post-run replay.complete",
        );
        const replayed = replayStream.frames.slice(0, replayStream.frames.indexOf(complete));
        for (const frame of replayed) {
          assert(
            frame.event !== "text.delta" &&
              frame.event !== "thinking.delta" &&
              frame.event !== "session.updated",
            `Live event "${frame.event}" was illegally replayed via Last-Event-ID`,
          );
        }
      } finally {
        replayStream.close();
      }

      return sawLiveDelta
        ? "Observed live deltas without SSE id and confirmed zero live events replayed"
        : "Confirmed zero live deltas/session.updated replayed or given durable seq";
    },
  );

  // 13. Steer, queue (`follow_up`), stop, and queued `message.updated` cancel
  await recordCheck(
    "messages.steer_queue_stop_and_cancel",
    "Mid-run steer, follow_up queue, queued message.updated cancel, and active run stop",
    async () => {
      if (!info.capabilities.steer || !info.capabilities.follow_up || !info.capabilities.stop) {
        throw new CheckSkipError(
          "Backend does not advertise all of steer, follow_up, and stop capabilities",
        );
      }

      const stream = await openCollectedStream(
        apiUrl(`/sessions/${encodeURIComponent(sessionId)}/events`),
        bearerHeaders(),
        timeoutMs,
      );
      try {
        await stream.waitFor((f) => f.event === "replay.complete", "steer/stop replay.complete");
        const startCount = stream.frames.length;

        // Start a slow active run
        const startRes = await fetch(
          apiUrl(`/sessions/${encodeURIComponent(sessionId)}/messages`),
          {
            method: "POST",
            headers: bearerHeaders({ "Content-Type": "application/json" }),
            body: JSON.stringify({
              idempotency_key: generateUuidV7(),
              text: "slow deep conformance run for steer and stop",
            }),
          },
        );
        assert(startRes.status === 202, `Start run returned HTTP ${startRes.status}`);
        const startBody = SendMessageResponseSchema.parse(await startRes.json());
        assert(
          startBody.disposition === "started",
          `Expected disposition="started", got "${startBody.disposition}"`,
        );

        // Mid-run steer
        const steerRes = await fetch(
          apiUrl(`/sessions/${encodeURIComponent(sessionId)}/messages`),
          {
            method: "POST",
            headers: bearerHeaders({ "Content-Type": "application/json" }),
            body: JSON.stringify({
              idempotency_key: generateUuidV7(),
              text: "steer mid-run note",
              mode: "steer",
            }),
          },
        );
        assert(steerRes.status === 202, `Steer returned HTTP ${steerRes.status}`);
        const steerBody = SendMessageResponseSchema.parse(await steerRes.json());
        assert(
          steerBody.disposition === "steered",
          `Expected disposition="steered", got "${steerBody.disposition}"`,
        );

        // Mid-run follow_up queue
        const queueRes = await fetch(
          apiUrl(`/sessions/${encodeURIComponent(sessionId)}/messages`),
          {
            method: "POST",
            headers: bearerHeaders({ "Content-Type": "application/json" }),
            body: JSON.stringify({
              idempotency_key: generateUuidV7(),
              text: "queued follow-up to cancel",
              mode: "follow_up",
            }),
          },
        );
        assert(queueRes.status === 202, `Queue returned HTTP ${queueRes.status}`);
        const queueBody = SendMessageResponseSchema.parse(await queueRes.json());
        assert(
          queueBody.disposition === "queued",
          `Expected disposition="queued", got "${queueBody.disposition}"`,
        );

        // Cancel the queued message -> durable message.updated (status: "canceled")
        const cancelRes = await fetch(apiUrl(`/sessions/${encodeURIComponent(sessionId)}/stop`), {
          method: "POST",
          headers: bearerHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({
            idempotency_key: generateUuidV7(),
            target_id: queueBody.message_id,
          }),
        });
        assert(cancelRes.status === 200, `Cancel queued message returned HTTP ${cancelRes.status}`);
        const cancelBody = StopResponseSchema.parse(await cancelRes.json());
        assert(cancelBody.stopped === true, "Expected stopped=true when canceling queued message");

        const canceledFrame = await stream.waitFor((f) => {
          if (stream.frames.indexOf(f) < startCount || f.event !== "message.updated") {
            return false;
          }
          const parsed = MessageUpdatedEventSchema.safeParse(parseFrameJson(f));
          return (
            parsed.success &&
            parsed.data.message_id === queueBody.message_id &&
            parsed.data.status === "canceled"
          );
        }, "message.updated (canceled)");
        assert(canceledFrame.id !== undefined, "message.updated must be durable (carry SSE id)");

        // Stop the active run -> durable run.finished (status: "stopped")
        const stopRes = await fetch(apiUrl(`/sessions/${encodeURIComponent(sessionId)}/stop`), {
          method: "POST",
          headers: bearerHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({ idempotency_key: generateUuidV7() }),
        });
        assert(stopRes.status === 200, `Stop active run returned HTTP ${stopRes.status}`);
        const stopBody = StopResponseSchema.parse(await stopRes.json());
        assert(stopBody.stopped === true, "Expected stopped=true when stopping active run");

        await stream.waitFor((f) => {
          if (stream.frames.indexOf(f) < startCount || f.event !== "run.finished") {
            return false;
          }
          const parsed = RunFinishedEventSchema.safeParse(parseFrameJson(f));
          return parsed.success && parsed.data.status === "stopped";
        }, "run.finished (stopped)");
      } finally {
        stream.close();
      }

      return "Verified started -> steered -> queued -> message.updated(canceled) -> run.finished(stopped)";
    },
  );

  // 14. Read cursor broadcast without advancing `last_seq`
  await recordCheck(
    "read_cursor.broadcast_without_advancing_last_seq",
    "POST /read broadcasts non-durable session.updated on both streams without advancing last_seq",
    async () => {
      // Ensure last_seq > read_seq by emitting a durable event first
      await emitQuickDurableEvent();
      const before = await discoverSession();
      assert(
        before.last_seq > before.read_seq,
        `Expected last_seq (${before.last_seq}) > read_seq (${before.read_seq}) before POST /read`,
      );

      const sessionStream = await openCollectedStream(
        apiUrl(`/sessions/${encodeURIComponent(sessionId)}/events`),
        bearerHeaders(),
        timeoutMs,
      );
      const backendStream = await openCollectedStream(
        apiUrl("/events"),
        bearerHeaders(),
        timeoutMs,
      );
      try {
        await sessionStream.waitFor((f) => f.event === "replay.complete", "read replay.complete");
        await backendStream.waitFor(
          (f) => f.event === "sessions.snapshot",
          "read sessions.snapshot",
        );

        const targetSeq = before.last_seq;
        const readRes = await fetch(apiUrl(`/sessions/${encodeURIComponent(sessionId)}/read`), {
          method: "POST",
          headers: bearerHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({ seq: targetSeq }),
        });
        assert(readRes.status === 200, `POST /read returned HTTP ${readRes.status}`);
        const readBody = ReadCursorResponseSchema.parse(await readRes.json());
        assert(
          readBody.read_seq === targetSeq,
          `Expected read_seq=${targetSeq}, got ${readBody.read_seq}`,
        );

        const isMatchingUpdate = (f: RawSseFrame): boolean => {
          if (f.event !== "session.updated") return false;
          const parsed = SessionUpdatedEventSchema.safeParse(parseFrameJson(f));
          return (
            parsed.success &&
            parsed.data.id === sessionId &&
            parsed.data.read_seq === targetSeq &&
            parsed.data.last_seq === targetSeq
          );
        };

        const sessUpd = await sessionStream.waitFor(
          isMatchingUpdate,
          "session stream session.updated",
        );
        const backUpd = await backendStream.waitFor(
          isMatchingUpdate,
          "backend stream session.updated",
        );
        assert(sessUpd.id === undefined, "session.updated on session stream must have no SSE id");
        assert(backUpd.id === undefined, "session.updated on backend stream must have no SSE id");

        // Lower read cursor value must be ignored
        const lowerRes = await fetch(apiUrl(`/sessions/${encodeURIComponent(sessionId)}/read`), {
          method: "POST",
          headers: bearerHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({ seq: 0 }),
        });
        assert(lowerRes.status === 200, `Lower POST /read returned HTTP ${lowerRes.status}`);
        const lowerBody = ReadCursorResponseSchema.parse(await lowerRes.json());
        assert(
          lowerBody.read_seq === targetSeq,
          `Lower POST /read regressed read_seq from ${targetSeq} to ${lowerBody.read_seq}`,
        );
      } finally {
        sessionStream.close();
        backendStream.close();
      }

      return `Advanced read_seq to ${before.last_seq} without advancing last_seq`;
    },
  );

  // 15. Scoped `idempotency_key` deduplication and payload mismatch conflict
  await recordCheck(
    "idempotency.scoped_deduplication_and_conflict",
    "Scoped (device_id, route) idempotency_key deduplicates identical retries and returns 409 on payload mismatch",
    async () => {
      const key = generateUuidV7();
      const cmdText = firstCommand !== undefined ? `/${firstCommand.name}` : "idempotency check";
      const payload = { idempotency_key: key, text: cmdText };

      const firstRes = await fetch(apiUrl(`/sessions/${encodeURIComponent(sessionId)}/messages`), {
        method: "POST",
        headers: bearerHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify(payload),
      });
      assert(firstRes.status === 202, `First POST /messages returned HTTP ${firstRes.status}`);
      const firstBody = SendMessageResponseSchema.parse(await firstRes.json());

      // Exact retry -> returns identical message_id & disposition
      const retryRes = await fetch(apiUrl(`/sessions/${encodeURIComponent(sessionId)}/messages`), {
        method: "POST",
        headers: bearerHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify(payload),
      });
      assert(retryRes.status === 202, `Retry POST /messages returned HTTP ${retryRes.status}`);
      const retryBody = SendMessageResponseSchema.parse(await retryRes.json());
      assert(
        retryBody.message_id === firstBody.message_id &&
          retryBody.disposition === firstBody.disposition,
        `Idempotent retry returned different result: ${JSON.stringify(retryBody)} vs ${JSON.stringify(firstBody)}`,
      );

      // Same key + different payload on same route -> 409 invalid_request
      const conflictRes = await fetch(
        apiUrl(`/sessions/${encodeURIComponent(sessionId)}/messages`),
        {
          method: "POST",
          headers: bearerHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({ idempotency_key: key, text: `${cmdText} mutated` }),
        },
      );
      await assertProblem(
        conflictRes,
        409,
        "invalid_request",
        "POST /messages idempotency payload mismatch",
      );

      // Same key on a different route (POST /stop) -> succeeds (proves route scoping)
      if (info.capabilities.stop) {
        const diffRouteRes = await fetch(
          apiUrl(`/sessions/${encodeURIComponent(sessionId)}/stop`),
          {
            method: "POST",
            headers: bearerHeaders({ "Content-Type": "application/json" }),
            body: JSON.stringify({ idempotency_key: key }),
          },
        );
        assert(
          diffRouteRes.status === 200,
          `Reusing idempotency_key on different route failed: HTTP ${diffRouteRes.status}`,
        );
      }

      return `Verified retry dedup (${firstBody.message_id}), 409 conflict, and route scoping`;
    },
  );

  // 16. Approvals: action_hash enforcement, per-item statuses, atomic single-use, and command isolation
  await recordCheck(
    "approvals.hash_and_per_item_results",
    "Approval action_hash verification, per-item results (not_found, action_hash_mismatch, invalid_option, already_resolved, expired), atomic consumption, and command isolation",
    async () => {
      if (!info.capabilities.approvals) {
        throw new CheckSkipError("Backend does not advertise approvals capability");
      }

      // 16a. `not_found`
      const notFoundRes = await fetch(apiUrl("/approvals/resolve"), {
        method: "POST",
        headers: bearerHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          idempotency_key: generateUuidV7(),
          resolutions: [
            {
              approval_id: "appr_conformance_not_found_9999",
              option_id: "allow",
              action_hash: WRONG_ACTION_HASH,
            },
          ],
        }),
      });
      assert(notFoundRes.status === 200, `not_found resolve returned HTTP ${notFoundRes.status}`);
      const notFoundBody = ResolveApprovalsResponseSchema.parse(await notFoundRes.json());
      assert(
        notFoundBody.results[0]?.status === "not_found",
        `Expected status="not_found", got "${String(notFoundBody.results[0]?.status)}"`,
      );

      // Locate or create a pending approval
      const fetchPendingApprovals = async (): Promise<ApprovalRequest[]> => {
        const r = await fetch(apiUrl("/attention"), { headers: bearerHeaders() });
        assert(r.status === 200, `GET /attention failed: HTTP ${r.status}`);
        return AttentionResponseSchema.parse(await r.json()).pending_approvals;
      };

      let pending = await fetchPendingApprovals();
      if (pending.length === 0 && options.createPendingApproval !== undefined) {
        await options.createPendingApproval(sessionId);
        pending = await fetchPendingApprovals();
      }
      assert(
        pending.length > 0,
        "No pending approval found in GET /attention; seed a pending approval or pass createPendingApproval",
      );

      const target = pending[0];
      assert(target !== undefined, "Missing target approval");
      const validOption = target.options[0];
      assert(validOption !== undefined, "Pending approval has no options");

      // Recompute action_hash client-side and verify server bound it accurately
      const recomputedHash = await computeActionHash(target.tool_name, target.args);
      assert(
        recomputedHash === target.action_hash,
        `Server action_hash "${target.action_hash}" !== client recomputed "${recomputedHash}"`,
      );

      // 16b. `action_hash_mismatch`
      const mismatchRes = await fetch(apiUrl("/approvals/resolve"), {
        method: "POST",
        headers: bearerHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          idempotency_key: generateUuidV7(),
          resolutions: [
            {
              approval_id: target.approval_id,
              option_id: validOption.id,
              action_hash: WRONG_ACTION_HASH,
            },
          ],
        }),
      });
      assert(mismatchRes.status === 200, `mismatch resolve returned HTTP ${mismatchRes.status}`);
      const mismatchBody = ResolveApprovalsResponseSchema.parse(await mismatchRes.json());
      assert(
        mismatchBody.results[0]?.status === "action_hash_mismatch",
        `Expected status="action_hash_mismatch", got "${String(mismatchBody.results[0]?.status)}"`,
      );

      // 16c. `invalid_option`
      const invalidOptRes = await fetch(apiUrl("/approvals/resolve"), {
        method: "POST",
        headers: bearerHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          idempotency_key: generateUuidV7(),
          resolutions: [
            {
              approval_id: target.approval_id,
              option_id: "__invalid_conformance_option__",
              action_hash: recomputedHash,
            },
          ],
        }),
      });
      assert(
        invalidOptRes.status === 200,
        `invalid_option resolve returned HTTP ${invalidOptRes.status}`,
      );
      const invalidOptBody = ResolveApprovalsResponseSchema.parse(await invalidOptRes.json());
      assert(
        invalidOptBody.results[0]?.status === "invalid_option",
        `Expected status="invalid_option", got "${String(invalidOptBody.results[0]?.status)}"`,
      );

      // 16d. Commands MUST NOT resolve approvals
      const cmdRes = await fetch(apiUrl(`/sessions/${encodeURIComponent(sessionId)}/messages`), {
        method: "POST",
        headers: bearerHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          idempotency_key: generateUuidV7(),
          text:
            firstCommand !== undefined
              ? `/${firstCommand.name} approve ${target.approval_id}`
              : `/approve ${target.approval_id}`,
        }),
      });
      assert(
        cmdRes.status === 202,
        `Command during pending approval returned HTTP ${cmdRes.status}`,
      );
      const stillPending = await fetchPendingApprovals();
      assert(
        stillPending.some((a) => a.approval_id === target.approval_id),
        "Command or message illegally resolved a pending approval",
      );

      // 16e. Concurrent atomic single-use consumption (`resolved` + `already_resolved`)
      //      and broadcast on BOTH session stream and backend stream (`GET /events`)
      const sessionStream = await openCollectedStream(
        apiUrl(`/sessions/${encodeURIComponent(target.session_id)}/events`),
        bearerHeaders(),
        timeoutMs,
      );
      const backendStream = await openCollectedStream(
        apiUrl("/events"),
        bearerHeaders(),
        timeoutMs,
      );
      try {
        await sessionStream.waitFor((f) => f.event === "replay.complete", "appr replay.complete");
        await backendStream.waitFor(
          (f) => f.event === "sessions.snapshot",
          "appr sessions.snapshot",
        );

        const raceCount = 5;
        const raceResponses = await Promise.all(
          Array.from({ length: raceCount }, () =>
            fetch(apiUrl("/approvals/resolve"), {
              method: "POST",
              headers: bearerHeaders({ "Content-Type": "application/json" }),
              body: JSON.stringify({
                idempotency_key: generateUuidV7(),
                resolutions: [
                  {
                    approval_id: target.approval_id,
                    option_id: validOption.id,
                    action_hash: recomputedHash,
                  },
                ],
              }),
            }),
          ),
        );

        const statuses: string[] = [];
        for (const res of raceResponses) {
          assert(res.status === 200, `Concurrent resolve returned HTTP ${res.status}`);
          const parsed = ResolveApprovalsResponseSchema.parse(await res.json());
          statuses.push(parsed.results[0]?.status ?? "missing");
        }
        const resolvedCount = statuses.filter((s) => s === "resolved").length;
        const alreadyCount = statuses.filter((s) => s === "already_resolved").length;
        assert(
          resolvedCount === 1 && alreadyCount === raceCount - 1,
          `Expected 1 resolved + ${raceCount - 1} already_resolved under concurrency, got [${statuses.join(", ")}]`,
        );

        const matchesResolved = (f: RawSseFrame): boolean => {
          if (f.event !== "approval.resolved") return false;
          const payload = parseFrameJson(f);
          return (
            payload.approval_id === target.approval_id &&
            payload.status === "resolved" &&
            payload.option_id === validOption.id
          );
        };

        const sessResolved = await sessionStream.waitFor(
          matchesResolved,
          "session stream approval.resolved",
        );
        assert(sessResolved.id !== undefined, "session approval.resolved must be durable");
        ApprovalResolvedEventSchema.parse(parseFrameJson(sessResolved));

        await backendStream.waitFor(matchesResolved, "backend stream approval.resolved");
      } finally {
        sessionStream.close();
        backendStream.close();
      }

      // 16f. `expired` per-item result
      let expiredHandle: ExpiredApprovalHandle | undefined = options.expiredApproval;
      if (expiredHandle === undefined && options.createExpiredApproval !== undefined) {
        expiredHandle = await options.createExpiredApproval(sessionId);
      }

      if (expiredHandle !== undefined) {
        const expRes = await fetch(apiUrl("/approvals/resolve"), {
          method: "POST",
          headers: bearerHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({
            idempotency_key: generateUuidV7(),
            resolutions: [
              {
                approval_id: expiredHandle.approval_id,
                option_id: expiredHandle.option_id,
                action_hash: expiredHandle.action_hash,
              },
            ],
          }),
        });
        assert(expRes.status === 200, `expired resolve returned HTTP ${expRes.status}`);
        const expBody = ResolveApprovalsResponseSchema.parse(await expRes.json());
        assert(
          expBody.results[0]?.status === "expired",
          `Expected status="expired", got "${String(expBody.results[0]?.status)}"`,
        );
        return "Verified action_hash, not_found, action_hash_mismatch, invalid_option, command isolation, atomic resolved/already_resolved, and expired";
      }

      return "Verified action_hash, not_found, action_hash_mismatch, invalid_option, command isolation, and atomic resolved/already_resolved";
    },
  );

  // 17. Device revocation (`DELETE /devices/current` invalidates token immediately)
  await recordCheck(
    "auth.device_revocation",
    "DELETE /devices/current immediately revokes the calling credential",
    async () => {
      const delRes = await fetch(apiUrl("/devices/current"), {
        method: "DELETE",
        headers: bearerHeaders(),
      });
      assert(delRes.status === 204, `DELETE /devices/current returned HTTP ${delRes.status}`);

      const postInfo = await fetch(apiUrl("/info"), { headers: bearerHeaders() });
      await assertProblem(postInfo, 401, "unauthorized", "GET /info after revocation");

      const postSessions = await fetch(apiUrl("/sessions"), { headers: bearerHeaders() });
      await assertProblem(postSessions, 401, "unauthorized", "GET /sessions after revocation");

      return `Revoked ${primaryDeviceId} and verified immediate 401 unauthorized`;
    },
  );

  return buildReport();
}
