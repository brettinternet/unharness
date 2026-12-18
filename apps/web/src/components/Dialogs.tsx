import { Dialog } from "@base-ui/react/dialog";

export interface ReplaceCredentialDialogProps {
  open: boolean;
  displayName: string;
  busy: boolean;
  error: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ReplaceCredentialDialog({
  open,
  displayName,
  busy,
  error,
  onConfirm,
  onCancel,
}: ReplaceCredentialDialogProps) {
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !busy) {
          onCancel();
        }
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-black/45 state-transition" />
        <Dialog.Popup className="fixed left-1/2 top-1/2 z-50 w-[min(24rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-5 text-[var(--text-primary)] shadow-lg">
          <Dialog.Title className="text-lg font-semibold leading-[var(--leading-ui)]">
            Replace active credential?
          </Dialog.Title>
          <Dialog.Description className="mt-2 text-sm text-[var(--text-secondary)]">
            This device is already paired with {displayName}.
          </Dialog.Description>
          {error ? (
            <p role="alert" className="mt-3 text-sm text-[var(--attention)]">
              {error}
            </p>
          ) : null}
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={onCancel}
              className="touch-target state-transition rounded-xl border border-[var(--border-strong)] bg-[var(--surface-elevated)] px-4 text-sm font-medium text-[var(--text-primary)] hover:bg-[var(--surface-subtle)] disabled:opacity-50"
            >
              Keep current
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={onConfirm}
              className="touch-target state-transition rounded-xl bg-[var(--attention)] px-4 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50"
            >
              {busy ? "Replacing…" : "Replace"}
            </button>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export interface DeleteSessionDialogProps {
  open: boolean;
  title: string;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function DeleteSessionDialog({
  open,
  title,
  busy,
  onConfirm,
  onCancel,
}: DeleteSessionDialogProps) {
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !busy) {
          onCancel();
        }
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-black/45 state-transition" />
        <Dialog.Popup
          data-testid="delete-session-dialog"
          className="fixed left-1/2 top-1/2 z-50 w-[min(24rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-5 text-[var(--text-primary)] shadow-2xl"
        >
          <Dialog.Title className="text-base font-semibold leading-[var(--leading-ui)]">
            Delete “{title}”?
          </Dialog.Title>
          <Dialog.Description className="mt-2 text-sm text-[var(--text-secondary)]">
            This permanently removes the session and its history.
          </Dialog.Description>
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <button
              type="button"
              data-testid="delete-session-cancel"
              disabled={busy}
              onClick={onCancel}
              className="touch-target state-transition rounded-xl border border-[var(--border-subtle)] px-4 text-sm font-medium text-[var(--text-primary)] hover:bg-[var(--surface-subtle)] disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              data-testid="delete-session-confirm"
              disabled={busy}
              onClick={onConfirm}
              className="touch-target state-transition rounded-xl bg-[var(--danger)] px-4 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-50"
            >
              {busy ? "Deleting…" : "Delete"}
            </button>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
