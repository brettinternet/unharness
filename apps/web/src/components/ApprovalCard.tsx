import {
  type ApprovalOption,
  type ApprovalRequest,
  type ApprovalResolveResultStatus,
  verifyActionHash,
} from "@unharness/protocol";
import {
  type KeyboardEvent,
  memo,
  type PointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { usePrefersReducedMotion } from "../lib/a11y";
import { resolveApprovals, UspApiError } from "../lib/api";
import {
  extractBoundArgsFields,
  formatExpiryCountdown,
  formatResolutionResultMessage,
  HOLD_TO_APPROVE_MS,
  isApproveOptionKind,
} from "../lib/approvals";
import type { ApprovalRow } from "../lib/timeline";
import { generateUuidV7 } from "../lib/uuidv7";
import { CloseIcon } from "./Icons";

export type HashVerificationState = "verifying" | "verified" | "mismatch";

export interface ApprovalCardProps {
  origin: string;
  approval: ApprovalRequest;
  canApprove: boolean;
  sessionTitle?: string;
  /** Surface context: `"dock"` (inside dock / sheet) or `"thread"` (inline in timeline). */
  surface: "dock" | "thread";
  /** Optional external per-item result (e.g. from batch approve). */
  externalResult?: ApprovalResolveResultStatus | null;
  onHashStatusChange?: (approvalId: string, verified: boolean) => void;
  onHighRiskReviewed?: (approvalId: string) => void;
  onUnauthorized?: () => void;
  onClose?: () => void;
}

interface HoldOptionButtonProps {
  option: ApprovalOption;
  disabled: boolean;
  onConfirm: (option: ApprovalOption) => void;
}

function HoldOptionButton({ option, disabled, onConfirm }: HoldOptionButtonProps) {
  const reducedMotion = usePrefersReducedMotion();
  const [holding, setHolding] = useState(false);
  const [armed, setArmed] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const armButtonRef = useRef<HTMLButtonElement | null>(null);
  const disarmButtonRef = useRef<HTMLButtonElement | null>(null);
  const restoreArmFocusRef = useRef(false);

  const cancelHold = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setHolding(false);
  }, []);

  useEffect(() => cancelHold, [cancelHold]);
  useEffect(() => {
    if (disabled) {
      cancelHold();
      setArmed(false);
    }
  }, [cancelHold, disabled]);

  useEffect(() => {
    if (armed) {
      disarmButtonRef.current?.focus();
    } else if (restoreArmFocusRef.current) {
      restoreArmFocusRef.current = false;
      armButtonRef.current?.focus();
    }
  }, [armed]);

  const arm = useCallback(() => {
    if (disabled) return;
    cancelHold();
    setArmed(true);
  }, [cancelHold, disabled]);

  const disarm = useCallback((restoreFocus: boolean) => {
    restoreArmFocusRef.current = restoreFocus;
    setArmed(false);
  }, []);

  const startHold = useCallback(() => {
    if (disabled || reducedMotion || timerRef.current !== null) return;
    setHolding(true);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      setHolding(false);
      try {
        navigator.vibrate?.(15);
      } catch {
        // Ignore vibrate errors.
      }
      onConfirm(option);
    }, HOLD_TO_APPROVE_MS);
  }, [disabled, onConfirm, option, reducedMotion]);

  const handlePointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    if (reducedMotion) return;
    if (event.button !== 0 && event.pointerType === "mouse") return;
    startHold();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.repeat) return;
    if (event.key === " " || event.key === "Enter") {
      event.preventDefault();
      arm();
    }
  };

  if (armed) {
    return (
      // biome-ignore lint/a11y/noStaticElementInteractions: Esc disarms two-step confirmation within the button group
      <div
        data-testid="approval-armed-group"
        data-option-id={option.id}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            disarm(true);
          }
        }}
        className="inline-flex flex-wrap items-center gap-2"
      >
        <button
          ref={disarmButtonRef}
          type="button"
          disabled={disabled}
          data-testid="approval-disarm-button"
          data-option-id={option.id}
          onClick={() => disarm(true)}
          className="touch-target state-transition rounded-xl border border-[var(--border-strong)] bg-[var(--surface-elevated)] px-3.5 text-sm font-medium text-[var(--text-primary)] hover:bg-[var(--surface-subtle)] disabled:cursor-not-allowed disabled:opacity-40"
        >
          Cancel
        </button>
        <button
          type="button"
          disabled={disabled}
          data-testid="approval-confirm-button"
          data-option-id={option.id}
          data-option-kind={option.kind}
          data-armed="true"
          onClick={() => {
            if (disabled) return;
            setArmed(false);
            onConfirm(option);
          }}
          className="touch-target state-transition rounded-xl bg-[var(--attention)] px-4 text-sm font-semibold text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
        >
          Confirm {option.label}
        </button>
      </div>
    );
  }

  return (
    <button
      ref={armButtonRef}
      type="button"
      disabled={disabled}
      data-testid="approval-option-button"
      data-option-id={option.id}
      data-option-kind={option.kind}
      data-high-risk-mode={reducedMotion ? "two-step" : "hold"}
      data-hold-to-approve={reducedMotion ? undefined : "true"}
      data-holding={holding ? "true" : "false"}
      data-armed="false"
      aria-label={reducedMotion ? `Arm ${option.label}` : `Hold to ${option.label}`}
      onPointerDown={handlePointerDown}
      onPointerUp={cancelHold}
      onPointerCancel={cancelHold}
      onPointerLeave={cancelHold}
      onKeyDown={handleKeyDown}
      onClick={(event) => {
        event.preventDefault();
        // Reduced-motion mode or keyboard/switch synthetic activation (detail === 0) arms two-step confirm.
        // Pointer quick clicks in hold mode never arm or resolve.
        if (reducedMotion || event.detail === 0) {
          arm();
        }
      }}
      onContextMenu={(event) => {
        if (holding) event.preventDefault();
      }}
      className="touch-target relative inline-flex select-none items-center justify-center overflow-hidden rounded-xl bg-[var(--attention)] px-4 text-sm font-medium text-white disabled:cursor-not-allowed disabled:opacity-40"
    >
      {reducedMotion ? null : (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 left-0 bg-black/25"
          style={{
            width: holding ? "100%" : "0%",
            transition: holding ? `width ${HOLD_TO_APPROVE_MS}ms linear` : "width 120ms ease-out",
          }}
        />
      )}
      <span className="relative z-10">
        {reducedMotion ? `Arm ${option.label}` : `Hold to ${option.label}`}
      </span>
    </button>
  );
}

export const ApprovalCard = memo(function ApprovalCard({
  origin,
  approval,
  canApprove,
  sessionTitle,
  surface,
  externalResult,
  onHashStatusChange,
  onHighRiskReviewed,
  onUnauthorized,
  onClose,
}: ApprovalCardProps) {
  const [hashStatus, setHashStatus] = useState<HashVerificationState>("verifying");
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [resultStatus, setResultStatus] = useState<ApprovalResolveResultStatus | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const fields = useMemo(() => extractBoundArgsFields(approval.args), [approval.args]);
  const isHighRisk = approval.risk === "high";

  // Reset expanded fields if the approval identity changes.
  useEffect(() => {
    void approval.approval_id;
    setExpandedKeys({});
    setResultStatus(null);
    setErrorMessage(null);
  }, [approval.approval_id]);

  // Recompute action_hash locally via WebCrypto JCS + SHA-256 (`docs/security.md` §4).
  useEffect(() => {
    let cancelled = false;
    setHashStatus("verifying");

    void verifyActionHash(approval.tool_name, approval.args, approval.action_hash)
      .then((valid) => {
        if (cancelled) return;
        setHashStatus(valid ? "verified" : "mismatch");
        onHashStatusChange?.(approval.approval_id, valid);
      })
      .catch(() => {
        if (cancelled) return;
        setHashStatus("mismatch");
        onHashStatusChange?.(approval.approval_id, false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    approval.approval_id,
    approval.tool_name,
    approval.args,
    approval.action_hash,
    onHashStatusChange,
  ]);

  // Live expiry countdown.
  useEffect(() => {
    setNowMs(Date.now());
    const id = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(id);
  }, [approval.expires_at]);

  const countdown = useMemo(
    () => formatExpiryCountdown(approval.expires_at, nowMs),
    [approval.expires_at, nowMs],
  );

  const longFields = useMemo(() => fields.filter((f) => f.isLong), [fields]);
  const allFieldsShown =
    !isHighRisk || longFields.every((field) => expandedKeys[field.key] === true);

  useEffect(() => {
    if (isHighRisk && allFieldsShown && hashStatus === "verified") {
      onHighRiskReviewed?.(approval.approval_id);
    }
  }, [allFieldsShown, approval.approval_id, hashStatus, isHighRisk, onHighRiskReviewed]);

  const expandField = useCallback((key: string) => {
    setExpandedKeys((prev) => (prev[key] ? prev : { ...prev, [key]: true }));
  }, []);

  const expandAllFields = useCallback(() => {
    setExpandedKeys((prev) => {
      const next = { ...prev };
      for (const field of longFields) {
        next[field.key] = true;
      }
      return next;
    });
  }, [longFields]);

  const handleResolveOption = useCallback(
    (option: ApprovalOption) => {
      if (busy || !canApprove) return;
      const isApprove = isApproveOptionKind(option.kind);
      if (isApprove && (hashStatus !== "verified" || countdown.expired || !allFieldsShown)) {
        return;
      }

      setBusy(true);
      setErrorMessage(null);
      setResultStatus(null);

      void resolveApprovals(origin, {
        idempotency_key: generateUuidV7(),
        resolutions: [
          {
            approval_id: approval.approval_id,
            option_id: option.id,
            action_hash: approval.action_hash,
          },
        ],
      })
        .then((res) => {
          const item = res.results.find((r) => r.approval_id === approval.approval_id);
          if (item && item.status !== "resolved") {
            setResultStatus(item.status);
          }
        })
        .catch((err: unknown) => {
          if (err instanceof UspApiError && err.status === 401) {
            onUnauthorized?.();
            return;
          }
          setErrorMessage(err instanceof Error ? err.message : "Failed to resolve approval");
        })
        .finally(() => {
          setBusy(false);
        });
    },
    [
      allFieldsShown,
      approval.action_hash,
      approval.approval_id,
      busy,
      canApprove,
      countdown.expired,
      hashStatus,
      onUnauthorized,
      origin,
    ],
  );

  const activeResult = resultStatus ?? externalResult ?? null;
  const approveArmed =
    canApprove && !busy && hashStatus === "verified" && !countdown.expired && allFieldsShown;

  return (
    <article
      data-testid="approval-card"
      data-approval-id={approval.approval_id}
      data-approval-risk={approval.risk}
      data-approval-surface={surface}
      data-hash-status={hashStatus}
      data-all-fields-shown={allFieldsShown ? "true" : "false"}
      className="flex flex-col gap-3 rounded-2xl border border-[var(--attention-border)] bg-[var(--surface-canvas)] p-3.5 text-[var(--text-primary)]"
    >
      {/* Header: title, session origin (if cross-session), countdown, close */}
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          {sessionTitle ? (
            <div
              data-testid="approval-session-title"
              className="mb-0.5 text-xs font-medium text-[var(--text-muted)]"
            >
              {sessionTitle}
            </div>
          ) : null}
          <h3 className="break-words text-base font-semibold leading-[var(--leading-ui)] text-[var(--text-primary)]">
            {approval.title || approval.tool_name}
          </h3>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {countdown.label ? (
            <span
              data-testid="approval-countdown"
              data-expired={countdown.expired ? "true" : "false"}
              className={`rounded-full px-2 py-0.5 font-mono text-xs font-medium ${
                countdown.expired
                  ? "bg-[var(--attention)] text-white"
                  : "bg-[var(--attention-subtle)] text-[var(--attention-fg)]"
              }`}
            >
              {countdown.label}
            </span>
          ) : null}
          {onClose ? (
            <button
              type="button"
              aria-label="Close approval card"
              onClick={onClose}
              className="touch-target state-transition flex items-center justify-center rounded-xl px-2 text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)]"
            >
              <CloseIcon />
            </button>
          ) : null}
        </div>
      </div>

      {/* Distinct non-truncating trust/host & warning badges (`docs/security.md` §4, AC 4) */}
      {approval.host_badge || approval.warnings.length > 0 || isHighRisk ? (
        <div data-testid="approval-badges" className="flex shrink-0 flex-wrap items-center gap-1.5">
          {approval.host_badge ? (
            <span
              data-testid="approval-host-badge"
              className="inline-flex shrink-0 items-center rounded-lg border border-[var(--border-strong)] bg-[var(--surface-elevated)] px-2 py-0.5 font-mono text-xs font-semibold whitespace-normal break-words text-[var(--text-primary)]"
            >
              host: {approval.host_badge}
            </span>
          ) : null}
          {isHighRisk ? (
            <span
              data-testid="approval-risk-badge"
              className="inline-flex shrink-0 items-center rounded-lg border border-[var(--attention-border)] bg-[var(--attention-subtle)] px-2 py-0.5 text-xs font-semibold whitespace-normal break-words text-[var(--attention-fg)]"
            >
              HIGH RISK
            </span>
          ) : null}
          {approval.warnings.map((warning, idx) => (
            <span
              key={`${warning}:${idx}`}
              data-testid="approval-warning-badge"
              className="inline-flex shrink-0 items-center rounded-lg bg-[var(--attention)] px-2 py-0.5 text-xs font-bold uppercase tracking-wide whitespace-normal break-words text-white"
            >
              {warning}
            </span>
          ))}
        </div>
      ) : null}

      {/* On-device payload preview derived from bound args */}
      <div
        data-testid="approval-args"
        className="flex flex-col gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-2.5 text-sm"
      >
        <div
          data-testid="approval-tool-name"
          className="font-mono text-xs font-medium text-[var(--text-muted)]"
        >
          {approval.tool_name}
        </div>
        {fields.length > 0 ? (
          <dl className="flex flex-col gap-1.5">
            {fields.map((field) => {
              const isCollapsed = isHighRisk && field.isLong && !expandedKeys[field.key];
              return (
                <div
                  key={field.key}
                  data-arg-field={field.key}
                  data-field-expanded={isCollapsed ? "false" : "true"}
                  className="flex flex-col gap-0.5 border-t border-[var(--border-subtle)] pt-1.5 first:border-t-0 first:pt-0"
                >
                  <dt className="font-mono text-xs text-[var(--text-muted)]">{field.label}</dt>
                  <dd className="whitespace-pre-wrap break-words font-mono text-xs leading-[1.5] text-[var(--text-primary)]">
                    {isCollapsed ? field.preview : field.value}
                  </dd>
                  {isCollapsed ? (
                    <button
                      type="button"
                      data-testid="expand-arg-field"
                      data-expand-field={field.key}
                      onClick={() => expandField(field.key)}
                      className="touch-target mt-1 inline-flex items-center self-start rounded-lg border border-[var(--border-strong)] bg-[var(--surface-canvas)] px-3 text-xs font-medium text-[var(--accent)] hover:bg-[var(--accent-subtle)]"
                    >
                      Show full {field.label}
                    </button>
                  ) : null}
                </div>
              );
            })}
          </dl>
        ) : (
          <div className="font-mono text-xs text-[var(--text-muted)]">{"{}"}</div>
        )}

        {isHighRisk && !allFieldsShown && longFields.length > 1 ? (
          <button
            type="button"
            data-testid="expand-all-arg-fields"
            onClick={expandAllFields}
            className="touch-target inline-flex items-center self-start rounded-lg border border-[var(--attention-border)] bg-[var(--attention-subtle)] px-3 text-xs font-medium text-[var(--attention-fg)] hover:opacity-90"
          >
            Show all fields
          </button>
        ) : null}
      </div>

      {/* Hash mismatch warning */}
      {hashStatus === "mismatch" ? (
        <div
          role="alert"
          data-testid="approval-hash-mismatch"
          className="rounded-xl border border-[var(--attention-border)] bg-[var(--attention-subtle)] px-3 py-2 text-xs font-medium text-[var(--attention-fg)]"
        >
          Action hash mismatch — approval disabled.
        </div>
      ) : null}

      {/* Per-item resolution result or network error */}
      {activeResult && activeResult !== "resolved" ? (
        <div
          role="alert"
          data-testid="approval-result-status"
          data-result-status={activeResult}
          className="rounded-xl border border-[var(--attention-border)] bg-[var(--attention-subtle)] px-3 py-2 text-xs font-medium text-[var(--attention-fg)]"
        >
          {formatResolutionResultMessage(activeResult)}
        </div>
      ) : null}

      {errorMessage ? (
        <div
          role="alert"
          className="rounded-xl border border-[var(--attention-border)] bg-[var(--attention-subtle)] px-3 py-2 text-xs text-[var(--attention-fg)]"
        >
          {errorMessage}
        </div>
      ) : null}

      {/* Thumb-friendly option buttons */}
      <div className="flex flex-wrap items-center gap-2">
        {approval.options.map((option) => {
          const isApprove = isApproveOptionKind(option.kind);
          if (isApprove && isHighRisk) {
            return (
              <HoldOptionButton
                key={option.id}
                option={option}
                disabled={!approveArmed}
                onConfirm={handleResolveOption}
              />
            );
          }

          const disabled = isApprove ? !approveArmed : !canApprove || busy;
          return (
            <button
              key={option.id}
              type="button"
              disabled={disabled}
              data-testid="approval-option-button"
              data-option-id={option.id}
              data-option-kind={option.kind}
              onClick={() => handleResolveOption(option)}
              className={`touch-target state-transition rounded-xl px-4 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-40 ${
                isApprove
                  ? "bg-[var(--attention)] text-white hover:opacity-90"
                  : "border border-[var(--border-strong)] bg-[var(--surface-elevated)] text-[var(--text-primary)] hover:bg-[var(--surface-subtle)]"
              }`}
            >
              {option.label}
            </button>
          );
        })}
      </div>
    </article>
  );
});

export const CollapsedApprovalRow = memo(function CollapsedApprovalRow({
  row,
}: {
  row: ApprovalRow;
}) {
  const resolution = row.resolution;
  const statusLabel =
    resolution?.status === "resolved"
      ? resolution.optionLabel
        ? resolution.optionLabel
        : "Resolved"
      : resolution?.status === "expired"
        ? "Expired"
        : resolution?.status === "withdrawn"
          ? "Withdrawn"
          : "Resolved";

  return (
    <div
      data-row-kind="approval"
      data-row-key={row.key}
      data-approval-id={row.approval.approval_id}
      data-approval-status={resolution?.status ?? "resolved"}
      data-seq-end={row.endSeq}
      className="thread-row flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] px-3 py-2 text-xs text-[var(--text-secondary)]"
    >
      <div className="flex min-w-0 items-center gap-2">
        <span className="truncate font-medium text-[var(--text-primary)]">
          {row.approval.title || row.approval.tool_name}
        </span>
        {row.approval.host_badge ? (
          <span className="shrink-0 font-mono text-[var(--text-muted)]">
            {row.approval.host_badge}
          </span>
        ) : null}
      </div>
      <span
        data-testid="approval-collapsed-status"
        className="shrink-0 rounded-full bg-[var(--surface-subtle)] px-2 py-0.5 font-medium text-[var(--text-secondary)]"
      >
        {statusLabel}
      </span>
    </div>
  );
});
