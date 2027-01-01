import { useState } from "react";
import { keepPairingInput, keptPairingInput, SECONDARY_SLOT } from "../lib/pairing-boot";
import type { BackendState } from "../state/store";
import { CONNECTION_LABEL } from "./SessionSwitcher";

export interface SecondaryBackendsSectionProps {
  secondaryBackends: readonly BackendState[];
  onAddSecondaryBackend: (rawInput: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  onRemoveSecondaryBackend: (
    backendId: string,
  ) => Promise<{ ok: true } | { ok: false; error: string }>;
  onRetrySecondaryBackend: (backendId: string) => void;
}

const rowButton =
  "touch-target state-transition rounded-xl border border-[var(--border-strong)] bg-[var(--surface-elevated)] px-3 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--surface-subtle)] disabled:opacity-50";

export function SecondaryBackendsSection({
  secondaryBackends,
  onAddSecondaryBackend,
  onRemoveSecondaryBackend,
  onRetrySecondaryBackend,
}: SecondaryBackendsSectionProps) {
  const [linkInput, setLinkInput] = useState(() => keptPairingInput(SECONDARY_SLOT) ?? "");
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);

  const handleSubmit = async () => {
    if (adding) return;
    setAdding(true);
    setAddError(null);
    try {
      const result = await onAddSecondaryBackend(linkInput);
      if (result.ok) {
        setLinkInput("");
      } else {
        setAddError(result.error);
      }
    } finally {
      setAdding(false);
    }
  };

  const handleRemove = async (backendId: string) => {
    if (removingId !== null) return;
    setRemovingId(backendId);
    setRemoveError(null);
    try {
      const result = await onRemoveSecondaryBackend(backendId);
      if (!result.ok) {
        setRemoveError(result.error);
      }
    } finally {
      setRemovingId(null);
    }
  };

  return (
    <div
      data-testid="secondary-backends-section"
      className="divide-y divide-[var(--border-subtle)]"
    >
      {secondaryBackends.map((secondary) => {
        const isRemoving = removingId === secondary.backendId;
        return (
          <div
            key={secondary.backendId}
            data-testid="secondary-backend-row"
            data-backend-id={secondary.backendId}
            className="flex min-h-12 items-center justify-between gap-3 px-4 py-2.5 text-sm"
          >
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="truncate font-medium text-[var(--text-primary)]">
                  {secondary.displayName}
                </span>
                <span
                  data-testid="secondary-backend-status"
                  className="shrink-0 text-xs text-[var(--text-muted)]"
                >
                  {CONNECTION_LABEL[secondary.connectionState]}
                </span>
              </div>
              <div className="truncate font-mono text-xs text-[var(--text-muted)]">
                {secondary.origin}
                {secondary.version ? ` · ${secondary.version}` : ""}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {secondary.connectionState === "unreachable" ? (
                <button
                  type="button"
                  data-testid="secondary-backend-retry"
                  onClick={() => onRetrySecondaryBackend(secondary.backendId)}
                  className={rowButton}
                >
                  Retry
                </button>
              ) : null}
              <button
                type="button"
                data-testid="secondary-backend-remove"
                disabled={removingId !== null}
                onClick={() => {
                  void handleRemove(secondary.backendId);
                }}
                className="touch-target state-transition rounded-xl border border-[var(--attention-border)] bg-[var(--surface-elevated)] px-3 text-xs font-medium text-[var(--attention)] hover:bg-[var(--attention-subtle)] disabled:opacity-50"
              >
                {isRemoving ? "Removing…" : "Remove"}
              </button>
            </div>
          </div>
        );
      })}

      {removeError ? (
        <p
          role="alert"
          data-testid="secondary-backend-remove-error"
          className="px-4 py-2 text-xs text-[var(--attention)]"
        >
          {removeError}
        </p>
      ) : null}

      <form
        data-testid="add-secondary-backend-form"
        onSubmit={(event) => {
          event.preventDefault();
          void handleSubmit();
        }}
        className="flex flex-col gap-2 px-4 py-3"
      >
        <div className="flex items-center gap-2">
          <input
            type="url"
            data-testid="secondary-backend-link-input"
            aria-label="Secondary backend pairing link"
            placeholder="https://backend.example.test/#pair=…"
            value={linkInput}
            disabled={adding}
            onChange={(event) => {
              setLinkInput(event.target.value);
              if (!event.target.value) keepPairingInput(null, SECONDARY_SLOT);
              if (addError) setAddError(null);
            }}
            className="min-h-10 min-w-0 flex-1 rounded-xl border border-[var(--border-strong)] bg-[var(--surface-elevated)] px-3 text-base text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent)]"
          />
          <button
            type="submit"
            data-testid="add-secondary-backend-submit"
            disabled={adding || linkInput.trim().length === 0}
            className="touch-target state-transition shrink-0 rounded-xl bg-[var(--accent)] px-3.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-40"
          >
            {adding ? "Adding…" : "Add backend"}
          </button>
        </div>
        {addError ? (
          <p
            role="alert"
            data-testid="add-secondary-backend-error"
            className="text-xs text-[var(--attention)]"
          >
            {addError}
          </p>
        ) : null}
      </form>
    </div>
  );
}
