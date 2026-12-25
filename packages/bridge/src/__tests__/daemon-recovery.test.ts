import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { generateUuidV7, type RunUsage, UsageSummaryResponseSchema } from "@unharness/protocol";
import { startBridgeServer } from "../server";
import { BridgeStore } from "../store";
import {
  createBridgeSession,
  fakeAgentArgv,
  makeTempDir,
  pairBearer,
  sendPrompt,
  waitUntil,
} from "./test-helpers";

describe("Daemon mode, session continuity, follow-up queue, crash recovery, and restart durability", () => {
  test("lists and resumes on-disk sessions without duplicating history, closes on archive, and preserves durable log across bridge restart", async () => {
    const tmp = makeTempDir();
    const dbPath = join(tmp.dir, "bridge.sqlite");
    const stateFile = join(tmp.dir, "agent-state.json");

    const buildConfig = () => ({
      db_path: dbPath,
      web_dist_dir: false as const,
      roots: [{ id: "repo", label: "Repo", path: tmp.dir }],
      agents: [
        {
          id: "fake-v1",
          label: "Fake ACP v1",
          tier: "acp" as const,
          argv: fakeAgentArgv(["--version", "1", "--state-file", stateFile]),
          permission_policy: { mode: "safe" as const },
        },
      ],
    });

    // Seed a pre-existing on-disk session (as if created in a terminal before bridge started)
    const canonicalCwd = (await import("node:fs")).realpathSync(tmp.dir);
    writeFileSync(
      stateFile,
      JSON.stringify({
        sessions: {
          term_sess_1: {
            id: "term_sess_1",
            cwd: canonicalCwd,
            title: "Existing Terminal Session",
            updatedAt: new Date().toISOString(),
            closed: false,
            mode: "default",
            model: "fake-sonnet",
            fast: false,
            messages: [
              { id: "m_1", role: "user", text: "First terminal prompt" },
              { id: "m_2", role: "assistant", text: "First terminal reply" },
            ],
          },
        },
        closedSessionIds: [],
      }),
      "utf8",
    );

    const handle1 = await startBridgeServer({
      config: buildConfig(),
      discoverOnStart: true,
    });

    let discoveredId = "";
    let seqBeforeRestart = 0;

    try {
      const token = await pairBearer(handle1);
      const listRes = await fetch(`${handle1.url}/usp/v1/sessions`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const listBody = (await listRes.json()) as { sessions: Array<{ id: string; title: string }> };
      const found = listBody.sessions.find((s) => s.title === "Existing Terminal Session");
      expect(found).toBeDefined();
      if (found === undefined) return;
      discoveredId = found.id;

      // Send a message -> lazily loads & replays m_1, m_2, then runs new prompt
      await sendPrompt(handle1, token, discoveredId, "Second prompt from mobile");
      await waitUntil(() => {
        const events =
          handle1.hub.getSession(discoveredId)?.getHistory({ limit: 100 }).events ?? [];
        return (
          handle1.hub.getSession(discoveredId)?.getActiveRuns().length === 0 &&
          events.some(
            (e) =>
              e.event === "message.created" &&
              e.data.role === "assistant" &&
              JSON.stringify(e.data.parts).includes("Second prompt from mobile"),
          )
        );
      });

      const events1 = handle1.hub.getSession(discoveredId)?.getHistory({ limit: 100 }).events ?? [];
      const firstReplyMatches = events1.filter(
        (e) =>
          e.event === "message.created" &&
          JSON.stringify(e.data.parts).includes("First terminal reply"),
      );
      expect(firstReplyMatches).toHaveLength(1);
      seqBeforeRestart = handle1.hub.getSession(discoveredId)?.getLastSeq() ?? 0;
      expect(seqBeforeRestart).toBeGreaterThan(2);
    } finally {
      await handle1.stop();
    }

    // Restart bridge against the same SQLite DB: durable events must be intact and resume must NOT duplicate history!
    const handle2 = await startBridgeServer({
      config: buildConfig(),
    });
    try {
      const token = await pairBearer(handle2);
      const log2 = handle2.hub.getSession(discoveredId);
      expect(log2).not.toBeNull();
      expect(log2?.getLastSeq()).toBe(seqBeforeRestart);

      // Resume via a new prompt (ACP v1 session/load replays from turn 1 -> must deduplicate!)
      await sendPrompt(handle2, token, discoveredId, "Third prompt after restart");
      await waitUntil(() => {
        const events =
          handle2.hub.getSession(discoveredId)?.getHistory({ limit: 100 }).events ?? [];
        return (
          handle2.hub.getSession(discoveredId)?.getActiveRuns().length === 0 &&
          events.some(
            (e) =>
              e.event === "message.created" &&
              e.data.role === "assistant" &&
              JSON.stringify(e.data.parts).includes("Third prompt after restart"),
          )
        );
      });

      const events2 = handle2.hub.getSession(discoveredId)?.getHistory({ limit: 100 }).events ?? [];
      const firstReplyMatchesAfterResume = events2.filter(
        (e) =>
          e.event === "message.created" &&
          JSON.stringify(e.data.parts).includes("First terminal reply"),
      );
      expect(firstReplyMatchesAfterResume).toHaveLength(1);

      // Archive closes live agent session
      const archRes = await fetch(`${handle2.url}/usp/v1/sessions/${discoveredId}/archive`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(archRes.status).toBe(200);
      expect(handle2.getLiveSession(discoveredId)).toBeNull();
      expect(handle2.hub.getSession(discoveredId)?.isArchived()).toBe(true);
    } finally {
      await handle2.stop();
      tmp.cleanup();
    }
  });

  test("queues follow-ups while busy, cancels queued follow-up via stop(target_id), recovers from agent crash, and closes idle sessions", async () => {
    const tmp = makeTempDir();
    const stateFile = join(tmp.dir, "agent-v2-state.json");
    let fakeNow = Date.now();

    const handle = await startBridgeServer({
      config: {
        db_path: ":memory:",
        web_dist_dir: false,
        idle_timeout_ms: 5_000,
        roots: [{ id: "repo", label: "Repo", path: tmp.dir }],
        agents: [
          {
            id: "fake-v2",
            label: "Fake ACP v2",
            tier: "acp",
            argv: fakeAgentArgv(["--version", "2", "--state-file", stateFile]),
            permission_policy: { mode: "safe" },
          },
        ],
      },
      now: () => fakeNow,
    });

    try {
      const token = await pairBearer(handle);
      const sessionId = await createBridgeSession(handle, token, {
        agent_id: "fake-v2",
        context_id: "repo",
      });

      // Start a slow run, queue two follow-ups, cancel the first queued one, let the second dispatch
      const first = await sendPrompt(handle, token, sessionId, "first [slow]");
      expect(first.status).toBe(202);
      expect(first.body.disposition).toBe("started");

      await waitUntil(() => (handle.hub.getSession(sessionId)?.getActiveRuns().length ?? 0) > 0);

      const q1 = await sendPrompt(handle, token, sessionId, "queued-to-cancel");
      expect(q1.status).toBe(202);
      expect(q1.body.disposition).toBe("queued");

      const q2 = await sendPrompt(handle, token, sessionId, "queued-to-run");
      expect(q2.status).toBe(202);
      expect(q2.body.disposition).toBe("queued");

      // Cancel q1 via POST /stop with target_id
      const cancelRes = await fetch(`${handle.url}/usp/v1/sessions/${sessionId}/stop`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          idempotency_key: generateUuidV7(),
          target_id: q1.body.message_id,
        }),
      });
      expect(cancelRes.status).toBe(200);

      // Wait for slow run + q2 to finish
      await waitUntil(() => {
        const events = handle.hub.getSession(sessionId)?.getHistory({ limit: 100 }).events ?? [];
        return (
          handle.hub.getSession(sessionId)?.getActiveRuns().length === 0 &&
          events.some(
            (e) =>
              e.event === "message.created" &&
              e.data.role === "assistant" &&
              JSON.stringify(e.data.parts).includes("queued-to-run"),
          )
        );
      });

      const events = handle.hub.getSession(sessionId)?.getHistory({ limit: 100 }).events ?? [];
      expect(
        events.some(
          (e) =>
            e.event === "message.updated" &&
            e.data.message_id === q1.body.message_id &&
            e.data.status === "canceled",
        ),
      ).toBe(true);
      expect(
        events.some(
          (e) =>
            e.event === "message.created" &&
            e.data.role === "assistant" &&
            JSON.stringify(e.data.parts).includes("queued-to-cancel"),
        ),
      ).toBe(false);

      // Simulate agent crash -> run fails, SessionError.kind === "agent_crashed", next prompt lazily resumes
      await sendPrompt(handle, token, sessionId, "[crash]");
      await waitUntil(
        () => handle.hub.getSession(sessionId)?.getSessionError()?.kind === "agent_crashed",
      );
      expect(handle.getLiveSession(sessionId)).toBeNull();

      await sendPrompt(handle, token, sessionId, "recovered after crash");
      await waitUntil(() => {
        const evs = handle.hub.getSession(sessionId)?.getHistory({ limit: 100 }).events ?? [];
        return (
          handle.hub.getSession(sessionId)?.getActiveRuns().length === 0 &&
          evs.some(
            (e) =>
              e.event === "message.created" &&
              e.data.role === "assistant" &&
              JSON.stringify(e.data.parts).includes("recovered after crash"),
          )
        );
      });
      expect(handle.hub.getSession(sessionId)?.getSessionError()).toBeNull();

      // Idle shutdown closes child process while keeping session in SQLite
      fakeNow += 10_000;
      const closedCount = await handle.checkIdleSessions();
      expect(closedCount).toBe(1);
      expect(handle.getLiveSession(sessionId)).toBeNull();

      // Verify ACP v2 session/close was recorded in stateFile
      const agentState = JSON.parse(readFileSync(stateFile, "utf8")) as {
        closedSessionIds: string[];
      };
      expect(agentState.closedSessionIds.length).toBeGreaterThanOrEqual(1);
    } finally {
      await handle.stop();
      tmp.cleanup();
    }
  });

  test("usage summary totals match run.finished usage across restart and session deletion, served from the rollup alone", async () => {
    const tmp = makeTempDir();
    const dbPath = join(tmp.dir, "bridge.sqlite");
    const config = {
      db_path: dbPath,
      web_dist_dir: false as const,
      roots: [{ id: "repo", label: "Repo", path: tmp.dir }],
      agents: [
        {
          id: "fake-acp",
          label: "Fake ACP",
          tier: "acp" as const,
          argv: fakeAgentArgv(["--version", "2"]),
          permission_policy: { mode: "safe" as const },
        },
      ],
    };
    const fields = [
      "input_tokens",
      "output_tokens",
      "cache_read_tokens",
      "cache_write_tokens",
      "cost_usd",
    ] as const;
    const fetchSummary = async (url: string, token: string) => {
      const res = await fetch(`${url}/usp/v1/usage?days=1`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(res.status).toBe(200);
      return UsageSummaryResponseSchema.parse(await res.json());
    };

    let keptId = "";
    let deletedId = "";
    let expected: Record<string, number> = {};
    const handle1 = await startBridgeServer({ config });
    try {
      const token = await pairBearer(handle1);
      keptId = await createBridgeSession(handle1, token, {
        agent_id: "fake-acp",
        context_id: "repo",
        title: "Kept",
      });
      deletedId = await createBridgeSession(handle1, token, {
        agent_id: "fake-acp",
        context_id: "repo",
        title: "Gone",
      });
      for (const id of [keptId, deletedId, keptId]) {
        const before = handle1.store.listEvents(id).filter((e) => e.event === "run.finished");
        await sendPrompt(handle1, token, id, "usage probe");
        await waitUntil(
          () =>
            handle1.store.listEvents(id).filter((e) => e.event === "run.finished").length >
            before.length,
        );
      }

      const finished = [keptId, deletedId].flatMap((id) =>
        handle1.store
          .listEvents(id)
          .filter((e) => e.event === "run.finished")
          .map((e) => (e.data as { usage?: RunUsage }).usage ?? {}),
      );
      expect(finished).toHaveLength(3);
      expected = { runs: finished.length };
      for (const field of fields) {
        if (finished.some((u) => u[field] !== undefined)) {
          expected[field] = finished.reduce((acc, u) => acc + (u[field] ?? 0), 0);
        }
      }
      expect(expected.input_tokens).toBeGreaterThan(0);
      const summary = await fetchSummary(handle1.url, token);
      expect(summary.totals).toEqual(expected);
    } finally {
      await handle1.stop();
    }

    const raw = new BridgeStore(dbPath);
    raw.db.query("DELETE FROM sessions WHERE id = ?").run(deletedId);
    raw.close();

    const handle2 = await startBridgeServer({ config });
    try {
      const token = await pairBearer(handle2);
      // A summary never reads events or spans: wiping both leaves it unchanged.
      handle2.store.db.run("DELETE FROM events; DELETE FROM run_traces;");
      const summary = await fetchSummary(handle2.url, token);
      expect(summary.totals).toEqual(expected);
      expect(summary.days?.[0]).toEqual({ date: summary.to, ...expected });
      const sessionGroup = summary.groups?.find((g) => g.dimension === "session");
      expect(sessionGroup?.rows.map((r) => [r.session_id, r.label])).toEqual([[keptId, "Kept"]]);
    } finally {
      await handle2.stop();
      tmp.cleanup();
    }
  });
});
