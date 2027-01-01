import type { Scope } from "../schemas/common";
import type { RunUsage } from "../schemas/events";
import type {
  PlanRemovedEvent,
  RunWaitKind,
  SessionError,
  SessionPlan,
} from "../schemas/session-model";
import type { RunTraceResponse } from "../schemas/traces";

export type ConformanceCheckStatus = "pass" | "fail" | "skip";

export interface ConformanceCheckResult {
  /** Stable dot-separated check identifier (e.g. `auth.fail_closed_401`). */
  id: string;
  /** Human-readable description of what the check verifies. */
  name: string;
  status: ConformanceCheckStatus;
  duration_ms: number;
  /** Optional detail explaining a failure or why the check was skipped. */
  detail?: string;
}

export interface ConformanceSummary {
  total: number;
  passed: number;
  failed: number;
  skipped: number;
}

export interface ConformanceReport {
  protocol: "usp/1";
  target: string;
  started_at: string;
  finished_at: string;
  duration_ms: number;
  ok: boolean;
  summary: ConformanceSummary;
  checks: ConformanceCheckResult[];
}

export interface MintedPairingOption {
  code: string;
  scopes: readonly Scope[];
}

export interface ExpiredApprovalHandle {
  approval_id: string;
  option_id: string;
  action_hash: string;
}

export interface ConformanceRunnerOptions {
  /** Target backend base URL (e.g. `https://agent.example.ts.net` or `http://127.0.0.1:4174`). */
  baseUrl: string;
  /** Pairing link (`https://.../#pair=<code>`) or bare pairing code for the primary credential. */
  pairingLink: string;
  /** Optional pairing link/code for cookie-auth + same-site Origin CSRF verification. */
  cookiePairingLink?: string;
  /** Optional `read`-only pairing link/code for scope enforcement (`403 forbidden`). */
  readOnlyPairingLink?: string;
  /** Optional `send`-only pairing link/code for scope enforcement (`403 forbidden`). */
  sendOnlyPairingLink?: string;
  /** Optional `admin`-scoped pairing link/code for `device_admin` conformance checks. */
  adminPairingLink?: string;
  /** Optional expired pairing link/code for pairing-code expiration verification. */
  expiredPairingLink?: string;
  /** Optional known expired approval to verify per-item `expired` resolution status. */
  expiredApproval?: ExpiredApprovalHandle;
  /** Optional programmatic helper (used by test harnesses) to mint scoped/short-TTL pairing codes. */
  mintPairingCode?: (options: {
    scopes?: readonly Scope[];
    ttlMs?: number;
  }) => Promise<MintedPairingOption>;
  /** Optional programmatic helper to create a pending approval when none is present. */
  createPendingApproval?: (sessionId: string) => Promise<void>;
  /** Optional programmatic helper to open a question with at least two options in the session. */
  createQuestion?: (sessionId: string, options: { multiSelect: boolean }) => Promise<void>;
  /** Optional programmatic helper to open a grouped question (`questions[]`) in the session. */
  createQuestionGroup?: (sessionId: string) => Promise<void>;
  /** Optional programmatic helper to open an already-expired grouped question. */
  createExpiredQuestionGroup?: (sessionId: string) => Promise<{ question_id: string }>;
  /** Optional programmatic helper to create an already-expired approval for `expired` status checks. */
  createExpiredApproval?: (sessionId: string) => Promise<ExpiredApprovalHandle>;
  /** Optional programmatic helper to start a run in a provider wait state (returns `run_id`). */
  triggerWait?: (sessionId: string, kind: RunWaitKind) => Promise<string>;
  /** Optional programmatic helper to set or clear an actionable `SessionError` on a session. */
  setSessionError?: (sessionId: string, error: SessionError | null) => Promise<void>;
  /** Optional programmatic helper to set/replace the active non-durable plan on a session. */
  setPlan?: (sessionId: string, plan: SessionPlan) => Promise<void>;
  /** Optional programmatic helper to remove the active non-durable plan on a session. */
  removePlan?: (sessionId: string, filter?: PlanRemovedEvent) => Promise<void>;
  /** Optional programmatic helper to start a run with a run-scoped plan that finishes without `plan.removed`. */
  triggerPlanAutoClearRun?: (sessionId: string) => Promise<string>;
  /** Optional programmatic helper to mint an already-expired `audio_ticket` for Live Voice expiry checks. */
  createExpiredAudioTicket?: (input: {
    sessionId: string;
    callId: string;
    deviceId: string;
  }) => Promise<string>;
  /** Optional programmatic helper to seed a `RunTraceResponse` (e.g. with custom/unknown span kinds) on the backend under test. */
  seedRunTrace?: (sessionId: string, trace: RunTraceResponse) => Promise<void>;
  /**
   * Optional programmatic helper that waits until the backend under test is idle, then makes it
   * emit one completed `run.finished` per usage record in the session, so `usage_summary` checks
   * can verify totals and the per-group row cap with `truncated`. The check first calls it with
   * no usages to settle runs left in flight by earlier checks.
   */
  emitUsageRuns?: (sessionId: string, usages: RunUsage[]) => Promise<void>;
  /** Optional explicit session ID to test (defaults to the `default: true` session or first session). */
  sessionId?: string;
  /** Per-request / stream wait timeout in milliseconds (default: 5_000). */
  timeoutMs?: number;
  /** Skip the native TCP TLS 1.3 X25519MLKEM768 probe even on `https://` targets. */
  skipTlsProbe?: boolean;
}
