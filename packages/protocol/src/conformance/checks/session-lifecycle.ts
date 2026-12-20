import {
  HistoryResponseSchema,
  MessageCreatedEventSchema,
  SessionDeletedEventSchema,
} from "../../schemas/events";
import {
  ArchiveSessionResponseSchema,
  CreateSessionResponseSchema,
  ListSessionsResponseSchema,
  SessionSummarySchema,
  UpdateSessionResponseSchema,
} from "../../schemas/sessions";
import {
  assert,
  assertProblem,
  CheckSkipError,
  type ConformanceContext,
  generateUuidV7,
  openCollectedStream,
  parseFrameJson,
} from "../context";

export async function runSessionLifecycleChecks(ctx: ConformanceContext): Promise<void> {
  let createdSessionId: string | null = null;

  // 1. create_session
  await ctx.recordCheck(
    "sessions.create_session",
    "POST /sessions enforces send scope, idempotency, option validation, and broadcasts session.updated",
    async () => {
      const cap = ctx.info?.capabilities.create_session;
      if (!cap) {
        throw new CheckSkipError("Backend does not advertise create_session capability");
      }

      // Unauthenticated -> 401
      const unauthRes = await fetch(ctx.apiUrl("/sessions"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idempotency_key: generateUuidV7(), title: "Unauth" }),
      });
      await assertProblem(unauthRes, 401, "unauthorized", "unauthenticated POST /sessions");

      // Read-only scope -> 403
      if (ctx.readOnlyToken !== null) {
        const readOnlyRes = await fetch(ctx.apiUrl("/sessions"), {
          method: "POST",
          headers: {
            Authorization: `Bearer ${ctx.readOnlyToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ idempotency_key: generateUuidV7(), title: "Read Only" }),
        });
        await assertProblem(readOnlyRes, 403, "forbidden", "read-only POST /sessions");
      }

      // Validation of creation options
      const invalidAgentRes = await fetch(ctx.apiUrl("/sessions"), {
        method: "POST",
        headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          idempotency_key: generateUuidV7(),
          agent_id: "conformance_unknown_agent_9999",
        }),
      });
      await assertProblem(
        invalidAgentRes,
        400,
        "invalid_request",
        "POST /sessions invalid agent_id",
      );

      const invalidContextRes = await fetch(ctx.apiUrl("/sessions"), {
        method: "POST",
        headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          idempotency_key: generateUuidV7(),
          context_id: "conformance_unknown_context_9999",
        }),
      });
      await assertProblem(
        invalidContextRes,
        400,
        "invalid_request",
        "POST /sessions invalid context_id",
      );

      const invalidOptRes = await fetch(ctx.apiUrl("/sessions"), {
        method: "POST",
        headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          idempotency_key: generateUuidV7(),
          options: { conformance_unknown_option_9999: "bad" },
        }),
      });
      await assertProblem(invalidOptRes, 400, "invalid_request", "POST /sessions invalid options");

      const capObj = typeof cap === "object" ? cap : null;
      if (capObj?.allow_initial_message !== true) {
        const invalidInitialRes = await fetch(ctx.apiUrl("/sessions"), {
          method: "POST",
          headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({
            idempotency_key: generateUuidV7(),
            initial_message: "Should fail when allow_initial_message is false",
          }),
        });
        await assertProblem(
          invalidInitialRes,
          400,
          "invalid_request",
          "POST /sessions disallowed initial_message",
        );
      }
      if (capObj?.handoff !== true) {
        const invalidHandoffRes = await fetch(ctx.apiUrl("/sessions"), {
          method: "POST",
          headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({
            idempotency_key: generateUuidV7(),
            handoff: {
              version: 1,
              source_backend_id: "conformance-source",
              source_session_id: "sess_source",
              title: "Disallowed Handoff",
              goal: "Verify capability gating",
              summary: "Should fail when create_session.handoff is not true",
              constraints: [],
              files: [],
              anchors: [],
              open_questions: [],
            },
          }),
        });
        await assertProblem(
          invalidHandoffRes,
          400,
          "invalid_request",
          "POST /sessions disallowed handoff",
        );
      }

      // Open backend stream to verify live session.updated broadcast
      const backendStream = await openCollectedStream(
        ctx.apiUrl("/events"),
        ctx.bearerHeaders(),
        ctx.timeoutMs,
      );
      try {
        await backendStream.waitFor(
          (f) => f.event === "sessions.snapshot",
          "create_session backend sessions.snapshot",
        );
        const startCount = backendStream.frames.length;

        const idempotencyKey = generateUuidV7();
        const createPayload: Record<string, unknown> = {
          idempotency_key: idempotencyKey,
          title: "Conformance Lifecycle Session",
        };
        if (capObj?.agents?.[0] !== undefined) {
          createPayload.agent_id = capObj.agents[0].id;
        }
        if (capObj?.contexts?.[0] !== undefined) {
          createPayload.context_id = capObj.contexts[0].id;
        }

        const createRes = await fetch(ctx.apiUrl("/sessions"), {
          method: "POST",
          headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify(createPayload),
        });
        assert(createRes.status === 201, `POST /sessions returned HTTP ${createRes.status}`);
        const created = CreateSessionResponseSchema.parse(await createRes.json());
        createdSessionId = created.session.id;

        await backendStream.waitFor((f) => {
          if (backendStream.frames.indexOf(f) < startCount || f.event !== "session.updated") {
            return false;
          }
          const parsed = SessionSummarySchema.safeParse(parseFrameJson(f));
          return parsed.success && parsed.data.id === createdSessionId;
        }, "create_session backend session.updated");

        // Idempotent retry with identical key + payload returns original session
        const retryRes = await fetch(ctx.apiUrl("/sessions"), {
          method: "POST",
          headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify(createPayload),
        });
        assert(
          retryRes.status === 201,
          `Idempotent POST /sessions returned HTTP ${retryRes.status}`,
        );
        const retried = CreateSessionResponseSchema.parse(await retryRes.json());
        assert(
          retried.session.id === createdSessionId,
          `Idempotent POST /sessions returned different session id (${retried.session.id} vs ${createdSessionId})`,
        );

        // Conflicting retry with same key + different payload -> 409 invalid_request
        const conflictRes = await fetch(ctx.apiUrl("/sessions"), {
          method: "POST",
          headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({
            ...createPayload,
            title: "Conflicting Payload Title",
          }),
        });
        await assertProblem(
          conflictRes,
          409,
          "invalid_request",
          "POST /sessions idempotency key conflict",
        );

        return `Created ${createdSessionId} with idempotent retry, conflict check, and option validation`;
      } finally {
        backendStream.close();
      }
    },
  );

  // 2. rename_session
  await ctx.recordCheck(
    "sessions.rename_session",
    "PATCH /sessions/:id enforces send scope, validates title, and broadcasts non-durable session.updated on both streams",
    async () => {
      if (ctx.info?.capabilities.rename_session !== true) {
        throw new CheckSkipError("Backend does not advertise rename_session capability");
      }

      const targetSessionId = createdSessionId ?? ctx.sessionId;
      const encoded = encodeURIComponent(targetSessionId);

      // Unauthenticated -> 401
      const unauthRes = await fetch(ctx.apiUrl(`/sessions/${encoded}`), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "Unauth Rename" }),
      });
      await assertProblem(unauthRes, 401, "unauthorized", "unauthenticated PATCH /sessions/:id");

      // Read-only scope -> 403
      if (ctx.readOnlyToken !== null) {
        const readOnlyRes = await fetch(ctx.apiUrl(`/sessions/${encoded}`), {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${ctx.readOnlyToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ title: "Read Only Rename" }),
        });
        await assertProblem(readOnlyRes, 403, "forbidden", "read-only PATCH /sessions/:id");
      }

      // Unknown session -> 404
      const missingRes = await fetch(ctx.apiUrl("/sessions/sess_conformance_unknown_9999"), {
        method: "PATCH",
        headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ title: "Missing Session" }),
      });
      await assertProblem(missingRes, 404, "not_found", "PATCH unknown session");

      // Invalid empty title -> 400
      const emptyTitleRes = await fetch(ctx.apiUrl(`/sessions/${encoded}`), {
        method: "PATCH",
        headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ title: "   " }),
      });
      await assertProblem(emptyTitleRes, 400, "invalid_request", "PATCH empty title");

      const listBeforeRes = await fetch(ctx.apiUrl("/sessions"), { headers: ctx.bearerHeaders() });
      const listBefore = ListSessionsResponseSchema.parse(await listBeforeRes.json());
      const beforeSummary = listBefore.sessions.find((s) => s.id === targetSessionId);
      assert(beforeSummary !== undefined, `Target session "${targetSessionId}" missing from index`);
      const originalTitle = beforeSummary.title;
      const beforeLastSeq = beforeSummary.last_seq;

      const backendStream = await openCollectedStream(
        ctx.apiUrl("/events"),
        ctx.bearerHeaders(),
        ctx.timeoutMs,
      );
      const sessionStream = await openCollectedStream(
        ctx.apiUrl(`/sessions/${encoded}/events`),
        ctx.bearerHeaders(),
        ctx.timeoutMs,
      );

      try {
        await backendStream.waitFor(
          (f) => f.event === "sessions.snapshot",
          "rename backend sessions.snapshot",
        );
        await sessionStream.waitFor(
          (f) => f.event === "replay.complete",
          "rename session replay.complete",
        );
        const backendStart = backendStream.frames.length;
        const sessionStart = sessionStream.frames.length;

        const newTitle = "Conformance Renamed Session";
        const renameRes = await fetch(ctx.apiUrl(`/sessions/${encoded}`), {
          method: "PATCH",
          headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({ title: newTitle }),
        });
        assert(renameRes.status === 200, `PATCH /sessions/:id returned HTTP ${renameRes.status}`);
        const renamed = UpdateSessionResponseSchema.parse(await renameRes.json());
        assert(renamed.session.title === newTitle, "PATCH response did not reflect new title");
        assert(
          renamed.session.last_seq === beforeLastSeq,
          `PATCH /sessions/:id must not allocate a durable seq (before=${beforeLastSeq}, after=${renamed.session.last_seq})`,
        );

        await backendStream.waitFor((f) => {
          if (backendStream.frames.indexOf(f) < backendStart || f.event !== "session.updated") {
            return false;
          }
          const parsed = SessionSummarySchema.safeParse(parseFrameJson(f));
          return (
            parsed.success && parsed.data.id === targetSessionId && parsed.data.title === newTitle
          );
        }, "rename backend session.updated");

        const sessionUpdateFrame = await sessionStream.waitFor((f) => {
          if (sessionStream.frames.indexOf(f) < sessionStart || f.event !== "session.updated") {
            return false;
          }
          const parsed = SessionSummarySchema.safeParse(parseFrameJson(f));
          return (
            parsed.success && parsed.data.id === targetSessionId && parsed.data.title === newTitle
          );
        }, "rename session stream session.updated");
        assert(
          sessionUpdateFrame.id === undefined,
          "session.updated from rename must be non-durable (no SSE id)",
        );

        // Reset custom title with {"title": null} -> restores derived/default title with custom_title !== true
        const resetBackendStart = backendStream.frames.length;
        const resetSessionStart = sessionStream.frames.length;
        const resetRes = await fetch(ctx.apiUrl(`/sessions/${encoded}`), {
          method: "PATCH",
          headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({ title: null }),
        });
        assert(
          resetRes.status === 200,
          `PATCH /sessions/:id {title:null} returned HTTP ${resetRes.status}`,
        );
        const reset = UpdateSessionResponseSchema.parse(await resetRes.json());
        assert(
          reset.session.title.trim().length > 0,
          "PATCH {title:null} must return a non-empty restored title",
        );
        assert(reset.session.custom_title !== true, "PATCH {title:null} must clear custom_title");
        assert(
          reset.session.last_seq === beforeLastSeq,
          `PATCH /sessions/:id {title:null} must not allocate a durable seq (before=${beforeLastSeq}, after=${reset.session.last_seq})`,
        );

        await backendStream.waitFor((f) => {
          if (
            backendStream.frames.indexOf(f) < resetBackendStart ||
            f.event !== "session.updated"
          ) {
            return false;
          }
          const parsed = SessionSummarySchema.safeParse(parseFrameJson(f));
          return (
            parsed.success &&
            parsed.data.id === targetSessionId &&
            parsed.data.title === reset.session.title &&
            parsed.data.custom_title !== true
          );
        }, "reset title backend session.updated");

        const resetUpdateFrame = await sessionStream.waitFor((f) => {
          if (
            sessionStream.frames.indexOf(f) < resetSessionStart ||
            f.event !== "session.updated"
          ) {
            return false;
          }
          const parsed = SessionSummarySchema.safeParse(parseFrameJson(f));
          return (
            parsed.success &&
            parsed.data.id === targetSessionId &&
            parsed.data.title === reset.session.title &&
            parsed.data.custom_title !== true
          );
        }, "reset title session stream session.updated");
        assert(
          resetUpdateFrame.id === undefined,
          "session.updated from title reset must be non-durable (no SSE id)",
        );

        // Restore original title if we renamed a pre-existing session with a custom title
        if (createdSessionId === null && beforeSummary.custom_title === true) {
          await fetch(ctx.apiUrl(`/sessions/${encoded}`), {
            method: "PATCH",
            headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
            body: JSON.stringify({ title: originalTitle }),
          });
        }

        return `Renamed and reset ${targetSessionId} with non-durable session.updated on both streams`;
      } finally {
        backendStream.close();
        sessionStream.close();
      }
    },
  );

  // 3. archive_session
  await ctx.recordCheck(
    "sessions.archive_session",
    "POST /sessions/:id/archive & /restore enforce scopes, durable-session protection, stream/history readability, message rejection, unread=0, and restore",
    async () => {
      if (ctx.info?.capabilities.archive_session !== true) {
        throw new CheckSkipError("Backend does not advertise archive_session capability");
      }

      const listRes = await fetch(ctx.apiUrl("/sessions"), { headers: ctx.bearerHeaders() });
      const list = ListSessionsResponseSchema.parse(await listRes.json());
      const durableSessions = list.sessions.filter((s) => s.durable === true);
      const nonDurableSession =
        (createdSessionId !== null
          ? list.sessions.find((s) => s.id === createdSessionId && s.durable !== true)
          : undefined) ?? list.sessions.find((s) => s.durable !== true);

      // Durable sessions MUST reject archiving with 409 invalid_request
      for (const durableSession of durableSessions) {
        const archiveDurableRes = await fetch(
          ctx.apiUrl(`/sessions/${encodeURIComponent(durableSession.id)}/archive`),
          {
            method: "POST",
            headers: ctx.bearerHeaders(),
          },
        );
        await assertProblem(
          archiveDurableRes,
          409,
          "invalid_request",
          `archive durable session "${durableSession.id}" rejected`,
        );
      }

      assert(
        nonDurableSession !== undefined,
        "No non-durable session available to test archive/restore",
      );
      const targetId = nonDurableSession.id;
      const encoded = encodeURIComponent(targetId);

      // Unauthenticated -> 401
      const unauthArchive = await fetch(ctx.apiUrl(`/sessions/${encoded}/archive`), {
        method: "POST",
      });
      await assertProblem(unauthArchive, 401, "unauthorized", "unauthenticated POST /archive");

      // Read-only scope -> 403
      if (ctx.readOnlyToken !== null) {
        const readOnlyArchive = await fetch(ctx.apiUrl(`/sessions/${encoded}/archive`), {
          method: "POST",
          headers: { Authorization: `Bearer ${ctx.readOnlyToken}` },
        });
        await assertProblem(readOnlyArchive, 403, "forbidden", "read-only POST /archive");
      }

      // Unknown session -> 404
      const missingArchive = await fetch(
        ctx.apiUrl("/sessions/sess_conformance_unknown_9999/archive"),
        {
          method: "POST",
          headers: ctx.bearerHeaders(),
        },
      );
      await assertProblem(missingArchive, 404, "not_found", "archive unknown session");

      const backendStream = await openCollectedStream(
        ctx.apiUrl("/events"),
        ctx.bearerHeaders(),
        ctx.timeoutMs,
      );
      const sessionStream = await openCollectedStream(
        ctx.apiUrl(`/sessions/${encoded}/events`),
        ctx.bearerHeaders(),
        ctx.timeoutMs,
      );

      try {
        await backendStream.waitFor(
          (f) => f.event === "sessions.snapshot",
          "archive backend sessions.snapshot",
        );
        await sessionStream.waitFor(
          (f) => f.event === "replay.complete",
          "archive session replay.complete",
        );
        const backendStart = backendStream.frames.length;
        const sessionStart = sessionStream.frames.length;

        // Archive -> 200, archived: true, archived_at set, unread_count: 0, attention cleared
        const archiveRes = await fetch(ctx.apiUrl(`/sessions/${encoded}/archive`), {
          method: "POST",
          headers: ctx.bearerHeaders(),
        });
        assert(archiveRes.status === 200, `POST /archive returned HTTP ${archiveRes.status}`);
        const archived = ArchiveSessionResponseSchema.parse(await archiveRes.json());
        assert(archived.session.archived === true, "Archived session must set archived: true");
        assert(
          typeof archived.session.archived_at === "string" &&
            archived.session.archived_at.length > 0,
          "Archived session must set archived_at",
        );
        assert(
          archived.session.unread_count === 0,
          `Archived session unread_count must be 0, got ${archived.session.unread_count}`,
        );
        assert(
          archived.session.pending_approvals === 0 && archived.session.open_questions === 0,
          "Archived session must withdraw all pending attention",
        );

        await backendStream.waitFor((f) => {
          if (backendStream.frames.indexOf(f) < backendStart || f.event !== "session.updated") {
            return false;
          }
          const parsed = SessionSummarySchema.safeParse(parseFrameJson(f));
          return parsed.success && parsed.data.id === targetId && parsed.data.archived === true;
        }, "archive backend session.updated");

        await sessionStream.waitFor((f) => {
          if (sessionStream.frames.indexOf(f) < sessionStart || f.event !== "session.updated") {
            return false;
          }
          const parsed = SessionSummarySchema.safeParse(parseFrameJson(f));
          return parsed.success && parsed.data.id === targetId && parsed.data.archived === true;
        }, "archive session stream session.updated");

        // Idempotent repeat archive -> 200
        const repeatArchive = await fetch(ctx.apiUrl(`/sessions/${encoded}/archive`), {
          method: "POST",
          headers: ctx.bearerHeaders(),
        });
        assert(
          repeatArchive.status === 200,
          `Repeat POST /archive returned HTTP ${repeatArchive.status}`,
        );

        // Archived session remains readable via GET /sessions, GET /history, and GET /events
        const historyRes = await fetch(ctx.apiUrl(`/sessions/${encoded}/history?limit=10`), {
          headers: ctx.bearerHeaders(),
        });
        assert(
          historyRes.status === 200,
          `Archived GET /history returned HTTP ${historyRes.status}`,
        );
        HistoryResponseSchema.parse(await historyRes.json());

        // Sending messages to archived session -> 409 invalid_request
        const sendArchivedRes = await fetch(ctx.apiUrl(`/sessions/${encoded}/messages`), {
          method: "POST",
          headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({
            idempotency_key: generateUuidV7(),
            text: "Should fail while archived",
          }),
        });
        await assertProblem(
          sendArchivedRes,
          409,
          "invalid_request",
          "POST /messages rejected while archived",
        );

        // Restore -> 200, clears archived, broadcasts session.updated
        const restoreStart = backendStream.frames.length;
        const restoreRes = await fetch(ctx.apiUrl(`/sessions/${encoded}/restore`), {
          method: "POST",
          headers: ctx.bearerHeaders(),
        });
        assert(restoreRes.status === 200, `POST /restore returned HTTP ${restoreRes.status}`);
        const restored = ArchiveSessionResponseSchema.parse(await restoreRes.json());
        assert(restored.session.archived !== true, "Restored session must clear archived");
        assert(
          restored.session.archived_at === undefined,
          "Restored session must clear archived_at",
        );

        await backendStream.waitFor((f) => {
          if (backendStream.frames.indexOf(f) < restoreStart || f.event !== "session.updated") {
            return false;
          }
          const parsed = SessionSummarySchema.safeParse(parseFrameJson(f));
          return parsed.success && parsed.data.id === targetId && parsed.data.archived !== true;
        }, "restore backend session.updated");

        // Idempotent repeat restore -> 200
        const repeatRestore = await fetch(ctx.apiUrl(`/sessions/${encoded}/restore`), {
          method: "POST",
          headers: ctx.bearerHeaders(),
        });
        assert(
          repeatRestore.status === 200,
          `Repeat POST /restore returned HTTP ${repeatRestore.status}`,
        );

        return `Archived and restored ${targetId} with durable protection, stream readability, and message gating`;
      } finally {
        backendStream.close();
        sessionStream.close();
      }
    },
  );

  // 4. delete_session
  await ctx.recordCheck(
    "sessions.delete_session",
    "DELETE /sessions/:id enforces read+send scopes, protects durable sessions, broadcasts session.deleted, and removes history",
    async () => {
      if (ctx.info?.capabilities.delete_session !== true) {
        throw new CheckSkipError("Backend does not advertise delete_session capability");
      }

      const listRes = await fetch(ctx.apiUrl("/sessions"), { headers: ctx.bearerHeaders() });
      assert(listRes.status === 200, `GET /sessions returned HTTP ${listRes.status}`);
      const list = ListSessionsResponseSchema.parse(await listRes.json());
      const durableSessions = list.sessions.filter((s) => s.durable === true);

      // Durable sessions MUST NOT be deleted -> 409 invalid_request
      for (const durableSession of durableSessions) {
        const deleteDurableRes = await fetch(
          ctx.apiUrl(`/sessions/${encodeURIComponent(durableSession.id)}`),
          {
            method: "DELETE",
            headers: ctx.bearerHeaders(),
          },
        );
        await assertProblem(
          deleteDurableRes,
          409,
          "invalid_request",
          `delete durable session "${durableSession.id}" rejected`,
        );
      }

      // Create a fresh throwaway session if possible; otherwise reuse createdSessionId
      let targetId = createdSessionId;
      if (targetId === null && ctx.info?.capabilities.create_session) {
        const createRes = await fetch(ctx.apiUrl("/sessions"), {
          method: "POST",
          headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({
            idempotency_key: generateUuidV7(),
            title: "Conformance Delete Target",
          }),
        });
        assert(createRes.status === 201, `POST /sessions returned HTTP ${createRes.status}`);
        targetId = CreateSessionResponseSchema.parse(await createRes.json()).session.id;
      }
      if (targetId === null) {
        throw new CheckSkipError("No disposable non-durable session available to delete");
      }
      const encoded = encodeURIComponent(targetId);

      // Unauthenticated -> 401
      const unauthDelete = await fetch(ctx.apiUrl(`/sessions/${encoded}`), {
        method: "DELETE",
      });
      await assertProblem(
        unauthDelete,
        401,
        "unauthorized",
        "unauthenticated DELETE /sessions/:id",
      );

      // Read-only scope -> 403
      if (ctx.readOnlyToken !== null) {
        const readOnlyDelete = await fetch(ctx.apiUrl(`/sessions/${encoded}`), {
          method: "DELETE",
          headers: { Authorization: `Bearer ${ctx.readOnlyToken}` },
        });
        await assertProblem(readOnlyDelete, 403, "forbidden", "read-only DELETE /sessions/:id");
      }

      // Unknown session -> 404
      const missingDelete = await fetch(ctx.apiUrl("/sessions/sess_conformance_unknown_9999"), {
        method: "DELETE",
        headers: ctx.bearerHeaders(),
      });
      await assertProblem(missingDelete, 404, "not_found", "delete unknown session");

      const backendStream = await openCollectedStream(
        ctx.apiUrl("/events"),
        ctx.bearerHeaders(),
        ctx.timeoutMs,
      );
      try {
        await backendStream.waitFor(
          (f) => f.event === "sessions.snapshot",
          "delete backend sessions.snapshot",
        );
        const startCount = backendStream.frames.length;

        const deleteRes = await fetch(ctx.apiUrl(`/sessions/${encoded}`), {
          method: "DELETE",
          headers: ctx.bearerHeaders(),
        });
        assert(deleteRes.status === 204, `DELETE /sessions/:id returned HTTP ${deleteRes.status}`);

        await backendStream.waitFor((f) => {
          if (backendStream.frames.indexOf(f) < startCount || f.event !== "session.deleted") {
            return false;
          }
          const parsed = SessionDeletedEventSchema.safeParse(parseFrameJson(f));
          return parsed.success && parsed.data.session_id === targetId;
        }, "delete backend session.deleted");

        // Session is gone from GET /sessions and GET /history -> 404
        const afterListRes = await fetch(ctx.apiUrl("/sessions"), {
          headers: ctx.bearerHeaders(),
        });
        assert(afterListRes.status === 200, `GET /sessions returned HTTP ${afterListRes.status}`);
        const afterList = ListSessionsResponseSchema.parse(await afterListRes.json());
        assert(
          !afterList.sessions.some((s) => s.id === targetId),
          `Deleted session ${targetId} still present in GET /sessions`,
        );

        const afterHistoryRes = await fetch(ctx.apiUrl(`/sessions/${encoded}/history?limit=5`), {
          headers: ctx.bearerHeaders(),
        });
        await assertProblem(afterHistoryRes, 404, "not_found", "history of deleted session");

        return `Deleted ${targetId} with durable protection, session.deleted broadcast, and 404 post-delete`;
      } finally {
        backendStream.close();
      }
    },
  );

  // 5. create_session.handoff (positive path)
  await ctx.recordCheck(
    "sessions.handoff",
    "POST /sessions with handoff validates payload, creates a session seeded from the handoff, broadcasts session.updated, and is idempotent",
    async () => {
      const cap = ctx.info?.capabilities.create_session;
      const capObj = typeof cap === "object" && cap !== null ? cap : null;
      if (capObj?.handoff !== true) {
        throw new CheckSkipError("Backend does not advertise create_session.handoff capability");
      }

      const handoff = {
        version: 1 as const,
        source_backend_id: "conformance-source-backend",
        source_session_id: "sess_conformance_handoff_source",
        title: "Conformance Handoff Session",
        goal: "Verify seeded session creation from a portable handoff payload",
        summary: "Conformance handoff summary for receiving backend.",
        constraints: ["Preserve deterministic behavior"],
        files: [{ path: "src/conformance-handoff.ts", note: "Target module" }],
        anchors: [{ entry_id: 7, preview: "Prior decision anchor" }],
        git: { repo: "acme/conformance", branch: "main", base_sha: "abc1234" },
        open_questions: ["Is the seeded transcript populated?"],
      };

      // Invalid handoff payload (unsupported version) -> 400 invalid_request
      const invalidRes = await fetch(ctx.apiUrl("/sessions"), {
        method: "POST",
        headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          idempotency_key: generateUuidV7(),
          handoff: { ...handoff, version: 2 },
        }),
      });
      await assertProblem(
        invalidRes,
        400,
        "invalid_request",
        "POST /sessions invalid handoff payload",
      );

      const backendStream = await openCollectedStream(
        ctx.apiUrl("/events"),
        ctx.bearerHeaders(),
        ctx.timeoutMs,
      );
      let handoffSessionId: string | null = null;
      try {
        await backendStream.waitFor(
          (f) => f.event === "sessions.snapshot",
          "handoff backend sessions.snapshot",
        );
        const startCount = backendStream.frames.length;

        const createPayload: Record<string, unknown> = {
          idempotency_key: generateUuidV7(),
          handoff,
        };
        if (capObj.agents?.[0] !== undefined) {
          createPayload.agent_id = capObj.agents[0].id;
        }
        if (capObj.contexts?.[0] !== undefined) {
          createPayload.context_id = capObj.contexts[0].id;
        }

        const createRes = await fetch(ctx.apiUrl("/sessions"), {
          method: "POST",
          headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify(createPayload),
        });
        assert(
          createRes.status === 201,
          `POST /sessions (handoff) returned HTTP ${createRes.status}`,
        );
        const created = CreateSessionResponseSchema.parse(await createRes.json());
        handoffSessionId = created.session.id;
        assert(
          created.session.title === handoff.title,
          `Handoff session title "${created.session.title}" did not match handoff.title "${handoff.title}"`,
        );

        await backendStream.waitFor((f) => {
          if (backendStream.frames.indexOf(f) < startCount || f.event !== "session.updated") {
            return false;
          }
          const parsed = SessionSummarySchema.safeParse(parseFrameJson(f));
          return parsed.success && parsed.data.id === handoffSessionId;
        }, "handoff backend session.updated");

        // Verify the created session transcript is seeded from the handoff payload
        const encoded = encodeURIComponent(handoffSessionId);
        const historyRes = await fetch(ctx.apiUrl(`/sessions/${encoded}/history?limit=20`), {
          headers: ctx.bearerHeaders(),
        });
        assert(
          historyRes.status === 200,
          `GET /sessions/:id/history for handoff session returned HTTP ${historyRes.status}`,
        );
        const history = HistoryResponseSchema.parse(await historyRes.json());
        const seededMessage = history.events.find((ev) => {
          if (ev.event !== "message.created") return false;
          const parsed = MessageCreatedEventSchema.safeParse(ev.data);
          if (!parsed.success) return false;
          const text = parsed.data.parts
            .filter((part): part is { type: "text"; text: string } => part.type === "text")
            .map((part) => part.text)
            .join("\n");
          return (
            text.includes(handoff.goal) &&
            text.includes(handoff.source_session_id) &&
            text.includes("src/conformance-handoff.ts")
          );
        });
        assert(
          seededMessage !== undefined,
          `Handoff session ${handoffSessionId} history did not contain a message seeded from the handoff payload`,
        );

        // Idempotent retry returns the same handoff session
        const retryRes = await fetch(ctx.apiUrl("/sessions"), {
          method: "POST",
          headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify(createPayload),
        });
        assert(
          retryRes.status === 201,
          `Idempotent POST /sessions (handoff) returned HTTP ${retryRes.status}`,
        );
        const retried = CreateSessionResponseSchema.parse(await retryRes.json());
        assert(
          retried.session.id === handoffSessionId,
          `Idempotent handoff POST /sessions returned different session id (${retried.session.id} vs ${handoffSessionId})`,
        );

        return `Created and verified seeded handoff session ${handoffSessionId}`;
      } finally {
        backendStream.close();
        if (handoffSessionId !== null && ctx.info?.capabilities.delete_session === true) {
          await fetch(ctx.apiUrl(`/sessions/${encodeURIComponent(handoffSessionId)}`), {
            method: "DELETE",
            headers: ctx.bearerHeaders(),
          }).catch(() => {});
        }
      }
    },
  );
}
