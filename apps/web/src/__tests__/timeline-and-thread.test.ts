import { describe, expect, test } from "bun:test";
import type { DurableEventEnvelope } from "@unharness/protocol";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ActivityLine } from "../components/ActivityLine";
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
});
