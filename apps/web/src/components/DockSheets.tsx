import { Dialog } from "@base-ui/react/dialog";
import type { ReactNode } from "react";
import { CloseIcon } from "./Icons";

const SHEET_SAFE_AREA_STYLE = { paddingBottom: "max(1rem, env(safe-area-inset-bottom))" } as const;

export interface DockSheetsProps {
  approvalSheet: {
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
}

/** Mobile bottom sheets, lazily loaded so `@base-ui/react/dialog` stays out of initial JS. */
export default function DockSheets({ approvalSheet, overflowSheet }: DockSheetsProps) {
  return (
    <>
      {/* Mobile bottom sheet for an approval card (`docs/design.md` §4) */}
      <Dialog.Root
        open={approvalSheet.open}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) approvalSheet.onClose();
        }}
      >
        <Dialog.Portal>
          <Dialog.Backdrop className="fixed inset-0 z-40 bg-black/45 state-transition" />
          <Dialog.Popup
            data-testid="approval-bottom-sheet"
            style={SHEET_SAFE_AREA_STYLE}
            className="fixed inset-x-0 bottom-0 z-50 max-h-[85dvh] overflow-y-auto rounded-t-2xl border-t border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-4 shadow-xl"
          >
            <Dialog.Title className="sr-only">{approvalSheet.title}</Dialog.Title>
            {approvalSheet.content}
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>

      {/* Overflow sheet when Needs You exceeds 3 items (`docs/design.md` §4) */}
      <Dialog.Root open={overflowSheet.open} onOpenChange={overflowSheet.onOpenChange}>
        <Dialog.Portal>
          <Dialog.Backdrop className="fixed inset-0 z-40 bg-black/45 state-transition" />
          <Dialog.Popup
            data-testid="dock-overflow-sheet"
            style={SHEET_SAFE_AREA_STYLE}
            className="fixed inset-x-0 bottom-0 z-50 max-h-[85dvh] overflow-y-auto rounded-t-2xl border-t border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-4 shadow-xl md:left-1/2 md:top-1/2 md:bottom-auto md:w-[min(42rem,calc(100vw-2rem))] md:-translate-x-1/2 md:-translate-y-1/2 md:rounded-2xl md:border"
          >
            <div className="mb-3 flex items-center justify-between gap-2">
              <Dialog.Title className="text-[var(--text-base)] font-semibold text-[var(--text-primary)]">
                Needs you ({overflowSheet.needsYouCount})
              </Dialog.Title>
              <div className="flex items-center gap-2">
                {overflowSheet.batchApproveCount > 0 ? (
                  <button
                    type="button"
                    disabled={overflowSheet.batchBusy}
                    onClick={overflowSheet.onBatchApprove}
                    className="touch-target state-transition rounded-xl bg-[var(--attention)] px-3 text-[var(--text-xs)] font-semibold text-white hover:opacity-90 disabled:opacity-40"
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
    </>
  );
}
