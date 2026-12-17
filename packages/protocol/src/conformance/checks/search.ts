import { MessageCreatedEventSchema, MessageDeletedEventSchema } from "../../schemas/events";
import { SendMessageResponseSchema } from "../../schemas/messages";
import {
  SEARCH_LIMIT_MAX,
  SEARCH_QUERY_MAX_LENGTH,
  SEARCH_SNIPPET_MAX_LENGTH,
  type SearchMatch,
  SearchResponseSchema,
} from "../../schemas/search";
import {
  assert,
  assertProblem,
  CheckSkipError,
  type ConformanceContext,
  generateUuidV7,
  openCollectedStream,
  parseFrameJson,
} from "../context";

export async function runSearchChecks(ctx: ConformanceContext): Promise<void> {
  await ctx.recordCheck(
    "search.contract",
    "POST /search and POST /sessions/:id/search enforce read scope, bounds, cursor paging, plain-text snippets, and deleted-message exclusion",
    async () => {
      if (ctx.info?.capabilities.search !== true) {
        throw new CheckSkipError("Backend does not advertise search capability");
      }

      const encodedSession = encodeURIComponent(ctx.sessionId);
      const sessionSearchPath = `/sessions/${encodedSession}/search`;
      const backendSearchPath = "/search";

      // 1. Unauthenticated -> 401 unauthorized
      for (const path of [sessionSearchPath, backendSearchPath]) {
        const res = await fetch(ctx.apiUrl(path), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ query: "probe" }),
        });
        await assertProblem(res, 401, "unauthorized", `unauthenticated POST ${path}`);
      }

      // 2. Scope enforcement: requires read scope (send-only -> 403; read-only -> 200)
      const verifiedScopes: string[] = [];
      if (ctx.sendOnlyToken !== null) {
        for (const path of [sessionSearchPath, backendSearchPath]) {
          const res = await fetch(ctx.apiUrl(path), {
            method: "POST",
            headers: {
              Authorization: `Bearer ${ctx.sendOnlyToken}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ query: "probe" }),
          });
          await assertProblem(res, 403, "forbidden", `send-only POST ${path}`);
        }
        verifiedScopes.push("send-only=403");
      }
      if (ctx.readOnlyToken !== null) {
        for (const path of [sessionSearchPath, backendSearchPath]) {
          const res = await fetch(ctx.apiUrl(path), {
            method: "POST",
            headers: {
              Authorization: `Bearer ${ctx.readOnlyToken}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ query: "probe" }),
          });
          assert(res.status === 200, `read-only POST ${path} returned HTTP ${res.status}`);
          SearchResponseSchema.parse(await res.json());
        }
        verifiedScopes.push("read-only=200");
      }

      // 3. Unknown session -> 404 not_found
      const missingSessionRes = await fetch(
        ctx.apiUrl("/sessions/sess_conformance_not_found_9999/search"),
        {
          method: "POST",
          headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({ query: "probe" }),
        },
      );
      await assertProblem(missingSessionRes, 404, "not_found", "POST unknown session search");

      // 4. Bounds validation -> 400 invalid_request
      const invalidBodies: Array<{ label: string; body: unknown }> = [
        { label: "empty query", body: { query: "" } },
        { label: "whitespace query", body: { query: "   \t\n  " } },
        {
          label: "oversized query",
          body: { query: "a".repeat(SEARCH_QUERY_MAX_LENGTH + 1) },
        },
        { label: "limit 0", body: { query: "probe", limit: 0 } },
        { label: "limit > max", body: { query: "probe", limit: SEARCH_LIMIT_MAX + 1 } },
        { label: "invalid cursor", body: { query: "probe", cursor: "!!!not-a-valid-cursor!!!" } },
      ];
      for (const { label, body } of invalidBodies) {
        const res = await fetch(ctx.apiUrl(sessionSearchPath), {
          method: "POST",
          headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify(body),
        });
        await assertProblem(res, 400, "invalid_request", `POST ${sessionSearchPath} (${label})`);
      }

      // 5. Seed 3 settled messages with a unique conformance token to verify paging & cross-session search
      const probeToken = `searchprobe${generateUuidV7().replaceAll("-", "").slice(0, 12)}`;
      const seededMessageIds: string[] = [];

      const liveStream = await openCollectedStream(
        ctx.apiUrl(`/sessions/${encodedSession}/events`),
        ctx.bearerHeaders(),
        ctx.timeoutMs,
      );

      try {
        await liveStream.waitFor((f) => f.event === "replay.complete", "search replay.complete");

        for (let i = 1; i <= 3; i += 1) {
          const startCount = liveStream.frames.length;
          const sendRes = await fetch(ctx.apiUrl(`/sessions/${encodedSession}/messages`), {
            method: "POST",
            headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
            body: JSON.stringify({
              idempotency_key: generateUuidV7(),
              text: `Conformance search entry ${i} containing ${probeToken}`,
            }),
          });
          assert(sendRes.status === 202, `Seed message ${i} returned HTTP ${sendRes.status}`);
          const sendBody = SendMessageResponseSchema.parse(await sendRes.json());
          seededMessageIds.push(sendBody.message_id);

          if (sendBody.disposition !== "handled") {
            await liveStream.waitFor(
              (f) => liveStream.frames.indexOf(f) >= startCount && f.event === "run.finished",
              `search seed ${i} run.finished`,
              ctx.timeoutMs * 2,
            );
          }

          await liveStream.waitFor((f) => {
            if (liveStream.frames.indexOf(f) < startCount || f.event !== "message.created") {
              return false;
            }
            const parsed = MessageCreatedEventSchema.safeParse(parseFrameJson(f));
            return parsed.success && parsed.data.message_id === sendBody.message_id;
          }, `search seed ${i} message.created`);
        }

        // 6. Session search with paging (limit=2 across >=3 matches)
        const allPagedMatches: SearchMatch[] = [];
        const seenMatchKeys = new Set<string>();
        let cursor: string | undefined;
        let pages = 0;

        while (pages < 10) {
          pages += 1;
          const res = await fetch(ctx.apiUrl(sessionSearchPath), {
            method: "POST",
            headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
            body: JSON.stringify({
              query: probeToken,
              limit: 2,
              ...(cursor !== undefined ? { cursor } : {}),
            }),
          });
          assert(res.status === 200, `Session search page ${pages} returned HTTP ${res.status}`);
          const page = SearchResponseSchema.parse(await res.json());
          assert(
            page.matches.length <= 2,
            `Session search page ${pages} exceeded limit=2 (${page.matches.length})`,
          );

          for (const match of page.matches) {
            assert(
              match.session_id === ctx.sessionId,
              `Session search returned match from wrong session ${match.session_id}`,
            );
            assert(
              match.snippet.length <= SEARCH_SNIPPET_MAX_LENGTH,
              `Snippet exceeded max length (${match.snippet.length})`,
            );
            const key = `${match.session_id}:${match.seq}:${match.kind}`;
            assert(!seenMatchKeys.has(key), `Duplicate match across search pages: ${key}`);
            seenMatchKeys.add(key);
            allPagedMatches.push(match);
          }

          if (!page.has_more) {
            break;
          }
          assert(
            typeof page.next_cursor === "string" && page.next_cursor.length > 0,
            "has_more=true must include a non-empty next_cursor",
          );
          cursor = page.next_cursor;
        }

        assert(
          pages >= 2,
          `Expected >=2 pages with limit=2 across 3 seeded messages, got ${pages}`,
        );
        for (const msgId of seededMessageIds) {
          assert(
            allPagedMatches.some((m) => m.message_id === msgId),
            `Paged session search missed seeded message_id=${msgId}`,
          );
        }

        // 7. Cross-session search returns the seeded matches
        const crossRes = await fetch(ctx.apiUrl(backendSearchPath), {
          method: "POST",
          headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({ query: probeToken, limit: 20 }),
        });
        assert(crossRes.status === 200, `Cross-session search returned HTTP ${crossRes.status}`);
        const crossBody = SearchResponseSchema.parse(await crossRes.json());
        for (const msgId of seededMessageIds) {
          assert(
            crossBody.matches.some((m) => m.session_id === ctx.sessionId && m.message_id === msgId),
            `Cross-session search missed seeded message_id=${msgId}`,
          );
        }

        // 8. Deleted-message exclusion (when delete_message is advertised)
        let deletionVerified = false;
        if (ctx.info.capabilities.delete_message === true && seededMessageIds[0] !== undefined) {
          const deleteTargetId = seededMessageIds[0];
          const remainingId = seededMessageIds[1];
          const startCount = liveStream.frames.length;

          const delRes = await fetch(
            ctx.apiUrl(
              `/sessions/${encodedSession}/messages/${encodeURIComponent(deleteTargetId)}`,
            ),
            {
              method: "DELETE",
              headers: ctx.bearerHeaders(),
            },
          );
          assert(delRes.status === 204, `DELETE seeded message returned HTTP ${delRes.status}`);

          await liveStream.waitFor((f) => {
            if (liveStream.frames.indexOf(f) < startCount || f.event !== "message.deleted") {
              return false;
            }
            const parsed = MessageDeletedEventSchema.safeParse(parseFrameJson(f));
            return parsed.success && parsed.data.message_id === deleteTargetId;
          }, "search delete message.deleted");

          for (const path of [sessionSearchPath, backendSearchPath]) {
            const afterRes = await fetch(ctx.apiUrl(path), {
              method: "POST",
              headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
              body: JSON.stringify({ query: probeToken, limit: 20 }),
            });
            assert(
              afterRes.status === 200,
              `Post-delete POST ${path} returned HTTP ${afterRes.status}`,
            );
            const afterBody = SearchResponseSchema.parse(await afterRes.json());
            assert(
              !afterBody.matches.some((m) => m.message_id === deleteTargetId),
              `Deleted message ${deleteTargetId} still matched in ${path}`,
            );
            if (remainingId !== undefined) {
              assert(
                afterBody.matches.some((m) => m.message_id === remainingId),
                `Non-deleted message ${remainingId} disappeared from ${path}`,
              );
            }
          }
          deletionVerified = true;
        }

        return `Verified scopes (${verifiedScopes.join(", ") || "primary"}), bounds, ${pages}-page cursor paging (${allPagedMatches.length} matches), cross-session search${deletionVerified ? ", and deleted-message exclusion" : ""}`;
      } finally {
        liveStream.close();
      }
    },
  );
}
