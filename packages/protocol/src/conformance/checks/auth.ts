import { InfoResponseSchema } from "../../schemas/info";
import { PairResponseSchema } from "../../schemas/pairing";
import { assertSecureUspUrl } from "../../transport";
import {
  assert,
  assertProblem,
  CheckSkipError,
  type ConformanceContext,
  extractPairingCode,
  generateUuidV7,
  sleep,
  WRONG_ACTION_HASH,
} from "../context";
import { probeTlsX25519Mlkem768 } from "../tls-probe";

export async function runTransportCheck(ctx: ConformanceContext): Promise<boolean> {
  return ctx.recordCheck(
    "transport.tls_x25519mlkem768",
    "Transport URL security and native TCP TLS 1.3 X25519MLKEM768 (0x11ec) probe",
    async () => {
      const parsed = assertSecureUspUrl(ctx.options.baseUrl);
      ctx.normalizedBaseUrl = parsed.origin + parsed.pathname.replace(/\/+$/, "");
      ctx.secureOrigin = parsed.origin;

      if (ctx.options.skipTlsProbe) {
        throw new CheckSkipError("TLS probe skipped via --skip-tls-probe");
      }
      const probe = await probeTlsX25519Mlkem768(parsed, { timeoutMs: ctx.timeoutMs });
      if (probe.skipped) {
        throw new CheckSkipError(probe.detail);
      }
      assert(probe.ok, probe.detail);
      return probe.detail;
    },
  );
}

export async function runFailClosedCheck(ctx: ConformanceContext): Promise<boolean> {
  return ctx.recordCheck(
    "auth.fail_closed_401",
    "Fail-closed 401 unauthorized on GET /info and all routes except POST /pair",
    async () => {
      const unauthRoutes: Array<{ method: string; path: string; body?: unknown }> = [
        { method: "GET", path: "/info" },
        { method: "DELETE", path: "/devices/current" },
        { method: "GET", path: "/devices" },
        { method: "DELETE", path: "/devices/dev_unauth_probe" },
        { method: "POST", path: "/devices/pairing-codes", body: {} },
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
        const res = await fetch(ctx.apiUrl(route.path), {
          method: route.method,
          headers: route.body !== undefined ? { "Content-Type": "application/json" } : undefined,
          body: route.body !== undefined ? JSON.stringify(route.body) : undefined,
        });
        await assertProblem(res, 401, "unauthorized", `${route.method} ${route.path}`);
      }
      return `Verified fail-closed 401 unauthorized on ${unauthRoutes.length} routes`;
    },
  );
}

export async function runPairingCheck(ctx: ConformanceContext): Promise<boolean> {
  return ctx.recordCheck(
    "auth.pairing_single_use_and_expiry",
    "Single-use pairing code exchange, replay rejection, and expiration enforcement",
    async () => {
      const code = extractPairingCode(ctx.options.pairingLink);

      // Exchange primary pairing code
      const pairRes = await fetch(ctx.apiUrl("/pair"), {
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
      ctx.primaryToken = parsedPair.data.token;
      ctx.primaryDeviceId = parsedPair.data.device_id;

      // Single-use replay check
      const replayRes = await fetch(ctx.apiUrl("/pair"), {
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
      const badRes = await fetch(ctx.apiUrl("/pair"), {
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
      if (ctx.options.expiredPairingLink !== undefined) {
        expiredCode = extractPairingCode(ctx.options.expiredPairingLink);
      } else if (ctx.options.mintPairingCode !== undefined) {
        const minted = await ctx.options.mintPairingCode({ ttlMs: 30 });
        await sleep(50);
        expiredCode = minted.code;
      }

      if (expiredCode !== null) {
        const expRes = await fetch(ctx.apiUrl("/pair"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            code: expiredCode,
            device_name: "Expired Code Device",
            credential: "bearer",
          }),
        });
        await assertProblem(expRes, 401, "pairing_invalid", "POST /pair expired code");
        return `Paired ${ctx.primaryDeviceId}, rejected replay, unknown, and expired codes`;
      }

      return `Paired ${ctx.primaryDeviceId}, rejected replay and unknown codes`;
    },
  );
}

export async function runInfoCheck(ctx: ConformanceContext): Promise<boolean> {
  return ctx.recordCheck(
    "info.capability_schema",
    "GET /info conforms to USP v1 capability schema",
    async () => {
      const res = await fetch(ctx.apiUrl("/info"), { headers: ctx.bearerHeaders() });
      const text = await res.text();
      assert(res.status === 200, `GET /info returned HTTP ${res.status}: ${text}`);
      const parsed = InfoResponseSchema.safeParse(JSON.parse(text));
      assert(
        parsed.success,
        `GET /info schema mismatch: ${parsed.success ? "" : parsed.error.message}`,
      );
      ctx.info = parsed.data;
      assert(ctx.info.scopes.length > 0, "GET /info must return at least one scope");
      return `backend_id=${ctx.info.backend_id}, scopes=[${ctx.info.scopes.join(",")}]`;
    },
  );
}

export async function runAuthSecurityChecks(ctx: ConformanceContext): Promise<void> {
  // Query-string credential rejection
  await ctx.recordCheck(
    "auth.query_string_credential_rejected",
    "Query-string credentials (?token=, ?access_token=, ?bearer=) are always rejected with 401",
    async () => {
      const targets = [
        `/info?token=${encodeURIComponent(ctx.primaryToken)}`,
        `/sessions?access_token=${encodeURIComponent(ctx.primaryToken)}`,
        `/events?token=${encodeURIComponent(ctx.primaryToken)}`,
        `/sessions/${encodeURIComponent(ctx.sessionId)}/events?bearer=${encodeURIComponent(ctx.primaryToken)}`,
      ];
      for (const path of targets) {
        const res = await fetch(ctx.apiUrl(path));
        await assertProblem(res, 401, "unauthorized", `GET ${path.split("?")[0]}?<query_cred>`);
      }
      return `Rejected query-string credentials across ${targets.length} endpoints`;
    },
  );

  // Cookie same-site Origin CSRF enforcement
  await ctx.recordCheck(
    "auth.cookie_origin_csrf",
    "Cookie pairing (HttpOnly; SameSite=Strict) and exact Origin / Sec-Fetch-Site CSRF enforcement",
    async () => {
      let cookieCode: string | null = null;
      if (ctx.options.cookiePairingLink !== undefined) {
        cookieCode = extractPairingCode(ctx.options.cookiePairingLink);
      } else if (ctx.options.mintPairingCode !== undefined) {
        const minted = await ctx.options.mintPairingCode({ scopes: ["read", "send", "approve"] });
        cookieCode = minted.code;
      }
      if (cookieCode === null) {
        throw new CheckSkipError(
          "No --cookie-pair link provided; pass --cookie-pair to test cookie Origin CSRF",
        );
      }

      // Cookie POST /pair enforces Origin / Sec-Fetch-Site before consuming the pairing code.
      const crossOriginPairRes = await fetch(ctx.apiUrl("/pair"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://sibling-host.example.ts.net",
          "Sec-Fetch-Site": "same-site",
        },
        body: JSON.stringify({
          code: cookieCode,
          device_name: "Cross-Origin Cookie Attempt",
          credential: "cookie",
        }),
      });
      await assertProblem(
        crossOriginPairRes,
        403,
        "forbidden",
        "Cookie POST /pair cross-origin login CSRF",
      );

      const pairRes = await fetch(ctx.apiUrl("/pair"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: ctx.secureOrigin,
          "Sec-Fetch-Site": "same-origin",
        },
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
        const okRes = await fetch(ctx.apiUrl("/info"), {
          headers: {
            Cookie: cookiePair,
            Origin: ctx.secureOrigin,
            "Sec-Fetch-Site": "same-origin",
          },
        });
        assert(okRes.status === 200, `Cookie GET /info with valid Origin returned ${okRes.status}`);

        // Sibling tailnet host Origin fails closed with 403 forbidden
        const siblingRes = await fetch(ctx.apiUrl("/info"), {
          headers: {
            Cookie: cookiePair,
            Origin: "https://sibling-host.example.ts.net",
          },
        });
        await assertProblem(siblingRes, 403, "forbidden", "Cookie GET /info sibling Origin");

        // Sec-Fetch-Site: same-site fails closed with 403 forbidden
        const fetchSiteRes = await fetch(ctx.apiUrl("/info"), {
          headers: {
            Cookie: cookiePair,
            Origin: ctx.secureOrigin,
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
          ctx.apiUrl(`/sessions/${encodeURIComponent(ctx.sessionId)}/read`),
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
        await fetch(ctx.apiUrl("/devices/current"), {
          method: "DELETE",
          headers: {
            Cookie: cookiePair,
            Origin: ctx.secureOrigin,
            "Sec-Fetch-Site": "same-origin",
          },
        });
      }

      return "Verified HttpOnly/SameSite=Strict cookie + Origin/Sec-Fetch-Site CSRF checks";
    },
  );

  // Scope enforcement (`403 forbidden` outside a credential's scopes)
  // Retains paired scoped tokens on `ctx` until suite teardown so later checks
  // (delete_message, presence) can reuse them without re-consuming single-use pairing codes.
  await ctx.recordCheck(
    "auth.scope_enforcement",
    "Scope enforcement returns 403 forbidden outside a credential's minted scopes",
    async () => {
      let readCode: string | null = ctx.options.readOnlyPairingLink
        ? extractPairingCode(ctx.options.readOnlyPairingLink)
        : null;
      let sendCode: string | null = ctx.options.sendOnlyPairingLink
        ? extractPairingCode(ctx.options.sendOnlyPairingLink)
        : null;

      if (readCode === null && ctx.options.mintPairingCode !== undefined) {
        readCode = (await ctx.options.mintPairingCode({ scopes: ["read"] })).code;
      }
      if (sendCode === null && ctx.options.mintPairingCode !== undefined) {
        sendCode = (await ctx.options.mintPairingCode({ scopes: ["send"] })).code;
      }

      if (readCode === null && sendCode === null) {
        throw new CheckSkipError(
          "No scoped pairing links provided; pass --read-only-pair / --send-only-pair",
        );
      }

      const verified: string[] = [];

      if (readCode !== null) {
        const pairRes = await fetch(ctx.apiUrl("/pair"), {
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
        ctx.readOnlyToken = token;
        const h = { Authorization: `Bearer ${token}` };

        const infoRes = await fetch(ctx.apiUrl("/info"), { headers: h });
        assert(infoRes.status === 200, "read-only GET /info should succeed");
        const readInfo = InfoResponseSchema.parse(await infoRes.json());
        assert(
          readInfo.scopes.length === 1 && readInfo.scopes[0] === "read",
          `Expected scopes=['read'], got [${readInfo.scopes.join(",")}]`,
        );

        const msgRes = await fetch(
          ctx.apiUrl(`/sessions/${encodeURIComponent(ctx.sessionId)}/messages`),
          {
            method: "POST",
            headers: { ...h, "Content-Type": "application/json" },
            body: JSON.stringify({ idempotency_key: generateUuidV7(), text: "denied" }),
          },
        );
        await assertProblem(msgRes, 403, "forbidden", "read-only POST /messages");

        const approveRes = await fetch(ctx.apiUrl("/approvals/resolve"), {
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
      }

      if (sendCode !== null) {
        const pairRes = await fetch(ctx.apiUrl("/pair"), {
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
        ctx.sendOnlyToken = token;
        const h = { Authorization: `Bearer ${token}` };

        const infoRes = await fetch(ctx.apiUrl("/info"), { headers: h });
        assert(infoRes.status === 200, "send-only GET /info should succeed");
        const sendInfo = InfoResponseSchema.parse(await infoRes.json());
        assert(
          sendInfo.scopes.length === 1 && sendInfo.scopes[0] === "send",
          `Expected scopes=['send'], got [${sendInfo.scopes.join(",")}]`,
        );

        const sessRes = await fetch(ctx.apiUrl("/sessions"), { headers: h });
        await assertProblem(sessRes, 403, "forbidden", "send-only GET /sessions");

        const attnRes = await fetch(ctx.apiUrl("/attention"), { headers: h });
        await assertProblem(attnRes, 403, "forbidden", "send-only GET /attention");

        const evRes = await fetch(ctx.apiUrl("/events"), { headers: h });
        await assertProblem(evRes, 403, "forbidden", "send-only GET /events");

        const approveRes = await fetch(ctx.apiUrl("/approvals/resolve"), {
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
      }

      return `Verified 403 forbidden scope boundaries for ${verified.join(" & ")} credentials`;
    },
  );

  // Tolerance of unknown request fields (USP §1 forward compatibility)
  await ctx.recordCheck(
    "compat.unknown_request_fields",
    "Server ignores unrecognized request fields (forward compatibility)",
    async () => {
      assert(ctx.initialSession !== null, "Initial session not discovered");
      const readRes = await fetch(
        ctx.apiUrl(`/sessions/${encodeURIComponent(ctx.sessionId)}/read`),
        {
          method: "POST",
          headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({
            seq: ctx.initialSession.read_seq,
            _usp_future_field: { version: 99, enabled: true },
          }),
        },
      );
      assert(
        readRes.status === 200,
        `POST /read rejected unknown request field with HTTP ${readRes.status}`,
      );

      if (ctx.info?.capabilities.stop) {
        const stopRes = await fetch(
          ctx.apiUrl(`/sessions/${encodeURIComponent(ctx.sessionId)}/stop`),
          {
            method: "POST",
            headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
            body: JSON.stringify({
              idempotency_key: generateUuidV7(),
              target_id: "nonexistent_unknown_field_probe",
              _usp_future_stop_reason: "conformance_probe",
            }),
          },
        );
        assert(
          stopRes.status === 200 || stopRes.status === 501,
          `POST /stop rejected unknown request field with HTTP ${stopRes.status}`,
        );
      }

      return "Verified unknown request fields tolerated on POST /read and POST /stop";
    },
  );
}

export async function runDeviceRevocationCheck(ctx: ConformanceContext): Promise<void> {
  await ctx.recordCheck(
    "auth.device_revocation",
    "DELETE /devices/current immediately revokes the calling credential",
    async () => {
      const delRes = await fetch(ctx.apiUrl("/devices/current"), {
        method: "DELETE",
        headers: ctx.bearerHeaders(),
      });
      assert(delRes.status === 204, `DELETE /devices/current returned HTTP ${delRes.status}`);

      const postInfo = await fetch(ctx.apiUrl("/info"), { headers: ctx.bearerHeaders() });
      await assertProblem(postInfo, 401, "unauthorized", "GET /info after revocation");

      const postSessions = await fetch(ctx.apiUrl("/sessions"), { headers: ctx.bearerHeaders() });
      await assertProblem(postSessions, 401, "unauthorized", "GET /sessions after revocation");

      return `Revoked ${ctx.primaryDeviceId} and verified immediate 401 unauthorized`;
    },
  );
}
