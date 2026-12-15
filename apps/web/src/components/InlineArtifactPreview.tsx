import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  fetchArtifactBody,
  formatByteSize,
  formatJsonArtifact,
  getSafeImageMimeType,
  parseDiffLines,
} from "../lib/artifacts";
import type { ArtifactRef } from "../lib/timeline";
import { ArtifactChip } from "./ArtifactChip";
import { ExpandIcon } from "./Icons";
import { MarkdownContent } from "./MarkdownContent";

export type OpenArtifactFn = (artifact: ArtifactRef, options?: { fullscreen?: boolean }) => void;

export interface InlineArtifactPreviewProps {
  backendId: string;
  origin: string;
  artifact: ArtifactRef;
  onOpen: OpenArtifactFn;
}

const FRAME_CLASS =
  "overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)]";

const KIND_LABELS: Record<string, string> = {
  markdown: "Markdown",
  diff: "Diff",
  json: "JSON",
  text: "Text",
};

/**
 * Inline rich media (docs/security.md section 5): image/SVG bytes render ONLY through
 * `<img src="blob:...">`; HTML is never previewed inline.
 */
const InlineMedia = memo(function InlineMedia({
  backendId,
  origin,
  artifact,
  onOpen,
}: InlineArtifactPreviewProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [visible, setVisible] = useState(false);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const host = hostRef.current;
    if (typeof IntersectionObserver === "undefined" || !host) {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "240px" },
    );
    observer.observe(host);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    let objectUrl: string | null = null;
    setFailed(false);
    void fetchArtifactBody(origin, backendId, artifact.artifactId, { signal: controller.signal })
      .then(({ entry }) => {
        if (controller.signal.aborted) return;
        const safeMime = getSafeImageMimeType(entry.mimeType || artifact.mimeType, artifact.kind);
        if (safeMime === "application/octet-stream") {
          setFailed(true);
          return;
        }
        objectUrl = URL.createObjectURL(
          new Blob([new Uint8Array(entry.bytes)], { type: safeMime }),
        );
        setBlobUrl(objectUrl);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      setBlobUrl(null);
    };
  }, [visible, origin, backendId, artifact.artifactId, artifact.kind, artifact.mimeType]);

  if (failed) {
    return <ArtifactChip artifact={artifact} onOpen={onOpen} />;
  }

  const imgMarker =
    artifact.kind === "svg"
      ? { "data-inline-artifact-svg": "img" }
      : { "data-inline-artifact-image": "img" };

  return (
    <div ref={hostRef} className={`relative inline-block max-w-full ${FRAME_CLASS}`}>
      {blobUrl ? (
        <>
          <button
            type="button"
            data-artifact-ref={artifact.artifactId}
            data-artifact-kind={artifact.kind}
            aria-label={`View ${artifact.title} full screen`}
            onClick={() => onOpen(artifact, { fullscreen: true })}
            className="block cursor-zoom-in"
          >
            <img
              src={blobUrl}
              alt={artifact.title}
              {...imgMarker}
              className="block max-h-80 w-auto max-w-full object-contain"
            />
          </button>
          <button
            type="button"
            aria-label="View full screen"
            onClick={() => onOpen(artifact, { fullscreen: true })}
            className="state-transition absolute bottom-2 right-2 flex h-8 w-8 items-center justify-center rounded-full bg-black/55 text-white opacity-80 hover:opacity-100"
          >
            <ExpandIcon />
          </button>
        </>
      ) : (
        <div
          role="status"
          aria-label="Loading image"
          data-inline-artifact-loading="true"
          className="h-32 w-56 max-w-full animate-pulse bg-[var(--surface-subtle)]"
        />
      )}
    </div>
  );
});

function InlineTextBody({ artifact, preview }: { artifact: ArtifactRef; preview: string }) {
  const diffLines = useMemo(
    () => (artifact.kind === "diff" ? parseDiffLines(preview) : []),
    [artifact.kind, preview],
  );

  switch (artifact.kind) {
    case "diff":
      return (
        <pre className="py-2 font-mono text-[var(--text-xs)] leading-[1.55]">
          <code>
            {diffLines.map((line, index) => {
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
    case "markdown":
      return (
        <MarkdownContent
          text={preview}
          className="p-3 text-[var(--text-sm)] leading-[var(--leading-prose)] text-[var(--text-primary)]"
        />
      );
    case "json":
      return (
        <pre className="p-3 font-mono text-[var(--text-xs)] leading-[1.55] text-[var(--text-primary)]">
          <code>{formatJsonArtifact(preview).formatted}</code>
        </pre>
      );
    default:
      return (
        <pre className="whitespace-pre-wrap break-words p-3 font-mono text-[var(--text-xs)] leading-[var(--leading-prose)] text-[var(--text-primary)]">
          {preview}
        </pre>
      );
  }
}

const InlineTextCard = memo(function InlineTextCard({
  artifact,
  preview,
  onOpen,
}: {
  artifact: ArtifactRef;
  preview: string;
  onOpen: OpenArtifactFn;
}) {
  return (
    <div
      data-inline-artifact-preview={artifact.artifactId}
      data-artifact-kind={artifact.kind}
      className={`w-full max-w-xl ${FRAME_CLASS}`}
    >
      <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] pl-3 pr-1">
        <span className="min-w-0 flex-1 truncate text-[var(--text-sm)] font-medium text-[var(--text-primary)]">
          {artifact.title}
        </span>
        <span className="shrink-0 rounded-md bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[var(--text-xs)] text-[var(--text-muted)]">
          {KIND_LABELS[artifact.kind] ?? artifact.kind}
        </span>
        {artifact.byteSize > 0 ? (
          <span className="shrink-0 font-mono text-[var(--text-xs)] text-[var(--text-muted)]">
            {formatByteSize(artifact.byteSize)}
          </span>
        ) : null}
        <button
          type="button"
          data-artifact-ref={artifact.artifactId}
          onClick={() => onOpen(artifact)}
          className="touch-target state-transition rounded-xl px-2 text-[var(--text-sm)] font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
        >
          Open
        </button>
        <button
          type="button"
          aria-label="View full screen"
          onClick={() => onOpen(artifact, { fullscreen: true })}
          className="touch-target state-transition flex items-center justify-center rounded-xl text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
        >
          <ExpandIcon />
        </button>
      </div>
      <div className="max-h-48 overflow-hidden">
        <InlineTextBody artifact={artifact} preview={preview} />
      </div>
    </div>
  );
});

export const InlineArtifactPreview = memo(function InlineArtifactPreview(
  props: InlineArtifactPreviewProps,
) {
  const { artifact, onOpen } = props;
  switch (artifact.kind) {
    case "image":
    case "svg":
      return <InlineMedia {...props} />;
    case "diff":
    case "markdown":
    case "json":
    case "text":
      if (artifact.inlinePreview) {
        return (
          <InlineTextCard artifact={artifact} preview={artifact.inlinePreview} onOpen={onOpen} />
        );
      }
      return <ArtifactChip artifact={artifact} onOpen={onOpen} />;
    default:
      return <ArtifactChip artifact={artifact} onOpen={onOpen} />;
  }
});
