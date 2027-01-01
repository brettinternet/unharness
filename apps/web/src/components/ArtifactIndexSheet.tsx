import {
  Fragment,
  memo,
  type TouchEvent as ReactTouchEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  filterSessionArtifacts,
  filterSessionLinks,
  groupEntriesByRecency,
  type SessionArtifactEntry,
  type SessionLinkEntry,
  splitEntriesByEphemeral,
  splitLinksByRecency,
} from "../lib/artifact-index";
import { openExternalLinkInNewTab } from "../lib/external-link";
import { useFocusTrap } from "../lib/focus-trap";
import { formatByteSize } from "../lib/format";
import { readElementTransformOffset } from "../lib/gestures";
import { useEnterTransition } from "../lib/motion";
import {
  attachNonPassiveTouchMoveGuard,
  attachScrollableSheetDragGuard,
  computeSheetDetentDragFrame,
  computeSheetDetentPanelTranslateY,
  resolveSheetDetentOutcome,
  type SheetDetent,
  type SheetDetentMetrics,
} from "../lib/sheet-touch";
import type { ArtifactRef } from "../lib/timeline";
import { isCoarsePointerDevice } from "../lib/touch-feedback";
import { CloseIcon } from "./Icons";
import type { OpenArtifactFn } from "./InlineArtifactPreview";

const EMPTY_LINKS: readonly SessionLinkEntry[] = [];
const DEFAULT_DETENT_DVH = 58;
const EXPANDED_DETENT_DVH = 90;
const DRAG_SLOP_PX = 8;

function isMobileSheetViewport(): boolean {
  return typeof window !== "undefined" && !window.matchMedia("(min-width: 768px)").matches;
}

function readSheetMetrics(panel: HTMLDivElement | null): SheetDetentMetrics {
  const vh =
    typeof window !== "undefined"
      ? Math.max(window.innerHeight, window.visualViewport?.height ?? 0)
      : 844;
  let expandedPx = Math.round((vh * EXPANDED_DETENT_DVH) / 100);
  if (panel && panel.offsetHeight > 0) {
    const marginBottom = Number.parseFloat(getComputedStyle(panel).marginBottom);
    const skirtPx = Number.isFinite(marginBottom) && marginBottom < 0 ? -marginBottom : 0;
    const measured = Math.round(panel.offsetHeight - skirtPx);
    if (measured > 0) {
      expandedPx = measured;
    }
  }
  const defaultPx = Math.min(expandedPx, Math.round((vh * DEFAULT_DETENT_DVH) / 100));
  return { defaultPx, expandedPx };
}

const KIND_LABELS: Record<ArtifactRef["kind"], string> = {
  markdown: "Markdown",
  html: "HTML",
  svg: "SVG",
  diff: "Diff",
  image: "Image",
  json: "JSON",
  text: "Text",
  draft: "Draft",
  card: "Card",
  handoff: "Handoff",
};

export type ArtifactIndexTab = "artifacts" | "links";

export interface ArtifactIndexSheetProps {
  open: boolean;
  /** Compositor transition state (`"open"` / `"closed"`). Defaults to `"open"` when `open` is true. */
  visualState?: "open" | "closed";
  entries: readonly SessionArtifactEntry[];
  links?: readonly SessionLinkEntry[];
  onOpenArtifact: OpenArtifactFn;
  onJumpToRow: (rowKey: string) => void;
  onClose: () => void;
}

export const ArtifactIndexSheet = memo(function ArtifactIndexSheet({
  open,
  visualState,
  entries,
  links = EMPTY_LINKS,
  onOpenArtifact,
  onJumpToRow,
  onClose,
}: ArtifactIndexSheetProps) {
  const hasArtifacts = entries.length > 0;
  const hasLinks = links.length > 0;
  const hasBoth = hasArtifacts && hasLinks;

  const [tab, setTab] = useState<ArtifactIndexTab>(() => (hasArtifacts ? "artifacts" : "links"));
  const [query, setQuery] = useState("");
  const [detent, setDetent] = useState<SheetDetent>("default");
  const [showOlderLinks, setShowOlderLinks] = useState(false);
  const [showEphemeralArtifacts, setShowEphemeralArtifacts] = useState(false);
  const [showEphemeralLinks, setShowEphemeralLinks] = useState(false);
  const [expandedGroups, setExpandedGroups] = useState<ReadonlySet<string>>(() => new Set());

  const toggleGroupExpanded = useCallback((groupKey: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(groupKey)) {
        next.delete(groupKey);
      } else {
        next.add(groupKey);
      }
      return next;
    });
  }, []);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const backdropRef = useRef<HTMLButtonElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const backdropGuardCleanupRef = useRef<(() => void) | null>(null);
  const headerGuardCleanupRef = useRef<(() => void) | null>(null);
  const listGuardCleanupRef = useRef<(() => void) | null>(null);
  const suppressHandleClickRef = useRef(false);
  const wasOpenRef = useRef(false);
  const dragRef = useRef<{
    active: boolean;
    fromList: boolean;
    locked: boolean;
    startX: number;
    startY: number;
    lastY: number;
    lastTs: number;
    velocityY: number;
    startHeightPx: number;
    startDetent: SheetDetent;
    metrics: SheetDetentMetrics;
  } | null>(null);

  const handleClose = useCallback(() => {
    inputRef.current?.blur();
    onClose();
  }, [onClose]);

  const activeTab: ArtifactIndexTab = hasBoth
    ? tab
    : hasArtifacts
      ? "artifacts"
      : hasLinks
        ? "links"
        : "artifacts";

  const setBackdropRef = useCallback((node: HTMLButtonElement | null) => {
    backdropGuardCleanupRef.current?.();
    backdropGuardCleanupRef.current = null;
    backdropRef.current = node;
    if (node) {
      backdropGuardCleanupRef.current = attachNonPassiveTouchMoveGuard(node);
    }
  }, []);

  const setHeaderDragRef = useCallback((node: HTMLDivElement | null) => {
    headerGuardCleanupRef.current?.();
    headerGuardCleanupRef.current = null;
    if (node) {
      headerGuardCleanupRef.current = attachNonPassiveTouchMoveGuard(node, isMobileSheetViewport);
    }
  }, []);

  const setListRef = useCallback((node: HTMLDivElement | null) => {
    listGuardCleanupRef.current?.();
    listGuardCleanupRef.current = null;
    listRef.current = node;
    if (node) {
      listGuardCleanupRef.current = attachScrollableSheetDragGuard(node, isMobileSheetViewport);
    }
  }, []);

  const clearDragStyles = useCallback(() => {
    const panel = containerRef.current;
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

  const beginDetentDrag = useCallback(
    (event: ReactTouchEvent<HTMLElement>, fromList: boolean) => {
      event.stopPropagation();
      if (!open || !isMobileSheetViewport() || event.touches.length !== 1) return;
      if (fromList && (listRef.current?.scrollTop ?? 0) > 0) return;
      const touch = event.touches[0];
      if (!touch) return;
      const panel = containerRef.current;
      const metrics = readSheetMetrics(panel);
      const liveTranslateY = readElementTransformOffset(panel, "y");
      const startHeightPx = panel
        ? Math.max(0, metrics.expandedPx - liveTranslateY)
        : detent === "expanded"
          ? metrics.expandedPx
          : metrics.defaultPx;
      dragRef.current = {
        active: true,
        fromList,
        locked: false,
        startX: touch.clientX,
        startY: touch.clientY,
        lastY: touch.clientY,
        lastTs: performance.now(),
        velocityY: 0,
        startHeightPx,
        startDetent: detent,
        metrics,
      };
    },
    [detent, open],
  );

  const moveDetentDrag = useCallback((event: ReactTouchEvent<HTMLElement>) => {
    event.stopPropagation();
    const drag = dragRef.current;
    if (!drag?.active || event.touches.length !== 1) return;
    const touch = event.touches[0];
    if (!touch) return;

    const dx = touch.clientX - drag.startX;
    const dy = touch.clientY - drag.startY;

    if (!drag.locked) {
      if (Math.abs(dx) > DRAG_SLOP_PX && Math.abs(dx) > Math.abs(dy)) {
        drag.active = false;
        return;
      }
      if (drag.fromList && dy <= 0) {
        drag.active = false;
        return;
      }
      if (Math.abs(dy) < DRAG_SLOP_PX) return;
      drag.locked = true;
      suppressHandleClickRef.current = true;
    }

    const now = performance.now();
    const dt = Math.max(1, now - drag.lastTs);
    drag.velocityY = (touch.clientY - drag.lastY) / dt;
    drag.lastY = touch.clientY;
    drag.lastTs = now;

    const frame = computeSheetDetentDragFrame({
      startHeightPx: drag.startHeightPx,
      dy,
      metrics: drag.metrics,
    });
    const panelTranslateY = computeSheetDetentPanelTranslateY(frame, drag.metrics.expandedPx);

    const panel = containerRef.current;
    const backdrop = backdropRef.current;
    if (panel) {
      panel.dataset.dragging = "true";
      panel.style.transform = `translate3d(0, ${Math.round(panelTranslateY)}px, 0)`;
    }
    if (backdrop) {
      backdrop.dataset.dragging = "true";
      backdrop.style.opacity = String(frame.backdropOpacity);
    }
  }, []);

  const endDetentDrag = useCallback(
    (event: ReactTouchEvent<HTMLElement>) => {
      event.stopPropagation();
      const drag = dragRef.current;
      dragRef.current = null;
      if (!drag?.locked) return;

      const dy = drag.lastY - drag.startY;
      const outcome = resolveSheetDetentOutcome({
        startDetent: drag.startDetent,
        startHeightPx: drag.startHeightPx,
        dy,
        velocityY: drag.velocityY,
        metrics: drag.metrics,
      });

      clearDragStyles();
      if (outcome === "dismiss") {
        handleClose();
      } else {
        setDetent(outcome);
      }

      queueMicrotask(() => {
        suppressHandleClickRef.current = false;
      });
    },
    [clearDragStyles, handleClose],
  );

  const cancelDetentDrag = useCallback(
    (event: ReactTouchEvent<HTMLElement>) => {
      event.stopPropagation();
      const drag = dragRef.current;
      dragRef.current = null;
      if (!drag?.locked) return;
      clearDragStyles();
      suppressHandleClickRef.current = false;
    },
    [clearDragStyles],
  );

  const trimmedQuery = query.trim();
  const { durable: durableArtifacts, ephemeralCount: ephemeralArtifactCount } = useMemo(
    () => splitEntriesByEphemeral(entries),
    [entries],
  );
  const artifactsCappedToDurable =
    trimmedQuery.length === 0 &&
    !showEphemeralArtifacts &&
    durableArtifacts.length > 0 &&
    ephemeralArtifactCount > 0;
  const filteredArtifacts = useMemo(
    () => (artifactsCappedToDurable ? durableArtifacts : filterSessionArtifacts(entries, query)),
    [artifactsCappedToDurable, durableArtifacts, entries, query],
  );
  const artifactGroups = useMemo(
    () => groupEntriesByRecency(filteredArtifacts),
    [filteredArtifacts],
  );

  const { durable: durableLinks, ephemeralCount: ephemeralLinkCount } = useMemo(
    () => splitEntriesByEphemeral(links),
    [links],
  );
  const linksCappedToDurable =
    trimmedQuery.length === 0 &&
    !showEphemeralLinks &&
    durableLinks.length > 0 &&
    ephemeralLinkCount > 0;
  const linkPool = linksCappedToDurable ? durableLinks : links;
  const { recent: recentLinks, olderCount: olderLinkCount } = useMemo(
    () => splitLinksByRecency(linkPool),
    [linkPool],
  );
  const linksCappedToRecent =
    trimmedQuery.length === 0 && !showOlderLinks && recentLinks.length > 0 && olderLinkCount > 0;
  const visibleLinks = useMemo(
    () => (linksCappedToRecent ? recentLinks : filterSessionLinks(linkPool, query)),
    [linkPool, linksCappedToRecent, query, recentLinks],
  );
  const artifactBadgeCount = artifactsCappedToDurable ? durableArtifacts.length : entries.length;
  const linkBadgeCount = linksCappedToDurable ? durableLinks.length : links.length;
  const sessionMedia = useMemo(() => {
    const media: ArtifactRef[] = [];
    for (const entry of entries) {
      if (entry.artifact.kind === "image" || entry.artifact.kind === "svg") {
        media.push(entry.artifact);
      }
      if (entry.olderEntries) {
        for (const older of entry.olderEntries) {
          if (older.artifact.kind === "image" || older.artifact.kind === "svg") {
            media.push(older.artifact);
          }
        }
      }
    }
    return media.reverse();
  }, [entries]);

  useFocusTrap(containerRef, { active: open, focusKey: open ? "open" : "closed" });

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    if (!wasOpenRef.current) {
      wasOpenRef.current = true;
      clearDragStyles();
      setQuery("");
      setDetent("default");
      setShowOlderLinks(false);
      setShowEphemeralArtifacts(false);
      setShowEphemeralLinks(false);
      setExpandedGroups(new Set());
      setTab(hasArtifacts ? "artifacts" : "links");
      if (!isCoarsePointerDevice()) {
        queueMicrotask(() => inputRef.current?.focus());
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        handleClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [clearDragStyles, handleClose, hasArtifacts, open]);

  const targetVisualState = visualState ?? (open ? "open" : "closed");
  const effectiveVisualState = useEnterTransition(targetVisualState);

  if (visualState === undefined && !open) return null;

  const dialogLabel = hasBoth
    ? "Session artifacts and links"
    : activeTab === "links"
      ? "Session links"
      : "Session artifacts";

  return (
    <div
      data-testid="artifact-index"
      data-state={effectiveVisualState}
      data-active-tab={activeTab}
      data-sheet-detent={detent}
      role="dialog"
      aria-modal="true"
      aria-label={dialogLabel}
      aria-hidden={!open || undefined}
      onTouchStart={(event) => event.stopPropagation()}
      onTouchMove={(event) => event.stopPropagation()}
      className={`detent-sheet-overlay z-50 flex items-end justify-center overflow-clip md:items-start md:px-4 md:pt-[12vh] ${
        open ? "" : "pointer-events-none"
      }`}
    >
      <button
        ref={setBackdropRef}
        type="button"
        data-no-touch-press="true"
        data-testid="artifact-index-backdrop"
        data-state={effectiveVisualState}
        aria-label={`Close ${dialogLabel.toLowerCase()}`}
        onClick={handleClose}
        className="sheet-backdrop fixed inset-0 touch-none overscroll-none bg-black/45"
      />
      <div
        ref={containerRef}
        tabIndex={-1}
        data-state={effectiveVisualState}
        data-sheet-detent={detent}
        className="detent-sheet-panel relative z-10 flex w-full max-w-full flex-col overflow-clip rounded-t-2xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] shadow-2xl md:max-w-lg md:rounded-2xl"
      >
        <div
          ref={setHeaderDragRef}
          onTouchStart={(event) => beginDetentDrag(event, false)}
          onTouchMove={moveDetentDrag}
          onTouchEnd={endDetentDrag}
          onTouchCancel={cancelDetentDrag}
          className="shrink-0 touch-none select-none md:touch-auto md:select-auto"
        >
          <button
            type="button"
            data-testid="artifact-index-handle"
            aria-label={detent === "expanded" ? "Collapse drawer" : "Expand drawer"}
            aria-expanded={detent === "expanded"}
            onClick={() => {
              if (suppressHandleClickRef.current) return;
              setDetent((prev) => (prev === "expanded" ? "default" : "expanded"));
            }}
            className="flex w-full items-center justify-center pt-2.5 pb-1 md:hidden"
          >
            <span className="h-1 w-9 rounded-full bg-[var(--border-strong)]" />
          </button>

          <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-2.5">
            {hasBoth ? (
              <div
                role="tablist"
                aria-label="Session index categories"
                className="inline-flex items-center rounded-xl bg-[var(--surface-canvas)] p-0.5 ring-1 ring-[var(--border-subtle)]"
              >
                <button
                  type="button"
                  role="tab"
                  data-testid="artifact-index-tab-artifacts"
                  aria-selected={activeTab === "artifacts"}
                  onClick={() => setTab("artifacts")}
                  className={`state-transition rounded-lg px-2.5 py-1 text-sm font-medium ${
                    activeTab === "artifacts"
                      ? "bg-[var(--surface-elevated)] text-[var(--text-primary)] shadow-xs"
                      : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  Artifacts{" "}
                  <span className="font-normal text-[var(--text-muted)]">
                    ({artifactBadgeCount})
                  </span>
                </button>
                <button
                  type="button"
                  role="tab"
                  data-testid="artifact-index-tab-links"
                  aria-selected={activeTab === "links"}
                  onClick={() => setTab("links")}
                  className={`state-transition rounded-lg px-2.5 py-1 text-sm font-medium ${
                    activeTab === "links"
                      ? "bg-[var(--surface-elevated)] text-[var(--text-primary)] shadow-xs"
                      : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  Links{" "}
                  <span className="font-normal text-[var(--text-muted)]">({linkBadgeCount})</span>
                </button>
              </div>
            ) : (
              <h2 className="text-base font-semibold text-[var(--text-primary)]">
                {activeTab === "links" ? (
                  <>
                    Links{" "}
                    <span className="font-normal text-[var(--text-muted)]">({linkBadgeCount})</span>
                  </>
                ) : (
                  <>
                    Artifacts{" "}
                    <span className="font-normal text-[var(--text-muted)]">
                      ({artifactBadgeCount})
                    </span>
                  </>
                )}
              </h2>
            )}
            <button
              type="button"
              aria-label={`Close ${dialogLabel.toLowerCase()}`}
              data-testid="artifact-index-close"
              onClick={handleClose}
              className="touch-target state-transition -mr-2 flex items-center justify-center rounded-xl text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
            >
              <CloseIcon />
            </button>
          </div>
        </div>

        <div className="shrink-0 border-b border-[var(--border-subtle)] px-3 py-2">
          <input
            ref={inputRef}
            type="text"
            value={query}
            data-testid="artifact-index-filter"
            aria-label={activeTab === "links" ? "Filter session links" : "Filter session artifacts"}
            placeholder={activeTab === "links" ? "Filter links…" : "Filter artifacts…"}
            onFocus={() => {
              if (isMobileSheetViewport() && isCoarsePointerDevice()) {
                setDetent("expanded");
              }
            }}
            onChange={(event) => setQuery(event.target.value)}
            className="w-full rounded-xl bg-[var(--surface-canvas)] px-3 py-2 text-base text-[var(--text-primary)] outline-none ring-1 ring-[var(--border-subtle)] placeholder:text-[var(--text-muted)] focus:ring-[var(--accent)]"
          />
        </div>

        <div
          ref={setListRef}
          onTouchStart={(event) => beginDetentDrag(event, true)}
          onTouchMove={moveDetentDrag}
          onTouchEnd={endDetentDrag}
          onTouchCancel={cancelDetentDrag}
          className="detent-sheet-list min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5"
        >
          {activeTab === "links" ? (
            visibleLinks.length === 0 ? (
              <div className="px-3 py-6 text-center text-sm text-[var(--text-muted)]">
                No matching links
              </div>
            ) : (
              <>
                {visibleLinks.map((link) => {
                  const olderLinks = trimmedQuery.length === 0 ? link.olderEntries : undefined;
                  const totalCount = olderLinks ? 1 + olderLinks.length : 1;
                  const groupKey = `link:${link.href}`;
                  const isExpanded = olderLinks ? expandedGroups.has(groupKey) : false;
                  return (
                    <Fragment key={link.href}>
                      <div
                        data-testid="artifact-index-link-row"
                        data-link-href={link.href}
                        className="flex items-center gap-1 rounded-xl hover:bg-[var(--surface-subtle)]"
                      >
                        <a
                          href={link.href}
                          target="_blank"
                          rel="noopener noreferrer nofollow"
                          data-testid="artifact-index-link-open"
                          onClick={(e) => {
                            openExternalLinkInNewTab(e, link.href);
                            handleClose();
                          }}
                          className="touch-target flex min-w-0 flex-1 items-center gap-2 rounded-xl px-3 py-2 text-left"
                        >
                          <span className="min-w-0 flex-1 truncate text-sm font-medium text-[var(--text-primary)]">
                            {link.label}
                          </span>
                          <span
                            data-testid="artifact-index-link-host"
                            className="shrink-0 rounded-md bg-[var(--surface-canvas)] px-1.5 py-0.5 text-xs text-[var(--text-muted)]"
                          >
                            {link.displayHost}
                          </span>
                        </a>
                        {totalCount > 1 ? (
                          <button
                            type="button"
                            data-testid="artifact-index-coalesced-toggle"
                            aria-expanded={isExpanded}
                            aria-label={`${isExpanded ? "Hide" : "Show"} ${totalCount - 1} earlier ${link.label} links`}
                            onClick={() => toggleGroupExpanded(groupKey)}
                            className="touch-target state-transition shrink-0 rounded-lg bg-[var(--surface-canvas)] px-1.5 py-0.5 font-mono text-xs text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
                          >
                            ×{totalCount}
                          </button>
                        ) : null}
                        <button
                          type="button"
                          data-testid="artifact-index-jump"
                          aria-label={`Jump to ${link.label} in thread`}
                          onClick={() => {
                            handleClose();
                            onJumpToRow(link.rowKey);
                          }}
                          className="touch-target state-transition shrink-0 rounded-xl px-2.5 text-xs font-medium text-[var(--accent)] hover:bg-[var(--accent-subtle)]"
                        >
                          Jump
                        </button>
                      </div>
                      {isExpanded && olderLinks
                        ? olderLinks.map((older) => (
                            <div
                              key={`${older.href}:${older.rowKey}`}
                              data-testid="artifact-index-link-row"
                              data-link-href={older.href}
                              data-coalesced-child="true"
                              className="ml-4 flex items-center gap-1 rounded-xl border-l border-[var(--border-subtle)] pl-1 hover:bg-[var(--surface-subtle)]"
                            >
                              <a
                                href={older.href}
                                target="_blank"
                                rel="noopener noreferrer nofollow"
                                data-testid="artifact-index-link-open"
                                onClick={(e) => {
                                  openExternalLinkInNewTab(e, older.href);
                                  handleClose();
                                }}
                                className="touch-target flex min-w-0 flex-1 items-center gap-2 rounded-xl px-2.5 py-1.5 text-left"
                              >
                                <span className="min-w-0 flex-1 truncate font-mono text-xs text-[var(--text-secondary)]">
                                  {older.href}
                                </span>
                              </a>
                              <button
                                type="button"
                                data-testid="artifact-index-jump"
                                aria-label={`Jump to ${older.label} in thread`}
                                onClick={() => {
                                  handleClose();
                                  onJumpToRow(older.rowKey);
                                }}
                                className="touch-target state-transition shrink-0 rounded-xl px-2.5 text-xs font-medium text-[var(--accent)] hover:bg-[var(--accent-subtle)]"
                              >
                                Jump
                              </button>
                            </div>
                          ))
                        : null}
                    </Fragment>
                  );
                })}
                {linksCappedToRecent || linksCappedToDurable ? (
                  <div className="flex flex-wrap items-center justify-center gap-2 pt-1.5 pb-1">
                    {linksCappedToRecent ? (
                      <button
                        type="button"
                        data-testid="artifact-index-show-older-links"
                        onClick={() => setShowOlderLinks(true)}
                        className="touch-target state-transition rounded-xl px-3 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
                      >
                        Show {olderLinkCount} older
                      </button>
                    ) : null}
                    {linksCappedToDurable ? (
                      <button
                        type="button"
                        data-testid="artifact-index-show-ephemeral-links"
                        onClick={() => setShowEphemeralLinks(true)}
                        className="touch-target state-transition rounded-xl px-3 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
                      >
                        Show {ephemeralLinkCount} ephemeral
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </>
            )
          ) : filteredArtifacts.length === 0 ? (
            <div className="px-3 py-6 text-center text-sm text-[var(--text-muted)]">
              No matching artifacts
            </div>
          ) : (
            <>
              {artifactGroups.map((group) => (
                <Fragment key={group.bucket}>
                  {artifactGroups.length > 1 ? (
                    <div
                      data-testid="artifact-index-group-header"
                      className="px-3 pt-2.5 pb-1 text-xs font-medium text-[var(--text-muted)] first:pt-1"
                    >
                      {group.label}
                    </div>
                  ) : null}
                  {group.items.map(({ artifact, rowKey, olderEntries }) => {
                    const isMedia = artifact.kind === "image" || artifact.kind === "svg";
                    const totalCount = olderEntries ? 1 + olderEntries.length : 1;
                    const groupKey = `art:${artifact.artifactId}`;
                    const isExpanded = olderEntries ? expandedGroups.has(groupKey) : false;
                    return (
                      <Fragment key={artifact.artifactId}>
                        <div
                          data-testid="artifact-index-row"
                          data-artifact-id={artifact.artifactId}
                          data-artifact-kind={artifact.kind}
                          className="flex items-center gap-1 rounded-xl hover:bg-[var(--surface-subtle)]"
                        >
                          <button
                            type="button"
                            data-testid="artifact-index-open"
                            onClick={() => {
                              handleClose();
                              onOpenArtifact(artifact, {
                                fullscreen: isMedia,
                                gallery:
                                  isMedia && sessionMedia.length > 1 ? sessionMedia : undefined,
                              });
                            }}
                            className="touch-target flex min-w-0 flex-1 items-center gap-2 rounded-xl px-3 py-2 text-left"
                          >
                            <span className="min-w-0 flex-1 truncate text-sm font-medium text-[var(--text-primary)]">
                              {artifact.title}
                            </span>
                            <span className="shrink-0 rounded-md bg-[var(--surface-canvas)] px-1.5 py-0.5 text-xs text-[var(--text-muted)]">
                              {KIND_LABELS[artifact.kind] ?? artifact.kind}
                            </span>
                            {artifact.byteSize > 0 ? (
                              <span className="shrink-0 font-mono text-xs text-[var(--text-muted)]">
                                {formatByteSize(artifact.byteSize)}
                              </span>
                            ) : null}
                          </button>
                          {totalCount > 1 ? (
                            <button
                              type="button"
                              data-testid="artifact-index-coalesced-toggle"
                              aria-expanded={isExpanded}
                              aria-label={`${isExpanded ? "Hide" : "Show"} ${totalCount - 1} earlier ${artifact.title} items`}
                              onClick={() => toggleGroupExpanded(groupKey)}
                              className="touch-target state-transition shrink-0 rounded-lg bg-[var(--surface-canvas)] px-1.5 py-0.5 font-mono text-xs text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
                            >
                              ×{totalCount}
                            </button>
                          ) : null}
                          {rowKey ? (
                            <button
                              type="button"
                              data-testid="artifact-index-jump"
                              aria-label={`Jump to ${artifact.title} in thread`}
                              onClick={() => {
                                handleClose();
                                onJumpToRow(rowKey);
                              }}
                              className="touch-target state-transition shrink-0 rounded-xl px-2.5 text-xs font-medium text-[var(--accent)] hover:bg-[var(--accent-subtle)]"
                            >
                              Jump
                            </button>
                          ) : null}
                        </div>
                        {isExpanded && olderEntries
                          ? olderEntries.map((older) => {
                              const olderIsMedia =
                                older.artifact.kind === "image" || older.artifact.kind === "svg";
                              return (
                                <div
                                  key={older.artifact.artifactId}
                                  data-testid="artifact-index-row"
                                  data-artifact-id={older.artifact.artifactId}
                                  data-artifact-kind={older.artifact.kind}
                                  data-coalesced-child="true"
                                  className="ml-4 flex items-center gap-1 rounded-xl border-l border-[var(--border-subtle)] pl-1 hover:bg-[var(--surface-subtle)]"
                                >
                                  <button
                                    type="button"
                                    data-testid="artifact-index-open"
                                    onClick={() => {
                                      handleClose();
                                      onOpenArtifact(older.artifact, {
                                        fullscreen: olderIsMedia,
                                        gallery:
                                          olderIsMedia && sessionMedia.length > 1
                                            ? sessionMedia
                                            : undefined,
                                      });
                                    }}
                                    className="touch-target flex min-w-0 flex-1 items-center gap-2 rounded-xl px-2.5 py-1.5 text-left"
                                  >
                                    <span className="min-w-0 flex-1 truncate text-xs text-[var(--text-secondary)]">
                                      {older.artifact.title}
                                    </span>
                                    {older.artifact.byteSize > 0 ? (
                                      <span className="shrink-0 font-mono text-xs text-[var(--text-muted)]">
                                        {formatByteSize(older.artifact.byteSize)}
                                      </span>
                                    ) : null}
                                  </button>
                                  {older.rowKey ? (
                                    <button
                                      type="button"
                                      data-testid="artifact-index-jump"
                                      aria-label={`Jump to ${older.artifact.title} in thread`}
                                      onClick={() => {
                                        if (!older.rowKey) return;
                                        handleClose();
                                        onJumpToRow(older.rowKey);
                                      }}
                                      className="touch-target state-transition shrink-0 rounded-xl px-2.5 text-xs font-medium text-[var(--accent)] hover:bg-[var(--accent-subtle)]"
                                    >
                                      Jump
                                    </button>
                                  ) : null}
                                </div>
                              );
                            })
                          : null}
                      </Fragment>
                    );
                  })}
                </Fragment>
              ))}
              {artifactsCappedToDurable ? (
                <div className="pt-1.5 pb-1 text-center">
                  <button
                    type="button"
                    data-testid="artifact-index-show-ephemeral-artifacts"
                    onClick={() => setShowEphemeralArtifacts(true)}
                    className="touch-target state-transition rounded-xl px-3 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
                  >
                    Show {ephemeralArtifactCount} ephemeral
                  </button>
                </div>
              ) : null}
            </>
          )}
        </div>
      </div>
    </div>
  );
});
