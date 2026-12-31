import { describe, expect, test } from "bun:test";
import {
  DurableEventEnvelopeSchema,
  generateUuidV7,
  RunTraceResponseSchema,
  RunUsageSchema,
} from "@unharness/protocol";
import {
  ACP_V2_PREVIEW_SCHEMA_TAG,
  extractDiffsFromToolContent,
  mergeAcpToolCall,
} from "../acp/mapper";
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
        for (const e of events) DurableEventEnvelopeSchema.parse(e);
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

        // Fetch diff artifact via GET /artifacts/:id and verify run_id linkage
        const runFinishedEvent = events.find((e) => e.event === "run.finished");
        expect(runFinishedEvent).toBeDefined();
        const finishedRunId =
          runFinishedEvent?.event === "run.finished" ? String(runFinishedEvent.data.run_id) : "";
        expect(finishedRunId.length).toBeGreaterThan(0);

        if (runFinishedEvent?.event === "run.finished") {
          const usage = RunUsageSchema.parse(runFinishedEvent.data.usage);
          expect(usage.input_tokens).toBe(24);
          expect(usage.output_tokens).toBe(16);
          expect(usage.cache_read_tokens).toBe(12);
          expect(usage.cache_write_tokens).toBe(4);
          expect(usage.cost_usd).toBeCloseTo(0.0012, 6);
          expect(usage.duration_ms).toBeGreaterThanOrEqual(0);
          expect(usage.tool_calls_count).toBeGreaterThanOrEqual(2);
          if (version === 2) {
            expect(usage.model_id).toBe("fake-sonnet");
            expect(usage.thinking_level).toBe("medium");
          }
        }

        const artEvent = events.find((e) => e.event === "artifact.created");
        expect(artEvent).toBeDefined();
        if (artEvent !== undefined && artEvent.event === "artifact.created") {
          expect(artEvent.data.kind).toBe("diff");
          expect(artEvent.data.run_id).toBe(finishedRunId);
          const artRes = await fetch(`${handle.url}${artEvent.data.url}`, {
            headers: { Authorization: `Bearer ${token}` },
          });
          expect(artRes.status).toBe(200);
          const diffBody = await artRes.text();
          expect(diffBody).toContain("src/hello.ts");
          expect(diffBody).toContain('+export const greeting = "hello";');
        }

        // Verify persisted redacted run trace via GET /sessions/:id/runs/:runId/trace
        const traceRes = await fetch(
          `${handle.url}/usp/v1/sessions/${sessionId}/runs/${encodeURIComponent(finishedRunId)}/trace`,
          { headers: { Authorization: `Bearer ${token}` } },
        );
        expect(traceRes.status).toBe(200);
        const trace = RunTraceResponseSchema.parse(await traceRes.json());
        expect(trace.run_id).toBe(finishedRunId);
        expect(trace.truncated).toBe(false);
        expect(trace.spans[0]?.kind).toBe("chat");
        expect(trace.spans[0]?.usage?.input_tokens).toBe(24);
        expect(trace.spans.some((s) => s.kind === "execute_tool")).toBe(true);
        expect(trace.spans.some((s) => s.kind === "invoke_agent" && s.name === "Explorer")).toBe(
          true,
        );
        // Subagent duplicate idle snapshot must not produce duplicate subagent.completed events
        expect(events.filter((e) => e.event === "subagent.completed")).toHaveLength(1);
        // Spans must never leak raw tool args/outputs/prompts
        const traceJson = JSON.stringify(trace);
        expect(traceJson).not.toContain("bun test");
        expect(traceJson).not.toContain("Scan config files");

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

  test("ACP v2 Preview pinned schema: patch-based diffs, structured file ops, tool-call upserts, and idempotencyKey retries", async () => {
    expect(ACP_V2_PREVIEW_SCHEMA_TAG).toBe("schema-v2.0.0-beta.8");

    // 1. Unit check: ACP v2 patch-based diff + structured-only diff (patch: null)
    const v2Diffs = extractDiffsFromToolContent([
      {
        type: "diff",
        changes: [{ operation: "modify", path: "src/index.ts", fileType: "text" }],
        patch: {
          format: "git_patch",
          text: "--- a/src/index.ts\n+++ b/src/index.ts\n@@ -1 +1 @@\n-old\n+new",
        },
      },
      {
        type: "diff",
        changes: [
          { operation: "move", oldPath: "src/a.ts", path: "src/b.ts" },
          { operation: "add", path: "src/c.ts" },
        ],
        patch: null,
      },
    ]);
    expect(v2Diffs).toHaveLength(2);
    expect(v2Diffs[0]?.title).toBe("Diff: src/index.ts");
    expect(v2Diffs[0]?.diff).toContain("+new");
    expect(v2Diffs[0]?.changes).toEqual([
      { operation: "modify", path: "src/index.ts", fileType: "text" },
    ]);
    expect(v2Diffs[1]?.title).toBe("Diff: src/b.ts (+1 more)");
    expect(v2Diffs[1]?.diff).toBe("move src/a.ts -> src/b.ts\nadd src/c.ts");

    // 2. Unit check: ACP v2 tool-call upsert patch semantics (omitted preserves, null clears)
    const tc1 = mergeAcpToolCall(
      undefined,
      {
        toolCallId: "tc_upsert_1",
        name: "edit_file",
        title: "Edit file",
        kind: "edit",
        status: "pending",
        rawInput: { path: "src/a.ts" },
      },
      1000,
    );
    const tc2 = mergeAcpToolCall(tc1, { toolCallId: "tc_upsert_1", status: "in_progress" }, 1050);
    expect(tc2.name).toBe("edit_file");
    expect(tc2.title).toBe("Edit file");
    expect(tc2.rawInput).toEqual({ path: "src/a.ts" });
    expect(tc2.startedAtMs).toBe(1000);

    const tc3 = mergeAcpToolCall(
      tc2,
      { toolCallId: "tc_upsert_1", title: null, rawInput: null, kind: null, status: null },
      1100,
    );
    expect(tc3.title).toBe("edit_file");
    expect(tc3.rawInput).toEqual({});
    expect(tc3.kind).toBe("other");
    expect(tc3.status).toBe("pending");

    // 3. End-to-end check: structured-only v2 diff artifact + idempotencyKey retry deduplication
    const tmp = makeTempDir();
    const handle = await startBridgeServer({
      config: {
        db_path: ":memory:",
        web_dist_dir: false,
        roots: [{ id: "repo", label: "Repo", path: tmp.dir }],
        agents: [
          {
            id: "fake-v2-preview",
            label: "Fake ACP v2",
            tier: "acp",
            argv: fakeAgentArgv(["--version", "2"]),
            permission_policy: { mode: "safe" },
          },
        ],
      },
    });

    try {
      const token = await pairBearer(handle, ["read", "send", "approve"]);
      const sessionId = await createBridgeSession(handle, token, {
        agent_id: "fake-v2-preview",
        context_id: "repo",
        title: "ACP v2 Preview Test",
      });

      const res = await sendPrompt(handle, token, sessionId, "move [tool-diff-structured]");
      expect(res.status).toBe(202);
      await waitUntil(() => handle.hub.getSession(sessionId)?.getActiveRuns().length === 0);

      const events = handle.hub.getSession(sessionId)?.getHistory({ limit: 100 }).events ?? [];
      const artEvent = events.find((e) => e.event === "artifact.created");
      expect(artEvent).toBeDefined();
      if (artEvent?.event === "artifact.created") {
        expect(artEvent.data.kind).toBe("diff");
        expect(artEvent.data.title).toBe("Diff (move): src/old.ts -> src/new.ts");
        expect(artEvent.data.run_id).toBe(res.body.run_id);
        const artRes = await fetch(`${handle.url}${artEvent.data.url}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        expect(await artRes.text()).toBe("move src/old.ts -> src/new.ts");
      }

      // Direct adapter retry with identical idempotencyKey must be deduplicated by ACP v2 agent
      const live = handle.getLiveSession(sessionId);
      expect(live).not.toBeNull();
      const finishedBefore = events.filter((e) => e.event === "run.finished").length;
      const retryKey = generateUuidV7();
      await live?.prompt({
        runId: "run_idem_1",
        messageId: "msg_idem_1",
        idempotencyKey: retryKey,
        text: "idempotent prompt",
      });
      await waitUntil(
        () =>
          (handle.hub.getSession(sessionId)?.getHistory({ limit: 100 }).events ?? []).filter(
            (e) => e.event === "run.finished",
          ).length > finishedBefore,
      );
      const assistantCountAfterFirst = (
        handle.hub.getSession(sessionId)?.getHistory({ limit: 100 }).events ?? []
      ).filter(
        (e) => e.event === "message.created" && (e.data as { role?: string }).role === "assistant",
      ).length;

      // Retrying with the exact same idempotencyKey must not produce a second assistant reply
      await live?.prompt({
        runId: "run_idem_2",
        messageId: "msg_idem_1",
        idempotencyKey: retryKey,
        text: "idempotent prompt",
      });
      await Bun.sleep(40);
      const assistantCountAfterRetry = (
        handle.hub.getSession(sessionId)?.getHistory({ limit: 100 }).events ?? []
      ).filter(
        (e) => e.event === "message.created" && (e.data as { role?: string }).role === "assistant",
      ).length;
      expect(assistantCountAfterRetry).toBe(assistantCountAfterFirst);
    } finally {
      await handle.stop();
      tmp.cleanup();
    }
  });
});
