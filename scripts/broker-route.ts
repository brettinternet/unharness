import { existsSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const SAFE_ENV_ID = /^[a-z0-9][a-z0-9-]{0,62}$/;
const SAFE_HOST = /^[a-z0-9][a-z0-9.-]{0,252}$/i;

export type BrokerRouteOptions = {
  brokerDir: string;
  envId: string;
  appHost: string;
  appPort: number;
};

export function renderRouteYaml({
  envId,
  appHost,
  appPort,
}: Omit<BrokerRouteOptions, "brokerDir">): string {
  if (!SAFE_ENV_ID.test(envId)) {
    throw new Error(`Invalid DEV_ENV_ID "${envId}" (expected lowercase DNS label)`);
  }
  if (!SAFE_HOST.test(appHost)) {
    throw new Error(`Invalid APP_HOST "${appHost}"`);
  }
  if (!Number.isInteger(appPort) || appPort < 1 || appPort > 65535) {
    throw new Error(`Invalid APP_PORT "${appPort}"`);
  }
  const routeName = `${envId}-app`;
  return [
    `# Managed by ${envId}. Remove with: task broker:disable`,
    "http:",
    "  routers:",
    `    ${routeName}:`,
    `      rule: Host(\`${appHost}\`)`,
    "      entryPoints: [websecure]",
    `      service: ${routeName}`,
    "      tls: {}",
    "  services:",
    `    ${routeName}:`,
    "      loadBalancer:",
    "        passHostHeader: true",
    "        servers:",
    `          - url: http://host.docker.internal:${appPort}`,
    "",
  ].join("\n");
}

function resolveRoutePath(
  brokerDir: string,
  envId: string,
): { configDir: string; routePath: string } | null {
  if (!SAFE_ENV_ID.test(envId)) {
    throw new Error(`Invalid DEV_ENV_ID "${envId}" (expected lowercase DNS label)`);
  }
  const configDir = resolve(brokerDir, "config");
  if (!existsSync(configDir)) return null;
  const realConfigDir = realpathSync(configDir);
  const routePath = join(realConfigDir, `${envId}.yaml`);
  if (dirname(routePath) !== realConfigDir) {
    throw new Error("Refusing route path outside broker config directory");
  }
  return { configDir: realConfigDir, routePath };
}

export function enableBrokerRoute(options: BrokerRouteOptions): string {
  const target = resolveRoutePath(options.brokerDir, options.envId);
  if (!target) {
    throw new Error(
      `Local broker config directory not found at ${resolve(options.brokerDir, "config")}. ` +
        "Set LOCAL_BROKER_DIR in .env.local or use the direct APP_URL without the broker.",
    );
  }
  const yaml = renderRouteYaml(options);
  const tempPath = join(target.configDir, `.${options.envId}.${process.pid}.tmp`);
  writeFileSync(tempPath, yaml, { mode: 0o644 });
  renameSync(tempPath, target.routePath);
  return target.routePath;
}

export function disableBrokerRoute(brokerDir: string, envId: string): boolean {
  const target = resolveRoutePath(brokerDir, envId);
  if (!target || !existsSync(target.routePath)) return false;
  unlinkSync(target.routePath);
  return true;
}

export function brokerRouteStatus(
  brokerDir: string,
  envId: string,
): {
  brokerPresent: boolean;
  routeActive: boolean;
  routePath: string | null;
} {
  const target = resolveRoutePath(brokerDir, envId);
  if (!target) return { brokerPresent: false, routeActive: false, routePath: null };
  return {
    brokerPresent: true,
    routeActive: existsSync(target.routePath),
    routePath: target.routePath,
  };
}

if (import.meta.main) {
  const action = process.argv[2] ?? "status";
  const jsonOutput = process.argv.includes("--json");
  const brokerDir = process.env.LOCAL_BROKER_DIR || "../local";
  const envId = process.env.DEV_ENV_ID || "";
  const appHost = process.env.APP_HOST || "";
  const bindHost = process.env.APP_BIND_HOST || "127.0.0.1";
  const appPort = Number(process.env.APP_PORT || "");

  if (action === "enable") {
    const routePath = enableBrokerRoute({ brokerDir, envId, appHost, appPort });
    console.log(
      `Enabled broker route: https://${appHost} -> http://host.docker.internal:${appPort}`,
    );
    console.log(`Route file: ${routePath}`);
  } else if (action === "disable") {
    const removed = disableBrokerRoute(brokerDir, envId);
    if (removed) console.log(`Disabled broker route for ${envId}`);
  } else if (action === "status") {
    const status = brokerRouteStatus(brokerDir, envId);
    const payload = {
      envId,
      directUrl: `http://${bindHost}:${appPort}`,
      brokerUrl: `https://${appHost}`,
      ...status,
    };
    if (jsonOutput) {
      console.log(JSON.stringify(payload, null, 2));
    } else {
      console.log(`Direct URL: ${payload.directUrl}`);
      console.log(
        `Broker URL: ${payload.brokerUrl} (${status.routeActive ? "active" : status.brokerPresent ? "inactive" : "broker not found"})`,
      );
    }
  } else {
    console.error("Usage: bun scripts/broker-route.ts <enable|disable|status> [--json]");
    process.exit(2);
  }
}
