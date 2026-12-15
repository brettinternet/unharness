import { memo } from "react";
import { formatByteSize } from "../lib/artifacts";
import type { ArtifactRef } from "../lib/timeline";

export interface ArtifactChipProps {
  artifact: ArtifactRef;
  onOpen: (artifact: ArtifactRef) => void;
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

export const ArtifactChip = memo(function ArtifactChip({ artifact, onOpen }: ArtifactChipProps) {
  const kindLabel = KIND_LABELS[artifact.kind] ?? artifact.kind;
  const sizeLabel = artifact.byteSize > 0 ? formatByteSize(artifact.byteSize) : null;

  return (
    <button
      type="button"
      data-artifact-ref={artifact.artifactId}
      data-artifact-kind={artifact.kind}
      onClick={() => onOpen(artifact)}
      aria-label={`Open ${kindLabel} artifact: ${artifact.title}`}
      className="touch-target state-transition inline-flex max-w-full items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] px-3 py-1.5 text-left text-[var(--text-sm)] text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--surface-subtle)]"
    >
      <span className="truncate font-medium">{artifact.title}</span>
      <span className="shrink-0 rounded-md bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[var(--text-xs)] text-[var(--text-muted)]">
        {kindLabel}
      </span>
      {sizeLabel ? (
        <span className="shrink-0 font-mono text-[var(--text-xs)] text-[var(--text-muted)]">
          {sizeLabel}
        </span>
      ) : null}
    </button>
  );
});
