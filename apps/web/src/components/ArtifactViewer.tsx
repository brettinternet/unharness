import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isFnModifierActive } from "../lib/a11y";
import {
  type ArtifactFetchResult,
  copyTextToClipboard,
  decodeArtifactText,
  fetchArtifactBody,
  getSafeImageMimeType,
} from "../lib/artifacts";
import { useFocusTrap } from "../lib/focus-trap";
import { formatByteSize } from "../lib/format";
import { createInteractiveDragHandlers, readElementTransformOffset } from "../lib/gestures";
import { useEnterTransition } from "../lib/motion";
import type { ArtifactRef } from "../lib/timeline";
import { useLightboxGestures } from "../lib/useLightboxGestures";
import {
  ArtifactBodyContent,
  type ArtifactBodyContentProps,
  CardArtifactViewerBody,
} from "./ArtifactBodyContent";
import { BinaryArtifactCard, isBinaryFallbackArtifact } from "./BinaryArtifactCard";
import type { CardActionHandlers } from "./CardArtifactView";
import { DelimitedTableView } from "./DelimitedTableView";
import { DiffView } from "./DiffView";
import { DraftCard } from "./DraftCard";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  CompressIcon,
  DownloadIcon,
  ExpandIcon,
} from "./Icons";
import { JsonArtifactView } from "./JsonArtifactView";

export {
  ArtifactBodyContent,
  type ArtifactBodyContentProps,
  BinaryArtifactCard,
  CardArtifactViewerBody,
  DelimitedTableView,
  DiffView,
  JsonArtifactView,
};

export interface ArtifactViewerProps {
  backendId: string;
  origin: string;
  artifact: ArtifactRef | null;
  initialFullscreen?: boolean;
  visualState?: "open" | "closed";
  /** Optional ordered media gallery for lightbox prev/next stepping. */
  gallery?: readonly ArtifactRef[];
  onSelectArtifact?: (artifact: ArtifactRef) => void;
  onReviseDraft?: (artifact: ArtifactRef) => void;
  cardActions?: CardActionHandlers;
  onClose: () => void;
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

const TEXT_COPYABLE_KINDS = new Set<ArtifactRef["kind"]>([
  "markdown",
  "diff",
  "json",
  "text",
  "html",
  "svg",
  "card",
  "handoff",
]);

// ---------------------------------------------------------------------------
// ArtifactViewer (Side Drawer / Mobile Sheet + Interactive Media Lightbox)
// ---------------------------------------------------------------------------

export const ArtifactViewer = memo(function ArtifactViewer({
  backendId,
  origin,
  artifact,
  initialFullscreen = false,
  visualState = "open",
  gallery,
  onSelectArtifact,
  onReviseDraft,
  cardActions,
  onClose,
}: ArtifactViewerProps) {
  const [result, setResult] = useState<ArtifactFetchResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryState, setRetryState] = useState<{ artifactId: string; count: number } | null>(null);
  const [copied, setCopied] = useState(false);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [fullscreen, setFullscreen] = useState(initialFullscreen);

  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const viewerContainerRef = useRef<HTMLElement | null>(null);

  const galleryList = gallery && gallery.length > 1 ? gallery : null;
  const galleryIndex =
    galleryList && artifact
      ? galleryList.findIndex((item) => item.artifactId === artifact.artifactId)
      : -1;
  const canStepPrev = galleryList !== null && galleryIndex > 0 && Boolean(onSelectArtifact);
  const canStepNext =
    galleryList !== null &&
    galleryIndex >= 0 &&
    galleryIndex < galleryList.length - 1 &&
    Boolean(onSelectArtifact);

  const handleStepPrev = useCallback(() => {
    if (!galleryList || galleryIndex <= 0 || !onSelectArtifact) return;
    const prev = galleryList[galleryIndex - 1];
    if (prev) onSelectArtifact(prev);
  }, [galleryIndex, galleryList, onSelectArtifact]);

  const handleStepNext = useCallback(() => {
    if (
      !galleryList ||
      galleryIndex < 0 ||
      galleryIndex >= galleryList.length - 1 ||
      !onSelectArtifact
    )
      return;
    const next = galleryList[galleryIndex + 1];
    if (next) onSelectArtifact(next);
  }, [galleryIndex, galleryList, onSelectArtifact]);

  const isMediaLightbox =
    fullscreen && artifact !== null && (artifact.kind === "image" || artifact.kind === "svg");
  const {
    stageRef: lightboxStageRef,
    transform,
    zoomed,
    toggleZoom,
    resetTransform,
    stageHandlers: lightboxStageHandlers,
  } = useLightboxGestures({
    active: isMediaLightbox,
    onClose,
    onSwipePrev: canStepPrev ? handleStepPrev : undefined,
    onSwipeNext: canStepNext ? handleStepNext : undefined,
  });

  // Re-sync when a different artifact (or open mode) is requested.
  useEffect(() => {
    setFullscreen(initialFullscreen);
    resetTransform();
  }, [artifact, initialFullscreen, resetTransform]);

  useFocusTrap(viewerContainerRef, {
    active: artifact !== null,
    focusKey: `${artifact?.artifactId ?? ""}:${fullscreen ? "full" : "sheet"}`,
  });

  // Close on Esc without stopping any active run (`docs/design.md` §11); ArrowLeft/Right step gallery.
  useEffect(() => {
    if (!artifact) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (
        fullscreen &&
        (artifact.kind === "image" || artifact.kind === "svg") &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !event.shiftKey &&
        !isFnModifierActive(event)
      ) {
        if (event.key === "ArrowLeft" && canStepPrev) {
          event.preventDefault();
          handleStepPrev();
        } else if (event.key === "ArrowRight" && canStepNext) {
          event.preventDefault();
          handleStepNext();
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [artifact, canStepNext, canStepPrev, fullscreen, handleStepNext, handleStepPrev, onClose]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  // Lazy fetch on explicit open only; aborts cleanly on close or switch.
  useEffect(() => {
    if (!artifact) {
      setResult(null);
      setLoading(false);
      setError(null);
      return;
    }

    if (artifact.kind === "draft") {
      setResult(null);
      setLoading(false);
      setError(null);
      return;
    }

    const controller = new AbortController();
    const forceRevalidate = retryState?.artifactId === artifact.artifactId && retryState.count > 0;
    setLoading(true);
    setError(null);
    setResult(null);

    void fetchArtifactBody(origin, backendId, artifact.artifactId, {
      forceRevalidate,
      signal: controller.signal,
    })
      .then((fetched) => {
        if (!controller.signal.aborted) {
          setResult(fetched);
          setLoading(false);
        }
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : "Failed to load artifact");
        setLoading(false);
      });

    return () => {
      controller.abort();
    };
  }, [artifact, backendId, origin, retryState]);

  // Create & revoke `blob:` URL for SVG, raster image, and binary download artifacts.
  const fetchedMime = result?.entry.mimeType ?? "";
  const effectiveMime =
    fetchedMime && fetchedMime.split(";")[0]?.trim().toLowerCase() !== "application/octet-stream"
      ? fetchedMime
      : (artifact?.mimeType ?? fetchedMime);
  const isBinaryArtifact =
    artifact !== null && isBinaryFallbackArtifact(artifact.kind, effectiveMime);

  useEffect(() => {
    if (!artifact || !result) {
      setBlobUrl(null);
      return;
    }

    if (artifact.kind === "svg" || artifact.kind === "image") {
      const safeMime = getSafeImageMimeType(
        result.entry.mimeType || artifact.mimeType,
        artifact.kind,
      );
      if (safeMime === "application/octet-stream") {
        setBlobUrl(null);
        return;
      }

      const bytesCopy = new Uint8Array(result.entry.bytes);
      const url = URL.createObjectURL(new Blob([bytesCopy], { type: safeMime }));
      setBlobUrl(url);
      return () => {
        URL.revokeObjectURL(url);
      };
    }

    if (isBinaryArtifact) {
      const bytesCopy = new Uint8Array(result.entry.bytes);
      const url = URL.createObjectURL(new Blob([bytesCopy], { type: "application/octet-stream" }));
      setBlobUrl(url);
      return () => {
        URL.revokeObjectURL(url);
      };
    }

    setBlobUrl(null);
  }, [artifact, isBinaryArtifact, result]);

  const handleCopy = useCallback(async () => {
    if (!result) return;
    const ok = await copyTextToClipboard(decodeArtifactText(result.entry.bytes));
    if (ok) {
      setCopied(true);
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 1600);
    }
  }, [result]);

  const backdropRef = useRef<HTMLDivElement | null>(null);
  const backdropGuardCleanupRef = useRef<(() => void) | null>(null);
  const sheetHeaderGuardCleanupRef = useRef<(() => void) | null>(null);
  const fullscreenRef = useRef(fullscreen);
  fullscreenRef.current = fullscreen;

  const setBackdropRef = useCallback((node: HTMLDivElement | null) => {
    backdropGuardCleanupRef.current?.();
    backdropGuardCleanupRef.current = null;
    backdropRef.current = node;
    if (node) {
      const onTouchMove = (event: TouchEvent) => {
        if (event.cancelable) event.preventDefault();
      };
      node.addEventListener("touchmove", onTouchMove, { passive: false });
      backdropGuardCleanupRef.current = () => node.removeEventListener("touchmove", onTouchMove);
    }
  }, []);

  const setSheetHeaderRef = useCallback((node: HTMLDivElement | null) => {
    sheetHeaderGuardCleanupRef.current?.();
    sheetHeaderGuardCleanupRef.current = null;
    if (node) {
      const onTouchMove = (event: TouchEvent) => {
        if (
          event.cancelable &&
          !fullscreenRef.current &&
          !window.matchMedia("(min-width: 768px)").matches
        ) {
          event.preventDefault();
        }
      };
      node.addEventListener("touchmove", onTouchMove, { passive: false });
      sheetHeaderGuardCleanupRef.current = () => node.removeEventListener("touchmove", onTouchMove);
    }
  }, []);

  const sheetHeaderSwipe = useMemo(() => {
    const base = createInteractiveDragHandlers({
      axis: "y",
      direction: "positive",
      minFlickDistance: 56,
      canStart: () => !fullscreen && !window.matchMedia("(min-width: 768px)").matches,
      getMaxDistance: () => viewerContainerRef.current?.getBoundingClientRect().height || 420,
      getInitialOffset: () => readElementTransformOffset(viewerContainerRef.current, "y"),
      onDragStart: (offsetPx, progress) => {
        const panel = viewerContainerRef.current;
        const backdrop = backdropRef.current;
        if (panel) {
          panel.dataset.dragging = "true";
          panel.style.transform = `translate3d(0, ${offsetPx}px, 0)`;
        }
        if (backdrop) {
          backdrop.dataset.dragging = "true";
          backdrop.style.opacity = String(1 - progress);
        }
      },
      onDragMove: (offsetPx, progress) => {
        const panel = viewerContainerRef.current;
        const backdrop = backdropRef.current;
        if (panel) {
          panel.style.transform = `translate3d(0, ${offsetPx}px, 0)`;
        }
        if (backdrop) {
          backdrop.style.opacity = String(1 - progress);
        }
      },
      onDragEnd: (committed) => {
        const panel = viewerContainerRef.current;
        const backdrop = backdropRef.current;
        if (panel) {
          delete panel.dataset.dragging;
          panel.style.transform = "";
        }
        if (backdrop) {
          delete backdrop.dataset.dragging;
          backdrop.style.opacity = "";
        }
        if (committed) onClose();
      },
    });
    return {
      onTouchStart: (event: Parameters<typeof base.onTouchStart>[0]) => {
        event.stopPropagation();
        base.onTouchStart(event);
      },
      onTouchMove: (event: Parameters<typeof base.onTouchMove>[0]) => {
        event.stopPropagation();
        base.onTouchMove(event);
      },
      onTouchEnd: (event: Parameters<typeof base.onTouchEnd>[0]) => {
        event.stopPropagation();
        base.onTouchEnd(event);
      },
      onTouchCancel: (event: Parameters<typeof base.onTouchStart>[0]) => {
        event.stopPropagation();
        base.onTouchCancel();
      },
    };
  }, [fullscreen, onClose]);

  const effectiveVisualState = useEnterTransition(visualState);

  if (!artifact) {
    return null;
  }

  const kindLabel = KIND_LABELS[artifact.kind] ?? artifact.kind;
  const byteSize = result?.entry.bytes.byteLength ?? artifact.byteSize;
  const canCopy = result !== null && TEXT_COPYABLE_KINDS.has(artifact.kind) && !isBinaryArtifact;
  const isMedia = artifact.kind === "image" || artifact.kind === "svg";

  if (fullscreen && isMedia) {
    const toolbarButton =
      "touch-target state-transition flex items-center justify-center rounded-xl px-3 text-sm font-medium text-white/80 hover:bg-white/10 hover:text-white disabled:opacity-35";
    return (
      <div
        ref={(node) => {
          viewerContainerRef.current = node;
        }}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={artifact.title}
        data-testid="artifact-lightbox"
        data-state={effectiveVisualState}
        data-artifact-viewer={artifact.artifactId}
        data-artifact-kind={artifact.kind}
        className={`fullscreen-panel fixed inset-0 z-50 flex flex-col bg-black/92 text-white ${
          effectiveVisualState === "closed" ? "pointer-events-none" : ""
        }`}
      >
        <div
          aria-hidden="true"
          data-testid="lightbox-backdrop"
          onClick={onClose}
          className="absolute inset-0"
        />
        <header
          className="relative z-10 flex shrink-0 items-center justify-between gap-2 pb-2"
          style={{
            paddingTop: "max(0.5rem, env(safe-area-inset-top))",
            paddingLeft: "max(1rem, env(safe-area-inset-left))",
            paddingRight: "max(1rem, env(safe-area-inset-right))",
          }}
        >
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-base font-semibold">{artifact.title}</h2>
            <div className="flex items-center gap-2 font-mono text-xs text-white/60">
              {galleryList && galleryIndex >= 0 ? (
                <span data-testid="lightbox-counter">
                  {galleryIndex + 1} / {galleryList.length}
                </span>
              ) : null}
              {byteSize > 0 ? <span>{formatByteSize(byteSize)}</span> : null}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {blobUrl ? (
              <>
                <button
                  type="button"
                  data-testid="lightbox-zoom-toggle"
                  aria-pressed={zoomed}
                  onClick={toggleZoom}
                  className={toolbarButton}
                >
                  {zoomed ? "Fit" : "Zoom"}
                </button>
                <a
                  href={blobUrl}
                  download={artifact.title}
                  aria-label="Download"
                  data-testid="lightbox-download"
                  className={toolbarButton}
                >
                  <DownloadIcon />
                </a>
              </>
            ) : null}
            <button
              type="button"
              aria-label="Close artifact viewer"
              data-testid="artifact-viewer-close"
              onClick={onClose}
              className={toolbarButton}
            >
              <CloseIcon />
            </button>
          </div>
        </header>
        <div
          ref={lightboxStageRef}
          data-testid="lightbox-stage"
          {...lightboxStageHandlers}
          className={`relative flex min-h-0 flex-1 touch-none select-none items-center justify-center overflow-hidden p-4 ${
            zoomed ? "cursor-grab active:cursor-grabbing" : ""
          }`}
          style={{ paddingBottom: "max(1rem, env(safe-area-inset-bottom))" }}
        >
          {loading ? (
            <p role="status" className="m-auto text-sm text-white/70">
              Loading…
            </p>
          ) : error ? (
            <p role="alert" className="m-auto text-sm text-white/90">
              {error}
            </p>
          ) : blobUrl ? (
            <img
              src={blobUrl}
              alt={artifact.title}
              draggable={false}
              data-lightbox-media="img"
              data-zoomed={zoomed ? "true" : "false"}
              data-zoom-scale={transform.scale.toFixed(2)}
              data-pan-x={Math.round(transform.tx)}
              data-pan-y={Math.round(transform.ty)}
              onDoubleClick={toggleZoom}
              style={{
                transform: `translate3d(${transform.tx}px, ${transform.ty}px, 0) scale(${transform.scale})`,
                transformOrigin: "center center",
              }}
              className={
                artifact.kind === "svg"
                  ? "h-full max-h-full w-full max-w-full object-contain"
                  : "max-h-full max-w-full object-contain"
              }
            />
          ) : result ? (
            <p className="m-auto text-sm text-white/70">Unsupported image type.</p>
          ) : null}

          {galleryList ? (
            <>
              <button
                type="button"
                data-testid="lightbox-prev"
                aria-label="Previous image"
                disabled={!canStepPrev}
                onClick={(event) => {
                  event.stopPropagation();
                  handleStepPrev();
                }}
                className="touch-target state-transition absolute left-3 top-1/2 z-10 flex -translate-y-1/2 items-center justify-center rounded-full bg-black/55 text-white hover:bg-black/75 disabled:opacity-30"
              >
                <ChevronLeftIcon size={22} />
              </button>
              <button
                type="button"
                data-testid="lightbox-next"
                aria-label="Next image"
                disabled={!canStepNext}
                onClick={(event) => {
                  event.stopPropagation();
                  handleStepNext();
                }}
                className="touch-target state-transition absolute right-3 top-1/2 z-10 flex -translate-y-1/2 items-center justify-center rounded-full bg-black/55 text-white hover:bg-black/75 disabled:opacity-30"
              >
                <ChevronRightIcon size={22} />
              </button>
            </>
          ) : null}
        </div>
      </div>
    );
  }

  const asideClass = fullscreen
    ? `fullscreen-panel fixed inset-0 z-50 flex h-[100dvh] w-screen max-w-none flex-col overflow-hidden rounded-none bg-[var(--surface-canvas)] text-[var(--text-primary)] ${
        effectiveVisualState === "closed" ? "pointer-events-none" : ""
      }`
    : `sheet-panel fixed inset-x-0 bottom-0 z-50 flex max-h-[85dvh] w-full max-w-full flex-col overflow-hidden overflow-x-hidden overscroll-none rounded-t-2xl border-t border-[var(--border-subtle)] bg-[var(--surface-canvas)] text-[var(--text-primary)] shadow-2xl md:static md:inset-auto md:z-auto md:h-full md:max-h-none md:shrink-0 md:rounded-none md:border-l md:border-t-0 md:shadow-none ${
        effectiveVisualState === "closed" ? "pointer-events-none" : ""
      }`;

  return (
    <>
      {/* Mobile bottom-sheet backdrop */}
      {fullscreen ? null : (
        <div
          ref={setBackdropRef}
          aria-hidden="true"
          data-testid="artifact-backdrop"
          data-state={effectiveVisualState}
          onClick={onClose}
          onTouchStart={(event) => event.stopPropagation()}
          onTouchMove={(event) => event.stopPropagation()}
          className={`sheet-backdrop fixed inset-0 z-40 touch-none overscroll-none bg-black/45 md:hidden ${
            effectiveVisualState === "closed" ? "pointer-events-none" : ""
          }`}
        />
      )}

      {/* Mobile bottom sheet (< md) / Desktop side drawer (>= md) */}
      <aside
        ref={(node) => {
          viewerContainerRef.current = node;
        }}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={artifact.title}
        data-testid="artifact-viewer"
        data-state={effectiveVisualState}
        data-artifact-viewer={artifact.artifactId}
        data-artifact-kind={artifact.kind}
        data-artifact-source={result?.source ?? (loading ? "loading" : "idle")}
        data-fullscreen={fullscreen ? "true" : "false"}
        onTouchStart={(event) => event.stopPropagation()}
        className={asideClass}
        style={{
          paddingTop: fullscreen ? "env(safe-area-inset-top)" : undefined,
          paddingBottom: "env(safe-area-inset-bottom)",
        }}
      >
        {/* Mobile drag-handle + header swipe-down to dismiss */}
        <div
          ref={setSheetHeaderRef}
          {...sheetHeaderSwipe}
          className="shrink-0 touch-none select-none md:touch-auto md:select-auto"
        >
          <div
            className={fullscreen ? "hidden" : "flex justify-center pt-2 md:hidden"}
            aria-hidden="true"
          >
            <span className="h-1 w-9 rounded-full bg-[var(--border-strong)]" />
          </div>

          <header className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-2.5 md:h-12 md:py-0">
            <div className="min-w-0 flex-1">
              <h2 className="truncate text-base font-semibold leading-[var(--leading-ui)]">
                {artifact.title}
              </h2>
              <div className="mt-0.5 flex items-center gap-2 text-xs leading-tight text-[var(--text-muted)] md:mt-0">
                <span>{kindLabel}</span>
                {byteSize > 0 ? (
                  <span className="font-mono">{formatByteSize(byteSize)}</span>
                ) : null}
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1">
              {canCopy ? (
                <button
                  type="button"
                  onClick={() => void handleCopy()}
                  className="touch-target state-transition rounded-xl px-3 text-sm font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
                >
                  {copied ? "Copied" : "Copy"}
                </button>
              ) : null}
              <button
                type="button"
                aria-label={fullscreen ? "Exit full screen" : "View full screen"}
                data-testid="artifact-fullscreen-toggle"
                onClick={() => setFullscreen((f) => !f)}
                className="touch-target state-transition flex items-center justify-center rounded-xl text-lg text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
              >
                {fullscreen ? <CompressIcon /> : <ExpandIcon />}
              </button>
              <button
                ref={closeButtonRef}
                type="button"
                aria-label="Close artifact viewer"
                data-testid="artifact-viewer-close"
                onClick={onClose}
                className="touch-target state-transition flex items-center justify-center rounded-xl text-lg text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
              >
                <CloseIcon />
              </button>
            </div>
          </header>
        </div>

        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain p-4">
          {artifact.kind === "draft" ? (
            <DraftCard
              key={artifact.artifactId}
              backendId={backendId}
              origin={origin}
              artifact={artifact}
              onRevise={
                onReviseDraft
                  ? (target) => {
                      onClose();
                      onReviseDraft(target);
                    }
                  : undefined
              }
            />
          ) : loading ? (
            <div
              role="status"
              aria-label="Loading artifact"
              className="py-8 text-center text-sm text-[var(--text-muted)]"
            >
              Loading…
            </div>
          ) : error ? (
            <div className="flex flex-col items-start gap-3 py-4">
              <p role="alert" className="text-sm text-[var(--attention)]">
                {error}
              </p>
              <button
                type="button"
                onClick={() =>
                  setRetryState((prev) => ({
                    artifactId: artifact.artifactId,
                    count: prev?.artifactId === artifact.artifactId ? prev.count + 1 : 1,
                  }))
                }
                className="touch-target state-transition rounded-xl border border-[var(--border-strong)] bg-[var(--surface-elevated)] px-3.5 text-sm font-medium text-[var(--text-primary)] hover:bg-[var(--surface-subtle)]"
              >
                Retry
              </button>
            </div>
          ) : result ? (
            <ArtifactBodyContent
              backendId={backendId}
              origin={origin}
              artifact={artifact}
              bytes={result.entry.bytes}
              mimeType={effectiveMime}
              blobUrl={blobUrl}
              onHandoffCreated={onClose}
              cardActions={
                cardActions
                  ? {
                      ...cardActions,
                      onSendMessage: cardActions.onSendMessage
                        ? (text) => {
                            onClose();
                            cardActions.onSendMessage?.(text);
                          }
                        : undefined,
                    }
                  : undefined
              }
            />
          ) : null}
        </div>
      </aside>
    </>
  );
});
