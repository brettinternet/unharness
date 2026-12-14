import { USP_BASE_PATH, USP_PROTOCOL_VERSION } from "@unharness/protocol";

export type ServerConfig = {
  hostname: string;
  port: number;
};

export function parsePort(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid port: ${raw}`);
  }
  return port;
}

export function readServerConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  return {
    hostname: env.APP_BIND_HOST || "127.0.0.1",
    port: parsePort(env.API_PORT, 4174),
  };
}

export function startReferenceServer(config: ServerConfig = readServerConfig()) {
  return Bun.serve({
    hostname: config.hostname,
    port: config.port,
    fetch(request) {
      const url = new URL(request.url);
      if (request.method === "GET" && url.pathname === "/health") {
        return Response.json({
          status: "ok",
          protocol: USP_PROTOCOL_VERSION,
          basePath: USP_BASE_PATH,
        });
      }
      return new Response("Not Found", { status: 404 });
    },
  });
}

if (import.meta.main) {
  const server = startReferenceServer();
  console.log(`reference-server listening on http://${server.hostname}:${server.port}`);
}
