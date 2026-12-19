import { RunFinishedEventSchema, RunUsageSchema } from "../../schemas/events";
import { SendMessageResponseSchema } from "../../schemas/messages";
import {
  RUN_TRACE_MAX_SPANS,
  RunTraceResponseSchema,
  WELL_KNOWN_RUN_TRACE_SPAN_KINDS,
} from "../../schemas/traces";
import {
  assert,
  assertProblem,
  CheckSkipError,
  type ConformanceContext,
  generateUuidV7,
  openCollectedStream,
  parseFrameJson,
} from "../context";

const FORBIDDEN_SPAN_DATA_KEYS = [
  "args",
  "arguments",
  "input",
  "output",
  "result",
  "secret",
  "token",
] as const;

export async function runRunTracesChecks(ctx: ConformanceContext): Promise<void> {
  const encodedSession = encodeURIComponent(ctx.sessionId);
  const supported = ctx.info?.capabilities.run_traces === true;

  await ctx.recordCheck(
    "run_traces.capability_gating",
    "GET /sessions/:id/runs/:run_id/trace is capability-gated (501 capability_unsupported or 404 not_found when unadvertised)",
    async () => {
      if (supported) {
        return "run_traces capability advertised";
      }
      const res = await fetch(
        ctx.apiUrl(`/sessions/${encodedSession}/runs/run_conformance_probe/trace`),
        { headers: ctx.bearerHeaders() },
      );
      if (res.status === 501) {
        await assertProblem(
          res,
          501,
          "capability_unsupported",
          "GET /sessions/:id/runs/:run_id/trace when unsupported",
        );
        return "GET /sessions/:id/runs/:run_id/trace returns 501 capability_unsupported";
      }
      await assertProblem(
        res,
        404,
        "not_found",
        "GET /sessions/:id/runs/:run_id/trace when unsupported",
      );
      return "GET /sessions/:id/runs/:run_id/trace returns 404 not_found";
    },
  );

  await ctx.recordCheck(
    "run_traces.contract",
    "GET /sessions/:id/runs/:run_id/trace enforces auth, read scope, 404, RunTraceResponse schema, and metadata-only spans",
    async () => {
      if (!supported) {
        throw new CheckSkipError("Backend does not advertise run_traces capability");
      }

      const probePath = `/sessions/${encodedSession}/runs/run_conformance_probe/trace`;

      // 1. Unauthenticated -> 401 unauthorized
      const unauthRes = await fetch(ctx.apiUrl(probePath));
      await assertProblem(
        unauthRes,
        401,
        "unauthorized",
        "unauthenticated GET /sessions/:id/runs/:run_id/trace",
      );

      // 2. Unknown session -> 404 not_found
      const missingSessionRes = await fetch(
        ctx.apiUrl("/sessions/__conformance_missing_session__/runs/run_conformance_probe/trace"),
        { headers: ctx.bearerHeaders() },
      );
      await assertProblem(missingSessionRes, 404, "not_found", "GET run trace for unknown session");

      // 3. Unknown run -> 404 not_found
      const missingRunRes = await fetch(
        ctx.apiUrl(`/sessions/${encodedSession}/runs/__conformance_missing_run__/trace`),
        { headers: ctx.bearerHeaders() },
      );
      await assertProblem(missingRunRes, 404, "not_found", "GET run trace for unknown run");

      // 4. Trigger a completed run and capture its run_id from run.finished
      const liveStream = await openCollectedStream(
        ctx.apiUrl(`/sessions/${encodedSession}/events`),
        ctx.bearerHeaders(),
        ctx.timeoutMs,
      );

      let finishedRunId = "";
      try {
        await liveStream.waitFor(
          (f) => f.event === "replay.complete",
          "run_traces replay.complete",
        );
        const startCount = liveStream.frames.length;

        const sendRes = await fetch(ctx.apiUrl(`/sessions/${encodedSession}/messages`), {
          method: "POST",
          headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({
            idempotency_key: generateUuidV7(),
            text: "Conformance run trace probe",
          }),
        });
        assert(sendRes.status === 202, `Trace probe message returned HTTP ${sendRes.status}`);
        SendMessageResponseSchema.parse(await sendRes.json());

        const finishedFrame = await liveStream.waitFor(
          (f) => liveStream.frames.indexOf(f) >= startCount && f.event === "run.finished",
          "run_traces run.finished",
          ctx.timeoutMs * 2,
        );
        const finished = RunFinishedEventSchema.parse(parseFrameJson(finishedFrame));
        if (finished.usage !== undefined) {
          RunUsageSchema.parse(finished.usage);
        }
        finishedRunId = finished.run_id;
      } finally {
        liveStream.close();
      }

      const tracePath = `/sessions/${encodedSession}/runs/${encodeURIComponent(finishedRunId)}/trace`;

      // 5. Primary token fetch + schema + metadata-only invariants
      const traceRes = await fetch(ctx.apiUrl(tracePath), {
        headers: ctx.bearerHeaders(),
      });
      assert(traceRes.status === 200, `GET ${tracePath} returned HTTP ${traceRes.status}`);
      const trace = RunTraceResponseSchema.parse(await traceRes.json());
      assert(
        trace.run_id === finishedRunId,
        `RunTraceResponse.run_id "${trace.run_id}" did not match requested "${finishedRunId}"`,
      );
      assert(
        trace.spans.length <= RUN_TRACE_MAX_SPANS,
        `RunTraceResponse.spans length ${trace.spans.length} exceeded max ${RUN_TRACE_MAX_SPANS}`,
      );
      for (const span of trace.spans) {
        const record = span as Record<string, unknown>;
        for (const forbiddenKey of FORBIDDEN_SPAN_DATA_KEYS) {
          assert(
            !(forbiddenKey in record),
            `RunTraceSpan "${span.span_id}" exposed forbidden non-metadata field "${forbiddenKey}"`,
          );
        }
      }

      // 6. Scope enforcement (requires read scope: send-only -> 403; read-only -> 200)
      const verifiedScopes: string[] = [];
      if (ctx.sendOnlyToken !== null) {
        const soRes = await fetch(ctx.apiUrl(tracePath), {
          headers: { Authorization: `Bearer ${ctx.sendOnlyToken}` },
        });
        await assertProblem(soRes, 403, "forbidden", "send-only GET run trace");
        verifiedScopes.push("send-only=403");
      }
      if (ctx.readOnlyToken !== null) {
        const roRes = await fetch(ctx.apiUrl(tracePath), {
          headers: { Authorization: `Bearer ${ctx.readOnlyToken}` },
        });
        assert(roRes.status === 200, `read-only GET ${tracePath} returned HTTP ${roRes.status}`);
        RunTraceResponseSchema.parse(await roRes.json());
        verifiedScopes.push("read-only=200");
      }

      const scopeSummary = verifiedScopes.length > 0 ? `; scopes ${verifiedScopes.join(", ")}` : "";
      return `Verified GET ${tracePath} (${trace.spans.length} spans, metadata-only${scopeSummary})`;
    },
  );

  await ctx.recordCheck(
    "run_traces.unknown_span_kind",
    "Client RunTraceResponse schema tolerates unknown span kinds and extra fields",
    async () => {
      const unknownKind = "vendor.custom_guardrail";
      assert(
        !(WELL_KNOWN_RUN_TRACE_SPAN_KINDS as readonly string[]).includes(unknownKind),
        "Test custom kind must not be a well-known kind",
      );

      const parsed = RunTraceResponseSchema.parse({
        run_id: "run_unknown_kind_probe",
        trace_id: "trace_unknown_kind_probe",
        truncated: false,
        spans: [
          {
            span_id: "span_root",
            kind: "chat",
            name: "model.turn",
            started_at: "2026-12-14T15:00:00Z",
            duration_ms: 420,
            status: "ok",
          },
          {
            span_id: "span_custom",
            parent_span_id: "span_root",
            kind: unknownKind,
            name: "policy.check",
            started_at: "2026-12-14T15:00:00.100Z",
            duration_ms: 15,
            status: "ok",
            future_span_field: "kept",
          },
        ],
        future_trace_field: true,
      });

      assert(parsed.spans.length === 2, "Expected both spans to be preserved");
      assert(
        parsed.spans[1]?.kind === unknownKind,
        `Expected unknown span kind "${unknownKind}" to be preserved verbatim`,
      );
      return `RunTraceResponseSchema accepted unknown span kind "${unknownKind}" alongside well-known kinds`;
    },
  );
}
