import { computeActionHash } from "../../action-hash";
import { type ApprovalRequest, ResolveApprovalsResponseSchema } from "../../schemas/approvals";
import { ApprovalResolvedEventSchema } from "../../schemas/events";
import { AttentionResponseSchema } from "../../schemas/sessions";
import type { RawSseFrame } from "../../sse-client";
import {
  assert,
  CheckSkipError,
  type ConformanceContext,
  generateUuidV7,
  openCollectedStream,
  parseFrameJson,
  WRONG_ACTION_HASH,
} from "../context";
import type { ExpiredApprovalHandle } from "../types";

export async function runApprovalChecks(ctx: ConformanceContext): Promise<void> {
  const firstCommand = ctx.info?.commands?.[0];

  await ctx.recordCheck(
    "approvals.hash_and_per_item_results",
    "Approval action_hash verification, per-item results (not_found, action_hash_mismatch, invalid_option, already_resolved, expired), atomic consumption, and command isolation",
    async () => {
      if (!ctx.info?.capabilities.approvals) {
        throw new CheckSkipError("Backend does not advertise approvals capability");
      }

      // 1. `not_found`
      const notFoundRes = await fetch(ctx.apiUrl("/approvals/resolve"), {
        method: "POST",
        headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          idempotency_key: generateUuidV7(),
          resolutions: [
            {
              approval_id: "appr_conformance_not_found_9999",
              option_id: "allow",
              action_hash: WRONG_ACTION_HASH,
            },
          ],
        }),
      });
      assert(notFoundRes.status === 200, `not_found resolve returned HTTP ${notFoundRes.status}`);
      const notFoundBody = ResolveApprovalsResponseSchema.parse(await notFoundRes.json());
      assert(
        notFoundBody.results[0]?.status === "not_found",
        `Expected status="not_found", got "${String(notFoundBody.results[0]?.status)}"`,
      );

      // Locate or create a pending approval
      const fetchPendingApprovals = async (): Promise<ApprovalRequest[]> => {
        const r = await fetch(ctx.apiUrl("/attention"), { headers: ctx.bearerHeaders() });
        assert(r.status === 200, `GET /attention failed: HTTP ${r.status}`);
        return AttentionResponseSchema.parse(await r.json()).pending_approvals;
      };

      let pending = await fetchPendingApprovals();
      if (pending.length === 0 && ctx.options.createPendingApproval !== undefined) {
        await ctx.options.createPendingApproval(ctx.sessionId);
        pending = await fetchPendingApprovals();
      }
      assert(
        pending.length > 0,
        "No pending approval found in GET /attention; seed a pending approval or pass createPendingApproval",
      );

      const target = pending[0];
      assert(target !== undefined, "Missing target approval");
      const validOption = target.options[0];
      assert(validOption !== undefined, "Pending approval has no options");

      // Recompute action_hash client-side and verify server bound it accurately
      const recomputedHash = await computeActionHash(target.tool_name, target.args);
      assert(
        recomputedHash === target.action_hash,
        `Server action_hash "${target.action_hash}" !== client recomputed "${recomputedHash}"`,
      );

      // 2. `action_hash_mismatch`
      const mismatchRes = await fetch(ctx.apiUrl("/approvals/resolve"), {
        method: "POST",
        headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          idempotency_key: generateUuidV7(),
          resolutions: [
            {
              approval_id: target.approval_id,
              option_id: validOption.id,
              action_hash: WRONG_ACTION_HASH,
            },
          ],
        }),
      });
      assert(mismatchRes.status === 200, `mismatch resolve returned HTTP ${mismatchRes.status}`);
      const mismatchBody = ResolveApprovalsResponseSchema.parse(await mismatchRes.json());
      assert(
        mismatchBody.results[0]?.status === "action_hash_mismatch",
        `Expected status="action_hash_mismatch", got "${String(mismatchBody.results[0]?.status)}"`,
      );

      // 3. `invalid_option`
      const invalidOptRes = await fetch(ctx.apiUrl("/approvals/resolve"), {
        method: "POST",
        headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          idempotency_key: generateUuidV7(),
          resolutions: [
            {
              approval_id: target.approval_id,
              option_id: "__invalid_conformance_option__",
              action_hash: recomputedHash,
            },
          ],
        }),
      });
      assert(
        invalidOptRes.status === 200,
        `invalid_option resolve returned HTTP ${invalidOptRes.status}`,
      );
      const invalidOptBody = ResolveApprovalsResponseSchema.parse(await invalidOptRes.json());
      assert(
        invalidOptBody.results[0]?.status === "invalid_option",
        `Expected status="invalid_option", got "${String(invalidOptBody.results[0]?.status)}"`,
      );

      // 4. Commands MUST NOT resolve approvals
      const cmdRes = await fetch(
        ctx.apiUrl(`/sessions/${encodeURIComponent(ctx.sessionId)}/messages`),
        {
          method: "POST",
          headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({
            idempotency_key: generateUuidV7(),
            text:
              firstCommand !== undefined
                ? `/${firstCommand.name} approve ${target.approval_id}`
                : `/approve ${target.approval_id}`,
          }),
        },
      );
      assert(
        cmdRes.status === 202,
        `Command during pending approval returned HTTP ${cmdRes.status}`,
      );
      const stillPending = await fetchPendingApprovals();
      assert(
        stillPending.some((a) => a.approval_id === target.approval_id),
        "Command or message illegally resolved a pending approval",
      );

      // 5. Concurrent atomic single-use consumption (`resolved` + `already_resolved`)
      //    and broadcast on BOTH session stream and backend stream (`GET /events`)
      const sessionStream = await openCollectedStream(
        ctx.apiUrl(`/sessions/${encodeURIComponent(target.session_id)}/events`),
        ctx.bearerHeaders(),
        ctx.timeoutMs,
      );
      const backendStream = await openCollectedStream(
        ctx.apiUrl("/events"),
        ctx.bearerHeaders(),
        ctx.timeoutMs,
      );
      try {
        await sessionStream.waitFor((f) => f.event === "replay.complete", "appr replay.complete");
        await backendStream.waitFor(
          (f) => f.event === "sessions.snapshot",
          "appr sessions.snapshot",
        );

        const raceCount = 5;
        const raceResponses = await Promise.all(
          Array.from({ length: raceCount }, () =>
            fetch(ctx.apiUrl("/approvals/resolve"), {
              method: "POST",
              headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
              body: JSON.stringify({
                idempotency_key: generateUuidV7(),
                resolutions: [
                  {
                    approval_id: target.approval_id,
                    option_id: validOption.id,
                    action_hash: recomputedHash,
                  },
                ],
              }),
            }),
          ),
        );

        const statuses: string[] = [];
        for (const res of raceResponses) {
          assert(res.status === 200, `Concurrent resolve returned HTTP ${res.status}`);
          const parsed = ResolveApprovalsResponseSchema.parse(await res.json());
          statuses.push(parsed.results[0]?.status ?? "missing");
        }
        const resolvedCount = statuses.filter((s) => s === "resolved").length;
        const alreadyCount = statuses.filter((s) => s === "already_resolved").length;
        assert(
          resolvedCount === 1 && alreadyCount === raceCount - 1,
          `Expected 1 resolved + ${raceCount - 1} already_resolved under concurrency, got [${statuses.join(", ")}]`,
        );

        const matchesResolved = (f: RawSseFrame): boolean => {
          if (f.event !== "approval.resolved") return false;
          const payload = parseFrameJson(f);
          return (
            payload.approval_id === target.approval_id &&
            payload.status === "resolved" &&
            payload.option_id === validOption.id
          );
        };

        const sessResolved = await sessionStream.waitFor(
          matchesResolved,
          "session stream approval.resolved",
        );
        assert(sessResolved.id !== undefined, "session approval.resolved must be durable");
        ApprovalResolvedEventSchema.parse(parseFrameJson(sessResolved));

        await backendStream.waitFor(matchesResolved, "backend stream approval.resolved");
      } finally {
        sessionStream.close();
        backendStream.close();
      }

      // 6. `expired` per-item result
      let expiredHandle: ExpiredApprovalHandle | undefined = ctx.options.expiredApproval;
      if (expiredHandle === undefined && ctx.options.createExpiredApproval !== undefined) {
        expiredHandle = await ctx.options.createExpiredApproval(ctx.sessionId);
      }

      if (expiredHandle !== undefined) {
        const expRes = await fetch(ctx.apiUrl("/approvals/resolve"), {
          method: "POST",
          headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({
            idempotency_key: generateUuidV7(),
            resolutions: [
              {
                approval_id: expiredHandle.approval_id,
                option_id: expiredHandle.option_id,
                action_hash: expiredHandle.action_hash,
              },
            ],
          }),
        });
        assert(expRes.status === 200, `expired resolve returned HTTP ${expRes.status}`);
        const expBody = ResolveApprovalsResponseSchema.parse(await expRes.json());
        assert(
          expBody.results[0]?.status === "expired",
          `Expected status="expired", got "${String(expBody.results[0]?.status)}"`,
        );
        return "Verified action_hash, not_found, action_hash_mismatch, invalid_option, command isolation, atomic resolved/already_resolved, and expired";
      }

      return "Verified action_hash, not_found, action_hash_mismatch, invalid_option, command isolation, and atomic resolved/already_resolved";
    },
  );
}
