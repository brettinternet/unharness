import type { HistoryLike, LocationLike } from "./pairing";

export type AppRoute =
  | { kind: "root" }
  | { kind: "settings" }
  | { kind: "session"; sessionId: string; backendId?: string }
  | { kind: "target"; sessionId: string; targetId: string; backendId?: string }
  | { kind: "artifact"; sessionId: string; artifactId: string; backendId?: string };

function decodeSegment(segment: string): string | null {
  try {
    const decoded = decodeURIComponent(segment).trim();
    return decoded.length > 0 ? decoded : null;
  } catch {
    return null;
  }
}

/**
 * Parse a client pathname into a typed `AppRoute`.
 *
 * Supported paths:
 * - `/`
 * - `/settings`
 * - `/s/<session_id>` (home backend)
 * - `/s/<session_id>/<target_id>` (home backend)
 * - `/s/<session_id>/artifacts/<artifact_id>` (home backend)
 * - `/b/<backend_id>/s/<session_id>` (named backend)
 * - `/b/<backend_id>/s/<session_id>/<target_id>` (named backend)
 * - `/b/<backend_id>/s/<session_id>/artifacts/<artifact_id>` (named backend)
 *
 * Unknown or malformed paths gracefully fall back to `{ kind: "root" }`.
 */
export function parseAppRoute(pathname: string): AppRoute {
  const normalized = pathname.replace(/\/+$/, "") || "/";
  if (normalized === "/") {
    return { kind: "root" };
  }
  if (normalized === "/settings") {
    return { kind: "settings" };
  }

  const segments = normalized.slice(1).split("/");
  let backendId: string | undefined;
  let rest = segments;

  if (segments[0] === "b") {
    const decodedBackend = decodeSegment(segments[1] ?? "");
    if (!decodedBackend || segments[2] !== "s") {
      return { kind: "root" };
    }
    backendId = decodedBackend;
    rest = segments.slice(2);
  }

  if (rest[0] !== "s") {
    return { kind: "root" };
  }

  const withBackend = <T extends Record<string, unknown>>(obj: T): T & { backendId?: string } =>
    backendId ? { ...obj, backendId } : obj;

  if (rest.length === 2) {
    const sessionId = decodeSegment(rest[1] ?? "");
    return sessionId ? withBackend({ kind: "session" as const, sessionId }) : { kind: "root" };
  }

  if (rest.length === 3) {
    const sessionId = decodeSegment(rest[1] ?? "");
    const targetId = decodeSegment(rest[2] ?? "");
    return sessionId && targetId
      ? withBackend({ kind: "target" as const, sessionId, targetId })
      : { kind: "root" };
  }

  if (rest.length === 4 && rest[2] === "artifacts") {
    const sessionId = decodeSegment(rest[1] ?? "");
    const artifactId = decodeSegment(rest[3] ?? "");
    return sessionId && artifactId
      ? withBackend({ kind: "artifact" as const, sessionId, artifactId })
      : { kind: "root" };
  }

  return { kind: "root" };
}

/**
 * Format an `AppRoute` into its canonical root-relative pathname.
 */
export function formatAppRoute(route: AppRoute): string {
  switch (route.kind) {
    case "root":
      return "/";
    case "settings":
      return "/settings";
    case "session": {
      const prefix = route.backendId ? `/b/${encodeURIComponent(route.backendId)}` : "";
      return `${prefix}/s/${encodeURIComponent(route.sessionId)}`;
    }
    case "target": {
      const prefix = route.backendId ? `/b/${encodeURIComponent(route.backendId)}` : "";
      return `${prefix}/s/${encodeURIComponent(route.sessionId)}/${encodeURIComponent(route.targetId)}`;
    }
    case "artifact": {
      const prefix = route.backendId ? `/b/${encodeURIComponent(route.backendId)}` : "";
      return `${prefix}/s/${encodeURIComponent(route.sessionId)}/artifacts/${encodeURIComponent(route.artifactId)}`;
    }
  }
}

/**
 * Format the root-relative deep-link pathname for a settled message.
 * Omits `/b/<backend_id>` when `backendId` is the home backend (or unspecified).
 */
export function formatMessageDeepLinkPath(
  sessionId: string,
  messageId: string,
  backendId?: string,
  homeBackendId?: string | null,
): string {
  return formatAppRoute({
    kind: "target",
    sessionId,
    targetId: messageId,
    backendId: backendId && homeBackendId && backendId !== homeBackendId ? backendId : undefined,
  });
}

/**
 * Resolve a root-relative app pathname to an absolute URL using the current origin when available.
 */
export function buildAbsoluteAppUrl(
  path: string,
  origin: string | undefined = typeof window !== "undefined" ? window.location.origin : undefined,
): string {
  if (!origin || origin === "null") {
    return path;
  }
  return `${origin.replace(/\/+$/, "")}${path}`;
}

/**
 * Extract the target backend ID from a backend-scoped route, or `null` when implicit (home) or non-session.
 */
export function getRouteBackendId(route: AppRoute): string | null {
  switch (route.kind) {
    case "session":
    case "target":
    case "artifact":
      return route.backendId ?? null;
    case "root":
    case "settings":
      return null;
  }
}

/**
 * Extract the target session ID from a session-scoped route, or `null` for `/` and `/settings`.
 */
export function getRouteSessionId(route: AppRoute): string | null {
  switch (route.kind) {
    case "session":
    case "target":
    case "artifact":
      return route.sessionId;
    case "root":
    case "settings":
      return null;
  }
}

export type HistoryNavigationMode = "push" | "replace";

export interface BrowserHistoryLike extends HistoryLike {
  pushState(data: unknown, unused: string, url?: string | URL | null): void;
}

/**
 * Sync browser history to `route` without emitting redundant entries when the pathname
 * already matches. Preserves existing query string and hash (ephemeral `#pair=` / `#open=` /
 * `#share=` fragments are stripped separately before navigation).
 */
export function navigateAppRoute(
  route: AppRoute,
  mode: HistoryNavigationMode = "push",
  location: LocationLike | undefined = typeof window !== "undefined" ? window.location : undefined,
  history: BrowserHistoryLike | undefined = typeof window !== "undefined"
    ? window.history
    : undefined,
): string {
  const nextPath = formatAppRoute(route);
  if (!location || !history) {
    return nextPath;
  }

  const currentNormalized = location.pathname.replace(/\/+$/, "") || "/";
  if (currentNormalized === nextPath) {
    return nextPath;
  }

  const nextUrl = `${nextPath}${location.search}${location.hash}`;
  if (mode === "push") {
    history.pushState(null, "", nextUrl);
  } else {
    history.replaceState(null, "", nextUrl);
  }
  return nextPath;
}
