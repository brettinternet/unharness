import { describe, expect, test } from "bun:test";
import type { DurableEventEnvelope } from "@unharness/protocol";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ActivityLine, ActivityStepItem } from "../components/ActivityLine";
import {
  formatProgressPreviewLine,
  groupActivitySteps,
  parseActivityPayload,
  stripAnsi,
} from "../lib/activity-format";
import {
  type ActivityRow,
  buildLiveTail,
  buildSettledTimeline,
  formatActivitySummary,
} from "../lib/timeline";
import {
  applyDurableEventToThread,
  applyLiveDeltaBatchToThread,
  createEmptyThreadState,
  prependHistoryToThread,
  type ReducibleBackendState,
  reduceBackendEvent,
} from "../state/reducer";

function makeBackendState(): ReducibleBackendState {
  return {
    activeSessionId: "main",
    sessions: {},
    threads: {},
    pendingApprovals: {},
    openQuestions: {},
    dockItems: [],
  };
}

describe("timeline builder and activity line collapsing", () => {
  test("collapses consecutive thinking, tool, and subagent steps into one activity line with duration and detail", () => {
    const events: DurableEventEnvelope[] = [
      {
        event: "run.started",
        data: { seq: 1, ts: "2026-12-14T15:00:00.000Z", run_id: "run_1", trigger: "schedule" },
      },
      {
        event: "subagent.started",
        data: {
          seq: 2,
          ts: "2026-12-14T15:00:01.000Z",
          run_id: "run_1",
          subagent_id: "sub_1",
          label: "Inbox triage",
          tier: "deep",
          model: "deep-v0",
        },
      },
      {
        event: "tool.started",
        data: {
          seq: 3,
          ts: "2026-12-14T15:00:05.000Z",
          run_id: "run_1",
          subagent_id: "sub_1",
          tool_call_id: "tool_1",
          name: "calendar_digest",
          label: "Calendar",
          args_preview: '{"date":"2026-12-14"}',
        },
      },
      {
        event: "tool.completed",
        data: {
          seq: 4,
          ts: "2026-12-14T15:00:25.000Z",
          run_id: "run_1",
          tool_call_id: "tool_1",
          status: "ok",
          summary: "Found 3 meetings",
        },
      },
      {
        event: "subagent.completed",
        data: {
          seq: 5,
          ts: "2026-12-14T15:00:43.000Z",
          run_id: "run_1",
          subagent_id: "sub_1",
          status: "ok",
          summary: "Triaged inbox and calendar",
        },
      },
      {
        event: "message.created",
        data: {
          seq: 6,
          ts: "2026-12-14T15:00:43.000Z",
          message_id: "msg_1",
          role: "assistant",
          origin: "schedule",
          parts: [
            { type: "thinking", text: "Summarizing morning schedule." },
            { type: "text", text: "Good morning! You have 3 meetings." },
          ],
        },
      },
      {
        event: "run.finished",
        data: { seq: 7, ts: "2026-12-14T15:00:44.000Z", run_id: "run_1", status: "completed" },
      },
    ];

    const result = buildSettledTimeline(events);
    expect(result.trailingOpenActivity).toBe(false);
    expect(result.rows).toHaveLength(2);

    const activity = result.rows[0];
    expect(activity?.kind).toBe("activity");
    if (activity?.kind === "activity") {
      expect(activity.steps).toHaveLength(3);
      expect(activity.steps.map((s) => s.kind)).toEqual(["subagent", "tool", "thinking"]);
      expect(activity.summary).toContain("Inbox triage, Calendar, Thinking");
      expect(activity.summary).toContain("42s");
      expect(activity.summary).toContain("3 steps");
      expect(activity.steps[1]?.detail?.argsPreview).toBe('{"date":"2026-12-14"}');
      expect(activity.steps[1]?.detail?.summary).toBe("Found 3 meetings");
      expect(activity.steps[2]?.detail?.thinkingText).toBe("Summarizing morning schedule.");
    }

    const message = result.rows[1];
    expect(message?.kind).toBe("message");
    if (message?.kind === "message") {
      expect(message.origin).toBe("schedule");
      expect(message.text).toBe("Good morning! You have 3 meetings.");
      // Covers trailing non-visual run.finished at seq 7 so scrolling to bottom clears unread.
      expect(message.endSeq).toBe(7);
      expect(message.timestamp).toBe("2026-12-14T15:00:43.000Z");
    }
  });

  test("merges live tool.progress and message.partial thinking into trailing open activity without duplicating final message", () => {
    const events: DurableEventEnvelope[] = [
      {
        event: "tool.started",
        data: {
          seq: 19,
          ts: "2026-12-14T15:01:00.000Z",
          run_id: "run_5",
          tool_call_id: "tool_5",
          name: "sync_notes",
          label: "Sync offline notes",
          args_preview: '{"since_seq":10}',
        },
      },
    ];

    const settled = buildSettledTimeline(events);
    expect(settled.trailingOpenActivity).toBe(true);
    const trailing = settled.rows[0];
    expect(trailing?.kind).toBe("activity");

    const live = buildLiveTail(
      {
        msg_5: {
          message_id: "msg_5",
          run_id: "run_5",
          parts: [
            { type: "thinking", text: "Reconciling missed offline updates." },
            { type: "text", text: "Syncing notes while offline: 3 of 5 folders processed..." },
          ],
        },
      },
      {
        tool_5: { tool_call_id: "tool_5", run_id: "run_5", text: "Processed 3/5 note folders" },
      },
      trailing?.kind === "activity" ? trailing : null,
    );

    expect(live.mergedActivity?.steps.map((s) => s.kind)).toEqual(["tool", "thinking"]);
    expect(live.mergedActivity?.active).toBe(true);
    expect(live.mergedActivity?.summary).toContain("Processed 3/5 note folders");
    expect(live.draftRows).toHaveLength(1);
    expect(live.draftRows[0]?.live).toBe(true);

    // Reducer ignores stale message.partial / text.delta once durable message.created exists.
    let state = makeBackendState();
    state = reduceBackendEvent(state, {
      stream: "session",
      sessionId: "main",
      epoch: "ep_1",
      event: {
        known: true,
        durable: false,
        event: "message.partial",
        data: {
          run_id: "run_5",
          message_id: "msg_5",
          parts: [{ type: "text", text: "Partial content" }],
        },
      },
    });
    expect(state.threads.main?.drafts.msg_5).toBeDefined();

    state = reduceBackendEvent(state, {
      stream: "session",
      sessionId: "main",
      epoch: "ep_1",
      event: {
        known: true,
        durable: true,
        event: "message.created",
        data: {
          seq: 20,
          ts: "2026-12-14T15:01:05.000Z",
          message_id: "msg_5",
          role: "assistant",
          origin: "user",
          parts: [{ type: "text", text: "Final synced message." }],
        },
      },
    });
    expect(state.threads.main?.drafts.msg_5).toBeUndefined();

    // Late/replayed partial for already-finalized message_id is ignored (zero duplication).
    state = reduceBackendEvent(state, {
      stream: "session",
      sessionId: "main",
      epoch: "ep_1",
      event: {
        known: true,
        durable: false,
        event: "message.partial",
        data: {
          run_id: "run_5",
          message_id: "msg_5",
          parts: [{ type: "text", text: "Stale partial" }],
        },
      },
    });
    expect(state.threads.main?.drafts.msg_5).toBeUndefined();
  });

  test("prepends older history events in ascending seq order without duplicates and updates hasMoreHistory", () => {
    let thread = createEmptyThreadState("main");
    thread = applyDurableEventToThread(
      thread,
      {
        event: "message.created",
        data: {
          seq: 101,
          ts: "2026-12-14T15:01:00.000Z",
          message_id: "msg_101",
          role: "user",
          origin: "user",
          parts: [{ type: "text", text: "Newer" }],
        },
      },
      "ep_lt",
    );
    thread = { ...thread, hasMoreHistory: true };

    const olderPage: DurableEventEnvelope[] = [
      {
        event: "message.created",
        data: {
          seq: 50,
          ts: "2026-12-14T15:00:10.000Z",
          message_id: "msg_50",
          role: "user",
          origin: "user",
          parts: [{ type: "text", text: "Older" }],
        },
      },
      // Overlapping seq 101 should be deduplicated.
      {
        event: "message.created",
        data: {
          seq: 101,
          ts: "2026-12-14T15:01:00.000Z",
          message_id: "msg_101",
          role: "user",
          origin: "user",
          parts: [{ type: "text", text: "Duplicate" }],
        },
      },
    ];

    const updated = prependHistoryToThread(thread, olderPage, true);
    expect(updated.events.map((e) => e.data.seq)).toEqual([50, 101]);
    expect(updated.hasMoreHistory).toBe(true);

    const earliest = prependHistoryToThread(
      updated,
      [
        {
          event: "message.created",
          data: {
            seq: 1,
            ts: "2026-12-14T15:00:00.000Z",
            message_id: "msg_1",
            role: "user",
            origin: "user",
            parts: [{ type: "text", text: "First" }],
          },
        },
      ],
      false,
    );
    expect(earliest.events.map((e) => e.data.seq)).toEqual([1, 50, 101]);
    expect(earliest.hasMoreHistory).toBe(false);
  });

  test("applies coalesced live delta batches in a single pass", () => {
    const thread = createEmptyThreadState("main");
    const next = applyLiveDeltaBatchToThread(thread, [
      { kind: "thinking", run_id: "run_1", message_id: "msg_1", delta: "Planning " },
      { kind: "thinking", run_id: "run_1", message_id: "msg_1", delta: "response." },
      { kind: "text", run_id: "run_1", message_id: "msg_1", delta: "Hello " },
      { kind: "text", run_id: "run_1", message_id: "msg_1", delta: "world!" },
      { kind: "tool_progress", tool_call_id: "tool_1", run_id: "run_1", text: "50%" },
    ]);

    expect(next.drafts.msg_1?.parts).toEqual([
      { type: "thinking", text: "Planning response." },
      { type: "text", text: "Hello world!" },
    ]);
    expect(next.toolProgress.tool_1?.text).toBe("50%");
  });

  test("omits redundant 1 step suffix for single-step activity summaries while preserving N steps for multi-step", () => {
    expect(
      formatActivitySummary(
        [
          {
            id: "thinking:1",
            kind: "thinking",
            label: "Thinking",
            status: "ok",
            detail: { thinkingText: "**Researching Kitchen Shears**" },
          },
        ],
        false,
      ),
    ).toBe("Thinking");

    expect(
      formatActivitySummary(
        [
          {
            id: "tool:1",
            kind: "tool",
            label: "web_search",
            status: "ok",
            startedAt: "2026-12-16T03:00:00.000Z",
            completedAt: "2026-12-16T03:00:05.000Z",
            detail: { name: "web_search", summary: "Found 5 results" },
          },
        ],
        false,
      ),
    ).toBe("web_search · 5s");

    expect(
      formatActivitySummary(
        [
          {
            id: "thinking:1",
            kind: "thinking",
            label: "Thinking",
            status: "ok",
            startedAt: "2026-12-16T03:00:00.000Z",
            completedAt: "2026-12-16T03:00:01.000Z",
          },
          {
            id: "tool:1",
            kind: "tool",
            label: "web_search",
            status: "ok",
            startedAt: "2026-12-16T03:00:01.000Z",
            completedAt: "2026-12-16T03:00:06.000Z",
          },
        ],
        false,
      ),
    ).toBe("Thinking, web_search · 6s · 2 steps");
  });

  test("ActivityLine flattens single-step detail inline, renders thinkingText via MarkdownContent, and preserves multi-step list", () => {
    const singleThinkingRow: ActivityRow = {
      kind: "activity",
      key: "activity:1",
      startSeq: 1,
      endSeq: 1,
      active: false,
      summary: "Thinking",
      steps: [
        {
          id: "thinking:m1:0",
          kind: "thinking",
          label: "Thinking",
          status: "ok",
          detail: {
            thinkingText: "**Researching Kitchen Shears**\n\n<script>alert(1)</script>",
          },
        },
      ],
    };

    const collapsedHtml = renderToStaticMarkup(
      createElement(ActivityLine, { row: singleThinkingRow }),
    );
    expect(collapsedHtml).toContain('aria-expanded="false"');
    expect(collapsedHtml).toContain("Thinking");
    expect(collapsedHtml).not.toContain("1 step");
    expect(collapsedHtml).not.toContain("data-activity-step-detail");

    const expandedHtml = renderToStaticMarkup(
      createElement(ActivityLine, { row: singleThinkingRow, defaultExpanded: true }),
    );
    expect(expandedHtml).toContain('aria-expanded="true"');
    expect(expandedHtml).toContain('data-activity-step-detail="thinking:m1:0"');
    expect(expandedHtml).not.toContain("data-activity-steps");
    expect(expandedHtml).not.toContain("data-activity-step=");
    expect(expandedHtml).toContain(
      '<strong class="font-semibold">Researching Kitchen Shears</strong>',
    );
    expect(expandedHtml).not.toContain("<script>");
    expect(expandedHtml).not.toContain("alert(1)");

    const emptySingleRow: ActivityRow = {
      kind: "activity",
      key: "activity:2",
      startSeq: 2,
      endSeq: 2,
      active: false,
      summary: "Ping",
      steps: [
        {
          id: "tool:ping",
          kind: "tool",
          label: "Ping",
          status: "ok",
        },
      ],
    };

    const emptySingleHtml = renderToStaticMarkup(
      createElement(ActivityLine, { row: emptySingleRow, defaultExpanded: true }),
    );
    expect(emptySingleHtml).toContain('disabled=""');
    expect(emptySingleHtml).not.toContain("aria-expanded");
    expect(emptySingleHtml).not.toContain("data-activity-step-detail");
    expect(emptySingleHtml).toContain("Ping");

    const multiStepRow: ActivityRow = {
      kind: "activity",
      key: "activity:3",
      startSeq: 3,
      endSeq: 5,
      active: false,
      summary: "Thinking, web_search · 5s · 2 steps",
      steps: [
        {
          id: "thinking:m2:0",
          kind: "thinking",
          label: "Thinking",
          status: "ok",
          detail: { thinkingText: "Checking sources." },
        },
        {
          id: "tool:search",
          kind: "tool",
          label: "web_search",
          status: "ok",
          detail: { name: "web_search", summary: "Found 5 results" },
        },
      ],
    };

    const multiExpandedHtml = renderToStaticMarkup(
      createElement(ActivityLine, { row: multiStepRow, defaultExpanded: true }),
    );
    expect(multiExpandedHtml).toContain('data-activity-steps="true"');
    expect(multiExpandedHtml).toContain('data-activity-step="thinking"');
    expect(multiExpandedHtml).toContain('data-activity-step="tool"');
    expect(multiExpandedHtml).not.toContain("data-activity-step-detail");
  });

  test("ActivityLine auto-formats JSON and [host=...] prefixed JSON with collapse toggle for long payloads", () => {
    const prefixed = parseActivityPayload('[host=acme server=mac_host]\n{"ok":true,"items":[1,2]}');
    expect(prefixed.kind).toBe("json");
    if (prefixed.kind === "json") {
      expect(prefixed.header).toBe("[host=acme server=mac_host]");
      expect(prefixed.formatted).toBe('{\n  "ok": true,\n  "items": [\n    1,\n    2\n  ]\n}');
    }

    const plainText = parseActivityPayload("Found 3 meetings");
    expect(plainText).toEqual({ kind: "text", text: "Found 3 meetings" });

    const longObj: Record<string, number> = {};
    for (let i = 1; i <= 15; i += 1) {
      longObj[`field_${i}`] = i;
    }

    const jsonRow: ActivityRow = {
      kind: "activity",
      key: "activity:json",
      startSeq: 10,
      endSeq: 11,
      active: false,
      summary: "mcp_call · 2s",
      steps: [
        {
          id: "tool:mcp_1",
          kind: "tool",
          label: "mcp_call",
          status: "ok",
          detail: {
            name: "mcp_call",
            argsPreview: '{"query":"calendar","limit":5}',
            summary: `[host=acme server=mac_host]\n${JSON.stringify(longObj)}`,
          },
        },
      ],
    };

    const html = renderToStaticMarkup(
      createElement(ActivityLine, { row: jsonRow, defaultExpanded: true }),
    );
    expect(html).toContain('data-activity-payload="args"');
    expect(html).toContain('data-activity-payload="summary"');
    expect(html).toContain('data-activity-json="true"');
    expect(html).toContain('data-activity-json-header="true"');
    expect(html).toContain("[host=acme server=mac_host]");
    expect(html).toContain('data-activity-json-collapsed="true"');
    expect(html).toContain('data-activity-json-toggle="true"');
    expect(html).toContain("Show all 17 lines");
    expect(html).toContain('data-activity-copy="true"');
  });

  test("ActivityLine strips ANSI escape codes, styles multi-line tool.progress as scrollable log, and distinguishes error/denied/canceled steps with Copy", () => {
    const rawAnsi =
      "\u001b[32mPASS\u001b[0m tests/app.test.ts\n\u001b[31mFAIL\u001b[0m tests/auth.test.ts";
    expect(stripAnsi(rawAnsi)).toBe("PASS tests/app.test.ts\nFAIL tests/auth.test.ts");
    expect(formatProgressPreviewLine(rawAnsi)).toBe("FAIL tests/auth.test.ts");

    const progressSummary = formatActivitySummary(
      [
        {
          id: "tool:test_run",
          kind: "tool",
          label: "bun test",
          status: "running",
          detail: { progress: rawAnsi },
        },
      ],
      true,
    );
    expect(progressSummary).toBe("bun test · FAIL tests/auth.test.ts");
    expect(progressSummary).not.toContain("\u001b[");

    const errorRow: ActivityRow = {
      kind: "activity",
      key: "activity:err",
      startSeq: 20,
      endSeq: 21,
      active: false,
      summary: "run_tests · 3s",
      steps: [
        {
          id: "tool:test_run",
          kind: "tool",
          label: "run_tests",
          status: "error",
          detail: {
            name: "run_tests",
            progress: rawAnsi,
            summary: "\u001b[31mError:\u001b[0m 1 test failed",
          },
        },
      ],
    };

    const errorHtml = renderToStaticMarkup(
      createElement(ActivityLine, { row: errorRow, defaultExpanded: true }),
    );
    expect(errorHtml).toContain('data-step-status-badge="error"');
    expect(errorHtml).toContain('data-activity-alert="error"');
    expect(errorHtml).toContain('data-activity-progress="log"');
    expect(errorHtml).toContain("max-h-48 overflow-auto");
    expect(errorHtml).toContain("PASS tests/app.test.ts\nFAIL tests/auth.test.ts");
    expect(errorHtml).toContain("Error: 1 test failed");
    expect(errorHtml).not.toContain("\u001b[");
    expect(errorHtml).toContain('data-activity-copy="true"');

    for (const status of ["denied", "canceled"] as const) {
      const statusHtml = renderToStaticMarkup(
        createElement(ActivityStepItem, {
          step: {
            id: `tool:${status}`,
            kind: "tool",
            label: "send_email",
            status,
            detail: { summary: `Tool was ${status}` },
          },
          defaultOpen: true,
        }),
      );
      expect(statusHtml).toContain(`data-step-status-badge="${status}"`);
      expect(statusHtml).toContain(`data-activity-alert="${status}"`);
      expect(statusHtml).toContain('data-activity-copy="true"');
    }
  });

  test("preserves subagent_id on tool steps and nests child tools under their parent subagent in ActivityLine", () => {
    const events: DurableEventEnvelope[] = [
      {
        event: "subagent.started",
        data: {
          seq: 1,
          ts: "2026-12-16T10:00:00.000Z",
          subagent_id: "sub_alpha",
          label: "Research agent",
          tier: "deep",
        },
      },
      {
        event: "tool.started",
        data: {
          seq: 2,
          ts: "2026-12-16T10:00:01.000Z",
          subagent_id: "sub_alpha",
          tool_call_id: "tool_child",
          name: "web_search",
          label: "Web Search",
          args_preview: '{"q":"usp"}',
        },
      },
      {
        event: "tool.completed",
        data: {
          seq: 3,
          ts: "2026-12-16T10:00:03.000Z",
          tool_call_id: "tool_child",
          status: "ok",
          summary: "5 hits",
        },
      },
      {
        event: "tool.started",
        data: {
          seq: 4,
          ts: "2026-12-16T10:00:04.000Z",
          subagent_id: "sub_missing",
          tool_call_id: "tool_orphan",
          name: "read_file",
          label: "Orphan Tool",
          args_preview: "{}",
        },
      },
      {
        event: "subagent.completed",
        data: {
          seq: 5,
          ts: "2026-12-16T10:00:06.000Z",
          subagent_id: "sub_alpha",
          status: "ok",
          summary: "Research complete",
        },
      },
    ];

    const timeline = buildSettledTimeline(events);
    const activity = timeline.rows[0];
    expect(activity?.kind).toBe("activity");
    if (activity?.kind !== "activity") return;

    const childStep = activity.steps.find((s) => s.id === "tool:tool_child");
    expect(childStep?.subagentId).toBe("sub_alpha");

    const grouped = groupActivitySteps(activity.steps);
    expect(grouped).toHaveLength(2);
    expect(grouped[0]?.step.id).toBe("subagent:sub_alpha");
    expect(grouped[0]?.children.map((c) => c.id)).toEqual(["tool:tool_child"]);
    expect(grouped[1]?.step.id).toBe("tool:tool_orphan");

    // Top-level expanded list has the subagent and orphan tool, NOT the nested child tool flattened.
    const topHtml = renderToStaticMarkup(
      createElement(ActivityLine, { row: activity, defaultExpanded: true }),
    );
    expect(topHtml).toContain("Research agent");
    expect(topHtml).toContain("1 tool");
    expect(topHtml).toContain("Orphan Tool");
    expect(topHtml).not.toContain("Web Search");

    // Expanding the subagent step reveals its nested child tool list.
    const firstGroup = grouped[0];
    expect(firstGroup).toBeDefined();
    if (!firstGroup) return;
    const subagentExpandedHtml = renderToStaticMarkup(
      createElement(ActivityStepItem, {
        step: firstGroup.step,
        childrenSteps: firstGroup.children,
        defaultOpen: true,
      }),
    );
    expect(subagentExpandedHtml).toContain('data-subagent-steps="sub_alpha"');
    expect(subagentExpandedHtml).toContain("Web Search");
  });

  test("preserves thinking step identity across live draft -> settled and keeps controlled ActivityLine steps open when growing from 1 to 2+ steps", () => {
    const liveTail = buildLiveTail(
      {
        msg_think: {
          message_id: "msg_think",
          run_id: "run_1",
          parts: [{ type: "thinking", text: "Evaluating options carefully." }],
        },
      },
      {},
      null,
    );
    expect(liveTail.mergedActivity).not.toBeNull();
    const liveStep = liveTail.mergedActivity?.steps[0];
    expect(liveStep?.id).toBe("thinking:msg_think:0");

    const settled = buildSettledTimeline([
      {
        event: "tool.started",
        data: {
          seq: 10,
          ts: "2026-12-16T10:00:00.000Z",
          tool_call_id: "tc_1",
          name: "search",
          label: "Search",
          args_preview: '{"q":"status"}',
        },
      },
      {
        event: "message.created",
        data: {
          seq: 11,
          ts: "2026-12-16T10:00:01.000Z",
          message_id: "msg_think",
          role: "assistant",
          origin: "user",
          parts: [
            { type: "thinking", text: "Evaluating options carefully." },
            { type: "text", text: "Done." },
          ],
        },
      },
    ]);

    const settledActivity = settled.rows.find((row) => row.kind === "activity");
    expect(settledActivity?.kind).toBe("activity");
    if (settledActivity?.kind !== "activity") return;

    const settledThinkingStep = settledActivity.steps.find((s) => s.kind === "thinking");
    expect(settledThinkingStep?.id).toBe(liveStep?.id);

    // Controlled ActivityLine preserves the expanded thinking step when transitioning to multi-step.
    const openStepIds = new Set<string>(liveStep ? [liveStep.id] : []);
    const multiStepHtml = renderToStaticMarkup(
      createElement(ActivityLine, {
        row: settledActivity,
        expanded: true,
        openStepIds,
      }),
    );
    expect(multiStepHtml).toContain('data-activity-steps="true"');
    expect(multiStepHtml).toContain('data-activity-step-detail="thinking:msg_think:0"');
    expect(multiStepHtml).toContain("Evaluating options carefully.");
    expect(multiStepHtml).not.toContain('data-activity-step-detail="tool:tc_1"');
  });
});
