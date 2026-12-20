import {
  type CreateSessionCapability,
  type CreateSessionRequest,
  generateUuidV7,
  type HandoffArtifact,
  parseHandoffArtifact,
} from "@unharness/protocol";
import { memo, type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { decodeArtifactText, fetchArtifactBody } from "../lib/artifacts";
import { type AppRoute, navigateAppRoute } from "../lib/router";
import { resolveCreateSessionSpec } from "../lib/session-capabilities";
import { savePersistedBackend } from "../lib/storage";
import type { ArtifactRef } from "../lib/timeline";
import { type BackendState, toPersistedBackendRecord, useAppStore } from "../state/store";
import { ArtifactChip } from "./ArtifactChip";
import { ExpandIcon } from "./Icons";
import type { OpenArtifactFn } from "./InlineArtifactPreview";
import { JsonArtifactView } from "./JsonArtifactView";

export interface HandoffTargetBackend {
  readonly backendId: string;
  readonly displayName: string;
  readonly spec: CreateSessionCapability;
  readonly disabled?: boolean;
}

export interface HandoffContinueSelection {
  readonly backendId: string;
  readonly handoff: HandoffArtifact;
  readonly agentId?: string;
  readonly contextId?: string;
}

/**
 * Project a parsed handoff artifact to the exact known fields rendered on the card
 * so unknown or unrendered fields never ride across a backend boundary on Continue.
 */
export function sanitizeHandoffPayload(handoff: HandoffArtifact): HandoffArtifact {
  const git =
    handoff.git && (handoff.git.repo || handoff.git.branch || handoff.git.base_sha)
      ? {
          ...(handoff.git.repo ? { repo: handoff.git.repo } : {}),
          ...(handoff.git.branch ? { branch: handoff.git.branch } : {}),
          ...(handoff.git.base_sha ? { base_sha: handoff.git.base_sha } : {}),
        }
      : undefined;

  return {
    version: handoff.version,
    source_backend_id: handoff.source_backend_id,
    source_session_id: handoff.source_session_id,
    title: handoff.title,
    goal: handoff.goal,
    summary: handoff.summary.trim().length > 0 ? handoff.summary : "",
    constraints: [...handoff.constraints],
    files: handoff.files.map((file) => ({
      path: file.path,
      ...(file.note ? { note: file.note } : {}),
    })),
    anchors: handoff.anchors.map((anchor) => ({
      entry_id: anchor.entry_id,
      ...(anchor.preview ? { preview: anchor.preview } : {}),
    })),
    ...(git ? { git } : {}),
    open_questions: [...handoff.open_questions],
  };
}

/**
 * Build the exact `POST /sessions` request body for a handoff Continue action.
 */
export function buildHandoffCreateSessionRequest(
  selection: HandoffContinueSelection,
  allowTitle: boolean,
): CreateSessionRequest {
  const sanitized = sanitizeHandoffPayload(selection.handoff);
  const request: CreateSessionRequest = {
    idempotency_key: generateUuidV7(),
    handoff: sanitized,
  };
  if (allowTitle) {
    request.title = sanitized.title;
  }
  if (selection.agentId) {
    request.agent_id = selection.agentId;
  }
  if (selection.contextId) {
    request.context_id = selection.contextId;
  }
  return request;
}

export interface HandoffArtifactViewProps {
  handoff: HandoffArtifact;
  targets: readonly HandoffTargetBackend[];
  onContinue: (selection: HandoffContinueSelection) => void | Promise<void>;
  headerAccessory?: ReactNode;
}

/**
 * Resolve all paired backends that advertise `capabilities.create_session.handoff: true`
 * and hold `send` scope.
 */
export function resolveHandoffTargets(
  backends: Readonly<Record<string, BackendState>>,
): HandoffTargetBackend[] {
  const result: HandoffTargetBackend[] = [];
  for (const backend of Object.values(backends)) {
    if (!backend.scopes.includes("send")) continue;
    const resolved = resolveCreateSessionSpec(backend.capabilities.create_session);
    if (resolved.spec?.handoff !== true) continue;
    result.push({
      backendId: backend.backendId,
      displayName: backend.displayName,
      spec: resolved.spec,
      disabled: backend.connectionState === "unreachable",
    });
  }
  return result;
}

function defaultContextIdForHandoff(
  spec: CreateSessionCapability,
  handoff: HandoffArtifact,
): string | undefined {
  const contexts = spec.contexts ?? [];
  if (contexts.length === 0) return undefined;
  const repo = handoff.git?.repo?.trim().toLowerCase();
  if (repo) {
    const matched = contexts.find((ctx) =>
      ctx.entries?.some((entry) => entry.kind === "repo" && entry.value.toLowerCase() === repo),
    );
    if (matched) return matched.id;
  }
  return contexts[0]?.id;
}

export const HandoffArtifactView = memo(function HandoffArtifactView({
  handoff,
  targets,
  onContinue,
  headerAccessory,
}: HandoffArtifactViewProps) {
  const payload = useMemo(() => sanitizeHandoffPayload(handoff), [handoff]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selectedContexts, setSelectedContexts] = useState<Record<string, string>>(() => {
    const initial: Record<string, string> = {};
    for (const target of targets) {
      const ctxId = defaultContextIdForHandoff(target.spec, payload);
      if (ctxId) initial[target.backendId] = ctxId;
    }
    return initial;
  });

  const enabledTargets = useMemo(() => targets.filter((t) => !t.disabled), [targets]);

  const handleSelectTarget = async (target: HandoffTargetBackend, agentId?: string) => {
    if (busyKey !== null || target.disabled) return;
    const key = `${target.backendId}:${agentId ?? ""}`;
    const contextId =
      selectedContexts[target.backendId] ?? defaultContextIdForHandoff(target.spec, payload);
    setBusyKey(key);
    setError(null);
    try {
      await onContinue({
        backendId: target.backendId,
        handoff: payload,
        ...(agentId ? { agentId } : {}),
        ...(contextId ? { contextId } : {}),
      });
      setPickerOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not continue handoff");
    } finally {
      setBusyKey(null);
    }
  };

  const gitParts: string[] = [];
  if (payload.git?.repo) gitParts.push(payload.git.repo);
  if (payload.git?.branch) gitParts.push(`@${payload.git.branch}`);
  if (payload.git?.base_sha) gitParts.push(payload.git.base_sha);

  return (
    <div
      data-handoff-card="true"
      className="flex min-w-0 flex-col divide-y divide-[var(--border-subtle)] rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)]"
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-2 px-4 py-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">{payload.title}</h3>
            <span className="shrink-0 rounded-md border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-1.5 py-0.5 text-xs font-medium text-[var(--text-secondary)]">
              Handoff
            </span>
          </div>
          <p
            data-testid="handoff-source-ids"
            className="mt-0.5 break-all font-mono text-xs text-[var(--text-muted)]"
          >
            {payload.source_backend_id} · {payload.source_session_id}
          </p>
        </div>
        {headerAccessory ? <div className="shrink-0">{headerAccessory}</div> : null}
      </div>

      {/* Full payload */}
      <div className="flex flex-col gap-3 px-4 py-3 text-sm text-[var(--text-primary)]">
        <div>
          <div className="text-xs font-medium text-[var(--text-secondary)]">Goal</div>
          <p className="mt-0.5 whitespace-pre-wrap break-words leading-[var(--leading-prose)]">
            {payload.goal}
          </p>
        </div>

        {payload.summary.length > 0 ? (
          <div>
            <div className="text-xs font-medium text-[var(--text-secondary)]">Summary</div>
            <p className="mt-0.5 whitespace-pre-wrap break-words leading-[var(--leading-prose)] text-[var(--text-secondary)]">
              {payload.summary}
            </p>
          </div>
        ) : null}

        {gitParts.length > 0 ? (
          <div>
            <div className="text-xs font-medium text-[var(--text-secondary)]">Git</div>
            <p className="mt-0.5 break-all font-mono text-xs text-[var(--text-primary)]">
              {gitParts.join(" · ")}
            </p>
          </div>
        ) : null}

        {payload.constraints.length > 0 ? (
          <div>
            <div className="text-xs font-medium text-[var(--text-secondary)]">Constraints</div>
            <ul className="mt-1 flex flex-col gap-1">
              {payload.constraints.map((item, idx) => (
                <li key={idx} className="flex gap-2 text-xs text-[var(--text-primary)]">
                  <span className="text-[var(--text-muted)]" aria-hidden="true">
                    •
                  </span>
                  <span className="min-w-0 break-words">{item}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {payload.files.length > 0 ? (
          <div>
            <div className="text-xs font-medium text-[var(--text-secondary)]">Files</div>
            <ul className="mt-1 flex flex-col gap-1">
              {payload.files.map((file, idx) => (
                <li key={idx} className="flex flex-wrap items-baseline gap-x-2 text-xs">
                  <code className="break-all rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 font-mono text-[var(--text-primary)]">
                    {file.path}
                  </code>
                  {file.note ? (
                    <span className="text-[var(--text-secondary)]">{file.note}</span>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {payload.anchors.length > 0 ? (
          <div>
            <div className="text-xs font-medium text-[var(--text-secondary)]">Anchors</div>
            <ul className="mt-1 flex flex-col gap-1">
              {payload.anchors.map((anchor, idx) => (
                <li key={idx} className="flex flex-wrap items-baseline gap-x-2 text-xs">
                  <span className="font-mono text-[var(--text-muted)]">
                    #{String(anchor.entry_id)}
                  </span>
                  {anchor.preview ? (
                    <span className="text-[var(--text-secondary)]">{anchor.preview}</span>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {payload.open_questions.length > 0 ? (
          <div>
            <div className="text-xs font-medium text-[var(--text-secondary)]">Open questions</div>
            <ul className="mt-1 flex flex-col gap-1">
              {payload.open_questions.map((question, idx) => (
                <li key={idx} className="flex gap-2 text-xs text-[var(--text-primary)]">
                  <span className="text-[var(--text-muted)]" aria-hidden="true">
                    ?
                  </span>
                  <span className="min-w-0 break-words">{question}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>

      {/* Continue in… footer */}
      <div className="flex flex-col gap-2.5 px-4 py-3">
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            data-testid="handoff-continue-button"
            aria-expanded={pickerOpen}
            disabled={busyKey !== null || enabledTargets.length === 0}
            onClick={() => {
              setError(null);
              setPickerOpen((prev) => !prev);
            }}
            className="touch-target state-transition inline-flex items-center justify-center rounded-xl bg-[var(--accent)] px-3.5 py-2 text-sm font-medium text-[var(--accent-contrast)] hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busyKey !== null ? "Starting…" : "Continue in…"}
          </button>
          {enabledTargets.length === 0 ? (
            <span className="text-xs text-[var(--text-muted)]">
              No connected backend supports handoff
            </span>
          ) : null}
        </div>

        {error ? (
          <p role="alert" className="text-xs text-[var(--status-error)]">
            {error}
          </p>
        ) : null}

        {pickerOpen && targets.length > 0 ? (
          <div
            data-testid="handoff-target-picker"
            className="flex flex-col gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-3"
          >
            {targets.map((target) => {
              const agents = target.spec.agents ?? [];
              const contexts = target.spec.contexts ?? [];
              const selectedContextId =
                selectedContexts[target.backendId] ??
                defaultContextIdForHandoff(target.spec, payload) ??
                "";

              return (
                <div key={target.backendId} className="flex flex-col gap-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-medium text-[var(--text-secondary)]">
                      {target.displayName}
                    </span>
                    {contexts.length > 1 ? (
                      <select
                        aria-label={`${target.displayName} context`}
                        data-testid={`handoff-context-select-${target.backendId}`}
                        value={selectedContextId}
                        disabled={target.disabled || busyKey !== null}
                        onChange={(event) => {
                          const nextVal = event.target.value;
                          setSelectedContexts((prev) => ({
                            ...prev,
                            [target.backendId]: nextVal,
                          }));
                        }}
                        className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-elevated)] px-2.5 py-1 text-base text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                      >
                        {contexts.map((ctx) => (
                          <option key={ctx.id} value={ctx.id}>
                            {ctx.label}
                          </option>
                        ))}
                      </select>
                    ) : null}
                  </div>

                  {agents.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {agents.map((agent) => {
                        const key = `${target.backendId}:${agent.id}`;
                        return (
                          <button
                            key={agent.id}
                            type="button"
                            data-testid="handoff-target-option"
                            data-backend-id={target.backendId}
                            data-agent-id={agent.id}
                            disabled={target.disabled || busyKey !== null}
                            onClick={() => void handleSelectTarget(target, agent.id)}
                            className="touch-target state-transition rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] px-3 py-1.5 text-sm font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--surface-subtle)] disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            {busyKey === key ? `Starting ${agent.label}…` : agent.label}
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    <div>
                      <button
                        type="button"
                        data-testid="handoff-target-option"
                        data-backend-id={target.backendId}
                        data-agent-id=""
                        disabled={target.disabled || busyKey !== null}
                        onClick={() => void handleSelectTarget(target)}
                        className="touch-target state-transition rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] px-3 py-1.5 text-sm font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--surface-subtle)] disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {busyKey === `${target.backendId}:`
                          ? `Starting in ${target.displayName}…`
                          : target.displayName}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ) : null}
      </div>
    </div>
  );
});

function useLiveHandoffAction(handoff: HandoffArtifact | null, onSuccess?: () => void) {
  const backends = useAppStore((s) => s.backends);
  const targets = useMemo(() => resolveHandoffTargets(backends), [backends]);

  const onContinue = useCallback(
    async (selection: HandoffContinueSelection) => {
      if (!handoff) return;
      const store = useAppStore.getState();
      const targetBackend = store.backends[selection.backendId];
      if (!targetBackend) {
        throw new Error("Target backend is no longer connected");
      }
      const resolved = resolveCreateSessionSpec(targetBackend.capabilities.create_session);
      const request = buildHandoffCreateSessionRequest(
        selection,
        resolved.spec?.allow_title !== false,
      );

      const { createSession } = await import("../lib/session-actions");
      const res = await createSession(targetBackend.origin, request);

      store.applyStreamEvent(targetBackend.backendId, {
        stream: "backend",
        event: {
          known: true,
          event: "session.updated",
          data: res.session,
        },
      });
      store.setActiveBackend(targetBackend.backendId, res.session.id);
      const updated = useAppStore.getState().backends[targetBackend.backendId];
      if (updated) {
        void savePersistedBackend(toPersistedBackendRecord(updated));
      }
      const nextRoute: AppRoute =
        updated && !updated.isHome
          ? { kind: "session", backendId: targetBackend.backendId, sessionId: res.session.id }
          : { kind: "session", sessionId: res.session.id };
      navigateAppRoute(nextRoute, "push");
      useAppStore.getState().setRoute(nextRoute);
      useAppStore.getState().announce(`Continued handoff in ${res.session.title}`);
      onSuccess?.();
    },
    [handoff, onSuccess],
  );

  return { targets, onContinue };
}

const utf8Encoder = new TextEncoder();

function previewCoversFullArtifact(artifact: ArtifactRef): boolean {
  if (!artifact.inlinePreview) return false;
  if (artifact.byteSize <= 0) return true;
  return utf8Encoder.encode(artifact.inlinePreview).byteLength >= artifact.byteSize;
}

export interface InlineHandoffPreviewProps {
  backendId: string;
  origin: string;
  artifact: ArtifactRef;
  onOpen: OpenArtifactFn;
}

/**
 * Inline thread renderer for `kind === "handoff"` artifacts.
 * Ensures the full payload is loaded and displayed before the user triggers Continue in….
 */
export const InlineHandoffPreview = memo(function InlineHandoffPreview({
  backendId,
  origin,
  artifact,
  onOpen,
}: InlineHandoffPreviewProps) {
  const inlineParsed = useMemo(() => {
    if (!previewCoversFullArtifact(artifact) || !artifact.inlinePreview) {
      return null;
    }
    const parsed = parseHandoffArtifact(artifact.inlinePreview);
    return parsed.ok ? parsed.handoff : null;
  }, [artifact]);

  const [fetchedHandoff, setFetchedHandoff] = useState<HandoffArtifact | null>(null);
  const [fetchFailed, setFetchFailed] = useState(false);

  useEffect(() => {
    if (inlineParsed !== null) {
      setFetchedHandoff(null);
      setFetchFailed(false);
      return;
    }
    const controller = new AbortController();
    setFetchFailed(false);
    void fetchArtifactBody(origin, backendId, artifact.artifactId, { signal: controller.signal })
      .then(({ entry }) => {
        if (controller.signal.aborted) return;
        const parsed = parseHandoffArtifact(decodeArtifactText(entry.bytes));
        if (parsed.ok) {
          setFetchedHandoff(parsed.handoff);
        } else {
          setFetchFailed(true);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setFetchFailed(true);
      });
    return () => controller.abort();
  }, [artifact.artifactId, backendId, inlineParsed, origin]);

  const handoff = inlineParsed ?? fetchedHandoff;
  const { targets, onContinue } = useLiveHandoffAction(handoff);

  if (fetchFailed) {
    return <ArtifactChip artifact={artifact} onOpen={onOpen} />;
  }

  if (!handoff) {
    return <ArtifactChip artifact={artifact} onOpen={onOpen} />;
  }

  return (
    <div
      data-inline-artifact-preview={artifact.artifactId}
      data-artifact-kind="handoff"
      className="w-full max-w-xl"
    >
      <HandoffArtifactView
        handoff={handoff}
        targets={targets}
        onContinue={onContinue}
        headerAccessory={
          <button
            type="button"
            data-artifact-ref={artifact.artifactId}
            aria-label={`Open ${artifact.title} in viewer`}
            onClick={() => onOpen(artifact)}
            className="touch-target state-transition flex items-center justify-center rounded-xl text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
          >
            <ExpandIcon />
          </button>
        }
      />
    </div>
  );
});

export interface HandoffArtifactViewerBodyProps {
  text: string;
  onHandoffCreated?: () => void;
}

/**
 * ArtifactViewer renderer for `kind === "handoff"` with Card / Raw JSON tabs.
 */
export const HandoffArtifactViewerBody = memo(function HandoffArtifactViewerBody({
  text,
  onHandoffCreated,
}: HandoffArtifactViewerBodyProps) {
  const [mode, setMode] = useState<"card" | "raw">("card");
  const parsed = useMemo(() => parseHandoffArtifact(text), [text]);
  const { targets, onContinue } = useLiveHandoffAction(
    parsed.ok ? parsed.handoff : null,
    onHandoffCreated,
  );

  if (!parsed.ok) {
    return (
      <div className="flex flex-col gap-3">
        <p className="text-xs text-[var(--text-secondary)]">
          Invalid handoff payload ({parsed.error}). Showing raw JSON.
        </p>
        <JsonArtifactView text={text} />
      </div>
    );
  }

  const tabClass = (active: boolean) =>
    `touch-target state-transition rounded-lg px-2.5 text-xs font-medium ${
      active
        ? "bg-[var(--surface-canvas)] text-[var(--text-primary)] shadow-xs"
        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
    }`;

  return (
    <div data-artifact-handoff-viewer="true" className="flex min-w-0 flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <div
          role="tablist"
          aria-label="Handoff view mode"
          className="inline-flex shrink-0 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-0.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === "card"}
            data-testid="handoff-mode-card"
            onClick={() => setMode("card")}
            className={tabClass(mode === "card")}
          >
            Handoff
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "raw"}
            data-testid="handoff-mode-raw"
            onClick={() => setMode("raw")}
            className={tabClass(mode === "raw")}
          >
            Raw JSON
          </button>
        </div>
      </div>

      {mode === "card" ? (
        <HandoffArtifactView handoff={parsed.handoff} targets={targets} onContinue={onContinue} />
      ) : (
        <JsonArtifactView text={text} />
      )}
    </div>
  );
});
