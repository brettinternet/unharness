import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";

type SchemaDefaults = {
  projectName: string;
  localDomain: string;
};

function sanitizeLabel(value: string, fallback: string): string {
  const cleaned = value
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || fallback;
}

export function readSchemaDefaults(root: string): SchemaDefaults {
  const defaults: SchemaDefaults = {
    projectName: "unharness",
    localDomain: "local.example.test",
  };
  const schemaPath = join(root, ".env.schema");
  if (!existsSync(schemaPath)) return defaults;

  for (const rawLine of readFileSync(schemaPath, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const value = line
      .slice(eq + 1)
      .trim()
      .replace(/^["']|["']$/g, "");
    if (!value) continue;
    if (key === "DEV_ENV_ID") {
      defaults.projectName = sanitizeLabel(value.replace(/-main$/, ""), "unharness");
    }
    if (key === "LOCAL_DOMAIN") defaults.localDomain = value;
  }
  return defaults;
}

export function worktreeEnvironment(root: string): string {
  const { projectName, localDomain } = readSchemaDefaults(root);
  const hash = createHash("sha256").update(root).digest();
  const shortHash = hash.toString("hex").slice(0, 12);
  const identity = `${projectName}-${shortHash}`;
  // Deterministic non-ephemeral port block in 20000..31999 (avoids Linux 32768+ and macOS 49152+).
  // Startup must still fail if another process owns a port.
  const port = 20000 + (hash.readUInt32BE(0) % 6000) * 2;
  return [
    "# Generated local worktree identity. Edit ports here if a collision occurs.",
    `DEV_ENV_ID=${identity}`,
    `APP_HOST=app-${shortHash}.${localDomain}`,
    `APP_PORT=${port}`,
    `API_PORT=${port + 1}`,
    "",
  ].join("\n");
}

function writePrivateIfMissing(path: string, content: string): void {
  try {
    writeFileSync(path, content, { flag: "wx", mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
}

export function setupEnvironment(root: string): void {
  const resolvedRoot = realpathSync(root);
  const [gitDir, commonDir] = execFileSync(
    "git",
    ["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"],
    { cwd: resolvedRoot, encoding: "utf8" },
  )
    .trim()
    .split("\n");
  if (!gitDir || !commonDir) throw new Error("Failed to resolve Git directories");
  const isPrimary = realpathSync(gitDir) === realpathSync(commonDir);
  writePrivateIfMissing(join(resolvedRoot, ".env.local"), "");
  writePrivateIfMissing(
    join(resolvedRoot, ".env.worktree.local"),
    isPrimary ? "" : worktreeEnvironment(resolvedRoot),
  );
}

if (import.meta.main) setupEnvironment(process.cwd());
