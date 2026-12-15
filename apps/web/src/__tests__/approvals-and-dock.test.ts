import { describe, expect, test } from "bun:test";
import {
  type ApprovalRequest,
  computeActionHash,
  type DurableEventEnvelope,
} from "@unharness/protocol";
import {
  extractBoundArgsFields,
  formatExpiryCountdown,
  formatResolutionResultMessage,
  getBatchApprovableItems,
} from "../lib/approvals";
import { sendOrQueueMessage } from "../lib/outbox";
import { buildSettledTimeline } from "../lib/timeline";
import { useAppStore } from "../state/store";

async function makeApproval(
  overrides: Partial<ApprovalRequest> & { approval_id: string },
): Promise<ApprovalRequest> {
  const tool_name = overrides.tool_name ?? "calendar_block";
  const args = overrides.args ?? { title: "Focus", duration_minutes: 30 };
  const action_hash = overrides.action_hash ?? (await computeActionHash(tool_name, args));
  return {
    session_id: "main",
    tool_name,
    args,
    action_hash,
    title: "Test approval",
    risk: "normal",
    warnings: [],
    expires_at: "2035-01-01T00:00:00.000Z",
    options: [
      { id: "allow", label: "Allow once", kind: "allow_once" },
      { id: "deny", label: "Deny", kind: "reject_once" },
    ],
    ...overrides,
  };
}

describe("approval payload preview, batch eligibility, and result messages", () => {
  test("extractBoundArgsFields derives every bound arg and flags long values for collapse", () => {
    const longBody = "A".repeat(180);
    const multiLine = "line 1\nline 2\nline 3\nline 4\nline 5";
    const fields = extractBoundArgsFields({
      to: ["pat@example.com", "alex@example.com"],
      subject: "Thursday",
      body: longBody,
      notes: multiLine,
    });

    expect(fields.map((f) => f.key)).toEqual(["to", "subject", "body", "notes"]);
    expect(fields[0]?.value).toBe("pat@example.com, alex@example.com");
    expect(fields[0]?.isLong).toBe(false);
    expect(fields[1]?.isLong).toBe(false);
    expect(fields[2]?.isLong).toBe(true);
    expect(fields[2]?.value).toBe(longBody);
    expect(fields[2]?.preview.length).toBeLessThan(longBody.length);
    expect(fields[3]?.isLong).toBe(true);
    expect(fields[3]?.value).toBe(multiLine);
  });

  test("getBatchApprovableItems restricts batch approve to verified allow_once excluding unreviewed high-risk", async () => {
    const normalAllowOnce = await makeApproval({
      approval_id: "appr_normal_1",
      risk: "normal",
    });
    const normalAllowAlwaysOnly = await makeApproval({
      approval_id: "appr_always_only",
      risk: "normal",
      options: [
        { id: "always", label: "Always allow", kind: "allow_always" },
        { id: "deny", label: "Deny", kind: "reject_once" },
      ],
    });
    const unreviewedHighRisk = await makeApproval({
      approval_id: "appr_high_unreviewed",
      risk: "high",
    });
    const reviewedHighRisk = await makeApproval({
      approval_id: "appr_high_reviewed",
      risk: "high",
    });
    const mismatchedHash = await makeApproval({
      approval_id: "appr_mismatch",
      risk: "normal",
      action_hash: `sha256:${"0".repeat(64)}`,
    });
    const expiredApproval = await makeApproval({
      approval_id: "appr_expired",
      risk: "normal",
      expires_at: "2020-01-01T00:00:00.000Z",
    });

    const verifiedHashes: Record<string, boolean> = {
      appr_normal_1: true,
      appr_always_only: true,
      appr_high_unreviewed: true,
      appr_high_reviewed: true,
      appr_mismatch: false,
      appr_expired: true,
    };

    const eligible = getBatchApprovableItems(
      [
        normalAllowOnce,
        normalAllowAlwaysOnly,
        unreviewedHighRisk,
        reviewedHighRisk,
        mismatchedHash,
        expiredApproval,
      ],
      {
        verifiedHashes,
        reviewedHighRiskIds: new Set(["appr_high_reviewed"]),
        nowMs: Date.parse("2026-12-14T15:00:00.000Z"),
      },
    );

    expect(eligible.map((item) => item.approval.approval_id)).toEqual([
      "appr_normal_1",
      "appr_high_reviewed",
    ]);
    expect(eligible.every((item) => item.option.kind === "allow_once")).toBe(true);
  });

  test("formatExpiryCountdown and formatResolutionResultMessage cover all states", () => {
    const now = Date.parse("2026-12-14T15:00:00.000Z");
    expect(formatExpiryCountdown("2026-12-14T14:59:59.000Z", now).expired).toBe(true);
    expect(formatExpiryCountdown("2026-12-14T15:00:45.000Z", now).label).toBe("45s");
    expect(formatExpiryCountdown("2026-12-14T15:05:10.000Z", now).label).toBe("5m 10s");

    const statuses = [
      "resolved",
      "action_hash_mismatch",
      "already_resolved",
      "expired",
      "not_found",
      "invalid_option",
    ] as const;
    for (const status of statuses) {
      expect(formatResolutionResultMessage(status).length).toBeGreaterThan(0);
    }
  });
});

describe("timeline approval/question rows and question reply_to delivery", () => {
  test("buildSettledTimeline renders pending and resolved approval and question rows", async () => {
    const appr = await makeApproval({
      approval_id: "appr_tl_1",
      title: "Send report",
      host_badge: "work",
      warnings: ["CROSS-HOST WARNING"],
    });

    const events: DurableEventEnvelope[] = [
      {
        event: "approval.requested",
        data: { seq: 1, ts: "2026-12-14T15:00:01.000Z", ...appr },
      },
      {
        event: "question.requested",
        data: {
          seq: 2,
          ts: "2026-12-14T15:00:02.000Z",
          session_id: "main",
          question_id: "q_tl_1",
          prompt: "Which slot?",
          options: [{ id: "am", label: "Morning" }],
          allow_text: true,
        },
      },
      {
        event: "approval.resolved",
        data: {
          seq: 3,
          ts: "2026-12-14T15:00:03.000Z",
          session_id: "main",
          approval_id: "appr_tl_1",
          option_id: "allow",
          status: "resolved",
          resolved_at: "2026-12-14T15:00:03.000Z",
        },
      },
      {
        event: "question.resolved",
        data: {
          seq: 4,
          ts: "2026-12-14T15:00:04.000Z",
          session_id: "main",
          question_id: "q_tl_1",
          status: "answered",
          answer_message_id: "msg_ans_1",
        },
      },
    ];

    const settled = buildSettledTimeline(events);
    expect(settled.rows).toHaveLength(2);

    const approvalRow = settled.rows[0];
    expect(approvalRow?.kind).toBe("approval");
    if (approvalRow?.kind === "approval") {
      expect(approvalRow.resolution?.status).toBe("resolved");
      expect(approvalRow.resolution?.optionLabel).toBe("Allow once");
    }

    const questionRow = settled.rows[1];
    expect(questionRow?.kind).toBe("question");
    if (questionRow?.kind === "question") {
      expect(questionRow.resolution?.status).toBe("answered");
      expect(questionRow.endSeq).toBe(4);
    }
  });

  test("sendOrQueueMessage sends reply_to and option_id without busy mode for question answers", async () => {
    useAppStore.getState().resetAll();
    useAppStore.getState().upsertHomeBackendFromInfo("http://127.0.0.1:4174", {
      protocol: "usp/0",
      backend_id: "b_q",
      display_name: "Assistant",
      scopes: ["read", "send", "approve"],
      capabilities: { questions: true },
    });

    const capturedBodies: Array<Record<string, unknown>> = [];
    const mockFetch = async (_input: RequestInfo | URL, init?: RequestInit) => {
      capturedBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
      return new Response(JSON.stringify({ message_id: "msg_q_reply", disposition: "started" }), {
        status: 202,
        headers: { "Content-Type": "application/json" },
      });
    };

    const { promise } = sendOrQueueMessage({
      backendId: "b_q",
      origin: "http://127.0.0.1:4174",
      sessionId: "main",
      text: "Move Pat's 1:1 to 15:30 UTC",
      mode: "steer",
      replyTo: "q_pb_01",
      optionId: "move_pat",
      fetchFn: mockFetch,
    });
    await promise;

    const capturedBody = capturedBodies[0];
    expect(capturedBody).toBeDefined();
    expect(capturedBody?.reply_to).toBe("q_pb_01");
    expect(capturedBody?.option_id).toBe("move_pat");
    expect(capturedBody?.mode).toBeUndefined();

    useAppStore.getState().resetAll();
  });
});
