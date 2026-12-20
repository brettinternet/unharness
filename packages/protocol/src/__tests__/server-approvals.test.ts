import { describe, expect, test } from "bun:test";
import { computeActionHash } from "../action-hash";
import { ApprovalManager, MAX_APPROVAL_ARGS_BYTES, UspSessionHub } from "../server/index";

const EXPIRES = "2026-12-14T15:19:00.000Z";
const BEFORE_EXPIRY = Date.parse("2026-12-14T15:10:00.000Z");
const AFTER_EXPIRY = Date.parse("2026-12-14T15:20:00.000Z");
const IDEM_KEY = "01945c90-7a10-7000-8000-000000000010";

describe("content-bound approval manager", () => {
  test("verifies action_hash, preserves pending state on mismatch/invalid_option, and reports per-item batch results", async () => {
    let now = BEFORE_EXPIRY;
    const manager = new ApprovalManager({ now: () => now });

    const appr1 = await manager.createApproval({
      session_id: "main",
      approval_id: "appr_1",
      tool_name: "mail_send",
      args: { to: ["pat@example.com"], subject: "Hello", body: "World" },
      title: "Send email",
      risk: "high",
      warnings: ["CROSS-HOST WARNING"],
      expires_at: EXPIRES,
      options: [
        { id: "send", label: "Send", kind: "allow_once" },
        { id: "deny", label: "Don't send", kind: "reject_once" },
      ],
    });
    expect(appr1.action_hash).toBe(
      await computeActionHash("mail_send", {
        body: "World",
        subject: "Hello",
        to: ["pat@example.com"],
      }),
    );

    const appr2 = await manager.createApproval({
      session_id: "main",
      approval_id: "appr_2",
      tool_name: "calendar_create",
      args: { title: "Lunch" },
      title: "Create event",
      risk: "normal",
      expires_at: "2026-12-14T15:05:00.000Z", // already expired relative to BEFORE_EXPIRY
      options: [{ id: "allow", label: "Allow", kind: "allow_once" }],
    });

    // Rejects multi-item batch when allowBatch is false.
    const batchDisallowed = await manager.resolveBatch(
      {
        idempotency_key: IDEM_KEY,
        resolutions: [
          { approval_id: "appr_1", option_id: "send", action_hash: appr1.action_hash },
          { approval_id: "appr_2", option_id: "allow", action_hash: appr2.action_hash },
        ],
      },
      { allowBatch: false },
    );
    expect(batchDisallowed.ok).toBe(false);
    if (!batchDisallowed.ok) {
      expect(batchDisallowed.status).toBe(501);
      expect(batchDisallowed.problem.code).toBe("capability_unsupported");
    }

    // Mismatched hash and invalid option do NOT consume appr_1.
    const wrongHash = await computeActionHash("mail_send", {
      to: ["attacker@example.com"],
      subject: "Hello",
      body: "World",
    });
    const firstBatch = await manager.resolveBatch(
      {
        idempotency_key: IDEM_KEY,
        resolutions: [
          { approval_id: "appr_1", option_id: "send", action_hash: wrongHash },
          { approval_id: "appr_1", option_id: "nonexistent", action_hash: appr1.action_hash },
          { approval_id: "appr_2", option_id: "allow", action_hash: appr2.action_hash },
          { approval_id: "appr_missing", option_id: "allow", action_hash: appr1.action_hash },
        ],
      },
      { resolvedBy: "dev_01" },
    );
    expect(firstBatch.ok).toBe(true);
    if (!firstBatch.ok) {
      throw new Error("Expected batch resolve to return results");
    }
    expect(firstBatch.results).toEqual([
      { approval_id: "appr_1", status: "action_hash_mismatch" },
      { approval_id: "appr_1", status: "invalid_option" },
      { approval_id: "appr_2", status: "expired" },
      { approval_id: "appr_missing", status: "not_found" },
    ]);

    // appr_1 is still pending and resolves cleanly with the exact action_hash.
    const validBatch = await manager.resolveBatch(
      {
        idempotency_key: IDEM_KEY,
        resolutions: [
          { approval_id: "appr_1", option_id: "send", action_hash: appr1.action_hash },
          { approval_id: "appr_1", option_id: "deny", action_hash: appr1.action_hash },
        ],
      },
      { resolvedBy: "dev_01" },
    );
    expect(validBatch.ok).toBe(true);
    if (!validBatch.ok) {
      throw new Error("Expected valid resolve");
    }
    expect(validBatch.results).toEqual([
      { approval_id: "appr_1", status: "resolved" },
      { approval_id: "appr_1", status: "already_resolved" },
    ]);
    expect(validBatch.resolved_events).toHaveLength(1);
    expect(validBatch.resolved_events[0]?.option_id).toBe("send");
    expect(validBatch.resolved_events[0]?.resolved_by).toBe("dev_01");

    // Rejects oversized args (> 256 KiB).
    await expect(
      manager.createApproval({
        session_id: "main",
        tool_name: "big_tool",
        args: { blob: "x".repeat(MAX_APPROVAL_ARGS_BYTES + 1) },
        title: "Too big",
        risk: "normal",
        expires_at: EXPIRES,
        options: [{ id: "ok", label: "OK", kind: "allow_once" }],
      }),
    ).rejects.toThrow(RangeError);

    // Unused variable check: advance clock to test expiry helper.
    const appr3 = await manager.createApproval({
      session_id: "main",
      approval_id: "appr_3",
      tool_name: "ping",
      args: {},
      title: "Ping",
      risk: "normal",
      expires_at: EXPIRES,
      options: [{ id: "ok", label: "OK", kind: "allow_once" }],
    });
    expect(appr3.approval_id).toBe("appr_3");
    now = AFTER_EXPIRY;
    const expiredEvents = await manager.expirePendingApprovals();
    expect(expiredEvents.map((e) => e.approval_id)).toEqual(["appr_3"]);
  });

  test("consumes each approval atomically once under 25 concurrent resolves", async () => {
    let onResolvedCount = 0;
    const manager = new ApprovalManager({
      now: () => BEFORE_EXPIRY,
      onResolved: async () => {
        // Simulate async persistence/broadcast work after atomic state transition.
        await new Promise((resolve) => setTimeout(resolve, 10));
        onResolvedCount += 1;
      },
    });

    const appr = await manager.createApproval({
      session_id: "main",
      approval_id: "appr_race",
      tool_name: "mail_send",
      args: { to: ["pat@example.com"] },
      title: "Send mail",
      risk: "high",
      expires_at: EXPIRES,
      options: [
        { id: "allow", label: "Allow", kind: "allow_once" },
        { id: "deny", label: "Deny", kind: "reject_once" },
      ],
    });

    const outcomes = await Promise.all(
      Array.from({ length: 25 }, (_, i) =>
        manager.resolveOne(
          {
            approval_id: appr.approval_id,
            option_id: i % 2 === 0 ? "allow" : "deny",
            action_hash: appr.action_hash,
          },
          { resolvedBy: `dev_${i}` },
        ),
      ),
    );

    const winners = outcomes.filter((o) => o.status === "resolved");
    const losers = outcomes.filter((o) => o.status === "already_resolved");
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(24);
    expect(onResolvedCount).toBe(1);
  });

  test("UspSessionHub integration appends durable approval events and updates attention", async () => {
    const hub = new UspSessionHub({ now: () => BEFORE_EXPIRY });
    const session = hub.createSession({ id: "main", title: "Main", default: true });

    const appr = await hub.requestApproval({
      session_id: "main",
      approval_id: "appr_hub_1",
      tool_name: "notes_write",
      args: { path: "todo.md", text: "Buy milk" },
      title: "Update notes",
      risk: "normal",
      expires_at: EXPIRES,
      options: [{ id: "allow", label: "Allow", kind: "allow_once" }],
    });

    expect(session.getLastSeq()).toBe(1);
    expect(hub.getAttention().pending_approvals).toHaveLength(1);

    const res = await hub.approvals.resolveBatch(
      {
        idempotency_key: IDEM_KEY,
        resolutions: [
          {
            approval_id: appr.approval_id,
            option_id: "allow",
            action_hash: appr.action_hash,
          },
        ],
      },
      { resolvedBy: "dev_phone" },
    );
    expect(res.ok).toBe(true);
    expect(session.getLastSeq()).toBe(2);
    expect(hub.getAttention().pending_approvals).toHaveLength(0);
    expect(session.getSummary().pending_approvals).toBe(0);
  });

  test("rejects allow_always and high-risk approvals in multi-item batches when policy flags are enabled", async () => {
    const manager = new ApprovalManager({ now: () => BEFORE_EXPIRY });
    const normalAppr = await manager.createApproval({
      session_id: "main",
      approval_id: "appr_norm",
      tool_name: "read_file",
      args: { path: "README.md" },
      title: "Read file",
      risk: "normal",
      expires_at: EXPIRES,
      options: [
        { id: "allow_once", label: "Allow once", kind: "allow_once" },
        { id: "allow_always", label: "Always allow", kind: "allow_always" },
      ],
    });
    const highAppr = await manager.createApproval({
      session_id: "main",
      approval_id: "appr_high",
      tool_name: "bash",
      args: { command: "rm -rf /tmp/x" },
      title: "Run bash",
      risk: "high",
      expires_at: EXPIRES,
      options: [{ id: "allow_once", label: "Allow once", kind: "allow_once" }],
    });

    const allowAlwaysBatch = await manager.resolveBatch(
      {
        idempotency_key: IDEM_KEY,
        resolutions: [
          {
            approval_id: "appr_norm",
            option_id: "allow_always",
            action_hash: normalAppr.action_hash,
          },
          {
            approval_id: "appr_norm",
            option_id: "allow_once",
            action_hash: normalAppr.action_hash,
          },
        ],
      },
      { rejectAllowAlwaysInBatch: true },
    );
    expect(allowAlwaysBatch.ok).toBe(false);
    if (!allowAlwaysBatch.ok) {
      expect(allowAlwaysBatch.status).toBe(400);
      expect(allowAlwaysBatch.problem.code).toBe("invalid_request");
    }

    const highRiskBatch = await manager.resolveBatch(
      {
        idempotency_key: IDEM_KEY,
        resolutions: [
          {
            approval_id: "appr_norm",
            option_id: "allow_once",
            action_hash: normalAppr.action_hash,
          },
          {
            approval_id: "appr_high",
            option_id: "allow_once",
            action_hash: highAppr.action_hash,
          },
        ],
      },
      { rejectHighRiskInBatch: true },
    );
    expect(highRiskBatch.ok).toBe(false);
    if (!highRiskBatch.ok) {
      expect(highRiskBatch.status).toBe(400);
      expect(highRiskBatch.problem.code).toBe("invalid_request");
    }
    expect(manager.listPendingApprovals("main")).toHaveLength(2);
  });

  test("preserves provenance outside action_hash and blocks untrusted provenance in multi-item batches", async () => {
    const manager = new ApprovalManager({ now: () => BEFORE_EXPIRY });
    const plain = await manager.createApproval({
      session_id: "main",
      approval_id: "appr_plain",
      tool_name: "mail_send",
      args: { to: ["pat@example.com"], subject: "Hello" },
      title: "Send email",
      risk: "normal",
      expires_at: EXPIRES,
      options: [{ id: "allow", label: "Send", kind: "allow_once" }],
    });
    const withProvenance = await manager.createApproval({
      session_id: "main",
      approval_id: "appr_untrusted",
      tool_name: "mail_send",
      args: { to: ["pat@example.com"], subject: "Hello" },
      title: "Send email",
      risk: "normal",
      provenance: {
        integrity: "untrusted",
        confidentiality: "restricted",
        sources: ["mail:vendor@external.example.com"],
      },
      expires_at: EXPIRES,
      options: [{ id: "allow", label: "Send", kind: "allow_once" }],
    });

    // Provenance is display metadata outside action_hash.
    expect(withProvenance.action_hash).toBe(plain.action_hash);
    expect(withProvenance.provenance).toEqual({
      integrity: "untrusted",
      confidentiality: "restricted",
      sources: ["mail:vendor@external.example.com"],
    });

    // Multi-item batch with an untrusted approval is rejected unconditionally even without policy flags.
    const defaultOptionsBatch = await manager.resolveBatch({
      idempotency_key: IDEM_KEY,
      resolutions: [
        { approval_id: "appr_plain", option_id: "allow", action_hash: plain.action_hash },
        {
          approval_id: "appr_untrusted",
          option_id: "allow",
          action_hash: withProvenance.action_hash,
        },
      ],
    });
    expect(defaultOptionsBatch.ok).toBe(false);
    if (!defaultOptionsBatch.ok) {
      expect(defaultOptionsBatch.status).toBe(400);
      expect(defaultOptionsBatch.problem.code).toBe("invalid_request");
    }
    expect(manager.listPendingApprovals("main")).toHaveLength(2);

    const flaggedBatch = await manager.resolveBatch(
      {
        idempotency_key: IDEM_KEY,
        resolutions: [
          { approval_id: "appr_plain", option_id: "allow", action_hash: plain.action_hash },
          {
            approval_id: "appr_untrusted",
            option_id: "allow",
            action_hash: withProvenance.action_hash,
          },
        ],
      },
      { rejectHighRiskInBatch: true },
    );
    expect(flaggedBatch.ok).toBe(false);
    if (!flaggedBatch.ok) {
      expect(flaggedBatch.status).toBe(400);
      expect(flaggedBatch.problem.code).toBe("invalid_request");
    }
    expect(manager.listPendingApprovals("main")).toHaveLength(2);

    // Single-item resolution of the untrusted approval still succeeds individually.
    const singleUntrusted = await manager.resolveBatch({
      idempotency_key: IDEM_KEY,
      resolutions: [
        {
          approval_id: "appr_untrusted",
          option_id: "allow",
          action_hash: withProvenance.action_hash,
        },
      ],
    });
    expect(singleUntrusted.ok).toBe(true);
    if (singleUntrusted.ok) {
      expect(singleUntrusted.results).toEqual([
        { approval_id: "appr_untrusted", status: "resolved" },
      ]);
    }
  });
});
