import { Dialog } from "@base-ui/react/dialog";
import {
  type ApprovalRequest,
  type ApprovalResolveResultStatus,
  type QuestionRequest,
  verifyActionHash,
} from "@unharness/protocol";
import { type KeyboardEvent, memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { resolveApprovals, stopSessionWork, UspApiError } from "../lib/api";
import {
  formatExpiryCountdown,
  formatResolutionResultMessage,
  getBatchApprovableItems,
} from "../lib/approvals";
import { generateUuidV7 } from "../lib/uuidv7";
import { type BackendState, useAppStore } from "../state/store";
import { ApprovalCard } from "./ApprovalCard";
import { CloseIcon } from "./Icons";
import { QuestionCard } from "./QuestionCard";

const MAX_INLINE_NEEDS_YOU = 3;

export interface DockProps {
  backend: BackendState;
  sessionId: string;
  replyTargetQuestionId: string | null;
  onBindQuestionToComposer: (question: QuestionRequest) => void;
  onUnauthorized?: () => void;
}

function useIsMobileViewport(): boolean {
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth < 768 : false,
  );

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const mq = window.matchMedia("(max-width: 767px)");
    const sync = () => setIsMobile(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  return isMobile;
}

interface BatchFailureBannerItem {
  approvalId: string;
  title: string;
  status: ApprovalResolveResultStatus;
}

type NeedsYouEntry =
  | { kind: "approval"; id: string; approval: ApprovalRequest; sessionTitle?: string }
  | { kind: "question"; id: string; question: QuestionRequest; sessionTitle?: string };

export const Dock = memo(function Dock({
  backend,
  sessionId,
  replyTargetQuestionId,
  onBindQuestionToComposer,
  onUnauthorized,
}: DockProps) {
  const isMobile = useIsMobileViewport();
  const dockRef = useRef<HTMLElement | null>(null);

  const [expandedApprovalId, setExpandedApprovalId] = useState<string | null>(null);
  const [overflowSheetOpen, setOverflowSheetOpen] = useState(false);
  const [verifiedHashes, setVerifiedHashes] = useState<Record<string, boolean>>({});
  const [reviewedHighRiskIds, setReviewedHighRiskIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchResults, setBatchResults] = useState<Record<string, ApprovalResolveResultStatus>>({});
  const [batchFailures, setBatchFailures] = useState<BatchFailureBannerItem[]>([]);
  const [batchError, setBatchError] = useState<string | null>(null);
  const [stoppingIds, setStoppingIds] = useState<Record<string, boolean>>({});
  const pendingOpenTarget = useAppStore((state) => state.pendingOpenTarget);

  const canSend = backend.scopes.includes("send");
  const canStop = canSend && backend.capabilities.stop === true;
  const canApprove = backend.scopes.includes("approve") && backend.capabilities.approvals !== false;
  const canBatchApprove = canApprove && backend.capabilities.batch_approvals === true;

  const approvals = useMemo(
    () => Object.values(backend.pendingApprovals),
    [backend.pendingApprovals],
  );
  const questions = useMemo(() => Object.values(backend.openQuestions), [backend.openQuestions]);

  const backgroundItems = useMemo(
    () => backend.dockItems.filter((item) => item.group === "background"),
    [backend.dockItems],
  );
  const queuedItems = useMemo(
    () => backend.dockItems.filter((item) => item.group === "queued"),
    [backend.dockItems],
  );

  const needsYouEntries = useMemo<NeedsYouEntry[]>(() => {
    const list: NeedsYouEntry[] = [];
    for (const approval of approvals) {
      const sessionTitle =
        approval.session_id !== sessionId
          ? (backend.sessions[approval.session_id]?.title ?? approval.session_id)
          : undefined;
      list.push({
        kind: "approval",
        id: `approval:${approval.approval_id}`,
        approval,
        sessionTitle,
      });
    }
    for (const question of questions) {
      const sessionTitle =
        question.session_id !== sessionId
          ? (backend.sessions[question.session_id]?.title ?? question.session_id)
          : undefined;
      list.push({
        kind: "question",
        id: `question:${question.question_id}`,
        question,
        sessionTitle,
      });
    }
    return list;
  }, [approvals, backend.sessions, questions, sessionId]);

  const needsYouCount = needsYouEntries.length;

  // Sync app badge with Needs You count (`docs/design.md` §4).
  useEffect(() => {
    try {
      const nav = navigator as Navigator & {
        setAppBadge?: (count?: number) => Promise<void>;
        clearAppBadge?: () => Promise<void>;
      };
      if (needsYouCount > 0) {
        void nav.setAppBadge?.(needsYouCount)?.catch(() => {});
      } else {
        void nav.clearAppBadge?.()?.catch(() => {});
      }
    } catch {
      // App Badging API unsupported.
    }
  }, [needsYouCount]);

  // Collapse expanded card automatically if its approval is resolved via SSE.
  useEffect(() => {
    if (expandedApprovalId && !(expandedApprovalId in backend.pendingApprovals)) {
      setExpandedApprovalId(null);
    }
  }, [backend.pendingApprovals, expandedApprovalId]);

  // Open target approval card or focus target question card from notification tap (`#open=`).
  useEffect(() => {
    if (!pendingOpenTarget) return;
    const { targetId } = pendingOpenTarget;
    if (targetId in backend.pendingApprovals) {
      setExpandedApprovalId(targetId);
      setOverflowSheetOpen(false);
      useAppStore.getState().setPendingOpenTarget(null);
      return;
    }
    const question = backend.openQuestions[targetId];
    if (question) {
      if (question.allow_text) {
        onBindQuestionToComposer(question);
      }
      const el = dockRef.current?.querySelector(`[data-question-id="${CSS.escape(targetId)}"]`);
      if (el instanceof HTMLElement) {
        el.scrollIntoView({ block: "nearest" });
      }
      useAppStore.getState().setPendingOpenTarget(null);
    }
  }, [
    backend.openQuestions,
    backend.pendingApprovals,
    onBindQuestionToComposer,
    pendingOpenTarget,
  ]);

  // Close overflow sheet if Needs You becomes empty.
  useEffect(() => {
    if (needsYouCount === 0 && overflowSheetOpen) {
      setOverflowSheetOpen(false);
    }
  }, [needsYouCount, overflowSheetOpen]);

  // Live 1s countdown tick while approvals are pending.
  useEffect(() => {
    if (approvals.length === 0) return;
    setNowMs(Date.now());
    const id = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(id);
  }, [approvals.length]);

  // Verify action_hash for all pending approvals so batch approve eligibility is exact.
  useEffect(() => {
    let cancelled = false;
    const currentIds = new Set(approvals.map((a) => a.approval_id));

    setVerifiedHashes((prev) => {
      let pruned = false;
      const next: Record<string, boolean> = {};
      for (const [id, ok] of Object.entries(prev)) {
        if (currentIds.has(id)) {
          next[id] = ok;
        } else {
          pruned = true;
        }
      }
      return pruned ? next : prev;
    });

    for (const approval of approvals) {
      void verifyActionHash(approval.tool_name, approval.args, approval.action_hash)
        .then((valid) => {
          if (cancelled) return;
          setVerifiedHashes((prev) =>
            prev[approval.approval_id] === valid
              ? prev
              : { ...prev, [approval.approval_id]: valid },
          );
        })
        .catch(() => {
          if (cancelled) return;
          setVerifiedHashes((prev) =>
            prev[approval.approval_id] === false
              ? prev
              : { ...prev, [approval.approval_id]: false },
          );
        });
    }

    return () => {
      cancelled = true;
    };
  }, [approvals]);

  const handleHashStatusChange = useCallback((approvalId: string, verified: boolean) => {
    setVerifiedHashes((prev) =>
      prev[approvalId] === verified ? prev : { ...prev, [approvalId]: verified },
    );
  }, []);

  const handleHighRiskReviewed = useCallback((approvalId: string) => {
    setReviewedHighRiskIds((prev) => {
      if (prev.has(approvalId)) return prev;
      const next = new Set(prev);
      next.add(approvalId);
      return next;
    });
  }, []);

  const batchEligible = useMemo(
    () =>
      getBatchApprovableItems(approvals, {
        verifiedHashes,
        reviewedHighRiskIds,
        nowMs,
      }),
    [approvals, nowMs, reviewedHighRiskIds, verifiedHashes],
  );

  const handleBatchApprove = useCallback(() => {
    if (!canBatchApprove || batchBusy || batchEligible.length === 0) return;
    setBatchBusy(true);
    setBatchError(null);
    setBatchFailures([]);

    const titleById = new Map(
      batchEligible.map((item) => [
        item.approval.approval_id,
        item.approval.title || item.approval.tool_name,
      ]),
    );

    void resolveApprovals(backend.origin, {
      idempotency_key: generateUuidV7(),
      resolutions: batchEligible.map(({ approval, option }) => ({
        approval_id: approval.approval_id,
        option_id: option.id,
        action_hash: approval.action_hash,
      })),
    })
      .then((res) => {
        const nextResults: Record<string, ApprovalResolveResultStatus> = {};
        const failures: BatchFailureBannerItem[] = [];
        for (const item of res.results) {
          if (item.status !== "resolved") {
            nextResults[item.approval_id] = item.status;
            failures.push({
              approvalId: item.approval_id,
              title: titleById.get(item.approval_id) ?? item.approval_id,
              status: item.status,
            });
          }
        }
        setBatchResults((prev) => ({ ...prev, ...nextResults }));
        setBatchFailures(failures);
      })
      .catch((err: unknown) => {
        if (err instanceof UspApiError && err.status === 401) {
          onUnauthorized?.();
          return;
        }
        setBatchError(err instanceof Error ? err.message : "Batch approval failed");
      })
      .finally(() => {
        setBatchBusy(false);
      });
  }, [backend.origin, batchBusy, batchEligible, canBatchApprove, onUnauthorized]);

  const handleStopTarget = useCallback(
    (targetId: string) => {
      if (!canStop || stoppingIds[targetId]) return;
      setStoppingIds((prev) => ({ ...prev, [targetId]: true }));
      void stopSessionWork(backend.origin, sessionId, {
        idempotency_key: generateUuidV7(),
        target_id: targetId,
      })
        .catch((err: unknown) => {
          if (err instanceof UspApiError && err.status === 401) {
            onUnauthorized?.();
          }
        })
        .finally(() => {
          setStoppingIds((prev) => {
            if (!(targetId in prev)) return prev;
            const next = { ...prev };
            delete next[targetId];
            return next;
          });
        });
    },
    [backend.origin, canStop, onUnauthorized, sessionId, stoppingIds],
  );

  // `↑` / `↓` moves through Needs You items when the dock has focus; `Esc` closes expanded card.
  const handleDockKeyDown = useCallback(
    (event: KeyboardEvent<HTMLElement>) => {
      if (event.key === "Escape") {
        if (expandedApprovalId !== null) {
          event.preventDefault();
          setExpandedApprovalId(null);
        }
        return;
      }

      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      const container = dockRef.current;
      if (!container) return;
      const navItems = Array.from(
        container.querySelectorAll<HTMLElement>('[data-dock-nav-item="true"]'),
      );
      if (navItems.length === 0) return;

      const currentIdx = navItems.findIndex(
        (el) => el === document.activeElement || el.contains(document.activeElement),
      );
      if (currentIdx === -1) return;

      event.preventDefault();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      const nextIdx = (currentIdx + delta + navItems.length) % navItems.length;
      navItems[nextIdx]?.focus();
    },
    [expandedApprovalId],
  );

  const hasDockContent =
    needsYouCount > 0 ||
    backgroundItems.length > 0 ||
    queuedItems.length > 0 ||
    batchFailures.length > 0 ||
    batchError !== null;

  if (!hasDockContent) {
    return null;
  }

  const hasOverflow = needsYouEntries.length > MAX_INLINE_NEEDS_YOU;
  const visibleNeedsYou = hasOverflow
    ? needsYouEntries.slice(0, MAX_INLINE_NEEDS_YOU - 1)
    : needsYouEntries;
  const hiddenNeedsYouCount = needsYouEntries.length - visibleNeedsYou.length;

  const mobileSheetApproval =
    isMobile && expandedApprovalId ? (backend.pendingApprovals[expandedApprovalId] ?? null) : null;
  const mobileSheetSessionTitle =
    mobileSheetApproval && mobileSheetApproval.session_id !== sessionId
      ? (backend.sessions[mobileSheetApproval.session_id]?.title ?? mobileSheetApproval.session_id)
      : undefined;

  const renderNeedsYouEntry = (entry: NeedsYouEntry, insideSheet: boolean) => {
    if (entry.kind === "question") {
      return (
        <div key={entry.id} data-dock-group="needs_you" data-dock-nav-item="true" tabIndex={-1}>
          <QuestionCard
            backendId={backend.backendId}
            origin={backend.origin}
            question={entry.question}
            canSend={canSend}
            sessionTitle={entry.sessionTitle}
            surface="dock"
            isBoundToComposer={replyTargetQuestionId === entry.question.question_id}
            onBindToComposer={(q) => {
              onBindQuestionToComposer(q);
              if (insideSheet) setOverflowSheetOpen(false);
            }}
            onUnauthorized={onUnauthorized}
          />
        </div>
      );
    }

    const { approval, sessionTitle } = entry;
    const countdown = formatExpiryCountdown(approval.expires_at, nowMs);
    const isExpandedDesktop = !isMobile && expandedApprovalId === approval.approval_id;
    const isExpandedInline = insideSheet || isExpandedDesktop;
    const hashMismatch = verifiedHashes[approval.approval_id] === false;

    return (
      <div
        key={entry.id}
        data-dock-group="needs_you"
        data-approval-id={approval.approval_id}
        className="flex flex-col gap-1.5"
      >
        <button
          type="button"
          data-testid="dock-approval-row"
          data-dock-nav-item="true"
          data-approval-id={approval.approval_id}
          aria-expanded={isExpandedInline}
          onClick={() => {
            if (insideSheet) return;
            setExpandedApprovalId((prev) =>
              prev === approval.approval_id ? null : approval.approval_id,
            );
          }}
          className="touch-target state-transition flex w-full flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--attention-border)] bg-[var(--attention-subtle)] px-3 py-1.5 text-left text-[var(--text-sm)] text-[var(--attention-fg)] hover:opacity-95"
        >
          <span className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
            {sessionTitle ? (
              <span className="shrink-0 rounded-md bg-[var(--surface-canvas)]/70 px-1.5 py-0.5 text-[var(--text-xs)] font-medium text-[var(--text-secondary)]">
                {sessionTitle}
              </span>
            ) : null}
            <span className="min-w-0 truncate font-medium">
              {approval.title || approval.tool_name}
            </span>
          </span>
          <span className="flex shrink-0 flex-wrap items-center gap-1.5">
            {approval.host_badge ? (
              <span className="rounded-md border border-[var(--border-strong)] bg-[var(--surface-canvas)] px-1.5 py-0.5 font-mono text-[var(--text-xs)] font-semibold text-[var(--text-primary)]">
                {approval.host_badge}
              </span>
            ) : null}
            {approval.warnings.map((w, idx) => (
              <span
                key={`${w}:${idx}`}
                className="rounded-md bg-[var(--attention)] px-1.5 py-0.5 text-[var(--text-xs)] font-bold uppercase text-white"
              >
                {w}
              </span>
            ))}
            {approval.risk === "high" ? (
              <span className="rounded-md border border-[var(--attention-border)] bg-[var(--surface-canvas)] px-1.5 py-0.5 text-[var(--text-xs)] font-semibold text-[var(--attention-fg)]">
                High risk
              </span>
            ) : null}
            {hashMismatch ? (
              <span className="rounded-md bg-[var(--attention)] px-1.5 py-0.5 text-[var(--text-xs)] font-semibold text-white">
                Hash mismatch
              </span>
            ) : null}
            {countdown.label ? (
              <span className="font-mono text-[var(--text-xs)] font-medium">{countdown.label}</span>
            ) : null}
          </span>
        </button>

        {isExpandedInline ? (
          <ApprovalCard
            origin={backend.origin}
            approval={approval}
            canApprove={canApprove}
            sessionTitle={sessionTitle}
            surface="dock"
            externalResult={batchResults[approval.approval_id] ?? null}
            onHashStatusChange={handleHashStatusChange}
            onHighRiskReviewed={handleHighRiskReviewed}
            onUnauthorized={onUnauthorized}
            onClose={insideSheet ? undefined : () => setExpandedApprovalId(null)}
          />
        ) : null}
      </div>
    );
  };

  return (
    <>
      <section
        ref={dockRef}
        data-region="dock"
        aria-label="Dock"
        onKeyDown={handleDockKeyDown}
        className="max-h-[33dvh] shrink-0 overflow-y-auto border-t border-[var(--border-subtle)] bg-[var(--surface-elevated)]"
      >
        <div className="mx-auto flex w-full max-w-[var(--column-max-width)] flex-col gap-1.5 px-3 py-2 sm:px-4">
          {/* Batch approve control (capability-gated, allow_once only, excluding unreviewed high risk) */}
          {canBatchApprove && batchEligible.length >= 2 ? (
            <div className="flex items-center justify-between gap-2">
              <span className="text-[var(--text-xs)] font-medium text-[var(--text-secondary)]">
                Needs you ({needsYouCount})
              </span>
              <button
                type="button"
                data-testid="batch-approve-button"
                disabled={batchBusy}
                onClick={handleBatchApprove}
                className="touch-target state-transition rounded-xl bg-[var(--attention)] px-3 text-[var(--text-xs)] font-semibold text-white hover:opacity-90 disabled:opacity-40"
              >
                {batchBusy ? "Approving…" : `Approve all (${batchEligible.length})`}
              </button>
            </div>
          ) : null}

          {/* Per-item batch failure results */}
          {batchFailures.length > 0 ? (
            <div
              role="alert"
              data-testid="batch-approve-results"
              className="flex items-start justify-between gap-2 rounded-xl border border-[var(--attention-border)] bg-[var(--attention-subtle)] px-3 py-2 text-[var(--text-xs)] text-[var(--attention-fg)]"
            >
              <ul className="flex flex-col gap-1">
                {batchFailures.map((item) => (
                  <li
                    key={item.approvalId}
                    data-batch-result-id={item.approvalId}
                    data-batch-result-status={item.status}
                  >
                    <span className="font-semibold">{item.title}:</span>{" "}
                    {formatResolutionResultMessage(item.status)}
                  </li>
                ))}
              </ul>
              <button
                type="button"
                aria-label="Dismiss batch results"
                onClick={() => setBatchFailures([])}
                className="shrink-0 px-1.5 text-[var(--attention-fg)] hover:opacity-75"
              >
                <CloseIcon />
              </button>
            </div>
          ) : null}

          {batchError ? (
            <div
              role="alert"
              className="flex items-center justify-between gap-2 rounded-xl border border-[var(--attention-border)] bg-[var(--attention-subtle)] px-3 py-2 text-[var(--text-xs)] text-[var(--attention-fg)]"
            >
              <span>{batchError}</span>
              <button
                type="button"
                aria-label="Dismiss error"
                onClick={() => setBatchError(null)}
                className="shrink-0 px-1.5"
              >
                <CloseIcon />
              </button>
            </div>
          ) : null}

          {/* 1. Needs You */}
          {visibleNeedsYou.map((entry) => renderNeedsYouEntry(entry, false))}

          {hasOverflow ? (
            <button
              type="button"
              data-testid="dock-overflow-button"
              data-dock-nav-item="true"
              onClick={() => setOverflowSheetOpen(true)}
              className="touch-target state-transition flex items-center justify-between rounded-xl border border-[var(--attention-border)] bg-[var(--surface-canvas)] px-3 text-[var(--text-sm)] font-medium text-[var(--attention-fg)] hover:bg-[var(--attention-subtle)]"
            >
              <span>+{hiddenNeedsYouCount} more needing you</span>
              <span className="text-[var(--text-xs)] text-[var(--text-muted)]">View all</span>
            </button>
          ) : null}

          {/* 2. Background work (running subagents with stop controls) */}
          {backgroundItems.map((item) => {
            const targetId = item.targetId;
            return (
              <div
                key={item.id}
                data-dock-group="background"
                data-target-id={targetId}
                className="touch-target flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 text-[var(--text-sm)] text-[var(--text-secondary)]"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <span
                    aria-hidden="true"
                    className="inline-block h-2 w-2 shrink-0 rounded-full bg-[var(--accent)]"
                  />
                  <span className="truncate">{item.title}</span>
                </span>
                {canStop && targetId ? (
                  <button
                    type="button"
                    data-testid="stop-background-button"
                    aria-label={`Stop ${item.title}`}
                    disabled={Boolean(stoppingIds[targetId])}
                    onClick={() => handleStopTarget(targetId)}
                    className="touch-target state-transition shrink-0 rounded-xl px-2.5 text-[var(--text-xs)] font-medium text-[var(--attention-fg)] hover:bg-[var(--attention-subtle)] disabled:opacity-40"
                  >
                    Stop
                  </button>
                ) : null}
              </div>
            );
          })}

          {/* 3. Queued follow-ups (cancelable until started) */}
          {queuedItems.map((item) => {
            const targetId = item.targetId;
            return (
              <div
                key={item.id}
                data-dock-group="queued"
                data-target-id={targetId}
                className="touch-target flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 text-[var(--text-sm)] text-[var(--text-secondary)]"
              >
                <span className="truncate">{item.title}</span>
                {canStop && targetId ? (
                  <button
                    type="button"
                    aria-label="Cancel queued message"
                    disabled={Boolean(stoppingIds[targetId])}
                    onClick={() => handleStopTarget(targetId)}
                    className="touch-target state-transition shrink-0 rounded-xl px-2.5 text-[var(--text-xs)] font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)] disabled:opacity-40"
                  >
                    Cancel
                  </button>
                ) : null}
              </div>
            );
          })}
        </div>
      </section>

      {/* Mobile bottom sheet for an approval card (`docs/design.md` §4) */}
      <Dialog.Root
        open={mobileSheetApproval !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setExpandedApprovalId(null);
        }}
      >
        <Dialog.Portal>
          <Dialog.Backdrop className="fixed inset-0 z-40 bg-black/45 state-transition" />
          <Dialog.Popup
            data-testid="approval-bottom-sheet"
            className="fixed inset-x-0 bottom-0 z-50 max-h-[85dvh] overflow-y-auto rounded-t-2xl border-t border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-4 shadow-xl"
          >
            <Dialog.Title className="sr-only">
              {mobileSheetApproval?.title ?? "Approval"}
            </Dialog.Title>
            {mobileSheetApproval ? (
              <ApprovalCard
                origin={backend.origin}
                approval={mobileSheetApproval}
                canApprove={canApprove}
                sessionTitle={mobileSheetSessionTitle}
                surface="dock"
                externalResult={batchResults[mobileSheetApproval.approval_id] ?? null}
                onHashStatusChange={handleHashStatusChange}
                onHighRiskReviewed={handleHighRiskReviewed}
                onUnauthorized={onUnauthorized}
                onClose={() => setExpandedApprovalId(null)}
              />
            ) : null}
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>

      {/* Overflow sheet when Needs You exceeds 3 items (`docs/design.md` §4) */}
      <Dialog.Root open={overflowSheetOpen} onOpenChange={setOverflowSheetOpen}>
        <Dialog.Portal>
          <Dialog.Backdrop className="fixed inset-0 z-40 bg-black/45 state-transition" />
          <Dialog.Popup
            data-testid="dock-overflow-sheet"
            className="fixed inset-x-0 bottom-0 z-50 max-h-[85dvh] overflow-y-auto rounded-t-2xl border-t border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-4 shadow-xl md:left-1/2 md:top-1/2 md:bottom-auto md:w-[min(42rem,calc(100vw-2rem))] md:-translate-x-1/2 md:-translate-y-1/2 md:rounded-2xl md:border"
          >
            <div className="mb-3 flex items-center justify-between gap-2">
              <Dialog.Title className="text-[var(--text-base)] font-semibold text-[var(--text-primary)]">
                Needs you ({needsYouCount})
              </Dialog.Title>
              <div className="flex items-center gap-2">
                {canBatchApprove && batchEligible.length >= 2 ? (
                  <button
                    type="button"
                    disabled={batchBusy}
                    onClick={handleBatchApprove}
                    className="touch-target state-transition rounded-xl bg-[var(--attention)] px-3 text-[var(--text-xs)] font-semibold text-white hover:opacity-90 disabled:opacity-40"
                  >
                    {batchBusy ? "Approving…" : `Approve all (${batchEligible.length})`}
                  </button>
                ) : null}
                <Dialog.Close
                  aria-label="Close"
                  className="touch-target state-transition flex items-center justify-center rounded-xl text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)]"
                >
                  <CloseIcon />
                </Dialog.Close>
              </div>
            </div>
            <div className="flex flex-col gap-3">
              {needsYouEntries.map((entry) => renderNeedsYouEntry(entry, true))}
            </div>
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
});
