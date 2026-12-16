import {
  memo,
  type RefObject,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { createInteractiveDragHandlers } from "../lib/gestures";
import { useAnimatedPresence } from "../lib/motion";
import { filterSessions, type OrderedSessions, type SessionListItem } from "../lib/sessions";
import type { ConnectionState } from "../state/reducer";
import { CloseIcon, LayersIcon, SettingsIcon, SidebarIcon } from "./Icons";

interface SessionListProps {
  ordered: OrderedSessions;
  activeSessionId: string;
  onSelect: (sessionId: string) => void;
  onTogglePin: (sessionId: string) => void;
}

const SessionRow = memo(function SessionRow({
  item,
  active,
  onSelect,
  onTogglePin,
}: {
  item: SessionListItem;
  active: boolean;
  onSelect: (sessionId: string) => void;
  onTogglePin: (sessionId: string) => void;
}) {
  const { session, pinned, needsYouCount } = item;
  const working = session.status === "working";
  const unread = session.unread_count;

  return (
    <div
      data-testid="session-row"
      data-session-id={session.id}
      data-pinned={pinned ? "true" : "false"}
      data-status={session.status}
      className={`group flex items-center gap-1 rounded-xl pr-1 ${
        active
          ? "bg-[var(--surface-subtle)] text-[var(--text-primary)]"
          : "text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
      }`}
    >
      <button
        type="button"
        aria-current={active ? "page" : undefined}
        onClick={() => onSelect(session.id)}
        className="touch-target flex min-w-0 flex-1 items-center gap-2 rounded-xl px-2.5 py-2 text-left text-sm font-medium"
      >
        <span
          data-testid="session-activity-dot"
          data-active={working ? "true" : "false"}
          aria-hidden="true"
          className={`h-2 w-2 shrink-0 rounded-full ${
            working ? "bg-[var(--accent)]" : "bg-transparent"
          }`}
        />
        {working ? <span className="sr-only">Running</span> : null}
        <span className="min-w-0 flex-1 truncate">{session.title || session.id}</span>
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

      <button
        type="button"
        data-testid="session-pin-button"
        aria-label={pinned ? `Unpin ${session.title}` : `Pin ${session.title}`}
        aria-pressed={pinned}
        onClick={(event) => {
          event.stopPropagation();
          onTogglePin(session.id);
        }}
        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-xs transition-opacity ${
          pinned
            ? "text-[var(--accent)] opacity-100"
            : "text-[var(--text-muted)] opacity-60 hover:opacity-100 md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100"
        }`}
      >
        <svg
          width="14"
          height="14"
          viewBox="0 0 16 16"
          fill={pinned ? "currentColor" : "none"}
          stroke="currentColor"
          strokeWidth="1.5"
          aria-hidden="true"
        >
          <path d="M9.5 2.5L13.5 6.5L11 9L11.5 12L8 8.5L3.5 13L3 12.5L7.5 8L4 4.5L7 5L9.5 2.5Z" />
        </svg>
      </button>
    </div>
  );
});

function SessionGroups({ ordered, activeSessionId, onSelect, onTogglePin }: SessionListProps) {
  const showGroupLabels = ordered.pinned.length > 0 && ordered.recent.length > 0;
  return (
    <div className="flex flex-col gap-3">
      {ordered.pinned.length > 0 ? (
        <section
          aria-label="Pinned sessions"
          data-session-group="pinned"
          className="flex flex-col gap-0.5"
        >
          {showGroupLabels ? (
            <div className="px-2.5 pb-1 text-xs font-medium text-[var(--text-muted)]">Pinned</div>
          ) : null}
          {ordered.pinned.map((item) => (
            <SessionRow
              key={item.session.id}
              item={item}
              active={item.session.id === activeSessionId}
              onSelect={onSelect}
              onTogglePin={onTogglePin}
            />
          ))}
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
          {ordered.recent.map((item) => (
            <SessionRow
              key={item.session.id}
              item={item}
              active={item.session.id === activeSessionId}
              onSelect={onSelect}
              onTogglePin={onTogglePin}
            />
          ))}
        </section>
      ) : null}
    </div>
  );
}

interface NavContentProps extends SessionListProps {
  hasMultipleSessions: boolean;
  status: ConnectionState;
  artifactCount?: number;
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

function NavContent({
  hasMultipleSessions,
  status,
  artifactCount = 0,
  onOpenArtifactIndex,
  ordered,
  activeSessionId,
  onSelect,
  onTogglePin,
  onOpenPalette,
  onOpenSettings,
  onCollapseSidebar,
  onClose,
}: NavContentProps) {
  return (
    <>
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] px-3">
        <img src="/icons/icon.svg" alt="" className="h-6 w-6 rounded-md" />
        <span className="min-w-0 flex-1 truncate text-sm font-semibold text-[var(--text-primary)]">
          Unharness
        </span>
        {hasMultipleSessions ? (
          <button
            type="button"
            data-testid="open-cmd-k"
            aria-label="Switch session"
            onClick={onOpenPalette}
            className="rounded-lg border border-[var(--border-subtle)] px-2 py-0.5 font-mono text-xs text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
          >
            ⌘K
          </button>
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
        {hasMultipleSessions ? (
          <SessionGroups
            ordered={ordered}
            activeSessionId={activeSessionId}
            onSelect={onSelect}
            onTogglePin={onTogglePin}
          />
        ) : null}
      </nav>
      <div className="sticky bottom-0 shrink-0 border-t border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-2">
        {artifactCount > 0 && onOpenArtifactIndex ? (
          <button
            type="button"
            data-testid="nav-artifact-index-button"
            aria-label="Session artifacts"
            onClick={onOpenArtifactIndex}
            className="touch-target state-transition flex w-full items-center gap-2 rounded-xl px-2.5 text-left text-sm font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
          >
            <LayersIcon size={18} />
            <span className="flex-1">Artifacts</span>
            <span className="text-xs font-normal text-[var(--text-muted)]">{artifactCount}</span>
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

export interface SessionSidebarProps extends Omit<NavContentProps, "onClose"> {}

/** Collapsible desktop sidebar; the caller renders it only while open. */
export function SessionSidebar(props: SessionSidebarProps) {
  return (
    <aside
      data-region="session-sidebar"
      aria-label="Navigation"
      className="hidden md:flex md:w-60 md:shrink-0 md:flex-col border-r border-[var(--border-subtle)] bg-[var(--surface-canvas)]"
    >
      <NavContent {...props} />
    </aside>
  );
}

export interface DrawerDragHandle {
  beginOpenDrag: () => void;
  updateOpenDrag: (offsetPx: number, progress: number) => void;
  endOpenDrag: (committed: boolean) => void;
  getDrawerWidth: () => number;
}

const DEFAULT_DRAWER_WIDTH_PX = 288;

export interface SessionDrawerProps extends Omit<NavContentProps, "onClose" | "onCollapseSidebar"> {
  open: boolean;
  onClose: () => void;
  dragHandleRef?: RefObject<DrawerDragHandle | null>;
}

export function SessionDrawer({
  open,
  onClose,
  onSelect,
  onOpenSettings,
  onOpenArtifactIndex,
  dragHandleRef,
  ...rest
}: SessionDrawerProps) {
  const [openDragging, setOpenDragging] = useState(false);
  const { mounted, visible } = useAnimatedPresence(open || openDragging);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const backdropRef = useRef<HTMLButtonElement | null>(null);
  const pendingOpenDragRef = useRef<{ offsetPx: number; progress: number } | null>(null);

  const getDrawerWidth = useCallback(() => {
    const measured = panelRef.current?.getBoundingClientRect().width;
    if (measured && measured > 0) return measured;
    if (typeof window !== "undefined") {
      return Math.min(DEFAULT_DRAWER_WIDTH_PX, Math.round(window.innerWidth * 0.85));
    }
    return DEFAULT_DRAWER_WIDTH_PX;
  }, []);

  const applyDragStyles = useCallback((translateX: number, backdropOpacity: number) => {
    const panel = panelRef.current;
    const backdrop = backdropRef.current;
    if (panel) {
      panel.dataset.dragging = "true";
      panel.style.transform = `translate3d(${translateX}px, 0, 0)`;
    }
    if (backdrop) {
      backdrop.dataset.dragging = "true";
      backdrop.style.opacity = String(backdropOpacity);
    }
  }, []);

  const clearDragStyles = useCallback(() => {
    const panel = panelRef.current;
    const backdrop = backdropRef.current;
    if (panel) {
      delete panel.dataset.dragging;
      panel.style.transform = "";
    }
    if (backdrop) {
      delete backdrop.dataset.dragging;
      backdrop.style.opacity = "";
    }
  }, []);

  useLayoutEffect(() => {
    if (!mounted || !pendingOpenDragRef.current) return;
    const { offsetPx, progress } = pendingOpenDragRef.current;
    const width = getDrawerWidth();
    applyDragStyles(Math.min(0, -width + offsetPx), progress);
  }, [applyDragStyles, getDrawerWidth, mounted]);

  useImperativeHandle(
    dragHandleRef,
    () => ({
      beginOpenDrag() {
        pendingOpenDragRef.current = { offsetPx: 0, progress: 0 };
        flushSync(() => {
          setOpenDragging(true);
        });
      },
      updateOpenDrag(offsetPx: number, progress: number) {
        pendingOpenDragRef.current = { offsetPx, progress };
        const width = getDrawerWidth();
        applyDragStyles(Math.min(0, -width + offsetPx), progress);
      },
      endOpenDrag() {
        pendingOpenDragRef.current = null;
        clearDragStyles();
        setOpenDragging(false);
      },
      getDrawerWidth,
    }),
    [applyDragStyles, clearDragStyles, getDrawerWidth],
  );

  const swipeHandlers = useMemo(
    () =>
      createInteractiveDragHandlers({
        axis: "x",
        direction: "negative",
        getMaxDistance: getDrawerWidth,
        minFlickDistance: 56,
        onDragStart: () => {
          applyDragStyles(0, 1);
        },
        onDragMove: (offsetPx, progress) => {
          applyDragStyles(-offsetPx, 1 - progress);
        },
        onDragEnd: (committed) => {
          clearDragStyles();
          if (committed) {
            onClose();
          }
        },
      }),
    [applyDragStyles, clearDragStyles, getDrawerWidth, onClose],
  );

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, onClose]);

  if (!mounted) return null;

  const visualState = open && visible ? "open" : "closed";

  return (
    <div
      data-region="nav-drawer"
      data-state={visualState}
      role="dialog"
      aria-modal="true"
      aria-label="Menu"
      {...swipeHandlers}
      className="fixed inset-0 z-40 flex md:hidden"
    >
      <button
        ref={backdropRef}
        type="button"
        aria-label="Close menu"
        data-state={visualState}
        onClick={onClose}
        className="drawer-backdrop fixed inset-0 bg-black/40"
      />
      <div
        ref={panelRef}
        data-state={visualState}
        className="drawer-panel relative z-10 flex h-full w-72 max-w-[85vw] flex-col border-r border-[var(--border-subtle)] bg-[var(--surface-canvas)] shadow-xl"
        style={{
          paddingTop: "env(safe-area-inset-top)",
          paddingBottom: "env(safe-area-inset-bottom)",
          paddingLeft: "env(safe-area-inset-left)",
        }}
      >
        <NavContent
          {...rest}
          onClose={onClose}
          onSelect={(id) => {
            onSelect(id);
            onClose();
          }}
          onOpenSettings={() => {
            onOpenSettings();
            onClose();
          }}
          onOpenArtifactIndex={
            onOpenArtifactIndex
              ? () => {
                  onOpenArtifactIndex();
                  onClose();
                }
              : undefined
          }
        />
      </div>
    </div>
  );
}

export interface SessionPaletteProps {
  open: boolean;
  ordered: OrderedSessions;
  activeSessionId: string;
  artifactCount?: number;
  onOpenArtifactIndex?: () => void;
  onSelect: (sessionId: string) => void;
  onClose: () => void;
}

export function SessionPalette({
  open,
  ordered,
  activeSessionId,
  artifactCount = 0,
  onOpenArtifactIndex,
  onSelect,
  onClose,
}: SessionPaletteProps) {
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const filtered = useMemo(() => filterSessions(ordered.all, query), [ordered.all, query]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    const activeIdx = ordered.all.findIndex((item) => item.session.id === activeSessionId);
    setSelectedIndex(Math.max(activeIdx, 0));
    queueMicrotask(() => inputRef.current?.focus());
  }, [open, ordered.all, activeSessionId]);

  useEffect(() => {
    setSelectedIndex((prev) => (filtered.length === 0 ? 0 : Math.min(prev, filtered.length - 1)));
  }, [filtered.length]);

  if (!open) return null;

  const commitSelection = (index: number) => {
    const target = filtered[index];
    if (!target) return;
    onSelect(target.session.id);
    onClose();
  };

  return (
    <div
      data-testid="session-palette"
      role="dialog"
      aria-modal="true"
      aria-label="Switch session"
      className="fixed inset-0 z-50 flex items-start justify-center px-4 pt-[15vh]"
    >
      <button
        type="button"
        aria-label="Close session switcher"
        onClick={onClose}
        className="fixed inset-0 bg-black/40"
      />
      <div className="relative z-10 w-full max-w-md overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] shadow-2xl">
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-expanded="true"
          aria-controls="session-palette-list"
          aria-label="Filter sessions"
          data-testid="session-palette-input"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setSelectedIndex(0);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              onClose();
              return;
            }
            if (event.key === "ArrowDown") {
              event.preventDefault();
              setSelectedIndex((prev) =>
                filtered.length === 0 ? 0 : (prev + 1) % filtered.length,
              );
              return;
            }
            if (event.key === "ArrowUp") {
              event.preventDefault();
              setSelectedIndex((prev) =>
                filtered.length === 0 ? 0 : (prev - 1 + filtered.length) % filtered.length,
              );
              return;
            }
            if (event.key === "Enter") {
              event.preventDefault();
              commitSelection(selectedIndex);
            }
          }}
          placeholder="Switch session…"
          className="w-full border-b border-[var(--border-subtle)] bg-transparent px-4 py-3 text-base text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]"
        />
        <div id="session-palette-list" role="listbox" className="max-h-72 overflow-y-auto p-1.5">
          {filtered.map((item, idx) => {
            const isSelected = idx === selectedIndex;
            const working = item.session.status === "working";
            return (
              <button
                key={item.session.id}
                type="button"
                role="option"
                aria-selected={isSelected}
                data-testid="session-palette-option"
                data-session-id={item.session.id}
                onMouseEnter={() => setSelectedIndex(idx)}
                onClick={() => commitSelection(idx)}
                className={`flex w-full items-center gap-2 rounded-xl px-3 py-2.5 text-left text-sm font-medium ${
                  isSelected
                    ? "bg-[var(--surface-subtle)] text-[var(--text-primary)]"
                    : "text-[var(--text-secondary)]"
                }`}
              >
                <span
                  className={`h-2 w-2 shrink-0 rounded-full ${
                    working ? "bg-[var(--accent)]" : "bg-transparent"
                  }`}
                />
                <span className="min-w-0 flex-1 truncate">
                  {item.session.title || item.session.id}
                </span>
                {item.pinned ? <span className="text-xs text-[var(--accent)]">Pinned</span> : null}
                {item.needsYouCount > 0 ? (
                  <span className="inline-flex shrink-0 items-center rounded-full bg-[var(--attention-subtle)] px-1.5 py-0.5 text-xs font-semibold text-[var(--attention)]">
                    {item.needsYouCount}
                  </span>
                ) : null}
                {item.session.unread_count > 0 ? (
                  <span className="inline-flex shrink-0 items-center rounded-full bg-[var(--accent-subtle)] px-1.5 py-0.5 text-xs font-medium text-[var(--accent)]">
                    {item.session.unread_count}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
        {artifactCount > 0 && onOpenArtifactIndex ? (
          <div className="border-t border-[var(--border-subtle)] p-1.5">
            <button
              type="button"
              data-testid="palette-artifact-index-button"
              onClick={() => {
                onClose();
                onOpenArtifactIndex();
              }}
              className="touch-target state-transition flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
            >
              <LayersIcon size={16} />
              <span className="flex-1">Session artifacts</span>
              <span className="text-xs font-normal text-[var(--text-muted)]">{artifactCount}</span>
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
