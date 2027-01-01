import type { Scope } from "@unharness/protocol";
import {
  ALL_SCOPES,
  DEFAULT_PAIRING_SCOPES,
  DeviceRegistry,
  formatPairingUrl,
} from "@unharness/protocol/server";
import { isScenarioName, NAMED_SCENARIOS, type ScenarioName } from "./scenarios";
import { parsePort, readServerConfig, startReferenceServer } from "./server";
import { ReferenceStore } from "./store";

export interface CliIo {
  stdout: (line: string) => void;
  stderr: (line: string) => void;
}

const defaultIo: CliIo = {
  stdout: (line) => console.log(line),
  stderr: (line) => console.error(line),
};

const DEFAULT_DB_PATH = ".state/reference-server.sqlite";

function printHelp(io: CliIo): void {
  io.stdout(
    [
      "Usage: reference-server [command] [options]",
      "",
      "Commands:",
      "  serve [options]                   Start the USP reference server (default)",
      `  scenario <name> [options]         Start one named scenario (${NAMED_SCENARIOS.join(", ")})`,
      "  pair [options]                    Mint a scoped single-use pairing link in SQLite",
      "  devices list [options]            List paired devices from SQLite",
      "  devices revoke <id> [options]     Revoke a paired device in SQLite",
      "",
      "Common options:",
      "  --db <path>                       SQLite database path (default: .state/reference-server.sqlite)",
      "  --memory                          Use an in-memory SQLite database",
      "  --host <host>                     Bind host (default: APP_BIND_HOST or 127.0.0.1)",
      "  --port <port>                     Bind port (default: API_PORT or 4174)",
      "  --scenario <name>                 Named scenario to seed",
      "  --reset                           Clear session/event state before seeding",
      "  --origin <url>                    Additional allowed Origin (repeatable)",
      "  --web-dist <path>                 Built PWA bundle directory to serve at / (default: apps/web/dist)",
      "  --no-web                          Disable serving the static PWA bundle",
      "  --pair                            Mint and print a pairing link on startup",
      "  --scopes <list>                   Comma-separated scopes for pair (read,send,approve)",
      "  --url <baseUrl>                   Base URL for pairing link",
      "  --ttl <seconds>                   Pairing code TTL in seconds (default: 90)",
      "  --all                             Include revoked devices in devices list",
      "  --json                            Emit machine-readable JSON output",
    ].join("\n"),
  );
}

function parseScopes(raw: string): Scope[] {
  const parts = raw
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  if (parts.length === 0) {
    throw new Error("At least one scope is required (read, send, approve)");
  }
  const valid = new Set<string>(ALL_SCOPES);
  const scopes: Scope[] = [];
  for (const part of parts) {
    if (!valid.has(part)) {
      throw new Error(`Invalid scope "${part}". Valid scopes: ${ALL_SCOPES.join(", ")}`);
    }
    const scope = part as Scope;
    if (!scopes.includes(scope)) {
      scopes.push(scope);
    }
  }
  return scopes;
}

interface ParsedFlags {
  positionals: string[];
  dbPath?: string;
  memory: boolean;
  reset: boolean;
  host?: string;
  port?: number;
  scenario?: ScenarioName;
  origins: string[];
  webDistDir?: string | false;
  pairOnStart: boolean;
  scopes?: Scope[];
  baseUrl?: string;
  ttlSeconds?: number;
  all: boolean;
  json: boolean;
  help: boolean;
}

function parseArgs(argv: readonly string[]): ParsedFlags {
  const result: ParsedFlags = {
    positionals: [],
    memory: false,
    reset: false,
    origins: [],
    pairOnStart: false,
    all: false,
    json: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined) {
      continue;
    }
    if (arg === "-h" || arg === "--help") {
      result.help = true;
    } else if (arg === "--memory") {
      result.memory = true;
    } else if (arg === "--reset") {
      result.reset = true;
    } else if (arg === "--pair") {
      result.pairOnStart = true;
    } else if (arg === "--all") {
      result.all = true;
    } else if (arg === "--json") {
      result.json = true;
    } else if (arg === "--db") {
      const value = argv[++i];
      if (value === undefined) throw new Error("Missing value for --db");
      result.dbPath = value;
    } else if (arg === "--host") {
      const value = argv[++i];
      if (value === undefined) throw new Error("Missing value for --host");
      result.host = value;
    } else if (arg === "--port") {
      const value = argv[++i];
      if (value === undefined) throw new Error("Missing value for --port");
      result.port = parsePort(value, 4174);
    } else if (arg === "--scenario") {
      const value = argv[++i];
      if (value === undefined) throw new Error("Missing value for --scenario");
      if (!isScenarioName(value)) {
        throw new Error(
          `Unknown scenario "${value}". Valid scenarios: ${NAMED_SCENARIOS.join(", ")}`,
        );
      }
      result.scenario = value;
    } else if (arg === "--no-web") {
      result.webDistDir = false;
    } else if (arg === "--web-dist") {
      const value = argv[++i];
      if (value === undefined) throw new Error("Missing value for --web-dist");
      result.webDistDir = value;
    } else if (arg === "--origin") {
      const value = argv[++i];
      if (value === undefined) throw new Error("Missing value for --origin");
      result.origins.push(value);
    } else if (arg === "--scopes") {
      const value = argv[++i];
      if (value === undefined) throw new Error("Missing value for --scopes");
      result.scopes = parseScopes(value);
    } else if (arg === "--url") {
      const value = argv[++i];
      if (value === undefined) throw new Error("Missing value for --url");
      result.baseUrl = value;
    } else if (arg === "--ttl") {
      const value = argv[++i];
      if (value === undefined) throw new Error("Missing value for --ttl");
      const seconds = Number(value);
      if (!Number.isFinite(seconds) || seconds <= 0) {
        throw new Error(`Invalid --ttl value: ${value}`);
      }
      result.ttlSeconds = seconds;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown flag: ${arg}`);
    } else {
      result.positionals.push(arg);
    }
  }

  return result;
}

/**
 * Execute a reference-server CLI command.
 *
 * Returns an exit code for one-shot admin commands (`pair`, `devices list`, `devices revoke`,
 * `--help`), or keeps running for `serve` / `scenario` until SIGINT/SIGTERM.
 */
export async function runCli(
  argv: readonly string[],
  io: CliIo = defaultIo,
  env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  let flags: ParsedFlags;
  try {
    flags = parseArgs(argv);
  } catch (error) {
    io.stderr(error instanceof Error ? error.message : String(error));
    return 2;
  }

  if (flags.help) {
    printHelp(io);
    return 0;
  }

  const command = flags.positionals[0] ?? "serve";
  const envConfig = readServerConfig(env);
  const resolvedDbPath =
    flags.dbPath ?? env.REFERENCE_SERVER_DB ?? (flags.memory ? ":memory:" : DEFAULT_DB_PATH);

  if (command === "pair") {
    const store = new ReferenceStore(resolvedDbPath);
    try {
      const minted = await store.mintPairingCode({
        scopes: flags.scopes ?? DEFAULT_PAIRING_SCOPES,
        ttlMs: flags.ttlSeconds !== undefined ? flags.ttlSeconds * 1000 : undefined,
      });
      const baseUrl =
        flags.baseUrl ??
        env.API_URL ??
        `http://${flags.host ?? envConfig.hostname}:${flags.port ?? envConfig.port}`;
      const link = formatPairingUrl(baseUrl, minted.code);
      if (flags.json) {
        io.stdout(
          JSON.stringify({
            url: link,
            code: minted.code,
            scopes: minted.scopes,
            expires_at: minted.expires_at,
          }),
        );
      } else {
        io.stdout(`Pairing URL: ${link}`);
        io.stdout(`Scopes:      ${minted.scopes.join(", ")}`);
        io.stdout(`Expires:     ${minted.expires_at}`);
      }
      return 0;
    } finally {
      store.close();
    }
  }

  if (command === "devices") {
    const subcommand = flags.positionals[1];
    const store = new ReferenceStore(resolvedDbPath);
    const registry = new DeviceRegistry({ store: store.devices });
    try {
      if (subcommand === "list") {
        const devices = registry.listDevices({ includeRevoked: flags.all });
        if (flags.json) {
          io.stdout(JSON.stringify({ devices }));
        } else if (devices.length === 0) {
          io.stdout("No paired devices.");
        } else {
          for (const device of devices) {
            const status = device.revoked_at === null ? "active" : `revoked(${device.revoked_at})`;
            io.stdout(
              `${device.device_id}\t${device.device_name}\t${device.credential}\t[${device.scopes.join(",")}]\t${status}`,
            );
          }
        }
        return 0;
      }

      if (subcommand === "revoke") {
        const deviceId = flags.positionals[2];
        if (deviceId === undefined || deviceId.trim() === "") {
          io.stderr("Usage: reference-server devices revoke <device_id> [--db <path>]");
          return 2;
        }
        const revoked = registry.revokeDevice(deviceId);
        if (flags.json) {
          io.stdout(JSON.stringify({ device_id: deviceId, revoked }));
        } else if (revoked) {
          io.stdout(`Revoked device ${deviceId}`);
        } else {
          io.stderr(`Device "${deviceId}" not found or already revoked`);
        }
        return revoked ? 0 : 1;
      }

      io.stderr(`Unknown devices subcommand "${subcommand ?? ""}". Expected "list" or "revoke".`);
      return 2;
    } finally {
      store.close();
    }
  }

  let scenario = flags.scenario;
  if (command === "scenario") {
    const name = flags.positionals[1];
    if (name === undefined || !isScenarioName(name)) {
      io.stderr(`Usage: reference-server scenario <${NAMED_SCENARIOS.join("|")}> [options]`);
      return 2;
    }
    scenario = name;
  } else if (command !== "serve") {
    io.stderr(`Unknown command "${command}". Run with --help for usage.`);
    return 2;
  }

  const serveDbPath = flags.memory
    ? ":memory:"
    : (flags.dbPath ??
      env.REFERENCE_SERVER_DB ??
      (scenario !== undefined ? ":memory:" : DEFAULT_DB_PATH));

  const handle = await startReferenceServer({
    hostname: flags.host ?? envConfig.hostname,
    port: flags.port ?? envConfig.port,
    dbPath: serveDbPath,
    scenario,
    reset: flags.reset,
    allowedOrigins: flags.origins,
    webDistDir: flags.webDistDir,
  });
  handle.startSeededWork();

  // Preserve exact log format matched by hum.yaml (`ready.match`)
  io.stdout(`reference-server listening on http://${handle.hostname}:${handle.port}`);
  if (scenario !== undefined) {
    io.stdout(`scenario: ${scenario}`);
  }

  if (flags.pairOnStart) {
    const link = await handle.mintPairingCode({
      scopes: flags.scopes ?? DEFAULT_PAIRING_SCOPES,
      baseUrl: flags.baseUrl ?? handle.url,
    });
    io.stdout(`pair: ${link.url}`);
  }

  const shutdown = (): void => {
    handle.stop();
    process.exit(0);
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);

  return 0;
}
