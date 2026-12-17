import { attachmentMimeToArtifactKind, isAcceptedAttachmentType } from "../../schemas/artifacts";
import {
  ArtifactCreatedEventSchema,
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

  // Attachment round-trip echo (`artifact.created` + `artifact` part on user `message.created` + `GET /artifacts/:id`)
  await ctx.recordCheck(
    "messages.attachments_echo",
    "Sent attachments are stored as artifacts, echoed as artifact parts on user message.created, and fetchable via GET /artifacts/:id",
    async () => {
      if (!ctx.info?.capabilities.artifacts) {
        throw new CheckSkipError("Backend does not advertise artifacts capability");
      }

      const acceptedTypes = ctx.info.accepted_attachment_types;
      const tinyPng = Uint8Array.from([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
        0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f,
        0x15, 0xc4, 0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00,
        0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49,
        0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
      ]);
      const candidates = [
        { name: "probe.png", mimeType: "image/png", bytes: tinyPng },
        {
          name: "probe.txt",
          mimeType: "text/plain",
          bytes: new TextEncoder().encode("conformance attachment probe"),
        },
        {
          name: "probe.pdf",
          mimeType: "application/pdf",
          bytes: new TextEncoder().encode("%PDF-1.4\n%%EOF\n"),
        },
      ];
      const chosen = candidates.find((c) => isAcceptedAttachmentType(c.mimeType, acceptedTypes));
      if (chosen === undefined) {
        throw new CheckSkipError(
          `No conformance attachment probe matches accepted_attachment_types (${JSON.stringify(acceptedTypes)})`,
        );
      }

      const stream = await openCollectedStream(
        ctx.apiUrl(`/sessions/${encodeURIComponent(ctx.sessionId)}/events`),
        ctx.bearerHeaders(),
        ctx.timeoutMs,
      );
      try {
        await stream.waitFor(
          (f) => f.event === "replay.complete",
          "attachments echo replay.complete",
        );
        const startCount = stream.frames.length;

        const res = await fetch(
          ctx.apiUrl(`/sessions/${encodeURIComponent(ctx.sessionId)}/messages`),
          {
            method: "POST",
            headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
            body: JSON.stringify({
              idempotency_key: generateUuidV7(),
              attachments: [
                {
                  name: chosen.name,
                  mime_type: chosen.mimeType,
                  data: Buffer.from(chosen.bytes).toString("base64"),
                },
              ],
            }),
          },
        );
        assert(res.status === 202, `Attachment POST /messages returned HTTP ${res.status}`);
        const sendBody = SendMessageResponseSchema.parse(await res.json());

        const msgFrame = await stream.waitFor((f) => {
          if (stream.frames.indexOf(f) < startCount || f.event !== "message.created") {
            return false;
          }
          const parsed = MessageCreatedEventSchema.safeParse(parseFrameJson(f));
          return parsed.success && parsed.data.message_id === sendBody.message_id;
        }, "echoed user message.created with attachment artifact part");
        const echoed = MessageCreatedEventSchema.parse(parseFrameJson(msgFrame));
        const artifactParts = echoed.parts.filter(
          (p): p is { type: "artifact"; artifact_id: string } =>
            p.type === "artifact" && typeof p.artifact_id === "string",
        );
        const firstArtifactPart = artifactParts[0];
        assert(
          artifactParts.length === 1 && firstArtifactPart !== undefined,
          `Expected 1 artifact part on echoed user message, got ${artifactParts.length}`,
        );
        const artifactId = firstArtifactPart.artifact_id;

        const artFrame = await stream.waitFor((f) => {
          if (stream.frames.indexOf(f) < startCount || f.event !== "artifact.created") {
            return false;
          }
          const parsed = ArtifactCreatedEventSchema.safeParse(parseFrameJson(f));
          return parsed.success && parsed.data.artifact_id === artifactId;
        }, "attachment artifact.created");
        const createdArt = ArtifactCreatedEventSchema.parse(parseFrameJson(artFrame));
        assert(
          createdArt.title === chosen.name,
          `Expected artifact title="${chosen.name}", got "${createdArt.title}"`,
        );
        const expectedKind = attachmentMimeToArtifactKind(chosen.mimeType);
        assert(
          createdArt.kind === expectedKind,
          `Expected artifact kind="${expectedKind}", got "${createdArt.kind}"`,
        );
        assert(
          createdArt.byte_size === chosen.bytes.byteLength,
          `Expected artifact byte_size=${chosen.bytes.byteLength}, got ${createdArt.byte_size}`,
        );

        const bodyRes = await fetch(ctx.apiUrl(`/artifacts/${encodeURIComponent(artifactId)}`), {
          headers: ctx.bearerHeaders(),
        });
        assert(
          bodyRes.status === 200,
          `GET /artifacts/${artifactId} returned HTTP ${bodyRes.status}`,
        );
        const fetchedBytes = new Uint8Array(await bodyRes.arrayBuffer());
        assert(
          fetchedBytes.byteLength === chosen.bytes.byteLength &&
            fetchedBytes.every((b, idx) => b === chosen.bytes[idx]),
          "Fetched attachment artifact bytes did not match uploaded bytes",
        );

        if (sendBody.disposition === "started") {
          await stream.waitFor((f) => {
            if (stream.frames.indexOf(f) < startCount || f.event !== "run.finished") {
              return false;
            }
            return RunFinishedEventSchema.safeParse(parseFrameJson(f)).success;
          }, "attachment echo run.finished");
        }

        return `Verified attachment "${chosen.name}" -> artifact ${artifactId} (${createdArt.kind}, ${createdArt.byte_size} B)`;
      } finally {
        stream.close();
      }
    },
  );

  // Attachment type refusal (`415 unsupported_media_type`) when `accepted_attachment_types` restricts types
  await ctx.recordCheck(
    "messages.attachments_type_refusal",
    "Unaccepted attachment MIME types are rejected with 415 unsupported_media_type",
    async () => {
      const acceptedTypes = ctx.info?.accepted_attachment_types;
      if (acceptedTypes === undefined) {
        throw new CheckSkipError(
          "Backend accepts all attachment MIME types (accepted_attachment_types omitted)",
        );
      }

      const disallowedCandidates = [
        "application/x-unharness-unsupported-test",
        "application/octet-stream",
        "video/x-msvideo",
        "audio/midi",
      ];
      const disallowedMime = disallowedCandidates.find(
        (mime) => !isAcceptedAttachmentType(mime, acceptedTypes),
      );
      if (disallowedMime === undefined) {
        throw new CheckSkipError(
          `accepted_attachment_types (${JSON.stringify(acceptedTypes)}) accepts all probe MIME types`,
        );
      }

      const res = await fetch(
        ctx.apiUrl(`/sessions/${encodeURIComponent(ctx.sessionId)}/messages`),
        {
          method: "POST",
          headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({
            idempotency_key: generateUuidV7(),
            attachments: [
              {
                name: "rejected.bin",
                mime_type: disallowedMime,
                data: Buffer.from("unsupported-type-probe").toString("base64"),
              },
            ],
          }),
        },
      );
      await assertProblem(
        res,
        415,
        "unsupported_media_type",
        `POST /messages with unaccepted MIME type "${disallowedMime}"`,
      );
      return `Verified 415 unsupported_media_type for "${disallowedMime}"`;
    },
  );

  // Attachment size refusal (`413 payload_too_large`) when exceeding `max_attachment_bytes`
  await ctx.recordCheck(
    "messages.attachments_size_refusal",
    "Attachments exceeding max_attachment_bytes are rejected with 413 payload_too_large",
    async () => {
      const maxBytes = ctx.info?.max_attachment_bytes;
      if (maxBytes === undefined) {
        throw new CheckSkipError("Backend does not advertise max_attachment_bytes in GET /info");
      }
      const MAX_TEST_PROBE_BYTES = 32 * 1024 * 1024;
      if (maxBytes > MAX_TEST_PROBE_BYTES) {
        throw new CheckSkipError(
          `max_attachment_bytes (${maxBytes}) exceeds conformance probe cap (${MAX_TEST_PROBE_BYTES})`,
        );
      }

      const acceptedTypes = ctx.info?.accepted_attachment_types;
      const probeMime =
        ["text/plain", "image/png", "application/pdf", "application/octet-stream"].find((mime) =>
          isAcceptedAttachmentType(mime, acceptedTypes),
        ) ?? "application/octet-stream";

      const oversizedData = Buffer.alloc(maxBytes + 1, 0x41).toString("base64");
      const res = await fetch(
        ctx.apiUrl(`/sessions/${encodeURIComponent(ctx.sessionId)}/messages`),
        {
          method: "POST",
          headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({
            idempotency_key: generateUuidV7(),
            attachments: [
              {
                name: "oversized.dat",
                mime_type: probeMime,
                data: oversizedData,
              },
            ],
          }),
        },
      );
      await assertProblem(
        res,
        413,
        "payload_too_large",
        `POST /messages with attachment exceeding max_attachment_bytes (${maxBytes})`,
      );
      return `Verified 413 payload_too_large for ${maxBytes + 1}-byte attachment`;
    },
  );
}
