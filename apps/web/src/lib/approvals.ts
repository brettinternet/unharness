import {
  type ApprovalOption,
  type ApprovalOptionKind,
  type ApprovalRequest,
  type ApprovalResolveResultStatus,
  type ResolveApprovalsRequest,
  type ResolveApprovalsResponse,
  ResolveApprovalsResponseSchema,
  type UspAuth,
} from "@unharness/protocol";
import {
  buildAuthRequestInit,
  buildHomeEndpoint,
  type FetchLike,
  readProblem,
  resolveRequestAuth,
  UspApiError,
} from "./api";

export async function resolveApprovals(
  origin: string,
  request: ResolveApprovalsRequest,
  fetchFn: FetchLike = fetch,
  auth?: UspAuth,
): Promise<ResolveApprovalsResponse> {
  const url = buildHomeEndpoint(origin, "/approvals/resolve");
  const { credentials, headers } = buildAuthRequestInit(resolveRequestAuth(origin, auth), {
    "Content-Type": "application/json",
    Accept: "application/json",
  });
  const response = await fetchFn(url, {
    method: "POST",
    credentials,
    headers,
    body: JSON.stringify(request),
  });

  if (!response.ok) {
    const problem = await readProblem(response);
    throw new UspApiError(
      response.status,
      problem?.code ?? "invalid_request",
      problem?.detail ?? problem?.title ?? `Approval resolve failed (HTTP ${response.status})`,
      problem,
    );
  }

  const json: unknown = await response.json();
  const parsed = ResolveApprovalsResponseSchema.safeParse(json);
  if (!parsed.success) {
    throw new UspApiError(
      502,
      "invalid_response",
      "Invalid /approvals/resolve payload from backend",
    );
  }
  return parsed.data;
}

export const LONG_ARG_VALUE_CHARS = 120;
export const LONG_ARG_VALUE_LINES = 3;
export const HOLD_TO_APPROVE_MS = 850;

export interface BoundArgField {
  key: string;
  label: string;
  value: string;
  preview: string;
  isLong: boolean;
}

export interface ExpiryCountdown {
  expired: boolean;
  remainingMs: number;
  label: string;
}

export interface BatchApprovableItem {
  approval: ApprovalRequest;
  option: ApprovalOption;
}

export function isApproveOptionKind(kind: ApprovalOptionKind): boolean {
  return kind === "allow_once" || kind === "allow_always";
}

function formatFieldLabel(key: string): string {
  return key.replace(/_/g, " ");
}

function formatArgValue(value: unknown): string {
  if (value === null) return "null";
  if (value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    if (
      value.every(
        (item) => typeof item === "string" || typeof item === "number" || typeof item === "boolean",
      )
    ) {
      return value.map(String).join(", ");
    }
    return JSON.stringify(value, null, 2);
  }
  return JSON.stringify(value, null, 2);
}

/**
 * Derive a deterministic on-device preview of every field in the bound `args` object.
 * Never relies on any server-supplied summary so injected payloads cannot hide behind
 * a benign title (`docs/security.md` §4).
 */
export function extractBoundArgsFields(args: Record<string, unknown>): BoundArgField[] {
  const keys = Object.keys(args);
  return keys.map((key) => {
    const value = formatArgValue(args[key]);
    const lines = value.split("\n");
    const isLong = value.length > LONG_ARG_VALUE_CHARS || lines.length > LONG_ARG_VALUE_LINES;
    let preview = value;
    if (isLong) {
      const clippedLines = lines.slice(0, LONG_ARG_VALUE_LINES).join("\n");
      preview =
        clippedLines.length > LONG_ARG_VALUE_CHARS
          ? `${clippedLines.slice(0, LONG_ARG_VALUE_CHARS)}…`
          : `${clippedLines}…`;
    }
    return {
      key,
      label: formatFieldLabel(key),
      value,
      preview,
      isLong,
    };
  });
}

/** Format remaining time until `expiresAt` (RFC 3339 UTC). */
export function formatExpiryCountdown(
  expiresAt: string,
  nowMs: number = Date.now(),
): ExpiryCountdown {
  const expiresMs = Date.parse(expiresAt);
  if (!Number.isFinite(expiresMs)) {
    return { expired: false, remainingMs: Number.POSITIVE_INFINITY, label: "" };
  }
  const remainingMs = expiresMs - nowMs;
  if (remainingMs <= 0) {
    return { expired: true, remainingMs: 0, label: "Expired" };
  }
  const totalSeconds = Math.ceil(remainingMs / 1000);
  if (totalSeconds < 60) {
    return { expired: false, remainingMs, label: `${totalSeconds}s` };
  }
  const totalMinutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (totalMinutes < 60) {
    return {
      expired: false,
      remainingMs,
      label: seconds > 0 ? `${totalMinutes}m ${seconds}s` : `${totalMinutes}m`,
    };
  }
  const totalHours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (totalHours < 24) {
    return {
      expired: false,
      remainingMs,
      label: minutes > 0 ? `${totalHours}h ${minutes}m` : `${totalHours}h`,
    };
  }
  const days = Math.floor(totalHours / 24);
  return { expired: false, remainingMs, label: `${days}d` };
}

/**
 * Select approvals eligible for batch approval (`docs/protocol.md` §5, `docs/security.md` §4):
 * - Local `action_hash` MUST be verified.
 * - Approval MUST NOT be expired.
 * - Unreviewed `risk: "high"` approvals are strictly excluded.
 * - Only options with `kind: "allow_once"` (never `allow_always`) are selected.
 */
export function getBatchApprovableItems(
  approvals: readonly ApprovalRequest[],
  options: {
    verifiedHashes: Readonly<Record<string, boolean>>;
    reviewedHighRiskIds?: ReadonlySet<string>;
    nowMs?: number;
  },
): BatchApprovableItem[] {
  const nowMs = options.nowMs ?? Date.now();
  const reviewed = options.reviewedHighRiskIds;
  const eligible: BatchApprovableItem[] = [];

  for (const approval of approvals) {
    if (options.verifiedHashes[approval.approval_id] !== true) {
      continue;
    }
    if (formatExpiryCountdown(approval.expires_at, nowMs).expired) {
      continue;
    }
    if (approval.risk === "high" && !reviewed?.has(approval.approval_id)) {
      continue;
    }
    const allowOnce = approval.options.find((opt) => opt.kind === "allow_once");
    if (!allowOnce) {
      continue;
    }
    eligible.push({ approval, option: allowOnce });
  }

  return eligible;
}

/** User-facing message for per-item `POST /approvals/resolve` results. */
export function formatResolutionResultMessage(status: ApprovalResolveResultStatus): string {
  switch (status) {
    case "resolved":
      return "Resolved";
    case "action_hash_mismatch":
      return "Action hash mismatch — payload changed before approval";
    case "already_resolved":
      return "Already resolved on another device";
    case "expired":
      return "Approval expired";
    case "not_found":
      return "Approval not found";
    case "invalid_option":
      return "Selected option is invalid";
  }
}
