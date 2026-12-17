import {
  HistoryResponseSchema,
  RunFinishedEventSchema,
  SessionSnapshotEventSchema,
} from "../../schemas/events";
import { PlanRemovedEventSchema, SessionPlanSchema } from "../../schemas/session-model";
import {
  assert,
  CheckSkipError,
  type ConformanceContext,
  openCollectedStream,
  parseFrameJson,
} from "../context";

export async function runPlanChecks(ctx: ConformanceContext): Promise<void> {
  await ctx.recordCheck(
    "plans.lifecycle",
    "Non-durable plan.updated/plan.removed stream without durable seq, restore current plan from session.snapshot, and auto-clear run-scoped plans on run.finished",
    async () => {
      if (ctx.info?.capabilities.plans !== true) {
        throw new CheckSkipError("Backend does not advertise plans capability");
      }

      const encodedSession = encodeURIComponent(ctx.sessionId);

      if (ctx.options.setPlan === undefined || ctx.options.removePlan === undefined) {
        // Without programmatic plan hooks, verify snapshot schema conformance for plans.
        const snapStream = await openCollectedStream(
          ctx.apiUrl(`/sessions/${encodedSession}/events`),
          ctx.bearerHeaders(),
          ctx.timeoutMs,
        );
        try {
          const snapFrame = await snapStream.waitFor(
            (f) => f.event === "session.snapshot",
            "plans session.snapshot",
          );
          SessionSnapshotEventSchema.parse(parseFrameJson(snapFrame));
        } finally {
          snapStream.close();
        }
        return "Verified capabilities.plans advertisement and session.snapshot plan schema";
      }

      const liveStream = await openCollectedStream(
        ctx.apiUrl(`/sessions/${encodedSession}/events`),
        ctx.bearerHeaders(),
        ctx.timeoutMs,
      );

      try {
        const initSnapFrame = await liveStream.waitFor(
          (f) => f.event === "session.snapshot",
          "initial plans session.snapshot",
        );
        const initSnap = SessionSnapshotEventSchema.parse(parseFrameJson(initSnapFrame));
        const initialLastSeq = initSnap.last_seq;
        await liveStream.waitFor((f) => f.event === "replay.complete", "plans replay.complete");

        const planId = `plan_conf_${Date.now()}`;
        const t1 = new Date().toISOString();

        // 1. Create plan
        const createStartIdx = liveStream.frames.length;
        await ctx.options.setPlan(ctx.sessionId, {
          plan_id: planId,
          title: "Conformance plan",
          entries: [
            { id: "c1", content: "Inspect repository", status: "in_progress" },
            { id: "c2", content: "Apply changes", status: "pending" },
            { id: "c3", content: "Verify output", status: "pending" },
          ],
          updated_at: t1,
        });

        const createFrame = await liveStream.waitFor(
          (f) => liveStream.frames.indexOf(f) >= createStartIdx && f.event === "plan.updated",
          "create plan.updated",
        );
        assert(createFrame.id === undefined, "plan.updated must be non-durable (no SSE id)");
        const createdPlan = SessionPlanSchema.parse(parseFrameJson(createFrame));
        assert(createdPlan.plan_id === planId, "Expected matching plan_id on create");
        assert(createdPlan.entries.length === 3, "Expected 3 entries on initial plan");

        // 2. Progress update
        const updateStartIdx = liveStream.frames.length;
        await ctx.options.setPlan(ctx.sessionId, {
          plan_id: planId,
          title: "Conformance plan",
          entries: [
            { id: "c1", content: "Inspect repository", status: "completed" },
            { id: "c2", content: "Apply changes", status: "in_progress" },
            { id: "c3", content: "Verify output", status: "pending" },
          ],
          updated_at: new Date().toISOString(),
        });

        const updateFrame = await liveStream.waitFor(
          (f) => liveStream.frames.indexOf(f) >= updateStartIdx && f.event === "plan.updated",
          "progress plan.updated",
        );
        assert(updateFrame.id === undefined, "progress plan.updated must be non-durable");

        // 3. Mid-run rewrite (replaces list whole)
        const rewriteStartIdx = liveStream.frames.length;
        await ctx.options.setPlan(ctx.sessionId, {
          plan_id: planId,
          title: "Revised conformance plan",
          entries: [
            { id: "c1", content: "Inspect repository", status: "completed" },
            {
              id: "c2_rev",
              content: "Run revised check",
              status: "in_progress",
              priority: "high",
            },
          ],
          updated_at: new Date().toISOString(),
        });

        const rewriteFrame = await liveStream.waitFor(
          (f) => liveStream.frames.indexOf(f) >= rewriteStartIdx && f.event === "plan.updated",
          "rewrite plan.updated",
        );
        assert(rewriteFrame.id === undefined, "rewrite plan.updated must be non-durable");
        const rewrittenPlan = SessionPlanSchema.parse(parseFrameJson(rewriteFrame));
        assert(
          rewrittenPlan.entries.length === 2 && rewrittenPlan.entries[1]?.id === "c2_rev",
          "Mid-run rewrite must replace plan entries whole",
        );

        // 4. Reconnecting / late-joining device restores current plan from session.snapshot,
        // never from replayed plan.updated frames, and last_seq did not advance.
        const snapStream = await openCollectedStream(
          ctx.apiUrl(`/sessions/${encodedSession}/events`),
          ctx.bearerHeaders(),
          ctx.timeoutMs,
        );
        try {
          await snapStream.waitFor(
            (f) => f.event === "replay.complete",
            "plan snapshot replay.complete",
          );
          const snapFrame = snapStream.frames.find((f) => f.event === "session.snapshot");
          assert(snapFrame !== undefined, "Reconnect stream must emit session.snapshot");
          const snap = SessionSnapshotEventSchema.parse(parseFrameJson(snapFrame));
          assert(
            snap.last_seq === initialLastSeq,
            `plan.updated must not advance last_seq (expected ${initialLastSeq}, got ${snap.last_seq})`,
          );
          assert(
            snap.plan?.plan_id === planId && snap.plan.entries.length === 2,
            "session.snapshot.plan must restore the latest rewritten plan",
          );
          assert(
            snap.plan.entries[1]?.id === "c2_rev",
            "session.snapshot.plan must match the latest rewritten entries",
          );
          const replayedPlanUpdates = snapStream.frames.filter((f) => f.event === "plan.updated");
          assert(
            replayedPlanUpdates.length === 0,
            `Snapshot reconnect must not replay plan.updated frames (got ${replayedPlanUpdates.length})`,
          );
        } finally {
          snapStream.close();
        }

        // Verify durable history contains no plan events
        const histRes = await fetch(ctx.apiUrl(`/sessions/${encodedSession}/history?limit=50`), {
          headers: ctx.bearerHeaders(),
        });
        assert(histRes.status === 200, `GET /history returned HTTP ${histRes.status}`);
        const hist = HistoryResponseSchema.parse(await histRes.json());
        assert(
          hist.events.every((e) => e.event !== "plan.updated" && e.event !== "plan.removed"),
          "Durable history must never contain plan.updated or plan.removed",
        );

        // 5. Explicit plan.removed clears plan live and in subsequent snapshots
        const removeStartIdx = liveStream.frames.length;
        await ctx.options.removePlan(ctx.sessionId, { plan_id: planId });
        const removeFrame = await liveStream.waitFor(
          (f) => liveStream.frames.indexOf(f) >= removeStartIdx && f.event === "plan.removed",
          "plan.removed",
        );
        assert(removeFrame.id === undefined, "plan.removed must be non-durable (no SSE id)");
        PlanRemovedEventSchema.parse(parseFrameJson(removeFrame));

        const clearedSnapStream = await openCollectedStream(
          ctx.apiUrl(`/sessions/${encodedSession}/events`),
          ctx.bearerHeaders(),
          ctx.timeoutMs,
        );
        try {
          const clearedFrame = await clearedSnapStream.waitFor(
            (f) => f.event === "session.snapshot",
            "cleared plan session.snapshot",
          );
          const clearedSnap = SessionSnapshotEventSchema.parse(parseFrameJson(clearedFrame));
          assert(
            clearedSnap.plan === undefined || clearedSnap.plan === null,
            "session.snapshot.plan must be cleared after plan.removed",
          );
        } finally {
          clearedSnapStream.close();
        }

        // 6. Run-scoped plan clears automatically on run.finished if plan.removed wasn't sent
        if (ctx.options.triggerPlanAutoClearRun !== undefined) {
          const autoStartIdx = liveStream.frames.length;
          const runId = await ctx.options.triggerPlanAutoClearRun(ctx.sessionId);
          await liveStream.waitFor((f) => {
            if (liveStream.frames.indexOf(f) < autoStartIdx || f.event !== "run.finished") {
              return false;
            }
            const parsed = RunFinishedEventSchema.safeParse(parseFrameJson(f));
            return parsed.success && parsed.data.run_id === runId;
          }, "plan auto-clear run.finished");

          const postRunSnapStream = await openCollectedStream(
            ctx.apiUrl(`/sessions/${encodedSession}/events`),
            ctx.bearerHeaders(),
            ctx.timeoutMs,
          );
          try {
            const postRunFrame = await postRunSnapStream.waitFor(
              (f) => f.event === "session.snapshot",
              "post-run plan session.snapshot",
            );
            const postRunSnap = SessionSnapshotEventSchema.parse(parseFrameJson(postRunFrame));
            assert(
              postRunSnap.plan === undefined || postRunSnap.plan === null,
              "Run-scoped plan must clear automatically on run.finished",
            );
          } finally {
            postRunSnapStream.close();
          }
        }
      } finally {
        liveStream.close();
      }

      return "Verified non-durable plan.updated/plan.removed, mid-run rewrite, snapshot restoration without replayed updates, and run.finished auto-clear";
    },
  );
}
