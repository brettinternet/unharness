import { afterAll, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  brokerRouteStatus,
  disableBrokerRoute,
  enableBrokerRoute,
  renderRouteYaml,
} from "./broker-route";
import { setupEnvironment } from "./worktree-env";

const rootDir = resolve(import.meta.dir, "..");
const fixture = realpathSync(mkdtempSync(join(tmpdir(), "unharness-worktree-test-")));
const primary = join(fixture, "primary checkout");
mkdirSync(primary);

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

git(primary, "init", "-b", "main");
git(primary, "config", "user.name", "Fixture");
git(primary, "config", "user.email", "fixture@example.invalid");
for (const file of ["Taskfile.dist.yaml", ".taskfiles", ".env.schema", "mise.toml"]) {
  cpSync(resolve(rootDir, file), join(primary, file), { recursive: true });
}
git(primary, "add", "Taskfile.dist.yaml", ".taskfiles", ".env.schema", "mise.toml");
git(primary, "-c", "core.hooksPath=/dev/null", "commit", "-m", "chore: fixture");

const left = join(fixture, "left");
const right = join(fixture, "right");
git(primary, "worktree", "add", "-b", "left", left);
git(primary, "worktree", "add", "-b", "right", right);

// Only this test-created directory under the canonical OS temp root is removed.
afterAll(() => rmSync(fixture, { recursive: true, force: true }));

test("setup preserves local overrides, generates distinct non-ephemeral identities, and is repeatable", () => {
  writeFileSync(join(primary, ".env.local"), "API_KEY=primary-only-fixture\n");
  setupEnvironment(primary);
  expect(readFileSync(join(primary, ".env.worktree.local"), "utf8")).toBe("");
  expect(readFileSync(join(primary, ".env.local"), "utf8")).toContain("primary-only-fixture");

  setupEnvironment(left);
  setupEnvironment(right);
  const generated = readFileSync(join(left, ".env.worktree.local"), "utf8");
  expect(generated).not.toBe(readFileSync(join(right, ".env.worktree.local"), "utf8"));
  expect(readFileSync(join(left, ".env.local"), "utf8")).toBe("");

  // Single DNS label matches wildcard *.local.<domain> certs, and ports avoid ephemeral ranges.
  const appHostMatch = generated.match(/^APP_HOST=(.+)$/m);
  const appPortMatch = generated.match(/^APP_PORT=(\d+)$/m);
  const apiPortMatch = generated.match(/^API_PORT=(\d+)$/m);
  expect(appHostMatch?.[1]).toMatch(/^app-[a-f0-9]{12}\.local\.example\.test$/);
  const appPort = Number(appPortMatch?.[1]);
  const apiPort = Number(apiPortMatch?.[1]);
  expect(appPort).toBeGreaterThanOrEqual(20000);
  expect(apiPort).toBe(appPort + 1);
  expect(apiPort).toBeLessThan(32000);

  writeFileSync(join(left, ".env.worktree.local"), `${generated}# retained edit\n`);
  setupEnvironment(left);
  expect(readFileSync(join(left, ".env.worktree.local"), "utf8")).toBe(
    `${generated}# retained edit\n`,
  );
});

test("Task/Varlock ignores inherited checkout routing and derives APP_URL and API_URL", () => {
  setupEnvironment(right);
  const output = execFileSync(
    "mise",
    [
      "exec",
      "task",
      "--",
      "task",
      "--silent",
      "--dir",
      right,
      "setup:env:run",
      "--",
      "bun",
      "-e",
      "console.log(JSON.stringify({envId:process.env.DEV_ENV_ID,appPort:process.env.APP_PORT,apiPort:process.env.API_PORT,appHost:process.env.APP_HOST,appUrl:process.env.APP_URL,apiUrl:process.env.API_URL}))",
    ],
    {
      env: {
        ...process.env,
        MISE_TRUSTED_CONFIG_PATHS: fixture,
        DEV_ENV_ID: "primary-do-not-touch",
        APP_PORT: "1",
        API_PORT: "2",
        APP_HOST: "primary.invalid",
        APP_URL: "http://127.0.0.1:9998",
        API_URL: "http://127.0.0.1:9999",
      },
      encoding: "utf8",
    },
  );
  const actual = JSON.parse(output.trim());
  const generated = readFileSync(join(right, ".env.worktree.local"), "utf8");
  expect(generated).toContain(`DEV_ENV_ID=${actual.envId}\n`);
  expect(generated).toContain(`APP_PORT=${actual.appPort}\n`);
  expect(generated).toContain(`API_PORT=${actual.apiPort}\n`);
  expect(actual.appHost).not.toBe("primary.invalid");
  expect(actual.appUrl).toBe(`http://127.0.0.1:${actual.appPort}`);
  expect(actual.apiUrl).toBe(`http://127.0.0.1:${actual.apiPort}`);
});

test("optional broker route writes atomically, cleans up only itself, and rejects unsafe IDs", () => {
  const brokerDir = join(fixture, "broker");
  mkdirSync(join(brokerDir, "config"), { recursive: true });
  const otherRoute = join(brokerDir, "config", "other-project.yaml");
  writeFileSync(otherRoute, "http: {}\n");

  expect(brokerRouteStatus(brokerDir, "unharness-abc123").routeActive).toBe(false);
  const routePath = enableBrokerRoute({
    brokerDir,
    envId: "unharness-abc123",
    appHost: "app-abc123.local.example.test",
    appPort: 24100,
  });
  expect(existsSync(routePath)).toBe(true);
  expect(readFileSync(routePath, "utf8")).toBe(
    renderRouteYaml({
      envId: "unharness-abc123",
      appHost: "app-abc123.local.example.test",
      appPort: 24100,
    }),
  );
  expect(brokerRouteStatus(brokerDir, "unharness-abc123").routeActive).toBe(true);
  expect(disableBrokerRoute(brokerDir, "unharness-abc123")).toBe(true);
  expect(existsSync(routePath)).toBe(false);
  expect(existsSync(otherRoute)).toBe(true);
  expect(disableBrokerRoute(brokerDir, "unharness-abc123")).toBe(false);
  expect(() =>
    enableBrokerRoute({
      brokerDir,
      envId: "../escape",
      appHost: "app.local.example.test",
      appPort: 4173,
    }),
  ).toThrow();
});

test("commit-msg hook enforces Conventional Commits and body spacing", () => {
  const hook = resolve(import.meta.dir, "check-commit-message");
  const check = (msg: string) => {
    const file = join(fixture, "commit-msg.txt");
    writeFileSync(file, msg);
    return spawnSync(hook, [file], { encoding: "utf8" }).status;
  };
  expect(check("feat(protocol): add USP v1 session schemas\n")).toBe(0);
  expect(check("fix!: reject query-string tokens on SSE\n\nDetails here.\n")).toBe(0);
  expect(check("Merge branch 'main' into feat/x\n")).toBe(0);
  expect(check('Revert "feat: add x"\n')).toBe(0);
  expect(check("bad commit message\n")).not.toBe(0);
  expect(check("feat: trailing period.\n")).not.toBe(0);
  expect(check("feat: missing blank line\nBody line\n")).not.toBe(0);
});
