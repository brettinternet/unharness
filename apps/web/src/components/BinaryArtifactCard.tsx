import { useCallback } from "react";
import { isBinaryArtifactMimeType } from "../lib/artifacts";
import { formatByteSize } from "../lib/format";
import type { ArtifactRef } from "../lib/timeline";
import { DownloadIcon } from "./Icons";

const SPECIALIZED_ARTIFACT_KINDS = new Set<ArtifactRef["kind"]>([
  "html",
  "svg",
  "image",
  "markdown",
  "diff",
  "json",
  "draft",
]);

export function isBinaryFallbackArtifact(kind: ArtifactRef["kind"], mimeType: string): boolean {
  return !SPECIALIZED_ARTIFACT_KINDS.has(kind) && isBinaryArtifactMimeType(mimeType);
}

export function BinaryArtifactCard({
  artifact,
  bytes,
  mimeType,
  blobUrl,
}: {
  artifact: ArtifactRef;
  bytes: Uint8Array;
  mimeType: string;
  blobUrl: string | null;
}) {
  const displayMime =
    (mimeType || artifact.mimeType).split(";")[0]?.trim() || "application/octet-stream";
  const byteSize = bytes.byteLength || artifact.byteSize;
  const downloadName = artifact.title.trim() || artifact.artifactId;

  const handleFallbackDownload = useCallback(() => {
    const url = URL.createObjectURL(
      new Blob([new Uint8Array(bytes)], { type: "application/octet-stream" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = downloadName;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }, [bytes, downloadName]);

  const actionClass =
    "touch-target state-transition inline-flex items-center gap-2 rounded-xl bg-[var(--action-primary-bg)] px-4 text-sm font-medium text-[var(--action-primary-fg)] hover:opacity-90";

  return (
    <div
      data-artifact-binary="true"
      data-artifact-mime={displayMime}
      className="flex flex-col items-start gap-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-5"
    >
      <div className="min-w-0 space-y-1">
        <div className="break-words text-sm font-semibold text-[var(--text-primary)]">
          {artifact.title}
        </div>
        <div className="flex flex-wrap items-center gap-2 font-mono text-xs text-[var(--text-muted)]">
          <span>{displayMime}</span>
          {byteSize > 0 ? <span>· {formatByteSize(byteSize)}</span> : null}
        </div>
      </div>

      {blobUrl ? (
        <a
          href={blobUrl}
          download={downloadName}
          data-artifact-binary-download="true"
          className={actionClass}
        >
          <DownloadIcon size={16} />
          <span>Download</span>
        </a>
      ) : (
        <button
          type="button"
          data-artifact-binary-download="true"
          onClick={handleFallbackDownload}
          className={actionClass}
        >
          <DownloadIcon size={16} />
          <span>Download</span>
        </button>
      )}
    </div>
  );
}
