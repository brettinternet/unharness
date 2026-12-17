import { existsSync, realpathSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { isAbsolute, sep } from "node:path";
import * as z from "zod/mini";
import type { ResolvedRoot } from "./adapter";

export const DEFAULT_ENV_ALLOWLIST = ["PATH", "HOME", "USER", "LANG", "TMPDIR"] as const;

export const DEFAULT_IDLE_TIMEOUT_MS = 15 * 60 * 1000;

/**
 * Known CLI flags that disable per-call permission gating on coding agents.
 * Rejected fail-closed unless the operator sets `permission_policy.mode: "allow_bypass"`.
 */
const PERMISSION_BYPASS_FLAGS = new Set([
  "--dangerously-skip-permissions",
  "--yolo",
  "--full-auto",
  "--allow-all",
  "--no-permissions",
  "--skip-permissions",
]);

const PERMISSION_BYPASS_PREFIXES = [
  "--permission-mode=bypass",
  "--permission-mode=auto",
  "--approval-mode=never",
  "--approval-policy=never",
  "--ask-for-approval=never",
];

const NonEmptyString = z.string().check(z.minLength(1));

export const PermissionPolicySchema = z.object({
  mode: z.enum(["safe", "allow_bypass"]),
  /** Preferred safe mode value to enforce via ACP set_config_option / set_mode at session start. */
  safe_mode_value: z.optional(NonEmptyString),
  /** Required explicit opt-in for adapters that execute tools without per-call prompts (e.g. Pi RPC). */
  allow_unprompted_tools: z.optional(z.boolean()),
});
export type PermissionPolicy = z.infer<typeof PermissionPolicySchema>;

export const AgentConfigSchema = z.object({
  id: NonEmptyString,
  label: NonEmptyString,
  tier: z.enum(["acp", "pi_rpc", "exec"]),
  argv: z.array(NonEmptyString).check(z.minLength(1)),
  env_allowlist: z.optional(z.array(NonEmptyString)),
  permission_policy: z.optional(PermissionPolicySchema),
  default_options: z.optional(z.record(z.string(), z.union([z.string(), z.boolean()]))),
  /** Optional session storage directory override for Pi RPC session list/resume. */
  session_dir: z.optional(NonEmptyString),
  /** Optional maximum stdout byte budget for text-only exec runs (default: 262144). */
  max_output_bytes: z.optional(z.number().check(z.int(), z.positive())),
  /** Optional grace period in ms between SIGINT and SIGKILL on exec stop (default: 2000). */
  stop_grace_ms: z.optional(z.number().check(z.int(), z.positive())),
});
export type AgentConfig = z.infer<typeof AgentConfigSchema>;

export const RootConfigSchema = z.object({
  id: NonEmptyString,
  label: NonEmptyString,
  path: NonEmptyString,
});
export type RootConfig = z.infer<typeof RootConfigSchema>;

export const DoorbellPolicySchema = z.object({
  on_approval: z.optional(z.boolean()),
  on_question: z.optional(z.boolean()),
  on_run_completed: z.optional(z.boolean()),
  on_run_failed: z.optional(z.boolean()),
});
export type DoorbellPolicy = z.infer<typeof DoorbellPolicySchema>;

export const PushConfigSchema = z.object({
  vapid_public_key: z.optional(NonEmptyString),
  vapid_private_key: z.optional(NonEmptyString),
  vapid_subject: z.optional(NonEmptyString),
});
export type PushConfig = z.infer<typeof PushConfigSchema>;

export const AttentionWebhookAuthSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("bearer"),
    token: NonEmptyString,
  }),
  z.object({
    type: z.literal("hmac"),
    secret: NonEmptyString,
  }),
]);

export const AttentionWebhookConfigSchema = z.object({
  url: NonEmptyString,
  auth: AttentionWebhookAuthSchema,
  timeout_ms: z.optional(z.number().check(z.positive())),
});
export type AttentionWebhookConfig = z.infer<typeof AttentionWebhookConfigSchema>;

export const BridgeConfigSchema = z.object({
  backend_id: z.optional(NonEmptyString),
  backend_name: z.optional(NonEmptyString),
  bind: z.optional(
    z.object({
      host: NonEmptyString,
      port: z.number().check(z.int(), z.gte(0), z.lte(65535)),
    }),
  ),
  public_origin: z.optional(NonEmptyString),
  allowed_origins: z.optional(z.array(NonEmptyString)),
  allowed_connect_origins: z.optional(z.array(NonEmptyString)),
  db_path: z.optional(NonEmptyString),
  web_dist_dir: z.optional(z.union([NonEmptyString, z.literal(false)])),
  idle_timeout_ms: z.optional(z.number().check(z.positive())),
  roots: z.array(RootConfigSchema).check(z.minLength(1)),
  agents: z.array(AgentConfigSchema).check(z.minLength(1)),
  doorbell: z.optional(DoorbellPolicySchema),
  push: z.optional(PushConfigSchema),
  attention_webhook: z.optional(AttentionWebhookConfigSchema),
});
export type BridgeConfig = z.infer<typeof BridgeConfigSchema>;

export class BridgeConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BridgeConfigError";
  }
}

export class RootConfinementError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RootConfinementError";
  }
}

/**
 * Inspect an operator-configured `argv` array for permission-bypass flags.
 * Returns the first offending flag, or `null` if none are present.
 */
export function findPermissionBypassArg(argv: readonly string[]): string | null {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined) {
      continue;
    }
    const lower = arg.toLowerCase();
    if (PERMISSION_BYPASS_FLAGS.has(lower)) {
      return arg;
    }
    for (const prefix of PERMISSION_BYPASS_PREFIXES) {
      if (lower.startsWith(prefix)) {
        return arg;
      }
    }
    if (
      (lower === "--permission-mode" ||
        lower === "--approval-mode" ||
        lower === "--approval-policy" ||
        lower === "--ask-for-approval") &&
      argv[i + 1] !== undefined
    ) {
      const next = argv[i + 1]?.toLowerCase() ?? "";
      if (next === "auto" || next === "never" || next.startsWith("bypass")) {
        return `${arg} ${argv[i + 1]}`;
      }
    }
  }
  return null;
}

/**
 * Validate raw bridge configuration JSON and enforce security invariants:
 * - unique agent IDs and root IDs
 * - no permission-bypass flags in `argv` unless `permission_policy.mode === "allow_bypass"`
 * - Pi RPC requires explicit `allow_unprompted_tools: true`
 * - `attention_webhook.url` must be `https://` (or loopback `http://127.0.0.1` / `http://localhost` for local testing)
 */
export function validateBridgeConfig(raw: unknown): BridgeConfig {
  const parsed = BridgeConfigSchema.safeParse(raw);
  if (!parsed.success) {
    throw new BridgeConfigError(`Invalid bridge configuration: ${parsed.error.message}`);
  }
  const config = parsed.data;

  const rootIds = new Set<string>();
  for (const root of config.roots) {
    if (rootIds.has(root.id)) {
      throw new BridgeConfigError(`Duplicate root id "${root.id}"`);
    }
    rootIds.add(root.id);
    if (!isAbsolute(root.path)) {
      throw new BridgeConfigError(`Root "${root.id}" path must be absolute: "${root.path}"`);
    }
    if (root.path.split(/[\\/]/).includes("..")) {
      throw new BridgeConfigError(
        `Root "${root.id}" path must not contain ".." traversal: "${root.path}"`,
      );
    }
  }

  const agentIds = new Set<string>();
  for (const agent of config.agents) {
    if (agentIds.has(agent.id)) {
      throw new BridgeConfigError(`Duplicate agent id "${agent.id}"`);
    }
    agentIds.add(agent.id);

    const policyMode = agent.permission_policy?.mode ?? "safe";
    const bypassFlag = findPermissionBypassArg(agent.argv);
    if (bypassFlag !== null && policyMode !== "allow_bypass") {
      throw new BridgeConfigError(
        `Agent "${agent.id}" argv contains permission-bypass flag "${bypassFlag}" without permission_policy.mode = "allow_bypass"`,
      );
    }
    if (agent.tier === "pi_rpc" && agent.permission_policy?.allow_unprompted_tools !== true) {
      throw new BridgeConfigError(
        `Agent "${agent.id}" uses pi_rpc tier which requires explicit permission_policy.allow_unprompted_tools = true`,
      );
    }
  }

  if (config.attention_webhook !== undefined) {
    let url: URL;
    try {
      url = new URL(config.attention_webhook.url);
    } catch {
      throw new BridgeConfigError(
        `Invalid attention_webhook.url: "${config.attention_webhook.url}"`,
      );
    }
    const isLoopbackHttp =
      url.protocol === "http:" &&
      (url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "::1");
    if (url.protocol !== "https:" && !isLoopbackHttp) {
      throw new BridgeConfigError(
        `attention_webhook.url must use https:// (got "${url.protocol}")`,
      );
    }
  }

  if (config.public_origin !== undefined) {
    try {
      const parsedOrigin = new URL(config.public_origin);
      if (parsedOrigin.protocol !== "http:" && parsedOrigin.protocol !== "https:") {
        throw new Error("invalid protocol");
      }
    } catch {
      throw new BridgeConfigError(`Invalid public_origin: "${config.public_origin}"`);
    }
  }

  return config;
}

export async function loadBridgeConfig(path: string): Promise<BridgeConfig> {
  const text = await readFile(path, "utf8");
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new BridgeConfigError(
      `Failed to parse bridge config JSON at "${path}": ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  return validateBridgeConfig(raw);
}

/**
 * Canonicalize all configured allowed workspace roots via `realpathSync`.
 * Rejects missing paths, non-directories, relative paths, and `..` segments fail-closed.
 */
export function resolveAllowedRoots(roots: readonly RootConfig[]): ResolvedRoot[] {
  const resolved: ResolvedRoot[] = [];
  for (const root of roots) {
    if (!isAbsolute(root.path)) {
      throw new RootConfinementError(`Root "${root.id}" must be an absolute path: "${root.path}"`);
    }
    if (root.path.split(/[\\/]/).includes("..")) {
      throw new RootConfinementError(
        `Root "${root.id}" must not contain ".." segments: "${root.path}"`,
      );
    }
    if (!existsSync(root.path)) {
      throw new RootConfinementError(`Root "${root.id}" does not exist: "${root.path}"`);
    }
    const realPath = realpathSync(root.path);
    const stat = statSync(realPath);
    if (!stat.isDirectory()) {
      throw new RootConfinementError(`Root "${root.id}" is not a directory: "${root.path}"`);
    }
    resolved.push({
      id: root.id,
      label: root.label,
      configuredPath: root.path,
      realPath,
    });
  }
  return resolved;
}

/**
 * Verify that `candidatePath` is an absolute path without `..` traversal whose canonical
 * `realpath` resides inside `root.realPath` (rejecting symlink escapes fail-closed).
 * Re-canonicalizes `root.configuredPath` as well so runtime symlink swaps are caught.
 */
export function assertPathWithinRoot(root: ResolvedRoot, candidatePath: string): string {
  if (!isAbsolute(candidatePath)) {
    throw new RootConfinementError(`Target path must be absolute: "${candidatePath}"`);
  }
  if (candidatePath.split(/[\\/]/).includes("..")) {
    throw new RootConfinementError(
      `Target path must not contain ".." traversal: "${candidatePath}"`,
    );
  }
  if (!existsSync(root.configuredPath)) {
    throw new RootConfinementError(`Allowed root "${root.id}" no longer exists`);
  }
  const currentRootReal = realpathSync(root.configuredPath);
  if (currentRootReal !== root.realPath) {
    throw new RootConfinementError(
      `Allowed root "${root.id}" canonical path changed unexpectedly (possible symlink swap)`,
    );
  }
  if (!existsSync(candidatePath)) {
    throw new RootConfinementError(`Target path does not exist: "${candidatePath}"`);
  }
  const realCandidate = realpathSync(candidatePath);
  const stat = statSync(realCandidate);
  if (!stat.isDirectory()) {
    throw new RootConfinementError(`Target path is not a directory: "${candidatePath}"`);
  }

  const rootPrefix = currentRootReal.endsWith(sep) ? currentRootReal : `${currentRootReal}${sep}`;
  if (realCandidate !== currentRootReal && !realCandidate.startsWith(rootPrefix)) {
    throw new RootConfinementError(
      `Path "${candidatePath}" resolves to "${realCandidate}", outside allowed root "${root.id}" ("${currentRootReal}")`,
    );
  }
  return realCandidate;
}

/**
 * Verify whether `candidatePath` falls within any configured allowed root.
 * Returns the matching `ResolvedRoot` and canonical path, or `null` if outside all roots.
 */
export function matchAllowedRoot(
  roots: readonly ResolvedRoot[],
  candidatePath: string,
): { root: ResolvedRoot; realPath: string } | null {
  for (const root of roots) {
    try {
      const realPath = assertPathWithinRoot(root, candidatePath);
      return { root, realPath };
    } catch {
      // Try next allowed root
    }
  }
  return null;
}

/**
 * Build a strictly allowlisted environment object for spawning a child agent process.
 * Never leaks ambient host secrets outside the operator-configured allowlist.
 */
export function buildChildEnv(
  allowlist: readonly string[] | undefined,
  sourceEnv: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const keys = allowlist ?? DEFAULT_ENV_ALLOWLIST;
  const env: Record<string, string> = {};
  for (const key of keys) {
    const value = sourceEnv[key];
    if (value !== undefined) {
      env[key] = value;
    }
  }
  return env;
}
