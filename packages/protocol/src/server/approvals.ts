import { canonicalJson, computeActionHash } from "../action-hash";
import {
  type ApprovalOption,
  type ApprovalProvenance,
  type ApprovalRequest,
  ApprovalRequestSchema,
  type ApprovalResolutionItem,
  type ApprovalResolutionResult,
  type ApprovalResolveResultStatus,
  type ApprovalRisk,
  type ResolveApprovalsRequest,
  ResolveApprovalsRequestSchema,
} from "../schemas/approvals";
import type { ProblemDetails } from "../schemas/common";
import type { ApprovalResolvedPayload } from "../schemas/events";
import { constantTimeEqual, randomBase64Url } from "./crypto";
import { problemDetails } from "./problem";

/** Maximum byte size of canonical JSON `args` bound to an approval (256 KiB per USP §5). */
export const MAX_APPROVAL_ARGS_BYTES = 256 * 1024;

const utf8Encoder = new TextEncoder();

export type ApprovalState = "pending" | "resolved" | "expired" | "withdrawn";

export interface CreateApprovalInput {
  session_id: string;
  approval_id?: string;
  tool_name: string;
  args: Record<string, unknown>;
  title: string;
  risk: ApprovalRisk;
  host_badge?: string;
  warnings?: string[];
  provenance?: ApprovalProvenance;
  expires_at: string;
  options: ApprovalOption[];
  run_id?: string;
}

export interface ApprovalRecord {
  readonly request: ApprovalRequest;
  readonly expires_at_ms: number;
  state: ApprovalState;
  resolved_option_id?: string;
  resolved_by?: string;
  resolved_at?: string;
}

export interface SingleApprovalResolveOutcome {
  approval_id: string;
  status: ApprovalResolveResultStatus;
  approval?: ApprovalRequest;
  resolved_event?: ApprovalResolvedPayload;
}

export type BatchApprovalResolveResult =
  | {
      ok: true;
      results: ApprovalResolutionResult[];
      resolved_events: ApprovalResolvedPayload[];
    }
  | {
      ok: false;
      status: 400 | 501;
      problem: ProblemDetails;
    };

export interface ApprovalManagerOptions {
  /** Clock function for deterministic testing (default: `Date.now`). */
  now?: () => number;
  /** Called after an approval is created. */
  onRequested?: (approval: ApprovalRequest) => void | Promise<void>;
  /** Called after an approval transitions to `resolved`, `expired`, or `withdrawn`. */
  onResolved?: (event: ApprovalResolvedPayload, approval: ApprovalRequest) => void | Promise<void>;
}

/**
 * Content-bound approval manager.
 *
 * - Computes `action_hash = SHA-256(tool_name || 0x00 || JCS(args))` on creation.
 * - Verifies echoed `action_hash` in constant time on resolution.
 * - Consumes each pending approval atomically once (synchronous check-and-transition
 *   before any `await`), so concurrent resolves deterministically yield one `"resolved"`
 *   and `"already_resolved"` for all losers.
 */
export class ApprovalManager {
  private readonly now: () => number;
  private readonly onRequested?: ApprovalManagerOptions["onRequested"];
  private readonly onResolved?: ApprovalManagerOptions["onResolved"];
  private readonly records = new Map<string, ApprovalRecord>();

  constructor(options: ApprovalManagerOptions = {}) {
    this.now = options.now ?? Date.now;
    this.onRequested = options.onRequested;
    this.onResolved = options.onResolved;
  }

  /** Create a pending approval with server-computed `action_hash`. */
  async createApproval(input: CreateApprovalInput): Promise<ApprovalRequest> {
    const canonicalArgs = canonicalJson(input.args);
    const argsBytes = utf8Encoder.encode(canonicalArgs).byteLength;
    if (argsBytes > MAX_APPROVAL_ARGS_BYTES) {
      throw new RangeError(
        `Approval args exceed ${MAX_APPROVAL_ARGS_BYTES} bytes (got ${argsBytes} bytes)`,
      );
    }

    const optionIds = new Set<string>();
    for (const option of input.options) {
      if (optionIds.has(option.id)) {
        throw new TypeError(`Duplicate approval option id: ${option.id}`);
      }
      optionIds.add(option.id);
    }

    const expiresAtMs = Date.parse(input.expires_at);
    if (!Number.isFinite(expiresAtMs)) {
      throw new TypeError(`Invalid expires_at timestamp: ${input.expires_at}`);
    }

    const approvalId = input.approval_id ?? `appr_${randomBase64Url(12)}`;
    if (this.records.has(approvalId)) {
      throw new Error(`Approval "${approvalId}" already exists`);
    }

    const actionHash = await computeActionHash(input.tool_name, input.args);

    const request: ApprovalRequest = {
      session_id: input.session_id,
      approval_id: approvalId,
      tool_name: input.tool_name,
      args: structuredClone(input.args),
      action_hash: actionHash,
      title: input.title,
      risk: input.risk,
      warnings: [...(input.warnings ?? [])],
      expires_at: input.expires_at,
      options: input.options.map((option) => ({ ...option })),
    };
    if (input.host_badge !== undefined) {
      request.host_badge = input.host_badge;
    }
    if (input.provenance !== undefined) {
      request.provenance = structuredClone(input.provenance);
    }
    if (input.run_id !== undefined) {
      request.run_id = input.run_id;
    }

    const validated = ApprovalRequestSchema.safeParse(request);
    if (!validated.success) {
      throw new TypeError(`Invalid approval request: ${validated.error.message}`);
    }

    const record: ApprovalRecord = {
      request: validated.data,
      expires_at_ms: expiresAtMs,
      state: "pending",
    };
    this.records.set(approvalId, record);

    await this.onRequested?.(validated.data);
    return structuredClone(validated.data);
  }

  /**
   * Synchronously verify and atomically consume a single approval resolution item.
   *
   * Because state validation and transition execute synchronously with zero `await`s,
   * concurrent resolves against the same `approval_id` cannot double-consume it.
   */
  resolveOneSync(
    item: ApprovalResolutionItem,
    ctx: { resolvedBy?: string; now?: number } = {},
  ): SingleApprovalResolveOutcome {
    const record = this.records.get(item.approval_id);
    if (record === undefined) {
      return { approval_id: item.approval_id, status: "not_found" };
    }

    if (record.state !== "pending") {
      return {
        approval_id: item.approval_id,
        status: record.state === "expired" ? "expired" : "already_resolved",
      };
    }

    const nowMs = ctx.now ?? this.now();
    if (nowMs >= record.expires_at_ms) {
      const resolvedAt = new Date(nowMs).toISOString();
      record.state = "expired";
      record.resolved_at = resolvedAt;
      const expiredEvent: ApprovalResolvedPayload = {
        session_id: record.request.session_id,
        approval_id: record.request.approval_id,
        status: "expired",
        resolved_at: resolvedAt,
      };
      return {
        approval_id: item.approval_id,
        status: "expired",
        approval: record.request,
        resolved_event: expiredEvent,
      };
    }

    const matchingOption = record.request.options.find((opt) => opt.id === item.option_id);
    if (matchingOption === undefined) {
      return { approval_id: item.approval_id, status: "invalid_option" };
    }

    if (!constantTimeEqual(item.action_hash, record.request.action_hash)) {
      return { approval_id: item.approval_id, status: "action_hash_mismatch" };
    }

    const resolvedAt = new Date(nowMs).toISOString();
    record.state = "resolved";
    record.resolved_option_id = matchingOption.id;
    record.resolved_by = ctx.resolvedBy;
    record.resolved_at = resolvedAt;

    const resolvedEvent: ApprovalResolvedPayload = {
      session_id: record.request.session_id,
      approval_id: record.request.approval_id,
      option_id: matchingOption.id,
      status: "resolved",
      resolved_at: resolvedAt,
    };
    if (ctx.resolvedBy !== undefined) {
      resolvedEvent.resolved_by = ctx.resolvedBy;
    }

    return {
      approval_id: item.approval_id,
      status: "resolved",
      approval: record.request,
      resolved_event: resolvedEvent,
    };
  }

  /** Resolve a single approval and invoke the `onResolved` hook if its state transitioned. */
  async resolveOne(
    item: ApprovalResolutionItem,
    ctx: { resolvedBy?: string; now?: number } = {},
  ): Promise<SingleApprovalResolveOutcome> {
    const outcome = this.resolveOneSync(item, ctx);
    if (outcome.resolved_event !== undefined && outcome.approval !== undefined) {
      await this.onResolved?.(outcome.resolved_event, outcome.approval);
    }
    return outcome;
  }

  /**
   * Resolve one or more approvals (`POST /usp/v1/approvals/resolve`), returning per-item results.
   *
   * All state transitions execute synchronously before any `onResolved` callbacks are awaited,
   * preserving atomic single-use consumption under concurrent batch or single resolves.
   */
  async resolveBatch(
    input: ResolveApprovalsRequest | unknown,
    options: {
      allowBatch?: boolean;
      rejectAllowAlwaysInBatch?: boolean;
      rejectHighRiskInBatch?: boolean;
      resolvedBy?: string;
      now?: number;
    } = {},
  ): Promise<BatchApprovalResolveResult> {
    const parsed = ResolveApprovalsRequestSchema.safeParse(input);
    if (!parsed.success) {
      return {
        ok: false,
        status: 400,
        problem: problemDetails(400, "invalid_request", {
          title: "Invalid Approval Resolution Request",
          detail: parsed.error.message,
        }),
      };
    }

    const req = parsed.data;
    if (req.resolutions.length > 1 && options.allowBatch === false) {
      return {
        ok: false,
        status: 501,
        problem: problemDetails(501, "capability_unsupported", {
          title: "Batch Approvals Unsupported",
          detail: "This backend does not support resolving multiple approvals in one request",
        }),
      };
    }

    if (req.resolutions.length > 1) {
      for (const item of req.resolutions) {
        const record = this.records.get(item.approval_id);
        if (record === undefined || record.state !== "pending") {
          continue;
        }
        if (record.request.provenance?.integrity === "untrusted") {
          return {
            ok: false,
            status: 400,
            problem: problemDetails(400, "invalid_request", {
              title: "Untrusted Approval Cannot Be Batch-Resolved",
              detail: `Approval "${item.approval_id}" has untrusted provenance and must be reviewed and resolved individually`,
            }),
          };
        }
        if (options.rejectHighRiskInBatch === true && record.request.risk === "high") {
          return {
            ok: false,
            status: 400,
            problem: problemDetails(400, "invalid_request", {
              title: "High-Risk Approval Cannot Be Batch-Resolved",
              detail: `Approval "${item.approval_id}" is high-risk and must be reviewed and resolved individually`,
            }),
          };
        }
        if (options.rejectAllowAlwaysInBatch === true) {
          const matchingOption = record.request.options.find((opt) => opt.id === item.option_id);
          if (matchingOption?.kind === "allow_always") {
            return {
              ok: false,
              status: 400,
              problem: problemDetails(400, "invalid_request", {
                title: "Persistent Approval Option Disallowed in Batch",
                detail: `Batch approval resolution may not select allow_always option "${item.option_id}"`,
              }),
            };
          }
        }
      }
    }

    const outcomes: SingleApprovalResolveOutcome[] = [];
    for (const item of req.resolutions) {
      outcomes.push(
        this.resolveOneSync(item, {
          resolvedBy: options.resolvedBy,
          now: options.now,
        }),
      );
    }

    const results: ApprovalResolutionResult[] = [];
    const resolvedEvents: ApprovalResolvedPayload[] = [];
    for (const outcome of outcomes) {
      results.push({ approval_id: outcome.approval_id, status: outcome.status });
      if (outcome.resolved_event !== undefined && outcome.approval !== undefined) {
        resolvedEvents.push(outcome.resolved_event);
        await this.onResolved?.(outcome.resolved_event, outcome.approval);
      }
    }

    return {
      ok: true,
      results,
      resolved_events: resolvedEvents,
    };
  }

  /** Withdraw a still-pending approval (e.g. when a run is stopped). */
  async withdrawApproval(
    approvalId: string,
    options: { now?: number } = {},
  ): Promise<ApprovalResolvedPayload | null> {
    const record = this.records.get(approvalId);
    if (record === undefined || record.state !== "pending") {
      return null;
    }
    const resolvedAt = new Date(options.now ?? this.now()).toISOString();
    record.state = "withdrawn";
    record.resolved_at = resolvedAt;
    const event: ApprovalResolvedPayload = {
      session_id: record.request.session_id,
      approval_id: record.request.approval_id,
      status: "withdrawn",
      resolved_at: resolvedAt,
    };
    await this.onResolved?.(event, record.request);
    return event;
  }

  /** Expire all pending approvals whose `expires_at` has passed. */
  async expirePendingApprovals(options: { now?: number } = {}): Promise<ApprovalResolvedPayload[]> {
    const nowMs = options.now ?? this.now();
    const expired: Array<{ event: ApprovalResolvedPayload; approval: ApprovalRequest }> = [];
    for (const record of this.records.values()) {
      if (record.state === "pending" && nowMs >= record.expires_at_ms) {
        const resolvedAt = new Date(nowMs).toISOString();
        record.state = "expired";
        record.resolved_at = resolvedAt;
        expired.push({
          approval: record.request,
          event: {
            session_id: record.request.session_id,
            approval_id: record.request.approval_id,
            status: "expired",
            resolved_at: resolvedAt,
          },
        });
      }
    }

    for (const entry of expired) {
      await this.onResolved?.(entry.event, entry.approval);
    }
    return expired.map((entry) => entry.event);
  }

  /** List currently pending (non-expired) approvals, optionally filtered by `sessionId`. */
  listPendingApprovals(sessionId?: string, nowMs = this.now()): ApprovalRequest[] {
    const result: ApprovalRequest[] = [];
    for (const record of this.records.values()) {
      if (record.state !== "pending") {
        continue;
      }
      if (nowMs >= record.expires_at_ms) {
        continue;
      }
      if (sessionId !== undefined && record.request.session_id !== sessionId) {
        continue;
      }
      result.push(structuredClone(record.request));
    }
    return result;
  }

  /** Inspect an approval record by ID. */
  getApproval(approvalId: string): ApprovalRecord | null {
    const record = this.records.get(approvalId);
    if (record === undefined) {
      return null;
    }
    return {
      ...record,
      request: structuredClone(record.request),
    };
  }
}
