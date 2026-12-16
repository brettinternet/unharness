import { formatEventId, parseEventId } from "../../schemas/common";
import {
  ReplayCompleteEventSchema,
  SessionSnapshotEventSchema,
  SessionsSnapshotEventSchema,
  SessionUpdatedEventSchema,
} from "../../schemas/events";
import { AttentionResponseSchema, ReadCursorResponseSchema } from "../../schemas/sessions";
import type { RawSseFrame } from "../../sse-client";
import {
  assert,
  type ConformanceContext,
  generateUuidV7,
  LIVE_EVENT_NAMES,
  openCollectedStream,
  parseFrameJson,
} from "../context";

export async function runStreamChecks(ctx: ConformanceContext): Promise<void> {
  // GET /attention and backend stream (`GET /events`) snapshot
  await ctx.recordCheck(
    "attention.endpoint_and_backend_stream",
    "GET /attention schema and GET /events initial sessions.snapshot",
    async () => {
      const attnRes = await fetch(ctx.apiUrl("/attention"), { headers: ctx.bearerHeaders() });
      const attnText = await attnRes.text();
      assert(attnRes.status === 200, `GET /attention returned HTTP ${attnRes.status}: ${attnText}`);
      const parsedAttn = AttentionResponseSchema.safeParse(JSON.parse(attnText));
      assert(
        parsedAttn.success,
        `GET /attention schema invalid: ${parsedAttn.success ? "" : parsedAttn.error.message}`,
      );

      const backendStream = await openCollectedStream(
        ctx.apiUrl("/events"),
        ctx.bearerHeaders(),
        ctx.timeoutMs,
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

  // SSE snapshot, replay via Last-Event-ID, epoch mismatch fallback, and replay.complete framing
  await ctx.recordCheck(
    "stream.snapshot_replay_and_framing",
    "Cold snapshot, epoch-mismatch snapshot fallback, Last-Event-ID replay, and replay.complete framing",
    async () => {
      const coldStream = await openCollectedStream(
        ctx.apiUrl(`/sessions/${encodeURIComponent(ctx.sessionId)}/events`),
        ctx.bearerHeaders(),
        ctx.timeoutMs,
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
        ctx.apiUrl(`/sessions/${encodeURIComponent(ctx.sessionId)}/events`),
        ctx.bearerHeaders({ "Last-Event-ID": "mismatched_epoch_0000:1" }),
        ctx.timeoutMs,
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
      await ctx.emitQuickDurableEvent();

      const replayStream = await openCollectedStream(
        ctx.apiUrl(`/sessions/${encodeURIComponent(ctx.sessionId)}/events`),
        ctx.bearerHeaders({ "Last-Event-ID": formatEventId(epoch, beforeSeq) }),
        ctx.timeoutMs,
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

  // Live events (`text.delta`, `thinking.delta`, `tool.progress`, `session.updated`)
  // are never replayed and never advance `last_seq`
  await ctx.recordCheck(
    "stream.live_events_never_replayed_or_advance_last_seq",
    "Live deltas and session.updated carry no SSE id, are never replayed, and never advance last_seq",
    async () => {
      const beforeSummary = await ctx.discoverSession();
      const beforeSeq = beforeSummary.last_seq;
      const epoch = beforeSummary.epoch;

      const liveStream = await openCollectedStream(
        ctx.apiUrl(`/sessions/${encodeURIComponent(ctx.sessionId)}/events`),
        ctx.bearerHeaders({ "Last-Event-ID": formatEventId(epoch, beforeSeq) }),
        ctx.timeoutMs,
      );
      let sawLiveDelta = false;
      try {
        await liveStream.waitFor((f) => f.event === "replay.complete", "live replay.complete");

        const sendRes = await fetch(
          ctx.apiUrl(`/sessions/${encodeURIComponent(ctx.sessionId)}/messages`),
          {
            method: "POST",
            headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
            body: JSON.stringify({
              idempotency_key: generateUuidV7(),
              text: "conformance streaming delta check",
            }),
          },
        );
        assert(sendRes.status === 202, `Streaming POST /messages returned HTTP ${sendRes.status}`);

        await liveStream.waitFor(
          (f) => f.event === "run.finished",
          "run.finished",
          ctx.timeoutMs * 2,
        );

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
        ctx.apiUrl(`/sessions/${encodeURIComponent(ctx.sessionId)}/events`),
        ctx.bearerHeaders({ "Last-Event-ID": formatEventId(epoch, beforeSeq) }),
        ctx.timeoutMs,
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

  // Read cursor broadcast without advancing `last_seq`
  await ctx.recordCheck(
    "read_cursor.broadcast_without_advancing_last_seq",
    "POST /read broadcasts non-durable session.updated on both streams without advancing last_seq",
    async () => {
      await ctx.emitQuickDurableEvent();
      const before = await ctx.discoverSession();
      assert(
        before.last_seq > before.read_seq,
        `Expected last_seq (${before.last_seq}) > read_seq (${before.read_seq}) before POST /read`,
      );

      const sessionStream = await openCollectedStream(
        ctx.apiUrl(`/sessions/${encodeURIComponent(ctx.sessionId)}/events`),
        ctx.bearerHeaders(),
        ctx.timeoutMs,
      );
      const backendStream = await openCollectedStream(
        ctx.apiUrl("/events"),
        ctx.bearerHeaders(),
        ctx.timeoutMs,
      );
      try {
        await sessionStream.waitFor((f) => f.event === "replay.complete", "read replay.complete");
        await backendStream.waitFor(
          (f) => f.event === "sessions.snapshot",
          "read sessions.snapshot",
        );

        const targetSeq = before.last_seq;
        const readRes = await fetch(
          ctx.apiUrl(`/sessions/${encodeURIComponent(ctx.sessionId)}/read`),
          {
            method: "POST",
            headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
            body: JSON.stringify({ seq: targetSeq }),
          },
        );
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
            parsed.data.id === ctx.sessionId &&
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
        const lowerRes = await fetch(
          ctx.apiUrl(`/sessions/${encodeURIComponent(ctx.sessionId)}/read`),
          {
            method: "POST",
            headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
            body: JSON.stringify({ seq: 0 }),
          },
        );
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
}
