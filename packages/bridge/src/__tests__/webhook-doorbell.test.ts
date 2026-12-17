import { describe, expect, test } from "bun:test";
import {
  bytesToBase64Url,
  openPreview,
  type PushSendInput,
  type PushTransport,
  randomBytes,
} from "@unharness/protocol/server";
import { startBridgeServer } from "../server";
import { signAttentionWebhookPayload } from "../webhook";
import {
  createBridgeSession,
  fakeAgentArgv,
  makeTempDir,
  pairBearer,
  sendPrompt,
  waitUntil,
} from "./test-helpers";

describe("Push doorbells with sealed previews and content-free attention webhook", () => {
  test("dispatches sealed push doorbell and signed content-free attention webhook, suppressed when device is focused", async () => {
    const tmp = makeTempDir();
    const sentPushes: PushSendInput[] = [];
    const sentWebhooks: Array<{ url: string; headers: Record<string, string>; body: string }> = [];

    const transport: PushTransport = async (input) => {
      sentPushes.push(input);
      return { ok: true, status: 201 };
    };

    const webhookSecret = "test-hmac-secret-256-bit";
    const mockWebhookFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const headers: Record<string, string> = {};
      if (init?.headers && typeof init.headers === "object") {
        for (const [k, v] of Object.entries(init.headers as Record<string, string>)) {
          headers[k.toLowerCase()] = v;
        }
      }
      sentWebhooks.push({
        url: String(input),
        headers,
        body: String(init?.body ?? ""),
      });
      return new Response("ok", { status: 200 });
    }) as typeof fetch;

    const handle = await startBridgeServer({
      config: {
        backend_id: "acme-bridge",
        backend_name: "Acme Bridge",
        db_path: ":memory:",
        web_dist_dir: false,
        roots: [{ id: "repo", label: "Repo", path: tmp.dir }],
        agents: [
          {
            id: "fake-v2",
            label: "Fake ACP",
            tier: "acp",
            argv: fakeAgentArgv(["--version", "2"]),
            permission_policy: { mode: "safe" },
          },
        ],
        push: {
          vapid_public_key:
            "BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U",
          vapid_subject: "mailto:ops@example.com",
        },
        attention_webhook: {
          url: "https://assistant.example.test/hooks/attention",
          auth: { type: "hmac", secret: webhookSecret },
        },
      },
      pushTransport: transport,
      webhookFetch: mockWebhookFetch,
    });

    try {
      const token = await pairBearer(handle, ["read", "send", "approve"]);
      const previewKey = bytesToBase64Url(randomBytes(32));

      // Register push subscription with sealed preview key
      const subRes = await fetch(`${handle.url}/usp/v1/push/subscriptions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          endpoint: "https://push.example.test/sub/1",
          keys: {
            p256dh: bytesToBase64Url(randomBytes(65)),
            auth: bytesToBase64Url(randomBytes(16)),
          },
          preview_key: previewKey,
        }),
      });
      expect(subRes.status).toBe(201);

      const sessionId = await createBridgeSession(handle, token, {
        agent_id: "fake-v2",
        context_id: "repo",
      });

      // Trigger approval -> fires push doorbell with sealed preview + content-free webhook
      await sendPrompt(handle, token, sessionId, "secret prompt text [approval]");
      await waitUntil(() => sentPushes.length >= 1 && sentWebhooks.length >= 1);

      // Verify push doorbell payload has sealed preview and no plaintext prompt leak
      const firstPush = sentPushes[0];
      expect(firstPush).toBeDefined();
      if (firstPush === undefined) return;
      const serializedPush = JSON.stringify(firstPush.message);
      expect(serializedPush).not.toContain("secret prompt text");
      const doorbell = firstPush.message.notification.data;
      expect(doorbell.sealed).toBeDefined();
      const opened = await openPreview(previewKey, doorbell);
      expect(opened?.title).toContain("Allow running bun test?");

      // Verify attention webhook is strictly content-free and HMAC-signed
      const hook = sentWebhooks[0];
      expect(hook).toBeDefined();
      if (hook === undefined) return;
      expect(hook.headers["x-unharness-signature-256"]).toBe(
        signAttentionWebhookPayload(webhookSecret, hook.body),
      );
      const hookJson = JSON.parse(hook.body) as Record<string, unknown>;
      expect(Object.keys(hookJson).sort()).toEqual([
        "backend_id",
        "badge",
        "expires_at",
        "kind",
        "session_id",
        "target_id",
        "urgency",
      ]);
      expect(hookJson.kind).toBe("approval.requested");
      expect(hookJson.urgency).toBe("high");
      expect(hook.body).not.toContain("secret prompt text");
      expect(hook.body).not.toContain("bun test");

      // Report focused presence -> next doorbell/webhook for this session must be suppressed
      const presRes = await fetch(`${handle.url}/usp/v1/presence`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ state: "focused", session_id: sessionId }),
      });
      expect(presRes.status).toBe(200);

      const pushCountBefore = sentPushes.length;
      const hookCountBefore = sentWebhooks.length;
      await handle.hub.requestApproval({
        session_id: sessionId,
        tool_name: "read_file",
        args: { path: "README.md" },
        title: "Suppressed approval",
        risk: "normal",
        warnings: [],
        expires_at: new Date(Date.now() + 60_000).toISOString(),
        options: [{ id: "allow", label: "Allow", kind: "allow_once" }],
      });
      await Bun.sleep(50);
      expect(sentPushes.length).toBe(pushCountBefore);
      expect(sentWebhooks.length).toBe(hookCountBefore);
    } finally {
      await handle.stop();
      tmp.cleanup();
    }
  });
});
