import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { generateUuidV7, type RunUsage } from "@unharness/protocol";
import type { BridgeServerHandle } from "../server";

export const FAKE_AGENT_SCRIPT = resolve(import.meta.dirname, "../acp/fake-agent.ts");
export const FAKE_PI_PEER_SCRIPT = resolve(import.meta.dirname, "../pi/fake-peer.ts");

export function makeTempDir(prefix = "unh-bridge-test-"): {
  dir: string;
  cleanup: () => void;
} {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return {
    dir,
    cleanup: () => {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export function fakeAgentArgv(extraFlags: readonly string[] = []): string[] {
  return [process.execPath, "run", FAKE_AGENT_SCRIPT, ...extraFlags];
}

export function fakePiPeerArgv(extraFlags: readonly string[] = []): string[] {
  return [process.execPath, "run", FAKE_PI_PEER_SCRIPT, ...extraFlags];
}

export async function pairBearer(
  handle: BridgeServerHandle,
  scopes: ("read" | "send" | "approve" | "admin")[] = ["read", "send", "approve"],
): Promise<string> {
  const minted = await handle.mintPairingCode({ scopes });
  const res = await fetch(`${handle.url}/usp/v1/pair`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      code: minted.code,
      device_name: "bridge-test",
      credential: "bearer",
    }),
  });
  if (!res.ok) {
    throw new Error(`Failed to pair: HTTP ${res.status}`);
  }
  const data = (await res.json()) as { token: string };
  return data.token;
}

export async function createBridgeSession(
  handle: BridgeServerHandle,
  token: string,
  opts: {
    agent_id?: string;
    context_id?: string;
    title?: string;
    initial_message?: string;
  } = {},
): Promise<string> {
  const res = await fetch(`${handle.url}/usp/v1/sessions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      idempotency_key: generateUuidV7(),
      ...opts,
    }),
  });
  if (!res.ok) {
    throw new Error(`Failed to create session: HTTP ${res.status} ${await res.text()}`);
  }
  const data = (await res.json()) as { session: { id: string } };
  return data.session.id;
}

export async function sendPrompt(
  handle: BridgeServerHandle,
  token: string,
  sessionId: string,
  text: string,
  extra: Record<string, unknown> = {},
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(
    `${handle.url}/usp/v1/sessions/${encodeURIComponent(sessionId)}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        idempotency_key: generateUuidV7(),
        text,
        ...extra,
      }),
    },
  );
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

export async function waitUntil(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 5000,
  intervalMs = 20,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) {
      return;
    }
    await Bun.sleep(intervalMs);
  }
  throw new Error(`waitUntil timed out after ${timeoutMs}ms`);
}

/**
 * Wait until no session has an active run or queued follow-up, then finish one run per usage
 * record, persisting each durable event through the store exactly as the bridge's
 * `appendDurable` does, so the usage rollup sees them.
 */
export async function emitUsageRuns(
  handle: BridgeServerHandle,
  sessionId: string,
  usages: RunUsage[],
): Promise<void> {
  const session = handle.hub.getSession(sessionId);
  if (session === null) throw new Error(`Unknown session ${sessionId}`);
  await waitUntil(() =>
    handle.hub
      .listSessions()
      .every(
        (s) =>
          (handle.hub.getSession(s.id)?.getActiveRuns().length ?? 0) === 0 &&
          handle.store.listQueuedFollowUps(s.id).length === 0,
      ),
  );
  for (const [i, usage] of usages.entries()) {
    const runId = `run_usage_${Date.now()}_${i}`;
    for (const appended of [
      session.appendDurable("run.started", { run_id: runId, trigger: "user" }),
      session.appendDurable("run.finished", { run_id: runId, status: "completed", usage }),
    ]) {
      handle.store.appendEvent(
        sessionId,
        appended.data.seq,
        appended.event,
        appended.data.ts,
        appended.data,
      );
    }
  }
}
