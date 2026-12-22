import {
  type ApprovalOption,
  type ApprovalRequest,
  type ApprovalResolveResultStatus,
  generateUuidV7,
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
import { UspApiError } from "../lib/api-error";
import {
  extractBoundArgsFields,
  formatExpiryCountdown,
  formatResolutionResultMessage,
  getApprovalVerificationKey,
  HOLD_TO_APPROVE_MS,
  isApproveOptionKind,
  isPlanApproval,
  isUntrustedProvenance,
  parsePlanApprovalArgs,
  requiresHighRiskConfirmation,
  resolveApprovals,
} from "../lib/approvals";
import { ChevronDownIcon, ChevronRightIcon, CloseIcon, MinimizeIcon } from "./Icons";

export type HashVerificationState = "verifying" | "verified" | "mismatch";

export interface ApprovalCardProps {
  backendId?: string;
  origin: string;
  approval: ApprovalRequest;
  canApprove: boolean;
  sessionTitle?: string;
  /** Surface context: `"dock"` (inside dock / sheet) or `"thread"` (inline in timeline). */
  surface: "dock" | "thread";
  /** Optional external per-item result (e.g. from batch approve). */
  externalResult?: ApprovalResolveResultStatus | null;
  onHashStatusChange?: (verificationKey: string, verified: boolean) => void;
  onHighRiskReviewed?: (verificationKey: string) => void;
  onUnauthorized?: () => void;
  /** Set when the card fills its own dialog or sheet, which then supplies the frame. */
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
  backendId,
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
  const [collapsedSteps, setCollapsedSteps] = useState<Record<number, boolean>>({});
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [resultStatus, setResultStatus] = useState<ApprovalResolveResultStatus | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const isPlan = isPlanApproval(approval);
  const planParse = useMemo(
    () => (isPlan ? parsePlanApprovalArgs(approval.args) : null),
    [isPlan, approval.args],
  );
  const isValidPlan = !isPlan || Boolean(planParse?.valid);
  const fields = useMemo(
    () => (isPlan && planParse?.valid ? [] : extractBoundArgsFields(approval.args)),
    [approval.args, isPlan, planParse],
  );
  const verificationKey = useMemo(
    () => (backendId ? getApprovalVerificationKey(backendId, approval) : null),
    [approval, backendId],
  );
  const untrustedProvenance = isUntrustedProvenance(approval);
  const isHighRisk = requiresHighRiskConfirmation(approval);

  // Reset expanded fields and collapsed plan steps if the approval identity changes.
  useEffect(() => {
    void approval.approval_id;
    setExpandedKeys({});
    setCollapsedSteps({});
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
        if (verificationKey !== null) {
          onHashStatusChange?.(verificationKey, valid);
        }
      })
      .catch(() => {
        if (cancelled) return;
        setHashStatus("mismatch");
        if (verificationKey !== null) {
          onHashStatusChange?.(verificationKey, false);
        }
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
    verificationKey,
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
  const allStepsShown =
    !isPlan ||
    !planParse?.valid ||
    planParse.steps.every((step) => collapsedSteps[step.index] !== true);

  useEffect(() => {
    if (
      isHighRisk &&
      allFieldsShown &&
      allStepsShown &&
      hashStatus === "verified" &&
      isValidPlan &&
      verificationKey !== null
    ) {
      onHighRiskReviewed?.(verificationKey);
    }
  }, [
    allFieldsShown,
    allStepsShown,
    hashStatus,
    isHighRisk,
    isValidPlan,
    onHighRiskReviewed,
    verificationKey,
  ]);

  const togglePlanStep = useCallback((index: number) => {
    setCollapsedSteps((prev) => ({ ...prev, [index]: !prev[index] }));
  }, []);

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
      if (
        isApprove &&
        (hashStatus !== "verified" ||
          countdown.expired ||
          !allFieldsShown ||
          !allStepsShown ||
          !isValidPlan)
      ) {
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
      allStepsShown,
      approval.action_hash,
      approval.approval_id,
      busy,
      canApprove,
      countdown.expired,
      hashStatus,
      isValidPlan,
      onUnauthorized,
      origin,
    ],
  );

  const activeResult = resultStatus ?? externalResult ?? null;
  const approveArmed =
    canApprove &&
    !busy &&
    hashStatus === "verified" &&
    !countdown.expired &&
    allFieldsShown &&
    allStepsShown &&
    isValidPlan;

  return (
    <article
      aria-label={approval.title || approval.tool_name}
      data-testid="approval-card"
      data-approval-id={approval.approval_id}
      data-approval-risk={approval.risk}
      data-approval-surface={surface}
      data-hash-status={hashStatus}
      data-all-fields-shown={allFieldsShown ? "true" : "false"}
      data-all-steps-shown={isPlan ? (allStepsShown ? "true" : "false") : undefined}
      data-provenance-integrity={approval.provenance?.integrity}
      data-plan-valid={isPlan ? (isValidPlan ? "true" : "false") : undefined}
      className={`flex min-w-0 flex-col gap-3 bg-[var(--surface-canvas)] text-[var(--text-primary)] focus:outline-2 focus:outline-offset-2 focus:outline-[var(--accent)] ${
        onClose ? "" : "rounded-2xl border border-[var(--attention-border)] p-3.5"
      }`}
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
              aria-label="Minimize approval"
              onClick={onClose}
              className="touch-target state-transition -my-2.5 -mr-2 flex items-center justify-center rounded-xl px-2 text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)]"
            >
              <CloseIcon className="md:hidden" />
              <MinimizeIcon className="hidden md:block" />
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

      {/* Non-dismissible untrusted provenance banner (`docs/protocol.md` §5) */}
      {untrustedProvenance ? (
        <div
          role="alert"
          data-testid="approval-provenance-banner"
          data-provenance-integrity="untrusted"
          data-provenance-confidentiality={approval.provenance?.confidentiality}
          className="flex flex-col gap-1.5 rounded-xl border border-[var(--attention-border)] bg-[var(--attention-subtle)] px-3 py-2.5 text-xs text-[var(--attention-fg)]"
        >
          <div className="flex flex-wrap items-center gap-1.5 font-semibold">
            <span>Untrusted provenance</span>
            {approval.provenance?.confidentiality &&
            approval.provenance.confidentiality !== "public" ? (
              <span
                data-testid="approval-provenance-confidentiality"
                className="rounded-md bg-[var(--attention)] px-1.5 py-0.5 text-[11px] font-bold uppercase tracking-wide text-white"
              >
                {approval.provenance.confidentiality}
              </span>
            ) : null}
          </div>
          {approval.provenance?.sources && approval.provenance.sources.length > 0 ? (
            <ul className="flex flex-col gap-1 font-mono text-xs">
              {approval.provenance.sources.map((source, idx) => (
                <li
                  key={`${source}:${idx}`}
                  data-testid="approval-provenance-source"
                  className="break-all rounded-md bg-[var(--surface-canvas)]/70 px-2 py-0.5 text-[var(--text-primary)]"
                >
                  {source}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      {/* On-device payload preview derived from bound args */}
      <div
        data-testid="approval-args"
        className="flex min-w-0 flex-col gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-2.5 text-sm"
      >
        <div
          data-testid="approval-tool-name"
          className="min-w-0 [overflow-wrap:anywhere] font-mono text-xs font-medium text-[var(--text-muted)]"
        >
          {approval.tool_name}
        </div>
        {isPlan && planParse?.valid ? (
          <>
            <ol data-testid="approval-plan-steps" className="flex min-w-0 flex-col gap-2">
              {planParse.steps.map((step) => {
                const isStepCollapsed = collapsedSteps[step.index] === true;
                return (
                  <li
                    key={`${step.index}:${step.toolName}`}
                    data-testid="approval-plan-step"
                    data-step-index={step.index}
                    data-step-tool={step.toolName}
                    data-step-expanded={isStepCollapsed ? "false" : "true"}
                    className="flex min-w-0 flex-col overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)]"
                  >
                    <button
                      type="button"
                      aria-expanded={!isStepCollapsed}
                      data-testid="approval-plan-step-toggle"
                      onClick={() => togglePlanStep(step.index)}
                      className="touch-target state-transition flex min-w-0 w-full items-center gap-2 px-2.5 py-1.5 text-left hover:bg-[var(--surface-subtle)]"
                    >
                      <span aria-hidden="true" className="shrink-0 text-[var(--text-muted)]">
                        {isStepCollapsed ? (
                          <ChevronRightIcon size={12} />
                        ) : (
                          <ChevronDownIcon size={12} />
                        )}
                      </span>
                      <span className="shrink-0 font-mono text-xs font-semibold text-[var(--text-muted)]">
                        {step.index + 1}.
                      </span>
                      <span
                        data-testid="approval-plan-step-tool"
                        className="min-w-0 [overflow-wrap:anywhere] rounded-md border border-[var(--border-strong)] bg-[var(--surface-elevated)] px-1.5 py-0.5 font-mono text-xs font-semibold text-[var(--text-primary)]"
                      >
                        {step.toolName}
                      </span>
                    </button>
                    {isStepCollapsed ? null : (
                      <div
                        data-testid="approval-plan-step-args"
                        className="min-w-0 border-t border-[var(--border-subtle)] px-2.5 py-2"
                      >
                        <pre
                          data-testid="approval-plan-step-args-json"
                          className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere] font-mono text-xs leading-[1.5] text-[var(--text-primary)]"
                        >
                          {step.argsJson}
                        </pre>
                        {step.extrasJson !== null ? (
                          <div
                            data-testid="approval-plan-step-extras"
                            className="mt-2 min-w-0 border-t border-[var(--border-subtle)] pt-2"
                          >
                            <div className="mb-1 font-mono text-[11px] font-medium text-[var(--text-muted)]">
                              step fields
                            </div>
                            <pre className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere] font-mono text-xs leading-[1.5] text-[var(--text-primary)]">
                              {step.extrasJson}
                            </pre>
                          </div>
                        ) : null}
                      </div>
                    )}
                  </li>
                );
              })}
            </ol>
            {planParse.extrasJson !== null ? (
              <div
                data-testid="approval-plan-extras"
                className="min-w-0 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2.5 py-2"
              >
                <div className="mb-1 font-mono text-[11px] font-medium text-[var(--text-muted)]">
                  plan fields
                </div>
                <pre className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere] font-mono text-xs leading-[1.5] text-[var(--text-primary)]">
                  {planParse.extrasJson}
                </pre>
              </div>
            ) : null}
          </>
        ) : null}
        {fields.length > 0 ? (
          <dl className="flex min-w-0 flex-col gap-1.5">
            {fields.map((field) => {
              const isCollapsed = isHighRisk && field.isLong && !expandedKeys[field.key];
              return (
                <div
                  key={field.key}
                  data-arg-field={field.key}
                  data-field-expanded={isCollapsed ? "false" : "true"}
                  className="flex min-w-0 flex-col gap-0.5 border-t border-[var(--border-subtle)] pt-1.5 first:border-t-0 first:pt-0"
                >
                  <dt className="min-w-0 [overflow-wrap:anywhere] font-mono text-xs text-[var(--text-muted)]">
                    {field.label}
                  </dt>
                  <dd className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere] font-mono text-xs leading-[1.5] text-[var(--text-primary)]">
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
        ) : isPlan && planParse?.valid ? null : (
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

      {/* Malformed plan warning */}
      {isPlan && planParse && !planParse.valid ? (
        <div
          role="alert"
          data-testid="approval-plan-malformed"
          className="rounded-xl border border-[var(--attention-border)] bg-[var(--attention-subtle)] px-3 py-2 text-xs font-medium text-[var(--attention-fg)]"
        >
          Malformed plan payload — approval disabled. ({planParse.reason})
        </div>
      ) : null}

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
