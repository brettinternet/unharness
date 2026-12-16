import { formatEventId } from "../../schemas/common";
import {
  HistoryResponseSchema,
  MessageCreatedEventSchema,
  MessageDeletedEventSchema,
  SessionSnapshotEventSchema,
} from "../../schemas/events";
import { SendMessageResponseSchema } from "../../schemas/messages";
import {
  assert,
  assertProblem,
  CheckSkipError,
  type ConformanceContext,
  generateUuidV7,
  openCollectedStream,
  parseFrameJson,
} from "../context";

export async function runDeleteMessageCheck(ctx: ConformanceContext): Promise<void> {
  await ctx.recordCheck(
    "messages.delete_message",
    "DELETE /sessions/:id/messages/:message_id enforces read+send scopes, emits durable message.deleted tombstone, and scrubs snapshot/history/replay",
    async () => {
      if (ctx.info?.capabilities.delete_message !== true) {
        throw new CheckSkipError("Backend does not advertise delete_message capability");
      }

      const encodedSession = encodeURIComponent(ctx.sessionId);
      const beforeSummary = await ctx.discoverSession();
      const firstCommand = ctx.info.commands?.[0];

      const liveStream = await openCollectedStream(
        ctx.apiUrl(`/sessions/${encodedSession}/events`),
        ctx.bearerHeaders(),
        ctx.timeoutMs,
      );

      let targetMessageId = "";
      try {
        await liveStream.waitFor((f) => f.event === "replay.complete", "delete replay.complete");
        const startCount = liveStream.frames.length;

        // Create a settled durable message to delete
        const sendRes = await fetch(ctx.apiUrl(`/sessions/${encodedSession}/messages`), {
          method: "POST",
          headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({
            idempotency_key: generateUuidV7(),
            text:
              firstCommand !== undefined
                ? `/${firstCommand.name}`
                : "conformance delete_message probe",
          }),
        });
        assert(sendRes.status === 202, `Seed POST /messages returned HTTP ${sendRes.status}`);
        const sendBody = SendMessageResponseSchema.parse(await sendRes.json());
        targetMessageId = sendBody.message_id;

        if (sendBody.disposition !== "handled") {
          await liveStream.waitFor(
            (f) => liveStream.frames.indexOf(f) >= startCount && f.event === "run.finished",
            "delete seed run.finished",
            ctx.timeoutMs * 2,
          );
        }

        await liveStream.waitFor((f) => {
          if (liveStream.frames.indexOf(f) < startCount || f.event !== "message.created") {
            return false;
          }
          const parsed = MessageCreatedEventSchema.safeParse(parseFrameJson(f));
          return parsed.success && parsed.data.message_id === targetMessageId;
        }, "seed message.created");

        const deletePath = `/sessions/${encodedSession}/messages/${encodeURIComponent(targetMessageId)}`;

        // Unauthenticated -> 401 unauthorized
        const unauthRes = await fetch(ctx.apiUrl(deletePath), { method: "DELETE" });
        await assertProblem(unauthRes, 401, "unauthorized", "unauthenticated DELETE message");

        // Scope enforcement: requires BOTH read and send
        const verifiedScopes: string[] = [];
        if (ctx.readOnlyToken !== null) {
          const readOnlyRes = await fetch(ctx.apiUrl(deletePath), {
            method: "DELETE",
            headers: { Authorization: `Bearer ${ctx.readOnlyToken}` },
          });
          await assertProblem(readOnlyRes, 403, "forbidden", "read-only DELETE message");
          verifiedScopes.push("read-only");
        }
        if (ctx.sendOnlyToken !== null) {
          const sendOnlyRes = await fetch(ctx.apiUrl(deletePath), {
            method: "DELETE",
            headers: { Authorization: `Bearer ${ctx.sendOnlyToken}` },
          });
          await assertProblem(sendOnlyRes, 403, "forbidden", "send-only DELETE message");
          verifiedScopes.push("send-only");
        }

        // Unknown message -> 404 not_found
        const missingRes = await fetch(
          ctx.apiUrl(`/sessions/${encodedSession}/messages/msg_conformance_not_found_9999`),
          { method: "DELETE", headers: ctx.bearerHeaders() },
        );
        await assertProblem(missingRes, 404, "not_found", "DELETE unknown message");

        // Authorized delete -> 204 No Content + durable message.deleted broadcast
        const delRes = await fetch(ctx.apiUrl(deletePath), {
          method: "DELETE",
          headers: ctx.bearerHeaders(),
        });
        assert(delRes.status === 204, `DELETE message returned HTTP ${delRes.status}`);

        const deletedFrame = await liveStream.waitFor((f) => {
          if (liveStream.frames.indexOf(f) < startCount || f.event !== "message.deleted") {
            return false;
          }
          const parsed = MessageDeletedEventSchema.safeParse(parseFrameJson(f));
          return parsed.success && parsed.data.message_id === targetMessageId;
        }, "durable message.deleted");
        assert(deletedFrame.id !== undefined, "message.deleted must be durable (carry SSE id)");

        // Idempotent repeat delete -> 204 No Content
        const repeatRes = await fetch(ctx.apiUrl(deletePath), {
          method: "DELETE",
          headers: ctx.bearerHeaders(),
        });
        assert(repeatRes.status === 204, `Repeat DELETE message returned HTTP ${repeatRes.status}`);

        // Cold snapshot scrubbing: omits superseded message.created/updated, keeps message.deleted
        const snapStream = await openCollectedStream(
          ctx.apiUrl(`/sessions/${encodedSession}/events`),
          ctx.bearerHeaders(),
          ctx.timeoutMs,
        );
        try {
          const snapFrame = await snapStream.waitFor(
            (f) => f.event === "session.snapshot",
            "post-delete session.snapshot",
          );
          const snapData = SessionSnapshotEventSchema.parse(parseFrameJson(snapFrame));
          const hasSupersededInSnap = snapData.events.some(
            (ev) =>
              (ev.event === "message.created" || ev.event === "message.updated") &&
              ev.data.message_id === targetMessageId,
          );
          assert(
            !hasSupersededInSnap,
            `session.snapshot still contains superseded payload for deleted message ${targetMessageId}`,
          );
          const hasTombstoneInSnap = snapData.events.some(
            (ev) => ev.event === "message.deleted" && ev.data.message_id === targetMessageId,
          );
          assert(
            hasTombstoneInSnap,
            `session.snapshot missing message.deleted tombstone for ${targetMessageId}`,
          );
        } finally {
          snapStream.close();
        }

        // History scrubbing: omits superseded message.created/updated, keeps message.deleted
        const historyRes = await fetch(
          ctx.apiUrl(`/sessions/${encodedSession}/history?limit=200`),
          {
            headers: ctx.bearerHeaders(),
          },
        );
        assert(historyRes.status === 200, `GET /history returned HTTP ${historyRes.status}`);
        const historyData = HistoryResponseSchema.parse(await historyRes.json());
        const hasSupersededInHistory = historyData.events.some(
          (ev) =>
            (ev.event === "message.created" || ev.event === "message.updated") &&
            ev.data.message_id === targetMessageId,
        );
        assert(
          !hasSupersededInHistory,
          `GET /history still contains superseded payload for deleted message ${targetMessageId}`,
        );
        const hasTombstoneInHistory = historyData.events.some(
          (ev) => ev.event === "message.deleted" && ev.data.message_id === targetMessageId,
        );
        assert(
          hasTombstoneInHistory,
          `GET /history missing message.deleted tombstone for ${targetMessageId}`,
        );

        // Incremental SSE replay scrubbing
        const replayStream = await openCollectedStream(
          ctx.apiUrl(`/sessions/${encodedSession}/events`),
          ctx.bearerHeaders({
            "Last-Event-ID": formatEventId(beforeSummary.epoch, beforeSummary.last_seq),
          }),
          ctx.timeoutMs,
        );
        try {
          const complete = await replayStream.waitFor(
            (f) => f.event === "replay.complete",
            "post-delete replay.complete",
          );
          const replayed = replayStream.frames.slice(0, replayStream.frames.indexOf(complete));
          const hasSupersededInReplay = replayed.some((f) => {
            if (f.event !== "message.created" && f.event !== "message.updated") {
              return false;
            }
            return parseFrameJson(f).message_id === targetMessageId;
          });
          assert(
            !hasSupersededInReplay,
            `SSE replay still emitted superseded payload for deleted message ${targetMessageId}`,
          );
          const hasTombstoneInReplay = replayed.some(
            (f) =>
              f.event === "message.deleted" &&
              f.id !== undefined &&
              parseFrameJson(f).message_id === targetMessageId,
          );
          assert(
            hasTombstoneInReplay,
            `SSE replay missing durable message.deleted tombstone for ${targetMessageId}`,
          );
        } finally {
          replayStream.close();
        }

        const scopeNote =
          verifiedScopes.length > 0 ? ` (scopes rejected: ${verifiedScopes.join(", ")})` : "";
        return `Deleted ${targetMessageId}, observed tombstone, and verified snapshot/history/replay scrubbing${scopeNote}`;
      } finally {
        liveStream.close();
      }
    },
  );
}
