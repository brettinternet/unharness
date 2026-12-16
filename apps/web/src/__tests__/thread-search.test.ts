import { describe, expect, it } from "bun:test";
import type { DurableEventEnvelope } from "@unharness/protocol";
import { searchTimelineRows, stepSearchIndex } from "../lib/search";
import { buildSettledTimeline } from "../lib/timeline";

const TS = "2026-12-16T00:00:00.000Z";

function makeEvents(): DurableEventEnvelope[] {
  return [
    {
      event: "message.created",
      data: {
        seq: 1,
        ts: TS,
        message_id: "msg_u1",
        role: "user",
        origin: "user",
        parts: [{ type: "text", text: "Can you inspect the Post-Quantum TLS handshake?" }],
      },
    },
    {
      event: "tool.started",
      data: {
        seq: 2,
        ts: TS,
        run_id: "run_1",
        tool_call_id: "tool_1",
        name: "calendar.search",
        label: "Calendar lookup",
        args_preview: '{"query":"Q4 budget"}',
      },
    },
    {
      event: "tool.completed",
      data: {
        seq: 3,
        ts: TS,
        run_id: "run_1",
        tool_call_id: "tool_1",
        status: "ok",
        summary: "Found 3 calendar invites for Q4",
      },
    },
    {
      event: "artifact.created",
      data: {
        seq: 4,
        ts: TS,
        artifact_id: "art_diff_1",
        kind: "diff",
        title: "ML-KEM Handshake Patch",
        mime_type: "text/x-diff",
        byte_size: 256,
        inline_preview: "+const cipher = 'X25519MLKEM768';",
      },
    },
    {
      event: "message.created",
      data: {
        seq: 5,
        ts: TS,
        message_id: "msg_a1",
        role: "assistant",
        origin: "user",
        parts: [
          {
            type: "text",
            text: "Here is the summary:\n```ts\nconst handshake = 'verified';\n```",
          },
          { type: "artifact", artifact_id: "art_diff_1" },
        ],
      },
    },
    {
      event: "marker.created",
      data: {
        seq: 6,
        ts: TS,
        marker_id: "mrk_1",
        kind: "context_reset",
        label: "New context",
      },
    },
    {
      event: "message.created",
      data: {
        seq: 7,
        ts: TS,
        message_id: "msg_a2",
        role: "assistant",
        origin: "user",
        parts: [{ type: "text", text: "Follow-up on handshake latency." }],
      },
    },
  ];
}

describe("searchTimelineRows", () => {
  it("matches user/assistant text, code snippets, artifact titles, and activity summaries case-insensitively", () => {
    const settled = buildSettledTimeline(makeEvents());

    const handshakeMatches = searchTimelineRows(settled.rows, "HANDSHAKE", settled.artifacts);
    expect(handshakeMatches.map((m) => m.messageId)).toEqual(["msg_u1", "msg_a1", "msg_a2"]);
    expect(handshakeMatches.map((m) => m.matchedIn)).toEqual(["text", "text", "text"]);

    const artifactMatches = searchTimelineRows(settled.rows, "ml-kem handshake", settled.artifacts);
    expect(artifactMatches).toHaveLength(1);
    expect(artifactMatches[0]?.messageId).toBe("msg_a1");
    expect(artifactMatches[0]?.matchedIn).toBe("artifact");

    const activitySummaryMatches = searchTimelineRows(
      settled.rows,
      "calendar lookup",
      settled.artifacts,
    );
    expect(activitySummaryMatches).toHaveLength(1);
    expect(activitySummaryMatches[0]?.rowKind).toBe("activity");
    expect(activitySummaryMatches[0]?.matchedIn).toBe("activity");

    const activityDetailMatches = searchTimelineRows(settled.rows, "q4 budget", settled.artifacts);
    expect(activityDetailMatches).toHaveLength(1);
    expect(activityDetailMatches[0]?.rowKind).toBe("activity");
  });

  it("returns empty results for blank queries or non-matching queries", () => {
    const settled = buildSettledTimeline(makeEvents());
    expect(searchTimelineRows(settled.rows, "   ", settled.artifacts)).toEqual([]);
    expect(searchTimelineRows(settled.rows, "nonexistent-needle", settled.artifacts)).toEqual([]);
  });
});

describe("stepSearchIndex", () => {
  it("wraps cleanly forward and backward across matches", () => {
    expect(stepSearchIndex(0, 0, "next")).toBe(-1);
    expect(stepSearchIndex(2, 3, "prev")).toBe(1);
    expect(stepSearchIndex(0, 3, "prev")).toBe(2);
    expect(stepSearchIndex(2, 3, "next")).toBe(0);
    expect(stepSearchIndex(0, 3, "next")).toBe(1);
  });
});
