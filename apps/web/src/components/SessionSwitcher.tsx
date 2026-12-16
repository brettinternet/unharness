import { memo } from "react";
import type { OrderedSessions, SessionListItem } from "../lib/sessions";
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

export interface NavContentProps extends SessionListProps {
  hasMultipleSessions: boolean;
  status: ConnectionState;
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
  artifactCount = 0,
  linkCount = 0,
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
