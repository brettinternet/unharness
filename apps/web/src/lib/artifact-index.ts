import type { ArtifactRef, TimelineRow } from "./timeline";

export interface SessionArtifactEntry {
  artifact: ArtifactRef;
  /** Settled timeline row key that references this artifact, or null if unattached. */
  rowKey: string | null;
  /** Sequence order in the session timeline (higher = newer). */
  seq: number;
}

/**
 * Build a compact index of every artifact and draft created in the active session,
 * ordered newest-first, with the timeline `rowKey` for direct jump-to-row navigation.
 */
export function buildSessionArtifactIndex(
  rows: readonly TimelineRow[],
  artifacts: Readonly<Record<string, ArtifactRef>>,
): SessionArtifactEntry[] {
  const byId = new Map<string, SessionArtifactEntry>();

  for (const row of rows) {
    if (row.kind === "message") {
      for (const ref of row.artifactRefs) {
        const canonical = artifacts[ref.artifactId] ?? ref;
        byId.set(ref.artifactId, {
          artifact: canonical,
          rowKey: row.key,
          seq: row.endSeq,
        });
      }
    } else if (row.kind === "activity") {
      for (const step of row.steps) {
        const artifactId = step.detail?.artifactId;
        if (!artifactId) continue;
        const canonical = artifacts[artifactId];
        if (!canonical) continue;
        if (!byId.has(artifactId)) {
          byId.set(artifactId, {
            artifact: canonical,
            rowKey: row.key,
            seq: row.endSeq,
          });
        }
      }
    }
  }

  for (const [artifactId, ref] of Object.entries(artifacts)) {
    if (!byId.has(artifactId)) {
      byId.set(artifactId, {
        artifact: ref,
        rowKey: null,
        seq: 0,
      });
    }
  }

  return Array.from(byId.values()).sort((a, b) => b.seq - a.seq);
}

export function filterSessionArtifacts(
  entries: readonly SessionArtifactEntry[],
  query: string,
): SessionArtifactEntry[] {
  const trimmed = query.trim().toLowerCase();
  if (trimmed.length === 0) return [...entries];
  return entries.filter(({ artifact }) => {
    return (
      artifact.title.toLowerCase().includes(trimmed) ||
      artifact.kind.toLowerCase().includes(trimmed) ||
      artifact.mimeType.toLowerCase().includes(trimmed)
    );
  });
}
