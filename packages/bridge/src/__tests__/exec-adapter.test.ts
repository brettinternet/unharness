import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { generateUuidV7 } from "@unharness/protocol";
import { startBridgeServer } from "../server";
import {
  createBridgeSession,
  makeTempDir,
  pairBearer,
  sendPrompt,
  waitUntil,
} from "./test-helpers";

/** Write a small Bun script inside a temp dir to act as an operator-configured exec CLI. */
function writeExecScript(dir: string, filename: string, source: string): string[] {
  const scriptPath = join(dir, filename);
  writeFileSync(scriptPath, source, "utf8");
  return [process.execPath, "run", scriptPath];
}

describe("Text-only exec adapter (docs/protocol.md §10.4, docs/security.md §8)", () => {
  test("passes prompt strictly on stdin (resists argv and shell injection), strips ANSI, maps exit status, and queues follow-ups", async () => {
    const tmp = makeTempDir("unh-exec-root-");
    const scripts = makeTempDir("unh-exec-scripts-");
    const argv = writeExecScript(
      scripts.dir,
      "echo-stdin.ts",
      `
const extraArgs = process.argv.slice(2);
const stdinText = await new Response(Bun.stdin.stream()).text();
if (stdinText.includes("FAIL_NOW")) {
  process.stderr.write("\\x1B[31mboom stderr\\x1B[0m\\n");
  process.exit(42);
}
if (stdinText.includes("SLOW_EXEC")) {
  await Bun.sleep(150);
}
process.stdout.write("\\x1B[32mARGS=" + JSON.stringify(extraArgs) + "\\x1B[0m\\n");
process.stdout.write("STDIN=" + stdinText);
`,
    );

    const handle = await startBridgeServer({
      config: {
        backend_id: "bridge-exec-test",
        backend_name: "Bridge Exec Test",
        db_path: ":memory:",
        web_dist_dir: false,
        roots: [{ id: "repo", label: "acme/repo", path: tmp.dir }],
        agents: [
          {
            id: "echo-cli",
            label: "Echo CLI",
            tier: "exec",
            argv: [...argv, "--fixed-flag"],
          },
        ],
      },
      keepaliveIntervalMs: 60_000,
    });

    try {
      const token = await pairBearer(handle, ["read", "send"]);
      const sessionId = await createBridgeSession(handle, token, {
        agent_id: "echo-cli",
        context_id: "repo",
        title: "Exec Security Test",
      });
      const log = handle.hub.getSession(sessionId);

      // Verify capabilities: no approvals, no steer, no options, no plans, follow_up via bridge queue
      expect(log?.getCapabilities()?.approvals).toBe(false);
      expect(log?.getCapabilities()?.steer).toBe(false);
      expect(log?.getCapabilities()?.follow_up).toBe(true);
      expect(log?.getCapabilities()?.questions).toBe(false);
      expect(log?.getCapabilities()?.session_options).toBe(false);
      expect(log?.getCapabilities()?.plans).toBe(false);

      // Steer must be rejected with 501 capability_unsupported
      const steerRes = await sendPrompt(handle, token, sessionId, "try steer", { mode: "steer" });
      expect(steerRes.status).toBe(501);

      // 1. Argument & shell injection payload must arrive verbatim on stdin, never in argv or a shell
      const injectionPayload = `--injected -e 'process.exit(9)'; $(whoami) \`id\` | cat /etc/passwd && echo pwned`;
      const res1 = await sendPrompt(handle, token, sessionId, injectionPayload);
      expect(res1.status).toBe(202);
      expect(res1.body.disposition).toBe("started");

      await waitUntil(() =>
        (log?.getHistory({ limit: 200 }).events ?? []).some((e) => e.event === "run.finished"),
      );

      const events1 = log?.getHistory({ limit: 200 }).events ?? [];
      const reply1 = events1.find(
        (e) => e.event === "message.created" && (e.data as { role?: string }).role === "assistant",
      );
      const reply1Text =
        ((reply1?.data ?? {}) as { parts?: Array<{ type: string; text?: string }> }).parts?.[0]
          ?.text ?? "";
      // ANSI color codes stripped
      expect(reply1Text).not.toContain("\x1B");
      // Only operator-configured --fixed-flag in argv
      expect(reply1Text).toContain('ARGS=["--fixed-flag"]');
      // Injection payload passed verbatim on stdin without shell execution
      expect(reply1Text).toContain(`STDIN=${injectionPayload}`);

      // 2. Non-zero exit code maps to run.finished (status: "failed") with ANSI-stripped stderr
      const finishedBeforeFail = events1.filter((e) => e.event === "run.finished").length;
      await sendPrompt(handle, token, sessionId, "FAIL_NOW");
      await waitUntil(
        () =>
          (log?.getHistory({ limit: 200 }).events ?? []).filter((e) => e.event === "run.finished")
            .length > finishedBeforeFail,
      );
      const failedRun = (log?.getHistory({ limit: 200 }).events ?? [])
        .filter((e) => e.event === "run.finished")
        .at(-1);
      const failedData = (failedRun?.data ?? {}) as { status?: string; error?: string };
      expect(failedData.status).toBe("failed");
      expect(failedData.error).toContain("42");
      expect(failedData.error).toContain("boom stderr");
      expect(failedData.error).not.toContain("\x1B");

      // 3. Bridge-side follow-up queue dispatches second prompt after first exits
      const finishedBeforeQueue = (log?.getHistory({ limit: 200 }).events ?? []).filter(
        (e) => e.event === "run.finished",
      ).length;
      await sendPrompt(handle, token, sessionId, "SLOW_EXEC first");
      await waitUntil(() => (log?.getActiveRuns().length ?? 0) > 0);
      const queuedRes = await sendPrompt(handle, token, sessionId, "second queued");
      expect(queuedRes.status).toBe(202);
      expect(queuedRes.body.disposition).toBe("queued");

      await waitUntil(
        () =>
          (log?.getHistory({ limit: 200 }).events ?? []).filter((e) => e.event === "run.finished")
            .length >=
          finishedBeforeQueue + 2,
      );
      expect(
        (log?.getHistory({ limit: 200 }).events ?? []).some(
          (e) =>
            e.event === "message.created" &&
            (e.data as { role?: string }).role === "assistant" &&
            JSON.stringify(e.data).includes("STDIN=second queued"),
        ),
      ).toBe(true);
    } finally {
      await handle.stop();
      tmp.cleanup();
      scripts.cleanup();
    }
  });

  test("enforces stdout byte bound with truncation notice without stalling child", async () => {
    const tmp = makeTempDir("unh-exec-bound-root-");
    const scripts = makeTempDir("unh-exec-bound-scripts-");
    const argv = writeExecScript(
      scripts.dir,
      "flood.ts",
      `
await new Response(Bun.stdin.stream()).text();
const chunk = "A".repeat(1024);
for (let i = 0; i < 64; i += 1) {
  process.stdout.write(chunk);
}
`,
    );

    const handle = await startBridgeServer({
      config: {
        backend_id: "bridge-exec-bound",
        backend_name: "Bridge Exec Bound",
        db_path: ":memory:",
        web_dist_dir: false,
        roots: [{ id: "repo", label: "acme/repo", path: tmp.dir }],
        agents: [
          {
            id: "flood-cli",
            label: "Flood CLI",
            tier: "exec",
            argv,
            max_output_bytes: 200,
          },
        ],
      },
      keepaliveIntervalMs: 60_000,
    });

    try {
      const token = await pairBearer(handle, ["read", "send"]);
      const sessionId = await createBridgeSession(handle, token, {
        agent_id: "flood-cli",
        context_id: "repo",
      });
      const log = handle.hub.getSession(sessionId);

      await sendPrompt(handle, token, sessionId, "flood");
      await waitUntil(() =>
        (log?.getHistory({ limit: 200 }).events ?? []).some((e) => e.event === "run.finished"),
      );

      const reply = (log?.getHistory({ limit: 200 }).events ?? []).find(
        (e) => e.event === "message.created" && (e.data as { role?: string }).role === "assistant",
      );
      const text =
        ((reply?.data ?? {}) as { parts?: Array<{ type: string; text?: string }> }).parts?.[0]
          ?.text ?? "";
      expect(text).toContain("[output truncated at 200 bytes]");
      expect(text.startsWith("A".repeat(200))).toBe(true);
      expect(text.length).toBeLessThan(300);
    } finally {
      await handle.stop();
      tmp.cleanup();
      scripts.cleanup();
    }
  });

  test("escalates stop from SIGINT to SIGKILL when child ignores SIGINT", async () => {
    const tmp = makeTempDir("unh-exec-kill-root-");
    const scripts = makeTempDir("unh-exec-kill-scripts-");
    const argv = writeExecScript(
      scripts.dir,
      "ignore-sigint.ts",
      `
process.on("SIGINT", () => {
  process.stdout.write("IGNORED_SIGINT\\n");
});
await new Response(Bun.stdin.stream()).text();
process.stdout.write("READY\\n");
await Bun.sleep(30_000);
`,
    );

    const handle = await startBridgeServer({
      config: {
        backend_id: "bridge-exec-kill",
        backend_name: "Bridge Exec Kill",
        db_path: ":memory:",
        web_dist_dir: false,
        roots: [{ id: "repo", label: "acme/repo", path: tmp.dir }],
        agents: [
          {
            id: "stubborn-cli",
            label: "Stubborn CLI",
            tier: "exec",
            argv,
            stop_grace_ms: 150,
          },
        ],
      },
      keepaliveIntervalMs: 60_000,
    });

    try {
      const token = await pairBearer(handle, ["read", "send"]);
      const sessionId = await createBridgeSession(handle, token, {
        agent_id: "stubborn-cli",
        context_id: "repo",
      });
      const log = handle.hub.getSession(sessionId);

      await sendPrompt(handle, token, sessionId, "hang");
      await waitUntil(() => (log?.getActiveRuns().length ?? 0) > 0);
      await Bun.sleep(100);

      const stopRes = await fetch(`${handle.url}/usp/v1/sessions/${sessionId}/stop`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ idempotency_key: generateUuidV7() }),
      });
      expect(stopRes.status).toBe(200);

      await waitUntil(
        () =>
          (log?.getHistory({ limit: 200 }).events ?? []).some(
            (e) =>
              e.event === "run.finished" && (e.data as { status?: string }).status === "stopped",
          ),
        3000,
      );
    } finally {
      await handle.stop();
      tmp.cleanup();
      scripts.cleanup();
    }
  });
});
