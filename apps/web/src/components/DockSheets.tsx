import { Dialog } from "@base-ui/react/dialog";
import { type ReactNode, useCallback, useMemo, useRef } from "react";
import {
  attachNonPassiveTouchMoveGuard,
  attachScrollableSheetDragGuard,
  createIsolatedSheetDragHandlers,
} from "../lib/sheet-touch";
import { CloseIcon } from "./Icons";

const SHEET_SAFE_AREA_STYLE = { paddingBottom: "max(1rem, env(safe-area-inset-bottom))" } as const;

export interface DockSheetsProps {
  approvalSheet: {
    open: boolean;
    title: string;
    onClose: () => void;
    content: ReactNode;
  };
  questionSheet?: {
    open: boolean;
    title: string;
    onClose: () => void;
    content: ReactNode;
  };
  overflowSheet: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    needsYouCount: number;
    /** 0 hides the batch-approve control. */
    batchApproveCount: number;
    batchBusy: boolean;
    onBatchApprove: () => void;
    content: ReactNode;
  };
  planSheet?: {
    open: boolean;
    title: string;
    progressLabel: string;
    onClose: () => void;
    content: ReactNode;
  };
}

/** Dock dialogs (bottom sheets on mobile), lazily loaded so `@base-ui/react/dialog` stays out of initial JS. */
export default function DockSheets({
  approvalSheet,
  questionSheet,
  overflowSheet,
  planSheet,
}: DockSheetsProps) {
  const approvalPopupRef = useRef<HTMLDivElement | null>(null);
  const approvalBackdropRef = useRef<HTMLDivElement | null>(null);
  const questionPopupRef = useRef<HTMLDivElement | null>(null);
  const questionBackdropRef = useRef<HTMLDivElement | null>(null);
  const overflowPopupRef = useRef<HTMLDivElement | null>(null);
  const overflowBackdropRef = useRef<HTMLDivElement | null>(null);
  const planPopupRef = useRef<HTMLDivElement | null>(null);
  const planBackdropRef = useRef<HTMLDivElement | null>(null);

  const approvalPopupGuardCleanupRef = useRef<(() => void) | null>(null);
  const approvalBackdropGuardCleanupRef = useRef<(() => void) | null>(null);
  const questionPopupGuardCleanupRef = useRef<(() => void) | null>(null);
  const questionBackdropGuardCleanupRef = useRef<(() => void) | null>(null);
  const overflowPopupGuardCleanupRef = useRef<(() => void) | null>(null);
  const overflowBackdropGuardCleanupRef = useRef<(() => void) | null>(null);
  const planPopupGuardCleanupRef = useRef<(() => void) | null>(null);
  const planBackdropGuardCleanupRef = useRef<(() => void) | null>(null);

  const setApprovalPopupRef = useCallback((node: HTMLDivElement | null) => {
    approvalPopupGuardCleanupRef.current?.();
    approvalPopupGuardCleanupRef.current = null;
    approvalPopupRef.current = node;
    if (node) {
      approvalPopupGuardCleanupRef.current = attachScrollableSheetDragGuard(
        node,
        () => !window.matchMedia("(min-width: 768px)").matches,
      );
    }
  }, []);

  const setApprovalBackdropRef = useCallback((node: HTMLDivElement | null) => {
    approvalBackdropGuardCleanupRef.current?.();
    approvalBackdropGuardCleanupRef.current = null;
    approvalBackdropRef.current = node;
    if (node) {
      approvalBackdropGuardCleanupRef.current = attachNonPassiveTouchMoveGuard(node);
    }
  }, []);

  const setQuestionPopupRef = useCallback((node: HTMLDivElement | null) => {
    questionPopupGuardCleanupRef.current?.();
    questionPopupGuardCleanupRef.current = null;
    questionPopupRef.current = node;
    if (node) {
      questionPopupGuardCleanupRef.current = attachScrollableSheetDragGuard(
        node,
        () => !window.matchMedia("(min-width: 768px)").matches,
      );
    }
  }, []);

  const setQuestionBackdropRef = useCallback((node: HTMLDivElement | null) => {
    questionBackdropGuardCleanupRef.current?.();
    questionBackdropGuardCleanupRef.current = null;
    questionBackdropRef.current = node;
    if (node) {
      questionBackdropGuardCleanupRef.current = attachNonPassiveTouchMoveGuard(node);
    }
  }, []);

  const setOverflowPopupRef = useCallback((node: HTMLDivElement | null) => {
    overflowPopupGuardCleanupRef.current?.();
    overflowPopupGuardCleanupRef.current = null;
    overflowPopupRef.current = node;
    if (node) {
      overflowPopupGuardCleanupRef.current = attachScrollableSheetDragGuard(
        node,
        () => !window.matchMedia("(min-width: 768px)").matches,
      );
    }
  }, []);

  const setOverflowBackdropRef = useCallback((node: HTMLDivElement | null) => {
    overflowBackdropGuardCleanupRef.current?.();
    overflowBackdropGuardCleanupRef.current = null;
    overflowBackdropRef.current = node;
    if (node) {
      overflowBackdropGuardCleanupRef.current = attachNonPassiveTouchMoveGuard(node);
    }
  }, []);

  const setPlanPopupRef = useCallback((node: HTMLDivElement | null) => {
    planPopupGuardCleanupRef.current?.();
    planPopupGuardCleanupRef.current = null;
    planPopupRef.current = node;
    if (node) {
      planPopupGuardCleanupRef.current = attachScrollableSheetDragGuard(node);
    }
  }, []);

  const setPlanBackdropRef = useCallback((node: HTMLDivElement | null) => {
    planBackdropGuardCleanupRef.current?.();
    planBackdropGuardCleanupRef.current = null;
    planBackdropRef.current = node;
    if (node) {
      planBackdropGuardCleanupRef.current = attachNonPassiveTouchMoveGuard(node);
    }
  }, []);

  const applySheetDrag = useCallback(
    (
      popup: HTMLDivElement | null,
      backdrop: HTMLDivElement | null,
      offsetPx: number,
      progress: number,
    ) => {
      if (popup) {
        popup.dataset.dragging = "true";
        popup.style.transform = `translate3d(0, ${offsetPx}px, 0)`;
      }
      if (backdrop) {
        backdrop.dataset.dragging = "true";
        backdrop.style.opacity = String(1 - progress);
      }
    },
    [],
  );

  const clearSheetDrag = useCallback(
    (popup: HTMLDivElement | null, backdrop: HTMLDivElement | null) => {
      if (popup) {
        delete popup.dataset.dragging;
        popup.style.transform = "";
      }
      if (backdrop) {
        delete backdrop.dataset.dragging;
        backdrop.style.opacity = "";
      }
    },
    [],
  );

  const approvalSwipe = useMemo(
    () =>
      createIsolatedSheetDragHandlers({
        axis: "y",
        direction: "positive",
        minFlickDistance: 64,
        canStart: (event) =>
          !window.matchMedia("(min-width: 768px)").matches && event.currentTarget.scrollTop <= 0,
        getElement: () => approvalPopupRef.current,
        getMaxDistance: () => approvalPopupRef.current?.getBoundingClientRect().height || 360,
        onDragStart: (offsetPx, progress) => {
          applySheetDrag(approvalPopupRef.current, approvalBackdropRef.current, offsetPx, progress);
        },
        onDragMove: (offsetPx, progress) => {
          applySheetDrag(approvalPopupRef.current, approvalBackdropRef.current, offsetPx, progress);
        },
        onDragEnd: (committed) => {
          clearSheetDrag(approvalPopupRef.current, approvalBackdropRef.current);
          if (committed) approvalSheet.onClose();
        },
      }),
    [applySheetDrag, approvalSheet.onClose, clearSheetDrag],
  );
  const questionSwipe = useMemo(
    () =>
      createIsolatedSheetDragHandlers({
        axis: "y",
        direction: "positive",
        minFlickDistance: 64,
        canStart: (event) =>
          !window.matchMedia("(min-width: 768px)").matches && event.currentTarget.scrollTop <= 0,
        getElement: () => questionPopupRef.current,
        getMaxDistance: () => questionPopupRef.current?.getBoundingClientRect().height || 360,
        onDragStart: (offsetPx, progress) => {
          applySheetDrag(questionPopupRef.current, questionBackdropRef.current, offsetPx, progress);
        },
        onDragMove: (offsetPx, progress) => {
          applySheetDrag(questionPopupRef.current, questionBackdropRef.current, offsetPx, progress);
        },
        onDragEnd: (committed) => {
          clearSheetDrag(questionPopupRef.current, questionBackdropRef.current);
          if (committed) questionSheet?.onClose();
        },
      }),
    [applySheetDrag, clearSheetDrag, questionSheet?.onClose],
  );
  const overflowSwipe = useMemo(
    () =>
      createIsolatedSheetDragHandlers({
        axis: "y",
        direction: "positive",
        minFlickDistance: 64,
        canStart: (event) =>
          !window.matchMedia("(min-width: 768px)").matches && event.currentTarget.scrollTop <= 0,
        getElement: () => overflowPopupRef.current,
        getMaxDistance: () => overflowPopupRef.current?.getBoundingClientRect().height || 420,
        onDragStart: (offsetPx, progress) => {
          applySheetDrag(overflowPopupRef.current, overflowBackdropRef.current, offsetPx, progress);
        },
        onDragMove: (offsetPx, progress) => {
          applySheetDrag(overflowPopupRef.current, overflowBackdropRef.current, offsetPx, progress);
        },
        onDragEnd: (committed) => {
          clearSheetDrag(overflowPopupRef.current, overflowBackdropRef.current);
          if (committed) overflowSheet.onOpenChange(false);
        },
      }),
    [applySheetDrag, clearSheetDrag, overflowSheet.onOpenChange],
  );
  const planSwipe = useMemo(
    () =>
      createIsolatedSheetDragHandlers({
        axis: "y",
        direction: "positive",
        minFlickDistance: 64,
        canStart: (event) => event.currentTarget.scrollTop <= 0,
        getElement: () => planPopupRef.current,
        getMaxDistance: () => planPopupRef.current?.getBoundingClientRect().height || 360,
        onDragStart: (offsetPx, progress) => {
          applySheetDrag(planPopupRef.current, planBackdropRef.current, offsetPx, progress);
        },
        onDragMove: (offsetPx, progress) => {
          applySheetDrag(planPopupRef.current, planBackdropRef.current, offsetPx, progress);
        },
        onDragEnd: (committed) => {
          clearSheetDrag(planPopupRef.current, planBackdropRef.current);
          if (committed) planSheet?.onClose();
        },
      }),
    [applySheetDrag, clearSheetDrag, planSheet?.onClose],
  );

  return (
    <>
      {/* Approval card: bottom sheet on mobile, centered dialog on desktop (`docs/design.md` §4) */}
      <Dialog.Root
        open={approvalSheet.open}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) approvalSheet.onClose();
        }}
      >
        <Dialog.Portal>
          <Dialog.Backdrop
            ref={setApprovalBackdropRef}
            data-testid="approval-sheet-backdrop"
            onTouchStart={(event) => event.stopPropagation()}
            onTouchMove={(event) => event.stopPropagation()}
            className="dialog-sheet-backdrop fixed inset-0 z-40 touch-none overscroll-none bg-black/45"
          />
          <Dialog.Popup
            ref={setApprovalPopupRef}
            data-testid="approval-bottom-sheet"
            style={SHEET_SAFE_AREA_STYLE}
            {...approvalSwipe}
            className="dialog-sheet-panel dialog-sheet-panel--centered fixed inset-x-0 bottom-0 z-50 max-h-[85dvh] w-full max-w-full overflow-y-auto overflow-x-hidden overscroll-contain rounded-t-2xl border-t border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-4 shadow-xl md:left-1/2 md:top-1/2 md:bottom-auto md:w-[min(42rem,calc(100vw-2rem))] md:rounded-2xl md:border"
          >
            <div
              className="mb-3 flex touch-none select-none justify-center md:hidden"
              aria-hidden="true"
            >
              <span className="h-1 w-9 rounded-full bg-[var(--border-strong)]" />
            </div>
            <Dialog.Title className="sr-only">{approvalSheet.title}</Dialog.Title>
            {approvalSheet.content}
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>

      {/* Question card: bottom sheet on mobile, centered dialog on desktop (`docs/design.md` §4) */}
      <Dialog.Root
        open={Boolean(questionSheet?.open)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) questionSheet?.onClose();
        }}
      >
        <Dialog.Portal>
          <Dialog.Backdrop
            ref={setQuestionBackdropRef}
            data-testid="question-sheet-backdrop"
            onTouchStart={(event) => event.stopPropagation()}
            onTouchMove={(event) => event.stopPropagation()}
            className="dialog-sheet-backdrop fixed inset-0 z-40 touch-none overscroll-none bg-black/45"
          />
          <Dialog.Popup
            ref={setQuestionPopupRef}
            data-testid="question-bottom-sheet"
            style={SHEET_SAFE_AREA_STYLE}
            {...questionSwipe}
            className="dialog-sheet-panel dialog-sheet-panel--centered fixed inset-x-0 bottom-0 z-50 max-h-[85dvh] w-full max-w-full overflow-y-auto overflow-x-hidden overscroll-contain rounded-t-2xl border-t border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-4 shadow-xl md:left-1/2 md:top-1/2 md:bottom-auto md:w-[min(42rem,calc(100vw-2rem))] md:rounded-2xl md:border"
          >
            <div
              className="mb-3 flex touch-none select-none justify-center md:hidden"
              aria-hidden="true"
            >
              <span className="h-1 w-9 rounded-full bg-[var(--border-strong)]" />
            </div>
            <Dialog.Title className="sr-only">{questionSheet?.title ?? "Question"}</Dialog.Title>
            {questionSheet?.content}
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>

      {/* Overflow sheet when Needs You exceeds 3 items (`docs/design.md` §4) */}
      <Dialog.Root open={overflowSheet.open} onOpenChange={overflowSheet.onOpenChange}>
        <Dialog.Portal>
          <Dialog.Backdrop
            ref={setOverflowBackdropRef}
            data-testid="dock-overflow-backdrop"
            onTouchStart={(event) => event.stopPropagation()}
            onTouchMove={(event) => event.stopPropagation()}
            className="dialog-sheet-backdrop fixed inset-0 z-40 touch-none overscroll-none bg-black/45"
          />
          <Dialog.Popup
            ref={setOverflowPopupRef}
            data-testid="dock-overflow-sheet"
            style={SHEET_SAFE_AREA_STYLE}
            {...overflowSwipe}
            className="dialog-sheet-panel dialog-sheet-panel--centered fixed inset-x-0 bottom-0 z-50 max-h-[85dvh] w-full max-w-full overflow-y-auto overflow-x-hidden overscroll-contain rounded-t-2xl border-t border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-4 shadow-xl md:left-1/2 md:top-1/2 md:bottom-auto md:w-[min(42rem,calc(100vw-2rem))] md:rounded-2xl md:border"
          >
            <div
              className="mb-2 flex touch-none select-none justify-center md:hidden"
              aria-hidden="true"
            >
              <span className="h-1 w-9 rounded-full bg-[var(--border-strong)]" />
            </div>
            <div className="mb-3 flex items-center justify-between gap-2">
              <Dialog.Title className="text-base font-semibold text-[var(--text-primary)]">
                Needs you ({overflowSheet.needsYouCount})
              </Dialog.Title>
              <div className="flex items-center gap-2">
                {overflowSheet.batchApproveCount > 0 ? (
                  <button
                    type="button"
                    disabled={overflowSheet.batchBusy}
                    onClick={overflowSheet.onBatchApprove}
                    className="touch-target state-transition rounded-xl bg-[var(--attention)] px-3 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-40"
                  >
                    {overflowSheet.batchBusy
                      ? "Approving…"
                      : `Approve all (${overflowSheet.batchApproveCount})`}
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
            <div className="flex flex-col gap-3">{overflowSheet.content}</div>
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>

      {/* Mobile bottom sheet for the active session's agent plan (`docs/design.md` §4) */}
      <Dialog.Root
        open={Boolean(planSheet?.open)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) planSheet?.onClose();
        }}
      >
        <Dialog.Portal>
          <Dialog.Backdrop
            ref={setPlanBackdropRef}
            data-testid="plan-sheet-backdrop"
            onTouchStart={(event) => event.stopPropagation()}
            onTouchMove={(event) => event.stopPropagation()}
            className="dialog-sheet-backdrop fixed inset-0 z-40 touch-none overscroll-none bg-black/45"
          />
          <Dialog.Popup
            ref={setPlanPopupRef}
            data-testid="plan-bottom-sheet"
            style={SHEET_SAFE_AREA_STYLE}
            {...planSwipe}
            className="dialog-sheet-panel fixed inset-x-0 bottom-0 z-50 max-h-[85dvh] w-full max-w-full overflow-y-auto overflow-x-hidden overscroll-contain rounded-t-2xl border-t border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-4 shadow-xl"
          >
            <div className="mb-2 flex touch-none select-none justify-center" aria-hidden="true">
              <span className="h-1 w-9 rounded-full bg-[var(--border-strong)]" />
            </div>
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <Dialog.Title className="truncate text-base font-semibold text-[var(--text-primary)]">
                  {planSheet?.title ?? "Plan"}
                </Dialog.Title>
                {planSheet?.progressLabel ? (
                  <p className="text-xs font-medium tabular-nums text-[var(--text-muted)]">
                    {planSheet.progressLabel}
                  </p>
                ) : null}
              </div>
              <Dialog.Close
                aria-label="Close plan"
                className="touch-target state-transition flex shrink-0 items-center justify-center rounded-xl text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)]"
              >
                <CloseIcon />
              </Dialog.Close>
            </div>
            {planSheet?.content}
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}
