import { USP_PROTOCOL_VERSION } from "../schemas/common";
import { generateUuidV7 } from "../uuidv7";
import { runApprovalChecks } from "./checks/approvals";
import {
  runAuthSecurityChecks,
  runDeviceRevocationCheck,
  runFailClosedCheck,
  runInfoCheck,
  runPairingCheck,
  runTransportCheck,
} from "./checks/auth";
import { runDeleteMessageCheck } from "./checks/delete-message";
import { runDeviceAdminChecks } from "./checks/device-admin";
import { runLiveVoiceChecks } from "./checks/live-voice";
import { runMessageFeedbackCheck } from "./checks/message-feedback";
import { runMessageChecks } from "./checks/messages";
import { runPlanChecks } from "./checks/plans";
import { runPresenceCheck } from "./checks/presence";
import { runQuestionChecks } from "./checks/questions";
import { runRunTracesChecks } from "./checks/run-traces";
import { runSearchChecks } from "./checks/search";
import { runSessionLifecycleChecks } from "./checks/session-lifecycle";
import { runSessionOptionsChecks } from "./checks/session-options";
import { runStreamChecks } from "./checks/streams";
import { runUsageSummaryChecks } from "./checks/usage-summary";
import { runWaitStatusChecks } from "./checks/wait-status";
import {
  createConformanceContext,
  extractBaseUrlFromPairingLink,
  extractPairingCode,
} from "./context";
import type { ConformanceReport, ConformanceRunnerOptions } from "./types";

export { extractBaseUrlFromPairingLink, extractPairingCode, generateUuidV7 };

/**
 * Execute the full USP v1 conformance suite against a target backend URL and pairing link.
 *
 * Returns a machine-readable `ConformanceReport` with per-check pass/fail/skip outcomes.
 */
export async function runConformanceSuite(
  options: ConformanceRunnerOptions,
): Promise<ConformanceReport> {
  const startedAtMs = Date.now();
  const startedAt = new Date(startedAtMs).toISOString();
  const ctx = createConformanceContext(options);

  const buildReport = (): ConformanceReport => {
    const finishedAtMs = Date.now();
    let passed = 0;
    let failed = 0;
    let skipped = 0;
    for (const check of ctx.checks) {
      if (check.status === "pass") passed += 1;
      else if (check.status === "fail") failed += 1;
      else skipped += 1;
    }
    return {
      protocol: USP_PROTOCOL_VERSION,
      target: ctx.normalizedBaseUrl,
      started_at: startedAt,
      finished_at: new Date(finishedAtMs).toISOString(),
      duration_ms: finishedAtMs - startedAtMs,
      ok: failed === 0,
      summary: {
        total: ctx.checks.length,
        passed,
        failed,
        skipped,
      },
      checks: ctx.checks,
    };
  };

  // 1. Transport security + native TCP TLS 1.3 X25519MLKEM768 probe
  if (!(await runTransportCheck(ctx))) {
    return buildReport();
  }

  // 2. Fail-closed 401 on all authenticated routes
  await runFailClosedCheck(ctx);

  // 3. Single-use expiring pairing code exchange
  if (!(await runPairingCheck(ctx)) || ctx.primaryToken === "") {
    return buildReport();
  }

  // 4. GET /info capability schema
  if (!(await runInfoCheck(ctx)) || ctx.info === null) {
    return buildReport();
  }

  // 5. Discover target session
  try {
    ctx.initialSession = await ctx.discoverSession();
  } catch (err) {
    ctx.checks.push({
      id: "sessions.index",
      name: "GET /sessions index discovery",
      status: "fail",
      duration_ms: 0,
      detail: err instanceof Error ? err.message : String(err),
    });
    return buildReport();
  }

  // 6. Contract check groups (scoped credentials cleaned up in finally)
  try {
    await runAuthSecurityChecks(ctx);
    await runStreamChecks(ctx);
    await runMessageChecks(ctx);
    await runDeleteMessageCheck(ctx);
    await runMessageFeedbackCheck(ctx);
    await runSearchChecks(ctx);
    await runRunTracesChecks(ctx);
    await runUsageSummaryChecks(ctx);
    await runPresenceCheck(ctx);
    await runWaitStatusChecks(ctx);
    await runPlanChecks(ctx);
    await runSessionLifecycleChecks(ctx);
    await runSessionOptionsChecks(ctx);
    await runDeviceAdminChecks(ctx);
    await runApprovalChecks(ctx);
    await runQuestionChecks(ctx);
    await runLiveVoiceChecks(ctx);
  } finally {
    await ctx.cleanupScopedCredentials();
  }

  // 7. Device revocation (`DELETE /devices/current` invalidates primary token immediately)
  await runDeviceRevocationCheck(ctx);

  return buildReport();
}
