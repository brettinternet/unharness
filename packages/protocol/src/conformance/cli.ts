import { extractBaseUrlFromPairingLink, runConformanceSuite } from "./runner";
import type { ConformanceReport, ConformanceRunnerOptions } from "./types";

export interface ConformanceCliIo {
  stdout: (line: string) => void;
  stderr: (line: string) => void;
}

const defaultIo: ConformanceCliIo = {
  stdout: (line) => console.log(line),
  stderr: (line) => console.error(line),
};

function printUsage(io: ConformanceCliIo): void {
  io.stdout(
    [
      "Usage: usp-conformance --pair <pairing-link> [--url <base-url>] [options]",
      "",
      "Options:",
      "  --url <base-url>            Target USP backend base URL (defaults to origin of --pair)",
      "  --pair <link-or-code>       Primary pairing link (https://.../#pair=<code>) or code",
      "  --cookie-pair <link>        Optional pairing link for cookie Origin CSRF verification",
      "  --read-only-pair <link>     Optional read-only pairing link for 403 scope checks",
      "  --send-only-pair <link>     Optional send-only pairing link for 403 scope checks",
      "  --admin-pair <link>         Optional admin-scoped pairing link for device_admin checks",
      "  --expired-pair <link>       Optional expired pairing link for expiry verification",
      "  --session <id>              Target session ID (defaults to backend default session)",
      "  --timeout <ms>              Per-request / stream timeout in ms (default: 5000)",
      "  --skip-tls-probe            Skip TLS 1.3 X25519MLKEM768 probe on https:// targets",
      "  --json                      Emit machine-readable JSON report to stdout",
      "  -h, --help                  Show this help",
    ].join("\n"),
  );
}

interface ParsedCliArgs {
  url?: string;
  pair?: string;
  cookiePair?: string;
  readOnlyPair?: string;
  sendOnlyPair?: string;
  adminPair?: string;
  expiredPair?: string;
  session?: string;
  timeoutMs?: number;
  skipTlsProbe: boolean;
  json: boolean;
  help: boolean;
}

function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  const parsed: ParsedCliArgs = {
    skipTlsProbe: false,
    json: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined) continue;
    if (arg === "-h" || arg === "--help") {
      parsed.help = true;
    } else if (arg === "--json") {
      parsed.json = true;
    } else if (arg === "--skip-tls-probe") {
      parsed.skipTlsProbe = true;
    } else if (arg === "--url") {
      const value = argv[++i];
      if (value === undefined) throw new Error("Missing value for --url");
      parsed.url = value;
    } else if (arg === "--pair") {
      const value = argv[++i];
      if (value === undefined) throw new Error("Missing value for --pair");
      parsed.pair = value;
    } else if (arg === "--cookie-pair") {
      const value = argv[++i];
      if (value === undefined) throw new Error("Missing value for --cookie-pair");
      parsed.cookiePair = value;
    } else if (arg === "--read-only-pair") {
      const value = argv[++i];
      if (value === undefined) throw new Error("Missing value for --read-only-pair");
      parsed.readOnlyPair = value;
    } else if (arg === "--send-only-pair") {
      const value = argv[++i];
      if (value === undefined) throw new Error("Missing value for --send-only-pair");
      parsed.sendOnlyPair = value;
    } else if (arg === "--admin-pair") {
      const value = argv[++i];
      if (value === undefined) throw new Error("Missing value for --admin-pair");
      parsed.adminPair = value;
    } else if (arg === "--expired-pair") {
      const value = argv[++i];
      if (value === undefined) throw new Error("Missing value for --expired-pair");
      parsed.expiredPair = value;
    } else if (arg === "--session") {
      const value = argv[++i];
      if (value === undefined) throw new Error("Missing value for --session");
      parsed.session = value;
    } else if (arg === "--timeout") {
      const value = argv[++i];
      if (value === undefined) throw new Error("Missing value for --timeout");
      const ms = Number(value);
      if (!Number.isFinite(ms) || ms <= 0) {
        throw new Error(`Invalid --timeout value: ${value}`);
      }
      parsed.timeoutMs = ms;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return parsed;
}

function formatHumanReport(report: ConformanceReport): string {
  const lines: string[] = [`USP Conformance Suite (${report.protocol}) — ${report.target}`, ""];
  for (const check of report.checks) {
    const badge = check.status === "pass" ? "PASS" : check.status === "fail" ? "FAIL" : "SKIP";
    lines.push(`[${badge}] ${check.id} (${check.duration_ms}ms)`);
    if (check.detail !== undefined) {
      lines.push(`       ${check.detail}`);
    }
  }
  lines.push("");
  lines.push(
    `Summary: ${report.summary.passed} passed, ${report.summary.failed} failed, ${report.summary.skipped} skipped (${report.duration_ms}ms)`,
  );
  return lines.join("\n");
}

export async function runConformanceCli(
  argv: readonly string[],
  io: ConformanceCliIo = defaultIo,
): Promise<number> {
  let args: ParsedCliArgs;
  try {
    args = parseCliArgs(argv);
  } catch (err) {
    io.stderr(err instanceof Error ? err.message : String(err));
    return 2;
  }

  if (args.help) {
    printUsage(io);
    return 0;
  }

  if (args.pair === undefined) {
    io.stderr("Error: --pair <pairing-link> is required. Run with --help for usage.");
    return 2;
  }

  const baseUrl = args.url ?? extractBaseUrlFromPairingLink(args.pair);
  if (baseUrl === null) {
    io.stderr("Error: --url <base-url> is required when --pair is a bare pairing code.");
    return 2;
  }

  const runnerOptions: ConformanceRunnerOptions = {
    baseUrl,
    pairingLink: args.pair,
    cookiePairingLink: args.cookiePair,
    readOnlyPairingLink: args.readOnlyPair,
    sendOnlyPairingLink: args.sendOnlyPair,
    adminPairingLink: args.adminPair,
    expiredPairingLink: args.expiredPair,
    sessionId: args.session,
    timeoutMs: args.timeoutMs,
    skipTlsProbe: args.skipTlsProbe,
  };

  const report = await runConformanceSuite(runnerOptions);
  if (args.json) {
    io.stdout(JSON.stringify(report, null, 2));
  } else {
    io.stdout(formatHumanReport(report));
  }

  return report.ok ? 0 : 1;
}

if (import.meta.main) {
  const code = await runConformanceCli(process.argv.slice(2));
  process.exit(code);
}
