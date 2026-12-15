import { afterEach, describe, expect, test } from "bun:test";
import { type AttentionResponse, USP_BASE_PATH } from "@unharness/protocol";
import { type ReferenceServerHandle, startReferenceServer } from "../server";

const servers: ReferenceServerHandle[] = [];

function trackServer(handle: ReferenceServerHandle): ReferenceServerHandle {
  servers.push(handle);
  return handle;
}

afterEach(() => {
  while (servers.length > 0) {
    servers.pop()?.stop();
  }
});

/** Generate a valid RFC 9562 UUIDv7 string for Shortcut payload tests. */
function makeUuidV7(seq: number): string {
  const tsHex = (Date.now() + seq).toString(16).padStart(12, "0").slice(-12);
  const randA = (seq & 0x0fff).toString(16).padStart(3, "0");
  const randB = ((0x8000 | (seq & 0x3fff)) >>> 0).toString(16).padStart(4, "0");
  const randC = seq.toString(16).padStart(12, "0").slice(-12);
  return `${tsHex.slice(0, 8)}-${tsHex.slice(8, 12)}-7${randA}-${randB}-${randC}`;
}

async function pairWithScopes(
  handle: ReferenceServerHandle,
  scopes: ("read" | "send" | "approve")[],
  deviceName: string,
): Promise<{ device_id: string; token: string; scopes: string[] }> {
  const minted = await handle.mintPairingCode({ scopes });
  const res = await fetch(`${handle.url}${USP_BASE_PATH}/pair`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      code: minted.code,
      device_name: deviceName,
      credential: "bearer",
    }),
  });
  expect(res.status).toBe(200);
  return (await res.json()) as { device_id: string; token: string; scopes: string[] };
}

describe("iOS Shortcut send-scoped token contract", () => {
  test("mints send-only token that posts shared text, URLs, images, and Action Button prompts while returning 403 forbidden on reads and approval resolves", async () => {
    const handle = trackServer(
      await startReferenceServer({
        port: 0,
        scenario: "approval-race",
        stepDelayMs: 5,
      }),
    );

    const shortcut = await pairWithScopes(handle, ["send"], "iPhone Shortcut");
    expect(shortcut.scopes).toEqual(["send"]);

    const fullDevice = await pairWithScopes(handle, ["read", "send", "approve"], "Phone PWA");
    const shortcutHeaders = {
      Authorization: `Bearer ${shortcut.token}`,
      "Content-Type": "application/json",
    };

    // 1. Share Sheet: plain text with client_context.input = "share"
    const textRes = await fetch(`${handle.url}${USP_BASE_PATH}/sessions/main/messages`, {
      method: "POST",
      headers: shortcutHeaders,
      body: JSON.stringify({
        idempotency_key: makeUuidV7(1),
        text: "Remember to book the dentist tomorrow",
        client_context: { device: "mobile", input: "share", timezone: "UTC" },
      }),
    });
    expect(textRes.status).toBe(202);
    const textBody = (await textRes.json()) as { message_id: string; disposition: string };
    expect(textBody.message_id.length).toBeGreaterThan(0);

    // 2. Share Sheet: URL with client_context.input = "share"
    const urlRes = await fetch(`${handle.url}${USP_BASE_PATH}/sessions/main/messages`, {
      method: "POST",
      headers: shortcutHeaders,
      body: JSON.stringify({
        idempotency_key: makeUuidV7(2),
        text: "https://example.com/article",
        client_context: { device: "mobile", input: "share", timezone: "UTC" },
      }),
    });
    expect(urlRes.status).toBe(202);

    // 3. Share Sheet: JPEG image attachment encoded as base64 with client_context.input = "share"
    const tinyJpegBase64 = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64");
    const imageRes = await fetch(`${handle.url}${USP_BASE_PATH}/sessions/main/messages`, {
      method: "POST",
      headers: shortcutHeaders,
      body: JSON.stringify({
        idempotency_key: makeUuidV7(3),
        text: "Shared image",
        attachments: [
          {
            name: "shared.jpg",
            mime_type: "image/jpeg",
            data: tinyJpegBase64,
          },
        ],
        client_context: { device: "mobile", input: "share", timezone: "UTC" },
      }),
    });
    expect(imageRes.status).toBe(202);

    // 4. Action Button prompt with client_context.input = "shortcut"
    const actionButtonRes = await fetch(`${handle.url}${USP_BASE_PATH}/sessions/main/messages`, {
      method: "POST",
      headers: shortcutHeaders,
      body: JSON.stringify({
        idempotency_key: makeUuidV7(4),
        text: "What is next on my calendar?",
        client_context: { device: "mobile", input: "shortcut", timezone: "UTC" },
      }),
    });
    expect(actionButtonRes.status).toBe(202);

    // 5. Reading sessions, history, streams, attention, or advancing read cursor returns 403 forbidden
    const readChecks: Array<{ method: string; path: string; body?: string }> = [
      { method: "GET", path: "/sessions" },
      { method: "GET", path: "/attention" },
      { method: "GET", path: "/events" },
      { method: "GET", path: "/sessions/main/events" },
      { method: "GET", path: "/sessions/main/history" },
      { method: "POST", path: "/sessions/main/read", body: JSON.stringify({ seq: 1 }) },
    ];
    for (const check of readChecks) {
      const res = await fetch(`${handle.url}${USP_BASE_PATH}${check.path}`, {
        method: check.method,
        headers: check.body ? shortcutHeaders : { Authorization: `Bearer ${shortcut.token}` },
        body: check.body,
      });
      expect(res.status).toBe(403);
      const problem = (await res.json()) as { code: string };
      expect(problem.code).toBe("forbidden");
    }

    // 6. Resolving a real pending approval with a valid action_hash returns 403 forbidden
    const attention = (await (
      await fetch(`${handle.url}${USP_BASE_PATH}/attention`, {
        headers: { Authorization: `Bearer ${fullDevice.token}` },
      })
    ).json()) as AttentionResponse;
    const pending = attention.pending_approvals[0];
    expect(pending).toBeDefined();
    if (!pending) throw new Error("Expected a pending approval in approval-race");

    const resolveRes = await fetch(`${handle.url}${USP_BASE_PATH}/approvals/resolve`, {
      method: "POST",
      headers: shortcutHeaders,
      body: JSON.stringify({
        idempotency_key: makeUuidV7(5),
        resolutions: [
          {
            approval_id: pending.approval_id,
            option_id: pending.options[0]?.id ?? "allow",
            action_hash: pending.action_hash,
          },
        ],
      }),
    });
    expect(resolveRes.status).toBe(403);
    const resolveProblem = (await resolveRes.json()) as { code: string };
    expect(resolveProblem.code).toBe("forbidden");

    // Verify the approval remained pending and was not silently resolved
    const attentionAfter = (await (
      await fetch(`${handle.url}${USP_BASE_PATH}/attention`, {
        headers: { Authorization: `Bearer ${fullDevice.token}` },
      })
    ).json()) as AttentionResponse;
    expect(
      attentionAfter.pending_approvals.some((a) => a.approval_id === pending.approval_id),
    ).toBe(true);
  });
});
