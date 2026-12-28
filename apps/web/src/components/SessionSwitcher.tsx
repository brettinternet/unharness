import type { SessionSummary } from "@unharness/protocol";
import {
  type KeyboardEvent,
  memo,
  type PointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { getPaletteShortcutLabel } from "../lib/a11y";
import { isLocalDraftSessionId } from "../lib/draft-sessions";
import { useEnterTransition } from "../lib/motion";
import {
  computeSessionMetadataVisibility,
  formatSessionContext,
  type MultiBackendSessionsInput,
  type OrderedSessions,
  orderMultiBackendSessions,
  type SessionListItem,
  type SessionMetadataVisibility,
} from "../lib/sessions";
import type { ConnectionState } from "../state/reducer";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  LayersIcon,
  MoreHorizontalIcon,
  PlusIcon,
  SearchIcon,
  SettingsIcon,
  SidebarIcon,
} from "./Icons";
import { SessionStateMark } from "./SessionStateMark";

const LONG_PRESS_MS = 500;
const LONG_PRESS_SLOP_PX = 10;

export interface BackendFilterOption {
  backendId: string;
  displayName: string;
  connectionState: ConnectionState;
}

interface SessionListProps {
  ordered: OrderedSessions;
  activeSessionId: string;
  activeBackendId?: string;
  showBackendLabel?: boolean;
  metadataVisibility: SessionMetadataVisibility;
  onSelect: (sessionId: string, backendId?: string) => void;
  onTogglePin: (sessionId: string, backendId?: string) => void;
  canRenameSession?: (session: SessionSummary, backendId?: string) => boolean;
  canArchiveSession?: (session: SessionSummary, backendId?: string) => boolean;
  canDeleteSession?: (session: SessionSummary, backendId?: string) => boolean;
  onRenameSession?: (
    sessionId: string,
    nextTitle: string | null,
    backendId?: string,
  ) => void | Promise<void>;
  onArchiveSession?: (sessionId: string, backendId?: string) => void | Promise<void>;
  onRestoreSession?: (sessionId: string, backendId?: string) => void | Promise<void>;
  onDeleteSession?: (sessionId: string, backendId?: string) => void | Promise<void>;
}

const SessionRow = memo(function SessionRow({
  item,
  active,
  showBackendLabel,
  metadataVisibility,
  onSelect,
  onTogglePin,
  canRename,
  canArchive,
  canRestore,
  canDelete,
  isLocalDraft,
  onRenameSession,
  onArchiveSession,
  onRestoreSession,
  onDeleteSession,
}: {
  item: SessionListItem;
  active: boolean;
  showBackendLabel: boolean;
  metadataVisibility: SessionMetadataVisibility;
  onSelect: (sessionId: string, backendId?: string) => void;
  onTogglePin: (sessionId: string, backendId?: string) => void;
  canRename: boolean;
  canArchive: boolean;
  canRestore: boolean;
  canDelete: boolean;
  isLocalDraft: boolean;
  onRenameSession?: (
    sessionId: string,
    nextTitle: string | null,
    backendId?: string,
  ) => void | Promise<void>;
  onArchiveSession?: (sessionId: string, backendId?: string) => void | Promise<void>;
  onRestoreSession?: (sessionId: string, backendId?: string) => void | Promise<void>;
  onDeleteSession?: (sessionId: string, backendId?: string) => void | Promise<void>;
}) {
  const { session, pinned, needsYouCount } = item;
  const unread = session.archived ? 0 : session.unread_count;
  const isDurable = session.durable === true;
  const canPin = !session.archived && !isLocalDraft && !isDurable;
  const hasActions = canPin || canRename || canArchive || canRestore || canDelete;

  const [menuOpen, setMenuOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [draftTitle, setDraftTitle] = useState(session.title);

  const rowButtonRef = useRef<HTMLButtonElement | null>(null);
  const menuButtonRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressOriginRef = useRef<{ x: number; y: number } | null>(null);
  const longPressTriggeredRef = useRef(false);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const renameDoneRef = useRef(false);

  const cancelLongPress = useCallback(() => {
    if (longPressTimerRef.current !== null) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    longPressOriginRef.current = null;
  }, []);

  useEffect(() => cancelLongPress, [cancelLongPress]);

  // Close row menu on outside click or Escape.
  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (event: globalThis.PointerEvent) => {
      const target = event.target as Node | null;
      if (menuRef.current?.contains(target) || menuButtonRef.current?.contains(target)) {
        return;
      }
      setMenuOpen(false);
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setMenuOpen(false);
        const target = restoreFocusRef.current ?? menuButtonRef.current ?? rowButtonRef.current;
        target?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [menuOpen]);

  // Focus first menuitem when menu opens.
  useEffect(() => {
    if (!menuOpen) return;
    queueMicrotask(() => {
      const first = menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]');
      first?.focus();
    });
  }, [menuOpen]);

  // Focus and select inline rename input when renaming begins.
  useEffect(() => {
    if (!renaming) return;
    queueMicrotask(() => {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    });
  }, [renaming]);

  const openMenu = (triggerEl: HTMLElement | null) => {
    if (!hasActions) return;
    restoreFocusRef.current = triggerEl;
    setMenuOpen(true);
  };

  const beginRename = () => {
    setMenuOpen(false);
    renameDoneRef.current = false;
    setDraftTitle(session.title);
    setRenaming(true);
  };

  const commitRename = () => {
    if (renameDoneRef.current) return;
    renameDoneRef.current = true;
    const trimmed = draftTitle.trim();
    setRenaming(false);
    if (trimmed.length === 0 && session.custom_title === true && onRenameSession) {
      void onRenameSession(session.id, null, item.backendId);
    } else if (trimmed.length > 0 && trimmed !== session.title && onRenameSession) {
      void onRenameSession(session.id, trimmed, item.backendId);
    }
    queueMicrotask(() => {
      rowButtonRef.current?.focus();
    });
  };

  const cancelRename = () => {
    if (renameDoneRef.current) return;
    renameDoneRef.current = true;
    setRenaming(false);
    setDraftTitle(session.title);
    queueMicrotask(() => {
      rowButtonRef.current?.focus();
    });
  };

  const handleRowPointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    if (!hasActions || event.pointerType === "mouse") return;
    longPressTriggeredRef.current = false;
    longPressOriginRef.current = { x: event.clientX, y: event.clientY };
    longPressTimerRef.current = setTimeout(() => {
      longPressTimerRef.current = null;
      longPressOriginRef.current = null;
      longPressTriggeredRef.current = true;
      try {
        navigator.vibrate?.(10);
      } catch {
        // Ignore vibrate errors.
      }
      openMenu(rowButtonRef.current);
    }, LONG_PRESS_MS);
  };

  const handleRowPointerMove = (event: PointerEvent<HTMLButtonElement>) => {
    const origin = longPressOriginRef.current;
    if (!origin) return;
    if (Math.hypot(event.clientX - origin.x, event.clientY - origin.y) > LONG_PRESS_SLOP_PX) {
      cancelLongPress();
    }
  };

  const handleMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(
      menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [],
    );
    if (items.length === 0) return;
    const currentIndex = items.indexOf(document.activeElement as HTMLElement);
    if (event.key === "ArrowDown") {
      event.preventDefault();
      items[(currentIndex + 1) % items.length]?.focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      items[(currentIndex - 1 + items.length) % items.length]?.focus();
    } else if (event.key === "Home") {
      event.preventDefault();
      items[0]?.focus();
    } else if (event.key === "End") {
      event.preventDefault();
      items[items.length - 1]?.focus();
    }
  };

  const agentLabel = metadataVisibility.showAgent ? (session.agent?.label ?? "") : "";
  const contextLabel = metadataVisibility.showContext ? formatSessionContext(session.context) : "";
  const metaParts: string[] = [];
  if (showBackendLabel && item.backendName) metaParts.push(item.backendName);
  if (agentLabel) metaParts.push(agentLabel);
  if (contextLabel) metaParts.push(contextLabel);
  const metaLine = metaParts.join(" · ");

  return (
    <div
      data-testid="session-row"
      data-backend-id={item.backendId}
      data-session-id={session.id}
      data-durable={isDurable ? "true" : "false"}
      data-pinned={pinned ? "true" : "false"}
      data-archived={session.archived ? "true" : "false"}
      data-status={session.status}
      className={`group relative flex items-center rounded-xl ${
        active
          ? "bg-[var(--surface-subtle)] text-[var(--text-primary)]"
          : "text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
      }`}
    >
      {renaming ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            commitRename();
          }}
          className="flex min-w-0 flex-1 items-center px-2 py-1"
        >
          <input
            ref={renameInputRef}
            type="text"
            data-testid="session-rename-input"
            aria-label="Rename session"
            maxLength={200}
            value={draftTitle}
            onChange={(event) => setDraftTitle(event.target.value)}
            onBlur={commitRename}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                cancelRename();
              }
            }}
            className="min-h-[36px] w-full rounded-lg border border-[var(--accent)] bg-[var(--surface-canvas)] px-2 text-base text-[var(--text-primary)] outline-none"
          />
        </form>
      ) : (
        <button
          ref={rowButtonRef}
          type="button"
          aria-current={active ? "page" : undefined}
          onContextMenu={(event) => {
            if (!hasActions) return;
            event.preventDefault();
            openMenu(rowButtonRef.current);
          }}
          onPointerDown={handleRowPointerDown}
          onPointerMove={handleRowPointerMove}
          onPointerUp={cancelLongPress}
          onPointerCancel={cancelLongPress}
          onClick={() => {
            if (longPressTriggeredRef.current) {
              longPressTriggeredRef.current = false;
              return;
            }
            onSelect(session.id, item.backendId);
          }}
          className="touch-target flex min-w-0 flex-1 items-center gap-2 rounded-xl px-2.5 py-2 text-left text-sm font-medium"
        >
          <SessionStateMark
            status={session.status}
            needsYouCount={needsYouCount}
            unreadCount={unread}
          />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate">{session.title || session.id}</span>
            {metaLine ? (
              <span
                data-testid="session-row-meta"
                className="truncate text-xs font-normal text-[var(--text-muted)]"
              >
                {metaLine}
              </span>
            ) : null}
          </span>
          {needsYouCount > 0 ? (
            <span
              data-testid="session-needs-you-badge"
              className="inline-flex shrink-0 items-center rounded-full bg-[var(--attention-subtle)] px-1.5 py-0.5 text-xs font-semibold text-[var(--attention)]"
            >
              {needsYouCount}
              <span className="sr-only"> needs you</span>
            </span>
          ) : null}
          {unread > 0 ? (
            <span
              data-testid="session-unread-badge"
              className="inline-flex shrink-0 items-center rounded-full bg-[var(--accent-subtle)] px-1.5 py-0.5 text-xs font-medium text-[var(--accent)]"
            >
              {unread}
              <span className="sr-only"> unread</span>
            </span>
          ) : null}
        </button>
      )}

      {!renaming && hasActions ? (
        <button
          ref={menuButtonRef}
          type="button"
          data-testid="session-row-menu-button"
          aria-label={`Actions for ${session.title || session.id}`}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={(event) => {
            event.stopPropagation();
            if (menuOpen) {
              setMenuOpen(false);
            } else {
              openMenu(menuButtonRef.current);
            }
          }}
          className={`mr-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[var(--text-muted)] opacity-60 transition-opacity hover:bg-[var(--surface-canvas)] hover:text-[var(--text-primary)] hover:opacity-100 md:h-8 ${
            menuOpen
              ? "md:mr-1 md:w-8 md:opacity-100 md:pointer-events-auto"
              : "md:mr-0 md:w-0 md:overflow-hidden md:opacity-0 md:pointer-events-none md:group-hover:mr-1 md:group-hover:w-8 md:group-hover:opacity-100 md:group-hover:pointer-events-auto md:group-focus-within:mr-1 md:group-focus-within:w-8 md:group-focus-within:opacity-100 md:group-focus-within:pointer-events-auto md:focus-visible:mr-1 md:focus-visible:w-8 md:focus-visible:opacity-100 md:focus-visible:pointer-events-auto"
          }`}
        >
          <MoreHorizontalIcon size={15} />
        </button>
      ) : null}

      {menuOpen ? (
        <div
          ref={menuRef}
          role="menu"
          data-testid="session-row-menu"
          aria-label={`Session actions for ${session.title || session.id}`}
          onKeyDown={handleMenuKeyDown}
          className="absolute right-2 top-full z-30 mt-1 min-w-[140px] rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-1 shadow-lg"
        >
          {canRename ? (
            <button
              type="button"
              role="menuitem"
              data-testid="session-action-rename"
              onClick={beginRename}
              className="touch-target flex w-full items-center rounded-lg px-3 text-left text-sm text-[var(--text-primary)] hover:bg-[var(--surface-subtle)] focus-visible:bg-[var(--surface-subtle)]"
            >
              Rename
            </button>
          ) : null}
          {canRename && session.custom_title === true ? (
            <button
              type="button"
              role="menuitem"
              data-testid="session-action-reset-title"
              onClick={() => {
                setMenuOpen(false);
                void onRenameSession?.(session.id, null, item.backendId);
              }}
              className="touch-target flex w-full items-center rounded-lg px-3 text-left text-sm text-[var(--text-primary)] hover:bg-[var(--surface-subtle)] focus-visible:bg-[var(--surface-subtle)]"
            >
              Reset title
            </button>
          ) : null}
          {canPin ? (
            <button
              type="button"
              role="menuitem"
              data-testid="session-action-pin"
              onClick={() => {
                setMenuOpen(false);
                onTogglePin(session.id, item.backendId);
              }}
              className="touch-target flex w-full items-center rounded-lg px-3 text-left text-sm text-[var(--text-primary)] hover:bg-[var(--surface-subtle)] focus-visible:bg-[var(--surface-subtle)]"
            >
              {pinned ? "Unpin" : "Pin"}
            </button>
          ) : null}
          {canArchive ? (
            <button
              type="button"
              role="menuitem"
              data-testid="session-action-archive"
              onClick={() => {
                setMenuOpen(false);
                void onArchiveSession?.(session.id, item.backendId);
              }}
              className="touch-target flex w-full items-center rounded-lg px-3 text-left text-sm text-[var(--text-primary)] hover:bg-[var(--surface-subtle)] focus-visible:bg-[var(--surface-subtle)]"
            >
              Archive
            </button>
          ) : null}
          {canRestore ? (
            <button
              type="button"
              role="menuitem"
              data-testid="session-action-restore"
              onClick={() => {
                setMenuOpen(false);
                void onRestoreSession?.(session.id, item.backendId);
              }}
              className="touch-target flex w-full items-center rounded-lg px-3 text-left text-sm text-[var(--text-primary)] hover:bg-[var(--surface-subtle)] focus-visible:bg-[var(--surface-subtle)]"
            >
              Restore
            </button>
          ) : null}
          {canDelete ? (
            <button
              type="button"
              role="menuitem"
              data-testid="session-action-delete"
              onClick={() => {
                setMenuOpen(false);
                void onDeleteSession?.(session.id, item.backendId);
              }}
              className="touch-target flex w-full items-center rounded-lg px-3 text-left text-sm text-[var(--danger)] hover:bg-[var(--surface-subtle)] focus-visible:bg-[var(--surface-subtle)]"
            >
              {isLocalDraft ? "Discard" : "Delete"}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
});

function SessionGroups({
  ordered,
  activeSessionId,
  activeBackendId,
  showBackendLabel = false,
  metadataVisibility,
  onSelect,
  onTogglePin,
  canRenameSession,
  canArchiveSession,
  canDeleteSession,
  onRenameSession,
  onArchiveSession,
  onRestoreSession,
  onDeleteSession,
}: SessionListProps) {
  const [archivedOpen, setArchivedOpen] = useState(false);
  const showGroupLabels = ordered.pinned.length > 0 && ordered.recent.length > 0;
  const hasEphemeralActive = ordered.pinned.length > 0 || ordered.recent.length > 0;

  const renderRow = (item: SessionListItem) => {
    const s = item.session;
    const isLocalDraft = isLocalDraftSessionId(s.id);
    const isDurable = s.durable === true;
    const canRename = Boolean(onRenameSession && canRenameSession?.(s, item.backendId));
    const allowArchiveCap = Boolean(canArchiveSession?.(s, item.backendId));
    const canArchive = Boolean(
      !isLocalDraft && onArchiveSession && allowArchiveCap && !s.archived && !isDurable,
    );
    const canRestore = Boolean(
      !isLocalDraft && onRestoreSession && allowArchiveCap && s.archived === true,
    );
    const canDelete = Boolean(
      onDeleteSession && (isLocalDraft || (canDeleteSession?.(s, item.backendId) && !isDurable)),
    );
    const isActive =
      s.id === activeSessionId &&
      (!activeBackendId || !item.backendId || item.backendId === activeBackendId);
    return (
      <SessionRow
        key={item.backendId ? `${item.backendId}:${s.id}` : s.id}
        item={item}
        active={isActive}
        showBackendLabel={showBackendLabel}
        metadataVisibility={metadataVisibility}
        onSelect={onSelect}
        onTogglePin={onTogglePin}
        canRename={canRename}
        canArchive={canArchive}
        canRestore={canRestore}
        canDelete={canDelete}
        isLocalDraft={isLocalDraft}
        onRenameSession={onRenameSession}
        onArchiveSession={onArchiveSession}
        onRestoreSession={onRestoreSession}
        onDeleteSession={onDeleteSession}
      />
    );
  };

  return (
    <div className="flex flex-col gap-3">
      {ordered.durable.length > 0 ? (
        <section
          aria-label="Durable sessions"
          data-session-group="durable"
          className="flex flex-col gap-0.5"
        >
          {ordered.durable.map(renderRow)}
        </section>
      ) : null}

      {ordered.durable.length > 0 && hasEphemeralActive ? (
        <hr
          data-testid="durable-sessions-divider"
          className="my-0.5 border-0 border-t border-[var(--border-subtle)]"
        />
      ) : null}

      {ordered.pinned.length > 0 ? (
        <section
          aria-label="Pinned sessions"
          data-session-group="pinned"
          className="flex flex-col gap-0.5"
        >
          {showGroupLabels ? (
            <div className="px-2.5 pb-1 text-xs font-medium text-[var(--text-muted)]">Pinned</div>
          ) : null}
          {ordered.pinned.map(renderRow)}
        </section>
      ) : null}

      {ordered.recent.length > 0 ? (
        <section
          aria-label="Recent sessions"
          data-session-group="recent"
          className="flex flex-col gap-0.5"
        >
          {showGroupLabels ? (
            <div className="px-2.5 pb-1 text-xs font-medium text-[var(--text-muted)]">Recent</div>
          ) : null}
          {ordered.recent.map(renderRow)}
        </section>
      ) : null}

      {ordered.archived.length > 0 ? (
        <section
          aria-label="Archived sessions"
          data-session-group="archived"
          className="flex flex-col gap-0.5 pt-1"
        >
          <button
            type="button"
            data-testid="archived-sessions-toggle"
            aria-expanded={archivedOpen}
            onClick={() => setArchivedOpen((prev) => !prev)}
            className="touch-target flex w-full items-center gap-1.5 rounded-xl px-2.5 text-left text-xs font-medium text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
          >
            {archivedOpen ? <ChevronDownIcon size={14} /> : <ChevronRightIcon size={14} />}
            <span>Archived ({ordered.archived.length})</span>
          </button>
          {archivedOpen ? (
            <div className="flex flex-col gap-0.5">{ordered.archived.map(renderRow)}</div>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

export interface NavContentProps extends Omit<SessionListProps, "ordered" | "metadataVisibility"> {
  ordered?: OrderedSessions;
  metadataVisibility?: SessionMetadataVisibility;
  backends?: readonly MultiBackendSessionsInput[];
  hasMultipleSessions: boolean;
  status: ConnectionState;
  backendFilterOptions?: readonly BackendFilterOption[];
  selectedBackendFilter?: string | null;
  onSelectBackendFilter?: (backendId: string | null) => void;
  canCreateSession?: boolean;
  createDisabled?: boolean;
  onCreateSession?: () => void;
  artifactCount?: number;
  linkCount?: number;
  onOpenArtifactIndex?: () => void;
  onOpenPalette: () => void;
  onOpenSettings: () => void;
  /** Present only in the desktop sidebar header. */
  onCollapseSidebar?: () => void;
  /** Present only in the mobile drawer. */
  onClose?: () => void;
}

export const CONNECTION_LABEL: Record<ConnectionState, string> = {
  live: "Live",
  reconnecting: "Reconnecting",
  unreachable: "Offline",
};

export function NavContent({
  hasMultipleSessions,
  status,
  backendFilterOptions,
  selectedBackendFilter = null,
  onSelectBackendFilter,
  canCreateSession = false,
  createDisabled: createDisabledProp,
  onCreateSession,
  artifactCount = 0,
  linkCount = 0,
  onOpenArtifactIndex,
  ordered: orderedProp,
  backends,
  activeSessionId,
  activeBackendId,
  showBackendLabel = false,
  metadataVisibility: metadataVisibilityProp,
  onSelect,
  onTogglePin,
  canRenameSession,
  canArchiveSession,
  canDeleteSession,
  onRenameSession,
  onArchiveSession,
  onRestoreSession,
  onDeleteSession,
  onOpenPalette,
  onOpenSettings,
  onCollapseSidebar,
  onClose,
}: NavContentProps) {
  const ordered = useMemo(
    () => orderedProp ?? orderMultiBackendSessions(backends ?? [], selectedBackendFilter),
    [backends, orderedProp, selectedBackendFilter],
  );
  const metadataVisibility = useMemo(
    () =>
      metadataVisibilityProp ??
      computeSessionMetadataVisibility((backends ?? []).flatMap((b) => Object.values(b.sessions))),
    [backends, metadataVisibilityProp],
  );
  const indexCount = artifactCount + linkCount;
  const indexLabel =
    artifactCount > 0 && linkCount > 0
      ? "Artifacts & Links"
      : linkCount > 0
        ? "Links"
        : "Artifacts";
  const indexAriaLabel =
    artifactCount > 0 && linkCount > 0
      ? "Session artifacts and links"
      : linkCount > 0
        ? "Session links"
        : "Session artifacts";
  const createDisabled = createDisabledProp ?? status === "unreachable";

  return (
    <>
      <div className="flex h-12 shrink-0 items-center gap-1 border-b border-[var(--border-subtle)] px-3">
        <img src="/icons/icon.svg" alt="Unharness" className="mr-auto h-6 w-6 rounded-md" />
        {canCreateSession && onCreateSession ? (
          <button
            type="button"
            data-testid="new-session-button"
            aria-label="New session"
            disabled={createDisabled}
            onClick={onCreateSession}
            className="touch-target state-transition flex items-center justify-center rounded-xl text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)] disabled:opacity-40"
          >
            <PlusIcon size={18} />
          </button>
        ) : null}
        {hasMultipleSessions ? (
          onClose ? (
            <button
              type="button"
              data-testid="open-cmd-k"
              aria-label="Search sessions and commands"
              onClick={onOpenPalette}
              className="touch-target state-transition flex items-center justify-center rounded-xl text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
            >
              <SearchIcon size={18} />
            </button>
          ) : (
            <button
              type="button"
              data-testid="open-cmd-k"
              aria-label="Switch session"
              onClick={onOpenPalette}
              className="shrink-0 whitespace-nowrap rounded-lg border border-[var(--border-subtle)] px-1.5 py-0.5 text-[11px] font-medium leading-none text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
            >
              {getPaletteShortcutLabel()}
            </button>
          )
        ) : null}
        {onCollapseSidebar ? (
          <button
            type="button"
            data-testid="sidebar-collapse-button"
            aria-label="Collapse sidebar"
            onClick={onCollapseSidebar}
            className="touch-target state-transition -mr-2 flex items-center justify-center rounded-xl text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
          >
            <SidebarIcon size={20} />
          </button>
        ) : null}
        {onClose ? (
          <button
            type="button"
            aria-label="Close menu"
            onClick={onClose}
            className="touch-target state-transition -mr-2 flex items-center justify-center rounded-xl text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)]"
          >
            <CloseIcon />
          </button>
        ) : null}
      </div>
      <nav aria-label="Sessions" className="min-h-0 flex-1 overflow-y-auto p-2">
        {backendFilterOptions && backendFilterOptions.length > 1 && onSelectBackendFilter ? (
          <fieldset
            aria-label="Filter by backend"
            data-testid="backend-filter-bar"
            className="mb-2 flex flex-wrap gap-1 border-0 p-0 px-1"
          >
            <button
              type="button"
              data-testid="backend-filter-all"
              aria-pressed={selectedBackendFilter === null}
              onClick={() => onSelectBackendFilter(null)}
              className={`rounded-lg px-2 py-1 text-xs font-medium transition-colors ${
                selectedBackendFilter === null
                  ? "bg-[var(--surface-subtle)] text-[var(--text-primary)]"
                  : "text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
              }`}
            >
              All
            </button>
            {backendFilterOptions.map((opt) => {
              const selected = selectedBackendFilter === opt.backendId;
              return (
                <button
                  key={opt.backendId}
                  type="button"
                  data-testid={`backend-filter-${opt.backendId}`}
                  data-connection-state={opt.connectionState}
                  aria-pressed={selected}
                  onClick={() => onSelectBackendFilter(selected ? null : opt.backendId)}
                  className={`inline-flex max-w-full items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-medium transition-colors ${
                    selected
                      ? "bg-[var(--surface-subtle)] text-[var(--text-primary)]"
                      : "text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {opt.connectionState !== "live" ? (
                    <>
                      <span
                        aria-hidden="true"
                        className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                          opt.connectionState === "unreachable"
                            ? "bg-[var(--attention)]"
                            : "bg-[var(--text-muted)]"
                        }`}
                      />
                      <span className="sr-only">{CONNECTION_LABEL[opt.connectionState]} </span>
                    </>
                  ) : null}
                  <span className="truncate">{opt.displayName}</span>
                </button>
              );
            })}
          </fieldset>
        ) : null}
        {hasMultipleSessions || ordered.archived.length > 0 || canCreateSession ? (
          <SessionGroups
            ordered={ordered}
            activeSessionId={activeSessionId}
            activeBackendId={activeBackendId}
            showBackendLabel={showBackendLabel}
            metadataVisibility={metadataVisibility}
            onSelect={onSelect}
            onTogglePin={onTogglePin}
            canRenameSession={canRenameSession}
            canArchiveSession={canArchiveSession}
            canDeleteSession={canDeleteSession}
            onRenameSession={onRenameSession}
            onArchiveSession={onArchiveSession}
            onRestoreSession={onRestoreSession}
            onDeleteSession={onDeleteSession}
          />
        ) : null}
      </nav>
      <div className="sticky bottom-0 shrink-0 border-t border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-2">
        {indexCount > 0 && onOpenArtifactIndex ? (
          <button
            type="button"
            data-testid="nav-artifact-index-button"
            aria-label={indexAriaLabel}
            onClick={onOpenArtifactIndex}
            className="touch-target state-transition flex w-full items-center gap-2 rounded-xl px-2.5 text-left text-sm font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
          >
            <LayersIcon size={18} />
            <span className="flex-1">{indexLabel}</span>
            <span className="text-xs font-normal text-[var(--text-muted)]">{indexCount}</span>
          </button>
        ) : null}
        <button
          type="button"
          data-testid="open-settings-button"
          aria-label="Settings"
          onClick={onOpenSettings}
          className="touch-target state-transition flex w-full items-center gap-2 rounded-xl px-2.5 text-left text-sm font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
        >
          <SettingsIcon size={18} />
          <span className="flex-1">Settings</span>
          <span
            data-testid="nav-connection-status"
            className="text-xs font-normal text-[var(--text-muted)]"
          >
            {CONNECTION_LABEL[status]}
          </span>
        </button>
      </div>
    </>
  );
}

export interface SessionSidebarProps extends Omit<NavContentProps, "onClose"> {
  visualState?: "open" | "closed";
  skipInitialEnter?: boolean;
}

/** Collapsible desktop sidebar with horizontal slide/fade transition. */
export function SessionSidebar({
  visualState = "open",
  skipInitialEnter = false,
  ...props
}: SessionSidebarProps) {
  const effectiveVisualState = useEnterTransition(visualState, skipInitialEnter);

  return (
    <aside
      data-region="session-sidebar"
      data-state={effectiveVisualState}
      aria-label="Navigation"
      aria-hidden={effectiveVisualState === "closed" || undefined}
      className={`sidebar-panel hidden md:flex md:shrink-0 md:flex-col border-r border-[var(--border-subtle)] bg-[var(--surface-canvas)] ${
        effectiveVisualState === "closed" ? "pointer-events-none" : ""
      }`}
    >
      <NavContent {...props} />
    </aside>
  );
}
