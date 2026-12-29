import { describe, expect, test } from "bun:test";
import type { DurableEventEnvelope } from "@unharness/protocol";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ActivityLine, ActivityStepItem } from "../components/ActivityLine";
import { InlineCardPreview } from "../components/CardArtifactView";
import { SettingsView } from "../components/SettingsView";
import { ThreadView } from "../components/ThreadView";
import {
  extractStepOutcomeChips,
  formatProgressPreviewLine,
  groupActivitySteps,
  parseActivityPayload,
  stripAnsi,
} from "../lib/activity-format";
import { buildSessionArtifactIndex, buildSessionLinkIndex } from "../lib/artifact-index";
import { searchTimelineRows } from "../lib/search";
import {
  type ActivityRow,
  buildLiveTail,
  buildSettledTimeline,
  formatActivitySummary,
} from "../lib/timeline";
import { canEscapeDismissUnread } from "../lib/useShellEnvironment";
import {
  computeDisclosureFollowScroll,
  DISCLOSURE_TOP_PADDING_PX,
  evaluateScrollPinState,
  findFirstUnreadRowIndex,
  PIN_REENGAGE_THRESHOLD_PX,
  reduceUnreadDividerAfterSeq,
  UNPIN_THRESHOLD_PX,
} from "../lib/useThreadScrollWindow";
import {
  applyDurableEventToThread,
  applyLiveDeltaBatchToThread,
  createEmptyThreadState,
  MAX_PERSISTED_THREAD_EVENTS,
  prependHistoryToThread,
  type ReducibleBackendState,
  reduceBackendEvent,
  trimThreadEventsToTail,
} from "../state/reducer";
import { toPersistedThreadRecord } from "../state/store";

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

  test("caps persisted thread events and trims over-grown threads while preserving hasMoreHistory", () => {
    let thread = createEmptyThreadState("main");
    const total = MAX_PERSISTED_THREAD_EVENTS + 50;
    for (let seq = 1; seq <= total; seq += 1) {
      thread = applyDurableEventToThread(
        thread,
        {
          event: "message.created",
          data: {
            seq,
            ts: `2026-12-16T00:00:${String(seq % 60).padStart(2, "0")}.000Z`,
            message_id: `msg_${seq}`,
            role: seq % 2 === 0 ? "assistant" : "user",
            origin: "user",
            parts: [{ type: "text", text: `Message ${seq}` }],
          },
        },
        "ep_cap",
      );
    }

    const persisted = toPersistedThreadRecord("home", thread);
    expect(persisted.events).toHaveLength(MAX_PERSISTED_THREAD_EVENTS);
    expect(persisted.events[0]?.data.seq).toBe(51);
    expect(persisted.events.at(-1)?.data.seq).toBe(total);

    const trimmed = trimThreadEventsToTail(thread, MAX_PERSISTED_THREAD_EVENTS);
    expect(trimmed.events).toHaveLength(MAX_PERSISTED_THREAD_EVENTS);
    expect(trimmed.events[0]?.data.seq).toBe(51);
    expect(trimmed.hasMoreHistory).toBe(true);
    // Already bounded threads return the exact same object reference.
    expect(trimThreadEventsToTail(trimmed, MAX_PERSISTED_THREAD_EVENTS)).toBe(trimmed);
  });

  test("incremental buildSettledTimeline matches full rebuild across live tail appends and message.deleted", () => {
    const stream: DurableEventEnvelope[] = [
      {
        event: "message.created",
        data: {
          seq: 1,
          ts: "2026-12-16T01:00:00.000Z",
          message_id: "m1",
          role: "user",
          origin: "user",
          parts: [{ type: "text", text: "Check https://example.com/a" }],
        },
      },
      {
        event: "tool.started",
        data: {
          seq: 2,
          ts: "2026-12-16T01:00:01.000Z",
          run_id: "r1",
          tool_call_id: "tc1",
          name: "read_file",
          label: "Read notes",
        },
      },
      {
        event: "artifact.created",
        data: {
          seq: 3,
          ts: "2026-12-16T01:00:02.000Z",
          artifact_id: "art_inc",
          kind: "markdown",
          title: "Notes.md",
          mime_type: "text/markdown",
          byte_size: 128,
        },
      },
      {
        event: "tool.completed",
        data: {
          seq: 4,
          ts: "2026-12-16T01:00:03.000Z",
          run_id: "r1",
          tool_call_id: "tc1",
          status: "ok",
          summary: "Done",
        },
      },
      {
        event: "message.created",
        data: {
          seq: 5,
          ts: "2026-12-16T01:00:04.000Z",
          message_id: "m2",
          role: "assistant",
          origin: "proactive",
          parts: [
            { type: "text", text: "Here are the notes." },
            { type: "artifact", artifact_id: "art_inc" },
          ],
        },
      },
      {
        event: "message.feedback",
        data: {
          seq: 6,
          ts: "2026-12-16T01:00:05.000Z",
          message_id: "m2",
          rating: "up",
        },
      },
      {
        event: "message.deleted",
        data: {
          seq: 7,
          ts: "2026-12-16T01:00:06.000Z",
          message_id: "m2",
        },
      },
    ];

    let growing: DurableEventEnvelope[] = [];
    for (const env of stream) {
      growing = [...growing, env];
      const incremental = buildSettledTimeline(growing);
      // Compare against a fresh array of cloned envelopes to force a full non-cached build.
      const freshFull = buildSettledTimeline(
        growing.map((e) => ({ ...e })) as DurableEventEnvelope[],
      );
      expect(incremental).toEqual(freshFull);
    }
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
    // Redundant duplicate detail.name matching step.label is omitted.
    expect(html).not.toContain('<div class="font-mono text-[var(--text-muted)]">mcp_call</div>');
  });

  test("ActivityLine collapses long plain-text summaries, highlights unified diffs, and shows artifact byte size", () => {
    const diffText = [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1,3 +1,12 @@",
      "-const oldVal = 1;",
      ...Array.from({ length: 12 }, (_, i) => `+const line_${i} = ${i};`),
    ].join("\n");
    const parsedDiff = parseActivityPayload(diffText);
    expect(parsedDiff.kind).toBe("diff");

    const diffRow: ActivityRow = {
      kind: "activity",
      key: "activity:diff",
      startSeq: 20,
      endSeq: 21,
      active: false,
      summary: "git_inspect · 1s",
      steps: [
        {
          id: "tool:diff_1",
          kind: "tool",
          label: "Inspect diff",
          status: "ok",
          detail: {
            name: "git_inspect",
            summary: diffText,
          },
        },
      ],
    };

    const diffHtml = renderToStaticMarkup(
      createElement(ActivityLine, { row: diffRow, defaultExpanded: true }),
    );
    expect(diffHtml).toContain('data-activity-diff="true"');
    expect(diffHtml).toContain('data-activity-json-collapsed="true"');
    expect(diffHtml).toContain("Show all 17 lines");
    expect(diffHtml).toContain("git_inspect");

    const longLogLines = Array.from(
      { length: 12 },
      (_, i) => `2026-12-17 INFO worker line ${i + 1}`,
    ).join("\n");
    const textRow: ActivityRow = {
      kind: "activity",
      key: "activity:text",
      startSeq: 22,
      endSeq: 23,
      active: false,
      summary: "homelab_docker_logs · 1s",
      steps: [
        {
          id: "tool:logs_1",
          kind: "tool",
          label: "homelab_docker_logs",
          status: "ok",
          detail: {
            name: "homelab_docker_logs",
            summary: longLogLines,
            artifactId: "art_logs_1",
          },
        },
      ],
    };

    const textHtml = renderToStaticMarkup(
      createElement(ActivityLine, {
        row: textRow,
        defaultExpanded: true,
        artifacts: {
          art_logs_1: {
            artifactId: "art_logs_1",
            title: "homelab_docker_logs output",
            kind: "text",
            mimeType: "text/plain; charset=utf-8",
            byteSize: 8192,
          },
        },
        onOpenArtifact: () => {},
      }),
    );
    expect(textHtml).toContain('data-activity-text-collapsed="true"');
    expect(textHtml).toContain('data-activity-text-toggle="true"');
    expect(textHtml).toContain("Show all 12 lines");
    expect(textHtml).toContain("Open homelab_docker_logs output");
    expect(textHtml).toContain("8.0 KB");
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

  test("message.deleted removes messages from timeline, search, and exclusively-referenced artifacts/links while preserving shared ones", () => {
    const events: DurableEventEnvelope[] = [
      {
        event: "artifact.created",
        data: {
          seq: 1,
          ts: "2026-12-16T10:00:00.000Z",
          artifact_id: "art_only_deleted",
          message_id: "msg_asst_deleted",
          kind: "markdown",
          title: "Private Draft",
          mime_type: "text/markdown",
          byte_size: 42,
        },
      },
      {
        event: "artifact.created",
        data: {
          seq: 2,
          ts: "2026-12-16T10:00:01.000Z",
          artifact_id: "art_shared",
          message_id: "msg_asst_deleted",
          kind: "markdown",
          title: "Shared Report",
          mime_type: "text/markdown",
          byte_size: 64,
        },
      },
      {
        event: "artifact.created",
        data: {
          seq: 3,
          ts: "2026-12-16T10:00:02.000Z",
          artifact_id: "art_snapshot_omitted",
          message_id: "msg_omitted_from_snapshot",
          kind: "text",
          title: "Omitted Msg Attachment",
          mime_type: "text/plain",
          byte_size: 16,
        },
      },
      {
        event: "message.created",
        data: {
          seq: 4,
          ts: "2026-12-16T10:00:03.000Z",
          message_id: "msg_user_keep",
          role: "user",
          origin: "user",
          parts: [{ type: "text", text: "Keep this prompt with https://keep.example.com" }],
        },
      },
      {
        event: "message.created",
        data: {
          seq: 5,
          ts: "2026-12-16T10:00:04.000Z",
          message_id: "msg_asst_deleted",
          role: "assistant",
          origin: "user",
          parts: [
            {
              type: "text",
              text: "Secret needle with https://deleted-only.example.com and https://shared.example.com",
            },
            { type: "artifact", artifact_id: "art_only_deleted" },
            { type: "artifact", artifact_id: "art_shared" },
          ],
        },
      },
      {
        event: "message.created",
        data: {
          seq: 6,
          ts: "2026-12-16T10:00:05.000Z",
          message_id: "msg_asst_keep",
          role: "assistant",
          origin: "user",
          parts: [
            { type: "text", text: "Surviving reply with https://shared.example.com" },
            { type: "artifact", artifact_id: "art_shared" },
          ],
        },
      },
      {
        event: "message.deleted",
        data: {
          seq: 7,
          ts: "2026-12-16T10:00:06.000Z",
          message_id: "msg_asst_deleted",
        },
      },
      {
        event: "message.deleted",
        data: {
          seq: 8,
          ts: "2026-12-16T10:00:07.000Z",
          message_id: "msg_omitted_from_snapshot",
        },
      },
    ];

    const timeline = buildSettledTimeline(events);
    expect(timeline.rows.map((r) => (r.kind === "message" ? r.messageId : r.kind))).toEqual([
      "msg_user_keep",
      "msg_asst_keep",
    ]);
    // Last surviving row's endSeq advances across message.deleted tombstones for read cursor tracking.
    expect(timeline.rows[1]?.endSeq).toBe(8);

    // Exclusively-referenced artifacts (both inline and snapshot-omitted) disappear; shared survives.
    expect(Object.keys(timeline.artifacts)).toEqual(["art_shared"]);
    const artifactIndex = buildSessionArtifactIndex(timeline.rows, timeline.artifacts);
    expect(artifactIndex.map((entry) => entry.artifact.artifactId)).toEqual(["art_shared"]);

    // Links only in deleted messages disappear; shared and surviving links stay.
    const linkIndex = buildSessionLinkIndex(timeline.rows);
    expect(linkIndex.map((entry) => entry.href)).toEqual([
      "https://shared.example.com/",
      "https://keep.example.com/",
    ]);

    // In-thread search no longer matches deleted message text or deleted-only artifact title.
    expect(searchTimelineRows(timeline.rows, "Secret needle", timeline.artifacts)).toHaveLength(0);
    expect(searchTimelineRows(timeline.rows, "Private Draft", timeline.artifacts)).toHaveLength(0);
    expect(searchTimelineRows(timeline.rows, "Surviving reply", timeline.artifacts)).toHaveLength(
      1,
    );
  });

  test("ThreadView declutters assistant actions into Copy, overflow (⋯), timestamp and exposes overflow trigger on artifact-only, user, and system rows", () => {
    const events: DurableEventEnvelope[] = [
      {
        event: "artifact.created",
        data: {
          seq: 1,
          ts: "2026-12-16T10:00:00.000Z",
          artifact_id: "art_only",
          message_id: "msg_asst_art_only",
          kind: "text",
          title: "Standalone Artifact",
          mime_type: "text/plain",
          byte_size: 12,
          inline_preview: "hello",
        },
      },
      {
        event: "message.created",
        data: {
          seq: 2,
          ts: "2026-12-16T10:00:01.000Z",
          message_id: "msg_asst_prose",
          role: "assistant",
          origin: "user",
          parts: [{ type: "text", text: "Hello **world**" }],
        },
      },
      {
        event: "message.created",
        data: {
          seq: 3,
          ts: "2026-12-16T10:00:02.000Z",
          message_id: "msg_asst_art_only",
          role: "assistant",
          origin: "user",
          parts: [{ type: "artifact", artifact_id: "art_only" }],
        },
      },
      {
        event: "message.created",
        data: {
          seq: 4,
          ts: "2026-12-16T10:00:03.000Z",
          message_id: "msg_user_settled",
          role: "user",
          origin: "user",
          parts: [{ type: "text", text: "User prompt" }],
        },
      },
      {
        event: "message.created",
        data: {
          seq: 5,
          ts: "2026-12-16T10:00:04.000Z",
          message_id: "msg_sys_status",
          role: "system",
          origin: "user",
          parts: [{ type: "text", text: "System status" }],
        },
      },
    ];

    const settled = buildSettledTimeline(events);
    const html = renderToStaticMarkup(
      createElement(ThreadView, {
        backendId: "test",
        origin: "http://127.0.0.1:4174",
        sessionId: "main",
        session: undefined,
        thread: { ...createEmptyThreadState("main"), events },
        settledResult: settled,
        canSend: true,
        scrollContainerRef: { current: null },
        onQuote: () => {},
        onDeleteMessage: () => {},
      }),
    );

    // Inline assistant row keeps Copy and overflow trigger; Quote, Copy MD & Share are tucked into overflow.
    expect(html).toContain('data-testid="copy-message-button"');
    expect(html).not.toContain('data-testid="quote-message-button"');
    expect(html).toContain('data-testid="message-overflow-button"');
    expect(html).not.toContain('data-testid="copy-markdown-button"');
    expect(html).not.toContain('data-testid="share-message-button"');
    // No permanent mobile action bar rendered at rest on user or system rows.
    expect(html).not.toContain('data-testid="user-message-actions"');
    expect(html).not.toContain('data-testid="system-message-actions"');
    // Artifact-only assistant message still gets message-actions (with overflow trigger + permalink timestamp).
    const actionBarCount = html.match(/data-testid="message-actions"/g)?.length ?? 0;
    expect(actionBarCount).toBe(2);
    expect(html).toContain('href="/s/main/msg_asst_prose"');
    expect(html).toContain('href="/s/main/msg_asst_art_only"');
    expect(html.match(/data-testid="message-link"/g)?.length).toBe(2);
    // All 4 settled rows (prose assistant, artifact-only assistant, user, system) expose an overflow button.
    const overflowBtnCount = html.match(/data-testid="message-overflow-button"/g)?.length ?? 0;
    expect(overflowBtnCount).toBe(4);
  });
});

describe("unread divider lifecycle", () => {
  test("lands on read_seq when unread rows exist and resets on session switch or send", () => {
    const landed = reduceUnreadDividerAfterSeq(null, {
      type: "session_land",
      readSeq: 5,
      lastSeq: 10,
      hasUnreadRow: true,
    });
    expect(landed).toBe(5);

    // Caught-up or non-visual-only landing does not create a divider.
    expect(
      reduceUnreadDividerAfterSeq(null, {
        type: "session_land",
        readSeq: 10,
        lastSeq: 10,
        hasUnreadRow: false,
      }),
    ).toBeNull();
    expect(
      reduceUnreadDividerAfterSeq(null, {
        type: "session_land",
        readSeq: 5,
        lastSeq: 10,
        hasUnreadRow: false,
      }),
    ).toBeNull();

    // Sending a message or explicitly dismissing clears the inline Unread divider.
    expect(reduceUnreadDividerAfterSeq(landed, { type: "message_sent" })).toBeNull();
    expect(reduceUnreadDividerAfterSeq(landed, { type: "dismiss" })).toBeNull();

    // Switching sessions resets the divider.
    expect(reduceUnreadDividerAfterSeq(landed, { type: "session_reset" })).toBeNull();
  });

  test("canEscapeDismissUnread allows bare Esc in thread or composer and yields to layers and other inputs", () => {
    const bareEsc = {
      key: "Escape",
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      defaultPrevented: false,
      isComposing: false,
    };

    expect(
      canEscapeDismissUnread(
        { ...bareEsc, target: { tagName: "DIV" } },
        { overlayOpen: false, searchOpen: false, activeElement: { tagName: "BODY" } },
      ),
    ).toBe(true);

    expect(
      canEscapeDismissUnread(
        { ...bareEsc, target: { id: "composer-input", tagName: "TEXTAREA" } },
        {
          overlayOpen: false,
          searchOpen: false,
          activeElement: { id: "composer-input", tagName: "TEXTAREA" },
        },
      ),
    ).toBe(true);

    // Yields to higher-priority Esc handlers, overlays, search, menus/modals, modifiers, and other inputs.
    expect(
      canEscapeDismissUnread(
        { ...bareEsc, defaultPrevented: true },
        { overlayOpen: false, searchOpen: false },
      ),
    ).toBe(false);
    expect(canEscapeDismissUnread(bareEsc, { overlayOpen: true, searchOpen: false })).toBe(false);
    expect(canEscapeDismissUnread(bareEsc, { overlayOpen: false, searchOpen: true })).toBe(false);
    expect(
      canEscapeDismissUnread(bareEsc, {
        overlayOpen: false,
        searchOpen: false,
        hasActiveLayer: true,
      }),
    ).toBe(false);
    expect(
      canEscapeDismissUnread(
        { ...bareEsc, shiftKey: true },
        { overlayOpen: false, searchOpen: false },
      ),
    ).toBe(false);
    expect(
      canEscapeDismissUnread(
        { ...bareEsc, target: { tagName: "INPUT" } },
        { overlayOpen: false, searchOpen: false, activeElement: { tagName: "INPUT" } },
      ),
    ).toBe(false);
    expect(
      canEscapeDismissUnread(
        { ...bareEsc, target: { id: "draft-editor", tagName: "TEXTAREA" } },
        { overlayOpen: false, searchOpen: false },
      ),
    ).toBe(false);
  });

  test("focus return clears a stale divider only when caught up and preserves unread bookmarks", () => {
    // Still unread (read_seq < last_seq): keep existing bookmark.
    expect(
      reduceUnreadDividerAfterSeq(5, {
        type: "focus_return",
        readSeq: 7,
        lastSeq: 10,
      }),
    ).toBe(5);

    // Caught up (read_seq >= last_seq): clear stale divider.
    expect(
      reduceUnreadDividerAfterSeq(5, {
        type: "focus_return",
        readSeq: 10,
        lastSeq: 10,
      }),
    ).toBeNull();
    expect(
      reduceUnreadDividerAfterSeq(null, {
        type: "focus_return",
        readSeq: 10,
        lastSeq: 10,
      }),
    ).toBeNull();
  });

  test("updates to the new read_seq boundary when unread events arrive while unfocused, but stays put while focused", () => {
    // Focused arrival does not introduce or move the divider.
    expect(
      reduceUnreadDividerAfterSeq(null, {
        type: "events_arrived",
        readSeq: 10,
        prevLastSeq: 10,
        nextLastSeq: 11,
        isFocused: true,
      }),
    ).toBeNull();
    expect(
      reduceUnreadDividerAfterSeq(5, {
        type: "events_arrived",
        readSeq: 10,
        prevLastSeq: 10,
        nextLastSeq: 11,
        isFocused: true,
      }),
    ).toBe(5);

    // Unfocused arrival from caught-up state establishes a fresh divider at read_seq.
    const fresh = reduceUnreadDividerAfterSeq(null, {
      type: "events_arrived",
      readSeq: 10,
      prevLastSeq: 10,
      nextLastSeq: 12,
      isFocused: false,
    });
    expect(fresh).toBe(10);

    // Unfocused arrival with a stale divider updates it to the new read_seq boundary.
    expect(
      reduceUnreadDividerAfterSeq(5, {
        type: "events_arrived",
        readSeq: 10,
        prevLastSeq: 10,
        nextLastSeq: 12,
        isFocused: false,
      }),
    ).toBe(10);

    // Returning focus while those events are still unread keeps the new boundary as a bookmark.
    expect(
      reduceUnreadDividerAfterSeq(fresh, {
        type: "focus_return",
        readSeq: 10,
        lastSeq: 12,
      }),
    ).toBe(10);

    // Non-advancing seq (e.g., read_seq catching up without new events) leaves the divider intact.
    expect(
      reduceUnreadDividerAfterSeq(fresh, {
        type: "events_arrived",
        readSeq: 12,
        prevLastSeq: 12,
        nextLastSeq: 12,
        isFocused: false,
      }),
    ).toBe(10);
  });

  test("ignores context markers, activity, user messages, and extended endSeq when finding the first unread row", () => {
    const events: DurableEventEnvelope[] = [
      {
        id: "ep1:1",
        event: "message.created",
        data: {
          seq: 1,
          ts: "2026-04-01T10:53:00Z",
          message_id: "m_read",
          role: "assistant",
          origin: "user",
          parts: [{ type: "text", text: "Already read reply." }],
        },
      },
      {
        id: "ep1:2",
        event: "run.finished",
        data: {
          seq: 2,
          ts: "2026-04-01T10:53:01Z",
          run_id: "run_1",
          status: "completed",
        },
      },
      {
        id: "ep1:3",
        event: "marker.created",
        data: {
          seq: 3,
          ts: "2026-04-01T11:00:00Z",
          marker_id: "mk_1",
          kind: "context_reset",
          label: "New context",
        },
      },
      {
        id: "ep1:4",
        event: "message.created",
        data: {
          seq: 4,
          ts: "2026-04-01T11:01:00Z",
          message_id: "m_user",
          role: "user",
          origin: "user",
          parts: [{ type: "text", text: "Follow up from another device" }],
        },
      },
      {
        id: "ep1:5",
        event: "tool.started",
        data: {
          seq: 5,
          ts: "2026-04-01T11:01:01Z",
          run_id: "run_2",
          tool_call_id: "tc_1",
          name: "read_file",
          args_preview: "notes.md",
        },
      },
      {
        id: "ep1:6",
        event: "tool.completed",
        data: {
          seq: 6,
          ts: "2026-04-01T11:01:02Z",
          run_id: "run_2",
          tool_call_id: "tc_1",
          status: "ok",
        },
      },
    ];

    const timelineWithoutReply = buildSettledTimeline(events);
    // read_seq=1: trailing run.finished (seq 2), New context marker (seq 3), user message (seq 4),
    // and tool activity (seqs 5..6) must not trigger an Unread divider.
    expect(findFirstUnreadRowIndex(timelineWithoutReply.rows, 1)).toBe(-1);

    // Once an unread assistant message arrives after the marker, the divider targets that message.
    const timelineWithReply = buildSettledTimeline([
      ...events,
      {
        id: "ep1:7",
        event: "message.created",
        data: {
          seq: 7,
          ts: "2026-04-01T11:01:05Z",
          message_id: "m_unread",
          role: "assistant",
          origin: "user",
          parts: [{ type: "text", text: "New unread reply." }],
        },
      },
    ]);
    const idx = findFirstUnreadRowIndex(timelineWithReply.rows, 1);
    expect(idx).toBeGreaterThan(-1);
    expect(timelineWithReply.rows[idx]?.kind).toBe("message");
    if (timelineWithReply.rows[idx]?.kind === "message") {
      expect(timelineWithReply.rows[idx].messageId).toBe("m_unread");
    }
  });

  test("coalesces sequential context markers into a single row across full builds and incremental appends", () => {
    const initial: DurableEventEnvelope[] = [
      {
        id: "ep1:1",
        event: "message.created",
        data: {
          seq: 1,
          ts: "2026-04-01T11:00:00Z",
          message_id: "m_1",
          role: "assistant",
          origin: "user",
          parts: [{ type: "text", text: "Earlier turn." }],
        },
      },
      {
        id: "ep1:2",
        event: "marker.created",
        data: {
          seq: 2,
          ts: "2026-04-01T11:01:00Z",
          marker_id: "mk_1",
          kind: "context_compacted",
        },
      },
      {
        id: "ep1:3",
        event: "run.finished",
        data: {
          seq: 3,
          ts: "2026-04-01T11:01:01Z",
          run_id: "run_1",
          status: "completed",
        },
      },
      {
        id: "ep1:4",
        event: "marker.created",
        data: {
          seq: 4,
          ts: "2026-04-01T11:02:00Z",
          marker_id: "mk_2",
          kind: "context_reset",
        },
      },
    ];

    const full = buildSettledTimeline(initial);
    const fullMarkers = full.rows.filter((row) => row.kind === "marker");
    expect(fullMarkers).toHaveLength(1);
    expect(fullMarkers[0]).toMatchObject({
      kind: "marker",
      key: "marker:mk_1:2",
      startSeq: 2,
      endSeq: 4,
      markerKind: "context_reset",
      label: "New context",
      timestamp: "2026-04-01T11:02:00Z",
    });

    // Incremental tail append of another marker keeps the single coalesced row and advances endSeq.
    const appended: DurableEventEnvelope[] = [
      ...initial,
      {
        id: "ep1:5",
        event: "marker.created",
        data: {
          seq: 5,
          ts: "2026-04-01T11:03:00Z",
          marker_id: "mk_3",
          kind: "context_reset",
        },
      },
    ];
    const incremental = buildSettledTimeline(appended);
    const incrementalMarkers = incremental.rows.filter((row) => row.kind === "marker");
    expect(incrementalMarkers).toHaveLength(1);
    expect(incrementalMarkers[0]).toMatchObject({
      kind: "marker",
      key: "marker:mk_1:2",
      startSeq: 2,
      endSeq: 5,
      markerKind: "context_reset",
      label: "New context",
      timestamp: "2026-04-01T11:03:00Z",
    });

    // Unlabeled context_compacted markers default to "Context compacted" rather than "New context".
    const compactedOnly = buildSettledTimeline(initial.slice(1, 2));
    const compactedMarkers = compactedOnly.rows.filter((row) => row.kind === "marker");
    expect(compactedMarkers).toHaveLength(1);
    expect(compactedMarkers[0]).toMatchObject({
      kind: "marker",
      markerKind: "context_compacted",
      label: "Context compacted",
    });
  });
});

describe("thread scroll pinning hysteresis", () => {
  test("keeps pinned on container/composer resizes and content shrinks without flashing Jump-to-Latest", () => {
    // Composer grows (clientHeight shrinks 600 -> 520): repin without unpinning.
    expect(
      evaluateScrollPinState({
        pinned: true,
        atLiveTail: true,
        currentTop: 1400,
        lastScrollTop: 1400,
        clientHeight: 520,
        lastClientHeight: 600,
        scrollHeight: 2000,
        lastScrollHeight: 2000,
        containerResizePending: false,
        userScrollingUp: false,
      }),
    ).toEqual({ pinned: true, shouldRepin: true });

    // Composer shrinks (clientHeight grows 520 -> 600, browser clamps scrollTop down 1480 -> 1400): stays pinned.
    expect(
      evaluateScrollPinState({
        pinned: true,
        atLiveTail: true,
        currentTop: 1400,
        lastScrollTop: 1480,
        clientHeight: 600,
        lastClientHeight: 520,
        scrollHeight: 2000,
        lastScrollHeight: 2000,
        containerResizePending: false,
        userScrollingUp: false,
      }),
    ).toEqual({ pinned: true, shouldRepin: true });

    // Content shrinks (e.g. draft settles shorter) and clamps scrollTop to new bottom: stays pinned.
    expect(
      evaluateScrollPinState({
        pinned: true,
        atLiveTail: true,
        currentTop: 1320,
        lastScrollTop: 1400,
        clientHeight: 600,
        lastClientHeight: 600,
        scrollHeight: 1920,
        lastScrollHeight: 2000,
        containerResizePending: false,
        userScrollingUp: false,
      }),
    ).toEqual({ pinned: true, shouldRepin: false });
  });

  test("applies magnetic hysteresis between upward breakaway and downward re-pin", () => {
    // Small upward nudge within UNPIN_THRESHOLD_PX stays pinned without flashing Jump-to-Latest.
    expect(
      evaluateScrollPinState({
        pinned: true,
        atLiveTail: true,
        currentTop: 1400 - (UNPIN_THRESHOLD_PX - 10),
        lastScrollTop: 1400,
        clientHeight: 600,
        lastClientHeight: 600,
        scrollHeight: 2000,
        lastScrollHeight: 2000,
        containerResizePending: false,
        userScrollingUp: true,
      }),
    ).toEqual({ pinned: true, shouldRepin: false });

    // Deliberate upward scroll past UNPIN_THRESHOLD_PX unpins (even while content grows during streaming).
    expect(
      evaluateScrollPinState({
        pinned: true,
        atLiveTail: true,
        currentTop: 1400 - (UNPIN_THRESHOLD_PX + 20),
        lastScrollTop: 1400,
        clientHeight: 600,
        lastClientHeight: 600,
        scrollHeight: 2040,
        lastScrollHeight: 2000,
        containerResizePending: false,
        userScrollingUp: true,
      }),
    ).toEqual({ pinned: false, shouldRepin: false });

    // Scrolling back down into the deadband stays unpinned until entering PIN_REENGAGE_THRESHOLD_PX.
    expect(
      evaluateScrollPinState({
        pinned: false,
        atLiveTail: true,
        currentTop: 1400 - (PIN_REENGAGE_THRESHOLD_PX + 15),
        lastScrollTop: 1200,
        clientHeight: 600,
        lastClientHeight: 600,
        scrollHeight: 2000,
        lastScrollHeight: 2000,
        containerResizePending: false,
        userScrollingUp: false,
      }),
    ).toEqual({ pinned: false, shouldRepin: false });

    expect(
      evaluateScrollPinState({
        pinned: false,
        atLiveTail: true,
        currentTop: 1400 - (PIN_REENGAGE_THRESHOLD_PX - 5),
        lastScrollTop: 1300,
        clientHeight: 600,
        lastClientHeight: 600,
        scrollHeight: 2000,
        lastScrollHeight: 2000,
        containerResizePending: false,
        userScrollingUp: false,
      }),
    ).toEqual({ pinned: true, shouldRepin: false });
  });

  test("follows disclosures opened while pinned without scrolling their header off the top", () => {
    // Bottom disclosure expands under the composer (even after a slight upward WebKit shift) and fits: snaps to bottom and stays pinned.
    expect(
      computeDisclosureFollowScroll({
        currentTop: 4975,
        clientHeight: 650,
        scrollHeight: 5906,
        elementTop: 555,
      }),
    ).toEqual({ targetScrollTop: 5256, pinned: true });

    // Tall bottom disclosure exceeding the viewport clamps so its header stays visible at top padding and unpins for the remaining tail.
    expect(
      computeDisclosureFollowScroll({
        currentTop: 5000,
        clientHeight: 650,
        scrollHeight: 6506,
        elementTop: 530,
      }),
    ).toEqual({
      targetScrollTop: 5000 + (530 - DISCLOSURE_TOP_PADDING_PX),
      pinned: false,
    });

    // Upper-viewport disclosure clamps at its header rather than scrolling off the top to chase the tail.
    expect(
      computeDisclosureFollowScroll({
        currentTop: 5000,
        clientHeight: 650,
        scrollHeight: 5950,
        elementTop: 100,
      }),
    ).toEqual({
      targetScrollTop: 5000 + (100 - DISCLOSURE_TOP_PADDING_PX),
      pinned: false,
    });

    // Disclosure whose header is already above top padding never scrolls backward.
    expect(
      computeDisclosureFollowScroll({
        currentTop: 5000,
        clientHeight: 650,
        scrollHeight: 5950,
        elementTop: 4,
      }),
    ).toEqual({
      targetScrollTop: 5000,
      pinned: false,
    });
  });
});

describe("activity outcome chips and thinking visibility", () => {
  test("extractStepOutcomeChips parses diff deltas, match/result/file counts, and non-zero exit codes without cluttering plain steps", () => {
    expect(
      extractStepOutcomeChips({
        id: "tool:diff_inline",
        kind: "tool",
        label: "Edit ActivityLine.tsx",
        status: "ok",
        detail: { summary: "Edited apps/web/src/components/ActivityLine.tsx (+12 -3)" },
      }),
    ).toEqual([{ kind: "diff", added: 12, removed: 3, label: "+12 -3" }]);

    expect(
      extractStepOutcomeChips({
        id: "tool:git_stat",
        kind: "tool",
        label: "git diff --stat",
        status: "ok",
        detail: { summary: "2 files changed, 14 insertions(+), 5 deletions(-)" },
      }),
    ).toEqual([
      { kind: "diff", added: 14, removed: 5, label: "+14 -5" },
      { kind: "matches", count: 2, unit: "file", label: "2 files" },
    ]);

    expect(
      extractStepOutcomeChips({
        id: "tool:unified_diff",
        kind: "tool",
        label: "Patch",
        status: "ok",
        detail: {
          summary: [
            "--- a/file.ts",
            "+++ b/file.ts",
            "@@ -1,3 +1,4 @@",
            " const a = 1;",
            "-const b = 2;",
            "+const b = 3;",
            "+const c = 4;",
          ].join("\n"),
        },
      }),
    ).toEqual([{ kind: "diff", added: 2, removed: 1, label: "+2 -1" }]);

    expect(
      extractStepOutcomeChips({
        id: "tool:rg",
        kind: "tool",
        label: "Search",
        status: "ok",
        detail: { summary: "\u001b[32mFound 14 matches\u001b[0m in 3 files" },
      }),
    ).toEqual([{ kind: "matches", count: 14, unit: "match", label: "14 matches" }]);

    expect(
      extractStepOutcomeChips({
        id: "tool:exit_fail",
        kind: "tool",
        label: "Run tests",
        status: "error",
        detail: { summary: "Command exited with code 2" },
      }),
    ).toEqual([{ kind: "exit_code", code: 2, label: "exit 2" }]);

    expect(
      extractStepOutcomeChips({
        id: "tool:json_mcp",
        kind: "tool",
        label: "mcp_search",
        status: "error",
        detail: {
          summary:
            '[host=baja server=repo]\n{"exit_code":1,"stats":{"additions":8,"deletions":2},"matches":["a","b","c"]}',
        },
      }),
    ).toEqual([
      // Priority order: exit_code, diff (capped at 2 chips total).
      { kind: "exit_code", code: 1, label: "exit 1" },
      { kind: "diff", added: 8, removed: 2, label: "+8 -2" },
    ]);

    expect(
      extractStepOutcomeChips({
        id: "tool:json_results",
        kind: "tool",
        label: "Web search",
        status: "ok",
        detail: { summary: '{"results":[{"id":1},{"id":2},{"id":3}]}' },
      }),
    ).toEqual([{ kind: "matches", count: 3, unit: "result", label: "3 results" }]);

    // Progress fallback when summary is absent.
    expect(
      extractStepOutcomeChips({
        id: "tool:progress_only",
        kind: "tool",
        label: "grep",
        status: "running",
        detail: { progress: "Scanning...\n1 match found" },
      }),
    ).toEqual([{ kind: "matches", count: 1, unit: "match", label: "1 match" }]);

    // Plain steps, exit code 0, and non-tool steps produce no outcome chips.
    expect(
      extractStepOutcomeChips({
        id: "tool:plain",
        kind: "tool",
        label: "Calendar",
        status: "ok",
        detail: { summary: "Found 3 meetings" },
      }),
    ).toEqual([]);
    expect(
      extractStepOutcomeChips({
        id: "tool:exit_zero",
        kind: "tool",
        label: "Build",
        status: "ok",
        detail: { summary: "Completed with exit code 0" },
      }),
    ).toEqual([]);
    expect(
      extractStepOutcomeChips({
        id: "thinking:1",
        kind: "thinking",
        label: "Thinking",
        status: "ok",
        detail: { thinkingText: "exit code 1 (+12 -3) 5 matches" },
      }),
    ).toEqual([]);
  });

  test("ActivityLine renders compact outcome chips alongside duration on single-step and expanded multi-step tool rows", () => {
    const singleToolRow: ActivityRow = {
      kind: "activity",
      key: "activity:single-chip",
      startSeq: 1,
      endSeq: 2,
      active: false,
      summary: "Edit file · 2s",
      steps: [
        {
          id: "tool:edit_1",
          kind: "tool",
          label: "Edit file",
          status: "ok",
          startedAt: "2026-12-16T10:00:00.000Z",
          completedAt: "2026-12-16T10:00:02.000Z",
          detail: { summary: "Updated src/app.ts (+12 -3)" },
        },
      ],
    };

    const singleHtml = renderToStaticMarkup(createElement(ActivityLine, { row: singleToolRow }));
    expect(singleHtml).toContain('data-activity-outcome-chip="diff"');
    expect(singleHtml).toContain("+12");
    expect(singleHtml).toContain("-3");

    const multiStepRow: ActivityRow = {
      kind: "activity",
      key: "activity:multi-chip",
      startSeq: 3,
      endSeq: 6,
      active: false,
      summary: "Search, Test, Calendar · 6s · 3 steps",
      steps: [
        {
          id: "tool:search",
          kind: "tool",
          label: "Search",
          status: "ok",
          startedAt: "2026-12-16T10:00:00.000Z",
          completedAt: "2026-12-16T10:00:02.000Z",
          detail: { summary: "14 matches in 3 files" },
        },
        {
          id: "tool:test",
          kind: "tool",
          label: "Test",
          status: "error",
          startedAt: "2026-12-16T10:00:02.000Z",
          completedAt: "2026-12-16T10:00:05.000Z",
          detail: { summary: "bun test failed (exit code 1)" },
        },
        {
          id: "tool:plain",
          kind: "tool",
          label: "Calendar",
          status: "ok",
          startedAt: "2026-12-16T10:00:05.000Z",
          completedAt: "2026-12-16T10:00:06.000Z",
          detail: { summary: "Found 3 meetings" },
        },
      ],
    };

    const multiHtml = renderToStaticMarkup(
      createElement(ActivityLine, { row: multiStepRow, expanded: true }),
    );
    expect(multiHtml).toContain('data-activity-outcome-chip="matches"');
    expect(multiHtml).toContain("14 matches");
    expect(multiHtml).toContain('data-activity-outcome-chip="exit_code"');
    expect(multiHtml).toContain("exit 1");
    expect(multiHtml).toContain("2s");
    expect(multiHtml).toContain("3s");
    // Only 2 chips total (plain Calendar step adds none).
    expect(multiHtml.match(/data-activity-outcome-chip=/g)?.length).toBe(2);
  });

  test("ActivityLine supports Off, Folded (default), and Open thinking visibility for live and settled rows", () => {
    const liveMixedRow: ActivityRow = {
      kind: "activity",
      key: "activity:live",
      startSeq: Number.POSITIVE_INFINITY,
      endSeq: Number.POSITIVE_INFINITY,
      active: true,
      live: true,
      summary: "Thinking · 2 steps",
      steps: [
        {
          id: "tool:t1",
          kind: "tool",
          label: "Search repo",
          status: "ok",
          detail: { summary: "4 matches" },
        },
        {
          id: "thinking:msg_live:0",
          kind: "thinking",
          label: "Thinking",
          status: "running",
          detail: { thinkingText: "Tracing live reasoning step." },
        },
      ],
    };

    const livePureThinkingRow: ActivityRow = {
      kind: "activity",
      key: "activity:live",
      startSeq: Number.POSITIVE_INFINITY,
      endSeq: Number.POSITIVE_INFINITY,
      active: true,
      live: true,
      summary: "Thinking",
      steps: [
        {
          id: "thinking:msg_live_only:0",
          kind: "thinking",
          label: "Thinking",
          status: "running",
          detail: { thinkingText: "Only thinking here." },
        },
      ],
    };

    const settledMixedRow: ActivityRow = {
      kind: "activity",
      key: "activity:40",
      startSeq: 40,
      endSeq: 42,
      active: false,
      summary: "Search repo, Thinking · 2 steps",
      steps: [
        {
          id: "tool:t1",
          kind: "tool",
          label: "Search repo",
          status: "ok",
          detail: { summary: "4 matches" },
        },
        {
          id: "thinking:msg_settled:0",
          kind: "thinking",
          label: "Thinking",
          status: "ok",
          detail: { thinkingText: "Settled reasoning summary." },
        },
      ],
    };

    const settledPureThinkingRow: ActivityRow = {
      kind: "activity",
      key: "activity:50",
      startSeq: 50,
      endSeq: 50,
      active: false,
      summary: "Thinking",
      steps: [
        {
          id: "thinking:msg_settled_only:0",
          kind: "thinking",
          label: "Thinking",
          status: "ok",
          detail: { thinkingText: "Pure settled thought." },
        },
      ],
    };

    // Folded (default): calm collapsed activity line for both live and settled.
    const liveFolded = renderToStaticMarkup(
      createElement(ActivityLine, { row: liveMixedRow, thinkingVisibility: "folded" }),
    );
    expect(liveFolded).toContain('data-thinking-visibility="folded"');
    expect(liveFolded).not.toContain('data-activity-live-thinking="true"');
    expect(liveFolded).not.toContain("Tracing live reasoning step.");

    const settledFolded = renderToStaticMarkup(
      createElement(ActivityLine, { row: settledMixedRow, thinkingVisibility: "folded" }),
    );
    expect(settledFolded).toContain('aria-expanded="false"');
    expect(settledFolded).not.toContain("Settled reasoning summary.");

    // Off: hides pure thinking rows completely, and strips thinking from mixed rows.
    expect(
      renderToStaticMarkup(
        createElement(ActivityLine, { row: livePureThinkingRow, thinkingVisibility: "off" }),
      ),
    ).toBe("");
    expect(
      renderToStaticMarkup(
        createElement(ActivityLine, { row: settledPureThinkingRow, thinkingVisibility: "off" }),
      ),
    ).toBe("");

    const settledOff = renderToStaticMarkup(
      createElement(ActivityLine, {
        row: settledMixedRow,
        thinkingVisibility: "off",
        expanded: true,
      }),
    );
    expect(settledOff).toContain('data-step-count="1"');
    expect(settledOff).toContain("Search repo");
    expect(settledOff).not.toContain("Thinking");
    expect(settledOff).not.toContain("Settled reasoning summary.");

    // Open: live renders streaming reasoning above the active line; settled opens thinking by default.
    const liveOpen = renderToStaticMarkup(
      createElement(ActivityLine, { row: liveMixedRow, thinkingVisibility: "open" }),
    );
    expect(liveOpen).toContain('data-activity-live-thinking="true"');
    expect(liveOpen).toContain("Tracing live reasoning step.");
    expect(liveOpen.indexOf('data-activity-live-thinking="true"')).toBeLessThan(
      liveOpen.indexOf("<button"),
    );

    const settledOpenMixed = renderToStaticMarkup(
      createElement(ActivityLine, { row: settledMixedRow, thinkingVisibility: "open" }),
    );
    expect(settledOpenMixed).toContain('aria-expanded="true"');
    expect(settledOpenMixed).toContain('data-activity-step-detail="thinking:msg_settled:0"');
    expect(settledOpenMixed).toContain("Settled reasoning summary.");
    // Tool step stays collapsed while thinking step is open.
    expect(settledOpenMixed).not.toContain('data-activity-step-detail="tool:t1"');

    const settledOpenPure = renderToStaticMarkup(
      createElement(ActivityLine, { row: settledPureThinkingRow, thinkingVisibility: "open" }),
    );
    expect(settledOpenPure).toContain('aria-expanded="true"');
    expect(settledOpenPure).toContain("Pure settled thought.");
  });

  test("SettingsView exposes Thinking visibility Off / Folded / Open control", () => {
    const html = renderToStaticMarkup(
      createElement(SettingsView, {
        backend: {
          backendId: "b1",
          origin: "https://agent.example.test",
          isHome: true,
          displayName: "Agent",
          deviceId: "dev_1",
          scopes: ["read", "send", "approve"],
          capabilities: {},
          commands: [],
          defaultBusyMode: "steer",
          maxAttachmentBytes: null,
          acceptedAttachmentTypes: null,
          activeSessionId: "main",
          connectionState: "live",
          pinnedSessionIds: [],
          sessionRecency: {},
          sessions: {},
          localDraftSessions: {},
          threads: {},
          pendingApprovals: {},
          openQuestions: {},
          composerDrafts: {},
          composerAttachments: {},
          composerErrors: {},
          dockItems: [],
        },
        unpairBusy: false,
        unpairError: null,
        onUnpair: () => {},
        onClose: () => {},
      }),
    );

    expect(html).toContain('data-testid="thinking-visibility-selector"');
    expect(html).toContain('data-thinking-visibility-option="off"');
    expect(html).toContain('data-thinking-visibility-option="folded"');
    expect(html).toContain('data-thinking-visibility-option="open"');
  });
});

describe("message feedback (UNH-71)", () => {
  const created = (
    seq: number,
    message_id: string,
    role: "user" | "assistant" | "system",
    origin: "user" | "schedule" | "proactive",
    parts: unknown[],
  ): DurableEventEnvelope =>
    ({
      event: "message.created",
      data: { seq, ts: "2026-12-16T10:00:00.000Z", message_id, role, origin, parts },
    }) as DurableEventEnvelope;
  const feedback = (
    seq: number,
    message_id: string,
    rating: "up" | "down" | null,
    note?: string,
  ): DurableEventEnvelope =>
    ({
      event: "message.feedback",
      data: { seq, ts: "2026-12-16T10:01:00.000Z", message_id, rating, ...(note ? { note } : {}) },
    }) as DurableEventEnvelope;

  test("reduces durable message.feedback onto the message row and clears it on null", () => {
    const base = [created(1, "msg_a", "assistant", "proactive", [{ type: "text", text: "Hi" }])];
    const rowFor = (events: DurableEventEnvelope[]) =>
      buildSettledTimeline(events).rows.find((r) => r.kind === "message");

    const rated = rowFor([
      ...base,
      feedback(2, "msg_a", "up"),
      feedback(3, "msg_a", "down", "meh"),
    ]);
    expect(rated?.kind === "message" && rated.feedback).toMatchObject({
      rating: "down",
      note: "meh",
    });

    const cleared = rowFor([
      ...base,
      feedback(2, "msg_a", "down", "meh"),
      feedback(3, "msg_a", null),
    ]);
    expect(cleared?.kind === "message" && cleared.feedback).toBeUndefined();
  });

  test("tucks feedback into overflow menu (including artifact-only proactive cards) and renders speech button on text assistant rows", () => {
    const events = [
      created(1, "msg_text", "assistant", "proactive", [{ type: "text", text: "Briefing" }]),
      created(2, "msg_card", "assistant", "schedule", [{ type: "artifact", artifact_id: "art_x" }]),
      created(3, "msg_reply", "assistant", "user", [{ type: "text", text: "Reply" }]),
      created(4, "msg_user", "user", "user", [{ type: "text", text: "Prompt" }]),
      feedback(5, "msg_text", "down", "noisy"),
    ];
    const render = (withFeedback: boolean, withSpeech = false) =>
      renderToStaticMarkup(
        createElement(ThreadView, {
          backendId: "test",
          origin: "http://127.0.0.1:4174",
          sessionId: "main",
          session: undefined,
          thread: { ...createEmptyThreadState("main"), events },
          settledResult: buildSettledTimeline(events),
          canSend: true,
          scrollContainerRef: { current: null },
          onFeedbackMessage: withFeedback ? () => {} : undefined,
          onSpeechCommand: withSpeech ? () => {} : undefined,
        }),
      );

    const html = render(true, true);
    // Thumbs up/down are tucked inside the overflow menu rather than inline in the bar.
    expect(html).not.toContain("feedback-up-button");
    expect(html).not.toContain("feedback-down-button");
    expect(html).toContain('data-testid="feedback-note"');
    expect(html).toContain("noisy");
    // All 3 assistant rows (text proactive, artifact-only scheduled, user reply) + user row get overflow button.
    expect(html.match(/data-testid="message-overflow-button"/g)?.length).toBe(4);
    // Play button renders only on assistant rows with text (msg_text + msg_reply, never artifact-only or user).
    expect(html.match(/data-testid="message-speech-button"/g)?.length).toBe(2);

    // Without feedback handler, feedback note is omitted while all 4 rows still expose overflow (Copy link).
    const withoutFeedback = render(false, false);
    expect(withoutFeedback.match(/data-testid="message-overflow-button"/g)?.length).toBe(4);
    expect(withoutFeedback).not.toContain('data-testid="feedback-note"');
    expect(withoutFeedback).not.toContain("message-speech-button");
  });

  test("user bubbles linkify safe bare URLs while keeping Markdown, unsafe schemes, credentials, and handled commands literal", () => {
    const events: DurableEventEnvelope[] = [
      {
        event: "message.created",
        data: {
          seq: 1,
          ts: "2026-12-16T10:00:00.000Z",
          message_id: "msg_user_links",
          role: "user",
          origin: "user",
          parts: [
            {
              type: "text",
              text: "Check (https://en.wikipedia.org/wiki/Foo_(bar)), mailto:pat@example.com, tel:+15550199, *keep literal*, javascript:alert(1), https://alice@evil.example.test/, hotel:+15550199",
            },
          ],
        },
      },
      {
        event: "message.created",
        data: {
          seq: 2,
          ts: "2026-12-16T10:00:01.000Z",
          message_id: "msg_cmd_handled",
          role: "user",
          origin: "user",
          disposition: "handled",
          parts: [{ type: "text", text: "/open https://example.test/cmd" }],
        },
      },
    ];

    const html = renderToStaticMarkup(
      createElement(ThreadView, {
        backendId: "test",
        origin: "http://127.0.0.1:4174",
        sessionId: "main",
        session: undefined,
        thread: { ...createEmptyThreadState("main"), events },
        settledResult: buildSettledTimeline(events),
        canSend: true,
        scrollContainerRef: { current: null },
      }),
    );

    expect(html).toContain(
      'href="https://en.wikipedia.org/wiki/Foo_(bar)" target="_blank" rel="noopener noreferrer nofollow"',
    );
    expect(html).toContain('href="mailto:pat@example.com" rel="noopener noreferrer nofollow"');
    expect(html).toContain('href="tel:+15550199" rel="noopener noreferrer nofollow"');
    expect(html).toContain("*keep literal*");
    expect(html).not.toContain("<em>keep literal</em>");
    expect(html).not.toContain('href="javascript:alert(1)"');
    expect(html).not.toContain('href="https://alice@evil.example.test/"');
    expect(html).not.toContain('href="https://example.test/cmd"');
    // hotel:+15550199 must not produce a second tel: link
    expect(html.match(/href="tel:\+15550199"/g)?.length).toBe(1);
  });
});

describe("message resolution and proactive card overflow (BL-100)", () => {
  const cardPayload = JSON.stringify({
    version: 1,
    title: "PR review requested",
    badge: "inbox",
    tone: "accent",
    blocks: [
      {
        type: "actions",
        items: [
          { action: "open_url", label: "Open", url: "https://example.test/pr/42" },
          {
            action: "send_message",
            label: "Mute similar",
            text: "Mute similar alerts",
            confirm: true,
            placement: "overflow",
          },
        ],
      },
    ],
  });

  const makeEvents = (resolved?: "done" | null): DurableEventEnvelope[] => {
    const list: DurableEventEnvelope[] = [
      {
        event: "artifact.created",
        data: {
          seq: 1,
          ts: "2026-12-22T10:00:00.000Z",
          artifact_id: "art_card_1",
          kind: "card",
          title: "PR review requested",
          mime_type: "application/vnd.unharness.card+json",
          byte_size: cardPayload.length,
          inline_preview: cardPayload,
        },
      },
      {
        event: "message.created",
        data: {
          seq: 2,
          ts: "2026-12-22T10:00:01.000Z",
          message_id: "msg_inbox_1",
          role: "assistant",
          origin: "proactive",
          parts: [{ type: "artifact", artifact_id: "art_card_1" }],
        },
      },
    ];
    if (resolved !== undefined) {
      list.push({
        event: "message.resolution",
        data: {
          seq: 3,
          ts: "2026-12-22T10:01:00.000Z",
          message_id: "msg_inbox_1",
          state: resolved,
        },
      });
    }
    return list;
  };

  test("reduces message.resolution (done, snoozed, null) onto message rows", () => {
    const doneRow = buildSettledTimeline(makeEvents("done")).rows.find((r) => r.kind === "message");
    expect(doneRow?.kind === "message" && doneRow.resolution).toMatchObject({ state: "done" });

    const snoozeUntil = "2026-12-23T10:00:00.000Z";
    const snoozedEvents: DurableEventEnvelope[] = [
      ...makeEvents(),
      {
        event: "message.resolution",
        data: {
          seq: 3,
          ts: "2026-12-22T10:01:00.000Z",
          message_id: "msg_inbox_1",
          state: "snoozed",
          snooze_until: snoozeUntil,
        },
      },
    ];
    const snoozedRow = buildSettledTimeline(snoozedEvents).rows.find((r) => r.kind === "message");
    expect(snoozedRow?.kind === "message" && snoozedRow.resolution).toMatchObject({
      state: "snoozed",
      snoozeUntil,
    });

    const reopenedEvents: DurableEventEnvelope[] = [
      ...snoozedEvents,
      {
        event: "message.resolution",
        data: {
          seq: 4,
          ts: "2026-12-22T10:02:00.000Z",
          message_id: "msg_inbox_1",
          state: null,
        },
      },
    ];
    const openRow = buildSettledTimeline(reopenedEvents).rows.find((r) => r.kind === "message");
    expect(openRow?.kind === "message" && openRow.resolution).toBeUndefined();
  });

  test("InlineCardPreview renders declarative Done + Snooze 1d actions without duplicating Done and collapses when snoozed", () => {
    const followupPayload = JSON.stringify({
      version: 1,
      title: "Reply to Alex about Saturday dinner",
      badge: "Follow-up",
      tone: "accent",
      blocks: [
        {
          type: "actions",
          items: [
            { action: "resolve", label: "Done", state: "done" },
            { action: "resolve", label: "Snooze 1d", state: "snoozed", snooze_seconds: 86_400 },
            {
              action: "resolve",
              label: "Snooze 3d",
              state: "snoozed",
              snooze_seconds: 259_200,
              placement: "overflow",
            },
          ],
        },
      ],
    });
    const followupArtifact = {
      artifactId: "art_fup_1",
      kind: "card" as const,
      title: "Reply to Alex about Saturday dinner",
      mimeType: "application/vnd.unharness.card+json",
      byteSize: followupPayload.length,
      inlinePreview: followupPayload,
    };

    const openHtml = renderToStaticMarkup(
      createElement(InlineCardPreview, {
        artifact: followupArtifact,
        onOpen: () => {},
        onResolve: () => {},
      }),
    );
    expect(openHtml.match(/data-card-action="mark_done"/g)?.length).toBe(1);
    expect(openHtml).toContain('data-card-action="snooze"');
    expect(openHtml).toContain('data-card-snooze-seconds="86400"');
    expect(openHtml).toContain("Snooze 1d");
    expect(openHtml).not.toContain("Snooze 3d");
    expect(openHtml).toContain('data-card-overflow-trigger="true"');

    const snoozeUntil = "2026-12-23T10:00:00.000Z";
    const snoozedHtml = renderToStaticMarkup(
      createElement(InlineCardPreview, {
        artifact: followupArtifact,
        onOpen: () => {},
        resolution: { state: "snoozed", snoozeUntil },
        onResolve: () => {},
      }),
    );
    expect(snoozedHtml).toContain('data-card-resolved="snoozed"');
    expect(snoozedHtml).toContain('data-card-collapsed="true"');
    expect(snoozedHtml).toContain(`data-card-snooze-until="${snoozeUntil}"`);
    expect(snoozedHtml).toContain('data-card-snooze-label="true"');
    expect(snoozedHtml).not.toContain('data-card-action="snooze"');
  });

  test("InlineCardPreview renders Done beside primary actions, hides overflow actions behind header menu, and collapses when done", () => {
    const openEvents = makeEvents();
    const openSettled = buildSettledTimeline(openEvents);
    const cardArtifact = openSettled.artifacts.art_card_1;
    if (!cardArtifact) throw new Error("Expected card artifact");
    const openHtml = renderToStaticMarkup(
      createElement(InlineCardPreview, {
        artifact: cardArtifact,
        onOpen: () => {},
        onResolve: () => {},
      }),
    );
    expect(openHtml).toContain('data-card-action="open_url"');
    expect(openHtml).toContain('data-card-url-host="example.test"');
    expect(openHtml).toContain('data-card-action="mark_done"');
    expect(openHtml).toContain('data-card-overflow-trigger="true"');
    expect(openHtml).not.toContain("Mute similar");
    expect(openHtml).not.toContain('aria-label="Open card"');

    const doneHtml = renderToStaticMarkup(
      createElement(InlineCardPreview, {
        artifact: cardArtifact,
        onOpen: () => {},
        resolution: { state: "done" },
        onResolve: () => {},
      }),
    );
    expect(doneHtml).toContain('data-card-resolved="done"');
    expect(doneHtml).toContain('data-card-collapsed="true"');
    expect(doneHtml).toContain('data-card-peek-toggle="true"');
    expect(doneHtml).toContain("PR review requested");
    expect(doneHtml).toContain('data-card-overflow-trigger="true"');
    expect(doneHtml).not.toContain('data-card-action="mark_done"');
  });
});
