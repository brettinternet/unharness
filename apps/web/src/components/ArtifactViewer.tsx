import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import type { ArtifactRef } from "../lib/timeline";
import { DraftCard } from "./DraftCard";
import { CloseIcon } from "./Icons";
import { MarkdownContent } from "./MarkdownContent";

export interface ArtifactViewerProps {
  backendId: string;
  origin: string;
  artifact: ArtifactRef | null;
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
      className="overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] py-2 font-mono text-[var(--text-xs)] leading-[1.55]"
    >
      <code>
        {lines.map((line, index) => {
          let rowClass = "px-3 text-[var(--text-primary)]";
          if (line.kind === "file") {
            rowClass = "px-3 font-semibold text-[var(--text-secondary)]";
          } else if (line.kind === "hunk") {
            rowClass = "bg-[var(--accent-subtle)] px-3 text-[var(--accent)]";
          } else if (line.kind === "add") {
            rowClass = "bg-emerald-500/12 px-3 text-emerald-700 dark:text-emerald-300";
          } else if (line.kind === "remove") {
            rowClass = "bg-rose-500/12 px-3 text-rose-700 dark:text-rose-300";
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
            className="max-h-[70dvh] max-w-full object-contain"
          />
        </div>
      );

    case "image": {
      const safeMime = getSafeImageMimeType(mimeType, "image");
      if (!blobUrl || safeMime === "application/octet-stream") {
        return (
          <p className="text-[var(--text-sm)] text-[var(--text-secondary)]">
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
          className="text-[var(--text-base)] leading-[var(--leading-prose)] text-[var(--text-primary)]"
        />
      );

    case "diff":
      return <DiffView text={text} />;

    case "json": {
      const { formatted } = formatJsonArtifact(text);
      return (
        <pre
          data-artifact-json="true"
          className="overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-3 font-mono text-[var(--text-xs)] leading-[1.55] text-[var(--text-primary)]"
        >
          <code>{formatted}</code>
        </pre>
      );
    }

    case "draft":
      return <DraftCard backendId={backendId} origin={origin} artifact={artifact} />;

    default:
      return (
        <pre
          data-artifact-text="true"
          className="whitespace-pre-wrap break-words rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-3 font-mono text-[var(--text-xs)] leading-[var(--leading-prose)] text-[var(--text-primary)]"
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
  onClose,
}: ArtifactViewerProps) {
  const [result, setResult] = useState<ArtifactFetchResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryState, setRetryState] = useState<{ artifactId: string; count: number } | null>(null);
  const [copied, setCopied] = useState(false);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);

  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);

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

  if (!artifact) {
    return null;
  }

  const kindLabel = KIND_LABELS[artifact.kind] ?? artifact.kind;
  const byteSize = result?.entry.bytes.byteLength ?? artifact.byteSize;
  const canCopy = result !== null && TEXT_COPYABLE_KINDS.has(artifact.kind);

  return (
    <>
      {/* Mobile bottom-sheet backdrop */}
      <div
        aria-hidden="true"
        data-testid="artifact-backdrop"
        onClick={onClose}
        className="fixed inset-0 z-40 bg-black/45 md:hidden"
      />

      {/* Mobile bottom sheet (< md) / Desktop side drawer (>= md) */}
      <aside
        role="dialog"
        aria-label={artifact.title}
        data-testid="artifact-viewer"
        data-artifact-viewer={artifact.artifactId}
        data-artifact-kind={artifact.kind}
        data-artifact-source={result?.source ?? (loading ? "loading" : "idle")}
        className="state-transition fixed inset-x-0 bottom-0 z-50 flex max-h-[85dvh] flex-col overflow-hidden rounded-t-2xl border-t border-[var(--border-subtle)] bg-[var(--surface-canvas)] text-[var(--text-primary)] shadow-2xl md:static md:inset-auto md:z-auto md:h-full md:max-h-none md:w-[min(36rem,45vw)] md:shrink-0 md:rounded-none md:border-l md:border-t-0 md:shadow-none"
      >
        {/* Mobile drag-handle cue */}
        <div className="flex justify-center pt-2 md:hidden" aria-hidden="true">
          <span className="h-1 w-9 rounded-full bg-[var(--border-strong)]" />
        </div>

        <header className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-2.5">
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-[var(--text-base)] font-semibold leading-[var(--leading-ui)]">
              {artifact.title}
            </h2>
            <div className="mt-0.5 flex items-center gap-2 text-[var(--text-xs)] text-[var(--text-muted)]">
              <span>{kindLabel}</span>
              {byteSize > 0 ? <span className="font-mono">{formatByteSize(byteSize)}</span> : null}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {canCopy ? (
              <button
                type="button"
                onClick={() => void handleCopy()}
                className="touch-target state-transition rounded-xl px-3 text-[var(--text-sm)] font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
              >
                {copied ? "Copied" : "Copy"}
              </button>
            ) : null}
            <button
              ref={closeButtonRef}
              type="button"
              aria-label="Close artifact viewer"
              data-testid="artifact-viewer-close"
              onClick={onClose}
              className="touch-target state-transition flex items-center justify-center rounded-xl text-[var(--text-lg)] text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
            >
              <CloseIcon />
            </button>
          </div>
        </header>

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
              className="py-8 text-center text-[var(--text-sm)] text-[var(--text-muted)]"
            >
              Loading…
            </div>
          ) : error ? (
            <div className="flex flex-col items-start gap-3 py-4">
              <p role="alert" className="text-[var(--text-sm)] text-[var(--attention)]">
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
                className="touch-target state-transition rounded-xl border border-[var(--border-strong)] bg-[var(--surface-elevated)] px-3.5 text-[var(--text-sm)] font-medium text-[var(--text-primary)] hover:bg-[var(--surface-subtle)]"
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
