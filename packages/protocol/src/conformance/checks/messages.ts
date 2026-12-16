import {
  MessageCreatedEventSchema,
  MessageUpdatedEventSchema,
  RunFinishedEventSchema,
} from "../../schemas/events";
import { SendMessageResponseSchema, StopResponseSchema } from "../../schemas/messages";
import {
  assert,
  assertProblem,
  CheckSkipError,
  type ConformanceContext,
  generateUuidV7,
  openCollectedStream,
  parseFrameJson,
} from "../context";

export async function runMessageChecks(ctx: ConformanceContext): Promise<void> {
  const firstCommand = ctx.info?.commands?.[0];

  // Commands (`handled` disposition + durable system reply)
  await ctx.recordCheck(
    "messages.commands_handled_disposition",
    "Listed slash commands return disposition='handled' and emit durable role='system' reply",
    async () => {
      if (firstCommand === undefined) {
        throw new CheckSkipError("Backend advertises no commands[] in GET /info");
      }

      const stream = await openCollectedStream(
        ctx.apiUrl(`/sessions/${encodeURIComponent(ctx.sessionId)}/events`),
        ctx.bearerHeaders(),
        ctx.timeoutMs,
      );
      try {
        await stream.waitFor((f) => f.event === "replay.complete", "command replay.complete");
        const startCount = stream.frames.length;

        const res = await fetch(
          ctx.apiUrl(`/sessions/${encodeURIComponent(ctx.sessionId)}/messages`),
          {
            method: "POST",
            headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
            body: JSON.stringify({
              idempotency_key: generateUuidV7(),
              text: `/${firstCommand.name}`,
            }),
          },
        );
        assert(res.status === 202, `Command POST /messages returned HTTP ${res.status}`);
        const body = SendMessageResponseSchema.parse(await res.json());
        assert(
          body.disposition === "handled",
          `Expected disposition="handled" for /${firstCommand.name}, got "${body.disposition}"`,
        );

        const sysFrame = await stream.waitFor((f) => {
          if (stream.frames.indexOf(f) < startCount || f.event !== "message.created") {
            return false;
          }
          const parsed = MessageCreatedEventSchema.safeParse(parseFrameJson(f));
          return parsed.success && parsed.data.role === "system";
        }, "system message.created reply");
        assert(sysFrame.id !== undefined, "System reply message.created must be durable (have id)");
      } finally {
        stream.close();
      }

      return `Verified /${firstCommand.name} -> disposition="handled" + durable system reply`;
    },
  );

  // Steer, queue (`follow_up`), stop, and queued `message.updated` cancel
  await ctx.recordCheck(
    "messages.steer_queue_stop_and_cancel",
    "Mid-run steer, follow_up queue, queued message.updated cancel, and active run stop",
    async () => {
      if (
        !ctx.info?.capabilities.steer ||
        !ctx.info?.capabilities.follow_up ||
        !ctx.info?.capabilities.stop
      ) {
        throw new CheckSkipError(
          "Backend does not advertise all of steer, follow_up, and stop capabilities",
        );
      }

      const stream = await openCollectedStream(
        ctx.apiUrl(`/sessions/${encodeURIComponent(ctx.sessionId)}/events`),
        ctx.bearerHeaders(),
        ctx.timeoutMs,
      );
      try {
        await stream.waitFor((f) => f.event === "replay.complete", "steer/stop replay.complete");
        const startCount = stream.frames.length;

        // Start a slow active run
        const startRes = await fetch(
          ctx.apiUrl(`/sessions/${encodeURIComponent(ctx.sessionId)}/messages`),
          {
            method: "POST",
            headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
            body: JSON.stringify({
              idempotency_key: generateUuidV7(),
              text: "slow deep conformance run for steer and stop",
            }),
          },
        );
        assert(startRes.status === 202, `Start run returned HTTP ${startRes.status}`);
        const startBody = SendMessageResponseSchema.parse(await startRes.json());
        assert(
          startBody.disposition === "started",
          `Expected disposition="started", got "${startBody.disposition}"`,
        );

        // Mid-run steer
        const steerRes = await fetch(
          ctx.apiUrl(`/sessions/${encodeURIComponent(ctx.sessionId)}/messages`),
          {
            method: "POST",
            headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
            body: JSON.stringify({
              idempotency_key: generateUuidV7(),
              text: "steer mid-run note",
              mode: "steer",
            }),
          },
        );
        assert(steerRes.status === 202, `Steer returned HTTP ${steerRes.status}`);
        const steerBody = SendMessageResponseSchema.parse(await steerRes.json());
        assert(
          steerBody.disposition === "steered",
          `Expected disposition="steered", got "${steerBody.disposition}"`,
        );

        // Mid-run follow_up queue
        const queueRes = await fetch(
          ctx.apiUrl(`/sessions/${encodeURIComponent(ctx.sessionId)}/messages`),
          {
            method: "POST",
            headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
            body: JSON.stringify({
              idempotency_key: generateUuidV7(),
              text: "queued follow-up to cancel",
              mode: "follow_up",
            }),
          },
        );
        assert(queueRes.status === 202, `Queue returned HTTP ${queueRes.status}`);
        const queueBody = SendMessageResponseSchema.parse(await queueRes.json());
        assert(
          queueBody.disposition === "queued",
          `Expected disposition="queued", got "${queueBody.disposition}"`,
        );

        // Cancel the queued message -> durable message.updated (status: "canceled")
        const cancelRes = await fetch(
          ctx.apiUrl(`/sessions/${encodeURIComponent(ctx.sessionId)}/stop`),
          {
            method: "POST",
            headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
            body: JSON.stringify({
              idempotency_key: generateUuidV7(),
              target_id: queueBody.message_id,
            }),
          },
        );
        assert(cancelRes.status === 200, `Cancel queued message returned HTTP ${cancelRes.status}`);
        const cancelBody = StopResponseSchema.parse(await cancelRes.json());
        assert(cancelBody.stopped === true, "Expected stopped=true when canceling queued message");

        const canceledFrame = await stream.waitFor((f) => {
          if (stream.frames.indexOf(f) < startCount || f.event !== "message.updated") {
            return false;
          }
          const parsed = MessageUpdatedEventSchema.safeParse(parseFrameJson(f));
          return (
            parsed.success &&
            parsed.data.message_id === queueBody.message_id &&
            parsed.data.status === "canceled"
          );
        }, "message.updated (canceled)");
        assert(canceledFrame.id !== undefined, "message.updated must be durable (carry SSE id)");

        // Stop the active run -> durable run.finished (status: "stopped")
        const stopRes = await fetch(
          ctx.apiUrl(`/sessions/${encodeURIComponent(ctx.sessionId)}/stop`),
          {
            method: "POST",
            headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
            body: JSON.stringify({ idempotency_key: generateUuidV7() }),
          },
        );
        assert(stopRes.status === 200, `Stop active run returned HTTP ${stopRes.status}`);
        const stopBody = StopResponseSchema.parse(await stopRes.json());
        assert(stopBody.stopped === true, "Expected stopped=true when stopping active run");

        await stream.waitFor((f) => {
          if (stream.frames.indexOf(f) < startCount || f.event !== "run.finished") {
            return false;
          }
          const parsed = RunFinishedEventSchema.safeParse(parseFrameJson(f));
          return parsed.success && parsed.data.status === "stopped";
        }, "run.finished (stopped)");
      } finally {
        stream.close();
      }

      return "Verified started -> steered -> queued -> message.updated(canceled) -> run.finished(stopped)";
    },
  );

  // Scoped `idempotency_key` deduplication and payload mismatch conflict
  await ctx.recordCheck(
    "idempotency.scoped_deduplication_and_conflict",
    "Scoped (device_id, route) idempotency_key deduplicates identical retries and returns 409 on payload mismatch",
    async () => {
      const key = generateUuidV7();
      const cmdText = firstCommand !== undefined ? `/${firstCommand.name}` : "idempotency check";
      const payload = { idempotency_key: key, text: cmdText };

      const firstRes = await fetch(
        ctx.apiUrl(`/sessions/${encodeURIComponent(ctx.sessionId)}/messages`),
        {
          method: "POST",
          headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify(payload),
        },
      );
      assert(firstRes.status === 202, `First POST /messages returned HTTP ${firstRes.status}`);
      const firstBody = SendMessageResponseSchema.parse(await firstRes.json());

      // Exact retry -> returns identical message_id & disposition
      const retryRes = await fetch(
        ctx.apiUrl(`/sessions/${encodeURIComponent(ctx.sessionId)}/messages`),
        {
          method: "POST",
          headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify(payload),
        },
      );
      assert(retryRes.status === 202, `Retry POST /messages returned HTTP ${retryRes.status}`);
      const retryBody = SendMessageResponseSchema.parse(await retryRes.json());
      assert(
        retryBody.message_id === firstBody.message_id &&
          retryBody.disposition === firstBody.disposition,
        `Idempotent retry returned different result: ${JSON.stringify(retryBody)} vs ${JSON.stringify(firstBody)}`,
      );

      // Same key + different payload on same route -> 409 invalid_request
      const conflictRes = await fetch(
        ctx.apiUrl(`/sessions/${encodeURIComponent(ctx.sessionId)}/messages`),
        {
          method: "POST",
          headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({ idempotency_key: key, text: `${cmdText} mutated` }),
        },
      );
      await assertProblem(
        conflictRes,
        409,
        "invalid_request",
        "POST /messages idempotency payload mismatch",
      );

      // Same key on a different route (POST /stop) -> succeeds (proves route scoping)
      if (ctx.info?.capabilities.stop) {
        const diffRouteRes = await fetch(
          ctx.apiUrl(`/sessions/${encodeURIComponent(ctx.sessionId)}/stop`),
          {
            method: "POST",
            headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
            body: JSON.stringify({ idempotency_key: key }),
          },
        );
        assert(
          diffRouteRes.status === 200,
          `Reusing idempotency_key on different route failed: HTTP ${diffRouteRes.status}`,
        );
      }

      return `Verified retry dedup (${firstBody.message_id}), 409 conflict, and route scoping`;
    },
  );
}
