import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  formatEventId,
  parseSseStream,
  type RawSseFrame,
  SessionSnapshotEventSchema,
} from "@unharness/protocol";
import { NAMED_SCENARIOS, type ScenarioName } from "./scenarios";
import { startReferenceServer } from "./server";

export interface GoldenFrameRecord {
  id?: string;
  event: string;
  data: unknown;
}

export interface CapturedScenarioGolden {
  jsonl: string;
  snapshotJson: string;
}

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
export const GOLDEN_DIR = resolve(THIS_DIR, "../../protocol/golden");

function isGoldenFixtureFile(name: string): boolean {
  return name.endsWith(".jsonl") || name.endsWith(".snapshot.json");
}

/**
 * Capture both the deterministic SSE replay stream (`Last-Event-ID: <epoch>:0` through
 * `replay.complete`) and the cold-start `session.snapshot` as of `last_seq` for a named
 * scenario's default session (`main`).
 */
export async function captureScenarioGolden(
  scenario: ScenarioName,
): Promise<CapturedScenarioGolden> {
  const handle = await startReferenceServer({
    hostname: "127.0.0.1",
    port: 0,
    dbPath: ":memory:",
    scenario,
    keepaliveIntervalMs: 60_000,
  });

  try {
    const minted = await handle.mintPairingCode({ scopes: ["read"] });
    const pairRes = await fetch(`${handle.url}/usp/v1/pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: minted.code,
        device_name: "Golden Stream Generator",
        credential: "bearer",
      }),
    });
    if (!pairRes.ok) {
      throw new Error(`Failed to pair for scenario "${scenario}": HTTP ${pairRes.status}`);
    }
    const { token } = (await pairRes.json()) as { token: string };

    const main = handle.hub.getSession("main");
    if (main === null) {
      throw new Error(`Scenario "${scenario}" did not seed default session "main"`);
    }

    // 1. Replay stream (`Last-Event-ID: <epoch>:0` -> `replay.complete`)
    const replayController = new AbortController();
    const streamRes = await fetch(`${handle.url}/usp/v1/sessions/main/events`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "text/event-stream",
        "Last-Event-ID": formatEventId(main.getEpoch(), 0),
      },
      signal: replayController.signal,
    });
    if (!streamRes.ok || streamRes.body === null) {
      throw new Error(
        `Failed to open session stream for scenario "${scenario}": HTTP ${streamRes.status}`,
      );
    }

    const lines: string[] = [];
    const onReplayFrame = (frame: RawSseFrame): void => {
      const record: GoldenFrameRecord = {
        ...(frame.id !== undefined ? { id: frame.id } : {}),
        event: frame.event,
        data: JSON.parse(frame.data) as unknown,
      };
      lines.push(JSON.stringify(record));
      if (frame.event === "replay.complete") {
        replayController.abort();
      }
    };

    try {
      await parseSseStream(streamRes.body, onReplayFrame, undefined, replayController.signal);
    } catch {
      // Expected abort immediately after replay.complete
    }

    // 2. Cold-start snapshot (no `Last-Event-ID` -> `session.snapshot` as of `last_seq`)
    const snapshotController = new AbortController();
    const snapshotRes = await fetch(`${handle.url}/usp/v1/sessions/main/events`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "text/event-stream",
      },
      signal: snapshotController.signal,
    });
    if (!snapshotRes.ok || snapshotRes.body === null) {
      throw new Error(
        `Failed to open cold snapshot stream for scenario "${scenario}": HTTP ${snapshotRes.status}`,
      );
    }

    let rawSnapshot: unknown;
    const onSnapshotFrame = (frame: RawSseFrame): void => {
      if (frame.event === "session.snapshot") {
        rawSnapshot = JSON.parse(frame.data) as unknown;
      }
      if (frame.event === "replay.complete") {
        snapshotController.abort();
      }
    };

    try {
      await parseSseStream(snapshotRes.body, onSnapshotFrame, undefined, snapshotController.signal);
    } catch {
      // Expected abort immediately after replay.complete
    }

    if (rawSnapshot === undefined) {
      throw new Error(`Scenario "${scenario}" cold stream did not emit session.snapshot`);
    }

    const validated = SessionSnapshotEventSchema.safeParse(rawSnapshot);
    if (!validated.success) {
      throw new Error(
        `Scenario "${scenario}" emitted invalid session.snapshot: ${validated.error.message}`,
      );
    }

    return {
      jsonl: `${lines.join("\n")}\n`,
      snapshotJson: `${JSON.stringify(validated.data, null, 2)}\n`,
    };
  } finally {
    handle.stop();
  }
}

/**
 * Capture the deterministic SSE replay stream (`Last-Event-ID: <epoch>:0` through `replay.complete`)
 * for a named scenario's default session (`main`) as JSONL lines.
 */
export async function captureScenarioGoldenJsonl(scenario: ScenarioName): Promise<string> {
  const captured = await captureScenarioGolden(scenario);
  return captured.jsonl;
}

export async function generateAllGoldenStreams(): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const scenario of NAMED_SCENARIOS) {
    const captured = await captureScenarioGolden(scenario);
    files.set(`${scenario}.jsonl`, captured.jsonl);
    files.set(`${scenario}.snapshot.json`, captured.snapshotJson);
  }
  return files;
}

export async function writeGoldenStreams(targetDir = GOLDEN_DIR): Promise<void> {
  await mkdir(targetDir, { recursive: true });
  const files = await generateAllGoldenStreams();
  for (const [name, content] of files) {
    await writeFile(join(targetDir, name), content, "utf8");
  }
}

export async function checkGoldenStreams(
  targetDir = GOLDEN_DIR,
): Promise<{ ok: boolean; mismatches: string[] }> {
  const expected = await generateAllGoldenStreams();
  const mismatches: string[] = [];

  let existingNames: string[] = [];
  try {
    existingNames = (await readdir(targetDir)).filter(isGoldenFixtureFile);
  } catch {
    return {
      ok: false,
      mismatches: [`Golden directory missing: ${targetDir}`],
    };
  }

  for (const [name, content] of expected) {
    const filePath = join(targetDir, name);
    try {
      const actual = await readFile(filePath, "utf8");
      if (actual !== content) {
        mismatches.push(`Modified: ${name}`);
      }
    } catch {
      mismatches.push(`Missing: ${name}`);
    }
  }

  for (const name of existingNames) {
    if (!expected.has(name)) {
      mismatches.push(`Unexpected: ${name}`);
    }
  }

  return { ok: mismatches.length === 0, mismatches };
}

if (import.meta.main) {
  const isCheck = process.argv.includes("--check");
  if (isCheck) {
    const result = await checkGoldenStreams();
    if (!result.ok) {
      console.error("Golden fixture drift detected:");
      for (const item of result.mismatches) {
        console.error(`  - ${item}`);
      }
      process.exit(1);
    }
    console.log(
      `Golden fixtures up to date (${NAMED_SCENARIOS.length} scenarios: .jsonl + .snapshot.json).`,
    );
  } else {
    await writeGoldenStreams();
    console.log(
      `Generated ${NAMED_SCENARIOS.length} golden JSONL streams and expected snapshots in ${GOLDEN_DIR}.`,
    );
  }
}
