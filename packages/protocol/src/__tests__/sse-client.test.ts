import { describe, expect, test } from "bun:test";
import type {
  DraftMessage,
  FetchLike,
  ParsedBackendStreamEvent,
  ParsedSessionStreamEvent,
} from "../index";
import { createBackendStream, createSessionStream, UspTransportError } from "../index";

const TS = "2026-12-14T15:04:05Z";

function makeSessionSummary(epoch: string, lastSeq: number) {
  return {
    id: "main",
    title: "Personal Assistant",
    status: "working" as const,
    default: true,
    unread_count: 0,
    pending_approvals: 0,
    open_questions: 0,
    updated_at: TS,
    epoch,
    last_seq: lastSeq,
    read_seq: 0,
  };
}

function sseFrame(event: string, data: unknown, id?: string): string {
  const lines: string[] = [];
  if (id !== undefined) {
    lines.push(`id: ${id}`);
  }
  lines.push(`event: ${event}`);
  lines.push(`data: ${JSON.stringify(data)}`);
  lines.push("", "");
  return lines.join("\n");
}

function streamFromChunks(chunks: string[], keepOpen = false): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      if (!keepOpen) {
        controller.close();
      }
    },
  });
}

async function waitFor(predicate: () => boolean, timeoutMs = 1500): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error("Timed out waiting for condition");
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe("USP fetch-based SSE client", () => {
  test("rejects non-loopback http:// URLs immediately", () => {
    expect(() =>
      createSessionStream({
        url: "http://agent.example.ts.net/usp/v1/sessions/main/events",
        auth: { mode: "bearer", token: "tok_abc" },
      }),
    ).toThrow(UspTransportError);
  });

  test("sends bearer token only in Authorization header (never query string) and cookie via same-origin", async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];

    const mockFetch: FetchLike = async (input, init) => {
      calls.push({ url: String(input), init });
      return new Response(streamFromChunks([], true), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    };

    const bearerClient = createSessionStream({
      url: "https://agent.example.test/usp/v1/sessions/main/events",
      auth: { mode: "bearer", token: "secret-device-token" },
      fetch: mockFetch,
      keepaliveTimeoutMs: 60_000,
    });
    bearerClient.start();
    await waitFor(() => calls.length === 1);
    bearerClient.close();
    await bearerClient.waitUntilClosed();

    const first = calls[0];
    expect(first?.url).toBe("https://agent.example.test/usp/v1/sessions/main/events");
    expect(first?.url.includes("secret-device-token")).toBe(false);
    expect(first?.init?.credentials).toBe("omit");
    const firstHeaders = (first?.init?.headers ?? {}) as Record<string, string>;
    expect(firstHeaders.Authorization).toBe("Bearer secret-device-token");

    const cookieClient = createSessionStream({
      url: "https://agent.example.test/usp/v1/sessions/main/events",
      auth: { mode: "cookie" },
      fetch: mockFetch,
      keepaliveTimeoutMs: 60_000,
    });
    cookieClient.start();
    await waitFor(() => calls.length === 2);
    cookieClient.close();
    await cookieClient.waitUntilClosed();

    const second = calls[1];
    expect(second?.url).toBe("https://agent.example.test/usp/v1/sessions/main/events");
    expect(second?.init?.credentials).toBe("same-origin");
    const secondHeaders = (second?.init?.headers ?? {}) as Record<string, string>;
    expect(secondHeaders.Authorization).toBeUndefined();
  });

  test("resumes from last durable <epoch>:<seq>, renders message.partial drafts, and deduplicates replays", async () => {
    const receivedHeaders: Array<Record<string, string>> = [];
    const events: ParsedSessionStreamEvent[] = [];
    const draftHistory: DraftMessage[] = [];
    const clearedDrafts: string[] = [];
    let callCount = 0;

    const mockFetch: FetchLike = async (_input, init) => {
      callCount += 1;
      receivedHeaders.push({ ...(init?.headers as Record<string, string>) });

      if (callCount === 1) {
        // First connection: durable seq 1 & 2, then live message.partial + text.delta (no SSE id), then disconnect.
        return new Response(
          streamFromChunks([
            sseFrame("run.started", { seq: 1, ts: TS, run_id: "run_1", trigger: "user" }, "ep1:1"),
            sseFrame(
              "marker.created",
              { seq: 2, ts: TS, marker_id: "mk_1", kind: "context_compacted" },
              "ep1:2",
            ),
            sseFrame("message.partial", {
              run_id: "run_1",
              message_id: "msg_1",
              parts: [{ type: "text", text: "Hello " }],
            }),
            sseFrame("text.delta", {
              run_id: "run_1",
              message_id: "msg_1",
              delta: "world",
            }),
            sseFrame("session.updated", makeSessionSummary("ep1", 2)),
          ]),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      }

      // Second connection: server replays seq 1 & 2 (duplicates!) plus new durable seq 3 replacing the draft.
      return new Response(
        streamFromChunks(
          [
            sseFrame("run.started", { seq: 1, ts: TS, run_id: "run_1", trigger: "user" }, "ep1:1"),
            sseFrame(
              "marker.created",
              { seq: 2, ts: TS, marker_id: "mk_1", kind: "context_compacted" },
              "ep1:2",
            ),
            sseFrame(
              "message.created",
              {
                seq: 3,
                ts: TS,
                message_id: "msg_1",
                role: "assistant",
                origin: "user",
                parts: [{ type: "text", text: "Hello world!" }],
              },
              "ep1:3",
            ),
            sseFrame("replay.complete", { last_seq: 3 }),
          ],
          true,
        ),
        { status: 200, headers: { "Content-Type": "text/event-stream" } },
      );
    };

    const client = createSessionStream({
      url: "https://agent.example.test/usp/v1/sessions/main/events",
      auth: { mode: "bearer", token: "tok" },
      fetch: mockFetch,
      keepaliveTimeoutMs: 60_000,
      reconnectBaseDelayMs: 5,
      reconnectMaxDelayMs: 10,
      random: () => 0,
      onEvent: (ev) => events.push(ev),
      onDraftChange: (draft) => draftHistory.push(draft),
      onDraftClear: (id) => clearedDrafts.push(id),
    });

    client.start();
    await waitFor(() =>
      events.some((ev) => ev.known && ev.event === "replay.complete" && ev.data.last_seq === 3),
    );
    client.close();
    await client.waitUntilClosed();

    // Second request resumed from the last durable event ID (`ep1:2`), unaffected by live events.
    expect(receivedHeaders[0]?.["Last-Event-ID"]).toBeUndefined();
    expect(receivedHeaders[1]?.["Last-Event-ID"]).toBe("ep1:2");

    // Drafts rendered from message.partial + text.delta, then cleared by durable message.created.
    expect(draftHistory.length).toBe(2);
    expect(draftHistory[0]?.parts).toEqual([{ type: "text", text: "Hello " }]);
    expect(draftHistory[1]?.parts).toEqual([{ type: "text", text: "Hello world" }]);
    expect(clearedDrafts).toEqual(["msg_1"]);
    expect(client.getDraft("msg_1")).toBeUndefined();

    // Durable events were strictly deduplicated: seq 1, 2, 3 each appeared exactly once.
    const durableSeqs = events
      .filter((ev) => ev.known && ev.durable)
      .map((ev) => (ev.known && ev.durable ? ev.data.seq : -1));
    expect(durableSeqs).toEqual([1, 2, 3]);
    expect(client.getState()).toEqual({
      epoch: "ep1",
      lastDurableSeq: 3,
      lastEventId: "ep1:3",
      replaying: false,
    });
  });

  test("handles epoch-change session.snapshot fallback and resets cursor cleanly", async () => {
    const receivedLastEventIds: Array<string | undefined> = [];
    const snapshots: Array<{ epoch: string; lastSeq: number; epochChanged: boolean }> = [];
    const durableEvents: Array<{ seq: number }> = [];
    let callCount = 0;

    const mockFetch: FetchLike = async (_input, init) => {
      callCount += 1;
      const headers = init?.headers as Record<string, string>;
      receivedLastEventIds.push(headers["Last-Event-ID"]);

      if (callCount === 1) {
        // Server sees stale `old-epoch:42` and falls back to `session.snapshot` on `new-epoch:5`,
        // followed by a durable event at `new-epoch:6` (seq 6 < 42, must NOT be deduplicated!).
        return new Response(
          streamFromChunks(
            [
              sseFrame(
                "session.snapshot",
                {
                  epoch: "new-epoch",
                  last_seq: 5,
                  session: makeSessionSummary("new-epoch", 5),
                  events: [],
                  pending_approvals: [],
                  open_questions: [],
                  active_runs: [],
                },
                "new-epoch:5",
              ),
              sseFrame(
                "run.started",
                { seq: 6, ts: TS, run_id: "run_new", trigger: "schedule" },
                "new-epoch:6",
              ),
              sseFrame("replay.complete", { last_seq: 6 }),
            ],
            true,
          ),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      }

      return new Response(streamFromChunks([], true), { status: 200 });
    };

    const client = createSessionStream({
      url: "https://agent.example.test/usp/v1/sessions/main/events",
      auth: { mode: "cookie" },
      initialLastEventId: "old-epoch:42",
      fetch: mockFetch,
      keepaliveTimeoutMs: 60_000,
      onSnapshot: (snap, meta) => {
        snapshots.push({
          epoch: snap.epoch,
          lastSeq: snap.last_seq,
          epochChanged: meta.epochChanged,
        });
      },
      onEvent: (ev) => {
        if (ev.known && ev.durable) {
          durableEvents.push({ seq: ev.data.seq });
        }
      },
    });

    client.start();
    await waitFor(() => durableEvents.length === 1);
    client.close();
    await client.waitUntilClosed();

    expect(receivedLastEventIds).toEqual(["old-epoch:42"]);
    expect(snapshots).toEqual([{ epoch: "new-epoch", lastSeq: 5, epochChanged: true }]);
    expect(durableEvents).toEqual([{ seq: 6 }]);
    expect(client.getState().lastEventId).toBe("new-epoch:6");
  });

  test("forces snapshot reconnect if a durable event arrives with an unexpected epoch", async () => {
    const receivedLastEventIds: Array<string | undefined> = [];
    let snapshotReceived = false;
    let callCount = 0;

    const mockFetch: FetchLike = async (_input, init) => {
      callCount += 1;
      const headers = (init?.headers ?? {}) as Record<string, string>;
      receivedLastEventIds.push(headers["Last-Event-ID"]);

      if (callCount === 1) {
        return new Response(
          streamFromChunks(
            [
              sseFrame(
                "run.started",
                { seq: 1, ts: TS, run_id: "run_x", trigger: "user" },
                "unexpected-epoch:1",
              ),
            ],
            true,
          ),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      }

      return new Response(
        streamFromChunks(
          [
            sseFrame(
              "session.snapshot",
              {
                epoch: "unexpected-epoch",
                last_seq: 1,
                session: makeSessionSummary("unexpected-epoch", 1),
                events: [],
                pending_approvals: [],
                open_questions: [],
                active_runs: [],
              },
              "unexpected-epoch:1",
            ),
          ],
          true,
        ),
        { status: 200, headers: { "Content-Type": "text/event-stream" } },
      );
    };

    const client = createSessionStream({
      url: "https://agent.example.test/usp/v1/sessions/main/events",
      auth: { mode: "cookie" },
      initialLastEventId: "epoch-a:10",
      fetch: mockFetch,
      keepaliveTimeoutMs: 60_000,
      onSnapshot: () => {
        snapshotReceived = true;
      },
    });

    client.start();
    await waitFor(() => snapshotReceived);
    client.close();
    await client.waitUntilClosed();

    expect(receivedLastEventIds).toEqual(["epoch-a:10", undefined]);
  });

  test("reconnects after missed keepalives and stays alive when : ping comments arrive", async () => {
    let connectCount = 0;
    let timeoutCount = 0;
    const encoder = new TextEncoder();

    const mockFetch: FetchLike = async (_input, init) => {
      connectCount += 1;
      const attempt = connectCount;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          init?.signal?.addEventListener("abort", () => {
            try {
              controller.close();
            } catch {
              // already closed
            }
          });
          if (attempt === 1) {
            // Send one `: ping` keepalive at 15ms, then go silent so keepalive timeout fires at ~55ms.
            setTimeout(() => {
              if (!init?.signal?.aborted) {
                controller.enqueue(encoder.encode(": ping\n\n"));
              }
            }, 15);
          }
        },
      });

      return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    };

    const client = createSessionStream({
      url: "http://127.0.0.1:4000/usp/v1/sessions/main/events",
      auth: { mode: "bearer", token: "tok" },
      fetch: mockFetch,
      keepaliveTimeoutMs: 40,
      reconnectBaseDelayMs: 5,
      reconnectMaxDelayMs: 10,
      random: () => 0,
      onKeepaliveTimeout: () => {
        timeoutCount += 1;
      },
    });

    client.start();
    await waitFor(() => connectCount >= 2 && timeoutCount >= 1);
    client.close();
    await client.waitUntilClosed();

    expect(timeoutCount).toBeGreaterThanOrEqual(1);
    expect(connectCount).toBeGreaterThanOrEqual(2);
  });

  test("UspBackendStream streams sessions.snapshot and tolerates unknown events", async () => {
    const events: ParsedBackendStreamEvent[] = [];

    const mockFetch: FetchLike = async (_input, init) => {
      const headers = init?.headers as Record<string, string>;
      expect(headers["Last-Event-ID"]).toBeUndefined();
      return new Response(
        streamFromChunks(
          [
            sseFrame("sessions.snapshot", {
              sessions: [makeSessionSummary("ep1", 4)],
              pending_approvals: [],
              open_questions: [],
            }),
            sseFrame("future.backend_event", { hello: "world" }),
          ],
          true,
        ),
        { status: 200, headers: { "Content-Type": "text/event-stream" } },
      );
    };

    const client = createBackendStream({
      url: "https://agent.example.test/usp/v1/events",
      auth: { mode: "cookie" },
      fetch: mockFetch,
      keepaliveTimeoutMs: 60_000,
      onEvent: (ev) => events.push(ev),
    });

    client.start();
    await waitFor(() => events.length === 2);
    client.close();
    await client.waitUntilClosed();

    expect(events[0]?.known).toBe(true);
    expect(events[0]?.event).toBe("sessions.snapshot");
    expect(events[1]?.known).toBe(false);
    expect(events[1]?.event).toBe("future.backend_event");
  });
});
