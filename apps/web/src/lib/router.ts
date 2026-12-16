import type { HistoryLike, LocationLike } from "./pairing";

export type AppRoute =
  | { kind: "root" }
  | { kind: "settings" }
  | { kind: "session"; sessionId: string }
  | { kind: "target"; sessionId: string; targetId: string }
  | { kind: "artifact"; sessionId: string; artifactId: string };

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
 * - `/s/<session_id>`
 * - `/s/<session_id>/<target_id>`
 * - `/s/<session_id>/artifacts/<artifact_id>`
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
  if (segments[0] !== "s") {
    return { kind: "root" };
  }

  if (segments.length === 2) {
    const sessionId = decodeSegment(segments[1] ?? "");
    return sessionId ? { kind: "session", sessionId } : { kind: "root" };
  }

  if (segments.length === 3) {
    const sessionId = decodeSegment(segments[1] ?? "");
    const targetId = decodeSegment(segments[2] ?? "");
    return sessionId && targetId ? { kind: "target", sessionId, targetId } : { kind: "root" };
  }

  if (segments.length === 4 && segments[2] === "artifacts") {
    const sessionId = decodeSegment(segments[1] ?? "");
    const artifactId = decodeSegment(segments[3] ?? "");
    return sessionId && artifactId ? { kind: "artifact", sessionId, artifactId } : { kind: "root" };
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
    case "session":
      return `/s/${encodeURIComponent(route.sessionId)}`;
    case "target":
      return `/s/${encodeURIComponent(route.sessionId)}/${encodeURIComponent(route.targetId)}`;
    case "artifact":
      return `/s/${encodeURIComponent(route.sessionId)}/artifacts/${encodeURIComponent(route.artifactId)}`;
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
