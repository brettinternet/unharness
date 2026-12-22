import {
  CARD_ARTIFACT_MIME_TYPE,
  HANDOFF_ARTIFACT_MIME_TYPE,
  parseCardArtifact,
} from "@unharness/protocol";
import { lazy, memo, Suspense, useMemo, useState } from "react";
import { detectDelimitedFormat } from "../lib/artifact-viewers";
import { decodeArtifactText, getSafeImageMimeType } from "../lib/artifacts";
import type { ArtifactRef } from "../lib/timeline";
import { BinaryArtifactCard, isBinaryFallbackArtifact } from "./BinaryArtifactCard";
import { type CardActionHandlers, CardArtifactView } from "./CardArtifactView";
import { DelimitedTableView } from "./DelimitedTableView";
import { DiffView } from "./DiffView";
import { DraftCard } from "./DraftCard";
import { JsonArtifactView } from "./JsonArtifactView";
import { MarkdownContent } from "./MarkdownContent";

const LazyHandoffArtifactViewerBody = lazy(() =>
  import("./HandoffArtifactView").then((m) => ({ default: m.HandoffArtifactViewerBody })),
);

export const CardArtifactViewerBody = memo(function CardArtifactViewerBody({
  text,
  cardActions,
}: {
  text: string;
  cardActions?: CardActionHandlers;
}) {
  const parsed = useMemo(() => parseCardArtifact(text), [text]);
  const [mode, setMode] = useState<"card" | "raw">("card");

  if (!parsed.ok) {
    return (
      <div data-card-fallback="json" className="min-w-0">
        <JsonArtifactView text={text} />
      </div>
    );
  }

  const tabClass = (active: boolean) =>
    `state-transition rounded-lg px-2.5 py-1 text-xs font-medium ${
      active
        ? "bg-[var(--surface-canvas)] text-[var(--text-primary)] shadow-xs"
        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
    }`;

  return (
    <div data-artifact-card-viewer="true" className="flex min-w-0 flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <div
          role="tablist"
          aria-label="Card view mode"
          className="inline-flex shrink-0 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-0.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === "card"}
            data-testid="card-mode-card"
            onClick={() => setMode("card")}
            className={tabClass(mode === "card")}
          >
            Card
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "raw"}
            data-testid="card-mode-raw"
            onClick={() => setMode("raw")}
            className={tabClass(mode === "raw")}
          >
            Raw JSON
          </button>
        </div>
      </div>

      {mode === "card" ? (
        <CardArtifactView card={parsed.card} {...cardActions} />
      ) : (
        <JsonArtifactView text={text} />
      )}
    </div>
  );
});

export interface ArtifactBodyContentProps {
  backendId: string;
  origin: string;
  artifact: ArtifactRef;
  bytes: Uint8Array;
  mimeType: string;
  blobUrl: string | null;
  cardActions?: CardActionHandlers;
  onHandoffCreated?: () => void;
}

/**
 * Pure renderer for fetched artifact bytes.
 *
 * Security invariants (`docs/security.md` §5):
 * - `html` renders ONLY inside `<iframe sandbox="" srcDoc={...}>` (scriptless, opaque origin,
 *   no `allow-same-origin`, inherits parent strict CSP).
 * - `svg` renders ONLY through `<img src="blob:...">` (scripts and subresources never execute).
 * - `markdown` renders through safe `MarkdownContent` (no raw HTML, remote images inert).
 * - `card` renders declarative schema-validated blocks natively without raw HTML or JS execution.
 */
function resolveEffectiveArtifactKind(
  kind: ArtifactRef["kind"],
  effectiveMime: string,
): ArtifactRef["kind"] {
  if (kind !== "text") return kind;
  const normalized = effectiveMime.split(";")[0]?.trim().toLowerCase() ?? "";
  if (normalized === CARD_ARTIFACT_MIME_TYPE) return "card";
  if (normalized === HANDOFF_ARTIFACT_MIME_TYPE) return "handoff";
  if (normalized === "application/json" || normalized.endsWith("+json")) return "json";
  if (normalized === "text/markdown") return "markdown";
  if (normalized === "text/x-diff" || normalized === "text/diff") return "diff";
  return kind;
}

export const ArtifactBodyContent = memo(function ArtifactBodyContent({
  backendId,
  origin,
  artifact,
  bytes,
  mimeType,
  blobUrl,
  cardActions,
  onHandoffCreated,
}: ArtifactBodyContentProps) {
  const effectiveMime = mimeType || artifact.mimeType;
  const effectiveKind = resolveEffectiveArtifactKind(artifact.kind, effectiveMime);
  const isBinary = isBinaryFallbackArtifact(effectiveKind, effectiveMime);

  const text = useMemo(() => {
    if (
      effectiveKind === "image" ||
      effectiveKind === "svg" ||
      effectiveKind === "draft" ||
      isBinary
    ) {
      return "";
    }
    return decodeArtifactText(bytes);
  }, [effectiveKind, bytes, isBinary]);

  switch (effectiveKind) {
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
      const safeMime = getSafeImageMimeType(effectiveMime, "image");
      if (!blobUrl || safeMime === "application/octet-stream") {
        return (
          <p className="text-sm text-[var(--text-secondary)]">
            Unsupported image type ({effectiveMime}).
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
      return <DiffView text={text} artifactId={artifact.artifactId} />;

    case "json":
      return <JsonArtifactView text={text} />;

    case "card":
      return (
        <CardArtifactViewerBody key={artifact.artifactId} text={text} cardActions={cardActions} />
      );

    case "handoff":
      return (
        <Suspense
          fallback={
            <div role="status" className="py-4 text-center text-sm text-[var(--text-muted)]">
              Loading handoff…
            </div>
          }
        >
          <LazyHandoffArtifactViewerBody
            key={artifact.artifactId}
            text={text}
            onHandoffCreated={onHandoffCreated}
          />
        </Suspense>
      );

    case "draft":
      return <DraftCard backendId={backendId} origin={origin} artifact={artifact} />;

    default: {
      if (isBinary) {
        return (
          <BinaryArtifactCard
            artifact={artifact}
            bytes={bytes}
            mimeType={effectiveMime}
            blobUrl={blobUrl}
          />
        );
      }
      const delimited = detectDelimitedFormat(effectiveMime, artifact.title);
      if (delimited) {
        return <DelimitedTableView text={text} format={delimited} />;
      }
      return (
        <pre
          data-artifact-text="true"
          className="whitespace-pre-wrap break-words rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-3 font-mono text-xs leading-[var(--leading-prose)] text-[var(--text-primary)]"
        >
          {text}
        </pre>
      );
    }
  }
});
