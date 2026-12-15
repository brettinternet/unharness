import { Dialog } from "@base-ui/react/dialog";
import type { BackendState } from "../state/store";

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
          <Dialog.Title className="text-[var(--text-lg)] font-semibold leading-[var(--leading-ui)]">
            Replace active credential?
          </Dialog.Title>
          <Dialog.Description className="mt-2 text-[var(--text-sm)] text-[var(--text-secondary)]">
            This device is already paired with {displayName}.
          </Dialog.Description>
          {error ? (
            <p role="alert" className="mt-3 text-[var(--text-sm)] text-[var(--attention)]">
              {error}
            </p>
          ) : null}
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={onCancel}
              className="touch-target state-transition rounded-xl border border-[var(--border-strong)] bg-[var(--surface-elevated)] px-4 text-[var(--text-sm)] font-medium text-[var(--text-primary)] hover:bg-[var(--surface-subtle)] disabled:opacity-50"
            >
              Keep current
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={onConfirm}
              className="touch-target state-transition rounded-xl bg-[var(--attention)] px-4 text-[var(--text-sm)] font-medium text-white hover:opacity-90 disabled:opacity-50"
            >
              {busy ? "Replacing…" : "Replace"}
            </button>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export interface DeviceDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  backend: BackendState;
  unpairBusy: boolean;
  unpairError: string | null;
  onUnpair: () => void;
}

export function DeviceDialog({
  open,
  onOpenChange,
  backend,
  unpairBusy,
  unpairError,
  onUnpair,
}: DeviceDialogProps) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-black/45 state-transition" />
        <Dialog.Popup className="fixed left-1/2 top-1/2 z-50 w-[min(24rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-5 text-[var(--text-primary)] shadow-lg">
          <div className="flex items-center justify-between gap-2">
            <Dialog.Title className="text-[var(--text-lg)] font-semibold leading-[var(--leading-ui)]">
              {backend.displayName}
            </Dialog.Title>
            <Dialog.Close
              aria-label="Close"
              className="touch-target state-transition flex items-center justify-center rounded-xl text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)]"
            >
              ×
            </Dialog.Close>
          </div>

          <dl className="mt-4 space-y-2 text-[var(--text-sm)]">
            <div className="flex items-center justify-between gap-4 border-b border-[var(--border-subtle)] pb-2">
              <dt className="text-[var(--text-muted)]">Backend</dt>
              <dd className="truncate font-mono text-[var(--text-xs)]">{backend.backendId}</dd>
            </div>
            {backend.deviceId ? (
              <div className="flex items-center justify-between gap-4 border-b border-[var(--border-subtle)] pb-2">
                <dt className="text-[var(--text-muted)]">Device</dt>
                <dd className="truncate font-mono text-[var(--text-xs)]">{backend.deviceId}</dd>
              </div>
            ) : null}
            <div className="flex items-center justify-between gap-4 pb-1">
              <dt className="text-[var(--text-muted)]">Scopes</dt>
              <dd className="font-mono text-[var(--text-xs)]">{backend.scopes.join(", ")}</dd>
            </div>
          </dl>

          {unpairError ? (
            <p role="alert" className="mt-3 text-[var(--text-sm)] text-[var(--attention)]">
              {unpairError}
            </p>
          ) : null}

          <div className="mt-5 flex justify-end">
            <button
              type="button"
              disabled={unpairBusy}
              onClick={onUnpair}
              className="touch-target state-transition rounded-xl border border-[var(--attention-border)] bg-[var(--attention-subtle)] px-4 text-[var(--text-sm)] font-medium text-[var(--attention-fg)] hover:opacity-90 disabled:opacity-50"
            >
              {unpairBusy ? "Unpairing…" : "Unpair device"}
            </button>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
