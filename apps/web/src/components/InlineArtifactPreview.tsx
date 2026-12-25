import type { MessageResolutionRequest } from "@unharness/protocol";
import { lazy, memo, Suspense, useEffect, useMemo, useRef, useState } from "react";
import {
  formatJsonArtifact,
  getLocalArtifactBlobUrl,
  parseDiffLines,
} from "../lib/artifact-helpers";
import { formatByteSize } from "../lib/format";
import type { ArtifactRef, MessageRow } from "../lib/timeline";
import { ArtifactChip } from "./ArtifactChip";
import type { CardActionHandlers } from "./CardArtifactView";
import { HighlightedCode } from "./HighlightedCode";
import { ExpandIcon } from "./Icons";
import { MarkdownContent } from "./MarkdownContent";

const LazyInlineCardPreview = lazy(() =>
  import("./CardArtifactView").then((m) => ({ default: m.InlineCardPreview })),
);

const LazyInlineHandoffPreview = lazy(() =>
  import("./HandoffArtifactView").then((m) => ({ default: m.InlineHandoffPreview })),
);

export type OpenArtifactFn = (
  artifact: ArtifactRef,
  options?: { fullscreen?: boolean; gallery?: readonly ArtifactRef[] },
) => void;

export interface InlineArtifactPreviewProps {
  backendId: string;
  origin: string;
  artifact: ArtifactRef;
  onOpen: OpenArtifactFn;
  cardActions?: CardActionHandlers;
  resolution?: MessageRow["resolution"];
  onResolve?: (request: MessageResolutionRequest) => Promise<void> | void;
}

const FRAME_CLASS =
  "overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)]";

const KIND_LABELS: Record<string, string> = {
  markdown: "Markdown",
  diff: "Diff",
  json: "JSON",
  text: "Text",
  card: "Card",
  handoff: "Handoff",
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
    void import("../lib/artifacts")
      .then(({ fetchArtifactBody, getSafeImageMimeType }) =>
        fetchArtifactBody(origin, backendId, artifact.artifactId, {
          signal: controller.signal,
        }).then(({ entry }) => ({ entry, getSafeImageMimeType })),
      )
      .then(({ entry, getSafeImageMimeType }) => {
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

  const isSvg = artifact.kind === "svg";
  const imgMarker = isSvg
    ? { "data-inline-artifact-svg": "img" }
    : { "data-inline-artifact-image": "img" };

  return (
    <div
      ref={hostRef}
      className={`relative self-start ${isSvg ? "block w-full max-w-xl" : "w-fit max-w-full"} ${FRAME_CLASS}`}
    >
      {blobUrl ? (
        <>
          <button
            type="button"
            data-artifact-ref={artifact.artifactId}
            data-artifact-kind={artifact.kind}
            aria-label={`View ${artifact.title} full screen`}
            onClick={() => onOpen(artifact, { fullscreen: true })}
            className={`block cursor-zoom-in ${isSvg ? "w-full" : ""}`}
          >
            <img
              src={blobUrl}
              alt={artifact.title}
              {...imgMarker}
              className={
                isSvg
                  ? "block max-h-80 w-full object-contain"
                  : "block max-h-80 w-auto max-w-full object-contain"
              }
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
        <pre className="py-2 font-mono text-xs leading-[1.55]">
          <code>
            {diffLines.map((line, index) => {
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
    case "markdown":
      return (
        <MarkdownContent
          text={preview}
          className="p-3 text-sm leading-[var(--leading-prose)] text-[var(--text-primary)]"
        />
      );
    case "json":
      return (
        <pre className="p-3 font-mono text-xs leading-[1.55] text-[var(--text-primary)]">
          <HighlightedCode code={formatJsonArtifact(preview).formatted} lang="json" />
        </pre>
      );
    default:
      return (
        <pre className="whitespace-pre-wrap break-words p-3 font-mono text-xs leading-[var(--leading-prose)] text-[var(--text-primary)]">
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
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-[var(--text-primary)]">
          {artifact.title}
        </span>
        <span className="shrink-0 rounded-md bg-[var(--surface-subtle)] px-1.5 py-0.5 text-xs text-[var(--text-muted)]">
          {KIND_LABELS[artifact.kind] ?? artifact.kind}
        </span>
        {artifact.byteSize > 0 ? (
          <span className="shrink-0 font-mono text-xs text-[var(--text-muted)]">
            {formatByteSize(artifact.byteSize)}
          </span>
        ) : null}
        <button
          type="button"
          data-artifact-ref={artifact.artifactId}
          onClick={() => onOpen(artifact)}
          className="touch-target state-transition rounded-xl px-2 text-sm font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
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
      <div className="max-h-48 overflow-x-auto overflow-y-hidden">
        <InlineTextBody artifact={artifact} preview={preview} />
      </div>
    </div>
  );
});

export const InlineArtifactPreview = memo(function InlineArtifactPreview(
  props: InlineArtifactPreviewProps,
) {
  const { artifact, onOpen, cardActions, resolution, onResolve } = props;

  switch (artifact.kind) {
    case "image":
    case "svg":
      return <InlineMedia {...props} />;
    case "card":
      if (artifact.inlinePreview) {
        return (
          <Suspense fallback={<ArtifactChip artifact={artifact} onOpen={onOpen} />}>
            <LazyInlineCardPreview
              artifact={artifact}
              onOpen={onOpen}
              cardActions={cardActions}
              resolution={resolution}
              onResolve={onResolve}
            />
          </Suspense>
        );
      }
      return <ArtifactChip artifact={artifact} onOpen={onOpen} />;
    case "handoff":
      return (
        <Suspense fallback={<ArtifactChip artifact={artifact} onOpen={onOpen} />}>
          <LazyInlineHandoffPreview
            backendId={props.backendId}
            origin={props.origin}
            artifact={artifact}
            onOpen={onOpen}
          />
        </Suspense>
      );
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

const UserAttachmentThumbnail = memo(function UserAttachmentThumbnail({
  backendId,
  origin,
  artifact,
  onOpen,
}: {
  backendId: string;
  origin: string;
  artifact: ArtifactRef;
  onOpen: OpenArtifactFn;
}) {
  const hostRef = useRef<HTMLButtonElement | null>(null);
  const initialLocalUrl = getLocalArtifactBlobUrl(backendId, artifact.artifactId);
  const [visible, setVisible] = useState(initialLocalUrl !== null);
  const [blobUrl, setBlobUrl] = useState<string | null>(initialLocalUrl);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const seeded = getLocalArtifactBlobUrl(backendId, artifact.artifactId);
    if (seeded !== null) {
      setBlobUrl(seeded);
      setVisible(true);
      setFailed(false);
      return;
    }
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
  }, [backendId, artifact.artifactId]);

  useEffect(() => {
    if (!visible) return;
    const seeded = getLocalArtifactBlobUrl(backendId, artifact.artifactId);
    if (seeded !== null) {
      setBlobUrl(seeded);
      setFailed(false);
      return;
    }
    const controller = new AbortController();
    let objectUrl: string | null = null;
    setFailed(false);
    void import("../lib/artifacts")
      .then(({ fetchArtifactBody, getSafeImageMimeType }) =>
        fetchArtifactBody(origin, backendId, artifact.artifactId, {
          signal: controller.signal,
        }).then(({ entry }) => ({ entry, getSafeImageMimeType })),
      )
      .then(({ entry, getSafeImageMimeType }) => {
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
    };
  }, [visible, origin, backendId, artifact.artifactId, artifact.kind, artifact.mimeType]);

  if (failed) {
    return <ArtifactChip artifact={artifact} onOpen={(art) => onOpen(art)} />;
  }

  const isSvg = artifact.kind === "svg";
  const imgMarker = isSvg
    ? { "data-inline-artifact-svg": "img" }
    : { "data-inline-artifact-image": "img" };

  return (
    <button
      ref={hostRef}
      type="button"
      data-artifact-ref={artifact.artifactId}
      data-artifact-kind={artifact.kind}
      data-user-attachment-thumbnail="true"
      aria-label={`View ${artifact.title} full screen`}
      onClick={() => onOpen(artifact, { fullscreen: true })}
      className="state-transition block h-28 w-28 shrink-0 cursor-zoom-in overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] hover:border-[var(--border-strong)]"
    >
      {blobUrl ? (
        <img
          src={blobUrl}
          alt={artifact.title}
          {...imgMarker}
          className="block h-full w-full object-cover"
        />
      ) : (
        <span
          role="status"
          aria-label="Loading image"
          data-inline-artifact-loading="true"
          className="block h-full w-full animate-pulse bg-[var(--surface-subtle)]"
        />
      )}
    </button>
  );
});

export function UserMessageAttachments({
  refs,
  backendId,
  origin,
  onOpenArtifact,
}: {
  refs: ArtifactRef[];
  backendId: string;
  origin: string;
  onOpenArtifact?: OpenArtifactFn;
}) {
  if (refs.length === 0) return null;
  const mediaRefs = refs.filter((ref) => ref.kind === "image" || ref.kind === "svg");
  const fileRefs = refs.filter((ref) => ref.kind !== "image" && ref.kind !== "svg");
  const open: OpenArtifactFn = (art, options) => {
    const isMedia = art.kind === "image" || art.kind === "svg";
    onOpenArtifact?.(art, {
      ...options,
      gallery: options?.gallery ?? (isMedia && mediaRefs.length > 1 ? mediaRefs : undefined),
    });
  };

  return (
    <div data-testid="user-attachments" className="flex max-w-[85%] flex-col items-end gap-1.5">
      {mediaRefs.length > 0 ? (
        <div
          data-testid="user-attachment-thumbnails"
          className="flex flex-wrap justify-end gap-1.5"
        >
          {mediaRefs.map((ref) => (
            <UserAttachmentThumbnail
              key={ref.artifactId}
              backendId={backendId}
              origin={origin}
              artifact={ref}
              onOpen={open}
            />
          ))}
        </div>
      ) : null}
      {fileRefs.length > 0 ? (
        <div data-testid="user-attachment-files" className="flex flex-wrap justify-end gap-1.5">
          {fileRefs.map((ref) => (
            <ArtifactChip key={ref.artifactId} artifact={ref} onOpen={(art) => open(art)} />
          ))}
        </div>
      ) : null}
    </div>
  );
}
