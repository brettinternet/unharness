import { RunFinishedEventSchema, SessionSnapshotEventSchema } from "../../schemas/events";
import { StopResponseSchema } from "../../schemas/messages";
import {
  RetryWaitResponseSchema,
  RunWaitUpdatedEventSchema,
  type SessionError,
} from "../../schemas/session-model";
import { ListSessionsResponseSchema, SessionSummarySchema } from "../../schemas/sessions";
import {
  assert,
  assertProblem,
  CheckSkipError,
  type ConformanceContext,
  generateUuidV7,
  openCollectedStream,
  parseFrameJson,
} from "../context";

export async function runWaitStatusChecks(ctx: ConformanceContext): Promise<void> {
  await ctx.recordCheck(
    "wait_status.wait_lifecycle",
    "POST /sessions/:id/retry enforces send scope and idempotency; provider waits stream non-durably, survive snapshot reconnect, retry, and abort",
    async () => {
      if (ctx.info?.capabilities.wait_status !== true) {
        throw new CheckSkipError("Backend does not advertise wait_status capability");
      }

      const encodedSession = encodeURIComponent(ctx.sessionId);
      const retryPath = `/sessions/${encodedSession}/retry`;

      // Unauthenticated -> 401 unauthorized
      const unauthRes = await fetch(ctx.apiUrl(retryPath), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idempotency_key: generateUuidV7() }),
      });
      await assertProblem(unauthRes, 401, "unauthorized", "unauthenticated POST /retry");

      // Scope enforcement: read-only token -> 403 forbidden
      if (ctx.readOnlyToken !== null) {
        const roRes = await fetch(ctx.apiUrl(retryPath), {
          method: "POST",
          headers: {
            Authorization: `Bearer ${ctx.readOnlyToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ idempotency_key: generateUuidV7() }),
        });
        await assertProblem(roRes, 403, "forbidden", "read-only POST /retry");
      }

      // Invalid payload -> 400 invalid_request
      const invalidRes = await fetch(ctx.apiUrl(retryPath), {
        method: "POST",
        headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({}),
      });
      await assertProblem(invalidRes, 400, "invalid_request", "invalid POST /retry payload");

      // Idle session retry -> 200 { retried: false } with idempotency
      const idleKey = generateUuidV7();
      const idleRes1 = await fetch(ctx.apiUrl(retryPath), {
        method: "POST",
        headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ idempotency_key: idleKey }),
      });
      assert(idleRes1.status === 200, `Idle POST /retry returned HTTP ${idleRes1.status}`);
      const idleBody1 = RetryWaitResponseSchema.parse(await idleRes1.json());
      assert(idleBody1.retried === false, "Expected retried=false when no wait is active");

      const idleRes2 = await fetch(ctx.apiUrl(retryPath), {
        method: "POST",
        headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ idempotency_key: idleKey }),
      });
      assert(
        idleRes2.status === 200,
        `Idempotent replay POST /retry returned HTTP ${idleRes2.status}`,
      );
      const idleBody2 = RetryWaitResponseSchema.parse(await idleRes2.json());
      assert(idleBody2.retried === false, "Expected idempotent replay retried=false");

      const conflictRes = await fetch(ctx.apiUrl(retryPath), {
        method: "POST",
        headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ idempotency_key: idleKey, run_id: "run_conflict_probe" }),
      });
      await assertProblem(conflictRes, 409, "invalid_request", "POST /retry idempotency conflict");

      if (ctx.options.triggerWait === undefined) {
        return "Verified POST /sessions/:id/retry auth, scope, validation, and idempotency";
      }

      const liveStream = await openCollectedStream(
        ctx.apiUrl(`/sessions/${encodedSession}/events`),
        ctx.bearerHeaders(),
        ctx.timeoutMs,
      );

      try {
        await liveStream.waitFor((f) => f.event === "replay.complete", "wait replay.complete");

        // 1. Rate-limit wait -> non-durable run.wait.updated, snapshot reconnect, and retry-now
        const rateLimitStartIdx = liveStream.frames.length;
        const rateLimitRunId = await ctx.options.triggerWait(ctx.sessionId, "rate_limit");

        const waitFrame = await liveStream.waitFor((f) => {
          if (liveStream.frames.indexOf(f) < rateLimitStartIdx || f.event !== "run.wait.updated") {
            return false;
          }
          const parsed = RunWaitUpdatedEventSchema.safeParse(parseFrameJson(f));
          return (
            parsed.success && parsed.data.run_id === rateLimitRunId && parsed.data.wait !== null
          );
        }, "rate_limit run.wait.updated");
        assert(waitFrame.id === undefined, "run.wait.updated must be non-durable (no SSE id)");
        const waitData = RunWaitUpdatedEventSchema.parse(parseFrameJson(waitFrame));
        assert(waitData.wait?.kind === "rate_limit", "Expected rate_limit wait kind");
        assert(waitData.wait?.retry_now === true, "Expected retry_now=true on rate_limit wait");

        await liveStream.waitFor((f) => {
          if (liveStream.frames.indexOf(f) < rateLimitStartIdx || f.event !== "session.updated") {
            return false;
          }
          const parsed = SessionSummarySchema.safeParse(parseFrameJson(f));
          return (
            parsed.success &&
            parsed.data.id === ctx.sessionId &&
            parsed.data.status === "waiting" &&
            parsed.data.wait?.kind === "rate_limit"
          );
        }, "rate_limit session.updated");

        // Verify GET /sessions summary reflects waiting status
        const sessionsRes = await fetch(ctx.apiUrl("/sessions"), {
          headers: ctx.bearerHeaders(),
        });
        assert(sessionsRes.status === 200, `GET /sessions returned HTTP ${sessionsRes.status}`);
        const sessionsBody = ListSessionsResponseSchema.parse(await sessionsRes.json());
        const waitingSummary = sessionsBody.sessions.find((s) => s.id === ctx.sessionId);
        assert(waitingSummary?.status === "waiting", "GET /sessions must report status='waiting'");
        assert(
          waitingSummary?.wait?.kind === "rate_limit",
          "GET /sessions must include active RunWait metadata",
        );

        // Verify reconnect snapshot restores active_runs[].wait and session.wait
        const snapStream = await openCollectedStream(
          ctx.apiUrl(`/sessions/${encodedSession}/events`),
          ctx.bearerHeaders(),
          ctx.timeoutMs,
        );
        try {
          const snapFrame = await snapStream.waitFor(
            (f) => f.event === "session.snapshot",
            "waiting session.snapshot",
          );
          const snap = SessionSnapshotEventSchema.parse(parseFrameJson(snapFrame));
          assert(snap.session.status === "waiting", "Snapshot session.status must be 'waiting'");
          assert(
            snap.session.wait?.kind === "rate_limit",
            "Snapshot session.wait must restore rate_limit wait",
          );
          const activeRun = snap.active_runs.find((r) => r.run_id === rateLimitRunId);
          assert(
            activeRun?.wait?.kind === "rate_limit",
            "Snapshot active_runs[].wait must restore rate_limit wait",
          );
        } finally {
          snapStream.close();
        }

        // Retry now -> 200 { retried: true }, clears wait, finishes run
        const retryNowRes = await fetch(ctx.apiUrl(retryPath), {
          method: "POST",
          headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({ idempotency_key: generateUuidV7(), run_id: rateLimitRunId }),
        });
        assert(retryNowRes.status === 200, `Retry-now returned HTTP ${retryNowRes.status}`);
        const retryNowBody = RetryWaitResponseSchema.parse(await retryNowRes.json());
        assert(
          retryNowBody.retried === true,
          "Expected retried=true for retryable rate_limit wait",
        );

        await liveStream.waitFor((f) => {
          if (liveStream.frames.indexOf(f) < rateLimitStartIdx || f.event !== "run.wait.updated") {
            return false;
          }
          const parsed = RunWaitUpdatedEventSchema.safeParse(parseFrameJson(f));
          return (
            parsed.success && parsed.data.run_id === rateLimitRunId && parsed.data.wait === null
          );
        }, "rate_limit wait cleared");

        await liveStream.waitFor((f) => {
          if (liveStream.frames.indexOf(f) < rateLimitStartIdx || f.event !== "run.finished") {
            return false;
          }
          const parsed = RunFinishedEventSchema.safeParse(parseFrameJson(f));
          return (
            parsed.success &&
            parsed.data.run_id === rateLimitRunId &&
            parsed.data.status === "completed"
          );
        }, "rate_limit run completed after retry");

        // 2. Retry backoff wait -> abort via POST /sessions/:id/stop
        const backoffStartIdx = liveStream.frames.length;
        const backoffRunId = await ctx.options.triggerWait(ctx.sessionId, "retry_backoff");

        const backoffFrame = await liveStream.waitFor((f) => {
          if (liveStream.frames.indexOf(f) < backoffStartIdx || f.event !== "run.wait.updated") {
            return false;
          }
          const parsed = RunWaitUpdatedEventSchema.safeParse(parseFrameJson(f));
          return parsed.success && parsed.data.run_id === backoffRunId && parsed.data.wait !== null;
        }, "retry_backoff run.wait.updated");
        const backoffData = RunWaitUpdatedEventSchema.parse(parseFrameJson(backoffFrame));
        assert(backoffData.wait?.kind === "retry_backoff", "Expected retry_backoff wait kind");
        assert(backoffData.wait?.attempt === 1, "Expected retry_backoff attempt=1");

        const stopRes = await fetch(ctx.apiUrl(`/sessions/${encodedSession}/stop`), {
          method: "POST",
          headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({ idempotency_key: generateUuidV7(), target_id: backoffRunId }),
        });
        assert(stopRes.status === 200, `POST /stop during wait returned HTTP ${stopRes.status}`);
        const stopBody = StopResponseSchema.parse(await stopRes.json());
        assert(stopBody.stopped === true, "Expected stopped=true when aborting wait");

        await liveStream.waitFor((f) => {
          if (liveStream.frames.indexOf(f) < backoffStartIdx || f.event !== "run.finished") {
            return false;
          }
          const parsed = RunFinishedEventSchema.safeParse(parseFrameJson(f));
          return (
            parsed.success &&
            parsed.data.run_id === backoffRunId &&
            parsed.data.status === "stopped"
          );
        }, "retry_backoff run stopped");
      } finally {
        liveStream.close();
      }

      return "Verified wait enter, snapshot reconnect, retry-now, retry-backoff, and stop abort";
    },
  );

  await ctx.recordCheck(
    "wait_status.session_error",
    "Actionable SessionError surfaces on session.updated, GET /sessions, and session.snapshot without durable log bloat, and clears cleanly",
    async () => {
      if (ctx.info?.capabilities.wait_status !== true) {
        throw new CheckSkipError("Backend does not advertise wait_status capability");
      }
      if (ctx.options.setSessionError === undefined) {
        throw new CheckSkipError(
          "No setSessionError harness hook provided for actionable session error lifecycle check",
        );
      }

      const encodedSession = encodeURIComponent(ctx.sessionId);
      const beforeSummary = await ctx.discoverSession();

      const liveStream = await openCollectedStream(
        ctx.apiUrl(`/sessions/${encodedSession}/events`),
        ctx.bearerHeaders(),
        ctx.timeoutMs,
      );

      try {
        await liveStream.waitFor((f) => f.event === "replay.complete", "error replay.complete");
        const startIdx = liveStream.frames.length;

        const testError: SessionError = {
          kind: "auth_required",
          message: "Agent CLI is signed out on this host.",
          hint: "Run `agent auth login` on the host machine, then send a message.",
          recoverable: true,
          updated_at: new Date().toISOString(),
        };
        await ctx.options.setSessionError(ctx.sessionId, testError);

        const errFrame = await liveStream.waitFor((f) => {
          if (liveStream.frames.indexOf(f) < startIdx || f.event !== "session.updated") {
            return false;
          }
          const parsed = SessionSummarySchema.safeParse(parseFrameJson(f));
          return (
            parsed.success &&
            parsed.data.id === ctx.sessionId &&
            parsed.data.status === "error" &&
            parsed.data.error?.kind === "auth_required"
          );
        }, "session.updated with SessionError");
        assert(errFrame.id === undefined, "session.updated for SessionError must be non-durable");
        const errSummary = SessionSummarySchema.parse(parseFrameJson(errFrame));
        assert(
          errSummary.last_seq === beforeSummary.last_seq,
          `Setting SessionError must not advance last_seq (${errSummary.last_seq} vs ${beforeSummary.last_seq})`,
        );

        // Verify snapshot reconnect restores SessionError
        const snapStream = await openCollectedStream(
          ctx.apiUrl(`/sessions/${encodedSession}/events`),
          ctx.bearerHeaders(),
          ctx.timeoutMs,
        );
        try {
          const snapFrame = await snapStream.waitFor(
            (f) => f.event === "session.snapshot",
            "error session.snapshot",
          );
          const snap = SessionSnapshotEventSchema.parse(parseFrameJson(snapFrame));
          assert(snap.session.status === "error", "Snapshot session.status must be 'error'");
          assert(
            snap.session.error?.kind === "auth_required",
            "Snapshot session.error must restore auth_required",
          );
        } finally {
          snapStream.close();
        }

        // Clear SessionError -> error: null, status restored (not "error")
        const clearIdx = liveStream.frames.length;
        await ctx.options.setSessionError(ctx.sessionId, null);

        await liveStream.waitFor((f) => {
          if (liveStream.frames.indexOf(f) < clearIdx || f.event !== "session.updated") {
            return false;
          }
          const parsed = SessionSummarySchema.safeParse(parseFrameJson(f));
          return (
            parsed.success &&
            parsed.data.id === ctx.sessionId &&
            parsed.data.status === beforeSummary.status &&
            (parsed.data.error === null || parsed.data.error === undefined)
          );
        }, "session.updated clearing SessionError");

        const afterSummary = await ctx.discoverSession();
        assert(
          afterSummary.status === beforeSummary.status,
          `Expected status='${beforeSummary.status}' after clear, got '${afterSummary.status}'`,
        );
        assert(
          afterSummary.error === null || afterSummary.error === undefined,
          "Expected cleared error on GET /sessions",
        );
      } finally {
        await ctx.options.setSessionError(ctx.sessionId, null);
        liveStream.close();
      }

      return "Verified SessionError surface, snapshot reconnect, zero durable log bloat, and clean clear";
    },
  );
}
