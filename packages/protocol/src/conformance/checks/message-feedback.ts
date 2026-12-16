import { formatEventId } from "../../schemas/common";
import {
  HistoryResponseSchema,
  MessageCreatedEventSchema,
  MessageFeedbackEventSchema,
  SessionSnapshotEventSchema,
} from "../../schemas/events";
import { MessageFeedbackResponseSchema, SendMessageResponseSchema } from "../../schemas/messages";
import {
  assert,
  assertProblem,
  CheckSkipError,
  type ConformanceContext,
  generateUuidV7,
  openCollectedStream,
  parseFrameJson,
} from "../context";

type FeedbackBody = { rating: "up" | "down" | null; note?: string };

export async function runMessageFeedbackCheck(ctx: ConformanceContext): Promise<void> {
  await ctx.recordCheck(
    "messages.message_feedback",
    "PUT /sessions/:id/messages/:message_id/feedback enforces read+send scopes, rejects user and unknown messages, and emits durable message.feedback visible on SSE, snapshot, and history",
    async () => {
      if (ctx.info?.capabilities.message_feedback !== true) {
        throw new CheckSkipError("Backend does not advertise message_feedback capability");
      }

      const sessionPath = `/sessions/${encodeURIComponent(ctx.sessionId)}`;
      const jsonHeaders = () => ctx.bearerHeaders({ "Content-Type": "application/json" });

      const liveStream = await openCollectedStream(
        ctx.apiUrl(`${sessionPath}/events`),
        ctx.bearerHeaders(),
        ctx.timeoutMs,
      );

      let assistantId: string | undefined;
      let userId: string | undefined;
      let seededUserId: string | undefined;
      try {
        await liveStream.waitFor((f) => f.event === "replay.complete", "feedback replay.complete");

        // Prefer existing settled messages from history; otherwise seed a short prompt.
        const findExisting = async () => {
          const res = await fetch(ctx.apiUrl(`${sessionPath}/history?limit=200`), {
            headers: ctx.bearerHeaders(),
          });
          assert(res.status === 200, `GET /history returned HTTP ${res.status}`);
          const history = HistoryResponseSchema.parse(await res.json());
          for (const ev of history.events) {
            if (ev.event !== "message.created") continue;
            const parsed = MessageCreatedEventSchema.safeParse(ev.data);
            if (!parsed.success) continue;
            if (parsed.data.role === "assistant") assistantId = parsed.data.message_id;
            if (parsed.data.role === "user" && parsed.data.disposition !== "queued") {
              userId = parsed.data.message_id;
            }
          }
        };
        await findExisting();

        if (assistantId === undefined || userId === undefined) {
          const startCount = liveStream.frames.length;
          const sendRes = await fetch(ctx.apiUrl(`${sessionPath}/messages`), {
            method: "POST",
            headers: jsonHeaders(),
            body: JSON.stringify({
              idempotency_key: generateUuidV7(),
              text: "conformance message_feedback probe",
            }),
          });
          assert(sendRes.status === 202, `Seed POST /messages returned HTTP ${sendRes.status}`);
          const sendBody = SendMessageResponseSchema.parse(await sendRes.json());
          seededUserId = sendBody.message_id;
          userId = sendBody.message_id;
          if (sendBody.disposition !== "handled") {
            await liveStream.waitFor(
              (f) => liveStream.frames.indexOf(f) >= startCount && f.event === "run.finished",
              "feedback seed run.finished",
              ctx.timeoutMs * 2,
            );
          }
          await findExisting();
        }
        if (assistantId === undefined || userId === undefined) {
          throw new Error("Could not locate a settled assistant and user message to rate");
        }
        const target = assistantId;

        const feedbackPath = (id: string) =>
          `${sessionPath}/messages/${encodeURIComponent(id)}/feedback`;
        const put = (id: string, body: unknown, headers: Record<string, string>) =>
          fetch(ctx.apiUrl(feedbackPath(id)), {
            method: "PUT",
            headers,
            body: JSON.stringify(body),
          });

        const unauthRes = await put(
          target,
          { rating: "up" },
          { "Content-Type": "application/json" },
        );
        await assertProblem(unauthRes, 401, "unauthorized", "unauthenticated PUT feedback");

        const verifiedScopes: string[] = [];
        for (const [label, token] of [
          ["read-only", ctx.readOnlyToken],
          ["send-only", ctx.sendOnlyToken],
        ] as const) {
          if (token === null) continue;
          const res = await put(
            target,
            { rating: "up" },
            { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          );
          await assertProblem(res, 403, "forbidden", `${label} PUT feedback`);
          verifiedScopes.push(label);
        }

        const invalidRes = await put(target, { rating: "sideways" }, jsonHeaders());
        await assertProblem(invalidRes, 400, "invalid_request", "invalid feedback rating");

        const userRes = await put(userId, { rating: "up" }, jsonHeaders());
        await assertProblem(userRes, 409, "invalid_request", "PUT feedback on user message");

        const missingRes = await put(
          "msg_conformance_not_found_9999",
          { rating: "up" },
          jsonHeaders(),
        );
        await assertProblem(missingRes, 404, "not_found", "PUT feedback on unknown message");

        const beforeSummary = await ctx.discoverSession();
        const steps: { send: FeedbackBody; want: FeedbackBody }[] = [
          { send: { rating: "up" }, want: { rating: "up" } },
          {
            send: { rating: "down", note: "  too noisy  " },
            want: { rating: "down", note: "too noisy" },
          },
          { send: { rating: null }, want: { rating: null } },
        ];
        for (const { send, want } of steps) {
          const startCount = liveStream.frames.length;
          const res = await put(target, send, jsonHeaders());
          assert(
            res.status === 200,
            `PUT feedback ${String(send.rating)} returned HTTP ${res.status}`,
          );
          const parsed = MessageFeedbackResponseSchema.parse(await res.json());
          assert(
            parsed.message_id === target &&
              parsed.rating === want.rating &&
              parsed.note === want.note,
            `PUT feedback response mismatch for ${String(send.rating)}`,
          );
          const frame = await liveStream.waitFor(
            (f) => {
              if (liveStream.frames.indexOf(f) < startCount || f.event !== "message.feedback") {
                return false;
              }
              const ev = MessageFeedbackEventSchema.safeParse(parseFrameJson(f));
              return (
                ev.success &&
                ev.data.message_id === target &&
                ev.data.rating === want.rating &&
                ev.data.note === want.note
              );
            },
            `durable message.feedback ${String(want.rating)}`,
          );
          assert(frame.id !== undefined, "message.feedback must be durable (carry SSE id)");
        }

        const finalRating = (events: { event: string; data: unknown }[]) => {
          const matches = events.flatMap((ev) => {
            if (ev.event !== "message.feedback") return [];
            const parsed = MessageFeedbackEventSchema.safeParse(ev.data);
            return parsed.success && parsed.data.message_id === target ? [parsed.data] : [];
          });
          return matches[matches.length - 1]?.rating;
        };

        const snapStream = await openCollectedStream(
          ctx.apiUrl(`${sessionPath}/events`),
          ctx.bearerHeaders(),
          ctx.timeoutMs,
        );
        try {
          const snapFrame = await snapStream.waitFor(
            (f) => f.event === "session.snapshot",
            "feedback session.snapshot",
          );
          const snap = SessionSnapshotEventSchema.parse(parseFrameJson(snapFrame));
          assert(
            finalRating(snap.events) === null,
            "session.snapshot missing final message.feedback (rating null)",
          );
        } finally {
          snapStream.close();
        }

        const historyRes = await fetch(ctx.apiUrl(`${sessionPath}/history?limit=200`), {
          headers: ctx.bearerHeaders(),
        });
        assert(historyRes.status === 200, `GET /history returned HTTP ${historyRes.status}`);
        const history = HistoryResponseSchema.parse(await historyRes.json());
        assert(
          finalRating(history.events) === null,
          "GET /history missing final message.feedback (rating null)",
        );

        const replayStream = await openCollectedStream(
          ctx.apiUrl(`${sessionPath}/events`),
          ctx.bearerHeaders({
            "Last-Event-ID": formatEventId(beforeSummary.epoch, beforeSummary.last_seq),
          }),
          ctx.timeoutMs,
        );
        try {
          const complete = await replayStream.waitFor(
            (f) => f.event === "replay.complete",
            "feedback replay.complete (resume)",
          );
          const replayed = replayStream.frames.slice(0, replayStream.frames.indexOf(complete));
          assert(
            replayed.filter((f) => f.event === "message.feedback" && f.id !== undefined).length >=
              steps.length,
            "SSE replay missing durable message.feedback events",
          );
        } finally {
          replayStream.close();
        }

        // Deleted messages must 404 (only when we can delete the message we seeded).
        if (seededUserId !== undefined && ctx.info.capabilities.delete_message === true) {
          const delRes = await fetch(
            ctx.apiUrl(`${sessionPath}/messages/${encodeURIComponent(seededUserId)}`),
            { method: "DELETE", headers: ctx.bearerHeaders() },
          );
          assert(delRes.status === 204, `DELETE seed message returned HTTP ${delRes.status}`);
          const goneRes = await put(seededUserId, { rating: "up" }, jsonHeaders());
          await assertProblem(goneRes, 404, "not_found", "PUT feedback on deleted message");
        }

        const scopeNote =
          verifiedScopes.length > 0 ? ` (scopes rejected: ${verifiedScopes.join(", ")})` : "";
        return `Rated ${target} up, down+note, and cleared; verified SSE/snapshot/history/replay and 400/404/409${scopeNote}`;
      } finally {
        liveStream.close();
      }
    },
  );
}
