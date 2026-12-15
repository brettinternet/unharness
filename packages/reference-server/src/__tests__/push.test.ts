import { afterEach, describe, expect, test } from "bun:test";
import { type InfoResponse, USP_BASE_PATH } from "@unharness/protocol";
import { openPreview, randomBase64Url } from "@unharness/protocol/server";
import { type ReferenceServerHandle, startReferenceServer } from "../server";

const activeServers: ReferenceServerHandle[] = [];

async function spawnServer(options: Parameters<typeof startReferenceServer>[0] = {}) {
  const handle = await startReferenceServer({
    port: 0,
    dbPath: ":memory:",
    webDistDir: false,
    stepDelayMs: 5,
    ...options,
  });
  activeServers.push(handle);
  return handle;
}

async function pairBearer(
  handle: ReferenceServerHandle,
  deviceName = "Phone",
  scopes?: readonly ("read" | "send" | "approve")[],
): Promise<{ deviceId: string; token: string }> {
  const minted = await handle.mintPairingCode(scopes ? { scopes } : undefined);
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
  const json = (await res.json()) as { device_id: string; token: string };
  return { deviceId: json.device_id, token: json.token };
}

afterEach(() => {
  while (activeServers.length > 0) {
    activeServers.pop()?.stop();
  }
});

describe("reference-server push subscriptions and declarative doorbell sender", () => {
  test("POST/DELETE /push/subscriptions: idempotency, preview_key deletion on null/unsubscribe/revoke, and scope enforcement", async () => {
    const server = await spawnServer();
    const { deviceId, token } = await pairBearer(server, "iPhone");
    const { token: otherToken } = await pairBearer(server, "OtherDevice");
    const { token: sendOnlyToken } = await pairBearer(server, "Shortcut", ["send"]);

    // /info advertises push capability with VAPID public key and sealed_previews
    const infoRes = await fetch(`${server.url}${USP_BASE_PATH}/info`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const info = (await infoRes.json()) as InfoResponse;
    expect(typeof info.capabilities.push).toBe("object");

    // send-only device gets 403 on push subscription endpoints
    const forbiddenRes = await fetch(`${server.url}${USP_BASE_PATH}/push/subscriptions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${sendOnlyToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        endpoint: "https://web.push.apple.com/sub-send-only",
        keys: { p256dh: "BKey", auth: "Auth" },
      }),
    });
    expect(forbiddenRes.status).toBe(403);

    const previewKey = randomBase64Url(32);
    const endpoint = "https://web.push.apple.com/sub-iphone-1";

    // Register with preview_key
    const reg1 = await fetch(`${server.url}${USP_BASE_PATH}/push/subscriptions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        endpoint,
        keys: { p256dh: "BP256dhKey1", auth: "AuthSecret1" },
        preview_key: previewKey,
      }),
    });
    expect(reg1.status).toBe(200);
    const { subscription_id: subId1 } = (await reg1.json()) as { subscription_id: string };
    expect(server.pushRegistry.get(subId1)?.preview_key).toBe(previewKey);

    // Re-register same (device_id, endpoint) with preview_key: null -> idempotent ID & key deleted
    const reg2 = await fetch(`${server.url}${USP_BASE_PATH}/push/subscriptions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        endpoint,
        keys: { p256dh: "BP256dhKey1", auth: "AuthSecret1" },
        preview_key: null,
      }),
    });
    expect(reg2.status).toBe(200);
    const { subscription_id: subId2 } = (await reg2.json()) as { subscription_id: string };
    expect(subId2).toBe(subId1);
    expect(server.pushRegistry.get(subId1)?.preview_key).toBeNull();

    // Another device cannot delete this device's subscription
    const crossDelete = await fetch(`${server.url}${USP_BASE_PATH}/push/subscriptions/${subId1}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${otherToken}` },
    });
    expect(crossDelete.status).toBe(404);
    expect(server.pushRegistry.get(subId1)).not.toBeNull();

    // Unsubscribe deletes subscription and returns 204
    const delRes = await fetch(`${server.url}${USP_BASE_PATH}/push/subscriptions/${subId1}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(delRes.status).toBe(204);
    expect(server.pushRegistry.get(subId1)).toBeNull();

    // Re-register with preview_key, then revoke device via DELETE /devices/current -> key & sub deleted
    const reg3 = await fetch(`${server.url}${USP_BASE_PATH}/push/subscriptions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        endpoint,
        keys: { p256dh: "BP256dhKey2", auth: "AuthSecret2" },
        preview_key: previewKey,
      }),
    });
    const { subscription_id: subId3 } = (await reg3.json()) as { subscription_id: string };
    expect(server.pushRegistry.listForDevice(deviceId).length).toBe(1);

    const revokeRes = await fetch(`${server.url}${USP_BASE_PATH}/devices/current`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(revokeRes.status).toBe(204);
    expect(server.pushRegistry.get(subId3)).toBeNull();
    expect(server.pushRegistry.listForDevice(deviceId).length).toBe(0);
  });

  test("dispatches declarative doorbells with sealed previews on live approvals", async () => {
    const server = await spawnServer({
      push: {
        homeOrigin: "https://agent.example.com",
        vapidSubject: "https://agent.example.com",
      },
    });
    const { token } = await pairBearer(server, "iPhone");
    const previewKey = randomBase64Url(32);

    await fetch(`${server.url}${USP_BASE_PATH}/push/subscriptions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        endpoint: "https://web.push.apple.com/sub-live",
        keys: { p256dh: "BP256dhLive", auth: "AuthLive" },
        preview_key: previewKey,
      }),
    });

    // Trigger an approval in the default session
    await server.hub.approvals.createApproval({
      session_id: "main",
      approval_id: "appr_push_live_1",
      tool_name: "mail_send",
      args: { to: ["pat@example.com"], subject: "Quarterly review" },
      title: "Send email to pat@example.com",
      risk: "high",
      expires_at: new Date(Date.now() + 300_000).toISOString(),
      options: [
        { id: "allow", label: "Send", kind: "allow_once" },
        { id: "deny", label: "Deny", kind: "reject_once" },
      ],
    });

    // Wait briefly for async push dispatch
    await new Promise((r) => setTimeout(r, 25));

    const approvalPush = server.sentPushes.find(
      (p) => p.message.notification.data.target_id === "appr_push_live_1",
    );
    expect(approvalPush).toBeDefined();
    if (approvalPush) {
      expect(approvalPush.vapidSubject).toBe("https://agent.example.com");
      expect(approvalPush.message.web_push).toBe(8030);
      expect(approvalPush.message.mutable).toBe(true);
      expect(approvalPush.message.app_badge).toBe(1);
      expect(approvalPush.message.notification.mutable).toBe(true);
      expect(approvalPush.message.notification.navigate).toBe(
        "https://agent.example.com/#open=main/appr_push_live_1",
      );
      expect(approvalPush.message.notification.tag).toBe("main");
      expect(approvalPush.message.notification.title).not.toContain("pat@example.com");

      const decrypted = await openPreview(previewKey, approvalPush.message.notification.data);
      expect(decrypted).toEqual({
        title: "Send email to pat@example.com",
        body: "High-risk approval waiting",
      });
    }
  });

  test("returns 501 capability_unsupported when push is disabled", async () => {
    const server = await spawnServer({ push: false });
    const { token } = await pairBearer(server, "Phone");

    const res = await fetch(`${server.url}${USP_BASE_PATH}/push/subscriptions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        endpoint: "https://web.push.apple.com/sub-disabled",
        keys: { p256dh: "BKey", auth: "Auth" },
      }),
    });
    expect(res.status).toBe(501);
  });
});
