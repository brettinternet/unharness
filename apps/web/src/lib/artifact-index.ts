import {
  extractPlainText,
  formatDisplayHost,
  type InlineNode,
  type MarkdownBlock,
  parseMarkdownBlock,
  splitMarkdownBlocks,
  splitTextWithBareLinks,
} from "./markdown";
import type { ArtifactRef, TimelineRow } from "./timeline";

export interface SessionArtifactEntry {
  artifact: ArtifactRef;
  /** Settled timeline row key that references this artifact, or null if unattached. */
  rowKey: string | null;
  /** Sequence order in the session timeline (higher = newer). */
  seq: number;
  /** ISO-8601 timestamp from the referencing message row, when available. */
  timestamp?: string;
  /** True when the artifact is transient/operational (e.g. a resolved card). */
  ephemeral?: boolean;
  /** Older coalesced entries sharing the same `(kind, title)`, newest-first. */
  olderEntries?: readonly SessionArtifactEntry[];
}

export interface SessionLinkEntry {
  href: string;
  host: string;
  displayHost: string;
  label: string;
  rowKey: string;
  seq: number;
  /** ISO-8601 timestamp from the referencing message row, when available. */
  timestamp?: string;
  /** True when the link is transient (loopback/local dev URL or only from resolved cards). */
  ephemeral?: boolean;
  /** Older coalesced links from repeated cards with the same `(label, displayHost)`, newest-first. */
  olderEntries?: readonly SessionLinkEntry[];
}

export type RecencyBucket = "today" | "week" | "month" | "older";

export interface RecencyGroup<T> {
  bucket: RecencyBucket;
  label: string;
  items: T[];
}

export const DEFAULT_RECENT_LINKS_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_LINK_CACHE_ENTRIES = 1000;

interface ExtractedLink {
  href: string;
  host: string;
  displayHost: string;
  label: string;
}

const messageLinkCache = new Map<string, { text: string; links: readonly ExtractedLink[] }>();
const cardLinkCache = new Map<string, { preview: string; links: readonly ExtractedLink[] }>();

function parseSafeIndexUrl(raw: string): { href: string; host: string } | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (!parsed.hostname || parsed.username !== "" || parsed.password !== "") return null;
  return { href: parsed.href, host: parsed.host };
}

function collectBareUrlsFromText(text: string, fallbackLabel: string, out: ExtractedLink[]): void {
  for (const segment of splitTextWithBareLinks(text, { httpOnly: true })) {
    if (segment.type !== "link") continue;
    const displayHost = formatDisplayHost(segment.host);
    out.push({
      href: segment.href,
      host: segment.host,
      displayHost,
      label: fallbackLabel || displayHost,
    });
  }
}

function collectLinksFromCardBlocks(
  blocks: unknown,
  cardTitle: string,
  depth: number,
  out: ExtractedLink[],
): void {
  if (!Array.isArray(blocks) || depth > 4) return;
  for (const raw of blocks) {
    if (!raw || typeof raw !== "object") continue;
    const block = raw as Record<string, unknown>;
    switch (block.type) {
      case "actions": {
        if (!Array.isArray(block.items)) break;
        for (const item of block.items) {
          if (!item || typeof item !== "object") continue;
          const act = item as Record<string, unknown>;
          if (act.action !== "open_url" || typeof act.url !== "string") continue;
          const safe = parseSafeIndexUrl(act.url);
          if (!safe) continue;
          const displayHost = formatDisplayHost(safe.host);
          const actionLabel = typeof act.label === "string" ? act.label.trim() : "";
          const label =
            actionLabel && actionLabel.toLowerCase() !== "open"
              ? actionLabel
              : cardTitle || displayHost;
          out.push({ href: safe.href, host: safe.host, displayHost, label });
        }
        break;
      }
      case "callout":
        if (typeof block.text === "string") {
          collectBareUrlsFromText(block.text, cardTitle, out);
        }
        break;
      case "fields":
        if (Array.isArray(block.items)) {
          for (const item of block.items) {
            if (
              item &&
              typeof item === "object" &&
              typeof (item as { value?: unknown }).value === "string"
            ) {
              collectBareUrlsFromText((item as { value: string }).value, cardTitle, out);
            }
          }
        }
        break;
      case "list":
        if (Array.isArray(block.items)) {
          for (const item of block.items) {
            if (!item || typeof item !== "object") continue;
            const entry = item as { title?: unknown; subtitle?: unknown };
            if (typeof entry.title === "string")
              collectBareUrlsFromText(entry.title, cardTitle, out);
            if (typeof entry.subtitle === "string") {
              collectBareUrlsFromText(entry.subtitle, cardTitle, out);
            }
          }
        }
        break;
      case "section":
        collectLinksFromCardBlocks(block.blocks, cardTitle, depth + 1, out);
        break;
    }
  }
}

function extractLinksFromCardArtifact(ref: ArtifactRef): readonly ExtractedLink[] {
  if (ref.kind !== "card" || !ref.inlinePreview || !/https?:/i.test(ref.inlinePreview)) {
    return [];
  }
  const cached = cardLinkCache.get(ref.artifactId);
  if (cached && cached.preview === ref.inlinePreview) {
    return cached.links;
  }

  const extracted: ExtractedLink[] = [];
  try {
    const parsed = JSON.parse(ref.inlinePreview) as Record<string, unknown>;
    if (parsed && typeof parsed === "object" && parsed.version === 1) {
      const cardTitle =
        typeof parsed.title === "string" && parsed.title.trim().length > 0
          ? parsed.title.trim()
          : ref.title;
      collectLinksFromCardBlocks(parsed.blocks, cardTitle, 0, extracted);
    }
  } catch {
    // Ignore truncated or malformed previews.
  }

  if (cardLinkCache.size >= MAX_LINK_CACHE_ENTRIES) {
    const oldestKey = cardLinkCache.keys().next().value;
    if (oldestKey !== undefined) {
      cardLinkCache.delete(oldestKey);
    }
  }
  cardLinkCache.set(ref.artifactId, { preview: ref.inlinePreview, links: extracted });
  return extracted;
}

function extractLinksFromMessage(rowKey: string, text: string): readonly ExtractedLink[] {
  const cached = messageLinkCache.get(rowKey);
  if (cached && cached.text === text) {
    return cached.links;
  }

  const extracted: ExtractedLink[] = [];
  if (text.length > 0 && /https?:/i.test(text)) {
    const blocks = splitMarkdownBlocks(text);
    for (const blockText of blocks) {
      const parsed = parseMarkdownBlock(blockText);
      collectLinksFromBlock(parsed, (href, host, label) => {
        extracted.push({
          href,
          host,
          displayHost: formatDisplayHost(host),
          label,
        });
      });
    }
  }

  if (messageLinkCache.size >= MAX_LINK_CACHE_ENTRIES) {
    const oldestKey = messageLinkCache.keys().next().value;
    if (oldestKey !== undefined) {
      messageLinkCache.delete(oldestKey);
    }
  }
  messageLinkCache.set(rowKey, { text, links: extracted });
  return extracted;
}

const TRACKING_QUERY_PARAM_RE =
  /^(?:utm_[a-z0-9_]+|fbclid|gclid|mc_cid|mc_eid|ref_src|ref_url|igshid|si)$/i;

/**
 * Return true for loopback and local-network development hostnames that are
 * useful in the moment but rarely useful for historical lookup.
 */
export function isEphemeralLinkHost(host: string): boolean {
  const withoutPort = host.startsWith("[")
    ? host.slice(1, host.indexOf("]") === -1 ? host.length : host.indexOf("]"))
    : (host.split(":")[0] ?? host);
  const lower = withoutPort.toLowerCase();
  return (
    lower === "localhost" ||
    lower === "127.0.0.1" ||
    lower === "::1" ||
    lower === "0.0.0.0" ||
    lower.endsWith(".localhost") ||
    lower.endsWith(".local")
  );
}

/**
 * Canonicalize an `http:` / `https:` URL for deduplication:
 * strips `#fragment`, trailing path slash (except `/`), leading `www.`,
 * and common tracking query parameters, and sorts remaining query parameters.
 */
export function canonicalizeLinkHref(href: string): string {
  let parsed: URL;
  try {
    parsed = new URL(href);
  } catch {
    return href;
  }
  const host = parsed.host.toLowerCase().replace(/^www\./, "");
  const pathname =
    parsed.pathname.length > 1 && parsed.pathname.endsWith("/")
      ? parsed.pathname.slice(0, -1)
      : parsed.pathname;
  const keptParams: [string, string][] = [];
  for (const [key, value] of parsed.searchParams.entries()) {
    if (!TRACKING_QUERY_PARAM_RE.test(key)) {
      keptParams.push([key, value]);
    }
  }
  keptParams.sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
  const search = keptParams.length > 0 ? `?${new URLSearchParams(keptParams).toString()}` : "";
  return `${parsed.protocol}//${host}${pathname}${search}`;
}

/**
 * Split index entries into durable items and a count of ephemeral items.
 */
export function splitEntriesByEphemeral<T extends { ephemeral?: boolean }>(
  entries: readonly T[],
): { durable: T[]; ephemeralCount: number } {
  const durable: T[] = [];
  let ephemeralCount = 0;
  for (const entry of entries) {
    if (entry.ephemeral) {
      ephemeralCount += 1;
    } else {
      durable.push(entry);
    }
  }
  return { durable, ephemeralCount };
}

/**
 * Build a compact index of user-facing artifacts and drafts created in the active session,
 * ordered newest-first, coalescing repeated `(kind, title)` entries onto the newest occurrence
 * and tagging resolved cards as `ephemeral`.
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
      const isResolvedMessage = row.resolution?.state === "done";
      for (const ref of row.artifactRefs) {
        const canonical = artifacts[ref.artifactId] ?? ref;
        const entry: SessionArtifactEntry = {
          artifact: canonical,
          rowKey: row.key,
          seq: row.endSeq,
          timestamp: row.timestamp,
        };
        if (canonical.kind === "card" && isResolvedMessage) {
          entry.ephemeral = true;
        }
        byId.set(ref.artifactId, entry);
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

  const sorted = Array.from(byId.values()).sort((a, b) => b.seq - a.seq);
  const coalesced: SessionArtifactEntry[] = [];
  const groupByKey = new Map<
    string,
    { primary: SessionArtifactEntry; older: SessionArtifactEntry[] }
  >();

  for (const entry of sorted) {
    const normalizedTitle = entry.artifact.title.trim().toLowerCase();
    if (normalizedTitle.length === 0) {
      coalesced.push(entry);
      continue;
    }
    const groupKey = `${entry.artifact.kind}\0${normalizedTitle}`;
    const existing = groupByKey.get(groupKey);
    if (!existing) {
      const group = { primary: { ...entry }, older: [] as SessionArtifactEntry[] };
      groupByKey.set(groupKey, group);
      coalesced.push(group.primary);
    } else {
      existing.older.push(entry);
      if (!entry.ephemeral && existing.primary.ephemeral) {
        delete existing.primary.ephemeral;
      }
    }
  }

  for (const group of groupByKey.values()) {
    if (group.older.length > 0) {
      group.primary.olderEntries = group.older;
    }
  }

  return coalesced;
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
 * Extract safe `http:` / `https:` links from settled message Markdown and card artifacts,
 * deduplicated by canonical URL keeping the newest occurrence, coalescing repeated card
 * action links across rows that share `(label, displayHost)`, and tagging loopback URLs
 * or links only from resolved cards as `ephemeral`.
 */
export function buildSessionLinkIndex(rows: readonly TimelineRow[]): SessionLinkEntry[] {
  const byCanonicalHref = new Map<
    string,
    {
      entry: SessionLinkEntry;
      order: number;
      hasDurableSource: boolean;
      fromCardOnly: boolean;
    }
  >();
  let order = 0;

  for (const row of rows) {
    if (row.kind !== "message" || row.live) continue;

    const isResolvedMessage = row.resolution?.state === "done";
    const sourcedLinks: { link: ExtractedLink; fromCard: boolean; ephemeralSource: boolean }[] = [];
    if (row.text.length > 0) {
      for (const link of extractLinksFromMessage(row.key, row.text)) {
        sourcedLinks.push({ link, fromCard: false, ephemeralSource: false });
      }
    }
    for (const ref of row.artifactRefs) {
      if (ref.kind === "card" && ref.inlinePreview) {
        for (const link of extractLinksFromCardArtifact(ref)) {
          sourcedLinks.push({ link, fromCard: true, ephemeralSource: isResolvedMessage });
        }
      }
    }
    if (sourcedLinks.length === 0) continue;

    for (const { link, fromCard, ephemeralSource } of sourcedLinks) {
      order += 1;
      const canonicalKey = canonicalizeLinkHref(link.href);
      const isDurable = !ephemeralSource && !isEphemeralLinkHost(link.host);
      const existing = byCanonicalHref.get(canonicalKey);
      if (!existing) {
        byCanonicalHref.set(canonicalKey, {
          entry: {
            href: link.href,
            host: link.host,
            displayHost: link.displayHost,
            label: link.label,
            rowKey: row.key,
            seq: row.endSeq,
            timestamp: row.timestamp,
          },
          order,
          hasDurableSource: isDurable,
          fromCardOnly: fromCard,
        });
      } else {
        existing.hasDurableSource = existing.hasDurableSource || isDurable;
        existing.fromCardOnly = existing.fromCardOnly && fromCard;
        if (row.endSeq >= existing.entry.seq) {
          existing.entry = {
            href: link.href,
            host: link.host,
            displayHost: link.displayHost,
            label: link.label,
            rowKey: row.key,
            seq: row.endSeq,
            timestamp: row.timestamp,
          };
          existing.order = order;
        }
      }
    }
  }

  const sorted = Array.from(byCanonicalHref.values()).sort(
    (a, b) => b.entry.seq - a.entry.seq || b.order - a.order,
  );

  for (const item of sorted) {
    if (!item.hasDurableSource) {
      item.entry.ephemeral = true;
    }
  }

  // Coalesce repeated card links across distinct rows sharing (normalizedLabel, displayHost).
  const coalesced: SessionLinkEntry[] = [];
  const cardGroups = new Map<
    string,
    { primary: SessionLinkEntry; older: SessionLinkEntry[]; rowKeys: Set<string> }
  >();

  for (const item of sorted) {
    const normalizedLabel = item.entry.label.trim().toLowerCase();
    if (!item.fromCardOnly || normalizedLabel.length === 0) {
      coalesced.push(item.entry);
      continue;
    }
    const groupKey = `${normalizedLabel}\0${item.entry.displayHost.toLowerCase()}`;
    const existing = cardGroups.get(groupKey);
    if (!existing) {
      const group = {
        primary: item.entry,
        older: [] as SessionLinkEntry[],
        rowKeys: new Set([item.entry.rowKey]),
      };
      cardGroups.set(groupKey, group);
      coalesced.push(group.primary);
    } else if (existing.rowKeys.has(item.entry.rowKey)) {
      // Distinct links inside the same card stay separate.
      coalesced.push(item.entry);
    } else {
      existing.rowKeys.add(item.entry.rowKey);
      existing.older.push(item.entry);
      if (!item.entry.ephemeral && existing.primary.ephemeral) {
        delete existing.primary.ephemeral;
      }
    }
  }

  for (const group of cardGroups.values()) {
    if (group.older.length > 0) {
      group.primary.olderEntries = group.older;
    }
  }

  return coalesced;
}

/**
 * Split session links into those within the last `maxAgeDays` days and a count of older links.
 * Entries without a valid timestamp are treated as recent so they are never silently hidden.
 */
export function splitLinksByRecency(
  entries: readonly SessionLinkEntry[],
  nowMs = Date.now(),
  maxAgeDays = DEFAULT_RECENT_LINKS_DAYS,
): { recent: SessionLinkEntry[]; olderCount: number } {
  const cutoffMs = nowMs - maxAgeDays * DAY_MS;
  const recent: SessionLinkEntry[] = [];
  let olderCount = 0;
  for (const entry of entries) {
    const parsed = entry.timestamp ? Date.parse(entry.timestamp) : Number.NaN;
    if (Number.isNaN(parsed) || parsed >= cutoffMs) {
      recent.push(entry);
    } else {
      olderCount += 1;
    }
  }
  return { recent, olderCount };
}

const RECENCY_BUCKET_LABELS: Record<RecencyBucket, string> = {
  today: "Today",
  week: "Last 7 days",
  month: "Last 30 days",
  older: "Older",
};

function classifyRecencyBucket(timestamp: string | undefined, nowMs: number): RecencyBucket {
  const parsed = timestamp ? Date.parse(timestamp) : Number.NaN;
  if (Number.isNaN(parsed)) return "today";
  const nowDate = new Date(nowMs);
  const startOfTodayMs = new Date(
    nowDate.getFullYear(),
    nowDate.getMonth(),
    nowDate.getDate(),
  ).getTime();
  if (parsed >= startOfTodayMs) return "today";
  if (parsed >= nowMs - 7 * DAY_MS) return "week";
  if (parsed >= nowMs - 30 * DAY_MS) return "month";
  return "older";
}

/**
 * Group newest-first index entries into recency buckets (`Today`, `Last 7 days`, `Last 30 days`, `Older`),
 * preserving entry order within each bucket.
 */
export function groupEntriesByRecency<T extends { timestamp?: string }>(
  entries: readonly T[],
  nowMs = Date.now(),
): RecencyGroup<T>[] {
  const groups = new Map<RecencyBucket, T[]>();
  const order: RecencyBucket[] = ["today", "week", "month", "older"];
  for (const entry of entries) {
    const bucket = classifyRecencyBucket(entry.timestamp, nowMs);
    let list = groups.get(bucket);
    if (!list) {
      list = [];
      groups.set(bucket, list);
    }
    list.push(entry);
  }
  const result: RecencyGroup<T>[] = [];
  for (const bucket of order) {
    const items = groups.get(bucket);
    if (items && items.length > 0) {
      result.push({ bucket, label: RECENCY_BUCKET_LABELS[bucket], items });
    }
  }
  return result;
}

export function filterSessionLinks(
  entries: readonly SessionLinkEntry[],
  query: string,
): SessionLinkEntry[] {
  const trimmed = query.trim().toLowerCase();
  if (trimmed.length === 0) return [...entries];
  const matches = (entry: SessionLinkEntry): boolean =>
    entry.label.toLowerCase().includes(trimmed) ||
    entry.host.toLowerCase().includes(trimmed) ||
    entry.displayHost.toLowerCase().includes(trimmed) ||
    entry.href.toLowerCase().includes(trimmed);
  const result: SessionLinkEntry[] = [];
  for (const entry of entries) {
    if (matches(entry)) {
      result.push(entry);
    }
    if (entry.olderEntries) {
      for (const older of entry.olderEntries) {
        if (matches(older)) {
          result.push(older);
        }
      }
    }
  }
  return result;
}
