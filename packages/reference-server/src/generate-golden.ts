import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { formatEventId, parseSseStream, type RawSseFrame } from "@unharness/protocol";
import { NAMED_SCENARIOS, type ScenarioName } from "./scenarios";
import { startReferenceServer } from "./server";

export interface GoldenFrameRecord {
  id?: string;
  event: string;
  data: unknown;
}

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
export const GOLDEN_DIR = resolve(THIS_DIR, "../../protocol/golden");

/**
 * Capture the deterministic SSE replay stream (`Last-Event-ID: <epoch>:0` through `replay.complete`)
 * for a named scenario's default session (`main`) as JSONL lines.
 */
export async function captureScenarioGoldenJsonl(scenario: ScenarioName): Promise<string> {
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

    const controller = new AbortController();
    const streamRes = await fetch(`${handle.url}/usp/v1/sessions/main/events`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "text/event-stream",
        "Last-Event-ID": formatEventId(main.getEpoch(), 0),
      },
      signal: controller.signal,
    });
    if (!streamRes.ok || streamRes.body === null) {
      throw new Error(
        `Failed to open session stream for scenario "${scenario}": HTTP ${streamRes.status}`,
      );
    }

    const lines: string[] = [];
    const onFrame = (frame: RawSseFrame): void => {
      const record: GoldenFrameRecord = {
        ...(frame.id !== undefined ? { id: frame.id } : {}),
        event: frame.event,
        data: JSON.parse(frame.data) as unknown,
      };
      lines.push(JSON.stringify(record));
      if (frame.event === "replay.complete") {
        controller.abort();
      }
    };

    try {
      await parseSseStream(streamRes.body, onFrame, undefined, controller.signal);
    } catch {
      // Expected abort immediately after replay.complete
    }

    return `${lines.join("\n")}\n`;
  } finally {
    handle.stop();
  }
}

export async function generateAllGoldenStreams(): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const scenario of NAMED_SCENARIOS) {
    const content = await captureScenarioGoldenJsonl(scenario);
    files.set(`${scenario}.jsonl`, content);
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
    existingNames = (await readdir(targetDir)).filter((name) => name.endsWith(".jsonl"));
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
      console.error("Golden JSONL stream drift detected:");
      for (const item of result.mismatches) {
        console.error(`  - ${item}`);
      }
      process.exit(1);
    }
    console.log(`Golden JSONL streams up to date (${NAMED_SCENARIOS.length} scenarios).`);
  } else {
    await writeGoldenStreams();
    console.log(`Generated ${NAMED_SCENARIOS.length} golden JSONL streams in ${GOLDEN_DIR}.`);
  }
}
