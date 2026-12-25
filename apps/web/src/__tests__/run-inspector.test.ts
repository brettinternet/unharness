import { describe, expect, test } from "bun:test";
import type { DurableEventEnvelope, RunTraceSpan, UsageSummaryResponse } from "@unharness/protocol";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RunInspectorSheet } from "../components/RunInspectorSheet";
import { MessageRowView } from "../components/ThreadMessageRows";
import { UsageSummaryView } from "../components/UsageSheet";
import {
  buildSpanWaterfall,
  computeCacheHitRatio,
  fetchRunTrace,
  formatCostUsd,
  formatDurationCompact,
  formatSpanKind,
} from "../lib/run-inspector";
import { resolveSessionCapabilities } from "../lib/session-capabilities";
import {
  getStoredRunTelemetry,
  RUN_TELEMETRY_STORAGE_KEY,
  setRunTelemetryPreference,
  subscribeRunTelemetry,
} from "../lib/theme";
import { buildSettledTimeline, type MessageRow, type RunTelemetry } from "../lib/timeline";
import { fetchUsageSummary, getCachedUsageSummary } from "../lib/usage";
import { stubProperty } from "./helpers/stub-property";

describe("run inspector helpers and timeline telemetry (UNH-91)", () => {
  test("buildSettledTimeline attaches run.finished usage and run-linked diff artifacts to the completed run's assistant message", () => {
    const events: DurableEventEnvelope[] = [
      {
        event: "run.started",
        data: { seq: 1, ts: "2026-12-19T10:00:00.000Z", run_id: "run_01", trigger: "user" },
      },
      {
        event: "artifact.created",
        data: {
          seq: 2,
          ts: "2026-12-19T10:00:01.000Z",
          artifact_id: "art_diff_1",
          run_id: "run_01",
          kind: "diff",
          title: "src/config.ts",
          mime_type: "text/x-diff",
          byte_size: 120,
        },
      },
      {
        event: "artifact.created",
        data: {
          seq: 3,
          ts: "2026-12-19T10:00:01.500Z",
          artifact_id: "art_diff_2",
          run_id: "run_01",
          kind: "diff",
          title: "src/router.ts",
          mime_type: "text/x-diff",
          byte_size: 95,
        },
      },
      {
        event: "message.created",
        data: {
          seq: 4,
          ts: "2026-12-19T10:00:02.000Z",
          message_id: "msg_asst_1",
          role: "assistant",
          origin: "user",
          parts: [{ type: "text", text: "Updated config and router." }],
        },
      },
      {
        event: "question.requested",
        data: {
          seq: 5,
          ts: "2026-12-19T10:00:02.500Z",
          session_id: "main",
          question_id: "q_01",
          run_id: "run_01",
          prompt: "Ship these changes?",
          options: [{ id: "yes", label: "Yes" }],
          allow_text: false,
        },
      },
      {
        event: "run.finished",
        data: {
          seq: 6,
          ts: "2026-12-19T10:00:02.800Z",
          run_id: "run_01",
          status: "completed",
          usage: {
            input_tokens: 180,
            output_tokens: 95,
            cache_read_tokens: 120,
            cost_usd: 0.0032,
            duration_ms: 2800,
            model_id: "reference-sim-v0",
            thinking_level: "high",
            tool_calls_count: 2,
            budget_remaining_usd: 4.9968,
          },
        },
      },
    ];

    // Verify full build as well as incremental tail append of run.finished.
    buildSettledTimeline(events.slice(0, 5));
    const settled = buildSettledTimeline(events);
    const msgRow = settled.rows.find(
      (r): r is MessageRow => r.kind === "message" && r.messageId === "msg_asst_1",
    );
    expect(msgRow?.runTelemetry).toBeDefined();
    expect(msgRow?.runTelemetry?.runId).toBe("run_01");
    expect(msgRow?.runTelemetry?.usage?.cost_usd).toBe(0.0032);
    expect(msgRow?.runTelemetry?.diffArtifacts.map((a) => a.artifactId)).toEqual([
      "art_diff_1",
      "art_diff_2",
    ]);

    const html = renderToStaticMarkup(
      createElement(MessageRowView, {
        row: msgRow as MessageRow,
        backendId: "home",
        origin: "http://127.0.0.1:8080",
        onInspectRun: () => {},
      }),
    );
    expect(html).toContain('data-testid="run-telemetry-trigger"');
    expect(html).toContain("2.8s · $0.0032 · 2 diffs");
    expect(html).toContain('title="2.8s · 40% cache · $0.0032 · 2 diffs"');
    expect(html).not.toContain(">2.8s · 40% cache");
  });

  test("buildSpanWaterfall nests parent/child spans, promotes orphans, breaks cycles, and handles unknown span kinds", () => {
    const spans: RunTraceSpan[] = [
      {
        span_id: "s_child_late",
        parent_span_id: "s_root",
        kind: "invoke_agent",
        name: "subagent_worker",
        started_at: "2026-12-19T10:00:01.500Z",
        duration_ms: 500,
        status: "ok",
      },
      {
        span_id: "s_root",
        kind: "chat",
        name: "model-v1",
        started_at: "2026-12-19T10:00:00.000Z",
        duration_ms: 2000,
        status: "ok",
      },
      {
        span_id: "s_custom",
        parent_span_id: "s_root",
        kind: "memory.recall",
        name: "calendar_preferences",
        started_at: "2026-12-19T10:00:00.200Z",
        duration_ms: 85,
        status: "ok",
      },
      {
        span_id: "s_grandchild",
        parent_span_id: "s_child_late",
        kind: "execute_tool",
        name: "fs.read",
        started_at: "2026-12-19T10:00:01.600Z",
        duration_ms: 120,
        status: "error",
        error_code: "ENOENT",
      },
      {
        span_id: "s_orphan",
        parent_span_id: "missing_parent",
        kind: "custom.step",
        name: "orphan_span",
        started_at: "2026-12-19T10:00:01.000Z",
        duration_ms: 100,
        status: "ok",
      },
      // Disconnected cycle: both must still be emitted safely at depth 0/1.
      {
        span_id: "s_cyc_a",
        parent_span_id: "s_cyc_b",
        kind: "execute_tool",
        name: "cyc_a",
        started_at: "2026-12-19T10:00:01.800Z",
        duration_ms: 50,
        status: "canceled",
      },
      {
        span_id: "s_cyc_b",
        parent_span_id: "s_cyc_a",
        kind: "execute_tool",
        name: "cyc_b",
        started_at: "2026-12-19T10:00:01.850Z",
        duration_ms: 50,
        status: "denied",
      },
    ];

    const waterfall = buildSpanWaterfall(spans);
    expect(waterfall.totalDurationMs).toBe(2000);
    expect(waterfall.nodes.map((n) => [n.span.span_id, n.depth])).toEqual([
      ["s_root", 0],
      ["s_custom", 1],
      ["s_child_late", 1],
      ["s_grandchild", 2],
      ["s_orphan", 0],
      ["s_cyc_a", 0],
      ["s_cyc_b", 1],
    ]);

    const customNode = waterfall.nodes.find((n) => n.span.span_id === "s_custom");
    expect(customNode?.offsetPct).toBeCloseTo(10, 5);
    expect(customNode?.widthPct).toBeCloseTo(4.25, 5);

    expect(formatSpanKind("chat")).toEqual({ label: "LLM", known: true });
    expect(formatSpanKind("execute_tool")).toEqual({ label: "Tool", known: true });
    expect(formatSpanKind("memory.recall")).toEqual({ label: "memory.recall", known: false });
  });

  test("computeCacheHitRatio, formatCostUsd, and formatDurationCompact compute expected values", () => {
    expect(computeCacheHitRatio({ input_tokens: 180, cache_read_tokens: 120 })).toBeCloseTo(0.4, 5);
    expect(computeCacheHitRatio({ input_tokens: 100 })).toBeNull();
    expect(computeCacheHitRatio({ input_tokens: 0, cache_read_tokens: 0 })).toBeNull();
    expect(formatCostUsd(0)).toBe("$0");
    expect(formatCostUsd(0.0032)).toBe("$0.0032");
    expect(formatCostUsd(0.012)).toBe("$0.012");
    expect(formatCostUsd(1.5)).toBe("$1.50");
    expect(formatDurationCompact(85)).toBe("85ms");
    expect(formatDurationCompact(3800)).toBe("3.8s");
    expect(formatDurationCompact(125_000)).toBe("2m 5s");
  });

  test("fetchRunTrace calls /sessions/:id/runs/:run_id/trace with auth header and validates RunTraceResponse", async () => {
    let seenUrl = "";
    let seenAuthHeader = "";
    const response = await fetchRunTrace("http://127.0.0.1:8080", "main", "run_pb_01", {
      auth: { mode: "bearer", token: "tok_secret" },
      fetchFn: async (input, init) => {
        seenUrl = String(input);
        seenAuthHeader = new Headers(init?.headers).get("Authorization") ?? "";
        return new Response(
          JSON.stringify({
            run_id: "run_pb_01",
            trace_id: "trace_pb_01",
            truncated: false,
            spans: [
              {
                span_id: "sp_1",
                kind: "memory.recall",
                name: "prefs",
                started_at: "2026-12-19T10:00:00.000Z",
                duration_ms: 42,
                status: "ok",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      },
    });

    expect(seenUrl).toBe("http://127.0.0.1:8080/usp/v1/sessions/main/runs/run_pb_01/trace");
    expect(seenUrl).not.toContain("tok_secret");
    expect(seenAuthHeader).toBe("Bearer tok_secret");
    expect(response.spans[0]?.kind).toBe("memory.recall");
  });

  test("run telemetry preference defaults to enabled, persists off, and notifies subscribers", () => {
    const store = new Map<string, string>();
    const prevDescriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    const restoreStorage = stubProperty(globalThis, "localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
    });
    try {
      let notifications = 0;
      const unsub = subscribeRunTelemetry(() => {
        notifications += 1;
      });
      expect(getStoredRunTelemetry()).toBe(true);
      setRunTelemetryPreference(false);
      expect(getStoredRunTelemetry()).toBe(false);
      expect(store.get(RUN_TELEMETRY_STORAGE_KEY)).toBe("off");
      expect(notifications).toBe(1);
      setRunTelemetryPreference(true);
      expect(getStoredRunTelemetry()).toBe(true);
      expect(store.has(RUN_TELEMETRY_STORAGE_KEY)).toBe(false);
      expect(notifications).toBe(2);
      unsub();
    } finally {
      restoreStorage();
    }
    expect(Object.getOwnPropertyDescriptor(globalThis, "localStorage")).toEqual(prevDescriptor);
  });

  test("RunInspectorSheet renders tabs and Usage panel when traces are unsupported", () => {
    const run: RunTelemetry = {
      runId: "run_usage_only",
      status: "completed",
      usage: {
        input_tokens: 100,
        output_tokens: 50,
        cache_read_tokens: 300,
        cache_write_tokens: 20,
        cost_usd: 0.012,
        duration_ms: 3800,
        model_id: "claude-sonnet",
        thinking_level: "medium",
        tool_calls_count: 3,
        budget_remaining_usd: 4.988,
      },
      diffArtifacts: [
        {
          artifactId: "art_d1",
          title: "a.diff",
          kind: "diff",
          mimeType: "text/x-diff",
          byteSize: 80,
        },
      ],
    };

    const html = renderToStaticMarkup(
      createElement(RunInspectorSheet, {
        open: true,
        backendId: "home",
        origin: "http://127.0.0.1:8080",
        sessionId: "main",
        run,
        runTracesSupported: false,
        onClose: () => {},
      }),
    );

    expect(html).toContain('data-testid="run-inspector-sheet"');
    expect(html).toContain("responsive-sheet-panel");
    expect(html).not.toContain('class="sheet-panel ');
    expect(html).toContain('data-testid="run-inspector-tab-trace"');
    expect(html).toContain('data-testid="run-inspector-tab-usage"');
    expect(html).toContain('data-testid="run-inspector-tab-diffs"');
    expect(html).toContain("75%");
    expect(html).toContain("$0.012");
    expect(html).toContain("claude-sonnet");
    expect(html).toContain("$4.99");
  });

  test("resolveSessionCapabilities honors session-level run_traces: false override", () => {
    const baseSession = {
      id: "sess_1",
      title: "Session",
      status: "idle" as const,
      default: false,
      unread_count: 0,
      pending_approvals: 0,
      open_questions: 0,
      updated_at: "2026-12-19T10:00:00.000Z",
      epoch: "ep_1",
      last_seq: 1,
      read_seq: 1,
    };

    expect(resolveSessionCapabilities({ run_traces: true }, "steer", baseSession).runTraces).toBe(
      true,
    );
    expect(
      resolveSessionCapabilities({ run_traces: true }, "steer", {
        ...baseSession,
        capabilities: { run_traces: false },
      }).runTraces,
    ).toBe(false);
    expect(
      resolveSessionCapabilities({ run_traces: false }, "steer", {
        ...baseSession,
        capabilities: { run_traces: true },
      }).runTraces,
    ).toBe(false);
  });
});

describe("usage view (UNH-106)", () => {
  test("fetchUsageSummary sends days with bearer auth, validates the payload, and keeps the last response per backend and range", async () => {
    let seenUrl = "";
    let seenAuthHeader = "";
    const payload = { from: "2026-12-18", to: "2026-12-24", totals: { cost_usd: 1.5 } };
    await fetchUsageSummary("https://acme.example.test", "bk_usage", 7, {
      auth: { mode: "bearer", token: "tok_secret" },
      fetchFn: async (input, init) => {
        seenUrl = String(input);
        seenAuthHeader = new Headers(init?.headers).get("Authorization") ?? "";
        return new Response(JSON.stringify(payload), { status: 200 });
      },
    });
    expect(seenUrl).toBe("https://acme.example.test/usp/v1/usage?days=7");
    expect(seenAuthHeader).toBe("Bearer tok_secret");
    expect(getCachedUsageSummary("bk_usage", 7)?.totals?.cost_usd).toBe(1.5);
    expect(getCachedUsageSummary("bk_usage", 30)).toBeUndefined();
    expect(getCachedUsageSummary("bk_other", 7)).toBeUndefined();

    await expect(
      fetchUsageSummary("https://acme.example.test", "bk_usage", 7, {
        auth: { mode: "bearer", token: "tok_secret" },
        fetchFn: async () => new Response(JSON.stringify({ to: "2026-12-24" }), { status: 200 }),
      }),
    ).rejects.toThrow("Invalid /usage payload");
    // A rejected payload never replaces the last good response.
    expect(getCachedUsageSummary("bk_usage", 7)?.totals?.cost_usd).toBe(1.5);
  });

  test("UsageSummaryView renders every section, links only rows with a session_id, and renders unknown dimensions generically", () => {
    const summary: UsageSummaryResponse = {
      from: "2026-12-18",
      to: "2026-12-20",
      totals: { input_tokens: 100, cache_read_tokens: 300, cost_usd: 1.84, runs: 4 },
      budgets: [
        { key: "daily", unit: "usd", used: 6, limit: 5 },
        { key: "compute", unit: "seconds", used: 30, limit: 120 },
        { key: "credits", unit: "vendor.credits", used: 2, limit: 10 },
      ],
      days: [
        { date: "2026-12-18", cost_usd: 0 },
        { date: "2026-12-19", cost_usd: 0.5 },
        { date: "2026-12-20", cost_usd: 1.34 },
      ],
      groups: [
        {
          dimension: "caller",
          truncated: false,
          rows: [
            { key: "chat", label: "Chat", session_id: "sess_main", cost_usd: 1 },
            { key: "schedule", label: "Schedules", cost_usd: 0.84 },
          ],
        },
        { dimension: "model", truncated: false, rows: [{ key: "model-a", cost_usd: 1.84 }] },
        {
          dimension: "tool",
          truncated: false,
          rows: [{ key: "fs.read", calls: 12, errors: 1, p95_ms: 2300 }],
        },
        {
          dimension: "vendor.region",
          truncated: true,
          rows: [{ key: "eu-west", output_tokens: 5000 }],
        },
        { dimension: "session", truncated: false, rows: [] },
      ],
    };
    const html = renderToStaticMarkup(
      createElement(UsageSummaryView, { summary, onSelectSession: () => {} }),
    );

    expect(html).toContain("$1.84");
    expect(html).toContain("$6.00 / $5.00");
    expect(html).toContain("bg-[var(--status-danger)]");
    expect(html).toContain("30.0s / 2m");
    expect(html).toContain("2 vendor.credits / 10 vendor.credits");
    expect(html.match(/data-testid="usage-day"/g)?.length).toBe(3);
    expect(html).toContain("75%");
    expect(html).toContain('data-dimension="caller"');
    expect(html).toContain('data-dimension="tool"');
    expect(html).toContain("Callers");
    expect(html).toContain("Tools");
    expect(html).toContain("2.3s");
    expect(html).toContain('data-dimension="vendor.region"');
    expect(html).toContain("vendor.region");
    expect(html).toContain("5,000");
    // Empty groups render nothing rather than an empty table.
    expect(html).not.toContain('data-dimension="session"');
    // Only the row carrying a session_id is a link.
    expect(html.match(/<button[^>]*data-testid="usage-row"/g)?.length).toBe(1);
    expect(html).toContain('data-session-id="sess_main"');
    expect(html.match(/<div[^>]*data-testid="usage-row"/g)?.length).toBe(4);

    const bare = renderToStaticMarkup(
      createElement(UsageSummaryView, {
        summary: { from: "2026-12-20", to: "2026-12-20" },
        onSelectSession: () => {},
      }),
    );
    expect(bare).toBe("");
  });
});
