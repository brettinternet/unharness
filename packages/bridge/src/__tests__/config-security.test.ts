import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { computeActionHash, generateUuidV7 } from "@unharness/protocol";
import {
  assertPathWithinRoot,
  BridgeConfigError,
  buildChildEnv,
  RootConfinementError,
  resolveAllowedRoots,
  validateBridgeConfig,
} from "../config";
import { startBridgeServer } from "../server";
import {
  createBridgeSession,
  fakeAgentArgv,
  makeTempDir,
  pairBearer,
  sendPrompt,
  waitUntil,
} from "./test-helpers";

describe("Bridge security invariants (docs/security.md §8)", () => {
  test("root confinement rejects relative paths, .. traversal, and symlink escapes fail-closed", () => {
    const tmp = makeTempDir();
    try {
      const allowedDir = join(tmp.dir, "allowed");
      const nestedDir = join(allowedDir, "sub");
      const outsideDir = join(tmp.dir, "outside");
      mkdirSync(nestedDir, { recursive: true });
      mkdirSync(outsideDir, { recursive: true });

      const escapeLink = join(allowedDir, "escape-link");
      symlinkSync(outsideDir, escapeLink);

      // Reject relative path and .. in config
      expect(() =>
        resolveAllowedRoots([{ id: "rel", label: "Rel", path: "relative/path" }]),
      ).toThrow(RootConfinementError);
      expect(() =>
        resolveAllowedRoots([{ id: "trav", label: "Trav", path: `${allowedDir}/../outside` }]),
      ).toThrow(RootConfinementError);

      const [root] = resolveAllowedRoots([{ id: "app", label: "App", path: allowedDir }]);
      expect(root).toBeDefined();
      if (root === undefined) return;

      // Subdirectory inside root succeeds
      expect(assertPathWithinRoot(root, nestedDir)).toContain("sub");

      // Symlink inside allowed root pointing outside is rejected fail-closed
      expect(() => assertPathWithinRoot(root, escapeLink)).toThrow(RootConfinementError);
      // Outside directory rejected
      expect(() => assertPathWithinRoot(root, outsideDir)).toThrow(RootConfinementError);
      // Relative path rejected
      expect(() => assertPathWithinRoot(root, "sub")).toThrow(RootConfinementError);
      // Traversal rejected
      expect(() => assertPathWithinRoot(root, `${allowedDir}/../outside`)).toThrow(
        RootConfinementError,
      );
    } finally {
      tmp.cleanup();
    }
  });

  test("config rejects permission-bypass flags in argv unless permission_policy.mode = allow_bypass", () => {
    const base = {
      roots: [{ id: "app", label: "App", path: "/tmp" }],
      agents: [
        {
          id: "claude",
          label: "Claude",
          tier: "acp" as const,
          argv: ["claude-acp", "--dangerously-skip-permissions"],
        },
      ],
    };
    expect(() => validateBridgeConfig(base)).toThrow(BridgeConfigError);

    expect(() =>
      validateBridgeConfig({
        ...base,
        agents: [
          {
            id: "codex",
            label: "Codex",
            tier: "acp",
            argv: ["codex-acp", "--yolo"],
          },
        ],
      }),
    ).toThrow(BridgeConfigError);

    // Explicit allow_bypass opt-in succeeds
    const allowed = validateBridgeConfig({
      ...base,
      agents: [
        {
          id: "claude",
          label: "Claude",
          tier: "acp",
          argv: ["claude-acp", "--dangerously-skip-permissions"],
          permission_policy: { mode: "allow_bypass" },
        },
      ],
    });
    expect(allowed.agents[0]?.permission_policy?.mode).toBe("allow_bypass");

    // Pi RPC requires explicit allow_unprompted_tools: true
    expect(() =>
      validateBridgeConfig({
        ...base,
        agents: [
          {
            id: "pi",
            label: "Pi",
            tier: "pi_rpc",
            argv: ["pi", "--mode", "rpc"],
          },
        ],
      }),
    ).toThrow(BridgeConfigError);
  });

  test("environment allowlist strips ambient secrets from child processes", () => {
    const env = buildChildEnv(["PATH", "HOME"], {
      PATH: "/usr/bin",
      HOME: "/home/acme",
      AWS_SECRET_ACCESS_KEY: "super-secret",
      GITHUB_TOKEN: "ghp_secret",
    });
    expect(env).toEqual({ PATH: "/usr/bin", HOME: "/home/acme" });
    expect(env.AWS_SECRET_ACCESS_KEY).toBeUndefined();
    expect(env.GITHUB_TOKEN).toBeUndefined();
  });

  test("enforces safe permission mode at session start when agent defaults to auto, blocks dynamic bypass, hashes raw tool input, and exposes zero fs/terminal surface", async () => {
    const tmp = makeTempDir();
    const stateFile = join(tmp.dir, "fake-state.json");
    const handle = await startBridgeServer({
      config: {
        db_path: ":memory:",
        web_dist_dir: false,
        roots: [{ id: "work", label: "Work", path: tmp.dir }],
        agents: [
          {
            id: "fake-auto",
            label: "Fake Auto",
            tier: "acp",
            argv: fakeAgentArgv([
              "--version",
              "2",
              "--default-mode",
              "auto",
              "--state-file",
              stateFile,
            ]),
            permission_policy: { mode: "safe" },
          },
        ],
      },
    });

    try {
      const token = await pairBearer(handle, ["read", "send", "approve"]);

      // No terminal or file-browsing routes exist
      for (const forbiddenRoute of [
        "/usp/v1/fs/read",
        "/usp/v1/terminal/open",
        "/usp/v1/shell",
        "/fs/read",
        "/terminal",
      ]) {
        const res = await fetch(`${handle.url}${forbiddenRoute}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        expect(res.status).toBe(404);
      }

      // Create session: agent defaulted to "auto", bridge must immediately switch it to "default"
      const sessionId = await createBridgeSession(handle, token, {
        agent_id: "fake-auto",
        context_id: "work",
      });
      const optsRes = await fetch(`${handle.url}/usp/v1/sessions/${sessionId}/options`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(optsRes.status).toBe(200);
      const optsData = (await optsRes.json()) as {
        options: Array<{ id: string; value: string | boolean }>;
      };
      const modeOpt = optsData.options.find((o) => o.id === "mode");
      expect(modeOpt?.value).toBe("default");

      // Dynamic attempt to switch mode to "auto" is rejected fail-closed
      const bypassRes = await fetch(`${handle.url}/usp/v1/sessions/${sessionId}/options/mode`, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ value: "auto" }),
      });
      expect(bypassRes.status).toBe(400);

      // Verify ACP clientCapabilities never advertised fs or terminal
      const persistedState = JSON.parse(readFileSync(stateFile, "utf8")) as {
        lastClientCapabilities?: Record<string, unknown>;
      };
      expect(persistedState.lastClientCapabilities).toEqual({});

      // Probe fs/read_text_file from agent -> bridge rejects with JSON-RPC -32601
      await sendPrompt(handle, token, sessionId, "[probe-fs]");
      await waitUntil(() => {
        const log = handle.hub.getSession(sessionId);
        return (
          log !== null &&
          log.getActiveRuns().length === 0 &&
          log
            .getHistory()
            .events.some((e) => e.event === "message.created" && e.data.role === "assistant")
        );
      });
      const historyAfterProbe = handle.hub.getSession(sessionId)?.getHistory().events ?? [];
      const probeMsg = historyAfterProbe.find(
        (e) => e.event === "message.created" && e.data.role === "assistant",
      );
      expect(JSON.stringify(probeMsg)).toContain("fs_rejected:");

      // Trigger approval and verify action_hash is computed over merged raw tool input
      await sendPrompt(handle, token, sessionId, "[approval]");
      await waitUntil(() => handle.hub.getAttention().pending_approvals.length === 1);
      const pending = handle.hub.getAttention().pending_approvals[0];
      expect(pending).toBeDefined();
      if (pending === undefined) return;

      const expectedHash = await computeActionHash(pending.tool_name, pending.args);
      expect(pending.action_hash).toBe(expectedHash);
      expect(pending.args.command).toBe("bun test");
      expect(pending.risk).toBe("high");
      expect(pending.options.map((o) => o.kind)).toEqual([
        "allow_once",
        "allow_always",
        "reject_once",
        "reject_always",
      ]);

      // Batch resolve attempting allow_always or high-risk sweep is rejected
      const badBatchRes = await fetch(`${handle.url}/usp/v1/approvals/resolve`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          idempotency_key: generateUuidV7(),
          resolutions: [
            {
              approval_id: pending.approval_id,
              option_id: "allow_always",
              action_hash: pending.action_hash,
            },
            {
              approval_id: pending.approval_id,
              option_id: "allow_once",
              action_hash: pending.action_hash,
            },
          ],
        }),
      });
      expect(badBatchRes.status).toBe(400);

      // Single resolve succeeds and completes the agent turn
      const okRes = await fetch(`${handle.url}/usp/v1/approvals/resolve`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          idempotency_key: generateUuidV7(),
          resolutions: [
            {
              approval_id: pending.approval_id,
              option_id: "allow_once",
              action_hash: pending.action_hash,
            },
          ],
        }),
      });
      expect(okRes.status).toBe(200);
      await waitUntil(() => handle.hub.getSession(sessionId)?.getActiveRuns().length === 0);
    } finally {
      await handle.stop();
      tmp.cleanup();
    }
  });
});
