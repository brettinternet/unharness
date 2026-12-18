import type {
  CreateSessionCapability,
  CreateSessionRequest,
  SessionOptionValue,
} from "@unharness/protocol";
import { generateUuidV7 } from "@unharness/protocol";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { useFocusTrap } from "../lib/a11y";
import { useEnterTransition } from "../lib/motion";
import { CloseIcon } from "./Icons";

export interface NewSessionBackendOption {
  readonly backendId: string;
  readonly displayName: string;
  readonly spec: CreateSessionCapability;
  readonly disabled?: boolean;
}

export interface NewSessionSheetProps {
  open: boolean;
  visualState?: "open" | "closed";
  backends: readonly NewSessionBackendOption[];
  initialBackendId?: string;
  disabled?: boolean;
  busy?: boolean;
  error?: string | null;
  onSubmit: (request: CreateSessionRequest, backendId: string) => void | Promise<void>;
  onClose: () => void;
}

function buildInitialOptions(spec: CreateSessionCapability): Record<string, SessionOptionValue> {
  const initial: Record<string, SessionOptionValue> = {};
  for (const opt of spec.options ?? []) {
    initial[opt.id] = opt.value;
  }
  return initial;
}

export function NewSessionSheet({
  open,
  visualState,
  backends,
  initialBackendId,
  disabled = false,
  busy = false,
  error = null,
  onSubmit,
  onClose,
}: NewSessionSheetProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);

  const resolveInitialBackend = () =>
    backends.find((b) => b.backendId === initialBackendId) ??
    backends.find((b) => !b.disabled) ??
    backends[0];

  const [selectedBackendId, setSelectedBackendId] = useState<string>(
    () => resolveInitialBackend()?.backendId ?? "",
  );
  const selectedBackend =
    backends.find((b) => b.backendId === selectedBackendId) ?? resolveInitialBackend();
  const spec = selectedBackend?.spec ?? {};
  const agents = spec.agents ?? [];
  const contexts = spec.contexts ?? [];
  const options = spec.options ?? [];

  const [agentId, setAgentId] = useState<string>(() => agents[0]?.id ?? "");
  const [contextId, setContextId] = useState<string>(() => contexts[0]?.id ?? "");
  const [title, setTitle] = useState("");
  const [initialMessage, setInitialMessage] = useState("");
  const [optionValues, setOptionValues] = useState<Record<string, SessionOptionValue>>(() =>
    buildInitialOptions(spec),
  );

  useFocusTrap(dialogRef, {
    active: open,
    initialFocus: "first",
  });

  const wasOpenRef = useRef(false);

  useEffect(() => {
    const justOpened = open && !wasOpenRef.current;
    wasOpenRef.current = open;
    if (!justOpened) return;
    const nextBackend =
      backends.find((b) => b.backendId === initialBackendId) ??
      backends.find((b) => !b.disabled) ??
      backends[0];
    const nextSpec = nextBackend?.spec ?? {};
    setSelectedBackendId(nextBackend?.backendId ?? "");
    setAgentId(nextSpec.agents?.[0]?.id ?? "");
    setContextId(nextSpec.contexts?.[0]?.id ?? "");
    setTitle("");
    setInitialMessage("");
    setOptionValues(buildInitialOptions(nextSpec));
  }, [open, initialBackendId, backends]);

  const handleBackendChange = (nextBackendId: string) => {
    setSelectedBackendId(nextBackendId);
    const nextSpec = backends.find((b) => b.backendId === nextBackendId)?.spec ?? {};
    setAgentId(nextSpec.agents?.[0]?.id ?? "");
    setContextId(nextSpec.contexts?.[0]?.id ?? "");
    setOptionValues(buildInitialOptions(nextSpec));
  };

  const targetVisualState = visualState ?? (open ? "open" : "closed");
  const effectiveVisualState = useEnterTransition(targetVisualState);

  if (visualState === undefined && !open) return null;

  const effectiveDisabled = disabled || selectedBackend?.disabled === true || !selectedBackend;

  const submitForm = () => {
    if (effectiveDisabled || busy || !selectedBackend) return;
    const req: CreateSessionRequest = {
      idempotency_key: generateUuidV7(),
    };
    if (agents.length > 0 && agentId) {
      req.agent_id = agentId;
    }
    if (contexts.length > 0 && contextId) {
      req.context_id = contextId;
    }
    if (spec.allow_title && title.trim().length > 0) {
      req.title = title.trim();
    }
    if (spec.allow_initial_message && initialMessage.trim().length > 0) {
      req.initial_message = initialMessage.trim();
    }
    if (options.length > 0) {
      req.options = { ...optionValues };
    }
    void onSubmit(req, selectedBackend.backendId);
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    submitForm();
  };

  return (
    <div
      data-testid="new-session-sheet"
      data-state={effectiveVisualState}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-hidden={!open || undefined}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}
      className={`fixed inset-0 z-50 flex items-end justify-center overflow-x-hidden sm:items-center sm:p-4${
        open ? "" : " pointer-events-none"
      }`}
    >
      <button
        type="button"
        data-no-touch-press="true"
        data-state={effectiveVisualState}
        aria-label="Close new session"
        onClick={onClose}
        className="sheet-backdrop fixed inset-0 bg-black/40"
      />
      <div
        ref={dialogRef}
        tabIndex={-1}
        data-state={effectiveVisualState}
        className="responsive-sheet-panel relative z-10 flex max-h-[85dvh] w-full max-w-full flex-col overflow-hidden overflow-x-hidden rounded-t-2xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] shadow-2xl outline-none sm:max-w-md sm:rounded-2xl"
        style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
      >
        <div className="flex h-12 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-4">
          <h2 id={titleId} className="text-sm font-semibold text-[var(--text-primary)]">
            New session
          </h2>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="touch-target state-transition -mr-2 flex items-center justify-center rounded-xl text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
          >
            <CloseIcon size={18} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          <div className="flex flex-col gap-4 p-4">
            {backends.length > 1 ? (
              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="new-session-backend"
                  className="text-xs font-medium text-[var(--text-secondary)]"
                >
                  Backend
                </label>
                <select
                  id="new-session-backend"
                  data-testid="new-session-backend"
                  value={selectedBackend?.backendId ?? ""}
                  onChange={(event) => handleBackendChange(event.target.value)}
                  disabled={busy}
                  className="touch-target w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 text-base text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                >
                  {backends.map((b) => (
                    <option key={b.backendId} value={b.backendId} disabled={b.disabled}>
                      {b.displayName}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}

            {agents.length > 0 ? (
              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="new-session-agent"
                  className="text-xs font-medium text-[var(--text-secondary)]"
                >
                  Agent
                </label>
                <select
                  id="new-session-agent"
                  data-testid="new-session-agent"
                  value={agentId}
                  onChange={(event) => setAgentId(event.target.value)}
                  disabled={busy}
                  className="touch-target w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 text-base text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                >
                  {agents.map((agent) => (
                    <option key={agent.id} value={agent.id}>
                      {agent.label}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}

            {contexts.length > 0 ? (
              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="new-session-context"
                  className="text-xs font-medium text-[var(--text-secondary)]"
                >
                  Context
                </label>
                <select
                  id="new-session-context"
                  data-testid="new-session-context"
                  value={contextId}
                  onChange={(event) => setContextId(event.target.value)}
                  disabled={busy}
                  className="touch-target w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 text-base text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                >
                  {contexts.map((ctx) => (
                    <option key={ctx.id} value={ctx.id}>
                      {ctx.label}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}

            {spec.allow_title ? (
              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="new-session-title"
                  className="text-xs font-medium text-[var(--text-secondary)]"
                >
                  Title
                </label>
                <input
                  id="new-session-title"
                  data-testid="new-session-title"
                  type="text"
                  maxLength={200}
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  disabled={busy}
                  placeholder="Optional"
                  className="touch-target w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 text-base text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent)]"
                />
              </div>
            ) : null}

            {options.map((opt) =>
              opt.type === "select" ? (
                <div key={opt.id} className="flex flex-col gap-1.5">
                  <label
                    htmlFor={`new-session-opt-${opt.id}`}
                    className="text-xs font-medium text-[var(--text-secondary)]"
                  >
                    {opt.label}
                  </label>
                  <select
                    id={`new-session-opt-${opt.id}`}
                    data-testid={`new-session-option-${opt.id}`}
                    value={String(optionValues[opt.id] ?? opt.value)}
                    onChange={(event) =>
                      setOptionValues((prev) => ({ ...prev, [opt.id]: event.target.value }))
                    }
                    disabled={busy}
                    className="touch-target w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 text-base text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                  >
                    {opt.choices.map((choice) => (
                      <option key={choice.value} value={choice.value}>
                        {choice.label}
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <label
                  key={opt.id}
                  htmlFor={`new-session-opt-${opt.id}`}
                  className="touch-target flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 text-sm text-[var(--text-primary)]"
                >
                  <span>{opt.label}</span>
                  <input
                    id={`new-session-opt-${opt.id}`}
                    data-testid={`new-session-option-${opt.id}`}
                    type="checkbox"
                    checked={Boolean(optionValues[opt.id] ?? opt.value)}
                    onChange={(event) =>
                      setOptionValues((prev) => ({ ...prev, [opt.id]: event.target.checked }))
                    }
                    disabled={busy}
                    className="h-4 w-4 accent-[var(--accent)]"
                  />
                </label>
              ),
            )}

            {spec.allow_initial_message ? (
              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="new-session-message"
                  className="text-xs font-medium text-[var(--text-secondary)]"
                >
                  Message
                </label>
                <textarea
                  id="new-session-message"
                  data-testid="new-session-message"
                  rows={3}
                  value={initialMessage}
                  onChange={(event) => setInitialMessage(event.target.value)}
                  onKeyDown={(event) => {
                    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                      event.preventDefault();
                      submitForm();
                    }
                  }}
                  disabled={busy}
                  placeholder="Optional"
                  className="w-full resize-none rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 py-2.5 text-base text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent)]"
                />
              </div>
            ) : null}

            {error ? (
              <div
                role="alert"
                data-testid="new-session-error"
                className="rounded-xl border border-[var(--attention-border)] bg-[var(--attention-subtle)] px-3 py-2 text-xs text-[var(--attention-fg)]"
              >
                {error}
              </div>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--border-subtle)] px-4 py-3">
            <button
              type="button"
              onClick={onClose}
              className="touch-target state-transition rounded-xl px-4 text-sm font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
            >
              Cancel
            </button>
            <button
              type="submit"
              data-testid="new-session-submit"
              disabled={effectiveDisabled || busy}
              className="touch-target state-transition rounded-xl bg-[var(--accent)] px-4 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-40"
            >
              {busy ? "Creating…" : "Create"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
