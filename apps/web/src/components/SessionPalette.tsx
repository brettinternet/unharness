import type { SearchMatch, SessionOption, SessionOptionValue } from "@unharness/protocol";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { formatPrimaryShortcut, getSettingsShortcutLabel } from "../lib/a11y";
import { useFocusTrap } from "../lib/focus-trap";
import { useEnterTransition } from "../lib/motion";
import {
  filterOptionSearchEntries,
  formatOptionsButtonSummary,
  type PaletteOptionEntry,
} from "../lib/session-options";
import {
  computeSessionMetadataVisibility,
  filterSessions,
  formatSessionContext,
  type MultiBackendSessionsInput,
  type OrderedSessions,
  orderMultiBackendSessions,
  type SessionListItem,
  type SessionMetadataVisibility,
} from "../lib/sessions";
import { formatFullTimestamp } from "../lib/thread-ergonomics";
import { isCoarsePointerDevice } from "../lib/touch-feedback";
import { LayersIcon, PlusIcon, SearchIcon, SettingsIcon, SlidersIcon, WaveformIcon } from "./Icons";
import { SessionStateMark } from "./SessionStateMark";

const PALETTE_SEARCH_DEBOUNCE_MS = 160;
const PALETTE_SEARCH_LIMIT = 10;

/**
 * Returns `true` when opening the command palette should immediately focus the search input.
 * Desktop keyboards autofocus immediately; touch / coarse-pointer devices keep the soft keyboard
 * closed until Search is tapped so recent sessions and quick actions remain visible above the fold.
 */
export function shouldAutofocusPaletteInput(): boolean {
  return !isCoarsePointerDevice();
}

export interface PaletteSearchBackend {
  readonly backendId: string;
  readonly displayName: string;
  readonly origin: string;
}

export interface PaletteSearchMatch {
  readonly backendId?: string;
  readonly backendName?: string;
  readonly match: SearchMatch;
}

/**
 * Fan out a cross-backend `POST /search` query across all connected backends advertising
 * `search` (tolerating individual unreachable/failing backends) and merge results newest-first.
 */
export async function searchAcrossBackends(
  targets: readonly PaletteSearchBackend[],
  query: string,
  options: {
    limitPerBackend?: number;
    maxTotal?: number;
    signal?: AbortSignal;
    searchFn?: (
      origin: string,
      request: { query: string; limit?: number },
      opts?: { signal?: AbortSignal },
    ) => Promise<{ matches: SearchMatch[] }>;
  } = {},
): Promise<PaletteSearchMatch[]> {
  if (targets.length === 0) return [];
  const limitPerBackend = options.limitPerBackend ?? PALETTE_SEARCH_LIMIT;
  const maxTotal =
    options.maxTotal ?? (targets.length > 1 ? PALETTE_SEARCH_LIMIT * 2 : PALETTE_SEARCH_LIMIT);
  const runSearch = options.searchFn ?? (await import("../lib/session-actions")).searchBackend;

  const settled = await Promise.allSettled(
    targets.map(async (target) => {
      const response = await runSearch(
        target.origin,
        { query, limit: limitPerBackend },
        { signal: options.signal },
      );
      return response.matches.map((match) => ({
        backendId: target.backendId,
        backendName: target.displayName,
        match,
      }));
    }),
  );

  const merged: PaletteSearchMatch[] = [];
  for (const outcome of settled) {
    if (outcome.status === "fulfilled") {
      merged.push(...outcome.value);
    }
  }

  merged.sort((a, b) => {
    if (a.match.ts !== b.match.ts) {
      return a.match.ts > b.match.ts ? -1 : 1;
    }
    const backendCmp = (a.backendId ?? "").localeCompare(b.backendId ?? "");
    if (backendCmp !== 0) return backendCmp;
    const sessCmp = a.match.session_id.localeCompare(b.match.session_id);
    if (sessCmp !== 0) return sessCmp;
    return b.match.seq - a.match.seq;
  });

  return merged.slice(0, maxTotal);
}

export interface SessionPaletteProps {
  open: boolean;
  visualState?: "open" | "closed";
  hasMultipleSessions: boolean;
  ordered?: OrderedSessions;
  backends?: readonly MultiBackendSessionsInput[];
  activeSessionId: string;
  activeBackendId?: string;
  showBackendLabel?: boolean;
  metadataVisibility?: SessionMetadataVisibility;
  canCreateSession?: boolean;
  createDisabled?: boolean;
  onCreateSession?: () => void;
  sessionOptions?: readonly SessionOption[];
  isRunActive?: boolean;
  canSend?: boolean;
  onOpenSessionOptions?: () => void;
  onChangeSessionOption?: (optionId: string, value: SessionOptionValue) => void;
  artifactCount?: number;
  linkCount?: number;
  canSearchBackend?: boolean;
  origin?: string;
  searchBackends?: readonly PaletteSearchBackend[];
  onOpenArtifactIndex?: () => void;
  onOpenSearch?: () => void;
  onOpenSettings?: () => void;
  canLiveVoice?: boolean;
  liveVoiceActive?: boolean;
  remoteLiveCall?: boolean;
  onStartLiveVoice?: () => void;
  onSelectSearchMatch?: (match: SearchMatch, backendId?: string) => void;
  onSelect: (sessionId: string, backendId?: string) => void;
  onClose: () => void;
}

interface PaletteActionItem {
  readonly kind: "action";
  readonly id:
    | "new_session"
    | "live_voice"
    | "session_options"
    | "artifacts"
    | "search"
    | "settings";
  readonly label: string;
  readonly badge?: string;
  readonly disabled?: boolean;
  readonly testId: string;
  readonly run: () => void;
}

interface PaletteSessionItem {
  readonly kind: "session";
  readonly item: SessionListItem;
}

interface PaletteSearchMatchItem {
  readonly kind: "search_match";
  readonly backendId?: string;
  readonly backendName?: string;
  readonly match: SearchMatch;
}

type PaletteEntry =
  | PaletteSessionItem
  | PaletteActionItem
  | PaletteOptionEntry
  | PaletteSearchMatchItem;

export function SessionPalette({
  open,
  visualState,
  hasMultipleSessions,
  ordered: orderedProp,
  backends,
  activeSessionId,
  activeBackendId,
  showBackendLabel = false,
  metadataVisibility: metadataVisibilityProp,
  canCreateSession = false,
  createDisabled = false,
  onCreateSession,
  sessionOptions = [],
  isRunActive = false,
  canSend = true,
  onOpenSessionOptions,
  onChangeSessionOption,
  artifactCount = 0,
  linkCount = 0,
  canSearchBackend = false,
  origin,
  searchBackends,
  onOpenArtifactIndex,
  onOpenSearch,
  onOpenSettings,
  canLiveVoice = false,
  liveVoiceActive = false,
  remoteLiveCall = false,
  onStartLiveVoice,
  onSelectSearchMatch,
  onSelect,
  onClose,
}: SessionPaletteProps) {
  const ordered = useMemo(
    () => orderedProp ?? orderMultiBackendSessions(backends ?? []),
    [backends, orderedProp],
  );
  const metadataVisibility = useMemo(
    () =>
      metadataVisibilityProp ??
      computeSessionMetadataVisibility((backends ?? []).flatMap((b) => Object.values(b.sessions))),
    [backends, metadataVisibilityProp],
  );
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [searchMatches, setSearchMatches] = useState<readonly PaletteSearchMatch[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const autofocusInput = open && shouldAutofocusPaletteInput();

  useFocusTrap(dialogRef, {
    active: open,
    initialFocus: autofocusInput ? "first" : "container",
  });

  const searchBackendsKey = useMemo(() => {
    if (searchBackends !== undefined) {
      return searchBackends
        .map((b) => `${b.backendId}\u0000${b.displayName}\u0000${b.origin}`)
        .join("\u0001");
    }
    if (canSearchBackend && origin) {
      return `${activeBackendId ?? ""}\u0000\u0000${origin}`;
    }
    return "";
  }, [activeBackendId, canSearchBackend, origin, searchBackends]);

  const effectiveSearchBackends = useMemo<readonly PaletteSearchBackend[]>(() => {
    if (!searchBackendsKey) return [];
    return searchBackendsKey.split("\u0001").map((entry) => {
      const [backendId = "", displayName = "", targetOrigin = ""] = entry.split("\u0000");
      return { backendId, displayName, origin: targetOrigin };
    });
  }, [searchBackendsKey]);

  const canSearchAnyBackend = effectiveSearchBackends.length > 0;

  const sessionTitlesByKey = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of ordered.allIncludingArchived) {
      const title = item.session.title || item.session.id;
      if (item.backendId) {
        map.set(`${item.backendId}:${item.session.id}`, title);
      }
      if (!map.has(item.session.id)) {
        map.set(item.session.id, title);
      }
    }
    return map;
  }, [ordered.allIncludingArchived]);

  useEffect(() => {
    const trimmed = query.trim();
    if (!open || !canSearchAnyBackend || trimmed.length === 0) {
      setSearchMatches([]);
      setSearchLoading(false);
      return;
    }

    const controller = new AbortController();
    setSearchLoading(true);

    const timer = setTimeout(() => {
      void searchAcrossBackends(effectiveSearchBackends, trimmed, {
        signal: controller.signal,
      })
        .then((matches) => {
          if (controller.signal.aborted) return;
          setSearchMatches(matches);
          setSearchLoading(false);
        })
        .catch(() => {
          if (controller.signal.aborted) return;
          setSearchMatches([]);
          setSearchLoading(false);
        });
    }, PALETTE_SEARCH_DEBOUNCE_MS);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [canSearchAnyBackend, effectiveSearchBackends, open, query]);

  const entries = useMemo<PaletteEntry[]>(() => {
    const q = query.trim().toLowerCase();
    const list: PaletteEntry[] = [];

    if (hasMultipleSessions || ordered.archived.length > 0) {
      for (const item of filterSessions(ordered.allIncludingArchived, query)) {
        list.push({ kind: "session", item });
      }
    }

    const actions: PaletteActionItem[] = [];
    if (canCreateSession && onCreateSession) {
      actions.push({
        kind: "action",
        id: "new_session",
        label: "New session",
        disabled: createDisabled,
        testId: "palette-new-session-button",
        run: onCreateSession,
      });
    }
    if (canLiveVoice && onStartLiveVoice) {
      actions.push({
        kind: "action",
        id: "live_voice",
        label: liveVoiceActive
          ? "Open Live Voice"
          : remoteLiveCall
            ? "Take over Live Voice"
            : "Start Live Voice",
        badge: isCoarsePointerDevice() ? undefined : formatPrimaryShortcut("Shift+L"),
        testId: "palette-live-voice-button",
        run: onStartLiveVoice,
      });
    }
    if (sessionOptions.length > 0 && onOpenSessionOptions) {
      actions.push({
        kind: "action",
        id: "session_options",
        label: "Session options",
        badge: formatOptionsButtonSummary(sessionOptions),
        testId: "palette-session-options-button",
        run: onOpenSessionOptions,
      });
    }
    const indexCount = artifactCount + linkCount;
    if (indexCount > 0 && onOpenArtifactIndex) {
      const label =
        artifactCount > 0 && linkCount > 0
          ? "Session artifacts & links"
          : linkCount > 0
            ? "Session links"
            : "Session artifacts";
      actions.push({
        kind: "action",
        id: "artifacts",
        label,
        badge: String(indexCount),
        testId: "palette-artifact-index-button",
        run: onOpenArtifactIndex,
      });
    }
    if (onOpenSearch) {
      actions.push({
        kind: "action",
        id: "search",
        label: "Search thread",
        testId: "palette-search-button",
        run: onOpenSearch,
      });
    }
    if (onOpenSettings) {
      actions.push({
        kind: "action",
        id: "settings",
        label: "Settings",
        badge: isCoarsePointerDevice() ? undefined : getSettingsShortcutLabel(),
        testId: "palette-settings-button",
        run: onOpenSettings,
      });
    }

    for (const action of actions) {
      if (!q || action.label.toLowerCase().includes(q)) {
        list.push(action);
      }
    }

    if (q && sessionOptions.length > 0 && onChangeSessionOption) {
      for (const optEntry of filterOptionSearchEntries(
        sessionOptions,
        query,
        isRunActive,
        canSend,
      )) {
        list.push(optEntry);
      }
    }

    if (canSearchAnyBackend && q.length > 0) {
      for (const item of searchMatches) {
        list.push({
          kind: "search_match",
          backendId: item.backendId,
          backendName: item.backendName,
          match: item.match,
        });
      }
    }

    return list;
  }, [
    artifactCount,
    canCreateSession,
    canLiveVoice,
    canSearchAnyBackend,
    canSend,
    createDisabled,
    hasMultipleSessions,
    isRunActive,
    linkCount,
    liveVoiceActive,
    onChangeSessionOption,
    onCreateSession,
    onOpenArtifactIndex,
    onOpenSearch,
    onOpenSessionOptions,
    onOpenSettings,
    onStartLiveVoice,
    ordered.allIncludingArchived,
    ordered.archived.length,
    query,
    remoteLiveCall,
    searchMatches,
    sessionOptions,
  ]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    if (hasMultipleSessions || ordered.archived.length > 0) {
      const activeIdx = ordered.allIncludingArchived.findIndex(
        (item) =>
          item.session.id === activeSessionId &&
          (!activeBackendId || !item.backendId || item.backendId === activeBackendId),
      );
      setSelectedIndex(Math.max(activeIdx, 0));
    } else {
      setSelectedIndex(0);
    }
    if (shouldAutofocusPaletteInput()) {
      queueMicrotask(() => inputRef.current?.focus());
    }
  }, [
    open,
    hasMultipleSessions,
    ordered.allIncludingArchived,
    ordered.archived.length,
    activeBackendId,
    activeSessionId,
  ]);

  useEffect(() => {
    setSelectedIndex((prev) => (entries.length === 0 ? 0 : Math.min(prev, entries.length - 1)));
  }, [entries.length]);

  const targetVisualState = visualState ?? (open ? "open" : "closed");
  const effectiveVisualState = useEnterTransition(targetVisualState);

  if (visualState === undefined && !open) return null;

  const commitSelection = (index: number) => {
    const target = entries[index];
    if (!target) return;
    if ((target.kind === "action" || target.kind === "option") && target.disabled) return;
    onClose();
    if (target.kind === "session") {
      onSelect(target.item.session.id, target.item.backendId);
    } else if (target.kind === "search_match") {
      onSelectSearchMatch?.(target.match, target.backendId || undefined);
    } else if (target.kind === "option") {
      onChangeSessionOption?.(target.optionId, target.value);
    } else {
      target.run();
    }
  };

  return (
    <div
      data-testid="session-palette"
      data-state={effectiveVisualState}
      role="dialog"
      aria-modal="true"
      aria-label={hasMultipleSessions ? "Switch session or action" : "Command palette"}
      aria-hidden={!open || undefined}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose();
          return;
        }
        if (event.key === "ArrowDown") {
          event.preventDefault();
          setSelectedIndex((prev) => (entries.length === 0 ? 0 : (prev + 1) % entries.length));
          return;
        }
        if (event.key === "ArrowUp") {
          event.preventDefault();
          setSelectedIndex((prev) =>
            entries.length === 0 ? 0 : (prev - 1 + entries.length) % entries.length,
          );
          return;
        }
        if (
          event.key === "Enter" &&
          (event.target === inputRef.current || event.target === dialogRef.current)
        ) {
          event.preventDefault();
          commitSelection(selectedIndex);
        }
      }}
      className={`fixed inset-0 z-50 flex items-start justify-center px-4 pt-[15vh] ${
        open ? "" : "pointer-events-none"
      }`}
    >
      <button
        type="button"
        data-no-touch-press="true"
        data-state={effectiveVisualState}
        aria-label="Close command palette"
        onClick={onClose}
        className="sheet-backdrop fixed inset-0 bg-black/40"
      />
      <div
        ref={dialogRef}
        tabIndex={-1}
        data-state={effectiveVisualState}
        className="modal-panel relative z-10 w-full max-w-md overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] shadow-2xl outline-none"
      >
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-expanded="true"
          aria-controls="session-palette-list"
          aria-label={hasMultipleSessions ? "Filter sessions and actions" : "Filter actions"}
          data-testid="session-palette-input"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setSelectedIndex(0);
          }}
          placeholder={
            canSearchAnyBackend
              ? hasMultipleSessions
                ? "Switch session, jump, or search history…"
                : "Jump or search history…"
              : hasMultipleSessions
                ? "Switch session or jump to…"
                : "Jump to…"
          }
          className="w-full border-b border-[var(--border-subtle)] bg-transparent px-4 py-3 text-base text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]"
        />
        <div id="session-palette-list" role="listbox" className="max-h-72 overflow-y-auto p-1.5">
          {entries.length === 0 ? (
            <div className="px-3 py-4 text-center text-sm text-[var(--text-muted)]">
              {searchLoading ? "Searching…" : "No matches"}
            </div>
          ) : (
            entries.map((entry, idx) => {
              const isSelected = idx === selectedIndex;
              if (entry.kind === "session") {
                const { item } = entry;
                const prevEntry = idx > 0 ? entries[idx - 1] : undefined;
                const firstEphemeralAfterDurable =
                  prevEntry?.kind === "session" &&
                  prevEntry.item.session.durable === true &&
                  item.session.durable !== true;
                const agentLabel = metadataVisibility.showAgent
                  ? (item.session.agent?.label ?? "")
                  : "";
                const contextLabel = metadataVisibility.showContext
                  ? formatSessionContext(item.session.context)
                  : "";
                const metaLine = [
                  showBackendLabel ? (item.backendName ?? "") : "",
                  agentLabel,
                  contextLabel,
                ]
                  .filter(Boolean)
                  .join(" · ");
                return (
                  <Fragment
                    key={item.backendId ? `${item.backendId}:${item.session.id}` : item.session.id}
                  >
                    {firstEphemeralAfterDurable ? (
                      <hr
                        data-testid="palette-durable-divider"
                        className="my-1 border-0 border-t border-[var(--border-subtle)]"
                      />
                    ) : null}
                    <button
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      data-testid="session-palette-option"
                      data-backend-id={item.backendId}
                      data-session-id={item.session.id}
                      data-durable={item.session.durable === true ? "true" : "false"}
                      data-archived={item.session.archived ? "true" : "false"}
                      onMouseEnter={() => setSelectedIndex(idx)}
                      onClick={() => commitSelection(idx)}
                      className={`flex w-full items-center gap-2 rounded-xl px-3 py-2.5 text-left text-sm font-medium ${
                        isSelected
                          ? "bg-[var(--surface-subtle)] text-[var(--text-primary)]"
                          : "text-[var(--text-secondary)]"
                      }`}
                    >
                      <SessionStateMark
                        status={item.session.status}
                        needsYouCount={item.needsYouCount}
                        unreadCount={item.session.archived ? 0 : item.session.unread_count}
                      />
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate">{item.session.title || item.session.id}</span>
                        {metaLine ? (
                          <span className="truncate text-xs font-normal text-[var(--text-muted)]">
                            {metaLine}
                          </span>
                        ) : null}
                      </span>
                      {item.session.archived ? (
                        <span className="text-xs text-[var(--text-muted)]">Archived</span>
                      ) : item.pinned ? (
                        <span className="text-xs text-[var(--accent)]">Pinned</span>
                      ) : null}
                      {item.needsYouCount > 0 ? (
                        <span className="inline-flex shrink-0 items-center rounded-full bg-[var(--attention-subtle)] px-1.5 py-0.5 text-xs font-semibold text-[var(--attention)]">
                          {item.needsYouCount}
                        </span>
                      ) : null}
                      {!item.session.archived && item.session.unread_count > 0 ? (
                        <span className="inline-flex shrink-0 items-center rounded-full bg-[var(--accent-subtle)] px-1.5 py-0.5 text-xs font-medium text-[var(--accent)]">
                          {item.session.unread_count}
                        </span>
                      ) : null}
                    </button>
                  </Fragment>
                );
              }

              if (entry.kind === "search_match") {
                const { match, backendId: matchBackendId, backendName: matchBackendName } = entry;
                const firstSearchAfterOther = idx > 0 && entries[idx - 1]?.kind !== "search_match";
                const sessionTitle =
                  (matchBackendId
                    ? sessionTitlesByKey.get(`${matchBackendId}:${match.session_id}`)
                    : undefined) ??
                  sessionTitlesByKey.get(match.session_id) ??
                  match.session_title ??
                  match.session_id;
                const headerLabel =
                  showBackendLabel && matchBackendName
                    ? `${matchBackendName} · ${sessionTitle}`
                    : sessionTitle;
                const timeLabel = formatFullTimestamp(match.ts);
                return (
                  <Fragment
                    key={`${matchBackendId ?? ""}:${match.session_id}:${match.seq}:${match.kind}`}
                  >
                    {firstSearchAfterOther ? (
                      <hr className="my-1 border-0 border-t border-[var(--border-subtle)]" />
                    ) : null}
                    <button
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      data-testid="palette-search-match"
                      data-backend-id={matchBackendId || undefined}
                      data-session-id={match.session_id}
                      data-seq={match.seq}
                      onMouseEnter={() => setSelectedIndex(idx)}
                      onClick={() => commitSelection(idx)}
                      className={`state-transition flex w-full flex-col gap-0.5 rounded-xl px-3 py-2 text-left ${
                        isSelected
                          ? "bg-[var(--surface-subtle)] text-[var(--text-primary)]"
                          : "text-[var(--text-secondary)]"
                      }`}
                    >
                      <span className="flex w-full items-center justify-between gap-2 text-xs text-[var(--text-muted)]">
                        <span className="truncate font-medium text-[var(--text-secondary)]">
                          {headerLabel}
                        </span>
                        {timeLabel ? <span className="shrink-0">{timeLabel}</span> : null}
                      </span>
                      <span className="line-clamp-2 text-sm text-[var(--text-primary)]">
                        {match.snippet}
                      </span>
                    </button>
                  </Fragment>
                );
              }

              if (entry.kind === "option") {
                const firstOptionGroup = idx > 0 && entries[idx - 1]?.kind !== "option";
                return (
                  <Fragment key={entry.key}>
                    {firstOptionGroup ? (
                      <hr className="my-1 border-0 border-t border-[var(--border-subtle)]" />
                    ) : null}
                    <button
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      disabled={entry.disabled}
                      data-testid={entry.testId}
                      onMouseEnter={() => setSelectedIndex(idx)}
                      onClick={() => commitSelection(idx)}
                      className={`touch-target state-transition flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm font-medium disabled:opacity-40 ${
                        isSelected
                          ? "bg-[var(--surface-subtle)] text-[var(--text-primary)]"
                          : "text-[var(--text-secondary)]"
                      }`}
                    >
                      <SlidersIcon size={15} className="shrink-0 opacity-75" />
                      <span className="flex-1 truncate">
                        {entry.optionLabel}: {entry.valueLabel}
                      </span>
                      {entry.active ? (
                        <span className="text-xs font-medium text-[var(--accent)]">Current</span>
                      ) : null}
                    </button>
                  </Fragment>
                );
              }

              const firstActionAfterSessions = idx > 0 && entries[idx - 1]?.kind === "session";
              return (
                <Fragment key={entry.id}>
                  {firstActionAfterSessions ? (
                    <hr className="my-1 border-0 border-t border-[var(--border-subtle)]" />
                  ) : null}
                  <button
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    disabled={entry.disabled}
                    data-testid={entry.testId}
                    onMouseEnter={() => setSelectedIndex(idx)}
                    onClick={() => commitSelection(idx)}
                    className={`touch-target state-transition flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm font-medium disabled:opacity-40 ${
                      isSelected
                        ? "bg-[var(--surface-subtle)] text-[var(--text-primary)]"
                        : "text-[var(--text-secondary)]"
                    }`}
                  >
                    {entry.id === "new_session" ? (
                      <PlusIcon size={16} />
                    ) : entry.id === "live_voice" ? (
                      <WaveformIcon size={16} />
                    ) : entry.id === "session_options" ? (
                      <SlidersIcon size={16} />
                    ) : entry.id === "artifacts" ? (
                      <LayersIcon size={16} />
                    ) : entry.id === "search" ? (
                      <SearchIcon size={16} />
                    ) : (
                      <SettingsIcon size={16} />
                    )}
                    <span className="flex-1">{entry.label}</span>
                    {entry.badge ? (
                      <span className="text-xs font-normal text-[var(--text-muted)]">
                        {entry.badge}
                      </span>
                    ) : null}
                  </button>
                </Fragment>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
