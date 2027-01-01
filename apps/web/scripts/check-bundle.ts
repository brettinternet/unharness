import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { STRICT_CSP_HEADER, validateStrictCsp } from "../src/lib/csp";

const MAX_INITIAL_JS_GZIP_BYTES = 150 * 1024;
const distDir = resolve(import.meta.dirname, "../dist");
const indexPath = resolve(distDir, "index.html");

function fail(message: string): never {
  console.error(`check-bundle failed: ${message}`);
  process.exit(1);
}

if (!existsSync(indexPath)) {
  fail(`Missing ${indexPath}. Run "bun run --cwd apps/web build" first.`);
}

const html = readFileSync(indexPath, "utf8");

// 1. Verify strict CSP meta tag in built index.html (connect-src lives on HTTP response headers)
const cspMatch = html.match(/<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"/i);
if (!cspMatch?.[1]) {
  fail('Missing <meta http-equiv="Content-Security-Policy"> in dist/index.html');
}
const cspCheck = validateStrictCsp(cspMatch[1], { meta: true });
if (!cspCheck.ok) {
  fail(`Strict meta CSP violation:\n  - ${cspCheck.errors.join("\n  - ")}`);
}
const headerCspCheck = validateStrictCsp(STRICT_CSP_HEADER);
if (!headerCspCheck.ok) {
  fail(`Strict HTTP CSP header violation:\n  - ${headerCspCheck.errors.join("\n  - ")}`);
}

// 2. Measure initial gzipped JS bundle (all entry module scripts and modulepreload JS links)
const jsAssetPaths = new Set<string>();
for (const match of html.matchAll(/<script\b[^>]*\bsrc=["']([^"']+\.js)["'][^>]*>/gi)) {
  if (match[1]) jsAssetPaths.add(match[1]);
}
for (const match of html.matchAll(
  /<link\b[^>]*\brel=["']modulepreload["'][^>]*\bhref=["']([^"']+\.js)["'][^>]*>/gi,
)) {
  if (match[1]) jsAssetPaths.add(match[1]);
}

if (jsAssetPaths.size === 0) {
  fail("No initial JS script assets found in dist/index.html");
}

let totalRawBytes = 0;
let totalGzipBytes = 0;
const breakdown: Array<{ asset: string; rawBytes: number; gzipBytes: number }> = [];

for (const assetUrl of jsAssetPaths) {
  if (/^https?:\/\//i.test(assetUrl)) {
    fail(`External script asset forbidden: ${assetUrl}`);
  }
  const relPath = assetUrl.replace(/^\//, "");
  const fullPath = resolve(distDir, relPath);
  if (!existsSync(fullPath)) {
    fail(`Referenced JS asset not found: ${fullPath}`);
  }
  const raw = readFileSync(fullPath);
  const gzipped = Bun.gzipSync(raw, { level: 9 });
  totalRawBytes += raw.byteLength;
  totalGzipBytes += gzipped.byteLength;
  breakdown.push({
    asset: assetUrl,
    rawBytes: raw.byteLength,
    gzipBytes: gzipped.byteLength,
  });
}

// 3. Verify PWA manifest, local icons, and built service worker
const manifestPath = resolve(distDir, "manifest.webmanifest");
if (!existsSync(manifestPath)) {
  fail("Missing dist/manifest.webmanifest");
}
const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
  display?: string;
  icons?: Array<{ src?: string }>;
};
if (manifest.display !== "standalone") {
  fail(`Manifest display must be "standalone", got "${String(manifest.display)}"`);
}
if (!Array.isArray(manifest.icons) || manifest.icons.length === 0) {
  fail("Manifest must define local icons");
}
for (const icon of manifest.icons) {
  const src = icon.src ?? "";
  if (!src.startsWith("/")) {
    fail(`Manifest icon src must be local root-relative path, got "${src}"`);
  }
  const iconFile = resolve(distDir, src.replace(/^\//, ""));
  if (!existsSync(iconFile)) {
    fail(`Manifest icon missing from dist: ${src}`);
  }
}

const swPath = resolve(distDir, "sw.js");
if (!existsSync(swPath)) {
  fail("Missing dist/sw.js");
}
const swContent = readFileSync(swPath, "utf8");
if (swContent.includes("unharness-shell-dev")) {
  fail("dist/sw.js still contains dev cache name; precache injection did not run");
}
const precacheList = swContent.match(/const PRECACHE_URLS = (\[[\s\S]*?\]);/)?.[1];
if (!precacheList) {
  fail("dist/sw.js has no precache list");
}
const precacheUrls = new Set(JSON.parse(precacheList) as string[]);
// One URL the server cannot answer makes cache.addAll reject, and the worker never installs.
for (const url of precacheUrls) {
  if (!existsSync(resolve(distDir, url === "/" ? "index.html" : url.slice(1)))) {
    fail(`dist/sw.js precaches a file missing from dist: ${url}`);
  }
}
for (const assetUrl of jsAssetPaths) {
  if (!precacheUrls.has(assetUrl)) {
    fail(`dist/sw.js precache list is missing initial JS asset ${assetUrl}`);
  }
}

for (const entry of breakdown) {
  console.log(
    `  ${entry.asset}: ${(entry.rawBytes / 1024).toFixed(2)} KB raw / ${(entry.gzipBytes / 1024).toFixed(2)} KB gzip`,
  );
}
console.log(
  `Initial JS bundle: ${(totalGzipBytes / 1024).toFixed(2)} KB gzip (${totalGzipBytes} B / budget ${MAX_INITIAL_JS_GZIP_BYTES} B, ${(totalRawBytes / 1024).toFixed(2)} KB raw)`,
);

// 4. Verify syntax highlighter, MathML, Mermaid, QR encoder, Run Inspector, and Usage view are emitted as lazy-loaded async chunks (not in initial JS).
const assetsDir = resolve(distDir, "assets");
const assetFiles = existsSync(assetsDir) ? readdirSync(assetsDir) : [];

const requiredLazyChunks: Array<{ label: string; pattern: RegExp; glob: string }> = [
  {
    label: "syntax highlighter",
    pattern: /^highlight-[A-Za-z0-9_-]+\.js$/,
    glob: "dist/assets/highlight-*.js",
  },
  {
    label: "MathML renderer",
    pattern: /^math-[A-Za-z0-9_-]+\.js$/,
    glob: "dist/assets/math-*.js",
  },
  {
    label: "Mermaid renderer",
    pattern: /^mermaid-[A-Za-z0-9_-]+\.js$/,
    glob: "dist/assets/mermaid-*.js",
  },
  {
    label: "QR encoder",
    pattern: /^qr-[A-Za-z0-9_-]+\.js$/,
    glob: "dist/assets/qr-*.js",
  },
  {
    label: "Run Inspector",
    pattern: /^RunInspectorSheet-[A-Za-z0-9_-]+\.js$/,
    glob: "dist/assets/RunInspectorSheet-*.js",
  },
  {
    label: "Usage view",
    pattern: /^UsageSheet-[A-Za-z0-9_-]+\.js$/,
    glob: "dist/assets/UsageSheet-*.js",
  },
];

for (const { label, pattern, glob } of requiredLazyChunks) {
  const chunks = assetFiles.filter((file) => pattern.test(file));
  if (chunks.length === 0) {
    fail(`Missing lazy-loaded ${label} chunk (${glob})`);
  }
  for (const chunk of chunks) {
    const chunkUrl = `/assets/${chunk}`;
    if (jsAssetPaths.has(chunkUrl)) {
      fail(`${label} chunk ${chunkUrl} must be lazy-loaded, not in initial JS`);
    }
    if (precacheUrls.has(chunkUrl)) {
      fail(`${label} chunk ${chunkUrl} must be loaded on demand, not precached`);
    }
    const chunkRaw = readFileSync(resolve(assetsDir, chunk));
    const chunkGzip = Bun.gzipSync(chunkRaw, { level: 9 });
    console.log(
      `Lazy ${label} chunk: ${chunkUrl}: ${(chunkRaw.byteLength / 1024).toFixed(2)} KB raw / ${(chunkGzip.byteLength / 1024).toFixed(2)} KB gzip`,
    );
  }
}

if (totalGzipBytes >= MAX_INITIAL_JS_GZIP_BYTES) {
  fail(
    `Initial gzipped JS bundle ${(totalGzipBytes / 1024).toFixed(2)} KB exceeds 150 KB budget (${MAX_INITIAL_JS_GZIP_BYTES} B)`,
  );
}

// 5. Verify zero bundled font files exist in dist/assets (native MathML + system fonts only).
const fontFiles = assetFiles.filter((file) => /\.(?:woff2?|ttf|otf|eot)$/i.test(file));
if (fontFiles.length > 0) {
  fail(`Bundled font assets are forbidden (found: ${fontFiles.join(", ")})`);
}
