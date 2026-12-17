import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { buildStrictCspHeader } from "../csp";
import { USP_BASE_PATH } from "../schemas/common";

const MIME_TYPES: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

const NO_CACHE_PATHS = new Set(["/index.html", "/sw.js", "/manifest.webmanifest"]);

export interface StaticBundleOptions {
  /** Directory containing the built Unharness PWA bundle (e.g. `apps/web/dist`). */
  rootDir: string;
  /**
   * Content-Security-Policy header applied to every response.
   * Defaults to `buildStrictCspHeader({ allowedConnectOrigins })` (`docs/security.md` §5).
   */
  csp?: string;
  /**
   * Exact operator-configured secondary backend origins (`https://...` or loopback `http://...`)
   * appended (alongside their `wss://` / `ws://` counterparts) to `connect-src 'self'`.
   * Ignored when `csp` is explicitly supplied.
   */
  allowedConnectOrigins?: readonly string[];
  /**
   * URL path prefixes excluded from static serving so API routes never fall back to `index.html`.
   * Defaults to `["/usp/v1"]`.
   */
  excludePrefixes?: readonly string[];
  /**
   * Serve `index.html` for extensionless GET/HEAD paths that do not match a static file.
   * Defaults to `true`.
   */
  spaFallback?: boolean;
  /**
   * Path prefixes whose files are content-hashed and safe to cache as `immutable`.
   * Defaults to `["/assets/"]`.
   */
  hashedAssetPrefixes?: readonly string[];
}

export type StaticBundleHandler = (request: Request) => Promise<Response | null>;

function extractRawPathname(requestUrl: string): string {
  const schemeEnd = requestUrl.indexOf("://");
  const pathStart = schemeEnd === -1 ? 0 : requestUrl.indexOf("/", schemeEnd + 3);
  if (pathStart === -1) {
    return "/";
  }
  let pathEnd = requestUrl.length;
  const queryIdx = requestUrl.indexOf("?", pathStart);
  if (queryIdx !== -1 && queryIdx < pathEnd) {
    pathEnd = queryIdx;
  }
  const hashIdx = requestUrl.indexOf("#", pathStart);
  if (hashIdx !== -1 && hashIdx < pathEnd) {
    pathEnd = hashIdx;
  }
  return requestUrl.slice(pathStart, pathEnd);
}

function sanitizePathname(
  rawPathname: string,
): { ok: true; pathname: string } | { ok: false; reason: string } {
  if (!rawPathname.startsWith("/")) {
    return { ok: false, reason: "Path must start with '/'" };
  }
  if (rawPathname.includes("\\")) {
    return { ok: false, reason: "Backslashes are forbidden in request path" };
  }

  const rawSegments = rawPathname.split("/");
  const cleanSegments: string[] = [];

  for (const rawSegment of rawSegments) {
    if (rawSegment.length === 0) {
      continue;
    }
    let decoded: string;
    try {
      decoded = decodeURIComponent(rawSegment);
    } catch {
      return { ok: false, reason: "Malformed percent-encoding in request path" };
    }
    if (
      decoded === "." ||
      decoded === ".." ||
      decoded.includes("/") ||
      decoded.includes("\\") ||
      decoded.includes("\0")
    ) {
      return { ok: false, reason: "Path traversal segment is forbidden" };
    }
    cleanSegments.push(decoded);
  }

  return {
    ok: true,
    pathname: cleanSegments.length === 0 ? "/" : `/${cleanSegments.join("/")}`,
  };
}

function normalizePrefix(prefix: string): string {
  const trimmed = prefix.trim();
  if (trimmed === "" || trimmed === "/") {
    return "/";
  }
  const withLeading = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return withLeading.endsWith("/") ? withLeading.slice(0, -1) : withLeading;
}

function matchesExcludedPrefix(pathname: string, prefixes: readonly string[]): boolean {
  for (const prefix of prefixes) {
    if (pathname === prefix || pathname.startsWith(`${prefix}/`)) {
      return true;
    }
  }
  return false;
}

function getMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_TYPES[ext] ?? "application/octet-stream";
}

function getCacheControl(pathname: string, hashedAssetPrefixes: readonly string[]): string {
  if (NO_CACHE_PATHS.has(pathname)) {
    return "no-cache";
  }
  for (const prefix of hashedAssetPrefixes) {
    if (pathname.startsWith(prefix)) {
      return "public, max-age=31536000, immutable";
    }
  }
  return "public, max-age=3600";
}

function formatWeakEtag(size: number, mtimeMs: number): string {
  return `W/"${size.toString(16)}-${Math.trunc(mtimeMs).toString(16)}"`;
}

function stripWeakPrefix(tag: string): string {
  return tag.startsWith("W/") ? tag.slice(2) : tag;
}

function isEtagMatch(ifNoneMatch: string | null, etag: string): boolean {
  if (ifNoneMatch === null) {
    return false;
  }
  const trimmed = ifNoneMatch.trim();
  if (trimmed === "*") {
    return true;
  }
  const target = stripWeakPrefix(etag);
  for (const candidate of trimmed.split(",")) {
    if (stripWeakPrefix(candidate.trim()) === target) {
      return true;
    }
  }
  return false;
}

function isInsideRoot(canonicalRoot: string, candidatePath: string): boolean {
  return candidatePath.startsWith(`${canonicalRoot}${path.sep}`);
}

/**
 * Create a same-origin static file handler for the production Unharness PWA bundle (`apps/web/dist`).
 *
 * Mount this beside `/usp/v1/*` so any USP backend becomes a home backend with zero CORS:
 * - Applies `STRICT_CSP_HEADER` (`frame-ancestors 'none'`), `X-Content-Type-Options: nosniff`,
 *   `Referrer-Policy: no-referrer`, and `X-Frame-Options: DENY` to every response.
 * - Rejects path traversal (literal, percent-encoded, backslash, NUL) and symlink escapes.
 * - Serves `index.html`, `sw.js`, and `manifest.webmanifest` with `Cache-Control: no-cache`,
 *   and content-hashed `/assets/*` files with `Cache-Control: public, max-age=31536000, immutable`.
 * - Falls back extensionless GET/HEAD routes to `index.html` while returning `404` for missing
 *   static assets and `null` for excluded API prefixes (default `/usp/v1`) and non-GET/HEAD methods.
 */
export function createStaticBundleHandler(options: StaticBundleOptions): StaticBundleHandler {
  const configuredRoot = path.resolve(options.rootDir);
  const cspHeader =
    options.csp ?? buildStrictCspHeader({ allowedConnectOrigins: options.allowedConnectOrigins });
  const excludePrefixes = (options.excludePrefixes ?? [USP_BASE_PATH]).map(normalizePrefix);
  const spaFallback = options.spaFallback ?? true;
  const hashedAssetPrefixes = (options.hashedAssetPrefixes ?? ["/assets/"]).map((prefix) => {
    const withLeading = prefix.startsWith("/") ? prefix : `/${prefix}`;
    return withLeading.endsWith("/") ? withLeading : `${withLeading}/`;
  });

  let cachedCanonicalRoot: string | null = null;

  const resolveCanonicalRoot = async (): Promise<string | null> => {
    if (cachedCanonicalRoot !== null) {
      return cachedCanonicalRoot;
    }
    try {
      const resolved = await realpath(configuredRoot);
      const rootStat = await stat(resolved);
      if (!rootStat.isDirectory()) {
        return null;
      }
      cachedCanonicalRoot = resolved;
      return resolved;
    } catch {
      return null;
    }
  };

  const applySecurityHeaders = (headers: Headers): void => {
    headers.set("Content-Security-Policy", cspHeader);
    headers.set("X-Content-Type-Options", "nosniff");
    headers.set("Referrer-Policy", "no-referrer");
    headers.set("X-Frame-Options", "DENY");
  };

  const serveFile = async (
    request: Request,
    method: "GET" | "HEAD",
    canonicalRoot: string,
    normalizedPath: string,
  ): Promise<Response | null> => {
    const relativePath = normalizedPath.slice(1);
    const candidatePath = path.resolve(canonicalRoot, relativePath);
    if (!isInsideRoot(canonicalRoot, candidatePath)) {
      return null;
    }

    let realFilePath: string;
    let fileStat: Awaited<ReturnType<typeof stat>>;
    try {
      realFilePath = await realpath(candidatePath);
      if (!isInsideRoot(canonicalRoot, realFilePath)) {
        return null;
      }
      fileStat = await stat(realFilePath);
      if (!fileStat.isFile()) {
        return null;
      }
    } catch {
      return null;
    }

    const etag = formatWeakEtag(fileStat.size, fileStat.mtimeMs);
    const headers = new Headers({
      "Content-Type": getMimeType(realFilePath),
      "Cache-Control": getCacheControl(normalizedPath, hashedAssetPrefixes),
      ETag: etag,
    });
    applySecurityHeaders(headers);

    if (isEtagMatch(request.headers.get("if-none-match"), etag)) {
      return new Response(null, { status: 304, headers });
    }

    headers.set("Content-Length", String(fileStat.size));
    if (method === "HEAD") {
      return new Response(null, { status: 200, headers });
    }

    const body = await readFile(realFilePath);
    return new Response(body, { status: 200, headers });
  };

  return async (request: Request): Promise<Response | null> => {
    const method = request.method.toUpperCase();
    if (method !== "GET" && method !== "HEAD") {
      return null;
    }

    const rawPathname = extractRawPathname(request.url);
    const sanitized = sanitizePathname(rawPathname);
    if (!sanitized.ok) {
      const headers = new Headers({
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
      });
      applySecurityHeaders(headers);
      return new Response(method === "HEAD" ? null : "Bad Request", { status: 400, headers });
    }

    const pathname = sanitized.pathname;
    if (matchesExcludedPrefix(pathname, excludePrefixes)) {
      return null;
    }

    const canonicalRoot = await resolveCanonicalRoot();
    if (canonicalRoot === null) {
      return null;
    }

    const targetPath = pathname === "/" ? "/index.html" : pathname;
    const directResponse = await serveFile(request, method, canonicalRoot, targetPath);
    if (directResponse !== null) {
      return directResponse;
    }

    if (spaFallback && path.posix.extname(pathname) === "") {
      const fallbackResponse = await serveFile(request, method, canonicalRoot, "/index.html");
      if (fallbackResponse !== null) {
        return fallbackResponse;
      }
    }

    const headers = new Headers({
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
    });
    applySecurityHeaders(headers);
    return new Response(method === "HEAD" ? null : "Not Found", { status: 404, headers });
  };
}
