import { memo, useCallback, useEffect, useRef, useState } from "react";
import type { ConnectionState } from "../state/store";
import { LayersIcon, MenuIcon, SearchIcon, SidebarIcon, WaveformIcon } from "./Icons";

export interface ShellHeaderProps {
  sessionKey?: string;
  headerTitle: string;
  unreadCount: number;
  connectionState: ConnectionState;
  sidebarOpen: boolean;
  otherSessionAttention: { attention: number; unread: number };
  sessionIndexCount: number;
  sessionIndexLabel: string;
  artifactIndexOpen: boolean;
  searchOpen: boolean;
  canRename?: boolean;
  onRename?: (nextTitle: string) => void | Promise<void>;
  canLiveVoice?: boolean;
  liveVoiceActive?: boolean;
  remoteLiveCall?: boolean;
  onStartLiveVoice?: () => void;
  onNavClick: () => void;
  onToggleArtifactIndex: () => void;
  onToggleSearch: () => void;
}

export const ShellHeader = memo(function ShellHeader({
  sessionKey,
  headerTitle,
  unreadCount,
  connectionState,
  sidebarOpen,
  otherSessionAttention,
  sessionIndexCount,
  sessionIndexLabel,
  artifactIndexOpen,
  searchOpen,
  canRename = false,
  onRename,
  canLiveVoice = false,
  liveVoiceActive = false,
  remoteLiveCall = false,
  onStartLiveVoice,
  onNavClick,
  onToggleArtifactIndex,
  onToggleSearch,
}: ShellHeaderProps) {
  const [editing, setEditing] = useState(false);
  const [draftTitle, setDraftTitle] = useState(headerTitle);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const doneRef = useRef(false);

  // Cancel inline editing whenever the active session changes or rename capability turns off.
  useEffect(() => {
    setEditing(false);
    setDraftTitle(headerTitle);
  }, [sessionKey]);

  useEffect(() => {
    if (!canRename) {
      setEditing(false);
    }
  }, [canRename]);

  useEffect(() => {
    if (!editing) {
      setDraftTitle(headerTitle);
      return;
    }
    doneRef.current = false;
    queueMicrotask(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
  }, [editing, headerTitle]);

  const startEditing = useCallback(() => {
    if (!canRename || !onRename) return;
    setDraftTitle(headerTitle);
    setEditing(true);
  }, [canRename, headerTitle, onRename]);

  const cancelEditing = useCallback(() => {
    if (doneRef.current) return;
    doneRef.current = true;
    setEditing(false);
    setDraftTitle(headerTitle);
    queueMicrotask(() => buttonRef.current?.focus());
  }, [headerTitle]);

  const commitEditing = useCallback(() => {
    if (doneRef.current) return;
    doneRef.current = true;
    setEditing(false);
    const trimmed = draftTitle.trim();
    if (trimmed.length > 0 && trimmed !== headerTitle) {
      void onRename?.(trimmed);
    } else {
      setDraftTitle(headerTitle);
    }
  }, [draftTitle, headerTitle, onRename]);

  return (
    <header className="sticky top-0 z-10 h-12 shrink-0 border-b border-[var(--border-subtle)] bg-[var(--surface-canvas)]">
      <div className="mx-auto flex h-full w-full max-w-[var(--column-max-width)] items-center gap-2 px-3 sm:px-4">
        <button
          type="button"
          data-testid="nav-drawer-button"
          aria-label="Open menu"
          onClick={onNavClick}
          className={`touch-target state-transition relative -ml-2 flex shrink-0 items-center justify-center rounded-xl px-2 text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)] ${
            sidebarOpen ? "md:hidden" : ""
          }`}
        >
          <MenuIcon size={20} className="md:hidden" />
          <SidebarIcon size={20} className="hidden md:block" />
          {otherSessionAttention.attention > 0 ? (
            <span className="absolute right-1.5 top-2 h-2 w-2 rounded-full bg-[var(--attention)] md:hidden" />
          ) : otherSessionAttention.unread > 0 ? (
            <span className="absolute right-1.5 top-2 h-2 w-2 rounded-full bg-[var(--accent)] md:hidden" />
          ) : null}
        </button>
        <div className="flex min-w-0 flex-1 items-center gap-2" data-unread-count={unreadCount}>
          {editing && canRename && onRename ? (
            <form
              className="min-w-0 flex-1"
              onSubmit={(event) => {
                event.preventDefault();
                commitEditing();
              }}
            >
              <input
                ref={inputRef}
                type="text"
                data-testid="header-title-input"
                aria-label="Session title"
                maxLength={200}
                value={draftTitle}
                onChange={(event) => setDraftTitle(event.target.value)}
                onBlur={commitEditing}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    event.preventDefault();
                    event.stopPropagation();
                    cancelEditing();
                  }
                }}
                className="min-h-9 w-full min-w-0 rounded-lg border border-[var(--accent)] bg-[var(--surface-canvas)] px-2 text-base font-semibold leading-[var(--leading-ui)] text-[var(--text-primary)] outline-none"
              />
            </form>
          ) : canRename && onRename ? (
            <h1 className="min-w-0 truncate text-base font-semibold leading-[var(--leading-ui)]">
              <button
                ref={buttonRef}
                type="button"
                data-testid="header-title-button"
                aria-label={`Rename session: ${headerTitle}`}
                onClick={startEditing}
                className="state-transition -mx-1.5 block max-w-full truncate rounded-lg px-1.5 py-1 text-left hover:bg-[var(--surface-subtle)]"
              >
                {headerTitle}
              </button>
            </h1>
          ) : (
            <h1 className="truncate text-base font-semibold leading-[var(--leading-ui)]">
              {headerTitle}
            </h1>
          )}
          {unreadCount > 0 ? (
            <span
              role="status"
              data-testid="unread-badge"
              aria-label={`${unreadCount} unread`}
              className="inline-flex shrink-0 items-center rounded-full bg-[var(--accent-subtle)] px-2 py-0.5 text-xs font-medium text-[var(--accent)]"
            >
              {unreadCount}
            </span>
          ) : null}
          {connectionState === "reconnecting" ? (
            <span
              role="status"
              aria-label="Reconnecting"
              className="inline-block h-2 w-2 shrink-0 rounded-full bg-[var(--text-muted)]"
            />
          ) : null}
        </div>
        <div className="-mr-2 ml-auto flex shrink-0 items-center">
          {canLiveVoice && onStartLiveVoice ? (
            <button
              type="button"
              data-testid="header-live-voice-button"
              aria-label={
                liveVoiceActive
                  ? "Live Voice active"
                  : remoteLiveCall
                    ? "Take over Live Voice"
                    : "Start Live Voice"
              }
              aria-pressed={liveVoiceActive}
              onClick={onStartLiveVoice}
              className={`touch-target state-transition flex shrink-0 items-center justify-center rounded-xl px-2 ${
                liveVoiceActive
                  ? "text-[var(--accent)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
              }`}
            >
              <WaveformIcon size={18} />
            </button>
          ) : null}
          {sessionIndexCount > 0 ? (
            <button
              type="button"
              data-testid="artifact-index-button"
              aria-label={sessionIndexLabel}
              aria-expanded={artifactIndexOpen}
              onClick={onToggleArtifactIndex}
              className="touch-target state-transition flex shrink-0 items-center justify-center gap-1 rounded-xl px-2 text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
            >
              <LayersIcon size={18} />
              <span className="text-xs font-medium">{sessionIndexCount}</span>
            </button>
          ) : null}
          <button
            type="button"
            data-testid="thread-search-button"
            aria-label="Search thread"
            aria-expanded={searchOpen}
            onClick={onToggleSearch}
            className="touch-target state-transition flex shrink-0 items-center justify-center rounded-xl px-2 text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
          >
            <SearchIcon size={18} />
          </button>
        </div>
      </div>
    </header>
  );
});
