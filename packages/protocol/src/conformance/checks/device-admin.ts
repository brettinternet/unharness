import {
  CreatePairingCodeResponseSchema,
  ListDevicesResponseSchema,
  PairResponseSchema,
} from "../../schemas/pairing";
import {
  assert,
  assertProblem,
  CheckSkipError,
  type ConformanceContext,
  extractPairingCode,
  openCollectedStream,
} from "../context";

interface PairedBearer {
  deviceId: string;
  token: string;
  scopes: string[];
}

async function pairBearer(
  ctx: ConformanceContext,
  code: string,
  deviceName: string,
): Promise<PairedBearer> {
  const res = await fetch(ctx.apiUrl("/pair"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      code,
      device_name: deviceName,
      credential: "bearer",
    }),
  });
  const text = await res.text();
  assert(res.status === 200, `POST /pair (${deviceName}) failed: HTTP ${res.status} (${text})`);
  const parsed = PairResponseSchema.safeParse(JSON.parse(text));
  assert(
    parsed.success,
    `POST /pair (${deviceName}) invalid schema: ${parsed.success ? "" : parsed.error.message}`,
  );
  assert(
    parsed.data.token !== undefined && parsed.data.token.length > 0,
    `POST /pair (${deviceName}) must return non-empty bearer token`,
  );
  return {
    deviceId: parsed.data.device_id,
    token: parsed.data.token,
    scopes: [...parsed.data.scopes],
  };
}

async function revokeCurrentQuietly(ctx: ConformanceContext, token: string): Promise<void> {
  try {
    await fetch(ctx.apiUrl("/devices/current"), {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch {
    // Ignore cleanup errors
  }
}

export async function runDeviceAdminChecks(ctx: ConformanceContext): Promise<void> {
  const supported = ctx.info?.capabilities.device_admin === true;

  // 1. Scope enforcement: non-admin credentials must receive 403 forbidden on all device_admin routes.
  await ctx.recordCheck(
    "device_admin.scope_enforcement",
    "Non-admin credentials are rejected with 403 forbidden on GET /devices, DELETE /devices/:id, and POST /devices/pairing-codes",
    async () => {
      if (!supported) {
        throw new CheckSkipError("Backend does not advertise capabilities.device_admin");
      }

      const nonAdminToken = !ctx.info?.scopes.includes("admin")
        ? ctx.primaryToken
        : (ctx.readOnlyToken ?? ctx.sendOnlyToken);
      if (nonAdminToken === null) {
        throw new CheckSkipError(
          "No non-admin credential available to verify 403 scope enforcement",
        );
      }

      const headers = { Authorization: `Bearer ${nonAdminToken}` };

      const listRes = await fetch(ctx.apiUrl("/devices"), { headers });
      await assertProblem(listRes, 403, "forbidden", "GET /devices without admin scope");

      const revokeRes = await fetch(ctx.apiUrl("/devices/dev_non_admin_probe"), {
        method: "DELETE",
        headers,
      });
      await assertProblem(
        revokeRes,
        403,
        "forbidden",
        "DELETE /devices/:device_id without admin scope",
      );

      const mintRes = await fetch(ctx.apiUrl("/devices/pairing-codes"), {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      await assertProblem(
        mintRes,
        403,
        "forbidden",
        "POST /devices/pairing-codes without admin scope",
      );

      return "Verified 403 forbidden on GET /devices, DELETE /devices/:id, and POST /devices/pairing-codes without admin scope";
    },
  );

  // Obtain an admin-scoped credential for the remaining device_admin checks.
  let adminToken: string | null = null;
  let adminDeviceId: string | null = null;
  let ownsAdminToken = false;

  if (supported) {
    if (ctx.info?.scopes.includes("admin")) {
      adminToken = ctx.primaryToken;
      adminDeviceId = ctx.primaryDeviceId;
    } else if (ctx.options.adminPairingLink !== undefined) {
      const code = extractPairingCode(ctx.options.adminPairingLink);
      const paired = await pairBearer(ctx, code, "USP Conformance Admin");
      adminToken = paired.token;
      adminDeviceId = paired.deviceId;
      ownsAdminToken = true;
    } else if (ctx.options.mintPairingCode !== undefined) {
      const minted = await ctx.options.mintPairingCode({
        scopes: ["read", "send", "approve", "admin"],
      });
      const paired = await pairBearer(ctx, minted.code, "USP Conformance Admin");
      adminToken = paired.token;
      adminDeviceId = paired.deviceId;
      ownsAdminToken = true;
    }
  }

  try {
    // 2. Device listing without token material
    await ctx.recordCheck(
      "device_admin.list_devices_no_token_material",
      "GET /devices lists active devices with current marker and zero token material",
      async () => {
        if (!supported) {
          throw new CheckSkipError("Backend does not advertise capabilities.device_admin");
        }
        if (adminToken === null || adminDeviceId === null) {
          throw new CheckSkipError(
            "No admin-scoped credential available; pass --admin-pair to test device_admin",
          );
        }

        const res = await fetch(ctx.apiUrl("/devices"), {
          headers: { Authorization: `Bearer ${adminToken}` },
        });
        const text = await res.text();
        assert(res.status === 200, `GET /devices returned HTTP ${res.status}: ${text}`);
        const parsed = ListDevicesResponseSchema.safeParse(JSON.parse(text));
        assert(
          parsed.success,
          `GET /devices schema mismatch: ${parsed.success ? "" : parsed.error.message}`,
        );

        const currentDevices = parsed.data.devices.filter((d) => d.current);
        assert(
          currentDevices.length === 1 && currentDevices[0]?.device_id === adminDeviceId,
          `Expected exactly one current device matching ${adminDeviceId}`,
        );

        assert(!text.includes(adminToken), "GET /devices leaked caller plaintext bearer token");
        assert(
          !text.includes(ctx.primaryToken),
          "GET /devices leaked primary plaintext bearer token",
        );
        for (const rawDevice of (JSON.parse(text) as { devices: Record<string, unknown>[] })
          .devices) {
          assert(!("token" in rawDevice), "GET /devices device entry must not include 'token'");
          assert(
            !("token_hash" in rawDevice),
            "GET /devices device entry must not include 'token_hash'",
          );
        }

        return `Listed ${parsed.data.devices.length} active device(s) with current=${adminDeviceId} and no token material`;
      },
    );

    // 3. Pairing-code minting: implicit non-admin default, explicit admin, and scope ceiling
    await ctx.recordCheck(
      "device_admin.mint_pairing_code_scope_ceiling",
      "POST /devices/pairing-codes omits admin by default, honors explicit admin, and enforces scope ceiling",
      async () => {
        if (!supported) {
          throw new CheckSkipError("Backend does not advertise capabilities.device_admin");
        }
        if (adminToken === null) {
          throw new CheckSkipError(
            "No admin-scoped credential available; pass --admin-pair to test device_admin",
          );
        }

        const adminHeaders = {
          Authorization: `Bearer ${adminToken}`,
          "Content-Type": "application/json",
        };

        // Default mint (omitted scopes) must never include admin
        const defaultRes = await fetch(ctx.apiUrl("/devices/pairing-codes"), {
          method: "POST",
          headers: adminHeaders,
          body: JSON.stringify({}),
        });
        const defaultText = await defaultRes.text();
        assert(
          defaultRes.status === 201,
          `POST /devices/pairing-codes returned HTTP ${defaultRes.status}: ${defaultText}`,
        );
        const defaultParsed = CreatePairingCodeResponseSchema.safeParse(JSON.parse(defaultText));
        assert(
          defaultParsed.success,
          `POST /devices/pairing-codes schema mismatch: ${defaultParsed.success ? "" : defaultParsed.error.message}`,
        );
        assert(
          !defaultParsed.data.scopes.includes("admin"),
          "Default minted pairing code must not include 'admin' scope",
        );
        assert(
          defaultParsed.data.pair_url.includes(`#pair=${defaultParsed.data.code}`),
          "Minted pair_url must carry pairing code in #pair= URL fragment",
        );

        // Mint a restricted admin device (["read", "admin"]) to test scope ceiling
        const restrictedMintRes = await fetch(ctx.apiUrl("/devices/pairing-codes"), {
          method: "POST",
          headers: adminHeaders,
          body: JSON.stringify({ scopes: ["read", "admin"] }),
        });
        const restrictedMintText = await restrictedMintRes.text();
        assert(
          restrictedMintRes.status === 201,
          `Minting restricted admin code failed: HTTP ${restrictedMintRes.status}: ${restrictedMintText}`,
        );
        const restrictedMint = CreatePairingCodeResponseSchema.parse(
          JSON.parse(restrictedMintText),
        );
        assert(
          restrictedMint.scopes.includes("admin") && !restrictedMint.scopes.includes("send"),
          "Explicitly minted restricted admin code must carry ['read', 'admin']",
        );

        const restrictedDevice = await pairBearer(
          ctx,
          restrictedMint.code,
          "USP Conformance Restricted Admin",
        );
        try {
          // Attempting to escalate beyond ["read", "admin"] (e.g. requesting "send" or "approve") must fail with 403
          const escalateRes = await fetch(ctx.apiUrl("/devices/pairing-codes"), {
            method: "POST",
            headers: {
              Authorization: `Bearer ${restrictedDevice.token}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ scopes: ["read", "send"] }),
          });
          await assertProblem(
            escalateRes,
            403,
            "forbidden",
            "POST /devices/pairing-codes scope ceiling violation",
          );
        } finally {
          await revokeCurrentQuietly(ctx, restrictedDevice.token);
        }

        return "Verified implicit non-admin default, fragment pair_url, explicit admin grant, and 403 scope ceiling enforcement";
      },
    );

    // 4. Device revocation closes live SSE streams immediately and deletes push state
    await ctx.recordCheck(
      "device_admin.revoke_closes_live_stream",
      "DELETE /devices/:device_id revokes credential immediately, closes open SSE streams, and removes device from list",
      async () => {
        if (!supported) {
          throw new CheckSkipError("Backend does not advertise capabilities.device_admin");
        }
        if (adminToken === null) {
          throw new CheckSkipError(
            "No admin-scoped credential available; pass --admin-pair to test device_admin",
          );
        }

        const adminHeaders = {
          Authorization: `Bearer ${adminToken}`,
          "Content-Type": "application/json",
        };

        // Mint and pair a victim device
        const mintRes = await fetch(ctx.apiUrl("/devices/pairing-codes"), {
          method: "POST",
          headers: adminHeaders,
          body: JSON.stringify({ scopes: ["read", "send"] }),
        });
        assert(
          mintRes.status === 201,
          `Failed to mint victim pairing code: HTTP ${mintRes.status}`,
        );
        const minted = CreatePairingCodeResponseSchema.parse(await mintRes.json());
        const victim = await pairBearer(ctx, minted.code, "USP Conformance Victim");

        // Open a live backend SSE stream as the victim
        const victimStream = await openCollectedStream(
          ctx.apiUrl("/events"),
          { Authorization: `Bearer ${victim.token}` },
          ctx.timeoutMs,
        );
        try {
          await victimStream.waitFor((f) => f.event === "sessions.snapshot", "sessions.snapshot");

          // Register a push subscription with preview_key if backend advertises push
          const pushCap = ctx.info?.capabilities.push;
          if (typeof pushCap === "object" && pushCap !== null) {
            const subRes = await fetch(ctx.apiUrl("/push/subscriptions"), {
              method: "POST",
              headers: {
                Authorization: `Bearer ${victim.token}`,
                "Content-Type": "application/json",
              },
              body: JSON.stringify({
                endpoint: `https://push.example.com/conformance/${victim.deviceId}`,
                keys: {
                  p256dh: "BConformanceKey",
                  auth: "ConformanceAuth",
                },
                preview_key: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
              }),
            });
            assert(
              subRes.status === 200 || subRes.status === 201,
              `Registering victim push subscription failed: HTTP ${subRes.status}`,
            );
          }

          // Revoke victim device via admin
          const revokeRes = await fetch(
            ctx.apiUrl(`/devices/${encodeURIComponent(victim.deviceId)}`),
            {
              method: "DELETE",
              headers: { Authorization: `Bearer ${adminToken}` },
            },
          );
          assert(
            revokeRes.status === 204,
            `DELETE /devices/${victim.deviceId} expected 204, got ${revokeRes.status}`,
          );

          // Live stream must close promptly on revocation
          await victimStream.waitForClose(ctx.timeoutMs);

          // Victim credential must stop working immediately
          const probeRes = await fetch(ctx.apiUrl("/info"), {
            headers: { Authorization: `Bearer ${victim.token}` },
          });
          await assertProblem(probeRes, 401, "unauthorized", "Revoked victim GET /info");

          // Victim must no longer appear in GET /devices
          const listRes = await fetch(ctx.apiUrl("/devices"), {
            headers: { Authorization: `Bearer ${adminToken}` },
          });
          const listed = ListDevicesResponseSchema.parse(await listRes.json());
          assert(
            !listed.devices.some((d) => d.device_id === victim.deviceId),
            `Revoked device ${victim.deviceId} still listed in GET /devices`,
          );

          // Second revocation returns 404 not_found
          const secondRevokeRes = await fetch(
            ctx.apiUrl(`/devices/${encodeURIComponent(victim.deviceId)}`),
            {
              method: "DELETE",
              headers: { Authorization: `Bearer ${adminToken}` },
            },
          );
          await assertProblem(
            secondRevokeRes,
            404,
            "not_found",
            "Second DELETE /devices/:device_id",
          );
        } finally {
          victimStream.close();
        }

        return `Revoked ${victim.deviceId}, verified live SSE stream closure, immediate 401, list removal, and 404 on repeat`;
      },
    );
  } finally {
    if (ownsAdminToken && adminToken !== null) {
      await revokeCurrentQuietly(ctx, adminToken);
    }
  }
}
