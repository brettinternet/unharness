import {
  type ApprovalRequest,
  type ApprovalResolveResultStatus,
  generateUuidV7,
  type QuestionRequest,
  verifyActionHash,
} from "@unharness/protocol";
import {
  type KeyboardEvent,
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { revealThreadApproval, revealThreadQuestion } from "../lib/a11y";
import { UspApiError } from "../lib/api-error";
import {
  formatExpiryCountdown,
  formatResolutionResultMessage,
  getApprovalVerificationKey,
  getBatchApprovableItems,
  isUntrustedProvenance,
  requiresHighRiskConfirmation,
  resolveApprovals,
} from "../lib/approvals";
import { summarizeMarkdownPrompt } from "../lib/markdown";
import { STATE_DURATION_MS, useAnimatedPresence } from "../lib/motion";
import { summarizePlan } from "../lib/plan-helpers";
import { navigateAppRoute } from "../lib/router";
import { resolveSessionCapabilities } from "../lib/session-capabilities";
import { focusComposerAtEnd } from "../lib/useArtifactCardActions";
import { type BackendState, useAppStore } from "../state/store";
import { ChevronDownIcon, ChevronUpIcon, CloseIcon } from "./Icons";

const ApprovalCard = lazy(() =>
  import("./ApprovalCard").then((m) => ({ default: m.ApprovalCard })),
);
const QuestionCard = lazy(() =>
  import("./QuestionCard").then((m) => ({ default: m.QuestionCard })),
);
const DockPlanList = lazy(() => import("./DockPlanList"));
const DockSheets = lazy(() => import("./DockSheets"));

const MAX_INLINE_NEEDS_YOU = 3;

export interface DockProps {
  backend: BackendState;
  /** All connected backends (defaults to `[backend]`); Needs You items merge across all of them. */
  allBackends?: readonly BackendState[];
  sessionId: string;
  /** Approvals of the active session whose thread card is fully on screen. */
  approvalsInView: ReadonlySet<string>;
  /** Open questions of the active session whose thread card is currently on screen. */
  questionsInView?: ReadonlySet<string>;
  replyTargetQuestionId: string | null;
  onBindQuestionToComposer: (question: QuestionRequest) => void;
  onMessageSent?: () => void;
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
  | {
      kind: "approval";
      id: string;
      ownerBackend: BackendState;
      approval: ApprovalRequest;
      sessionTitle?: string;
    }
  | {
      kind: "question";
      id: string;
      ownerBackend: BackendState;
      question: QuestionRequest;
      sessionTitle?: string;
    };

export const Dock = memo(function Dock({
  backend,
  allBackends,
  sessionId,
  approvalsInView,
  questionsInView,
  replyTargetQuestionId,
  onBindQuestionToComposer,
  onMessageSent,
  onUnauthorized,
}: DockProps) {
  const isMobile = useIsMobileViewport();
  const dockRef = useRef<HTMLElement | null>(null);

  const [expandedApprovalId, setExpandedApprovalId] = useState<string | null>(null);
  const [expandedQuestionId, setExpandedQuestionId] = useState<string | null>(null);
  const [planExpanded, setPlanExpanded] = useState(false);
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

  const activeSession = backend.sessions[sessionId];
  const sessionCaps = useMemo(
    () => resolveSessionCapabilities(backend.capabilities, backend.defaultBusyMode, activeSession),
    [activeSession, backend.capabilities, backend.defaultBusyMode],
  );

  const canSend = backend.scopes.includes("send");
  const canStop = canSend && sessionCaps.stop;
  const canSteer = canSend && sessionCaps.steer;
  const canApprove = backend.scopes.includes("approve") && sessionCaps.approvals;
  const canBatchApprove = canApprove && sessionCaps.batchApprovals;

  const backendsList = useMemo(
    () => (allBackends && allBackends.length > 0 ? allBackends : [backend]),
    [allBackends, backend],
  );
  const hasMultipleBackends = backendsList.length > 1;

  const approvalsWithOwner = useMemo(() => {
    const result: Array<{ ownerBackend: BackendState; approval: ApprovalRequest }> = [];
    for (const b of backendsList) {
      for (const approval of Object.values(b.pendingApprovals)) {
        result.push({ ownerBackend: b, approval });
      }
    }
    return result;
  }, [backendsList]);

  const approvals = useMemo(
    () => approvalsWithOwner.map((entry) => entry.approval),
    [approvalsWithOwner],
  );

  const questionsWithOwner = useMemo(() => {
    const result: Array<{ ownerBackend: BackendState; question: QuestionRequest }> = [];
    for (const b of backendsList) {
      for (const question of Object.values(b.openQuestions)) {
        result.push({ ownerBackend: b, question });
      }
    }
    return result;
  }, [backendsList]);

  const backgroundItems = useMemo(
    () => backend.dockItems.filter((item) => item.group === "background"),
    [backend.dockItems],
  );
  const queuedItems = useMemo(
    () => backend.dockItems.filter((item) => item.group === "queued"),
    [backend.dockItems],
  );

  const rawPlan = backend.threads[sessionId]?.plan ?? null;
  const plansDisabled =
    activeSession?.capabilities?.plans === false ||
    (activeSession?.capabilities?.plans === undefined && backend.capabilities.plans === false);
  const activePlan =
    rawPlan !== null && rawPlan.entries.length > 0 && !plansDisabled ? rawPlan : null;
  const planSummary = useMemo(() => (activePlan ? summarizePlan(activePlan) : null), [activePlan]);

  const needsYouEntries = useMemo<NeedsYouEntry[]>(() => {
    const list: NeedsYouEntry[] = [];
    const formatOwnerLabel = (owner: BackendState, itemSessionId: string): string | undefined => {
      const isDifferentSession =
        owner.backendId !== backend.backendId || itemSessionId !== sessionId;
      const sTitle = owner.sessions[itemSessionId]?.title ?? itemSessionId;
      if (hasMultipleBackends) {
        return isDifferentSession ? `${owner.displayName} · ${sTitle}` : owner.displayName;
      }
      return isDifferentSession ? sTitle : undefined;
    };
    for (const { ownerBackend, approval } of approvalsWithOwner) {
      list.push({
        kind: "approval",
        id: `approval:${ownerBackend.backendId}:${approval.approval_id}`,
        ownerBackend,
        approval,
        sessionTitle: formatOwnerLabel(ownerBackend, approval.session_id),
      });
    }
    for (const { ownerBackend, question } of questionsWithOwner) {
      list.push({
        kind: "question",
        id: `question:${ownerBackend.backendId}:${question.question_id}`,
        ownerBackend,
        question,
        sessionTitle: formatOwnerLabel(ownerBackend, question.session_id),
      });
    }
    return list;
  }, [approvalsWithOwner, backend.backendId, hasMultipleBackends, questionsWithOwner, sessionId]);

  const needsYouCount = needsYouEntries.length;

  const isActiveThreadApproval = (
    entry: NeedsYouEntry,
  ): entry is Extract<NeedsYouEntry, { kind: "approval" }> =>
    entry.kind === "approval" &&
    entry.ownerBackend.backendId === backend.backendId &&
    entry.approval.session_id === sessionId;

  const isActiveThreadQuestion = (
    entry: NeedsYouEntry,
  ): entry is Extract<NeedsYouEntry, { kind: "question" }> =>
    entry.kind === "question" &&
    entry.ownerBackend.backendId === backend.backendId &&
    entry.question.session_id === sessionId;

  // Hide active-thread question cards when the identical card is already visible in the thread
  // (on both desktop and mobile). On desktop, also hide active-thread approvals visible in view;
  // phones keep compact 1-line approval rows within thumb reach.
  const dockEntries = needsYouEntries.filter((entry) => {
    if (isActiveThreadQuestion(entry) && questionsInView?.has(entry.question.question_id)) {
      return false;
    }
    if (
      !isMobile &&
      isActiveThreadApproval(entry) &&
      approvalsInView.has(entry.approval.approval_id)
    ) {
      return false;
    }
    return true;
  });

  // Collapse expanded card automatically if its approval or question is resolved via SSE.
  useEffect(() => {
    if (
      expandedApprovalId &&
      !approvalsWithOwner.some((entry) => entry.approval.approval_id === expandedApprovalId)
    ) {
      setExpandedApprovalId(null);
    }
  }, [approvalsWithOwner, expandedApprovalId]);

  useEffect(() => {
    if (
      expandedQuestionId &&
      !questionsWithOwner.some((entry) => entry.question.question_id === expandedQuestionId)
    ) {
      setExpandedQuestionId(null);
    }
  }, [expandedQuestionId, questionsWithOwner]);

  // Open target approval card or focus target question card from deep link (`/s/<session>/<target>` or `#open=`).
  useEffect(() => {
    if (!pendingOpenTarget) return;
    const { backendId: targetBackendId, sessionId: targetSessionId, targetId } = pendingOpenTarget;
    const matchedApproval = approvalsWithOwner.find(
      (entry) =>
        entry.approval.approval_id === targetId &&
        (!targetBackendId || entry.ownerBackend.backendId === targetBackendId),
    );
    if (matchedApproval) {
      setExpandedQuestionId(null);
      setExpandedApprovalId(targetId);
      setOverflowSheetOpen(false);
      const normalizedRoute = matchedApproval.ownerBackend.isHome
        ? { kind: "session" as const, sessionId: targetSessionId }
        : {
            kind: "session" as const,
            backendId: matchedApproval.ownerBackend.backendId,
            sessionId: targetSessionId,
          };
      navigateAppRoute(normalizedRoute, "replace");
      const store = useAppStore.getState();
      store.setRoute(normalizedRoute);
      store.setPendingOpenTarget(null);
      return;
    }
    const matchedQuestion = questionsWithOwner.find(
      (entry) =>
        entry.question.question_id === targetId &&
        (!targetBackendId || entry.ownerBackend.backendId === targetBackendId),
    );
    if (matchedQuestion) {
      const { question, ownerBackend } = matchedQuestion;
      if (
        question.allow_text &&
        question.options.length === 0 &&
        ownerBackend.backendId === backend.backendId
      ) {
        onBindQuestionToComposer(question);
      }
      if (
        !isMobile &&
        ownerBackend.backendId === backend.backendId &&
        question.session_id === sessionId &&
        revealThreadQuestion(targetId)
      ) {
        setExpandedQuestionId(null);
      } else {
        setExpandedApprovalId(null);
        setExpandedQuestionId(targetId);
        setOverflowSheetOpen(false);
      }
      const normalizedRoute = ownerBackend.isHome
        ? { kind: "session" as const, sessionId: targetSessionId }
        : {
            kind: "session" as const,
            backendId: ownerBackend.backendId,
            sessionId: targetSessionId,
          };
      navigateAppRoute(normalizedRoute, "replace");
      const store = useAppStore.getState();
      store.setRoute(normalizedRoute);
      store.setPendingOpenTarget(null);
    }
  }, [
    approvalsWithOwner,
    backend.backendId,
    onBindQuestionToComposer,
    pendingOpenTarget,
    questionsWithOwner,
  ]);

  // Close overflow sheet if Needs You becomes empty.
  useEffect(() => {
    if (needsYouCount === 0 && overflowSheetOpen) {
      setOverflowSheetOpen(false);
    }
  }, [needsYouCount, overflowSheetOpen]);

  // Collapse plan when it is removed or when switching sessions.
  useEffect(() => {
    if (activePlan === null) {
      setPlanExpanded(false);
    }
  }, [activePlan]);

  useEffect(() => {
    setPlanExpanded(false);
  }, [sessionId]);

  // Live 1s countdown tick while approvals are pending.
  useEffect(() => {
    if (approvals.length === 0) return;
    setNowMs(Date.now());
    const id = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(id);
  }, [approvals.length]);

  // Verify action_hash for all pending approvals keyed by (backendId, exact request)
  // so colliding approval_ids across backends or mutated payloads never share verification state.
  useEffect(() => {
    let cancelled = false;
    const currentKeys = new Set<string>();
    for (const { ownerBackend, approval } of approvalsWithOwner) {
      const key = getApprovalVerificationKey(ownerBackend.backendId, approval);
      if (key !== null) {
        currentKeys.add(key);
      }
    }

    setVerifiedHashes((prev) => {
      let pruned = false;
      const next: Record<string, boolean> = {};
      for (const [key, ok] of Object.entries(prev)) {
        if (currentKeys.has(key)) {
          next[key] = ok;
        } else {
          pruned = true;
        }
      }
      return pruned ? next : prev;
    });

    setReviewedHighRiskIds((prev) => {
      let pruned = false;
      for (const key of prev) {
        if (!currentKeys.has(key)) {
          pruned = true;
          break;
        }
      }
      if (!pruned) return prev;
      const next = new Set<string>();
      for (const key of prev) {
        if (currentKeys.has(key)) next.add(key);
      }
      return next;
    });

    for (const { ownerBackend, approval } of approvalsWithOwner) {
      const key = getApprovalVerificationKey(ownerBackend.backendId, approval);
      if (key === null) continue;
      void verifyActionHash(approval.tool_name, approval.args, approval.action_hash)
        .then((valid) => {
          if (cancelled) return;
          setVerifiedHashes((prev) => (prev[key] === valid ? prev : { ...prev, [key]: valid }));
        })
        .catch(() => {
          if (cancelled) return;
          setVerifiedHashes((prev) => (prev[key] === false ? prev : { ...prev, [key]: false }));
        });
    }

    return () => {
      cancelled = true;
    };
  }, [approvalsWithOwner]);

  const handleHashStatusChange = useCallback((verificationKey: string, verified: boolean) => {
    setVerifiedHashes((prev) =>
      prev[verificationKey] === verified ? prev : { ...prev, [verificationKey]: verified },
    );
  }, []);

  const handleHighRiskReviewed = useCallback((verificationKey: string) => {
    setReviewedHighRiskIds((prev) => {
      if (prev.has(verificationKey)) return prev;
      const next = new Set(prev);
      next.add(verificationKey);
      return next;
    });
  }, []);

  const batchEligible = useMemo(() => {
    const activeApprovals = Object.values(backend.pendingApprovals);
    return getBatchApprovableItems(activeApprovals, {
      backendId: backend.backendId,
      verifiedHashes,
      reviewedHighRiskIds,
      nowMs,
    });
  }, [backend.backendId, backend.pendingApprovals, nowMs, reviewedHighRiskIds, verifiedHashes]);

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
            nextResults[`${backend.backendId}:${item.approval_id}`] = item.status;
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
  }, [
    backend.backendId,
    backend.origin,
    batchBusy,
    batchEligible,
    canBatchApprove,
    onUnauthorized,
  ]);

  const handleStopTarget = useCallback(
    (targetId: string) => {
      if (!canStop || stoppingIds[targetId]) return;
      setStoppingIds((prev) => ({ ...prev, [targetId]: true }));
      void import("../lib/session-actions")
        .then(({ stopSessionWork }) =>
          stopSessionWork(backend.origin, sessionId, {
            idempotency_key: generateUuidV7(),
            target_id: targetId,
          }),
        )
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

  const handleEditQueued = useCallback(
    (targetId: string, text: string) => {
      if (!canStop || !canSend || stoppingIds[targetId] || !text.trim()) return;
      setStoppingIds((prev) => ({ ...prev, [targetId]: true }));
      void import("../lib/queued-followups")
        .then(({ pullQueuedFollowUpToComposer }) =>
          pullQueuedFollowUpToComposer({
            backendId: backend.backendId,
            origin: backend.origin,
            sessionId,
            targetId,
            text,
            getExistingDraft: () =>
              useAppStore.getState().backends[backend.backendId]?.composerDrafts[sessionId] ?? "",
            setDraft: (nextDraft) => {
              useAppStore.getState().setComposerDraft(backend.backendId, sessionId, nextDraft);
            },
            focusComposer: focusComposerAtEnd,
          }),
        )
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
    [backend.backendId, backend.origin, canSend, canStop, onUnauthorized, sessionId, stoppingIds],
  );

  const handlePromoteQueuedToSteer = useCallback(
    (targetId: string, text: string) => {
      if (!canStop || !canSteer || !canSend || stoppingIds[targetId] || !text.trim()) return;
      setStoppingIds((prev) => ({ ...prev, [targetId]: true }));
      void import("../lib/queued-followups")
        .then(({ promoteQueuedFollowUpToSteer }) =>
          promoteQueuedFollowUpToSteer({
            backendId: backend.backendId,
            origin: backend.origin,
            sessionId,
            targetId,
            text,
            onUnauthorized,
          }),
        )
        .then((res) => {
          if (res.promoted) {
            onMessageSent?.();
          }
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
    [
      backend.backendId,
      backend.origin,
      canSend,
      canSteer,
      canStop,
      onMessageSent,
      onUnauthorized,
      sessionId,
      stoppingIds,
    ],
  );

  // `↑` / `↓` moves through Needs You items when the dock has focus; `Esc` collapses the plan.
  const handleDockKeyDown = useCallback(
    (event: KeyboardEvent<HTMLElement>) => {
      if (event.key === "Escape") {
        if (planExpanded) {
          event.preventDefault();
          setPlanExpanded(false);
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
    [planExpanded],
  );

  const showBatchApprove = canBatchApprove && batchEligible.length >= 2;
  const hasDockContent =
    dockEntries.length > 0 ||
    showBatchApprove ||
    activePlan !== null ||
    backgroundItems.length > 0 ||
    queuedItems.length > 0 ||
    batchFailures.length > 0 ||
    batchError !== null;

  const hasOverflow = dockEntries.length > MAX_INLINE_NEEDS_YOU;
  const visibleNeedsYou = hasOverflow
    ? dockEntries.slice(0, MAX_INLINE_NEEDS_YOU - 1)
    : dockEntries;
  const hiddenNeedsYouCount = dockEntries.length - visibleNeedsYou.length;

  const sheetApprovalEntry = expandedApprovalId
    ? (needsYouEntries.find(
        (entry): entry is Extract<NeedsYouEntry, { kind: "approval" }> =>
          entry.kind === "approval" && entry.approval.approval_id === expandedApprovalId,
      ) ?? null)
    : null;
  const sheetApproval = sheetApprovalEntry?.approval ?? null;
  const sheetQuestionEntry = expandedQuestionId
    ? (needsYouEntries.find(
        (entry): entry is Extract<NeedsYouEntry, { kind: "question" }> =>
          entry.kind === "question" && entry.question.question_id === expandedQuestionId,
      ) ?? null)
    : null;
  const sheetQuestion = sheetQuestionEntry?.question ?? null;
  const mobileSheetPlan = isMobile && planExpanded && activePlan && planSummary ? activePlan : null;
  const anyDockSheetOpen =
    sheetApproval !== null ||
    sheetQuestion !== null ||
    overflowSheetOpen ||
    mobileSheetPlan !== null;
  const dockSheetsPresence = useAnimatedPresence(anyDockSheetOpen, STATE_DURATION_MS + 50);

  const lastSheetApprovalEntryRef = useRef(sheetApprovalEntry);
  if (sheetApprovalEntry !== null) {
    lastSheetApprovalEntryRef.current = sheetApprovalEntry;
  } else if (!dockSheetsPresence.mounted) {
    lastSheetApprovalEntryRef.current = null;
  }

  const lastSheetQuestionEntryRef = useRef(sheetQuestionEntry);
  if (sheetQuestionEntry !== null) {
    lastSheetQuestionEntryRef.current = sheetQuestionEntry;
  } else if (!dockSheetsPresence.mounted) {
    lastSheetQuestionEntryRef.current = null;
  }

  const lastMobilePlanRef = useRef<{
    plan: NonNullable<typeof mobileSheetPlan>;
    summary: NonNullable<typeof planSummary>;
  } | null>(null);
  if (mobileSheetPlan !== null && planSummary !== null) {
    lastMobilePlanRef.current = { plan: mobileSheetPlan, summary: planSummary };
  } else if (!dockSheetsPresence.mounted) {
    lastMobilePlanRef.current = null;
  }

  if (!hasDockContent && !dockSheetsPresence.mounted) {
    return null;
  }

  const renderedApprovalEntry =
    sheetApprovalEntry ?? (dockSheetsPresence.mounted ? lastSheetApprovalEntryRef.current : null);
  const renderedApproval = renderedApprovalEntry?.approval ?? null;
  const renderedQuestionEntry =
    sheetQuestionEntry ?? (dockSheetsPresence.mounted ? lastSheetQuestionEntryRef.current : null);
  const renderedQuestion = renderedQuestionEntry?.question ?? null;
  const renderedPlanState =
    mobileSheetPlan !== null && planSummary !== null
      ? { plan: mobileSheetPlan, summary: planSummary }
      : dockSheetsPresence.mounted
        ? lastMobilePlanRef.current
        : null;

  const renderNeedsYouEntry = (entry: NeedsYouEntry, insideSheet: boolean) => {
    const owner = entry.ownerBackend;
    const ownerSession =
      owner.sessions[
        entry.kind === "approval" ? entry.approval.session_id : entry.question.session_id
      ];
    const ownerCaps = resolveSessionCapabilities(
      owner.capabilities,
      owner.defaultBusyMode,
      ownerSession,
    );
    const ownerCanSend = owner.scopes.includes("send");
    const ownerCanDismissQuestion =
      owner.scopes.includes("read") && ownerCanSend && ownerCaps.dismissQuestion;
    const ownerCanApprove = owner.scopes.includes("approve") && ownerCaps.approvals;

    if (entry.kind === "question") {
      const { question, sessionTitle } = entry;
      const summary = summarizeMarkdownPrompt(question.prompt);
      const opensThreadCard = !isMobile && isActiveThreadQuestion(entry);
      const actionCue = question.questions
        ? `${question.questions.length} questions`
        : question.options.length > 0
          ? `${question.options.length} ${question.options.length === 1 ? "choice" : "choices"}`
          : "Reply";

      return (
        <div
          key={entry.id}
          data-dock-group="needs_you"
          data-backend-id={owner.backendId}
          data-question-id={question.question_id}
          className="flex flex-col gap-1.5"
        >
          <button
            type="button"
            data-testid="dock-question-row"
            data-dock-nav-item="true"
            data-question-id={question.question_id}
            aria-haspopup={insideSheet || opensThreadCard ? undefined : "dialog"}
            aria-expanded={
              insideSheet ||
              (opensThreadCard ? undefined : expandedQuestionId === question.question_id)
            }
            onClick={() => {
              if (insideSheet) return;
              if (opensThreadCard && revealThreadQuestion(question.question_id)) return;
              setExpandedApprovalId(null);
              setExpandedQuestionId(question.question_id);
            }}
            className="touch-target state-transition flex w-full items-center justify-between gap-2 rounded-xl border border-[var(--attention-border)] bg-[var(--attention-subtle)] px-3 py-1.5 text-left text-sm text-[var(--attention-fg)] hover:opacity-95"
          >
            <span className="flex min-w-0 flex-1 items-center gap-1.5">
              {sessionTitle ? (
                <span className="shrink-0 rounded-md bg-[var(--surface-canvas)]/70 px-1.5 py-0.5 text-xs font-medium text-[var(--text-secondary)]">
                  {sessionTitle}
                </span>
              ) : null}
              <span className="min-w-0 truncate font-medium">{summary}</span>
            </span>
            <span className="shrink-0 text-xs font-medium opacity-80">{actionCue}</span>
          </button>

          {insideSheet ? (
            <Suspense fallback={null}>
              <QuestionCard
                backendId={owner.backendId}
                origin={owner.origin}
                question={question}
                canSend={ownerCanSend}
                canDismiss={ownerCanDismissQuestion}
                sessionTitle={sessionTitle}
                surface="dock"
                isBoundToComposer={
                  owner.backendId === backend.backendId &&
                  replyTargetQuestionId === question.question_id
                }
                onBindToComposer={(q) => {
                  if (owner.backendId === backend.backendId) {
                    onBindQuestionToComposer(q);
                  }
                  setOverflowSheetOpen(false);
                }}
                onUnauthorized={onUnauthorized}
              />
            </Suspense>
          ) : null}
        </div>
      );
    }

    const { approval, sessionTitle } = entry;
    const countdown = formatExpiryCountdown(approval.expires_at, nowMs);
    const verificationKey = getApprovalVerificationKey(owner.backendId, approval);
    const hashMismatch = verificationKey === null || verifiedHashes[verificationKey] === false;
    const opensThreadCard = !isMobile && isActiveThreadApproval(entry);

    return (
      <div
        key={entry.id}
        data-dock-group="needs_you"
        data-backend-id={owner.backendId}
        data-approval-id={approval.approval_id}
        className="flex flex-col gap-1.5"
      >
        <button
          type="button"
          data-testid="dock-approval-row"
          data-dock-nav-item="true"
          data-approval-id={approval.approval_id}
          aria-haspopup={insideSheet || opensThreadCard ? undefined : "dialog"}
          aria-expanded={
            insideSheet ||
            (opensThreadCard ? undefined : expandedApprovalId === approval.approval_id)
          }
          onClick={() => {
            if (insideSheet) return;
            if (opensThreadCard && revealThreadApproval(approval.approval_id)) return;
            setExpandedQuestionId(null);
            setExpandedApprovalId(approval.approval_id);
          }}
          className="touch-target state-transition flex w-full flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--attention-border)] bg-[var(--attention-subtle)] px-3 py-1.5 text-left text-sm text-[var(--attention-fg)] hover:opacity-95"
        >
          <span className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
            {sessionTitle ? (
              <span className="shrink-0 rounded-md bg-[var(--surface-canvas)]/70 px-1.5 py-0.5 text-xs font-medium text-[var(--text-secondary)]">
                {sessionTitle}
              </span>
            ) : null}
            <span className="min-w-0 truncate font-medium">
              {approval.title || approval.tool_name}
            </span>
          </span>
          <span className="flex shrink-0 flex-wrap items-center gap-1.5">
            {approval.host_badge ? (
              <span className="rounded-md border border-[var(--border-strong)] bg-[var(--surface-canvas)] px-1.5 py-0.5 font-mono text-xs font-semibold text-[var(--text-primary)]">
                {approval.host_badge}
              </span>
            ) : null}
            {approval.warnings.map((w, idx) => (
              <span
                key={`${w}:${idx}`}
                className="rounded-md bg-[var(--attention)] px-1.5 py-0.5 text-xs font-bold uppercase text-white"
              >
                {w}
              </span>
            ))}
            {isUntrustedProvenance(approval) ? (
              <span className="rounded-md bg-[var(--attention)] px-1.5 py-0.5 text-xs font-bold uppercase text-white">
                Untrusted
              </span>
            ) : null}
            {requiresHighRiskConfirmation(approval) ? (
              <span className="rounded-md border border-[var(--attention-border)] bg-[var(--surface-canvas)] px-1.5 py-0.5 text-xs font-semibold text-[var(--attention-fg)]">
                High risk
              </span>
            ) : null}
            {hashMismatch ? (
              <span className="rounded-md bg-[var(--attention)] px-1.5 py-0.5 text-xs font-semibold text-white">
                Hash mismatch
              </span>
            ) : null}
            {countdown.label ? (
              <span className="font-mono text-xs font-medium">{countdown.label}</span>
            ) : null}
          </span>
        </button>

        {insideSheet ? (
          <Suspense fallback={null}>
            <ApprovalCard
              backendId={owner.backendId}
              origin={owner.origin}
              approval={approval}
              canApprove={ownerCanApprove}
              sessionTitle={sessionTitle}
              surface="dock"
              externalResult={batchResults[`${owner.backendId}:${approval.approval_id}`] ?? null}
              onHashStatusChange={handleHashStatusChange}
              onHighRiskReviewed={handleHighRiskReviewed}
              onUnauthorized={onUnauthorized}
            />
          </Suspense>
        ) : null}
      </div>
    );
  };

  return (
    <>
      {hasDockContent ? (
        <section
          ref={dockRef}
          data-region="dock"
          aria-label="Dock"
          onKeyDown={handleDockKeyDown}
          className="max-h-[33dvh] shrink-0 overflow-y-auto border-t border-[var(--border-subtle)] bg-[var(--surface-elevated)] md:border-t-0 md:bg-transparent"
        >
          <div className="mx-auto w-full max-w-[var(--column-max-width)] px-3 py-2 sm:px-4 md:pb-0.5 md:pt-1">
            <div className="flex flex-col gap-1.5 md:rounded-2xl md:border md:border-[var(--border-strong)] md:bg-[var(--surface-elevated)] md:p-2">
              {/* Batch approve control (capability-gated, allow_once only, excluding unreviewed high risk) */}
              {showBatchApprove ? (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-[var(--text-secondary)]">
                    Needs you ({needsYouCount})
                  </span>
                  <button
                    type="button"
                    data-testid="batch-approve-button"
                    disabled={batchBusy}
                    onClick={handleBatchApprove}
                    className="touch-target state-transition rounded-xl bg-[var(--attention)] px-3 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-40"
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
                  className="flex items-start justify-between gap-2 rounded-xl border border-[var(--attention-border)] bg-[var(--attention-subtle)] px-3 py-2 text-xs text-[var(--attention-fg)]"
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
                  className="flex items-center justify-between gap-2 rounded-xl border border-[var(--attention-border)] bg-[var(--attention-subtle)] px-3 py-2 text-xs text-[var(--attention-fg)]"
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
                  className="touch-target state-transition flex items-center justify-between rounded-xl border border-[var(--attention-border)] bg-[var(--surface-canvas)] px-3 text-sm font-medium text-[var(--attention-fg)] hover:bg-[var(--attention-subtle)]"
                >
                  <span>+{hiddenNeedsYouCount} more needing you</span>
                  <span className="text-xs text-[var(--text-muted)]">View all</span>
                </button>
              ) : null}

              {/* 2. Background work (active session plan + running subagents with stop controls) */}
              {activePlan && planSummary ? (
                <div
                  data-dock-group="background"
                  data-testid="dock-plan-row"
                  data-plan-id={activePlan.plan_id}
                  className="flex flex-col gap-1.5"
                >
                  <button
                    type="button"
                    data-testid="dock-plan-toggle"
                    data-dock-nav-item="true"
                    aria-expanded={planExpanded}
                    aria-controls={!isMobile && planExpanded ? "dock-plan-panel" : undefined}
                    onClick={() => setPlanExpanded((prev) => !prev)}
                    className="touch-target state-transition flex h-11 w-full items-center justify-between gap-2 overflow-hidden whitespace-nowrap rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 text-left text-sm text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
                  >
                    <span className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
                      <span
                        aria-hidden="true"
                        className={`inline-block h-2 w-2 shrink-0 rounded-full ${
                          planSummary.isCompleted ? "bg-[var(--text-muted)]" : "bg-[var(--accent)]"
                        }`}
                      />
                      <span
                        data-testid="dock-plan-progress"
                        className="shrink-0 font-medium tabular-nums text-[var(--text-primary)]"
                      >
                        {planSummary.progressLabel}
                      </span>
                      {planSummary.currentEntry ? (
                        <>
                          <span aria-hidden="true" className="shrink-0 text-[var(--text-muted)]">
                            ·
                          </span>
                          <span
                            data-testid="dock-plan-current"
                            className="min-w-0 flex-1 truncate text-[var(--text-muted)]"
                          >
                            {planSummary.currentEntry.content}
                          </span>
                        </>
                      ) : null}
                    </span>
                    <span aria-hidden="true" className="shrink-0 text-[var(--text-muted)]">
                      {planExpanded ? <ChevronUpIcon size={15} /> : <ChevronDownIcon size={15} />}
                    </span>
                  </button>

                  {!isMobile && planExpanded ? (
                    <div
                      id="dock-plan-panel"
                      data-testid="dock-plan-panel"
                      className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 py-2.5"
                    >
                      {activePlan.title ? (
                        <div className="mb-2 text-xs font-semibold text-[var(--text-primary)]">
                          {activePlan.title}
                        </div>
                      ) : null}
                      <Suspense fallback={null}>
                        <DockPlanList plan={activePlan} summary={planSummary} />
                      </Suspense>
                    </div>
                  ) : null}
                </div>
              ) : null}

              {backgroundItems.map((item) => {
                const targetId = item.targetId;
                return (
                  <div
                    key={item.id}
                    data-dock-group="background"
                    data-target-id={targetId}
                    className="touch-target flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 text-sm text-[var(--text-secondary)]"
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
                        className="touch-target state-transition shrink-0 rounded-xl px-2.5 text-xs font-medium text-[var(--attention-fg)] hover:bg-[var(--attention-subtle)] disabled:opacity-40"
                      >
                        Stop
                      </button>
                    ) : null}
                  </div>
                );
              })}

              {/* 3. Queued follow-ups (tap to edit in composer, promote to steer, or cancel) */}
              {queuedItems.map((item) => {
                const targetId = item.targetId;
                const queuedText = (item.text ?? "").trim();
                const isBusy = Boolean(targetId && stoppingIds[targetId]);
                const canEdit = Boolean(canStop && canSend && targetId && queuedText.length > 0);
                const canPromote = Boolean(canEdit && canSteer);
                return (
                  <div
                    key={item.id}
                    data-dock-group="queued"
                    data-target-id={targetId}
                    className="touch-target flex items-center justify-between gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] pl-3 pr-1 text-sm text-[var(--text-secondary)]"
                  >
                    {canEdit && targetId ? (
                      <button
                        type="button"
                        data-testid="queued-item-edit"
                        aria-label={`Edit queued follow-up: ${item.title}`}
                        disabled={isBusy}
                        onClick={() => handleEditQueued(targetId, queuedText)}
                        className="touch-target state-transition flex min-w-0 flex-1 items-center rounded-lg text-left text-sm text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-40"
                      >
                        <span className="truncate">{item.title}</span>
                      </button>
                    ) : (
                      <span className="min-w-0 flex-1 truncate">{item.title}</span>
                    )}
                    {canStop && targetId ? (
                      <div className="flex shrink-0 items-center gap-0.5">
                        {canEdit ? (
                          <button
                            type="button"
                            data-testid="queued-item-edit-button"
                            disabled={isBusy}
                            onClick={() => handleEditQueued(targetId, queuedText)}
                            className="touch-target state-transition shrink-0 rounded-xl px-2 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)] disabled:opacity-40"
                          >
                            Edit
                          </button>
                        ) : null}
                        {canPromote ? (
                          <button
                            type="button"
                            data-testid="queued-item-steer-button"
                            disabled={isBusy}
                            onClick={() => handlePromoteQueuedToSteer(targetId, queuedText)}
                            className="touch-target state-transition shrink-0 rounded-xl px-2 text-xs font-semibold text-[var(--accent)] hover:bg-[var(--accent-subtle)] disabled:opacity-40"
                          >
                            Steer
                          </button>
                        ) : null}
                        <button
                          type="button"
                          data-testid="queued-item-cancel-button"
                          aria-label="Cancel queued message"
                          disabled={isBusy}
                          onClick={() => handleStopTarget(targetId)}
                          className="touch-target state-transition flex shrink-0 items-center justify-center rounded-xl text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)] disabled:opacity-40"
                        >
                          <CloseIcon size={14} />
                        </button>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </div>
        </section>
      ) : null}

      {dockSheetsPresence.mounted ? (
        <Suspense fallback={null}>
          <DockSheets
            approvalSheet={{
              open: sheetApproval !== null,
              title: renderedApproval?.title ?? "Approval",
              onClose: () => setExpandedApprovalId(null),
              content:
                renderedApproval && renderedApprovalEntry ? (
                  <ApprovalCard
                    backendId={renderedApprovalEntry.ownerBackend.backendId}
                    origin={renderedApprovalEntry.ownerBackend.origin}
                    approval={renderedApproval}
                    canApprove={
                      renderedApprovalEntry.ownerBackend.scopes.includes("approve") &&
                      resolveSessionCapabilities(
                        renderedApprovalEntry.ownerBackend.capabilities,
                        renderedApprovalEntry.ownerBackend.defaultBusyMode,
                        renderedApprovalEntry.ownerBackend.sessions[renderedApproval.session_id],
                      ).approvals
                    }
                    sessionTitle={renderedApprovalEntry.sessionTitle}
                    surface="dock"
                    externalResult={
                      batchResults[
                        `${renderedApprovalEntry.ownerBackend.backendId}:${renderedApproval.approval_id}`
                      ] ?? null
                    }
                    onHashStatusChange={handleHashStatusChange}
                    onHighRiskReviewed={handleHighRiskReviewed}
                    onUnauthorized={onUnauthorized}
                    onClose={() => setExpandedApprovalId(null)}
                  />
                ) : null,
            }}
            questionSheet={{
              open: sheetQuestion !== null,
              title: renderedQuestion
                ? summarizeMarkdownPrompt(renderedQuestion.prompt)
                : "Question",
              onClose: () => setExpandedQuestionId(null),
              content:
                renderedQuestion && renderedQuestionEntry ? (
                  <QuestionCard
                    key={`${renderedQuestionEntry.ownerBackend.backendId}:${renderedQuestion.question_id}`}
                    backendId={renderedQuestionEntry.ownerBackend.backendId}
                    origin={renderedQuestionEntry.ownerBackend.origin}
                    question={renderedQuestion}
                    canSend={renderedQuestionEntry.ownerBackend.scopes.includes("send")}
                    canDismiss={
                      renderedQuestionEntry.ownerBackend.scopes.includes("read") &&
                      renderedQuestionEntry.ownerBackend.scopes.includes("send") &&
                      resolveSessionCapabilities(
                        renderedQuestionEntry.ownerBackend.capabilities,
                        renderedQuestionEntry.ownerBackend.defaultBusyMode,
                        renderedQuestionEntry.ownerBackend.sessions[renderedQuestion.session_id],
                      ).dismissQuestion
                    }
                    sessionTitle={renderedQuestionEntry.sessionTitle}
                    surface="dock"
                    isBoundToComposer={
                      renderedQuestionEntry.ownerBackend.backendId === backend.backendId &&
                      replyTargetQuestionId === renderedQuestion.question_id
                    }
                    onBindToComposer={(q) => {
                      if (renderedQuestionEntry.ownerBackend.backendId === backend.backendId) {
                        onBindQuestionToComposer(q);
                      }
                    }}
                    onUnauthorized={onUnauthorized}
                    onClose={() => setExpandedQuestionId(null)}
                  />
                ) : null,
            }}
            overflowSheet={{
              open: overflowSheetOpen,
              onOpenChange: setOverflowSheetOpen,
              needsYouCount,
              batchApproveCount: showBatchApprove ? batchEligible.length : 0,
              batchBusy,
              onBatchApprove: handleBatchApprove,
              content: needsYouEntries.map((entry) => renderNeedsYouEntry(entry, true)),
            }}
            planSheet={{
              open: mobileSheetPlan !== null,
              title: renderedPlanState?.plan.title ?? "Plan",
              progressLabel: renderedPlanState?.summary.progressLabel ?? "",
              onClose: () => setPlanExpanded(false),
              content: renderedPlanState ? (
                <Suspense fallback={null}>
                  <DockPlanList plan={renderedPlanState.plan} summary={renderedPlanState.summary} />
                </Suspense>
              ) : null,
            }}
          />
        </Suspense>
      ) : null}
    </>
  );
});
