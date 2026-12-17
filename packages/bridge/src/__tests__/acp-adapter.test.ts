import { describe, expect, test } from "bun:test";
import { generateUuidV7 } from "@unharness/protocol";
import { startBridgeServer } from "../server";
import {
  createBridgeSession,
  fakeAgentArgv,
  makeTempDir,
  pairBearer,
  sendPrompt,
  waitUntil,
} from "./test-helpers";

describe("ACP adapter v2 and v1 fallback mapping (docs/protocol.md §10)", () => {
  for (const version of [2, 1] as const) {
    test(`ACP v${version}: maps prompts, streaming, tool calls + diffs, permissions, plans, options, titles, commands, subagents, quota waits, sign-out, and cancel`, async () => {
      const tmp = makeTempDir();
      const extraFlags = version === 2 ? ["--version", "2"] : ["--reject-v2", "--legacy-modes"];
      const handle = await startBridgeServer({
        config: {
          db_path: ":memory:",
          web_dist_dir: false,
          roots: [{ id: "repo", label: "Repo", path: tmp.dir }],
          agents: [
            {
              id: `fake-v${version}`,
              label: `Fake ACP v${version}`,
              tier: "acp",
              argv: fakeAgentArgv(extraFlags),
              permission_policy: { mode: "safe" },
            },
          ],
        },
      });

      try {
        const token = await pairBearer(handle, ["read", "send", "approve"]);
        const sessionId = await createBridgeSession(handle, token, {
          agent_id: `fake-v${version}`,
          context_id: "repo",
          title: `ACP v${version} test`,
        });

        const live = handle.getLiveSession(sessionId);
        expect(live?.protocolVersion).toBe(version);

        // Verify per-session commands mapped from available_commands_update
        await waitUntil(() => {
          const cmds = handle.hub.getSession(sessionId)?.getSummary().commands ?? [];
          return cmds.some((c) => c.name === "review");
        });

        // Verify configOptions (v2) or synthesized legacy modes (v1)
        const optsRes = await fetch(`${handle.url}/usp/v1/sessions/${sessionId}/options`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        expect(optsRes.status).toBe(200);
        const optsBody = (await optsRes.json()) as {
          options: Array<{ id: string; value: unknown }>;
        };
        expect(optsBody.options.some((o) => o.id === "mode")).toBe(true);

        // Rename session (PATCH /sessions/:id -> session/set_title)
        const renameRes = await fetch(`${handle.url}/usp/v1/sessions/${sessionId}`, {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ title: `Renamed v${version}` }),
        });
        expect(renameRes.status).toBe(200);
        expect(handle.hub.getSession(sessionId)?.getSummary().title).toBe(`Renamed v${version}`);

        // Run turn with tool-diff, plan, subagent, compaction, and approval
        await sendPrompt(
          handle,
          token,
          sessionId,
          "hello [tool-diff] [plan] [subagent] [compaction] [approval]",
        );

        await waitUntil(() => handle.hub.getAttention().pending_approvals.length === 1);
        const appr = handle.hub.getAttention().pending_approvals[0];
        expect(appr).toBeDefined();
        if (appr === undefined) return;

        // Plan should be active before run finishes
        expect(handle.hub.getSession(sessionId)?.getPlan()?.entries).toHaveLength(3);

        // Resolve approval
        const resolveRes = await fetch(`${handle.url}/usp/v1/approvals/resolve`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            idempotency_key: generateUuidV7(),
            resolutions: [
              {
                approval_id: appr.approval_id,
                option_id: "allow_once",
                action_hash: appr.action_hash,
              },
            ],
          }),
        });
        expect(resolveRes.status).toBe(200);

        // Wait for run completion
        await waitUntil(() => handle.hub.getSession(sessionId)?.getActiveRuns().length === 0);

        const events = handle.hub.getSession(sessionId)?.getHistory({ limit: 100 }).events ?? [];
        const eventTypes = new Set(events.map((e) => e.event));
        expect(eventTypes.has("run.started")).toBe(true);
        expect(eventTypes.has("run.finished")).toBe(true);
        expect(eventTypes.has("tool.started")).toBe(true);
        expect(eventTypes.has("tool.completed")).toBe(true);
        expect(eventTypes.has("artifact.created")).toBe(true);
        expect(eventTypes.has("approval.requested")).toBe(true);
        expect(eventTypes.has("approval.resolved")).toBe(true);
        expect(eventTypes.has("subagent.started")).toBe(true);
        expect(eventTypes.has("subagent.completed")).toBe(true);
        expect(eventTypes.has("marker.created")).toBe(true);

        // Fetch diff artifact via GET /artifacts/:id
        const artEvent = events.find((e) => e.event === "artifact.created");
        expect(artEvent).toBeDefined();
        if (artEvent !== undefined && artEvent.event === "artifact.created") {
          expect(artEvent.data.kind).toBe("diff");
          const artRes = await fetch(`${handle.url}${artEvent.data.url}`, {
            headers: { Authorization: `Bearer ${token}` },
          });
          expect(artRes.status).toBe(200);
          const diffBody = await artRes.text();
          expect(diffBody).toContain("src/hello.ts");
          expect(diffBody).toContain('+export const greeting = "hello";');
        }

        // Verify quota wait + retry + cancel
        await sendPrompt(handle, token, sessionId, "[quota]");
        await waitUntil(() => handle.hub.getSession(sessionId)?.getSummary().status === "waiting");
        const waitingSummary = handle.hub.getSession(sessionId)?.getSummary();
        expect(waitingSummary?.wait?.kind).toBe("quota_reset");
        expect(waitingSummary?.wait?.pool).toBe("pro-5h");

        const stopRes = await fetch(`${handle.url}/usp/v1/sessions/${sessionId}/stop`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ idempotency_key: generateUuidV7() }),
        });
        expect(stopRes.status).toBe(200);
        await waitUntil(() => handle.hub.getSession(sessionId)?.getActiveRuns().length === 0);

        // Verify agent sign-out -> actionable SessionError (auth_required)
        await sendPrompt(handle, token, sessionId, "[signout]");
        await waitUntil(
          () => handle.hub.getSession(sessionId)?.getSessionError()?.kind === "auth_required",
        );
        expect(handle.hub.getSession(sessionId)?.getSummary().status).toBe("error");
      } finally {
        await handle.stop();
        tmp.cleanup();
      }
    });
  }
});
