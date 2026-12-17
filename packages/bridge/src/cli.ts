import type { Scope } from "@unharness/protocol";
import {
  ALL_SCOPES,
  DEFAULT_PAIRING_SCOPES,
  DeviceRegistry,
  formatPairingUrl,
} from "@unharness/protocol/server";
import { loadBridgeConfig } from "./config";
import { runDoctor } from "./doctor";
import { renderTerminalQr } from "./qr";
import { startBridgeServer } from "./server";
import { BridgeStore } from "./store";

export interface CliIo {
  stdout: (line: string) => void;
  stderr: (line: string) => void;
}

const defaultIo: CliIo = {
  stdout: (line) => console.log(line),
  stderr: (line) => console.error(line),
};

function printHelp(io: CliIo): void {
  io.stdout(
    [
      "Usage: unharness-bridge <command> [options]",
      "",
      "Commands:",
      "  serve --config <path>             Start the USP bridge server",
      "  pair --config <path> [options]    Mint a single-use pairing link and print a terminal QR",
      "  doctor --config <path>            Validate config, roots, agent binaries, and TLS setup",
      "",
      "Options:",
      "  --config <path>                   Path to bridge JSON configuration file",
      "  --db <path>                       Override SQLite database path (for pair)",
      "  --pair                            Mint and print a pairing link + QR on serve startup",
      "  --scopes <list>                   Comma-separated scopes (read,send,approve,admin)",
      "  --url <baseUrl>                   Override base URL for pairing link",
      "  --ttl <seconds>                   Pairing code TTL in seconds (default: 90)",
      "  --no-qr                           Omit terminal QR output",
      "  --discover                        Scan configured agents for existing sessions on startup",
      "  --json                            Emit machine-readable JSON output",
      "  -h, --help                        Show this help message",
    ].join("\n"),
  );
}

function parseScopes(raw: string): Scope[] {
  const parts = raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (parts.length === 0) {
    throw new Error(`At least one scope is required (${ALL_SCOPES.join(", ")})`);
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

interface ParsedArgs {
  command?: string;
  configPath?: string;
  dbPath?: string;
  pairOnStart: boolean;
  scopes?: Scope[];
  baseUrl?: string;
  ttlSeconds?: number;
  noQr: boolean;
  discover: boolean;
  json: boolean;
  help: boolean;
}

function parseArgs(argv: readonly string[]): ParsedArgs {
  const result: ParsedArgs = {
    pairOnStart: false,
    noQr: false,
    discover: false,
    json: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined) continue;
    if (arg === "-h" || arg === "--help") {
      result.help = true;
    } else if (arg === "--pair") {
      result.pairOnStart = true;
    } else if (arg === "--no-qr") {
      result.noQr = true;
    } else if (arg === "--discover") {
      result.discover = true;
    } else if (arg === "--json") {
      result.json = true;
    } else if (arg === "--config" || arg === "-c") {
      const val = argv[++i];
      if (val === undefined) throw new Error("Missing value for --config");
      result.configPath = val;
    } else if (arg === "--db") {
      const val = argv[++i];
      if (val === undefined) throw new Error("Missing value for --db");
      result.dbPath = val;
    } else if (arg === "--scopes") {
      const val = argv[++i];
      if (val === undefined) throw new Error("Missing value for --scopes");
      result.scopes = parseScopes(val);
    } else if (arg === "--url") {
      const val = argv[++i];
      if (val === undefined) throw new Error("Missing value for --url");
      result.baseUrl = val;
    } else if (arg === "--ttl") {
      const val = argv[++i];
      if (val === undefined) throw new Error("Missing value for --ttl");
      const n = Number(val);
      if (!Number.isFinite(n) || n <= 0) {
        throw new Error(`Invalid --ttl value: ${val}`);
      }
      result.ttlSeconds = n;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown flag: ${arg}`);
    } else if (result.command === undefined) {
      result.command = arg;
    } else {
      throw new Error(`Unexpected argument: ${arg}`);
    }
  }

  return result;
}

export async function runBridgeCli(
  argv: readonly string[],
  io: CliIo = defaultIo,
): Promise<number> {
  let args: ParsedArgs;
  try {
    args = parseArgs(argv);
  } catch (err) {
    io.stderr(err instanceof Error ? err.message : String(err));
    return 2;
  }

  if (args.help || args.command === undefined) {
    printHelp(io);
    return 0;
  }

  if (args.command === "doctor") {
    if (args.configPath === undefined) {
      io.stderr("doctor requires --config <path>");
      return 2;
    }
    const report = await runDoctor(args.configPath);
    if (args.json) {
      io.stdout(JSON.stringify(report, null, 2));
    } else {
      for (const check of report.checks) {
        const icon = check.status === "pass" ? "PASS" : check.status === "warn" ? "WARN" : "FAIL";
        io.stdout(`[${icon}] ${check.id}: ${check.detail}`);
      }
    }
    return report.ok ? 0 : 1;
  }

  if (args.command === "pair") {
    let dbPath = args.dbPath;
    let baseUrl = args.baseUrl;
    if (args.configPath !== undefined) {
      const config = await loadBridgeConfig(args.configPath);
      dbPath = dbPath ?? config.db_path ?? ".state/bridge.sqlite";
      baseUrl =
        baseUrl ??
        config.public_origin ??
        `http://${config.bind?.host ?? "127.0.0.1"}:${String(config.bind?.port ?? 4175)}`;
    }
    if (dbPath === undefined || baseUrl === undefined) {
      io.stderr("pair requires --config <path> (or both --db <path> and --url <baseUrl>)");
      return 2;
    }

    const store = new BridgeStore(dbPath);
    try {
      const devices = new DeviceRegistry({
        store: store.createDeviceStore(),
        pairingStore: store.createPairingCodeStore(),
      });
      const minted = await devices.mintPairingCode({
        scopes: args.scopes ?? [...DEFAULT_PAIRING_SCOPES],
        ttlMs: args.ttlSeconds !== undefined ? args.ttlSeconds * 1000 : undefined,
      });
      const pairUrl = formatPairingUrl(baseUrl, minted.code);
      if (args.json) {
        io.stdout(
          JSON.stringify(
            {
              code: minted.code,
              url: pairUrl,
              scopes: minted.scopes,
              expires_at: minted.expires_at,
            },
            null,
            2,
          ),
        );
      } else {
        io.stdout(
          `Pairing link (expires ${minted.expires_at}, scopes: ${minted.scopes.join(",")}):`,
        );
        io.stdout(pairUrl);
        if (!args.noQr) {
          io.stdout("");
          io.stdout(renderTerminalQr(pairUrl));
        }
      }
      return 0;
    } finally {
      store.close();
    }
  }

  if (args.command === "serve") {
    if (args.configPath === undefined) {
      io.stderr("serve requires --config <path>");
      return 2;
    }
    const config = await loadBridgeConfig(args.configPath);
    const handle = await startBridgeServer({
      config,
      discoverOnStart: args.discover,
    });
    io.stdout(`Unharness bridge listening on ${handle.url}`);

    if (args.pairOnStart) {
      const minted = await handle.mintPairingCode({
        scopes: args.scopes ?? [...DEFAULT_PAIRING_SCOPES],
        ttlMs: args.ttlSeconds !== undefined ? args.ttlSeconds * 1000 : undefined,
        baseUrl: args.baseUrl,
      });
      io.stdout(`Pairing link (expires ${minted.expires_at}):`);
      io.stdout(minted.url);
      if (!args.noQr) {
        io.stdout("");
        io.stdout(renderTerminalQr(minted.url));
      }
    }

    await new Promise<void>((resolveStop) => {
      const shutdown = () => {
        process.off("SIGINT", shutdown);
        process.off("SIGTERM", shutdown);
        void handle.stop().finally(resolveStop);
      };
      process.on("SIGINT", shutdown);
      process.on("SIGTERM", shutdown);
    });
    return 0;
  }

  io.stderr(`Unknown command: ${args.command}`);
  printHelp(io);
  return 2;
}
