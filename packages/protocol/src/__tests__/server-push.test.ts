import { describe, expect, test } from "bun:test";
import { DeclarativePushMessageSchema, type PushDoorbell } from "../index";
import {
  ATTENTION_WEBHOOK_EVENT_HEADER,
  ATTENTION_WEBHOOK_SIGNATURE_HEADER,
  attentionWebhookToDoorbellInput,
  base64UrlToBytes,
  buildDeclarativePushMessage,
  bytesToBase64Url,
  DevicePresenceRegistry,
  MAX_SEALED_PREVIEW_PLAINTEXT_BYTES,
  openPreview,
  PushDispatcher,
  type PushSendInput,
  PushSubscriptionRegistry,
  postAttentionWebhook,
  randomBase64Url,
  sealPreview,
  signAttentionWebhookPayload,
  stripMarkdownForPreview,
  truncateSealedPreviewPlaintext,
  validateVapidSubject,
  verifyAttentionWebhookRequest,
  verifyAttentionWebhookSignature,
} from "../server";

const BASE_DOORBELL: PushDoorbell = {
  kind: "approval",
  backend_id: "acme-personal",
  session_id: "main",
  target_id: "appr_01945c",
  urgency: "high",
  expires_at: "2026-12-14T15:19:00Z",
  badge: 2,
};

describe("sealed push previews (AES-256-GCM + JCS AAD)", () => {
  test("round-trips sealPreview -> openPreview with base64url key and CryptoKey", async () => {
    const keyB64 = randomBase64Url(32);
    const plaintext = {
      title: "Send email to pat@example.com",
      body: "Subject: Thursday schedule",
    };

    const sealed = await sealPreview(keyB64, BASE_DOORBELL, plaintext);
    const doorbell: PushDoorbell = { ...BASE_DOORBELL, sealed };

    const openedFromB64 = await openPreview(keyB64, doorbell);
    expect(openedFromB64).toEqual(plaintext);

    const rawBytes = base64UrlToBytes(keyB64);
    const keyBuf = new Uint8Array(rawBytes.byteLength);
    keyBuf.set(rawBytes);
    const nonExtractableKey = await crypto.subtle.importKey(
      "raw",
      keyBuf,
      { name: "AES-GCM" },
      false,
      ["decrypt"],
    );
    expect(nonExtractableKey.extractable).toBe(false);
    const openedFromCryptoKey = await openPreview(nonExtractableKey, doorbell);
    expect(openedFromCryptoKey).toEqual(plaintext);
  });

  test("rejects tampered ciphertext, tampered nonce, wrong key, and AAD/doorbell mismatch", async () => {
    const keyB64 = randomBase64Url(32);
    const wrongKeyB64 = randomBase64Url(32);
    const sealed = await sealPreview(keyB64, BASE_DOORBELL, {
      title: "Approve deploy",
      body: "Release v1.2",
    });

    // Wrong key
    expect(await openPreview(wrongKeyB64, { ...BASE_DOORBELL, sealed })).toBeNull();

    // Tampered ciphertext (single bit flip)
    const ctBytes = base64UrlToBytes(sealed.ciphertext);
    ctBytes[0] = (ctBytes[0] ?? 0) ^ 0x01;
    expect(
      await openPreview(keyB64, {
        ...BASE_DOORBELL,
        sealed: { ...sealed, ciphertext: bytesToBase64Url(ctBytes) },
      }),
    ).toBeNull();

    // Tampered nonce (single bit flip)
    const nonceBytes = base64UrlToBytes(sealed.nonce);
    nonceBytes[0] = (nonceBytes[0] ?? 0) ^ 0x80;
    expect(
      await openPreview(keyB64, {
        ...BASE_DOORBELL,
        sealed: { ...sealed, nonce: bytesToBase64Url(nonceBytes) },
      }),
    ).toBeNull();

    // AAD mismatch: splicing sealed preview onto another target_id, session_id, badge, kind, urgency, or tag
    expect(
      await openPreview(keyB64, { ...BASE_DOORBELL, target_id: "appr_other", sealed }),
    ).toBeNull();
    expect(
      await openPreview(keyB64, { ...BASE_DOORBELL, session_id: "other-session", sealed }),
    ).toBeNull();
    expect(await openPreview(keyB64, { ...BASE_DOORBELL, badge: 99, sealed })).toBeNull();
    expect(await openPreview(keyB64, { ...BASE_DOORBELL, kind: "message", sealed })).toBeNull();
    expect(await openPreview(keyB64, { ...BASE_DOORBELL, urgency: "low", sealed })).toBeNull();
    expect(
      await openPreview(keyB64, { ...BASE_DOORBELL, tag: "alert:injected", sealed }),
    ).toBeNull();

    // Sealed preview with explicit tag & low urgency rejects tag/urgency mutation or tag stripping
    const taggedDoorbell: PushDoorbell = {
      ...BASE_DOORBELL,
      kind: "message",
      urgency: "low",
      tag: "digest:daily",
    };
    const sealedTagged = await sealPreview(keyB64, taggedDoorbell, {
      title: "Morning digest",
      body: "3 items summarized",
    });
    expect(await openPreview(keyB64, { ...taggedDoorbell, sealed: sealedTagged })).toEqual({
      title: "Morning digest",
      body: "3 items summarized",
    });
    expect(
      await openPreview(keyB64, { ...taggedDoorbell, tag: "digest:other", sealed: sealedTagged }),
    ).toBeNull();
    expect(
      await openPreview(keyB64, { ...taggedDoorbell, urgency: "high", sealed: sealedTagged }),
    ).toBeNull();
    const { tag: _strippedTag, ...withoutTag } = taggedDoorbell;
    expect(await openPreview(keyB64, { ...withoutTag, sealed: sealedTagged })).toBeNull();

    // Missing sealed field
    expect(await openPreview(keyB64, { ...BASE_DOORBELL })).toBeNull();
  });

  test("enforces 1 KiB UTF-8 JSON bound and truncates safely", async () => {
    const keyB64 = randomBase64Url(32);
    const oversized = { title: "Title", body: "x".repeat(1200) };

    await expect(sealPreview(keyB64, BASE_DOORBELL, oversized)).rejects.toThrow(/exceeds 1024/);

    const truncated = truncateSealedPreviewPlaintext({
      title: "Long Unicode Title 🚀".repeat(20),
      body: "こんにちは世界 ".repeat(300),
    });
    const encodedSize = new TextEncoder().encode(JSON.stringify(truncated)).byteLength;
    expect(encodedSize).toBeLessThanOrEqual(MAX_SEALED_PREVIEW_PLAINTEXT_BYTES);

    const sealed = await sealPreview(keyB64, BASE_DOORBELL, truncated);
    expect(await openPreview(keyB64, { ...BASE_DOORBELL, sealed })).toEqual(truncated);
  });

  test("stripMarkdownForPreview removes formatting noise while preserving technical identifiers", () => {
    expect(
      stripMarkdownForPreview(
        "**acme / 1** (`t113`, supervisor) — **TASK-105 DoD 2**: `f1c6cc8` passes `task ci`",
      ),
    ).toBe("acme / 1 (t113, supervisor) — TASK-105 DoD 2: f1c6cc8 passes task ci");

    expect(
      stripMarkdownForPreview(
        "## Summary\n> Check [PR #42](https://example.test/pr/42) and ~~old~~ *new* _note_\n```sh\necho ok\n```",
      ),
    ).toBe("Summary\nCheck PR #42 and old new note\necho ok");

    // Preserves underscores in identifiers and arithmetic/globs with spaces.
    expect(stripMarkdownForPreview("Run foo_bar_baz and __init__ for 2 * 3 * 4")).toBe(
      "Run foo_bar_baz and __init__ for 2 * 3 * 4",
    );
  });
});

describe("declarative push message builder and VAPID subject validation", () => {
  test("builds iOS-WebKit-compatible declarative push with top-level app_badge, mutable, and absolute navigate", () => {
    const message = buildDeclarativePushMessage({
      homeOrigin: "https://agent.example.com/some/path",
      displayName: "Personal Assistant",
      doorbell: { ...BASE_DOORBELL },
    });

    expect(DeclarativePushMessageSchema.safeParse(message).success).toBe(true);
    expect(message.web_push).toBe(8030);
    expect(message.mutable).toBe(true);
    expect(message.app_badge).toBe(2);
    expect(message.notification.mutable).toBe(true);
    expect(message.notification.navigate).toBe("https://agent.example.com/s/main/appr_01945c");
    expect(message.notification.tag).toBe("main");
    expect(message.notification.title).toBe("Approval waiting · Personal Assistant");
    expect(message.notification.data).toEqual(BASE_DOORBELL);
    // Content-free check: no app_badge nested inside notification
    expect("app_badge" in message.notification).toBe(false);
  });

  test("uses doorbell.tag when provided and falls back to doorbell.session_id when omitted", () => {
    const withTag = buildDeclarativePushMessage({
      homeOrigin: "https://agent.example.com",
      displayName: "Personal Assistant",
      doorbell: { ...BASE_DOORBELL, urgency: "low", tag: "alert:backup-warning" },
    });
    expect(DeclarativePushMessageSchema.safeParse(withTag).success).toBe(true);
    expect(withTag.notification.tag).toBe("alert:backup-warning");
    expect(withTag.notification.data.tag).toBe("alert:backup-warning");
    expect(withTag.notification.data.urgency).toBe("low");

    const withoutTag = buildDeclarativePushMessage({
      homeOrigin: "https://agent.example.com",
      displayName: "Personal Assistant",
      doorbell: { ...BASE_DOORBELL },
    });
    expect(withoutTag.notification.tag).toBe("main");
    expect(withoutTag.notification.data.tag).toBeUndefined();
  });

  test("validates VAPID sub claim and rejects synthetic .test domains", () => {
    expect(validateVapidSubject("https://unharness.dev")).toBe("https://unharness.dev");
    expect(validateVapidSubject("mailto:ops@example.com")).toBe("mailto:ops@example.com");

    expect(() => validateVapidSubject("https://agent.example.test")).toThrow(/\.test/);
    expect(() => validateVapidSubject("mailto:ops@example.test")).toThrow(/\.test/);
    expect(() => validateVapidSubject("http://unharness.dev")).toThrow(/https:\/\//);
    expect(() => validateVapidSubject("https://localhost")).toThrow(/real/);
  });
});

describe("PushSubscriptionRegistry and PushDispatcher", () => {
  const sampleSub = (endpoint: string, previewKey?: string | null) => ({
    endpoint,
    keys: {
      p256dh: "BExampleP256dhKey",
      auth: "ExampleAuthSecret",
    },
    ...(previewKey !== undefined ? { preview_key: previewKey } : {}),
  });

  test("is idempotent by (device_id, endpoint) and deletes preview_key on null/omitted, unsubscribe, and device revocation", () => {
    const registry = new PushSubscriptionRegistry();
    const key1 = randomBase64Url(32);

    const first = registry.register("dev_1", sampleSub("https://push.example.com/a", key1));
    expect(first.preview_key).toBe(key1);

    // Re-register same (device_id, endpoint) with preview_key: null -> same ID, preview_key deleted
    const updatedNull = registry.register("dev_1", sampleSub("https://push.example.com/a", null));
    expect(updatedNull.subscription_id).toBe(first.subscription_id);
    expect(updatedNull.preview_key).toBeNull();

    // Re-register with new key, then omitted preview_key -> deleted again
    const key2 = randomBase64Url(32);
    registry.register("dev_1", sampleSub("https://push.example.com/a", key2));
    expect(registry.get(first.subscription_id)?.preview_key).toBe(key2);
    const updatedOmitted = registry.register("dev_1", sampleSub("https://push.example.com/a"));
    expect(updatedOmitted.subscription_id).toBe(first.subscription_id);
    expect(updatedOmitted.preview_key).toBeNull();

    // Other device cannot unregister dev_1's subscription
    expect(registry.unregister("dev_2", first.subscription_id)).toBe(false);
    expect(registry.get(first.subscription_id)).not.toBeNull();

    // Owning device can unregister
    expect(registry.unregister("dev_1", first.subscription_id)).toBe(true);
    expect(registry.get(first.subscription_id)).toBeNull();

    // Device revocation deletes all subscriptions for that device only
    const subA = registry.register("dev_1", sampleSub("https://push.example.com/1", key1));
    const subB = registry.register("dev_1", sampleSub("https://push.example.com/2", key2));
    const subOther = registry.register("dev_2", sampleSub("https://push.example.com/3", key1));
    expect(registry.deleteForDevice("dev_1")).toBe(2);
    expect(registry.get(subA.subscription_id)).toBeNull();
    expect(registry.get(subB.subscription_id)).toBeNull();
    expect(registry.get(subOther.subscription_id)).not.toBeNull();
  });

  test("PushDispatcher seals previews only for keyed devices and prunes gone subscriptions", async () => {
    const registry = new PushSubscriptionRegistry();
    const key1 = randomBase64Url(32);
    const subWithKey = registry.register(
      "dev_1",
      sampleSub("https://push.example.com/keyed", key1),
    );
    const subNoKey = registry.register("dev_2", sampleSub("https://push.example.com/plain", null));
    const subGone = registry.register("dev_3", sampleSub("https://push.example.com/gone", null));

    const sent: PushSendInput[] = [];
    const dispatcher = new PushDispatcher({
      registry,
      backendId: "acme-personal",
      displayName: "Personal Assistant",
      homeOrigin: "https://agent.example.com",
      vapidPublicKey: "BExampleVapidPublicKey",
      vapidSubject: "https://agent.example.com",
      transport: async (input) => {
        sent.push(input);
        if (input.subscription.subscription_id === subGone.subscription_id) {
          return { ok: false, status: 410, gone: true };
        }
        return { ok: true, status: 201 };
      },
    });

    const summary = await dispatcher.sendDoorbell({
      kind: "approval",
      session_id: "main",
      target_id: "appr_01",
      urgency: "high",
      badge: 3,
      preview: {
        title: "**Send** `confidential` memo",
        body: "To: [Board](mailto:board@example.com)",
      },
    });

    expect(summary).toEqual({ attempted: 3, delivered: 2, failed: 1, removedGone: 1 });
    expect(registry.get(subGone.subscription_id)).toBeNull();
    expect(registry.get(subWithKey.subscription_id)).not.toBeNull();
    expect(registry.get(subNoKey.subscription_id)).not.toBeNull();

    // Keyed subscription receives sealed preview; outer generic notification has zero plaintext
    const keyedDelivery = sent.find(
      (s) => s.subscription.subscription_id === subWithKey.subscription_id,
    );
    expect(keyedDelivery).toBeDefined();
    if (keyedDelivery) {
      expect(keyedDelivery.message.app_badge).toBe(3);
      expect(keyedDelivery.message.notification.title).not.toContain("confidential");
      expect(keyedDelivery.message.notification.body).not.toContain("board@example.com");
      expect(keyedDelivery.message.notification.data.sealed).toBeDefined();
      const opened = await openPreview(key1, keyedDelivery.message.notification.data);
      expect(opened).toEqual({ title: "Send confidential memo", body: "To: Board" });
    }

    // Unkeyed subscription receives content-free doorbell with no sealed field
    const plainDelivery = sent.find(
      (s) => s.subscription.subscription_id === subNoKey.subscription_id,
    );
    expect(plainDelivery?.message.notification.data.sealed).toBeUndefined();
    expect(JSON.stringify(plainDelivery?.message)).not.toContain("confidential");
  });

  test("PushDispatcher forwards low urgency and optional per-alert tag into transport, notification, and AAD", async () => {
    const registry = new PushSubscriptionRegistry();
    const key1 = randomBase64Url(32);
    registry.register("dev_1", sampleSub("https://push.example.com/keyed", key1));

    const sent: PushSendInput[] = [];
    const dispatcher = new PushDispatcher({
      registry,
      backendId: "acme-personal",
      displayName: "Personal Assistant",
      homeOrigin: "https://agent.example.com",
      vapidPublicKey: "BExampleVapidPublicKey",
      vapidSubject: "https://agent.example.com",
      transport: async (input) => {
        sent.push(input);
        return { ok: true, status: 201 };
      },
    });

    const summary = await dispatcher.sendDoorbell({
      kind: "message",
      session_id: "main",
      target_id: "msg_digest_1",
      urgency: "low",
      tag: "digest:morning",
      badge: 0,
      preview: { title: "Morning digest", body: "All backups green" },
    });

    expect(summary).toEqual({ attempted: 1, delivered: 1, failed: 0, removedGone: 0 });
    expect(sent).toHaveLength(1);
    const delivery = sent[0];
    expect(delivery?.urgency).toBe("low");
    expect(delivery?.message.notification.tag).toBe("digest:morning");
    expect(delivery?.message.notification.data.tag).toBe("digest:morning");
    expect(delivery?.message.notification.data.urgency).toBe("low");
    if (delivery) {
      expect(await openPreview(key1, delivery.message.notification.data)).toEqual({
        title: "Morning digest",
        body: "All backups green",
      });
      // Tampering with tag or urgency fails AAD verification
      expect(
        await openPreview(key1, { ...delivery.message.notification.data, tag: "digest:other" }),
      ).toBeNull();
      expect(
        await openPreview(key1, { ...delivery.message.notification.data, urgency: "high" }),
      ).toBeNull();
    }
  });

  test("DevicePresenceRegistry and PushDispatcher suppress pushes by focus vs unfocused visibility and expire stale TTL", async () => {
    let clock = 1_000_000;
    const now = () => clock;
    const registry = new PushSubscriptionRegistry({ now });
    const presence = new DevicePresenceRegistry({ ttlMs: 60_000, now });

    registry.register("dev_desktop", sampleSub("https://push.example.com/desktop", null));
    registry.register("dev_phone", sampleSub("https://push.example.com/phone", null));

    const sent: PushSendInput[] = [];
    const dispatcher = new PushDispatcher({
      registry,
      presence,
      backendId: "acme-personal",
      displayName: "Personal Assistant",
      homeOrigin: "https://agent.example.com",
      vapidPublicKey: "BExampleVapidPublicKey",
      vapidSubject: "https://agent.example.com",
      transport: async (input) => {
        sent.push(input);
        return { ok: true, status: 201 };
      },
    });

    // 1. Desktop actively focused on "main" -> suppresses ALL devices (desktop + phone)
    presence.update("dev_desktop", { state: "focused", session_id: "main" });
    const focusedSummary = await dispatcher.sendDoorbell({
      kind: "message",
      session_id: "main",
      target_id: "msg_1",
      urgency: "normal",
      badge: 0,
    });
    expect(focusedSummary).toEqual({
      attempted: 0,
      delivered: 0,
      failed: 0,
      removedGone: 0,
      suppressed: 2,
    });
    expect(sent).toHaveLength(0);

    // 2. Desktop tab visible but window unfocused -> suppresses desktop only; phone STILL gets push
    presence.update("dev_desktop", { state: "visible", session_id: "main" });
    const visibleSummary = await dispatcher.sendDoorbell({
      kind: "message",
      session_id: "main",
      target_id: "msg_2",
      urgency: "normal",
      badge: 0,
    });
    expect(visibleSummary).toEqual({
      attempted: 1,
      delivered: 1,
      failed: 0,
      removedGone: 0,
      suppressed: 1,
    });
    expect(sent.map((s) => s.subscription.device_id)).toEqual(["dev_phone"]);

    // 3. Desktop focused on a different session -> no suppression for "main"
    sent.length = 0;
    presence.update("dev_desktop", { state: "focused", session_id: "other" });
    const otherSessionSummary = await dispatcher.sendDoorbell({
      kind: "message",
      session_id: "main",
      target_id: "msg_3",
      urgency: "normal",
      badge: 0,
    });
    expect(otherSessionSummary).toEqual({ attempted: 2, delivered: 2, failed: 0, removedGone: 0 });
    expect(sent).toHaveLength(2);

    // 4. Stale focused presence past TTL -> expires and no longer suppresses
    sent.length = 0;
    presence.update("dev_desktop", { state: "focused", session_id: "main" });
    clock += 60_000;
    expect(presence.get("dev_desktop")).toBeNull();
    const expiredSummary = await dispatcher.sendDoorbell({
      kind: "message",
      session_id: "main",
      target_id: "msg_4",
      urgency: "normal",
      badge: 0,
    });
    expect(expiredSummary).toEqual({ attempted: 2, delivered: 2, failed: 0, removedGone: 0 });
    expect(sent).toHaveLength(2);
  });

  test("PushDispatcher grace window cancels message push when read_seq advances before expiry", async () => {
    const registry = new PushSubscriptionRegistry();
    registry.register("dev_phone", sampleSub("https://push.example.com/phone", null));

    const sent: PushSendInput[] = [];
    const dispatcher = new PushDispatcher({
      registry,
      backendId: "acme-personal",
      displayName: "Personal Assistant",
      homeOrigin: "https://agent.example.com",
      vapidPublicKey: "BExampleVapidPublicKey",
      vapidSubject: "https://agent.example.com",
      transport: async (input) => {
        sent.push(input);
        return { ok: true, status: 201 };
      },
    });

    // Marked read during grace window -> cancelled before transport
    let isRead = false;
    const cancelledPromise = dispatcher.sendDoorbell({
      kind: "message",
      session_id: "main",
      target_id: "msg_grace_read",
      urgency: "normal",
      badge: 0,
      graceMs: 30,
      isAlreadyRead: () => isRead,
    });
    isRead = true;
    const cancelled = await cancelledPromise;
    expect(cancelled).toEqual({
      attempted: 0,
      delivered: 0,
      failed: 0,
      removedGone: 0,
      suppressed: 1,
    });
    expect(sent).toHaveLength(0);

    // Still unread after grace window -> delivered
    const delivered = await dispatcher.sendDoorbell({
      kind: "message",
      session_id: "main",
      target_id: "msg_grace_unread",
      urgency: "normal",
      badge: 0,
      graceMs: 15,
      isAlreadyRead: () => false,
    });
    expect(delivered).toEqual({ attempted: 1, delivered: 1, failed: 0, removedGone: 0 });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.message.notification.data.target_id).toBe("msg_grace_unread");
  });
});

describe("content-free attention webhook helpers (@unharness/protocol/server)", () => {
  test("signs and verifies HMAC-SHA256 webhook payloads and rejects tampered body or wrong secret", () => {
    const body = JSON.stringify({
      kind: "run.finished",
      backend_id: "finance-agent",
      session_id: "main",
      target_id: "msg_01945c",
      urgency: "normal",
      badge: 1,
    });
    const secret = "webhook-hmac-secret-256-bit-test-key";
    const sig = signAttentionWebhookPayload(secret, body);
    expect(sig.startsWith("sha256=")).toBe(true);

    expect(verifyAttentionWebhookSignature(secret, body, sig)).toBe(true);
    expect(verifyAttentionWebhookSignature(secret, `${body} `, sig)).toBe(false);
    expect(verifyAttentionWebhookSignature("wrong-secret", body, sig)).toBe(false);
    expect(verifyAttentionWebhookSignature(secret, body, "sha256=not-hex")).toBe(false);
    expect(verifyAttentionWebhookSignature(secret, body, null)).toBe(false);
  });

  test("postAttentionWebhook enforces HTTPS, verifies via verifyAttentionWebhookRequest, rejects extra fields, and relays to /b/<backend_id>/s/...", async () => {
    const payload = {
      kind: "approval.requested" as const,
      backend_id: "finance-agent",
      session_id: "advisor",
      target_id: "appr_01945c",
      urgency: "high" as const,
      badge: 1,
    };

    const rejected = await postAttentionWebhook(
      { url: "http://remote.example.test/webhook", auth: { type: "hmac", secret: "secret" } },
      payload,
    );
    expect(rejected.ok).toBe(false);
    expect(rejected.error).toMatch(/https/i);

    let capturedRequest: Request | null = null;
    const okResult = await postAttentionWebhook(
      {
        url: "http://127.0.0.1:9999/webhook",
        auth: { type: "hmac", secret: "relay-secret" },
      },
      payload,
      async (url, init) => {
        capturedRequest = new Request(String(url), init);
        return new Response(null, { status: 204 });
      },
    );
    expect(okResult).toEqual({ ok: true, status: 204 });
    if (capturedRequest === null) {
      throw new Error("Expected attention webhook request to be captured");
    }

    const verified = await verifyAttentionWebhookRequest(capturedRequest, {
      type: "hmac",
      secret: "relay-secret",
    });
    expect(verified.ok).toBe(true);
    if (!verified.ok) return;
    expect(verified.payload).toEqual(payload);

    // Extra plaintext content fields MUST be refused fail-closed by z.strictObject
    const leakyBody = JSON.stringify({ ...payload, prompt: "secret content" });
    const leakyReq = new Request("http://127.0.0.1:9999/webhook", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        [ATTENTION_WEBHOOK_EVENT_HEADER]: payload.kind,
        [ATTENTION_WEBHOOK_SIGNATURE_HEADER]: signAttentionWebhookPayload(
          "relay-secret",
          leakyBody,
        ),
      },
      body: leakyBody,
    });
    const leakyVerified = await verifyAttentionWebhookRequest(leakyReq, {
      type: "hmac",
      secret: "relay-secret",
    });
    expect(leakyVerified.ok).toBe(false);
    if (!leakyVerified.ok) {
      expect(leakyVerified.status).toBe(400);
    }

    // Relaying through home PushDispatcher deep-links to /b/<backend_id>/s/<session_id>/...
    const registry = new PushSubscriptionRegistry();
    registry.register("dev_phone", {
      endpoint: "https://push.example.com/phone",
      keys: { p256dh: "p256dh-test-key", auth: "auth-test-key" },
      preview_key: null,
    });
    const sent: PushSendInput[] = [];
    const dispatcher = new PushDispatcher({
      registry,
      backendId: "acme-personal",
      displayName: "Personal Assistant",
      homeOrigin: "https://agent.example.com",
      vapidPublicKey: "BExampleVapidPublicKey",
      vapidSubject: "https://agent.example.com",
      transport: async (input) => {
        sent.push(input);
        return { ok: true, status: 201 };
      },
    });
    await dispatcher.sendDoorbell(
      attentionWebhookToDoorbellInput(verified.payload, { displayName: "Finance Agent" }),
    );
    expect(sent).toHaveLength(1);
    expect(sent[0]?.message.notification.navigate).toBe(
      "https://agent.example.com/b/finance-agent/s/advisor/appr_01945c",
    );
    expect(sent[0]?.message.notification.data.backend_id).toBe("finance-agent");
  });
});
