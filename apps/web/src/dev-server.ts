import { WEB_APP_TITLE, WEB_PROTOCOL_VERSION } from "./index";

export type WebServerConfig = {
  hostname: string;
  port: number;
  apiUrl: string;
};

function parsePort(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid port: ${raw}`);
  }
  return port;
}

export function readWebServerConfig(env: NodeJS.ProcessEnv = process.env): WebServerConfig {
  const hostname = env.APP_BIND_HOST || "127.0.0.1";
  const port = parsePort(env.APP_PORT, 4173);
  const apiPort = parsePort(env.API_PORT, 4174);
  const apiUrl = env.API_URL || `http://${hostname}:${apiPort}`;
  return { hostname, port, apiUrl };
}

export function startWebDevServer(config: WebServerConfig = readWebServerConfig()) {
  const html = [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '  <meta charset="utf-8" />',
    '  <meta name="viewport" content="width=device-width, initial-scale=1" />',
    `  <title>${WEB_APP_TITLE}</title>`,
    "</head>",
    "<body>",
    `  <main><h1>${WEB_APP_TITLE}</h1></main>`,
    "</body>",
    "</html>",
  ].join("\n");

  return Bun.serve({
    hostname: config.hostname,
    port: config.port,
    fetch(request) {
      const url = new URL(request.url);
      if (request.method === "GET" && url.pathname === "/health") {
        return Response.json({
          status: "ok",
          app: WEB_APP_TITLE,
          protocol: WEB_PROTOCOL_VERSION,
          apiUrl: config.apiUrl,
        });
      }
      if (request.method === "GET" && url.pathname === "/") {
        return new Response(html, {
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      }
      return new Response("Not Found", { status: 404 });
    },
  });
}

if (import.meta.main) {
  const server = startWebDevServer();
  console.log(`web listening on http://${server.hostname}:${server.port}`);
}
