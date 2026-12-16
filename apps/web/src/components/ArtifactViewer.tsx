import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useFocusTrap } from "../lib/a11y";
import {
  type ArtifactFetchResult,
  copyTextToClipboard,
  decodeArtifactText,
  fetchArtifactBody,
  formatByteSize,
  formatJsonArtifact,
  getSafeImageMimeType,
  parseDiffLines,
} from "../lib/artifacts";
import { createInteractiveDragHandlers, createSwipeHandlers } from "../lib/gestures";
import type { ArtifactRef } from "../lib/timeline";
import { DraftCard } from "./DraftCard";
import { HighlightedCode } from "./HighlightedCode";
import { CloseIcon, CompressIcon, DownloadIcon, ExpandIcon } from "./Icons";
import { MarkdownContent } from "./MarkdownContent";

export interface ArtifactViewerProps {
  backendId: string;
  origin: string;
  artifact: ArtifactRef | null;
  initialFullscreen?: boolean;
  visualState?: "open" | "closed";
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
};

const TEXT_COPYABLE_KINDS = new Set<ArtifactRef["kind"]>([
  "markdown",
  "diff",
  "json",
  "text",
  "html",
  "svg",
]);

export const DiffView = memo(function DiffView({ text }: { text: string }) {
  const lines = useMemo(() => parseDiffLines(text), [text]);

  return (
    <pre
      data-artifact-diff="true"
      className="overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] py-2 font-mono text-xs leading-[1.55]"
    >
      <code>
        {lines.map((line, index) => {
          let rowClass = "px-3 text-[var(--text-primary)]";
          if (line.kind === "file") {
            rowClass = "px-3 font-semibold text-[var(--text-secondary)]";
          } else if (line.kind === "hunk") {
            rowClass = "bg-[var(--accent-subtle)] px-3 text-[var(--accent)]";
          } else if (line.kind === "add") {
            rowClass = "bg-[var(--diff-add-bg)] px-3 text-[var(--diff-add-text)]";
          } else if (line.kind === "remove") {
            rowClass = "bg-[var(--diff-remove-bg)] px-3 text-[var(--diff-remove-text)]";
          }
          return (
            <div key={index} data-diff-line={line.kind} className={rowClass}>
              {line.text.length > 0 ? line.text : " "}
            </div>
          );
        })}
      </code>
    </pre>
  );
});

export interface ArtifactBodyContentProps {
  backendId: string;
  origin: string;
  artifact: ArtifactRef;
  bytes: Uint8Array;
  mimeType: string;
  blobUrl: string | null;
}

/**
 * Pure renderer for fetched artifact bytes.
 *
 * Security invariants (`docs/security.md` §5):
 * - `html` renders ONLY inside `<iframe sandbox="" srcDoc={...}>` (scriptless, opaque origin,
 *   no `allow-same-origin`, inherits parent strict CSP).
 * - `svg` renders ONLY through `<img src="blob:...">` (scripts and subresources never execute).
 * - `markdown` renders through safe `MarkdownContent` (no raw HTML, remote images inert).
 */
export const ArtifactBodyContent = memo(function ArtifactBodyContent({
  backendId,
  origin,
  artifact,
  bytes,
  mimeType,
  blobUrl,
}: ArtifactBodyContentProps) {
  const text = useMemo(() => {
    if (artifact.kind === "image" || artifact.kind === "svg") {
      return "";
    }
    return decodeArtifactText(bytes);
  }, [artifact.kind, bytes]);

  switch (artifact.kind) {
    case "html":
      return (
        <iframe
          sandbox=""
          srcDoc={text}
          title={artifact.title}
          referrerPolicy="no-referrer"
          data-artifact-sandbox="html"
          className="h-[65dvh] w-full rounded-xl border border-[var(--border-subtle)] bg-white md:h-full md:min-h-[26rem]"
        />
      );

    case "svg":
      if (!blobUrl) return null;
      return (
        <div className="flex items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-4">
          <img
            src={blobUrl}
            alt={artifact.title}
            data-artifact-svg="img"
            className="max-h-[70dvh] w-full max-w-full object-contain"
          />
        </div>
      );

    case "image": {
      const safeMime = getSafeImageMimeType(mimeType, "image");
      if (!blobUrl || safeMime === "application/octet-stream") {
        return (
          <p className="text-sm text-[var(--text-secondary)]">
            Unsupported image type ({mimeType}).
          </p>
        );
      }
      return (
        <div className="flex items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-4">
          <img
            src={blobUrl}
            alt={artifact.title}
            data-artifact-image="img"
            className="max-h-[70dvh] max-w-full rounded-lg object-contain"
          />
        </div>
      );
    }

    case "markdown":
      return (
        <MarkdownContent
          text={text}
          className="text-base leading-[var(--leading-prose)] text-[var(--text-primary)]"
        />
      );

    case "diff":
      return <DiffView text={text} />;

    case "json": {
      const { formatted } = formatJsonArtifact(text);
      return (
        <pre
          data-artifact-json="true"
          className="overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-code)] p-3 font-mono text-xs leading-[1.55] text-[var(--text-primary)]"
        >
          <HighlightedCode code={formatted} lang="json" />
        </pre>
      );
    }

    case "draft":
      return <DraftCard backendId={backendId} origin={origin} artifact={artifact} />;

    default:
      return (
        <pre
          data-artifact-text="true"
          className="whitespace-pre-wrap break-words rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-3 font-mono text-xs leading-[var(--leading-prose)] text-[var(--text-primary)]"
        >
          {text}
        </pre>
      );
  }
});

export const ArtifactViewer = memo(function ArtifactViewer({
  backendId,
  origin,
  artifact,
  initialFullscreen = false,
  visualState = "open",
  onClose,
}: ArtifactViewerProps) {
  const [result, setResult] = useState<ArtifactFetchResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryState, setRetryState] = useState<{ artifactId: string; count: number } | null>(null);
  const [copied, setCopied] = useState(false);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [fullscreen, setFullscreen] = useState(initialFullscreen);
  const [zoomed, setZoomed] = useState(false);

  // Re-sync when a different artifact (or open mode) is requested.
  useEffect(() => {
    setFullscreen(initialFullscreen);
    setZoomed(false);
  }, [artifact, initialFullscreen]);

  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const viewerContainerRef = useRef<HTMLElement | null>(null);

  useFocusTrap(viewerContainerRef, {
    active: artifact !== null,
    focusKey: `${artifact?.artifactId ?? ""}:${fullscreen ? "full" : "sheet"}`,
  });

  // Close on Esc without stopping any active run (`docs/design.md` §11).
  useEffect(() => {
    if (!artifact) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [artifact, onClose]);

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

  // Create & revoke `blob:` URL for SVG and raster image artifacts.
  useEffect(() => {
    if (!artifact || !result) {
      setBlobUrl(null);
      return;
    }
    if (artifact.kind !== "svg" && artifact.kind !== "image") {
      setBlobUrl(null);
      return;
    }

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
  }, [artifact, result]);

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

  const lightboxSwipe = useMemo(
    () =>
      createSwipeHandlers({
        minDistance: 64,
        canStart: () => !zoomed,
        onSwipeDown: onClose,
      }),
    [onClose, zoomed],
  );

  const backdropRef = useRef<HTMLDivElement | null>(null);

  const sheetHeaderSwipe = useMemo(
    () =>
      createInteractiveDragHandlers({
        axis: "y",
        direction: "positive",
        minFlickDistance: 56,
        canStart: () => !fullscreen && !window.matchMedia("(min-width: 768px)").matches,
        getMaxDistance: () => viewerContainerRef.current?.getBoundingClientRect().height || 420,
        onDragStart: () => {
          const panel = viewerContainerRef.current;
          const backdrop = backdropRef.current;
          if (panel) {
            panel.dataset.dragging = "true";
            panel.style.transform = "translate3d(0, 0, 0)";
          }
          if (backdrop) {
            backdrop.dataset.dragging = "true";
            backdrop.style.opacity = "1";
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
      }),
    [fullscreen, onClose],
  );

  if (!artifact) {
    return null;
  }

  const kindLabel = KIND_LABELS[artifact.kind] ?? artifact.kind;
  const byteSize = result?.entry.bytes.byteLength ?? artifact.byteSize;
  const canCopy = result !== null && TEXT_COPYABLE_KINDS.has(artifact.kind);
  const isMedia = artifact.kind === "image" || artifact.kind === "svg";

  if (fullscreen && isMedia) {
    const toolbarButton =
      "touch-target state-transition flex items-center justify-center rounded-xl px-3 text-sm font-medium text-white/80 hover:bg-white/10 hover:text-white";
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
        data-artifact-viewer={artifact.artifactId}
        data-artifact-kind={artifact.kind}
        {...lightboxSwipe}
        className="fixed inset-0 z-50 flex flex-col bg-black/92 text-white"
      >
        <div
          aria-hidden="true"
          data-testid="lightbox-backdrop"
          onClick={onClose}
          className="absolute inset-0"
        />
        <header
          className="relative flex shrink-0 items-center justify-between gap-2 pb-2"
          style={{
            paddingTop: "max(0.5rem, env(safe-area-inset-top))",
            paddingLeft: "max(1rem, env(safe-area-inset-left))",
            paddingRight: "max(1rem, env(safe-area-inset-right))",
          }}
        >
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-base font-semibold">{artifact.title}</h2>
            {byteSize > 0 ? (
              <span className="font-mono text-xs text-white/60">{formatByteSize(byteSize)}</span>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {blobUrl ? (
              <>
                <button
                  type="button"
                  data-testid="lightbox-zoom-toggle"
                  aria-pressed={zoomed}
                  onClick={() => setZoomed((z) => !z)}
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
          data-testid="lightbox-stage"
          className={
            zoomed
              ? "relative flex min-h-0 flex-1 overflow-auto overscroll-contain p-4"
              : "pointer-events-none relative flex min-h-0 flex-1 items-center justify-center overflow-hidden p-4"
          }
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
              data-lightbox-media="img"
              data-zoomed={zoomed ? "true" : "false"}
              className={
                zoomed
                  ? "m-auto max-w-none shrink-0"
                  : artifact.kind === "svg"
                    ? "pointer-events-auto h-full max-h-full w-full max-w-full object-contain"
                    : "pointer-events-auto max-h-full max-w-full object-contain"
              }
            />
          ) : result ? (
            <p className="m-auto text-sm text-white/70">Unsupported image type.</p>
          ) : null}
        </div>
      </div>
    );
  }

  const asideClass = fullscreen
    ? "state-transition fixed inset-0 z-50 flex h-[100dvh] w-screen max-w-none flex-col overflow-hidden rounded-none bg-[var(--surface-canvas)] text-[var(--text-primary)]"
    : "sheet-panel fixed inset-x-0 bottom-0 z-50 flex max-h-[85dvh] flex-col overflow-hidden rounded-t-2xl border-t border-[var(--border-subtle)] bg-[var(--surface-canvas)] text-[var(--text-primary)] shadow-2xl md:static md:inset-auto md:z-auto md:h-full md:max-h-none md:w-[min(36rem,45vw)] md:shrink-0 md:rounded-none md:border-l md:border-t-0 md:shadow-none";

  return (
    <>
      {/* Mobile bottom-sheet backdrop */}
      {fullscreen ? null : (
        <div
          ref={backdropRef}
          aria-hidden="true"
          data-testid="artifact-backdrop"
          data-state={visualState}
          onClick={onClose}
          className="sheet-backdrop fixed inset-0 z-40 bg-black/45 md:hidden"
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
        data-state={visualState}
        data-artifact-viewer={artifact.artifactId}
        data-artifact-kind={artifact.kind}
        data-artifact-source={result?.source ?? (loading ? "loading" : "idle")}
        data-fullscreen={fullscreen ? "true" : "false"}
        className={asideClass}
        style={{
          paddingTop: fullscreen ? "env(safe-area-inset-top)" : undefined,
          paddingBottom: "env(safe-area-inset-bottom)",
        }}
      >
        {/* Mobile drag-handle + header swipe-down to dismiss */}
        <div {...sheetHeaderSwipe} className="shrink-0">
          <div
            className={fullscreen ? "hidden" : "flex justify-center pt-2 md:hidden"}
            aria-hidden="true"
          >
            <span className="h-1 w-9 rounded-full bg-[var(--border-strong)]" />
          </div>

          <header className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-2.5">
            <div className="min-w-0 flex-1">
              <h2 className="truncate text-base font-semibold leading-[var(--leading-ui)]">
                {artifact.title}
              </h2>
              <div className="mt-0.5 flex items-center gap-2 text-xs text-[var(--text-muted)]">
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

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4">
          {artifact.kind === "draft" ? (
            <DraftCard
              key={artifact.artifactId}
              backendId={backendId}
              origin={origin}
              artifact={artifact}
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
              mimeType={result.entry.mimeType || artifact.mimeType}
              blobUrl={blobUrl}
            />
          ) : null}
        </div>
      </aside>
    </>
  );
});
