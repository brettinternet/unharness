import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { readWebServerConfig } from "./src/dev-server.ts";
import { DEV_CSP_HEADER, STRICT_CSP_HEADER, STRICT_CSP_META } from "./src/lib/csp.ts";

const WEB_APP_TITLE = "Unharness";
const WEB_PROTOCOL_VERSION = "usp/1";

function resolveClientVersion(): string {
  const fromEnv = process.env.UNHARNESS_CLIENT_VERSION?.trim();
  if (fromEnv) {
    return fromEnv;
  }
  try {
    const sha = execFileSync("git", ["rev-parse", "--short", "HEAD"], {
      cwd: import.meta.dirname,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (sha) {
      return sha;
    }
  } catch {
    // Fall back to "dev" when building outside a git checkout.
  }
  return "dev";
}

function unharnessPwaPlugin(
  config: ReturnType<typeof readWebServerConfig>,
  clientVersion: string,
): Plugin {
  let outDir = resolve(import.meta.dirname, "dist");

  return {
    name: "unharness-pwa",

    configResolved(resolved) {
      outDir = resolve(resolved.root, resolved.build.outDir);
    },

    transformIndexHtml: {
      order: "post",
      handler(html, ctx) {
        // Production build embeds the strict non-connect CSP meta tag so `connect-src`
        // is enforced exclusively by the home backend's HTTP response header.
        if (ctx.server) {
          return html;
        }
        return html.replace(
          "<head>",
          `<head>\n    <meta http-equiv="Content-Security-Policy" content="${STRICT_CSP_META}" />`,
        );
      },
    },

    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        res.setHeader("Content-Security-Policy", DEV_CSP_HEADER);
        if (req.method === "GET" && req.url === "/health") {
          res.statusCode = 200;
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(
            JSON.stringify({
              status: "ok",
              app: WEB_APP_TITLE,
              protocol: WEB_PROTOCOL_VERSION,
              version: clientVersion,
              apiUrl: config.apiUrl,
            }),
          );
          return;
        }
        next();
      });

      server.httpServer?.once("listening", () => {
        console.log(`web listening on http://${config.hostname}:${config.port}`);
      });
    },

    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) => {
        res.setHeader("Content-Security-Policy", STRICT_CSP_HEADER);
        if (req.method === "GET" && req.url === "/health") {
          res.statusCode = 200;
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(
            JSON.stringify({
              status: "ok",
              app: WEB_APP_TITLE,
              protocol: WEB_PROTOCOL_VERSION,
              version: clientVersion,
              apiUrl: config.apiUrl,
            }),
          );
          return;
        }
        next();
      });
    },

    writeBundle(_options, bundle) {
      const swPath = resolve(outDir, "sw.js");
      if (!existsSync(swPath)) {
        return;
      }

      const precache = new Set<string>([
        "/",
        "/index.html",
        "/manifest.webmanifest",
        "/icons/icon.svg",
        "/icons/icon-192.png",
        "/icons/icon-512.png",
        "/icons/icon-maskable-512.png",
        "/icons/apple-touch-icon.png",
      ]);

      // Precache entry chunks, what ThreadView itself loads lazily (a thread cannot be shown offline
      // without its rows), the static imports of both, and non-JS assets (e.g. CSS). Other lazy chunks
      // (syntax highlighter, MathML, Mermaid, sheets) are cached on demand by sw.js.
      const staticChunks = new Set<string>();
      const collectStaticImports = (fileName: string) => {
        if (staticChunks.has(fileName)) return;
        const item = bundle[fileName];
        if (item?.type !== "chunk") return;
        staticChunks.add(fileName);
        for (const dep of item.imports) {
          collectStaticImports(dep);
        }
      };

      const threadView = [...this.getModuleIds()].find((id) =>
        id.endsWith("/components/ThreadView.tsx"),
      );
      const threadRows = new Set(
        threadView ? this.getModuleInfo(threadView)?.dynamicallyImportedIds : [],
      );
      if (threadRows.size === 0) {
        this.error("No lazy ThreadView imports found to precache for offline use");
      }

      for (const [fileName, item] of Object.entries(bundle)) {
        if (fileName.endsWith(".map")) continue;
        if (item.type === "chunk") {
          if (item.isEntry || item.moduleIds.some((id) => threadRows.has(id))) {
            collectStaticImports(fileName);
          }
        } else {
          precache.add(`/${fileName}`);
        }
      }
      for (const chunkFile of staticChunks) {
        precache.add(`/${chunkFile}`);
      }

      const sortedUrls = Array.from(precache).sort();
      const hasher = createHash("sha256");
      for (const url of sortedUrls) {
        hasher.update(url).update("\0");
        const relativePath = url === "/" ? "index.html" : url.replace(/^\/+/, "");
        const assetPath = resolve(outDir, relativePath);
        if (existsSync(assetPath)) {
          hasher.update(readFileSync(assetPath));
        }
        hasher.update("\0");
      }
      const versionHash = hasher.digest("hex").slice(0, 12);

      const originalSw = readFileSync(swPath, "utf8");
      const updatedSw = originalSw
        .replace(
          /const CACHE_NAME = "[^"]+";/,
          `const CACHE_NAME = "unharness-shell-${versionHash}";`,
        )
        .replace(
          /const PRECACHE_URLS = \[[\s\S]*?\];/,
          `const PRECACHE_URLS = ${JSON.stringify(sortedUrls, null, 2)};`,
        );

      writeFileSync(swPath, updatedSw, "utf8");
    },
  };
}

export default defineConfig(() => {
  const serverConfig = readWebServerConfig();
  const clientVersion = resolveClientVersion();

  return {
    define: {
      __CLIENT_VERSION__: JSON.stringify(clientVersion),
    },
    plugins: [react(), tailwindcss(), unharnessPwaPlugin(serverConfig, clientVersion)],
    server: {
      host: serverConfig.hostname,
      port: serverConfig.port,
      strictPort: true,
      proxy: {
        "/usp/v1": {
          target: serverConfig.apiUrl,
          changeOrigin: false,
          ws: true,
        },
      },
    },
    preview: {
      host: serverConfig.hostname,
      port: serverConfig.port,
      strictPort: true,
      proxy: {
        "/usp/v1": {
          target: serverConfig.apiUrl,
          changeOrigin: false,
          ws: true,
        },
      },
    },
    build: {
      target: "es2022",
      sourcemap: false,
    },
  };
});
