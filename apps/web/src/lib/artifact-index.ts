import {
  extractPlainText,
  formatDisplayHost,
  type InlineNode,
  type MarkdownBlock,
  parseMarkdownBlock,
  splitMarkdownBlocks,
} from "./markdown";
import type { ArtifactRef, TimelineRow } from "./timeline";

export interface SessionArtifactEntry {
  artifact: ArtifactRef;
  /** Settled timeline row key that references this artifact, or null if unattached. */
  rowKey: string | null;
  /** Sequence order in the session timeline (higher = newer). */
  seq: number;
}

export interface SessionLinkEntry {
  href: string;
  host: string;
  displayHost: string;
  label: string;
  rowKey: string;
  seq: number;
}

/**
 * Build a compact index of user-facing artifacts and drafts created in the active session,
 * ordered newest-first, with the timeline `rowKey` for direct jump-to-row navigation.
 *
 * Raw tool-output overflow artifacts referenced only by `activity` / `tool.completed` steps
 * are excluded from the default index and remain openable from their expanded activity step.
 */
export function buildSessionArtifactIndex(
  rows: readonly TimelineRow[],
  artifacts: Readonly<Record<string, ArtifactRef>>,
): SessionArtifactEntry[] {
  const byId = new Map<string, SessionArtifactEntry>();
  const activityArtifactIds = new Set<string>();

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
        if (artifactId) {
          activityArtifactIds.add(artifactId);
        }
      }
    }
  }

  for (const [artifactId, ref] of Object.entries(artifacts)) {
    if (!byId.has(artifactId) && !activityArtifactIds.has(artifactId)) {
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

function isHttpLink(href: string): boolean {
  return href.startsWith("https://") || href.startsWith("http://");
}

function collectLinksFromInlines(
  nodes: readonly InlineNode[],
  onLink: (href: string, host: string, label: string) => void,
): void {
  for (const node of nodes) {
    switch (node.type) {
      case "link": {
        if (isHttpLink(node.href)) {
          const displayHost = formatDisplayHost(node.host);
          const label = extractPlainText(node.children).trim() || displayHost;
          onLink(node.href, node.host, label);
        }
        break;
      }
      case "inert_image": {
        if (node.href && node.host && isHttpLink(node.href)) {
          const displayHost = formatDisplayHost(node.host);
          const label = node.alt.trim() || displayHost;
          onLink(node.href, node.host, label);
        }
        break;
      }
      case "strong":
      case "em":
      case "del":
        collectLinksFromInlines(node.children, onLink);
        break;
      case "text":
      case "code":
      case "math":
        break;
    }
  }
}

function collectLinksFromBlock(
  block: MarkdownBlock,
  onLink: (href: string, host: string, label: string) => void,
): void {
  switch (block.type) {
    case "heading":
    case "paragraph":
      collectLinksFromInlines(block.inlines, onLink);
      break;
    case "blockquote":
    case "callout":
      for (const child of block.blocks) {
        collectLinksFromBlock(child, onLink);
      }
      break;
    case "list":
      for (const item of block.items) {
        collectLinksFromInlines(item.inlines, onLink);
        for (const child of item.children) {
          collectLinksFromBlock(child, onLink);
        }
      }
      break;
    case "table":
      for (const cell of block.headers) {
        collectLinksFromInlines(cell, onLink);
      }
      for (const row of block.rows) {
        for (const cell of row) {
          collectLinksFromInlines(cell, onLink);
        }
      }
      break;
    case "code":
    case "mermaid":
    case "math":
    case "hr":
      break;
  }
}

/**
 * Extract safe `http:` / `https:` links from settled message Markdown, deduplicated by `href`
 * keeping the newest occurrence and ordered newest-first.
 */
export function buildSessionLinkIndex(rows: readonly TimelineRow[]): SessionLinkEntry[] {
  const byHref = new Map<string, { entry: SessionLinkEntry; order: number }>();
  let order = 0;

  for (const row of rows) {
    if (row.kind !== "message" || row.live || row.text.length === 0) continue;
    if (!/https?:/i.test(row.text)) continue;

    const blocks = splitMarkdownBlocks(row.text);
    for (const blockText of blocks) {
      const parsed = parseMarkdownBlock(blockText);
      collectLinksFromBlock(parsed, (href, host, label) => {
        order += 1;
        const existing = byHref.get(href);
        if (!existing || row.endSeq >= existing.entry.seq) {
          byHref.set(href, {
            entry: {
              href,
              host,
              displayHost: formatDisplayHost(host),
              label,
              rowKey: row.key,
              seq: row.endSeq,
            },
            order,
          });
        }
      });
    }
  }

  return Array.from(byHref.values())
    .sort((a, b) => b.entry.seq - a.entry.seq || b.order - a.order)
    .map((item) => item.entry);
}

export function filterSessionLinks(
  entries: readonly SessionLinkEntry[],
  query: string,
): SessionLinkEntry[] {
  const trimmed = query.trim().toLowerCase();
  if (trimmed.length === 0) return [...entries];
  return entries.filter((entry) => {
    return (
      entry.label.toLowerCase().includes(trimmed) ||
      entry.host.toLowerCase().includes(trimmed) ||
      entry.displayHost.toLowerCase().includes(trimmed) ||
      entry.href.toLowerCase().includes(trimmed)
    );
  });
}
