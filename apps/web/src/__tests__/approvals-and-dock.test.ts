import { describe, expect, test } from "bun:test";
import {
  type ApprovalRequest,
  computeActionHash,
  type DurableEventEnvelope,
} from "@unharness/protocol";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ApprovalCard } from "../components/ApprovalCard";
import { CollapsedApprovalRow } from "../components/CollapsedApprovalRow";
import { Dock } from "../components/Dock";
import { CollapsedQuestionRow, QuestionCard } from "../components/QuestionCard";
import {
  extractBoundArgsFields,
  formatExpiryCountdown,
  formatResolutionResultMessage,
  getApprovalVerificationKey,
  getBatchApprovableItems,
  parsePlanApprovalArgs,
} from "../lib/approvals";
import { sendOrQueueMessage } from "../lib/outbox";
import { buildSettledTimeline } from "../lib/timeline";
import type { BackendState } from "../state/store";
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
  test("high-risk ApprovalCard renders long args expanded in full by default", async () => {
    const longQuery = `SELECT * FROM events WHERE payload = ${"x".repeat(160)}`;
    const approval = await makeApproval({
      approval_id: "appr_high_long",
      tool_name: "sql_exec",
      args: { query: longQuery },
      risk: "high",
    });

    const html = renderToStaticMarkup(
      createElement(ApprovalCard, {
        backendId: "backend_home",
        origin: "http://127.0.0.1:4174",
        approval,
        canApprove: true,
        surface: "thread",
      }),
    );

    expect(html).toContain('data-all-fields-shown="true"');
    expect(html).toContain('data-field-expanded="true"');
    expect(html).toContain('data-arg-code-lang="sql"');
    expect(html).toContain('data-testid="copy-arg-button"');
    expect(html).toContain(longQuery);
    expect(html).not.toContain("expand-arg-field");

    const shellApproval = await makeApproval({
      approval_id: "appr_shell_code",
      tool_name: "claude_permission_request",
      args: {
        cwd: "/Users/example/dev/app",
        command: "python3 -c '\nimport os\n\nprint(os.getcwd())\n'",
      },
      risk: "normal",
    });
    const shellHtml = renderToStaticMarkup(
      createElement(ApprovalCard, {
        backendId: "backend_home",
        origin: "http://127.0.0.1:4174",
        approval: shellApproval,
        canApprove: true,
        surface: "thread",
      }),
    );
    expect(shellHtml).toContain('data-arg-field="cwd"');
    expect(shellHtml).toContain('data-arg-field="command"');
    expect(shellHtml).toContain('data-arg-code-lang="sh"');
    expect(shellHtml).toContain("print(os.getcwd())");
  });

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

    const backendId = "backend_home";
    const keyOf = (approval: ApprovalRequest): string => {
      const key = getApprovalVerificationKey(backendId, approval);
      if (key === null) throw new Error("Expected verification key");
      return key;
    };

    const verifiedHashes: Record<string, boolean> = {
      [keyOf(normalAllowOnce)]: true,
      [keyOf(normalAllowAlwaysOnly)]: true,
      [keyOf(unreviewedHighRisk)]: true,
      [keyOf(reviewedHighRisk)]: true,
      [keyOf(mismatchedHash)]: false,
      [keyOf(expiredApproval)]: true,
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
        backendId,
        verifiedHashes,
        reviewedHighRiskIds: new Set([keyOf(reviewedHighRisk)]),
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
      expect(valid.steps[0]?.argsJson).toBe(
        '{\n  "content": "v2.4.0",\n  "path": "CHANGELOG.md"\n}',
      );
      expect(valid.steps[1]?.toolName).toBe("git_tag");
      expect(valid.extraFields.map((f) => f.key)).toEqual(["note"]);
      expect(valid.extrasJson).toBe('{\n  "note": "Release batch"\n}');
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

  test("plan approval cards render exact JSON so two plans with different hashes never render identically", async () => {
    const renderPlan = async (args: Record<string, unknown>) => {
      const approval = await makeApproval({
        approval_id: "appr_plan_cmp",
        tool_name: "propose_plan",
        args,
        title: "Release plan",
      });
      const html = renderToStaticMarkup(
        createElement(ApprovalCard, {
          backendId: "backend_home",
          origin: "http://127.0.0.1:4174",
          approval,
          canApprove: true,
          surface: "dock",
        }),
      );
      return { hash: approval.action_hash, html };
    };

    const protoStepPlan = JSON.parse(
      '{"steps":[{"tool_name":"git_tag","args":{"tag":"v1.0.0"},"__proto__":{"admin":true}}]}',
    ) as Record<string, unknown>;
    const plainStepPlan = JSON.parse(
      '{"steps":[{"tool_name":"git_tag","args":{"tag":"v1.0.0"}}]}',
    ) as Record<string, unknown>;
    const protoTopPlan = JSON.parse(
      '{"steps":[{"tool_name":"git_tag","args":{"tag":"v1.0.0"}}],"__proto__":{"scope":"all"}}',
    ) as Record<string, unknown>;

    const pairs: Array<[string, Record<string, unknown>, Record<string, unknown>]> = [
      [
        "array vs comma-joined string",
        { steps: [{ tool_name: "issue_label", args: { labels: ["alpha", "beta"] } }] },
        { steps: [{ tool_name: "issue_label", args: { labels: "alpha, beta" } }] },
      ],
      [
        "number vs string",
        { steps: [{ tool_name: "scale", args: { replicas: 3 } }] },
        { steps: [{ tool_name: "scale", args: { replicas: "3" } }] },
      ],
      [
        "boolean vs string",
        { steps: [{ tool_name: "deploy", args: { force: true } }] },
        { steps: [{ tool_name: "deploy", args: { force: "true" } }] },
      ],
      [
        "underscore key vs space key",
        { steps: [{ tool_name: "kv_set", args: { foo_bar: "x" } }] },
        { steps: [{ tool_name: "kv_set", args: { "foo bar": "x" } }] },
      ],
      [
        "step-level extra field vs step.args field",
        { steps: [{ tool_name: "run", args: { a: 1 }, b: 2 }] },
        { steps: [{ tool_name: "run", args: { a: 1, b: 2 } }] },
      ],
      ["own __proto__ on step vs plain step", protoStepPlan, plainStepPlan],
      ["own __proto__ on plan root vs plain plan", protoTopPlan, plainStepPlan],
      [
        "nested object vs flat string",
        { steps: [{ tool_name: "cfg", args: { nested: { a: [1, 2] } } }] },
        { steps: [{ tool_name: "cfg", args: { nested: '{"a":[1,2]}' } }] },
      ],
    ];

    for (const [label, argsA, argsB] of pairs) {
      const a = await renderPlan(argsA);
      const b = await renderPlan(argsB);
      expect(a.hash, `${label}: hashes must differ`).not.toBe(b.hash);
      expect(a.html, `${label}: rendered markup must differ`).not.toBe(b.html);
    }

    const protoRendered = await renderPlan(protoStepPlan);
    expect(protoRendered.html).toContain("&quot;__proto__&quot;");
    expect(protoRendered.html).toContain("&quot;admin&quot;: true");
  });

  test("getBatchApprovableItems excludes untrusted provenance, malformed plans, and unopened propose_plan approvals", async () => {
    const backendId = "backend_home";
    const keyOf = (approval: ApprovalRequest): string => {
      const key = getApprovalVerificationKey(backendId, approval);
      if (key === null) throw new Error("Expected verification key");
      return key;
    };

    const normalAllowOnce = await makeApproval({
      approval_id: "appr_norm_ok",
      risk: "normal",
    });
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

    const eligible = getBatchApprovableItems(
      [normalAllowOnce, untrustedNormal, malformedPlan, validPlan],
      {
        backendId,
        verifiedHashes: {
          [keyOf(normalAllowOnce)]: true,
          [keyOf(untrustedNormal)]: true,
          [keyOf(malformedPlan)]: true,
          [keyOf(validPlan)]: true,
        },
        reviewedHighRiskIds: new Set([keyOf(untrustedNormal), keyOf(validPlan)]),
        nowMs: Date.parse("2026-12-14T15:00:00.000Z"),
      },
    );

    expect(eligible.map((item) => item.approval.approval_id)).toEqual(["appr_norm_ok"]);
  });

  test("getBatchApprovableItems binds verification and review to both backend and exact request across colliding approval_ids", async () => {
    const sharedId = "appr_colliding_01";
    const backendATampered = await makeApproval({
      approval_id: sharedId,
      tool_name: "mail_send",
      args: { to: ["attacker@example.com"] },
      action_hash: `sha256:${"0".repeat(64)}`,
      risk: "normal",
    });
    const backendBValid = await makeApproval({
      approval_id: sharedId,
      tool_name: "mail_send",
      args: { to: ["pat@example.com"] },
      risk: "normal",
    });
    const backendAHigh = await makeApproval({
      approval_id: "appr_high_colliding",
      tool_name: "deploy",
      args: { env: "prod" },
      risk: "high",
    });
    const backendBHigh = await makeApproval({
      approval_id: "appr_high_colliding",
      tool_name: "deploy",
      args: { env: "staging" },
      risk: "high",
    });

    const requireKey = (backendId: string, approval: ApprovalRequest): string => {
      const key = getApprovalVerificationKey(backendId, approval);
      if (key === null) throw new Error("Expected verification key");
      return key;
    };

    const keyATampered = requireKey("backend_a", backendATampered);
    const keyBValid = requireKey("backend_b", backendBValid);
    const keyAHigh = requireKey("backend_a", backendAHigh);
    const keyBHigh = requireKey("backend_b", backendBHigh);

    const verifiedHashes: Record<string, boolean> = {
      [keyATampered]: false,
      [keyBValid]: true,
      [keyAHigh]: true,
      [keyBHigh]: true,
    };
    const reviewedHighRiskIds = new Set<string>([keyBHigh]);

    const eligibleA = getBatchApprovableItems([backendATampered, backendAHigh], {
      backendId: "backend_a",
      verifiedHashes,
      reviewedHighRiskIds,
      nowMs: Date.parse("2026-12-14T15:00:00.000Z"),
    });
    expect(eligibleA).toEqual([]);

    const eligibleB = getBatchApprovableItems([backendBValid, backendBHigh], {
      backendId: "backend_b",
      verifiedHashes,
      reviewedHighRiskIds,
      nowMs: Date.parse("2026-12-14T15:00:00.000Z"),
    });
    expect(eligibleB.map((item) => item.approval.approval_id)).toEqual([
      sharedId,
      "appr_high_colliding",
    ]);

    // Mutating the request payload under the same (backend_b, approval_id) invalidates prior verification.
    const backendBMutated = await makeApproval({
      approval_id: sharedId,
      tool_name: "mail_send",
      args: { to: ["other@example.com"] },
      risk: "normal",
    });
    const eligibleMutated = getBatchApprovableItems([backendBMutated], {
      backendId: "backend_b",
      verifiedHashes,
      reviewedHighRiskIds,
      nowMs: Date.parse("2026-12-14T15:00:00.000Z"),
    });
    expect(eligibleMutated).toEqual([]);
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

  test("sendOrQueueMessage sends reply_to and option_ids without busy mode for question answers", async () => {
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
      text: "",
      mode: "steer",
      replyTo: "q_pb_01",
      selection: [{ id: "move_pat", label: "Move Pat's 1:1 to 15:30 UTC" }],
      fetchFn: mockFetch,
    });
    await promise;

    const capturedBody = capturedBodies[0];
    expect(capturedBody).toBeDefined();
    expect(capturedBody?.reply_to).toBe("q_pb_01");
    expect(capturedBody?.option_ids).toEqual(["move_pat"]);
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

  test("Dock hides active-thread questions that are already in view while keeping off-screen and other-session questions", () => {
    const backend: BackendState = {
      backendId: "backend_home",
      origin: "https://agent.example.test",
      displayName: "Home",
      isHome: true,
      deviceId: "dev_web",
      connectionState: "live",
      scopes: ["read", "send", "approve"],
      capabilities: {
        approvals: true,
        questions: true,
        artifacts: false,
        attachments: false,
        live_voice: false,
        plan: false,
        dock: true,
        search: false,
      },
      commands: [],
      defaultBusyMode: "follow_up",
      maxAttachmentBytes: null,
      acceptedAttachmentTypes: null,
      activeSessionId: "main",
      pinnedSessionIds: [],
      sessionRecency: {},
      sessions: {
        main: {
          id: "main",
          title: "Main",
          default: true,
          status: "idle",
          epoch: "ep_01",
          last_seq: 1,
          read_seq: 1,
          unread_count: 0,
          pending_approvals: 0,
          open_questions: 1,
          updated_at: "2026-12-16T10:00:00.000Z",
        },
        other: {
          id: "other",
          title: "Other",
          default: false,
          status: "idle",
          epoch: "ep_01",
          last_seq: 1,
          read_seq: 1,
          unread_count: 0,
          pending_approvals: 0,
          open_questions: 1,
          updated_at: "2026-12-16T10:00:00.000Z",
        },
      },
      localDraftSessions: {},
      threads: {},
      pendingApprovals: {},
      openQuestions: {
        q_in_view: {
          question_id: "q_in_view",
          session_id: "main",
          prompt: "Directory access (pi · work-a · t6)\n\nAllow directory access?",
          options: [
            { id: "opt_1", label: "Deny" },
            { id: "opt_2", label: "Allow once" },
          ],
          allow_text: false,
        },
        q_other_session: {
          question_id: "q_other_session",
          session_id: "other",
          prompt: "Proceed with staging deploy?",
          options: [{ id: "opt_1", label: "Yes" }],
          allow_text: false,
        },
      },
      composerDrafts: {},
      composerAttachments: {},
      composerErrors: {},
      dockItems: [],
    };

    // When active-thread question is off-screen, Dock shows compact 1-line rows (not full cards).
    const bothHtml = renderToStaticMarkup(
      createElement(Dock, {
        backend,
        sessionId: "main",
        approvalsInView: new Set<string>(),
        questionsInView: new Set<string>(),
        replyTargetQuestionId: null,
        onBindQuestionToComposer: () => {},
      }),
    );
    expect(bothHtml).toContain('data-testid="dock-question-row"');
    expect(bothHtml).toContain('data-question-id="q_in_view"');
    expect(bothHtml).toContain('data-question-id="q_other_session"');
    expect(bothHtml).not.toContain('data-testid="question-card"');

    // When active-thread question is visible in the thread, Dock omits it while keeping other-session question.
    const dedupedHtml = renderToStaticMarkup(
      createElement(Dock, {
        backend,
        sessionId: "main",
        approvalsInView: new Set<string>(),
        questionsInView: new Set<string>(["q_in_view"]),
        replyTargetQuestionId: null,
        onBindQuestionToComposer: () => {},
      }),
    );
    expect(dedupedHtml).not.toContain('data-question-id="q_in_view"');
    expect(dedupedHtml).toContain('data-question-id="q_other_session"');

    // QuestionCard renders safe Markdown (bold, code, clickable links), collapses long commands,
    // and assigns clear primary/secondary/quiet tones on approval-style options.
    const markdownCardHtml = renderToStaticMarkup(
      createElement(QuestionCard, {
        backendId: "backend_home",
        origin: "https://agent.example.test",
        question: {
          question_id: "q_md_1",
          session_id: "main",
          prompt:
            "**Directory access** · `pi · work-a · t91`\n\nAllow access?\n\n```sh\ncd ~/dev && rg -l foo " +
            "a".repeat(220) +
            "\n```\n\n[Focus in Herdr](https://inbox.example.test/focus/herdr?terminal=t91)",
          options: [
            { id: "opt_1", label: "Deny" },
            { id: "opt_2", label: "Allow once" },
            { id: "opt_3", label: "Allow for this session" },
          ],
          allow_text: false,
        },
        canSend: true,
        surface: "thread",
      }),
    );
    expect(markdownCardHtml).toContain("whitespace-pre-wrap");
    expect(markdownCardHtml).toContain('<strong class="font-semibold">Directory access</strong>');
    expect(markdownCardHtml).toContain("https://inbox.example.test/focus/herdr?terminal=t91");
    expect(markdownCardHtml).toContain('data-code-collapsed="true"');
    expect(markdownCardHtml).toContain('data-option-id="opt_1" data-option-tone="quiet"');
    expect(markdownCardHtml).toContain('data-option-id="opt_2" data-option-tone="primary"');
    expect(markdownCardHtml).toContain('data-option-id="opt_3" data-option-tone="secondary"');
    expect(markdownCardHtml).not.toContain('data-testid="question-dismiss"');

    // QuestionCard renders the Dismiss button only when canDismiss is enabled.
    const dismissibleCardHtml = renderToStaticMarkup(
      createElement(QuestionCard, {
        backendId: "backend_home",
        origin: "https://agent.example.test",
        question: {
          question_id: "q_dismiss_1",
          session_id: "main",
          prompt: "Handle on remote machine?",
          options: [{ id: "opt_1", label: "Proceed" }],
          allow_text: false,
        },
        canSend: true,
        canDismiss: true,
        surface: "thread",
      }),
    );
    expect(dismissibleCardHtml).toContain('data-testid="question-dismiss"');
    expect(dismissibleCardHtml).toContain(">Dismiss<");

    // Legacy plain-text multiline Command: prompts with blank lines auto-fence into one sh block.
    const legacyCardHtml = renderToStaticMarkup(
      createElement(QuestionCard, {
        backendId: "backend_home",
        origin: "https://agent.example.test",
        question: {
          question_id: "q_legacy_cmd",
          session_id: "main",
          prompt: [
            "Shell approval (pi · work-a · t6q)",
            "",
            "Allow unverified shell command?",
            "[heredoc.shell:incomplete-analysis]",
            "",
            "Command:",
            "python3 -c '",
            "import sqlite3",
            "",
            'conn = sqlite3.connect("/tmp/test.db")\'',
          ].join("\n"),
          options: [
            { id: "opt_1", label: "Deny" },
            { id: "opt_2", label: "Allow once" },
          ],
          allow_text: false,
        },
        canSend: true,
        surface: "thread",
      }),
    );
    expect(legacyCardHtml).toContain('data-code-lang="sh"');
    expect(legacyCardHtml).toContain("heredoc.shell:incomplete-analysis");
    expect(legacyCardHtml).toContain("sqlite3.connect");
  });

  test("buildSettledTimeline absorbs redundant ask_user tool activity directly preceding question.requested", () => {
    const events: DurableEventEnvelope[] = [
      {
        event: "tool.started",
        data: {
          seq: 1,
          ts: "2026-12-16T10:00:00.000Z",
          session_id: "main",
          tool_call_id: "tc_ask_1",
          name: "ask_user",
          label: "ask_user",
        },
      },
      {
        event: "question.requested",
        data: {
          seq: 2,
          ts: "2026-12-16T10:00:01.000Z",
          session_id: "main",
          question_id: "q_clean_1",
          prompt: "Pick one?",
          options: [{ id: "a", label: "A" }],
          allow_text: false,
        },
      },
      {
        event: "tool.completed",
        data: {
          seq: 3,
          ts: "2026-12-16T10:00:01.500Z",
          session_id: "main",
          tool_call_id: "tc_ask_1",
          status: "ok",
          summary: "Question sent",
        },
      },
    ];

    const settled = buildSettledTimeline(events);
    expect(settled.rows).toHaveLength(1);
    expect(settled.rows[0]?.kind).toBe("question");
  });
});
