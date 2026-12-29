import { describe, expect, test } from "bun:test";
import {
  buildAbsoluteAppUrl,
  formatAppRoute,
  formatMessageDeepLinkPath,
  getRouteBackendId,
  getRouteSessionId,
  navigateAppRoute,
  parseAppRoute,
} from "../lib/router";

describe("client path router", () => {
  test("parses root, settings, session, target, and artifact paths and falls back on unknown/malformed paths", () => {
    expect(parseAppRoute("/")).toEqual({ kind: "root" });
    expect(parseAppRoute("///")).toEqual({ kind: "root" });
    expect(parseAppRoute("/settings")).toEqual({ kind: "settings" });
    expect(parseAppRoute("/settings/")).toEqual({ kind: "settings" });
    expect(parseAppRoute("/s/main")).toEqual({ kind: "session", sessionId: "main" });
    expect(parseAppRoute("/s/sess%201/")).toEqual({ kind: "session", sessionId: "sess 1" });
    expect(parseAppRoute("/s/main/msg_01")).toEqual({
      kind: "target",
      sessionId: "main",
      targetId: "msg_01",
    });
    expect(parseAppRoute("/s/main/appr%2F01")).toEqual({
      kind: "target",
      sessionId: "main",
      targetId: "appr/01",
    });
    expect(parseAppRoute("/s/main/artifacts/art_01")).toEqual({
      kind: "artifact",
      sessionId: "main",
      artifactId: "art_01",
    });

    // Unknown or malformed paths gracefully fall back to root.
    expect(parseAppRoute("/unknown")).toEqual({ kind: "root" });
    expect(parseAppRoute("/share-target")).toEqual({ kind: "root" });
    expect(parseAppRoute("/s/")).toEqual({ kind: "root" });
    expect(parseAppRoute("/s/%E0%A4%A")).toEqual({ kind: "root" });
    expect(parseAppRoute("/s/main/other/art_01")).toEqual({ kind: "root" });
    expect(parseAppRoute("/s/main/artifacts/art_01/extra")).toEqual({ kind: "root" });
  });

  test("formats routes with URI encoding and extracts session IDs", () => {
    expect(formatAppRoute({ kind: "root" })).toBe("/");
    expect(formatAppRoute({ kind: "settings" })).toBe("/settings");
    expect(formatAppRoute({ kind: "session", sessionId: "sess 1" })).toBe("/s/sess%201");
    expect(formatAppRoute({ kind: "target", sessionId: "main", targetId: "msg/2" })).toBe(
      "/s/main/msg%2F2",
    );
    expect(formatAppRoute({ kind: "artifact", sessionId: "main", artifactId: "art 3" })).toBe(
      "/s/main/artifacts/art%203",
    );

    expect(getRouteSessionId({ kind: "root" })).toBeNull();
    expect(getRouteSessionId({ kind: "settings" })).toBeNull();
    expect(getRouteSessionId({ kind: "session", sessionId: "ops" })).toBe("ops");
    expect(getRouteSessionId({ kind: "target", sessionId: "ops", targetId: "m1" })).toBe("ops");
    expect(getRouteSessionId({ kind: "artifact", sessionId: "ops", artifactId: "a1" })).toBe("ops");
  });

  test("parses and formats backend-scoped deep links (/b/<backend_id>/s/...) while keeping home links unchanged", () => {
    expect(parseAppRoute("/b/bridge-1/s/repo-work")).toEqual({
      kind: "session",
      backendId: "bridge-1",
      sessionId: "repo-work",
    });
    expect(parseAppRoute("/b/bridge-1/s/repo-work/appr_01")).toEqual({
      kind: "target",
      backendId: "bridge-1",
      sessionId: "repo-work",
      targetId: "appr_01",
    });
    expect(parseAppRoute("/b/bridge-1/s/repo-work/artifacts/art_01")).toEqual({
      kind: "artifact",
      backendId: "bridge-1",
      sessionId: "repo-work",
      artifactId: "art_01",
    });
    expect(parseAppRoute("/b/bridge-1/other")).toEqual({ kind: "root" });

    expect(formatAppRoute({ kind: "session", backendId: "bridge-1", sessionId: "repo work" })).toBe(
      "/b/bridge-1/s/repo%20work",
    );
    expect(
      formatAppRoute({
        kind: "target",
        backendId: "bridge-1",
        sessionId: "repo-work",
        targetId: "m1",
      }),
    ).toBe("/b/bridge-1/s/repo-work/m1");
    expect(
      formatAppRoute({
        kind: "artifact",
        backendId: "bridge-1",
        sessionId: "repo-work",
        artifactId: "a1",
      }),
    ).toBe("/b/bridge-1/s/repo-work/artifacts/a1");

    expect(getRouteBackendId({ kind: "session", sessionId: "main" })).toBeNull();
    expect(
      getRouteBackendId({ kind: "session", backendId: "bridge-1", sessionId: "repo-work" }),
    ).toBe("bridge-1");

    expect(formatMessageDeepLinkPath("main", "msg_01", "home", "home")).toBe("/s/main/msg_01");
    expect(formatMessageDeepLinkPath("main", "msg/2", "home", null)).toBe("/s/main/msg%2F2");
    expect(formatMessageDeepLinkPath("repo work", "msg_01", "bridge-1", "home")).toBe(
      "/b/bridge-1/s/repo%20work/msg_01",
    );
    expect(buildAbsoluteAppUrl("/s/main/msg_01", "https://agent.example.test/")).toBe(
      "https://agent.example.test/s/main/msg_01",
    );
    expect(buildAbsoluteAppUrl("/s/main/msg_01", "null")).toBe("/s/main/msg_01");
  });

  test("navigateAppRoute pushes/replaces without redundant entries and preserves search/hash", () => {
    const calls: Array<{ mode: "push" | "replace"; url: string }> = [];
    const location = {
      href: "https://agent.example.test/s/main?foo=1",
      origin: "https://agent.example.test",
      pathname: "/s/main",
      search: "?foo=1",
      hash: "",
    };
    const history = {
      pushState(_data: unknown, _unused: string, url?: string | URL | null) {
        const next = String(url ?? "");
        calls.push({ mode: "push", url: next });
        location.pathname = next.split("?")[0] ?? "/";
      },
      replaceState(_data: unknown, _unused: string, url?: string | URL | null) {
        const next = String(url ?? "");
        calls.push({ mode: "replace", url: next });
        location.pathname = next.split("?")[0] ?? "/";
      },
    };

    // Already on /s/main -> no-op.
    navigateAppRoute({ kind: "session", sessionId: "main" }, "push", location, history);
    expect(calls).toEqual([]);

    // Push /settings.
    navigateAppRoute({ kind: "settings" }, "push", location, history);
    expect(calls).toEqual([{ mode: "push", url: "/settings?foo=1" }]);

    // Replace back to /s/ops.
    navigateAppRoute({ kind: "session", sessionId: "ops" }, "replace", location, history);
    expect(calls).toEqual([
      { mode: "push", url: "/settings?foo=1" },
      { mode: "replace", url: "/s/ops?foo=1" },
    ]);
  });
});
