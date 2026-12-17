import {
  type ArtifactDraft,
  type ArtifactKind,
  assertSecureUspUrl,
  type ProblemDetails,
  ProblemDetailsSchema,
  USP_BASE_PATH,
  type UspAuth,
} from "@unharness/protocol";
import { buildAuthRequestInit, type FetchLike, resolveRequestAuth, UspApiError } from "./api";
import { getLocalSeededArtifact, registerArtifactCachePurger } from "./artifact-helpers";
import type { ArtifactRef } from "./timeline";

export {
  buildDraftRevisePrompt,
  clearDraftEdits,
  copyTextToClipboard,
  type DiffLine,
  deleteDraftEdit,
  formatJsonArtifact,
  getDraftEdit,
  hydrateDraftEdits,
  loadDraftEdit,
  parseDiffLines,
  purgeArtifactCache,
  setDraftEdit,
} from "./artifact-helpers";
export { formatByteSize } from "./format";

const MAX_CACHE_ENTRIES = 32;
const MAX_CACHE_BYTES = 16 * 1024 * 1024; // 16 MiB

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder("utf-8", { fatal: false });

const SAFE_IMAGE_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
  "image/bmp",
  "image/x-icon",
  "image/vnd.microsoft.icon",
  "image/svg+xml",
]);

const TEXT_APP_SUBTYPES = new Set([
  "json",
  "xml",
  "javascript",
  "ecmascript",
  "typescript",
  "x-javascript",
  "x-typescript",
  "yaml",
  "x-yaml",
  "toml",
  "x-toml",
  "sql",
  "graphql",
  "x-sh",
  "x-shellscript",
  "x-ndjson",
  "ndjson",
  "jsonl",
  "x-www-form-urlencoded",
]);

export interface ParsedCacheControl {
  maxAgeSec: number | null;
  noCache: boolean;
  noStore: boolean;
  immutable: boolean;
}

export interface CachedArtifactBody {
  backendId: string;
  artifactId: string;
  etag: string | null;
  mimeType: string;
  bytes: Uint8Array;
  fetchedAt: number;
  expiresAt: number | null;
  immutable: boolean;
  noCache: boolean;
}

export interface ArtifactFetchResult {
  entry: CachedArtifactBody;
  source: "cache" | "revalidated_304" | "network";
}

const artifactCache = new Map<string, CachedArtifactBody>();
let cachedTotalBytes = 0;

function cacheKey(backendId: string, artifactId: string): string {
  return `${backendId}\0${artifactId}`;
}

export function isInlinePreviewComplete(artifact: ArtifactRef): boolean {
  if (artifact.inlinePreview === undefined) {
    return artifact.byteSize === 0;
  }
  return utf8Encoder.encode(artifact.inlinePreview).byteLength >= artifact.byteSize;
}

export function decodeArtifactText(bytes: Uint8Array): string {
  return utf8Decoder.decode(bytes);
}

/**
 * Returns true for binary / non-text MIME types (e.g. `application/pdf`, `application/octet-stream`,
 * `application/zip`, `audio/*`, `video/*`) that must not fall through to UTF-8 text decoding.
 */
export function isBinaryArtifactMimeType(mimeType: string): boolean {
  const normalized = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (!normalized || normalized.startsWith("text/")) return false;
  if (normalized.endsWith("+json") || normalized.endsWith("+xml")) return false;
  if (normalized.startsWith("application/") && TEXT_APP_SUBTYPES.has(normalized.slice(12))) {
    return false;
  }
  return true;
}

export function getSafeImageMimeType(mimeType: string, kind: ArtifactKind): string {
  if (kind === "svg") {
    return "image/svg+xml";
  }
  const normalized = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (SAFE_IMAGE_MIME_TYPES.has(normalized)) {
    return normalized;
  }
  return "application/octet-stream";
}

export function parseCacheControl(header: string | null): ParsedCacheControl {
  if (!header) {
    return { maxAgeSec: null, noCache: false, noStore: false, immutable: false };
  }
  let maxAgeSec: number | null = null;
  let noCache = false;
  let noStore = false;
  let immutable = false;

  for (const rawDirective of header.split(",")) {
    const directive = rawDirective.trim().toLowerCase();
    if (!directive) continue;
    if (directive === "no-cache") {
      noCache = true;
    } else if (directive === "no-store") {
      noStore = true;
    } else if (directive === "immutable") {
      immutable = true;
    } else if (directive.startsWith("max-age=")) {
      const parsed = Number.parseInt(directive.slice("max-age=".length), 10);
      if (Number.isFinite(parsed) && parsed >= 0) {
        maxAgeSec = parsed;
      }
    }
  }

  return { maxAgeSec, noCache, noStore, immutable };
}

function evictCacheIfNeeded(): void {
  while (
    artifactCache.size > 0 &&
    (artifactCache.size > MAX_CACHE_ENTRIES || cachedTotalBytes > MAX_CACHE_BYTES)
  ) {
    const oldestKey = artifactCache.keys().next().value;
    if (oldestKey === undefined) break;
    const entry = artifactCache.get(oldestKey);
    artifactCache.delete(oldestKey);
    if (entry) {
      cachedTotalBytes = Math.max(0, cachedTotalBytes - entry.bytes.byteLength);
    }
  }
}

function setCachedEntry(key: string, entry: CachedArtifactBody): void {
  const existing = artifactCache.get(key);
  if (existing) {
    cachedTotalBytes = Math.max(0, cachedTotalBytes - existing.bytes.byteLength);
    artifactCache.delete(key);
  }
  artifactCache.set(key, entry);
  cachedTotalBytes += entry.bytes.byteLength;
  evictCacheIfNeeded();
}

export function getCachedArtifact(
  backendId: string,
  artifactId: string,
): CachedArtifactBody | undefined {
  const key = cacheKey(backendId, artifactId);
  const existing = artifactCache.get(key);
  if (!existing) return undefined;
  // Refresh LRU order.
  artifactCache.delete(key);
  artifactCache.set(key, existing);
  return existing;
}

function purgeCachedArtifacts(backendId?: string): void {
  if (!backendId) {
    artifactCache.clear();
    cachedTotalBytes = 0;
    return;
  }
  const prefix = `${backendId}\0`;
  for (const [key, entry] of artifactCache.entries()) {
    if (key.startsWith(prefix)) {
      artifactCache.delete(key);
      cachedTotalBytes = Math.max(0, cachedTotalBytes - entry.bytes.byteLength);
    }
  }
}

registerArtifactCachePurger(purgeCachedArtifacts);

const DRAFT_MARKDOWN_BLOCK_RE =
  /(^|\n)(?:```|~~~|\$\$|#{1,6}\s|>\s*\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]|[^\n]*\|[^\n]*\n\s*\|?\s*:?-{3,}:?)/i;

/**
 * Returns true when a draft artifact should render through `<MarkdownContent>` in Preview mode
 * (e.g. Mermaid diagrams, fenced code, headings, callouts, tables, math, or Markdown MIME type),
 * while preserving plain-text line breaks for simple email/SMS drafts.
 */
export function shouldRenderDraftAsMarkdown(
  text: string,
  mimeType: string,
  channel?: string,
): boolean {
  if (/markdown/i.test(mimeType)) return true;
  if (channel === "sms") return false;
  return DRAFT_MARKDOWN_BLOCK_RE.test(text);
}

/**
 * Lazily fetch an artifact body from `GET /usp/v1/artifacts/:id` with ETag (`If-None-Match` / `304`)
 * and `Cache-Control` support. Never embeds credentials in URLs.
 */
export async function fetchArtifactBody(
  origin: string,
  backendId: string,
  artifactId: string,
  options: {
    forceRevalidate?: boolean;
    fetchFn?: FetchLike;
    signal?: AbortSignal;
    now?: () => number;
    auth?: UspAuth;
  } = {},
): Promise<ArtifactFetchResult> {
  const fetchFn = options.fetchFn ?? fetch;
  const now = options.now ?? Date.now;
  const key = cacheKey(backendId, artifactId);
  const existing = getCachedArtifact(backendId, artifactId);
  const nowMs = now();

  if (existing && !options.forceRevalidate && !existing.noCache) {
    const isFresh =
      existing.immutable || (existing.expiresAt !== null && nowMs < existing.expiresAt);
    if (isFresh) {
      return { entry: existing, source: "cache" };
    }
  }

  if (!existing && !options.forceRevalidate) {
    const localSeeded = getLocalSeededArtifact(backendId, artifactId);
    if (localSeeded) {
      const entry: CachedArtifactBody = {
        backendId,
        artifactId,
        etag: null,
        mimeType: localSeeded.mimeType,
        bytes: localSeeded.bytes,
        fetchedAt: localSeeded.seededAt,
        expiresAt: null,
        immutable: true,
        noCache: false,
      };
      return { entry, source: "cache" };
    }
  }

  const base = assertSecureUspUrl(origin);
  const url = new URL(
    `${USP_BASE_PATH}/artifacts/${encodeURIComponent(artifactId)}`,
    base,
  ).toString();

  const reqHeaders: Record<string, string> = {};
  if (existing?.etag) {
    reqHeaders["If-None-Match"] = existing.etag;
  }

  const { credentials, headers } = buildAuthRequestInit(
    resolveRequestAuth(origin, options.auth),
    reqHeaders,
  );
  const response = await fetchFn(url, {
    method: "GET",
    credentials,
    headers,
    signal: options.signal,
  });

  if (response.status === 304 && existing) {
    const cc = parseCacheControl(response.headers.get("cache-control"));
    const nextEtag = response.headers.get("etag") ?? existing.etag;
    const nextExpiresAt = cc.maxAgeSec !== null ? nowMs + cc.maxAgeSec * 1000 : existing.expiresAt;
    const refreshed: CachedArtifactBody = {
      ...existing,
      etag: nextEtag,
      fetchedAt: nowMs,
      expiresAt: nextExpiresAt,
      immutable: cc.immutable || existing.immutable,
      noCache: cc.noCache,
    };
    if (!cc.noStore) {
      setCachedEntry(key, refreshed);
    }
    return { entry: refreshed, source: "revalidated_304" };
  }

  if (!response.ok) {
    let problem: ProblemDetails | undefined;
    try {
      const json: unknown = await response.json();
      const parsed = ProblemDetailsSchema.safeParse(json);
      problem = parsed.success ? parsed.data : undefined;
    } catch {
      problem = undefined;
    }
    throw new UspApiError(
      response.status,
      problem?.code ?? "artifact_fetch_failed",
      problem?.detail ?? problem?.title ?? `Artifact fetch failed (HTTP ${response.status})`,
      problem,
    );
  }

  const buffer = await response.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const mimeType = response.headers.get("content-type") ?? "application/octet-stream";
  const etag = response.headers.get("etag");
  const cc = parseCacheControl(response.headers.get("cache-control"));
  const expiresAt = cc.maxAgeSec !== null ? nowMs + cc.maxAgeSec * 1000 : null;

  const entry: CachedArtifactBody = {
    backendId,
    artifactId,
    etag,
    mimeType,
    bytes,
    fetchedAt: nowMs,
    expiresAt,
    immutable: cc.immutable,
    noCache: cc.noCache,
  };

  if (!cc.noStore && bytes.byteLength <= MAX_CACHE_BYTES) {
    setCachedEntry(key, entry);
  }

  return { entry, source: "network" };
}

function sanitizeRecipient(raw: string | undefined): string {
  if (!raw) return "";
  // Strip ASCII control chars, CR/LF, and query/fragment delimiters to prevent header/param injection.
  let out = "";
  for (const ch of raw) {
    const code = ch.charCodeAt(0);
    if (code <= 0x1f || code === 0x7f || ch === "?" || ch === "#") {
      continue;
    }
    out += ch;
  }
  return out.trim();
}

export function buildMailtoHref(draft: ArtifactDraft, body: string): string {
  const to = sanitizeRecipient(draft.to);
  const params: string[] = [];
  if (draft.subject && draft.subject.trim().length > 0) {
    params.push(`subject=${encodeURIComponent(draft.subject.trim())}`);
  }
  if (body.length > 0) {
    params.push(`body=${encodeURIComponent(body)}`);
  }
  const query = params.length > 0 ? `?${params.join("&")}` : "";
  return `mailto:${encodeURIComponent(to).replace(/%40/g, "@").replace(/%2C/g, ",")}${query}`;
}

export function buildSmsHref(draft: ArtifactDraft, body: string): string {
  const to = sanitizeRecipient(draft.to);
  const recipient = encodeURIComponent(to).replace(/%2B/g, "+");
  if (body.length === 0) {
    return `sms:${recipient}`;
  }
  return `sms:${recipient}?body=${encodeURIComponent(body)}`;
}
