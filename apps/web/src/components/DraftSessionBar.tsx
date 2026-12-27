import type {
  AgentIdentity,
  CreateSessionCapability,
  SessionContextOption,
} from "@unharness/protocol";
import {
  buildDraftSessionSetup,
  DEFAULT_LOCAL_DRAFT_TITLE,
  type LocalDraftSession,
  resolveContextOptionEntries,
} from "../lib/draft-sessions";
import { savePersistedBackend, savePersistedDraft } from "../lib/storage";
import { toPersistedBackendRecord, useAppStore } from "../state/store";
import { ChevronDownIcon } from "./Icons";

export interface DraftSessionBackendOption {
  readonly backendId: string;
  readonly displayName: string;
  readonly spec: CreateSessionCapability;
  readonly disabled?: boolean;
}

export interface DraftSessionSetup {
  readonly backends: readonly DraftSessionBackendOption[];
  readonly selectedBackendId: string;
  readonly draft: LocalDraftSession;
  readonly agents: readonly AgentIdentity[];
  readonly contexts: readonly SessionContextOption[];
}

function DraftSelect({
  testId,
  label,
  value,
  onChange,
  options,
}: {
  testId: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: readonly {
    readonly value: string;
    readonly label: string;
    readonly disabled?: boolean;
  }[];
}) {
  const selectedLabel = options.find((opt) => opt.value === value)?.label ?? value;
  return (
    <div className="state-transition relative inline-flex min-h-11 max-w-full items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-elevated)] px-3 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)] focus-within:border-[var(--accent)] focus-within:text-[var(--text-primary)] sm:pointer-fine:min-h-8">
      <span className="truncate">{selectedLabel}</span>
      <ChevronDownIcon size={12} className="shrink-0 opacity-60" />
      <select
        data-testid={testId}
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="absolute inset-0 h-full w-full cursor-pointer appearance-none rounded-full text-base opacity-0 outline-none"
      >
        {options.map((opt) => (
          <option key={opt.value} value={opt.value} disabled={opt.disabled}>
            {opt.label}
          </option>
        ))}
      </select>
    </div>
  );
}

export function DraftSessionBar({ setup }: { setup: DraftSessionSetup }) {
  const showBackend = setup.backends.length > 1;
  const showAgent = setup.agents.length > 1;
  const showContext = setup.contexts.length > 1;

  if (!showBackend && !showAgent && !showContext) return null;

  const selectedAgentId = setup.draft.createRequest.agent_id ?? setup.agents[0]?.id ?? "";
  const selectedContextId = setup.draft.createRequest.context_id ?? setup.contexts[0]?.id ?? "";

  const handleChangeBackend = (nextBackendId: string) => {
    if (nextBackendId === setup.selectedBackendId) return;
    const nextEntry = setup.backends.find((c) => c.backendId === nextBackendId);
    if (!nextEntry || nextEntry.disabled) return;
    const built = buildDraftSessionSetup(nextEntry.spec);
    const customTitle = setup.draft.createRequest.title;
    const nextDraft: LocalDraftSession = {
      ...setup.draft,
      title: customTitle ?? DEFAULT_LOCAL_DRAFT_TITLE,
      createRequest: {
        ...built.createRequest,
        ...(customTitle ? { title: customTitle } : {}),
      },
      agent: built.agent,
      context: built.context && built.context.length > 0 ? built.context : undefined,
    };
    const store = useAppStore.getState();
    const sourceBackend = store.backends[setup.selectedBackendId];
    const movedText = sourceBackend?.composerDrafts[setup.draft.id];
    const movedAttachments = sourceBackend?.composerAttachments[setup.draft.id];
    store.removeLocalDraftSession(setup.selectedBackendId, setup.draft.id, {
      revokePreviews: false,
    });
    store.addLocalDraftSession(nextBackendId, nextDraft);
    if (movedText && movedText.length > 0) {
      store.setComposerDraft(nextBackendId, setup.draft.id, movedText);
      void savePersistedDraft(nextBackendId, setup.draft.id, movedText);
    }
    if (movedAttachments && movedAttachments.length > 0) {
      store.addComposerAttachments(nextBackendId, setup.draft.id, movedAttachments);
    }
    if (built.options.length > 0) {
      store.setSessionOptions(nextBackendId, setup.draft.id, built.options, false);
    }
    store.setActiveBackend(nextBackendId, setup.draft.id);
    const updatedTarget = useAppStore.getState().backends[nextBackendId];
    if (updatedTarget) {
      void savePersistedBackend(toPersistedBackendRecord(updatedTarget));
    }
    const updatedSource = useAppStore.getState().backends[setup.selectedBackendId];
    if (updatedSource) {
      void savePersistedBackend(toPersistedBackendRecord(updatedSource));
    }
    useAppStore.getState().announce(`Switched new session backend to ${nextEntry.displayName}`);
  };

  const handleChangeAgent = (nextAgentId: string) => {
    const matched = setup.agents.find((a) => a.id === nextAgentId);
    if (!matched) return;
    useAppStore
      .getState()
      .updateLocalDraftSession(setup.selectedBackendId, setup.draft.id, (current) => ({
        ...current,
        agent: { id: matched.id, label: matched.label },
        createRequest: {
          ...current.createRequest,
          agent_id: matched.id,
        },
      }));
  };

  const handleChangeContext = (nextContextId: string) => {
    const matched = setup.contexts.find((c) => c.id === nextContextId);
    if (!matched) return;
    const entries = resolveContextOptionEntries(matched);
    useAppStore
      .getState()
      .updateLocalDraftSession(setup.selectedBackendId, setup.draft.id, (current) => ({
        ...current,
        context: entries && entries.length > 0 ? entries : undefined,
        createRequest: {
          ...current.createRequest,
          context_id: matched.id,
        },
      }));
  };

  return (
    <div data-testid="draft-session-bar" className="mb-2 flex flex-wrap items-center gap-1.5 px-1">
      {showBackend ? (
        <DraftSelect
          testId="draft-session-backend"
          label="Backend"
          value={setup.selectedBackendId}
          onChange={handleChangeBackend}
          options={setup.backends.map((b) => ({
            value: b.backendId,
            label: b.displayName,
            disabled: b.disabled,
          }))}
        />
      ) : null}

      {showAgent ? (
        <DraftSelect
          testId="draft-session-agent"
          label="Agent"
          value={selectedAgentId}
          onChange={handleChangeAgent}
          options={setup.agents.map((agent) => ({
            value: agent.id,
            label: agent.label,
          }))}
        />
      ) : null}

      {showContext ? (
        <DraftSelect
          testId="draft-session-context"
          label="Context"
          value={selectedContextId}
          onChange={handleChangeContext}
          options={setup.contexts.map((ctx) => ({
            value: ctx.id,
            label: ctx.label,
          }))}
        />
      ) : null}
    </div>
  );
}
