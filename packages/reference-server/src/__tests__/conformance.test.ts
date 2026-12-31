import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseSessionStreamEvent, SessionSnapshotEventSchema } from "@unharness/protocol";
import {
  type ConformanceReport,
  runConformanceCli,
  runConformanceSuite,
} from "@unharness/protocol/conformance";
import type { SessionEventLog } from "@unharness/protocol/server";
import { checkGoldenStreams, GOLDEN_DIR, type GoldenFrameRecord } from "../generate-golden";
import { NAMED_SCENARIOS } from "../scenarios";
import { startReferenceServer } from "../server";

describe("USP conformance suite against reference-server", () => {
  test("reference server passes 100% of conformance checks (including cookie CSRF, scopes, expiry, and approvals)", async () => {
    const handle = await startReferenceServer({
      hostname: "127.0.0.1",
      port: 0,
      dbPath: ":memory:",
      scenario: "approval-race",
      stepDelayMs: 15,
      keepaliveIntervalMs: 60_000,
      maxAttachmentBytes: 64 * 1024,
      acceptedAttachmentTypes: ["image/*", "text/*", "application/pdf", "application/json"],
      liveVoice: { authTimeoutMs: 150 },
    });

    const requestGroup = (sessionId: string, expiresAt?: string) =>
      handle.simulator.requestQuestion(handle.hub.getSession(sessionId) as SessionEventLog, {
        prompt: "Conformance group",
        options: [],
        allow_text: false,
        questions: [
          {
            id: "pick",
            header: "Pick",
            prompt: "Pick one",
            options: [{ id: "a", label: "A" }],
            allow_text: false,
          },
          { id: "note", header: "Note", prompt: "Say why", options: [], allow_text: true },
        ],
        expires_at: expiresAt,
      });

    try {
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
        createQuestion: async (sessionId, { multiSelect }) => {
          handle.simulator.requestQuestion(handle.hub.getSession(sessionId) as SessionEventLog, {
            prompt: "Conformance question",
            options: [
              { id: "a", label: "A" },
              { id: "b", label: "B" },
            ],
            multi_select: multiSelect,
            allow_text: false,
          });
        },
        createQuestionGroup: async (sessionId) => {
          requestGroup(sessionId);
        },
        createExpiredQuestionGroup: async (sessionId) =>
          requestGroup(sessionId, new Date(Date.now() - 1_000).toISOString()),
        createExpiredApproval: async (sessionId) => {
          const req = await handle.simulator.requestApproval(
            {
              session_id: sessionId,
              tool_name: "expired_probe",
              args: { probe: true },
              title: "Expired conformance probe",
              risk: "normal",
              warnings: [],
              expires_at: new Date(Date.now() - 1_000).toISOString(),
              options: [{ id: "allow", label: "Allow", kind: "allow_once" }],
            },
            "direct_host",
          );
          return {
            approval_id: req.approval_id,
            option_id: "allow",
            action_hash: req.action_hash,
          };
        },
        triggerWait: async (sessionId, kind) => {
          const session = handle.hub.getSession(sessionId);
          if (session === null) {
            throw new Error(`Unknown session "${sessionId}"`);
          }
          return handle.simulator.startWaitRun(session, kind);
        },
        setSessionError: async (sessionId, error) => {
          const session = handle.hub.getSession(sessionId);
          if (session === null) {
            throw new Error(`Unknown session "${sessionId}"`);
          }
          handle.simulator.setSessionError(session, error);
        },
        setPlan: async (sessionId, plan) => {
          const session = handle.hub.getSession(sessionId);
          if (session === null) {
            throw new Error(`Unknown session "${sessionId}"`);
          }
          handle.simulator.setPlan(session, plan);
        },
        removePlan: async (sessionId, filter) => {
          const session = handle.hub.getSession(sessionId);
          if (session === null) {
            throw new Error(`Unknown session "${sessionId}"`);
          }
          handle.simulator.removePlan(session, filter);
        },
        triggerPlanAutoClearRun: async (sessionId) => {
          const session = handle.hub.getSession(sessionId);
          if (session === null) {
            throw new Error(`Unknown session "${sessionId}"`);
          }
          return handle.simulator.startPlanAutoClearRun(session);
        },
        createExpiredAudioTicket: async ({ sessionId, callId, deviceId }) => {
          const issued = await handle.liveAudioTickets.issue({
            sessionId,
            callId,
            deviceId,
            ttlMs: 1_000,
            now: Date.now() - 60_000,
          });
          return issued.ticket;
        },
        seedRunTrace: async (sessionId, trace) => {
          handle.store.saveRunTrace(sessionId, trace);
        },
        emitUsageRuns: async (sessionId, usages) => {
          const session = handle.hub.getSession(sessionId);
          if (session === null) {
            throw new Error(`Unknown session "${sessionId}"`);
          }
          handle.simulator.emitUsageRuns(session, usages);
        },
      });

      const failures = report.checks.filter((c) => c.status === "fail");
      expect(failures).toEqual([]);
      expect(report.ok).toBe(true);
      expect(report.summary.failed).toBe(0);
      // Every check passes except the https-only TLS probe, session_options.contract, and sessions.handoff (only advertised on multi-agent/handoff)
      const unexpectedSkipped = report.checks.filter(
        (c) =>
          c.status === "skip" &&
          c.id !== "transport.tls_x25519mlkem768" &&
          c.id !== "session_options.contract" &&
          c.id !== "sessions.handoff",
      );
      expect(unexpectedSkipped).toEqual([]);
      expect(report.checks.find((c) => c.id === "messages.delete_message")?.status).toBe("pass");
      expect(report.checks.find((c) => c.id === "messages.message_feedback")?.status).toBe("pass");
      expect(report.checks.find((c) => c.id === "messages.attachments_echo")?.status).toBe("pass");
      expect(report.checks.find((c) => c.id === "messages.attachments_type_refusal")?.status).toBe(
        "pass",
      );
      expect(report.checks.find((c) => c.id === "messages.attachments_size_refusal")?.status).toBe(
        "pass",
      );
      expect(report.checks.find((c) => c.id === "search.contract")?.status).toBe("pass");
      expect(report.checks.find((c) => c.id === "questions.option_ids")?.detail).toBe(
        "answered single-select and multi-select",
      );
      expect(report.checks.find((c) => c.id === "questions.group")?.detail).toBe(
        "answered, dismissed, expired",
      );
      expect(report.checks.find((c) => c.id === "run_traces.capability_gating")?.status).toBe(
        "pass",
      );
      expect(report.checks.find((c) => c.id === "run_traces.contract")?.status).toBe("pass");
      expect(report.checks.find((c) => c.id === "run_traces.unknown_span_kind")?.status).toBe(
        "pass",
      );
      expect(report.checks.find((c) => c.id === "presence.device_presence")?.status).toBe("pass");
      expect(report.checks.find((c) => c.id === "wait_status.wait_lifecycle")?.status).toBe("pass");
      expect(report.checks.find((c) => c.id === "wait_status.session_error")?.status).toBe("pass");
      expect(report.checks.find((c) => c.id === "plans.lifecycle")?.status).toBe("pass");
      expect(report.checks.find((c) => c.id === "sessions.create_session")?.status).toBe("pass");
      expect(report.checks.find((c) => c.id === "sessions.rename_session")?.status).toBe("pass");
      expect(report.checks.find((c) => c.id === "sessions.archive_session")?.status).toBe("pass");
      expect(report.checks.find((c) => c.id === "device_admin.scope_enforcement")?.status).toBe(
        "pass",
      );
      expect(
        report.checks.find((c) => c.id === "device_admin.list_devices_no_token_material")?.status,
      ).toBe("pass");
      expect(
        report.checks.find((c) => c.id === "device_admin.mint_pairing_code_scope_ceiling")?.status,
      ).toBe("pass");
      expect(
        report.checks.find((c) => c.id === "device_admin.revoke_closes_live_stream")?.status,
      ).toBe("pass");
      expect(report.checks.find((c) => c.id === "session_options.capability_gating")?.status).toBe(
        "pass",
      );
      expect(report.checks.find((c) => c.id === "session_options.contract")?.status).toBe("skip");
      expect(report.checks.find((c) => c.id === "live_voice.lifecycle_auth")?.status).toBe("pass");
      expect(
        report.checks.find((c) => c.id === "live_voice.websocket_audio_security")?.status,
      ).toBe("pass");
      expect(
        report.checks.find((c) => c.id === "live_voice.transfer_reconnect_and_trace")?.status,
      ).toBe("pass");
      expect(report.checks.find((c) => c.id === "sessions.delete_session")?.status).toBe("pass");
      expect(report.checks.find((c) => c.id === "sessions.handoff")?.status).toBe("skip");
      for (const id of [
        "usage_summary.capability_gating",
        "usage_summary.contract",
        "usage_summary.totals_and_truncation",
        "usage_summary.unknown_dimension",
      ]) {
        expect(report.checks.find((c) => c.id === id)?.status).toBe("pass");
      }
      expect(report.summary.passed).toBe(47);
    } finally {
      handle.stop();
    }
  });

  test("one-command CLI runs against base URL + pairing link and emits machine-readable JSON", async () => {
    const handle = await startReferenceServer({
      hostname: "127.0.0.1",
      port: 0,
      dbPath: ":memory:",
      scenario: "approval-race",
      stepDelayMs: 15,
      keepaliveIntervalMs: 60_000,
      maxAttachmentBytes: 64 * 1024,
      acceptedAttachmentTypes: ["image/*", "text/*", "application/pdf", "application/json"],
      liveVoice: { authTimeoutMs: 150 },
    });

    try {
      const primary = await handle.mintPairingCode({ scopes: ["read", "send", "approve"] });
      const cookie = await handle.mintPairingCode({ scopes: ["read", "send", "approve"] });
      const readOnly = await handle.mintPairingCode({ scopes: ["read"] });
      const sendOnly = await handle.mintPairingCode({ scopes: ["send"] });
      const admin = await handle.mintPairingCode({ scopes: ["read", "send", "approve", "admin"] });

      const out: string[] = [];
      const err: string[] = [];
      const exitCode = await runConformanceCli(
        [
          "--url",
          handle.url,
          "--pair",
          primary.url,
          "--cookie-pair",
          cookie.url,
          "--read-only-pair",
          readOnly.url,
          "--send-only-pair",
          sendOnly.url,
          "--admin-pair",
          admin.url,
          "--json",
        ],
        {
          stdout: (line) => out.push(line),
          stderr: (line) => err.push(line),
        },
      );

      expect(err).toEqual([]);
      expect(exitCode).toBe(0);
      const parsed = JSON.parse(out.join("\n")) as ConformanceReport;
      expect(parsed.ok).toBe(true);
      expect(parsed.protocol).toBe("usp/1");
      expect(parsed.summary.failed).toBe(0);
      expect(parsed.checks.find((c) => c.id === "messages.delete_message")?.status).toBe("pass");
      expect(parsed.checks.find((c) => c.id === "messages.message_feedback")?.status).toBe("pass");
      expect(parsed.checks.find((c) => c.id === "messages.attachments_echo")?.status).toBe("pass");
      expect(parsed.checks.find((c) => c.id === "messages.attachments_type_refusal")?.status).toBe(
        "pass",
      );
      expect(parsed.checks.find((c) => c.id === "messages.attachments_size_refusal")?.status).toBe(
        "pass",
      );
      expect(parsed.checks.find((c) => c.id === "search.contract")?.status).toBe("pass");
      expect(parsed.checks.find((c) => c.id === "presence.device_presence")?.status).toBe("pass");
      expect(parsed.checks.find((c) => c.id === "wait_status.wait_lifecycle")?.status).toBe("pass");
      expect(parsed.checks.find((c) => c.id === "plans.lifecycle")?.status).toBe("pass");
      expect(parsed.checks.find((c) => c.id === "sessions.create_session")?.status).toBe("pass");
      expect(parsed.checks.find((c) => c.id === "sessions.rename_session")?.status).toBe("pass");
      expect(parsed.checks.find((c) => c.id === "sessions.archive_session")?.status).toBe("pass");
      expect(parsed.checks.find((c) => c.id === "sessions.delete_session")?.status).toBe("pass");
      expect(parsed.checks.find((c) => c.id === "device_admin.scope_enforcement")?.status).toBe(
        "pass",
      );
      expect(
        parsed.checks.find((c) => c.id === "device_admin.list_devices_no_token_material")?.status,
      ).toBe("pass");
      expect(
        parsed.checks.find((c) => c.id === "device_admin.mint_pairing_code_scope_ceiling")?.status,
      ).toBe("pass");
      expect(
        parsed.checks.find((c) => c.id === "device_admin.revoke_closes_live_stream")?.status,
      ).toBe("pass");
      expect(parsed.checks.find((c) => c.id === "session_options.capability_gating")?.status).toBe(
        "pass",
      );
      expect(parsed.checks.find((c) => c.id === "live_voice.lifecycle_auth")?.status).toBe("pass");
      expect(parsed.checks.find((c) => c.id === "run_traces.contract")?.status).toBe("pass");
      expect(parsed.checks.find((c) => c.id === "run_traces.unknown_span_kind")?.status).toBe(
        "pass",
      );
      expect(parsed.checks.find((c) => c.id === "usage_summary.contract")?.status).toBe("pass");
      expect(parsed.summary.passed).toBe(43);
    } finally {
      handle.stop();
    }
  });

  test("capability-gated delete_message and optional presence checks skip cleanly when unsupported", async () => {
    const handle = await startReferenceServer({
      hostname: "127.0.0.1",
      port: 0,
      dbPath: ":memory:",
      scenario: "approval-race",
      stepDelayMs: 15,
      keepaliveIntervalMs: 60_000,
      capabilities: { run_traces: false, usage_summary: false },
    });

    const proxy = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        if (req.method === "POST" && url.pathname === "/usp/v1/presence") {
          return new Response(
            JSON.stringify({
              type: "https://unharness.dev/problems/capability_unsupported",
              title: "Capability Unsupported",
              status: 501,
              code: "capability_unsupported",
            }),
            { status: 501, headers: { "Content-Type": "application/problem+json" } },
          );
        }
        const upstream = await fetch(`${handle.url}${url.pathname}${url.search}`, {
          method: req.method,
          headers: req.headers,
          body: req.method === "GET" || req.method === "HEAD" ? undefined : req.body,
        });
        if (req.method === "GET" && url.pathname === "/usp/v1/info" && upstream.status === 200) {
          const info = (await upstream.json()) as { capabilities: Record<string, unknown> };
          info.capabilities.delete_message = false;
          info.capabilities.message_feedback = false;
          info.capabilities.wait_status = false;
          info.capabilities.plans = false;
          info.capabilities.create_session = false;
          info.capabilities.rename_session = false;
          info.capabilities.archive_session = false;
          info.capabilities.live_voice = false;
          return new Response(JSON.stringify(info), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return upstream;
      },
    });

    try {
      const primary = await handle.mintPairingCode({ scopes: ["read", "send", "approve"] });
      const report = await runConformanceSuite({
        baseUrl: `http://127.0.0.1:${proxy.port}`,
        pairingLink: primary.code,
      });

      expect(report.ok).toBe(true);
      expect(report.summary.failed).toBe(0);
      expect(report.checks.find((c) => c.id === "messages.delete_message")?.status).toBe("skip");
      expect(report.checks.find((c) => c.id === "messages.message_feedback")?.status).toBe("skip");
      expect(report.checks.find((c) => c.id === "messages.attachments_type_refusal")?.status).toBe(
        "skip",
      );
      expect(report.checks.find((c) => c.id === "messages.attachments_echo")?.status).toBe("pass");
      expect(report.checks.find((c) => c.id === "presence.device_presence")?.status).toBe("skip");
      expect(report.checks.find((c) => c.id === "wait_status.wait_lifecycle")?.status).toBe("skip");
      expect(report.checks.find((c) => c.id === "wait_status.session_error")?.status).toBe("skip");
      expect(report.checks.find((c) => c.id === "plans.lifecycle")?.status).toBe("skip");
      expect(report.checks.find((c) => c.id === "sessions.create_session")?.status).toBe("skip");
      expect(report.checks.find((c) => c.id === "sessions.rename_session")?.status).toBe("skip");
      expect(report.checks.find((c) => c.id === "sessions.archive_session")?.status).toBe("skip");
      expect(report.checks.find((c) => c.id === "run_traces.capability_gating")?.status).toBe(
        "pass",
      );
      expect(report.checks.find((c) => c.id === "run_traces.contract")?.status).toBe("skip");
      expect(report.checks.find((c) => c.id === "usage_summary.capability_gating")?.status).toBe(
        "pass",
      );
      expect(report.checks.find((c) => c.id === "usage_summary.contract")?.status).toBe("skip");
      expect(report.checks.find((c) => c.id === "run_traces.unknown_span_kind")?.status).toBe(
        "skip",
      );
      expect(report.checks.find((c) => c.id === "live_voice.lifecycle_auth")?.status).toBe("skip");
      expect(
        report.checks.find((c) => c.id === "live_voice.websocket_audio_security")?.status,
      ).toBe("skip");
      expect(
        report.checks.find((c) => c.id === "live_voice.transfer_reconnect_and_trace")?.status,
      ).toBe("skip");
    } finally {
      proxy.stop(true);
      handle.stop();
    }
  });

  test("multi-agent scenario passes lifecycle conformance checks with backend-declared creation options", async () => {
    const handle = await startReferenceServer({
      hostname: "127.0.0.1",
      port: 0,
      dbPath: ":memory:",
      scenario: "multi-agent",
      stepDelayMs: 15,
      keepaliveIntervalMs: 60_000,
      liveVoice: { authTimeoutMs: 150 },
    });
    try {
      const primary = await handle.mintPairingCode({ scopes: ["read", "send", "approve"] });
      const report = await runConformanceSuite({
        baseUrl: handle.url,
        pairingLink: primary.url,
        mintPairingCode: async (opts) => {
          const minted = await handle.mintPairingCode(opts);
          return { code: minted.code, scopes: minted.scopes };
        },
        createPendingApproval: async (sessionId) => {
          await handle.simulator.requestApproval(
            {
              session_id: sessionId,
              tool_name: "conformance_probe",
              args: { probe: true },
              title: "Pending conformance probe",
              risk: "normal",
              warnings: [],
              expires_at: new Date(Date.now() + 60_000).toISOString(),
              options: [{ id: "allow", label: "Allow", kind: "allow_once" }],
            },
            "direct_host",
          );
        },
      });
      expect(report.checks.filter((c) => c.status === "fail")).toEqual([]);
      expect(report.ok).toBe(true);
      expect(report.summary.failed).toBe(0);
      expect(report.checks.find((c) => c.id === "sessions.create_session")?.status).toBe("pass");
      expect(report.checks.find((c) => c.id === "sessions.handoff")?.status).toBe("pass");
      expect(report.checks.find((c) => c.id === "sessions.rename_session")?.status).toBe("pass");
      expect(report.checks.find((c) => c.id === "sessions.archive_session")?.status).toBe("pass");
      expect(report.checks.find((c) => c.id === "session_options.capability_gating")?.status).toBe(
        "pass",
      );
      expect(report.checks.find((c) => c.id === "session_options.contract")?.status).toBe("pass");
    } finally {
      handle.stop();
    }
  });

  test("published golden JSONL streams and expected snapshots match all named scenarios with zero drift and valid USP schemas", async () => {
    const drift = await checkGoldenStreams();
    expect(drift.mismatches).toEqual([]);
    expect(drift.ok).toBe(true);

    for (const scenario of NAMED_SCENARIOS) {
      const raw = await readFile(join(GOLDEN_DIR, `${scenario}.jsonl`), "utf8");
      const lines = raw.trim().split("\n");
      expect(lines.length).toBeGreaterThan(1);

      for (const line of lines) {
        const record = JSON.parse(line) as GoldenFrameRecord;
        const parsed = parseSessionStreamEvent(record.event, record.data);
        expect(parsed.ok).toBe(true);
        if (parsed.ok) {
          expect(parsed.value.known).toBe(true);
        }
      }

      const lastRecord = JSON.parse(lines[lines.length - 1] ?? "{}") as GoldenFrameRecord;
      expect(lastRecord.event).toBe("replay.complete");
      expect(lastRecord.id).toBeUndefined();

      const snapshotRaw = JSON.parse(
        await readFile(join(GOLDEN_DIR, `${scenario}.snapshot.json`), "utf8"),
      ) as unknown;
      const parsedSnapshot = SessionSnapshotEventSchema.safeParse(snapshotRaw);
      expect(parsedSnapshot.success).toBe(true);
      if (parsedSnapshot.success) {
        expect(parsedSnapshot.data.last_seq).toBe(
          (lastRecord.data as { last_seq: number }).last_seq,
        );
      }
    }
  });
});
