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
