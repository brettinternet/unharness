import { describe, expect, test } from "bun:test";
import {
  type ApprovalRequest,
  computeActionHash,
  type DurableEventEnvelope,
} from "@unharness/protocol";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CollapsedApprovalRow } from "../components/CollapsedApprovalRow";
import { CollapsedQuestionRow } from "../components/QuestionCard";
import {
  extractBoundArgsFields,
  formatExpiryCountdown,
  formatResolutionResultMessage,
  getBatchApprovableItems,
  parsePlanApprovalArgs,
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

  test("parsePlanApprovalArgs validates steps and rejects malformed propose_plan payloads", () => {
    const valid = parsePlanApprovalArgs({
      steps: [
        { tool_name: "file_write", args: { path: "CHANGELOG.md", content: "v2.4.0" } },
        { tool_name: "git_tag", args: { tag: "v2.4.0" } },
      ],
      note: "Release batch",
    });
    expect(valid.valid).toBe(true);
    if (valid.valid) {
      expect(valid.steps).toHaveLength(2);
      expect(valid.steps[0]?.toolName).toBe("file_write");
      expect(valid.steps[0]?.fields.map((f) => f.key)).toEqual(["path", "content"]);
      expect(valid.steps[1]?.toolName).toBe("git_tag");
      expect(valid.extraFields.map((f) => f.key)).toEqual(["note"]);
    }

    expect(parsePlanApprovalArgs({}).valid).toBe(false);
    expect(parsePlanApprovalArgs({ steps: [] }).valid).toBe(false);
    expect(parsePlanApprovalArgs({ steps: ["not-an-object"] }).valid).toBe(false);
    expect(parsePlanApprovalArgs({ steps: [{ tool_name: "", args: {} }] }).valid).toBe(false);
    expect(parsePlanApprovalArgs({ steps: [{ tool_name: "git_tag", args: null }] }).valid).toBe(
      false,
    );
    expect(parsePlanApprovalArgs({ steps: [{ tool_name: "git_tag", args: [] }] }).valid).toBe(
      false,
    );
  });

  test("getBatchApprovableItems excludes untrusted provenance and malformed propose_plan approvals", async () => {
    const untrustedNormal = await makeApproval({
      approval_id: "appr_untrusted_norm",
      risk: "normal",
      provenance: {
        integrity: "untrusted",
        sources: ["web:https://example.test/page"],
      },
    });
    const malformedPlan = await makeApproval({
      approval_id: "appr_bad_plan",
      tool_name: "propose_plan",
      args: { steps: [] },
      risk: "normal",
    });
    const validPlan = await makeApproval({
      approval_id: "appr_good_plan",
      tool_name: "propose_plan",
      args: { steps: [{ tool_name: "git_tag", args: { tag: "v1.0.0" } }] },
      risk: "normal",
    });

    const eligible = getBatchApprovableItems([untrustedNormal, malformedPlan, validPlan], {
      verifiedHashes: {
        appr_untrusted_norm: true,
        appr_bad_plan: true,
        appr_good_plan: true,
      },
      reviewedHighRiskIds: new Set(["appr_untrusted_norm"]),
      nowMs: Date.parse("2026-12-14T15:00:00.000Z"),
    });

    expect(eligible.map((item) => item.approval.approval_id)).toEqual(["appr_good_plan"]);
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
      protocol: "usp/1",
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

  test("buildSettledTimeline preserves approvalId on ActivityStep.detail and links tool.completed outcome to ApprovalRow", async () => {
    const appr = await makeApproval({
      approval_id: "appr_linked_1",
      tool_name: "deploy_release",
      title: "Deploy release 2026.12.16 to staging",
      risk: "high",
      host_badge: "prod",
      warnings: ["DESTRUCTIVE ACTION"],
      args: {
        environment: "staging",
        config: { dryRun: false, retries: 2 },
        targets: [{ region: "us-east-1" }],
      },
    });

    const events: DurableEventEnvelope[] = [
      {
        event: "approval.requested",
        data: { seq: 1, ts: "2026-12-16T10:00:01.000Z", ...appr },
      },
      {
        event: "approval.resolved",
        data: {
          seq: 2,
          ts: "2026-12-16T10:00:05.000Z",
          session_id: "main",
          approval_id: "appr_linked_1",
          option_id: "allow",
          status: "resolved",
          resolved_by: "dev_phone",
          resolved_at: "2026-12-16T10:00:05.000Z",
        },
      },
      {
        event: "artifact.created",
        data: {
          seq: 3,
          ts: "2026-12-16T10:00:06.000Z",
          session_id: "main",
          artifact_id: "art_deploy_log",
          title: "Deploy output",
          kind: "text",
          mime_type: "text/plain; charset=utf-8",
          byte_size: 256,
        },
      },
      {
        event: "tool.started",
        data: {
          seq: 4,
          ts: "2026-12-16T10:00:06.000Z",
          session_id: "main",
          tool_call_id: "tc_deploy_1",
          name: "deploy_release",
          label: "Deploy release",
          args_preview: '{"environment":"staging"}',
          approval_id: "appr_linked_1",
        },
      },
      {
        event: "tool.completed",
        data: {
          seq: 5,
          ts: "2026-12-16T10:00:09.000Z",
          session_id: "main",
          tool_call_id: "tc_deploy_1",
          status: "ok",
          summary: "Deployed 2026.12.16 to staging",
          approval_id: "appr_linked_1",
          artifact_id: "art_deploy_log",
        },
      },
    ];

    const settled = buildSettledTimeline(events);
    const approvalRow = settled.rows.find((row) => row.kind === "approval");
    const activityRow = settled.rows.find((row) => row.kind === "activity");

    expect(approvalRow?.kind).toBe("approval");
    expect(activityRow?.kind).toBe("activity");

    if (activityRow?.kind === "activity") {
      expect(activityRow.steps[0]?.detail?.approvalId).toBe("appr_linked_1");
    }

    if (approvalRow?.kind === "approval") {
      expect(approvalRow.toolOutcome).toEqual({
        toolCallId: "tc_deploy_1",
        status: "ok",
        summary: "Deployed 2026.12.16 to staging",
        artifactId: "art_deploy_log",
      });

      const collapsedHtml = renderToStaticMarkup(
        createElement(CollapsedApprovalRow, {
          row: approvalRow,
          artifacts: settled.artifacts,
          onOpenArtifact: () => {},
        }),
      );
      expect(collapsedHtml).toContain('aria-expanded="false"');
      expect(collapsedHtml).toContain("touch-target");
      expect(collapsedHtml).not.toContain('data-testid="approval-expanded-detail"');

      const expandedHtml = renderToStaticMarkup(
        createElement(CollapsedApprovalRow, {
          row: approvalRow,
          artifacts: settled.artifacts,
          onOpenArtifact: () => {},
          defaultExpanded: true,
        }),
      );
      expect(expandedHtml).toContain('aria-expanded="true"');
      expect(expandedHtml).toContain('data-testid="approval-expanded-detail"');
      expect(expandedHtml).toContain("Deploy release 2026.12.16 to staging");
      expect(expandedHtml).toContain('data-testid="approval-expanded-tool-name"');
      expect(expandedHtml).toContain("deploy_release");
      expect(expandedHtml).toContain("host: prod");
      expect(expandedHtml).toContain("HIGH RISK");
      expect(expandedHtml).toContain("DESTRUCTIVE ACTION");
      expect(expandedHtml).toContain("&quot;dryRun&quot;: false");
      expect(expandedHtml).toContain("&quot;region&quot;: &quot;us-east-1&quot;");
      expect(expandedHtml).toContain('data-testid="approval-resolution-option"');
      expect(expandedHtml).toContain("Allow once");
      expect(expandedHtml).toContain("by dev_phone");
      expect(expandedHtml).toContain('dateTime="2026-12-16T10:00:05.000Z"');
      expect(expandedHtml).toContain('data-testid="approval-tool-outcome"');
      expect(expandedHtml).toContain("Deployed 2026.12.16 to staging");
      expect(expandedHtml).toContain('data-testid="approval-tool-outcome-artifact"');
      expect(expandedHtml).toContain("Open Deploy output");
    }
  });

  test("CollapsedQuestionRow is collapsed by default and expands to show full prompt, options, and resolution status", () => {
    const events: DurableEventEnvelope[] = [
      {
        event: "question.requested",
        data: {
          seq: 1,
          ts: "2026-12-16T10:00:01.000Z",
          session_id: "main",
          question_id: "q_expand_1",
          prompt: "Which deployment window should we reserve for the database migration?",
          options: [
            { id: "tonight", label: "Tonight 22:00 UTC" },
            { id: "weekend", label: "Saturday 06:00 UTC" },
          ],
          allow_text: true,
        },
      },
      {
        event: "question.resolved",
        data: {
          seq: 2,
          ts: "2026-12-16T10:00:10.000Z",
          session_id: "main",
          question_id: "q_expand_1",
          status: "answered",
          answer_message_id: "msg_ans_2",
          resolved_by: "dev_web",
        },
      },
    ];

    const settled = buildSettledTimeline(events);
    const questionRow = settled.rows[0];
    expect(questionRow?.kind).toBe("question");

    if (questionRow?.kind === "question") {
      const collapsedHtml = renderToStaticMarkup(
        createElement(CollapsedQuestionRow, { row: questionRow }),
      );
      expect(collapsedHtml).toContain('aria-expanded="false"');
      expect(collapsedHtml).toContain("touch-target");
      expect(collapsedHtml).not.toContain('data-testid="question-expanded-detail"');

      const expandedHtml = renderToStaticMarkup(
        createElement(CollapsedQuestionRow, { row: questionRow, defaultExpanded: true }),
      );
      expect(expandedHtml).toContain('aria-expanded="true"');
      expect(expandedHtml).toContain('data-testid="question-expanded-detail"');
      expect(expandedHtml).toContain('data-testid="question-expanded-prompt"');
      expect(expandedHtml).toContain(
        "Which deployment window should we reserve for the database migration?",
      );
      expect(expandedHtml).toContain("Tonight 22:00 UTC");
      expect(expandedHtml).toContain("Saturday 06:00 UTC");
      expect(expandedHtml).toContain('data-testid="question-resolution-status"');
      expect(expandedHtml).toContain("Answered");
      expect(expandedHtml).toContain("by dev_web");
    }
  });
});
