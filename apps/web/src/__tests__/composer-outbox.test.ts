import { afterEach, describe, expect, it } from "bun:test";
import { IdempotencyKeySchema, SendMessageRequestSchema } from "@unharness/protocol";
import { IdempotencyStore, jsonResponse } from "@unharness/protocol/server";
import type { FetchLike } from "../lib/api";
import {
  editFailedOptimisticMessage,
  flushOutboxForBackend,
  retryFailedOptimisticMessage,
  sendOrQueueMessage,
} from "../lib/outbox";
import { buildSettledTimeline } from "../lib/timeline";
import { generateUuidV7 } from "../lib/uuidv7";
import {
  applyDurableEventToThread,
  createEmptyThreadState,
  deriveDockItems,
} from "../state/reducer";
import { useAppStore } from "../state/store";

afterEach(() => {
  useAppStore.getState().resetAll();
});

describe("UUIDv7 idempotency keys", () => {
  it("generates RFC 9562 UUIDv7 strings that pass IdempotencyKeySchema and are monotonic", () => {
    const keys: string[] = [];
    for (let i = 0; i < 20; i += 1) {
      const key = generateUuidV7();
      expect(IdempotencyKeySchema.safeParse(key).success).toBe(true);
      keys.push(key);
    }
    const sorted = [...keys].sort();
    expect(keys).toEqual(sorted);
    expect(new Set(keys).size).toBe(20);
  });
});

describe("optimistic messages, dispositions, and message.updated timeline", () => {
  it("reconciles optimistic messages via idempotency_key without duplication even when SSE beats HTTP 202", () => {
    const store = useAppStore.getState();
    store.upsertHomeBackendFromInfo("http://127.0.0.1:4174", {
      protocol: "usp/1",
      backend_id: "test-backend",
      display_name: "Test",
      default_busy_mode: "steer",
      scopes: ["read", "send", "approve"],
      commands: [],
      capabilities: {
        create_session: false,
        steer: true,
        follow_up: true,
        stop: true,
        approvals: false,
        batch_approvals: false,
        questions: false,
        artifacts: false,
        voice_stt: false,
        push: false,
      },
    });

    const key = generateUuidV7();
    store.addOptimisticMessage("test-backend", "main", {
      idempotencyKey: key,
      sessionId: "main",
      text: "Check conflicts",
      mode: "steer",
      createdAt: "2026-12-15T01:00:00Z",
      status: "sending",
    });

    expect(
      useAppStore.getState().backends["test-backend"]?.threads.main?.optimisticMessages,
    ).toHaveLength(1);

    // SSE echoes durable message.created before HTTP 202 returns.
    useAppStore.getState().applyStreamEvent("test-backend", {
      stream: "session",
      sessionId: "main",
      epoch: "ep1",
      event: {
        known: true,
        durable: true,
        event: "message.created",
        data: {
          seq: 1,
          ts: "2026-12-15T01:00:00.100Z",
          message_id: "msg_0001",
          role: "user",
          origin: "user",
          idempotency_key: key,
          disposition: "steered",
          parts: [{ type: "text", text: "Check conflicts" }],
        },
      },
    });

    // Optimistic message is reconciled away immediately.
    const afterSse = useAppStore.getState().backends["test-backend"]?.threads.main;
    expect(afterSse?.optimisticMessages).toHaveLength(0);
    expect(afterSse?.events).toHaveLength(1);

    // Late HTTP 202 update is a clean no-op and never re-adds a duplicate.
    useAppStore.getState().updateOptimisticMessage("test-backend", "main", key, {
      status: "sent",
      messageId: "msg_0001",
      disposition: "steered",
    });
    expect(
      useAppStore.getState().backends["test-backend"]?.threads.main?.optimisticMessages,
    ).toHaveLength(0);
  });

  it("reflects queued disposition and message.updated canceled status in timeline and dock", () => {
    let thread = createEmptyThreadState("main");
    thread = applyDurableEventToThread(
      thread,
      {
        event: "message.created",
        data: {
          seq: 1,
          ts: "2026-12-15T01:00:00Z",
          message_id: "msg_q1",
          role: "user",
          origin: "user",
          disposition: "queued",
          parts: [{ type: "text", text: "Follow up later" }],
        },
      },
      "ep1",
    );

    const beforeCancel = buildSettledTimeline(thread.events, thread.messageStatuses);
    expect(beforeCancel.rows).toHaveLength(1);
    expect(beforeCancel.rows[0]?.kind).toBe("message");
    if (beforeCancel.rows[0]?.kind === "message") {
      expect(beforeCancel.rows[0].disposition).toBe("queued");
      expect(beforeCancel.rows[0].queueStatus).toBeUndefined();
    }

    const dockBefore = deriveDockItems({
      activeSessionId: "main",
      sessions: {},
      threads: { main: thread },
      pendingApprovals: {},
      openQuestions: {},
      dockItems: [],
    });
    expect(dockBefore).toEqual([
      {
        id: "queued:msg_q1",
        group: "queued",
        title: "Follow up later",
        targetId: "msg_q1",
      },
    ]);

    // Server emits message.updated(status: "canceled").
    thread = applyDurableEventToThread(
      thread,
      {
        event: "message.updated",
        data: {
          seq: 2,
          ts: "2026-12-15T01:00:01Z",
          message_id: "msg_q1",
          status: "canceled",
        },
      },
      "ep1",
    );

    const afterCancel = buildSettledTimeline(thread.events, thread.messageStatuses);
    expect(afterCancel.rows).toHaveLength(1);
    if (afterCancel.rows[0]?.kind === "message") {
      expect(afterCancel.rows[0].disposition).toBe("queued");
      expect(afterCancel.rows[0].queueStatus).toBe("canceled");
    }

    const dockAfter = deriveDockItems({
      activeSessionId: "main",
      sessions: {},
      threads: { main: thread },
      pendingApprovals: {},
      openQuestions: {},
      dockItems: [],
    });
    expect(dockAfter).toHaveLength(0);
  });
});

describe("offline outbox retry and idempotent deduplication", () => {
  it("queues on network failure and flushes with the same idempotency_key without server duplication", async () => {
    const idempotency = new IdempotencyStore();
    let createdCount = 0;

    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const url = new URL(request.url);
        if (request.method === "POST" && url.pathname === "/usp/v1/sessions/main/messages") {
          const raw = await request.json();
          const parsed = SendMessageRequestSchema.parse(raw);
          const result = await idempotency.execute(
            {
              deviceId: "dev_1",
              route: "POST /sessions/main/messages",
              idempotencyKey: parsed.idempotency_key,
            },
            parsed,
            () => {
              createdCount += 1;
              return { message_id: `msg_${createdCount}`, disposition: "started" };
            },
          );
          if (result.status === "conflict") {
            return jsonResponse(result.problem, 409);
          }
          return jsonResponse(result.value, 202);
        }
        return new Response("Not Found", { status: 404 });
      },
    });

    const baseUrl = `http://127.0.0.1:${server.port}`;

    try {
      useAppStore.getState().upsertHomeBackendFromInfo(baseUrl, {
        protocol: "usp/1",
        backend_id: "outbox-backend",
        display_name: "Outbox Test",
        default_busy_mode: "steer",
        scopes: ["read", "send", "approve"],
        commands: [],
        capabilities: {
          create_session: false,
          steer: true,
          follow_up: true,
          stop: true,
          approvals: false,
          batch_approvals: false,
          questions: false,
          artifacts: false,
          voice_stt: false,
          push: false,
        },
      });

      // Simulate network down during initial send.
      let failNetwork = true;
      const flakyFetch: FetchLike = (input, init) => {
        if (failNetwork) {
          return Promise.reject(new TypeError("Network unreachable"));
        }
        return fetch(input, init);
      };

      const { idempotencyKey, promise } = sendOrQueueMessage({
        backendId: "outbox-backend",
        origin: baseUrl,
        sessionId: "main",
        text: "Offline hello",
        mode: "steer",
        fetchFn: flakyFetch,
      });

      // Same-frame optimistic bubble exists immediately.
      const immediate =
        useAppStore.getState().backends["outbox-backend"]?.threads.main?.optimisticMessages;
      expect(immediate).toHaveLength(1);
      expect(immediate?.[0]?.idempotencyKey).toBe(idempotencyKey);

      await promise;

      // Marked waiting after network failure.
      const waiting =
        useAppStore.getState().backends["outbox-backend"]?.threads.main?.optimisticMessages[0];
      expect(waiting?.status).toBe("waiting");
      expect(createdCount).toBe(0);

      // Network recovers -> flush outbox with the exact same idempotency_key.
      failNetwork = false;
      await flushOutboxForBackend("outbox-backend", baseUrl, { fetchFn: flakyFetch });

      const delivered =
        useAppStore.getState().backends["outbox-backend"]?.threads.main?.optimisticMessages[0];
      expect(delivered?.status).toBe("sent");
      expect(delivered?.messageId).toBe("msg_1");
      expect(delivered?.disposition).toBe("started");
      expect(createdCount).toBe(1);

      // Re-sending the same idempotency_key directly returns the exact same message_id (no duplication).
      const retryRes = await fetch(`${baseUrl}/usp/v1/sessions/main/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          idempotency_key: idempotencyKey,
          text: "Offline hello",
          mode: "steer",
          client_context: {
            input: "text",
            timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          },
        }),
      });
      expect(retryRes.status).toBe(202);
      const retryJson = (await retryRes.json()) as { message_id: string; disposition: string };
      expect(retryJson.message_id).toBe("msg_1");
      expect(createdCount).toBe(1);
    } finally {
      server.stop(true);
    }
  });

  it("retries a failed optimistic message reusing the exact idempotency_key and attachments", async () => {
    const baseUrl = "http://127.0.0.1:4174";
    useAppStore.getState().upsertHomeBackendFromInfo(baseUrl, {
      protocol: "usp/1",
      backend_id: "retry-backend",
      display_name: "Retry Test",
      default_busy_mode: "steer",
      scopes: ["read", "send", "approve"],
      commands: [],
      capabilities: {
        create_session: false,
        steer: true,
        follow_up: true,
        stop: true,
        approvals: false,
        batch_approvals: false,
        questions: false,
        artifacts: false,
        voice_stt: false,
        push: false,
      },
    });

    const receivedRequests: Array<{ idempotency_key: string; text?: string; names: string[] }> = [];
    let attempt = 0;
    const mockFetch: FetchLike = async (_input, init) => {
      attempt += 1;
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        idempotency_key: string;
        text?: string;
        attachments?: Array<{ name: string }>;
      };
      receivedRequests.push({
        idempotency_key: body.idempotency_key,
        text: body.text,
        names: (body.attachments ?? []).map((a) => a.name),
      });
      if (attempt === 1) {
        return jsonResponse(
          {
            type: "https://unharness.dev/problems/bad_request",
            title: "Bad Request",
            status: 400,
            code: "bad_request",
            detail: "Temporary rejection",
          },
          400,
        );
      }
      return jsonResponse({ message_id: "msg_retry_1", disposition: "started" }, 202);
    };

    const { idempotencyKey, promise } = sendOrQueueMessage({
      backendId: "retry-backend",
      origin: baseUrl,
      sessionId: "main",
      text: "Send with attachment",
      attachments: [{ name: "spec.txt", mime_type: "text/plain", data: "aGVsbG8=" }],
      fetchFn: mockFetch,
    });
    await promise;

    const failed =
      useAppStore.getState().backends["retry-backend"]?.threads.main?.optimisticMessages[0];
    expect(failed?.status).toBe("failed");
    expect(failed?.attachments).toHaveLength(1);

    await retryFailedOptimisticMessage({
      backendId: "retry-backend",
      origin: baseUrl,
      sessionId: "main",
      idempotencyKey,
      fetchFn: mockFetch,
    });

    expect(receivedRequests).toHaveLength(2);
    expect(receivedRequests[0]?.idempotency_key).toBe(idempotencyKey);
    expect(receivedRequests[1]?.idempotency_key).toBe(idempotencyKey);
    expect(receivedRequests[1]?.names).toEqual(["spec.txt"]);

    const retried =
      useAppStore.getState().backends["retry-backend"]?.threads.main?.optimisticMessages[0];
    expect(retried?.status).toBe("sent");
    expect(retried?.messageId).toBe("msg_retry_1");
  });

  it("restores text and attachments to the composer when editing a failed optimistic message", async () => {
    const baseUrl = "http://127.0.0.1:4174";
    useAppStore.getState().upsertHomeBackendFromInfo(baseUrl, {
      protocol: "usp/1",
      backend_id: "edit-backend",
      display_name: "Edit Test",
      default_busy_mode: "steer",
      scopes: ["read", "send", "approve"],
      commands: [],
      capabilities: {
        create_session: false,
        steer: true,
        follow_up: true,
        stop: true,
        approvals: false,
        batch_approvals: false,
        questions: false,
        artifacts: false,
        voice_stt: false,
        push: false,
      },
    });

    const rejectFetch: FetchLike = async () =>
      jsonResponse(
        {
          type: "https://unharness.dev/problems/bad_request",
          title: "Bad Request",
          status: 400,
          code: "bad_request",
          detail: "Rejected",
        },
        400,
      );

    const { idempotencyKey, promise } = sendOrQueueMessage({
      backendId: "edit-backend",
      origin: baseUrl,
      sessionId: "main",
      text: "Original message",
      attachments: [{ name: "notes.txt", mime_type: "text/plain", data: "aGVsbG8=" }],
      fetchFn: rejectFetch,
    });
    await promise;

    const restored = editFailedOptimisticMessage("edit-backend", "main", idempotencyKey);
    expect(restored).toBe(true);

    const backend = useAppStore.getState().backends["edit-backend"];
    expect(backend?.threads.main?.optimisticMessages).toHaveLength(0);
    expect(backend?.composerDrafts.main).toBe("Original message");
    expect(backend?.composerAttachments.main?.map((a) => a.name)).toEqual(["notes.txt"]);
  });
});
