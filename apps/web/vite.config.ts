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

/** Large renderers and sheets the user has to open: never needed to start or to show a thread. */
const ON_DEMAND_MODULES = [
  "/lib/highlight.ts",
  "/lib/math.ts",
  "/lib/mermaid.ts",
  "/components/ArtifactIndexSheet.tsx",
  "/components/ArtifactViewer.tsx",
  "/components/RunInspectorSheet.tsx",
  "/components/SettingsView.tsx",
  "/components/UsageSheet.tsx",
];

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

      // Precache what startup can reach: the entry chunks' static and dynamic imports, stopping at
      // what is loaded on demand. sw.js caches that when it is first used.
      const chunks = new Set<string>();
      const onDemand = new Set<string>();
      const addChunk = (fileName: string) => {
        const item = bundle[fileName];
        if (item?.type !== "chunk" || chunks.has(fileName)) return;
        chunks.add(fileName);
        item.imports.forEach(addChunk);
        for (const dep of item.dynamicImports) {
          const target = bundle[dep];
          const skipped = ON_DEMAND_MODULES.filter(
            (suffix) =>
              target?.type === "chunk" && target.moduleIds.some((id) => id.endsWith(suffix)),
          );
          for (const suffix of skipped) onDemand.add(suffix);
          if (skipped.length === 0) addChunk(dep);
        }
      };

      for (const [fileName, item] of Object.entries(bundle)) {
        if (fileName.endsWith(".map")) continue;
        if (item.type !== "chunk") precache.add(`/${fileName}`);
        else if (item.isEntry) addChunk(fileName);
      }
      const missing = ON_DEMAND_MODULES.filter((suffix) => !onDemand.has(suffix));
      if (chunks.size === 0 || missing.length > 0) {
        this.error(`Cannot tell what to precache for offline use: ${missing.join(", ")}`);
      }
      for (const chunkFile of chunks) {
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
