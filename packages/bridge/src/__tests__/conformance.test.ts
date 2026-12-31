import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { generateUuidV7, runConformanceSuite } from "@unharness/protocol/conformance";
import { startBridgeServer } from "../server";
import {
  createBridgeSession,
  emitUsageRuns,
  fakeAgentArgv,
  fakePiPeerArgv,
  makeTempDir,
  pairBearer,
} from "./test-helpers";

describe("USP conformance suite against BridgeServer as home backend", () => {
  test("passes the USP conformance suite (auth, streams, messages, presence, wait, plans, lifecycle, options, device admin, approvals)", async () => {
    const tmp = makeTempDir();
    const handle = await startBridgeServer({
      config: {
        backend_id: "bridge-conformance",
        backend_name: "Bridge Conformance",
        db_path: ":memory:",
        web_dist_dir: false,
        roots: [{ id: "repo", label: "Repo", path: tmp.dir }],
        agents: [
          {
            id: "fake-acp",
            label: "Fake ACP",
            tier: "acp",
            argv: fakeAgentArgv(["--version", "2"]),
            permission_policy: { mode: "safe" },
          },
        ],
      },
      keepaliveIntervalMs: 60_000,
    });

    try {
      // Seed one session + a pending approval so conformance discovery and approval checks have targets
      const bootstrapToken = await pairBearer(handle, ["read", "send", "approve"]);
      const mainSessionId = await createBridgeSession(handle, bootstrapToken, {
        agent_id: "fake-acp",
        context_id: "repo",
        title: "Main Bridge Session",
      });
      await handle.hub.requestApproval({
        session_id: mainSessionId,
        tool_name: "bash",
        args: { command: "echo conformance" },
        title: "Run conformance command",
        risk: "normal",
        warnings: [],
        expires_at: new Date(Date.now() + 600_000).toISOString(),
        options: [
          { id: "allow_once", label: "Allow once", kind: "allow_once" },
          { id: "reject_once", label: "Deny", kind: "reject_once" },
        ],
      });

      const primaryLink = await handle.mintPairingCode({
        scopes: ["read", "send", "approve"],
      });

      const report = await runConformanceSuite({
        baseUrl: handle.url,
        pairingLink: primaryLink.url,
        mintPairingCode: async (opts) => {
          const minted = await handle.mintPairingCode(opts);
          return { code: minted.code, scopes: minted.scopes };
        },
        createPendingApproval: async (sessionId) => {
          await handle.hub.requestApproval({
            session_id: sessionId,
            tool_name: "bash",
            args: { command: "echo conformance" },
            title: "Run conformance command",
            risk: "normal",
            warnings: [],
            expires_at: new Date(Date.now() + 600_000).toISOString(),
            options: [
              { id: "allow_once", label: "Allow once", kind: "allow_once" },
              { id: "reject_once", label: "Deny", kind: "reject_once" },
            ],
          });
        },
        createQuestion: async (sessionId, { multiSelect }) => {
          const res = await fetch(`${handle.url}/usp/v1/sessions/${sessionId}/messages`, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${bootstrapToken}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              idempotency_key: generateUuidV7(),
              text: multiSelect ? "[multi-question]" : "[question]",
              mode: "follow_up",
            }),
          });
          expect(res.status).toBe(202);
          const session = handle.hub.getSession(sessionId);
          const deadline = Date.now() + 3000;
          while (
            !session?.getOpenQuestions().some((q) => (q.multi_select === true) === multiSelect) &&
            Date.now() < deadline
          ) {
            await Bun.sleep(10);
          }
        },
        createExpiredApproval: async (sessionId) => {
          const req = await handle.hub.requestApproval({
            session_id: sessionId,
            tool_name: "expired_probe",
            args: { probe: true },
            title: "Expired probe",
            risk: "normal",
            warnings: [],
            expires_at: new Date(Date.now() - 1_000).toISOString(),
            options: [{ id: "allow", label: "Allow", kind: "allow_once" }],
          });
          return {
            approval_id: req.approval_id,
            option_id: "allow",
            action_hash: req.action_hash,
          };
        },
        triggerWait: async (sessionId, kind) => {
          const session = handle.hub.getSession(sessionId);
          if (session === null) throw new Error(`Unknown session ${sessionId}`);
          const deadline = Date.now() + 2000;
          while (
            (session.getActiveRuns().length > 0 ||
              handle.store.listQueuedFollowUps(sessionId).length > 0) &&
            Date.now() < deadline
          ) {
            await Bun.sleep(10);
          }
          const runId = `run_wait_${Date.now()}`;
          session.appendDurable("run.started", { run_id: runId, trigger: "user" });
          session.setRunWait(runId, {
            kind,
            reason: `Conformance ${kind} wait`,
            reset_at: new Date(Date.now() + 60_000).toISOString(),
            ...(kind === "retry_backoff" ? { attempt: 1, max_attempts: 3 } : {}),
            retry_now: true,
          });
          return runId;
        },
        setSessionError: async (sessionId, error) => {
          handle.hub.getSession(sessionId)?.setSessionError(error);
        },
        setPlan: async (sessionId, plan) => {
          handle.hub.getSession(sessionId)?.setPlan(plan);
        },
        removePlan: async (sessionId, filter) => {
          handle.hub.getSession(sessionId)?.removePlan(filter);
        },
        triggerPlanAutoClearRun: async (sessionId) => {
          const session = handle.hub.getSession(sessionId);
          if (session === null) throw new Error(`Unknown session ${sessionId}`);
          const runId = `run_plan_${Date.now()}`;
          session.appendDurable("run.started", { run_id: runId, trigger: "user" });
          session.setPlan({
            plan_id: `plan_${runId}`,
            run_id: runId,
            title: "Auto-clear test plan",
            entries: [{ id: "e1", content: "Step 1", status: "in_progress" }],
            updated_at: new Date().toISOString(),
          });
          setTimeout(() => {
            session.appendDurable("run.finished", { run_id: runId, status: "completed" });
          }, 25);
          return runId;
        },
        seedRunTrace: async (sessionId, trace) => {
          handle.store.saveRunTrace(sessionId, trace, new Date().toISOString());
        },
        emitUsageRuns: (sessionId, usages) => emitUsageRuns(handle, sessionId, usages),
      });

      const failures = report.checks.filter((c) => c.status === "fail");
      expect(failures).toEqual([]);
      expect(report.ok).toBe(true);
      expect(report.summary.failed).toBe(0);
      expect(report.checks.find((c) => c.id === "questions.option_ids")?.detail).toBe(
        "answered single-select and multi-select",
      );
      expect(report.checks.find((c) => c.id === "sessions.create_session")?.status).toBe("pass");
      expect(report.checks.find((c) => c.id === "sessions.handoff")?.status).toBe("pass");
      expect(report.checks.find((c) => c.id === "sessions.rename_session")?.status).toBe("pass");
      expect(report.checks.find((c) => c.id === "sessions.archive_session")?.status).toBe("pass");
      expect(report.checks.find((c) => c.id === "session_options.contract")?.status).toBe("pass");
      expect(report.checks.find((c) => c.id === "plans.lifecycle")?.status).toBe("pass");
      expect(report.checks.find((c) => c.id === "wait_status.wait_lifecycle")?.status).toBe("pass");
      expect(report.checks.find((c) => c.id === "wait_status.session_error")?.status).toBe("pass");
      expect(report.checks.find((c) => c.id === "presence.device_presence")?.status).toBe("pass");
      expect(report.checks.find((c) => c.id === "device_admin.scope_enforcement")?.status).toBe(
        "pass",
      );
      expect(report.checks.find((c) => c.id === "run_traces.capability_gating")?.status).toBe(
        "pass",
      );
      expect(report.checks.find((c) => c.id === "run_traces.contract")?.status).toBe("pass");
      expect(report.checks.find((c) => c.id === "run_traces.unknown_span_kind")?.status).toBe(
        "pass",
      );
      for (const id of [
        "usage_summary.capability_gating",
        "usage_summary.contract",
        "usage_summary.totals_and_truncation",
        "usage_summary.unknown_dimension",
      ]) {
        expect(report.checks.find((c) => c.id === id)?.status).toBe("pass");
      }
    } finally {
      await handle.stop();
      tmp.cleanup();
    }
  }, 20_000);

  test("passes the USP conformance suite backed by Pi RPC adapter (native steer, follow_up, queued cancel, abort, options)", async () => {
    const tmp = makeTempDir();
    const sessionsDir = makeTempDir("unh-pi-conf-sessions-");
    const handle = await startBridgeServer({
      config: {
        backend_id: "bridge-pi-conformance",
        backend_name: "Bridge Pi Conformance",
        db_path: ":memory:",
        web_dist_dir: false,
        roots: [{ id: "repo", label: "Repo", path: tmp.dir }],
        agents: [
          {
            id: "fake-pi",
            label: "Fake Pi RPC",
            tier: "pi_rpc",
            argv: fakePiPeerArgv(),
            session_dir: sessionsDir.dir,
            permission_policy: { mode: "safe", allow_unprompted_tools: true },
          },
        ],
      },
      keepaliveIntervalMs: 60_000,
    });

    try {
      const bootstrapToken = await pairBearer(handle, ["read", "send", "approve"]);
      await createBridgeSession(handle, bootstrapToken, {
        agent_id: "fake-pi",
        context_id: "repo",
        title: "Pi Conformance Session",
      });

      const primaryLink = await handle.mintPairingCode({
        scopes: ["read", "send", "approve"],
      });

      const report = await runConformanceSuite({
        baseUrl: handle.url,
        pairingLink: primaryLink.url,
        mintPairingCode: async (opts) => {
          const minted = await handle.mintPairingCode(opts);
          return { code: minted.code, scopes: minted.scopes };
        },
        triggerWait: async (sessionId, kind) => {
          const session = handle.hub.getSession(sessionId);
          if (session === null) throw new Error(`Unknown session ${sessionId}`);
          const deadline = Date.now() + 2000;
          while (session.getActiveRuns().length > 0 && Date.now() < deadline) {
            await Bun.sleep(10);
          }
          const runId = `run_wait_${Date.now()}`;
          session.appendDurable("run.started", { run_id: runId, trigger: "user" });
          session.setRunWait(runId, {
            kind,
            reason: `Conformance ${kind} wait`,
            reset_at: new Date(Date.now() + 60_000).toISOString(),
            ...(kind === "retry_backoff" ? { attempt: 1, max_attempts: 3 } : {}),
            retry_now: true,
          });
          return runId;
        },
        setSessionError: async (sessionId, error) => {
          handle.hub.getSession(sessionId)?.setSessionError(error);
        },
        seedRunTrace: async (sessionId, trace) => {
          handle.store.saveRunTrace(sessionId, trace, new Date().toISOString());
        },
        emitUsageRuns: (sessionId, usages) => emitUsageRuns(handle, sessionId, usages),
      });

      const failures = report.checks.filter((c) => c.status === "fail");
      expect(failures).toEqual([]);
      expect(report.ok).toBe(true);
      expect(
        report.checks.find((c) => c.id === "messages.steer_queue_stop_and_cancel")?.status,
      ).toBe("pass");
      expect(report.checks.find((c) => c.id === "session_options.contract")?.status).toBe("pass");
      expect(report.checks.find((c) => c.id === "sessions.create_session")?.status).toBe("pass");
      expect(report.checks.find((c) => c.id === "sessions.handoff")?.status).toBe("pass");
      expect(report.checks.find((c) => c.id === "wait_status.wait_lifecycle")?.status).toBe("pass");
      expect(report.checks.find((c) => c.id === "run_traces.capability_gating")?.status).toBe(
        "pass",
      );
      expect(report.checks.find((c) => c.id === "run_traces.contract")?.status).toBe("pass");
      expect(report.checks.find((c) => c.id === "run_traces.unknown_span_kind")?.status).toBe(
        "pass",
      );
      for (const id of [
        "usage_summary.capability_gating",
        "usage_summary.contract",
        "usage_summary.totals_and_truncation",
        "usage_summary.unknown_dimension",
      ]) {
        expect(report.checks.find((c) => c.id === id)?.status).toBe("pass");
      }
    } finally {
      await handle.stop();
      tmp.cleanup();
      sessionsDir.cleanup();
    }
  }, 20_000);

  test("passes the USP conformance suite backed by text-only exec adapter", async () => {
    const tmp = makeTempDir();
    const scripts = makeTempDir("unh-exec-conf-scripts-");
    const echoScript = join(scripts.dir, "echo.ts");
    writeFileSync(
      echoScript,
      `const text = await new Response(Bun.stdin.stream()).text(); process.stdout.write("Echo: " + text);`,
      "utf8",
    );

    const handle = await startBridgeServer({
      config: {
        backend_id: "bridge-exec-conformance",
        backend_name: "Bridge Exec Conformance",
        db_path: ":memory:",
        web_dist_dir: false,
        roots: [{ id: "repo", label: "Repo", path: tmp.dir }],
        agents: [
          {
            id: "echo-exec",
            label: "Echo Exec",
            tier: "exec",
            argv: [process.execPath, "run", echoScript],
          },
        ],
      },
      keepaliveIntervalMs: 60_000,
    });

    try {
      const bootstrapToken = await pairBearer(handle, ["read", "send", "approve"]);
      await createBridgeSession(handle, bootstrapToken, {
        agent_id: "echo-exec",
        context_id: "repo",
        title: "Exec Conformance Session",
      });

      const primaryLink = await handle.mintPairingCode({
        scopes: ["read", "send", "approve"],
      });

      const report = await runConformanceSuite({
        baseUrl: handle.url,
        pairingLink: primaryLink.url,
        mintPairingCode: async (opts) => {
          const minted = await handle.mintPairingCode(opts);
          return { code: minted.code, scopes: minted.scopes };
        },
        triggerWait: async (sessionId, kind) => {
          const session = handle.hub.getSession(sessionId);
          if (session === null) throw new Error(`Unknown session ${sessionId}`);
          const deadline = Date.now() + 2000;
          while (
            (session.getActiveRuns().length > 0 ||
              handle.store.listQueuedFollowUps(sessionId).length > 0) &&
            Date.now() < deadline
          ) {
            await Bun.sleep(10);
          }
          const runId = `run_wait_${Date.now()}`;
          session.appendDurable("run.started", { run_id: runId, trigger: "user" });
          session.setRunWait(runId, {
            kind,
            reason: `Conformance ${kind} wait`,
            reset_at: new Date(Date.now() + 60_000).toISOString(),
            ...(kind === "retry_backoff" ? { attempt: 1, max_attempts: 3 } : {}),
            retry_now: true,
          });
          return runId;
        },
        setSessionError: async (sessionId, error) => {
          handle.hub.getSession(sessionId)?.setSessionError(error);
        },
        seedRunTrace: async (sessionId, trace) => {
          handle.store.saveRunTrace(sessionId, trace, new Date().toISOString());
        },
      });

      const failures = report.checks.filter((c) => c.status === "fail");
      expect(failures).toEqual([]);
      expect(report.ok).toBe(true);
      expect(report.checks.find((c) => c.id === "sessions.create_session")?.status).toBe("pass");
      expect(report.checks.find((c) => c.id === "sessions.handoff")?.status).toBe("pass");
      expect(report.checks.find((c) => c.id === "sessions.rename_session")?.status).toBe("pass");
      expect(report.checks.find((c) => c.id === "sessions.archive_session")?.status).toBe("pass");
      expect(report.checks.find((c) => c.id === "wait_status.wait_lifecycle")?.status).toBe("pass");
      expect(report.checks.find((c) => c.id === "run_traces.capability_gating")?.status).toBe(
        "pass",
      );
      expect(report.checks.find((c) => c.id === "run_traces.contract")?.status).toBe("pass");
      expect(report.checks.find((c) => c.id === "run_traces.unknown_span_kind")?.status).toBe(
        "pass",
      );
    } finally {
      await handle.stop();
      tmp.cleanup();
      scripts.cleanup();
    }
  }, 20_000);
});
