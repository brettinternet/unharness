import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  applyCorsHeaders,
  buildCorsHeaders,
  createCorsOriginSet,
  createStaticBundleHandler,
  handleCorsPreflight,
  STRICT_CSP_HEADER,
  STRICT_CSP_META,
  validateStrictCsp,
} from "../server/index";

describe("createStaticBundleHandler", () => {
  let tempRoot: string;
  let distDir: string;
  let outsideSecretPath: string;

  beforeAll(() => {
    tempRoot = mkdtempSync(join(tmpdir(), "unharness-static-bundle-"));
    distDir = join(tempRoot, "dist");
    outsideSecretPath = join(tempRoot, "secret.txt");

    mkdirSync(join(distDir, "assets"), { recursive: true });
    mkdirSync(join(distDir, "icons"), { recursive: true });

    writeFileSync(outsideSecretPath, "TOP_SECRET_OUTSIDE_ROOT", "utf8");
    writeFileSync(
      join(distDir, "index.html"),
      '<!doctype html><html><head><title>Unharness</title></head><body><div id="root"></div></body></html>',
      "utf8",
    );
    writeFileSync(join(distDir, "sw.js"), 'self.addEventListener("install", () => {});', "utf8");
    writeFileSync(
      join(distDir, "manifest.webmanifest"),
      JSON.stringify({ name: "Unharness", display: "standalone" }),
      "utf8",
    );
    writeFileSync(
      join(distDir, "assets", "index-a1b2c3d4.js"),
      'console.log("unharness");',
      "utf8",
    );
    writeFileSync(join(distDir, "icons", "icon.svg"), "<svg></svg>", "utf8");
    symlinkSync(outsideSecretPath, join(distDir, "assets", "escape.txt"));
  });

  afterAll(() => {
    rmSync(tempRoot, { recursive: true, force: true });
  });

  test("serves index.html, sw.js, and manifest.webmanifest with strict CSP and no-cache", async () => {
    const handler = createStaticBundleHandler({ rootDir: distDir });

    for (const [reqPath, expectedMime] of [
      ["/", "text/html; charset=utf-8"],
      ["/index.html", "text/html; charset=utf-8"],
      ["/sw.js", "text/javascript; charset=utf-8"],
      ["/manifest.webmanifest", "application/manifest+json; charset=utf-8"],
    ] as const) {
      const res = await handler(new Request(`http://127.0.0.1:4174${reqPath}`));
      expect(res).not.toBeNull();
      expect(res?.status).toBe(200);
      expect(res?.headers.get("content-type")).toBe(expectedMime);
      expect(res?.headers.get("cache-control")).toBe("no-cache");
      expect(res?.headers.get("content-security-policy")).toBe(STRICT_CSP_HEADER);
      expect(validateStrictCsp(res?.headers.get("content-security-policy") ?? "")).toEqual({
        ok: true,
        errors: [],
      });
      expect(res?.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res?.headers.get("referrer-policy")).toBe("no-referrer");
      expect(res?.headers.get("x-frame-options")).toBe("DENY");
      expect(res?.headers.get("etag")).toBeTruthy();
    }
  });

  test("serves hashed /assets/* with immutable caching and supports HEAD + ETag 304", async () => {
    const handler = createStaticBundleHandler({ rootDir: distDir });

    const res = await handler(new Request("http://127.0.0.1:4174/assets/index-a1b2c3d4.js"));
    expect(res?.status).toBe(200);
    expect(res?.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(res?.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(res?.headers.get("content-security-policy")).toBe(STRICT_CSP_HEADER);
    const etag = res?.headers.get("etag") ?? "";
    expect(etag.length).toBeGreaterThan(0);
    expect(await res?.text()).toContain("unharness");

    // Conditional revalidation returns 304 without body
    const notModified = await handler(
      new Request("http://127.0.0.1:4174/assets/index-a1b2c3d4.js", {
        headers: { "If-None-Match": etag },
      }),
    );
    expect(notModified?.status).toBe(304);
    expect(notModified?.headers.get("content-security-policy")).toBe(STRICT_CSP_HEADER);
    expect(await notModified?.text()).toBe("");

    // HEAD returns headers and empty body
    const head = await handler(
      new Request("http://127.0.0.1:4174/assets/index-a1b2c3d4.js", { method: "HEAD" }),
    );
    expect(head?.status).toBe(200);
    expect(Number(head?.headers.get("content-length"))).toBeGreaterThan(0);
    expect(await head?.text()).toBe("");
  });

  test("falls back extensionless routes to index.html and returns 404 for missing static assets", async () => {
    const handler = createStaticBundleHandler({ rootDir: distDir });

    const spaRes = await handler(new Request("http://127.0.0.1:4174/sessions/main"));
    expect(spaRes?.status).toBe(200);
    expect(spaRes?.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(spaRes?.headers.get("cache-control")).toBe("no-cache");
    expect(spaRes?.headers.get("content-security-policy")).toBe(STRICT_CSP_HEADER);
    expect(await spaRes?.text()).toContain('<div id="root">');

    const missingAsset = await handler(new Request("http://127.0.0.1:4174/assets/missing.js"));
    expect(missingAsset?.status).toBe(404);
    expect(missingAsset?.headers.get("content-security-policy")).toBe(STRICT_CSP_HEADER);
  });

  test("excludes /usp/v1/* and non-GET/HEAD methods so backend API routes pass through", async () => {
    const handler = createStaticBundleHandler({ rootDir: distDir });

    expect(await handler(new Request("http://127.0.0.1:4174/usp/v1/info"))).toBeNull();
    expect(await handler(new Request("http://127.0.0.1:4174/usp/v1"))).toBeNull();
    expect(await handler(new Request("http://127.0.0.1:4174/", { method: "POST" }))).toBeNull();
  });

  test("blocks path traversal, malformed encoding, NUL bytes, and symlink escapes", async () => {
    const handler = createStaticBundleHandler({ rootDir: distDir });

    // WHATWG Request normalizes /%2e%2e/secret.txt to /secret.txt, which must still 404 (not escape)
    const normalizedTraversal = await handler(
      new Request("http://127.0.0.1:4174/%2e%2e/secret.txt"),
    );
    expect(normalizedTraversal).not.toBeNull();
    expect([400, 404]).toContain(normalizedTraversal?.status ?? -1);
    expect(normalizedTraversal?.headers.get("content-security-policy")).toBe(STRICT_CSP_HEADER);
    expect(await normalizedTraversal?.text()).not.toContain("TOP_SECRET_OUTSIDE_ROOT");

    for (const maliciousPath of [
      "/assets/..%2f..%2fsecret.txt",
      "/%5c..%5csecret.txt",
      "/index.html%00.js",
      "/%c0%afsecret.txt",
    ]) {
      const res = await handler(new Request(`http://127.0.0.1:4174${maliciousPath}`));
      expect(res?.status).toBe(400);
      expect(res?.headers.get("content-security-policy")).toBe(STRICT_CSP_HEADER);
      const body = await res?.text();
      expect(body).not.toContain("TOP_SECRET_OUTSIDE_ROOT");
    }

    // Symlink pointing outside rootDir must never be served
    const symlinkRes = await handler(new Request("http://127.0.0.1:4174/assets/escape.txt"));
    expect(symlinkRes?.status).toBe(404);
    expect(await symlinkRes?.text()).not.toContain("TOP_SECRET_OUTSIDE_ROOT");
  });

  test("returns null gracefully when rootDir does not exist", async () => {
    const handler = createStaticBundleHandler({ rootDir: join(tempRoot, "does-not-exist") });
    expect(await handler(new Request("http://127.0.0.1:4174/"))).toBeNull();
  });

  test("extends connect-src with exact allowedConnectOrigins (https + wss / loopback http + ws) and rejects wildcards", async () => {
    const handler = createStaticBundleHandler({
      rootDir: distDir,
      allowedConnectOrigins: ["https://bridge.example.test", "http://127.0.0.1:8788"],
    });
    const res = await handler(new Request("http://127.0.0.1:4174/"));
    expect(res?.status).toBe(200);
    const csp = res?.headers.get("content-security-policy") ?? "";
    expect(csp).toContain(
      "connect-src 'self' https://bridge.example.test wss://bridge.example.test http://127.0.0.1:8788 ws://127.0.0.1:8788",
    );
    expect(validateStrictCsp(csp, { allowConnectOrigins: true })).toEqual({ ok: true, errors: [] });
    expect(validateStrictCsp(csp).ok).toBe(false);
    expect(validateStrictCsp(STRICT_CSP_META, { meta: true })).toEqual({ ok: true, errors: [] });

    expect(() =>
      createStaticBundleHandler({ rootDir: distDir, allowedConnectOrigins: ["https://*"] }),
    ).toThrow();
    expect(() =>
      createStaticBundleHandler({ rootDir: distDir, allowedConnectOrigins: ["https:"] }),
    ).toThrow();
    expect(() =>
      createStaticBundleHandler({
        rootDir: distDir,
        allowedConnectOrigins: ["http://remote.example.test"],
      }),
    ).toThrow();
  });

  test("shared exact-origin CORS helper enforces exact allowlist, full USP methods/headers, and never emits *", async () => {
    const allowed = createCorsOriginSet([
      "https://home.example.test",
      "*",
      "https://*.example.test",
    ]);
    expect(allowed.size).toBe(1);
    expect(allowed.has("https://home.example.test")).toBe(true);

    const allowedReq = new Request("https://bridge.example.test/usp/v1/sessions", {
      method: "OPTIONS",
      headers: { Origin: "https://home.example.test" },
    });
    const preflight = handleCorsPreflight(allowedReq, allowed);
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe("https://home.example.test");
    expect(preflight.headers.get("access-control-allow-methods")).toBe(
      "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    );
    expect(preflight.headers.get("access-control-allow-headers")).toBe(
      "Authorization, Content-Type, Last-Event-ID, Cache-Control, If-None-Match",
    );
    expect(preflight.headers.get("vary")).toBe("Origin");

    const wrapped = applyCorsHeaders(allowedReq, new Response("ok"), allowed);
    expect(wrapped.headers.get("access-control-allow-origin")).toBe("https://home.example.test");

    const evilReq = new Request("https://bridge.example.test/usp/v1/sessions", {
      method: "OPTIONS",
      headers: { Origin: "https://evil.example.test" },
    });
    expect(buildCorsHeaders(evilReq, allowed)).toBeUndefined();
    const rejected = handleCorsPreflight(evilReq, allowed);
    expect(rejected.status).toBe(403);
    expect(rejected.headers.get("access-control-allow-origin")).toBeNull();
  });
});
