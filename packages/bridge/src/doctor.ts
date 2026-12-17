import { existsSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import {
  type BridgeConfig,
  loadBridgeConfig,
  resolveAllowedRoots,
  validateBridgeConfig,
} from "./config";

export type DoctorCheckStatus = "pass" | "warn" | "fail";

export interface DoctorCheckResult {
  readonly id: string;
  readonly status: DoctorCheckStatus;
  readonly detail: string;
}

export interface DoctorReport {
  readonly ok: boolean;
  readonly checks: DoctorCheckResult[];
}

function resolveExecutable(cmd: string): string | null {
  if (isAbsolute(cmd) || cmd.includes("/")) {
    return existsSync(cmd) ? cmd : null;
  }
  return Bun.which(cmd);
}

/**
 * Validate a bridge configuration, allowed roots, agent binaries, web bundle, and TLS/origin setup.
 */
export async function runDoctor(configOrPath: string | BridgeConfig): Promise<DoctorReport> {
  const checks: DoctorCheckResult[] = [];

  let config: BridgeConfig;
  try {
    config =
      typeof configOrPath === "string"
        ? await loadBridgeConfig(configOrPath)
        : validateBridgeConfig(configOrPath);
    checks.push({
      id: "config.schema",
      status: "pass",
      detail: `Validated ${config.agents.length} agent(s) and ${config.roots.length} allowed root(s)`,
    });
  } catch (err) {
    checks.push({
      id: "config.schema",
      status: "fail",
      detail: err instanceof Error ? err.message : String(err),
    });
    return { ok: false, checks };
  }

  // Allowed roots
  try {
    const resolvedRoots = resolveAllowedRoots(config.roots);
    for (const root of resolvedRoots) {
      checks.push({
        id: `root.${root.id}`,
        status: "pass",
        detail: `${root.label} -> ${root.realPath}`,
      });
    }
  } catch (err) {
    checks.push({
      id: "roots.confinement",
      status: "fail",
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  // Agent binaries & permission policy
  for (const agent of config.agents) {
    const bin = agent.argv[0];
    const resolved = bin !== undefined ? resolveExecutable(bin) : null;
    if (resolved !== null) {
      checks.push({
        id: `agent.${agent.id}.binary`,
        status: "pass",
        detail: `Resolved "${bin}" -> ${resolved} (tier=${agent.tier}, policy=${agent.permission_policy?.mode ?? "safe"})`,
      });
    } else {
      checks.push({
        id: `agent.${agent.id}.binary`,
        status: "fail",
        detail: `Executable "${String(bin)}" not found on PATH or filesystem`,
      });
    }
  }

  // Origin & TLS check
  const originStr =
    config.public_origin ??
    `http://${config.bind?.host ?? "127.0.0.1"}:${String(config.bind?.port ?? 4175)}`;
  try {
    const originUrl = new URL(originStr);
    const isLoopback =
      originUrl.hostname === "127.0.0.1" ||
      originUrl.hostname === "localhost" ||
      originUrl.hostname === "::1";
    if (originUrl.protocol === "https:") {
      checks.push({
        id: "transport.tls",
        status: "pass",
        detail: `Public origin uses HTTPS (${originUrl.origin})`,
      });
    } else if (isLoopback) {
      checks.push({
        id: "transport.tls",
        status: "warn",
        detail: `Loopback HTTP origin (${originUrl.origin}); terminate TLS with Tailscale Serve, Traefik, or Caddy before remote use`,
      });
    } else {
      checks.push({
        id: "transport.tls",
        status: "fail",
        detail: `Non-loopback public_origin "${originUrl.origin}" must use https://`,
      });
    }
  } catch {
    checks.push({
      id: "transport.tls",
      status: "fail",
      detail: `Invalid public_origin "${originStr}"`,
    });
  }

  // Static PWA bundle check (if configured)
  if (config.web_dist_dir !== false) {
    const webDir = config.web_dist_dir ?? resolve(import.meta.dirname, "../../../apps/web/dist");
    if (existsSync(resolve(webDir, "index.html"))) {
      checks.push({
        id: "web.bundle",
        status: "pass",
        detail: `PWA bundle found at ${webDir}`,
      });
    } else {
      checks.push({
        id: "web.bundle",
        status: "warn",
        detail: `PWA bundle not found at ${webDir} (run \`bun run --cwd apps/web build\` or set web_dist_dir: false)`,
      });
    }
  }

  // Optional attention webhook
  if (config.attention_webhook !== undefined) {
    checks.push({
      id: "webhook.attention",
      status: "pass",
      detail: `Content-free attention webhook configured (${config.attention_webhook.auth.type} auth)`,
    });
  }

  const ok = checks.every((c) => c.status !== "fail");
  return { ok, checks };
}
