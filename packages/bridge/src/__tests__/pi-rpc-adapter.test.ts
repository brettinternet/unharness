import { describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  DurableEventEnvelopeSchema,
  generateUuidV7,
  RunTraceResponseSchema,
  RunUsageSchema,
} from "@unharness/protocol";
import { BridgeConfigError, validateBridgeConfig } from "../config";
import { encodePiSessionDirName, PiRpcAdapter } from "../pi/adapter";
import { LfJsonlSplitter } from "../pi/jsonl";
import { startBridgeServer } from "../server";
import {
  createBridgeSession,
  fakePiPeerArgv,
  makeTempDir,
  pairBearer,
  sendPrompt,
  waitUntil,
} from "./test-helpers";

describe("Pi RPC adapter (docs/protocol.md §10.3)", () => {
  test("LfJsonlSplitter splits strictly on LF only and preserves U+2028/U+2029 inside JSON strings", () => {
    const splitter = new LfJsonlSplitter();
    const record1 = JSON.stringify({ type: "text", body: "a\u2028b\u2029c" });
    const record2 = JSON.stringify({ type: "done", ok: true });
    const raw = new TextEncoder().encode(`${record1}\n${record2}\r\n`);

    // Split across arbitrary multi-byte chunk boundaries (including middle of U+2028)
    const lines: string[] = [];
    for (let i = 0; i < raw.byteLength; i += 3) {
      lines.push(...splitter.push(raw.subarray(i, i + 3)));
    }
    const tail = splitter.flush();
    if (tail !== null) lines.push(tail);

    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[0] as string)).toEqual({ type: "text", body: "a\u2028b\u2029c" });
    expect(JSON.parse(lines[1] as string)).toEqual({ type: "done", ok: true });
  });

  test("never emits run.finished before run.started when a run settles as the prompt resolves", async () => {
    const tmp = makeTempDir();
    const adapter = new PiRpcAdapter({
      config: {
        id: "pi-order",
        label: "Pi",
        tier: "pi_rpc",
        argv: fakePiPeerArgv(["--no-session"]),
        permission_policy: { mode: "safe", allow_unprompted_tools: true },
      },
    });
    const session = await adapter.startSession({
      sessionId: "ses_order",
      root: { id: "repo", label: "Repo", configuredPath: tmp.dir, realPath: realpathSync(tmp.dir) },
    });
    // Subprocess chunking cannot be forced, so drive the interleaving directly: the rest of the
    // run is read after the prompt response resolves but before run.started is queued.
    const internals = session as unknown as {
      client: {
        command: (type: string, params: unknown, onSuccess: (data: unknown) => void) => unknown;
      };
      handleRpcEvent: (record: Record<string, unknown>) => void;
    };
    internals.client.command = (_type, _params, onSuccess) => {
      return new Promise((resolve) => {
        queueMicrotask(() => {
          onSuccess({ disposition: "started" });
          internals.handleRpcEvent({ type: "agent_start" });
          resolve({ disposition: "started" });
          queueMicrotask(() => internals.handleRpcEvent({ type: "agent_settled" }));
        });
      });
    };

    try {
      await session.prompt({
        runId: "run_order",
        messageId: "msg_order",
        idempotencyKey: generateUuidV7(),
        text: "hi",
      });
      const seen: string[] = [];
      for await (const ev of session.events()) {
        seen.push(`${ev.type} ${"runId" in ev ? ev.runId : ""}`);
        if (seen.length === 2) break;
      }
      expect(seen).toEqual(["run.started run_order", "run.finished run_order"]);
    } finally {
      await session.close();
      tmp.cleanup();
    }
  });

  test("requires explicit operator opt-in allow_unprompted_tools: true (fail-closed)", () => {
    const tmp = makeTempDir();
    try {
      expect(() =>
        validateBridgeConfig({
          roots: [{ id: "repo", label: "Repo", path: tmp.dir }],
          agents: [
            {
              id: "pi-no-opt-in",
              label: "Pi",
              tier: "pi_rpc",
              argv: fakePiPeerArgv(),
              permission_policy: { mode: "safe" },
            },
          ],
        }),
      ).toThrow(BridgeConfigError);

      expect(
        () =>
          new PiRpcAdapter({
            config: {
              id: "pi-direct",
              label: "Pi",
              tier: "pi_rpc",
              argv: fakePiPeerArgv(),
              permission_policy: { mode: "safe" },
            },
          }),
      ).toThrow(BridgeConfigError);
    } finally {
      tmp.cleanup();
    }
  });

  test("maps dispositions, U+2028/U+2029 framing, steer, follow-up, queued cancel, abort, options, compaction, retry waits, tools, and extension UI questions", async () => {
    const tmp = makeTempDir();
    const sessionsDir = makeTempDir("unh-pi-sessions-");
    const handle = await startBridgeServer({
      config: {
        backend_id: "bridge-pi-test",
        backend_name: "Bridge Pi Test",
        db_path: ":memory:",
        web_dist_dir: false,
        roots: [{ id: "repo", label: "acme/repo", path: tmp.dir }],
        agents: [
          {
            id: "pi-native",
            label: "Pi (RPC)",
            tier: "pi_rpc",
            argv: fakePiPeerArgv(),
            session_dir: sessionsDir.dir,
            permission_policy: { mode: "safe", allow_unprompted_tools: true },
          },
        ],
      },
      keepaliveIntervalMs: 60_000,
    });

    try {
      const token = await pairBearer(handle, ["read", "send", "approve"]);

      // Verify GET /info capabilities reflect Pi-only bridge
      const infoRes = await fetch(`${handle.url}/usp/v1/info`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const info = (await infoRes.json()) as {
        capabilities: Record<string, unknown>;
      };
      expect(info.capabilities.steer).toBe(true);
      expect(info.capabilities.follow_up).toBe(true);
      expect(info.capabilities.approvals).toBe(false);
      expect(info.capabilities.session_options).toBe(true);

      const sessionId = await createBridgeSession(handle, token, {
        agent_id: "pi-native",
        context_id: "repo",
        title: "Pi Feature Test",
      });
      const log = handle.hub.getSession(sessionId);
      expect(log).not.toBeNull();
      expect(log?.getCapabilities()?.approvals).toBe(false);
      expect(log?.getCapabilities()?.steer).toBe(true);
      expect(log?.getCapabilities()?.follow_up).toBe(true);

      // 1. Handled disposition for slash extension command (/ping)
      const handledRes = await sendPrompt(handle, token, sessionId, "/ping");
      expect(handledRes.status).toBe(202);
      expect(handledRes.body.disposition).toBe("handled");
      expect(handledRes.body.run_id).toBeUndefined();

      // 2. U+2028 / U+2029 inside JSONL + thinking + tool + diff + compaction + retry
      const richRes = await sendPrompt(
        handle,
        token,
        sessionId,
        "Test [unicode] [thinking] [tool] [diff] [compaction] [retry]",
      );
      expect(richRes.status).toBe(202);
      expect(richRes.body.disposition).toBe("started");

      await waitUntil(() =>
        (log?.getHistory({ limit: 200 }).events ?? []).some((e) => e.event === "run.finished"),
      );

      const events = log?.getHistory({ limit: 200 }).events ?? [];
      const assistantMsg = events.find(
        (e) => e.event === "message.created" && (e.data as { role?: string }).role === "assistant",
      );
      expect(assistantMsg).toBeDefined();
      const parts =
        ((assistantMsg?.data ?? {}) as { parts?: Array<{ type: string; text?: string }> }).parts ??
        [];
      expect(parts.some((p) => p.type === "thinking")).toBe(true);
      expect(parts.find((p) => p.type === "text")?.text).toBe("LineA\u2028LineB\u2029End");

      expect(events.some((e) => e.event === "tool.started")).toBe(true);
      expect(events.some((e) => e.event === "tool.completed")).toBe(true);
      const compactionMarker = events.find(
        (e) =>
          e.event === "marker.created" &&
          (e.data as { kind?: string }).kind === "context_compacted",
      );
      expect(compactionMarker).toBeDefined();

      // Verify enriched RunUsage, run-linked diff artifact, and redacted run trace
      const runFinishedEvent = events.find((e) => e.event === "run.finished");
      expect(runFinishedEvent).toBeDefined();
      const finishedRunId =
        runFinishedEvent?.event === "run.finished" ? String(runFinishedEvent.data.run_id) : "";
      expect(finishedRunId).toBe(String(richRes.body.run_id));
      if (runFinishedEvent?.event === "run.finished") {
        const usage = RunUsageSchema.parse(runFinishedEvent.data.usage);
        expect(usage.input_tokens).toBe(20);
        expect(usage.output_tokens).toBe(10);
        expect(usage.cache_read_tokens).toBe(12);
        expect(usage.cache_write_tokens).toBe(4);
        expect(usage.cost_usd).toBeCloseTo(0.0004, 6);
        expect(usage.duration_ms).toBeGreaterThanOrEqual(0);
        expect(usage.model_id).toBe("anthropic/claude-sonnet-4-6");
        expect(usage.thinking_level).toBe("medium");
        expect(usage.tool_calls_count).toBe(2);
      }

      const diffArtEvent = events.find((e) => e.event === "artifact.created");
      expect(diffArtEvent).toBeDefined();
      if (diffArtEvent?.event === "artifact.created") {
        expect(diffArtEvent.data.kind).toBe("diff");
        expect(diffArtEvent.data.run_id).toBe(finishedRunId);
        expect(diffArtEvent.data.title).toBe("Diff: src/app.ts");
        const artRes = await fetch(`${handle.url}${diffArtEvent.data.url}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        expect(artRes.status).toBe(200);
        expect(await artRes.text()).toContain("+const x = 2;");
      }

      const traceRes = await fetch(
        `${handle.url}/usp/v1/sessions/${sessionId}/runs/${encodeURIComponent(finishedRunId)}/trace`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      expect(traceRes.status).toBe(200);
      const trace = RunTraceResponseSchema.parse(await traceRes.json());
      expect(trace.run_id).toBe(finishedRunId);
      expect(trace.truncated).toBe(false);
      expect(trace.spans[0]?.kind).toBe("chat");
      expect(trace.spans[0]?.usage?.model_id).toBe("anthropic/claude-sonnet-4-6");
      expect(trace.spans.some((s) => s.kind === "execute_tool" && s.name === "bash")).toBe(true);
      expect(trace.spans.some((s) => s.kind === "execute_tool" && s.name === "edit")).toBe(true);
      const traceJson = JSON.stringify(trace);
      expect(traceJson).not.toContain("echo hi");
      expect(traceJson).not.toContain("const x = 2;");

      // 3. Model & thinking options (with dependent thinking level list update)
      const optsRes = await fetch(`${handle.url}/usp/v1/sessions/${sessionId}/options`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const optsBody = (await optsRes.json()) as {
        options: Array<{ id: string; value: string; choices?: Array<{ value: string }> }>;
      };
      expect(optsBody.options.find((o) => o.id === "model")?.value).toBe(
        "anthropic/claude-sonnet-4-6",
      );
      expect(optsBody.options.find((o) => o.id === "thinking_level")?.value).toBe("medium");

      const setModelRes = await fetch(`${handle.url}/usp/v1/sessions/${sessionId}/options/model`, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ value: "openai/gpt-5.4" }),
      });
      expect(setModelRes.status).toBe(200);
      const updatedOpts = (await setModelRes.json()) as {
        options: Array<{ id: string; value: string; choices?: Array<{ value: string }> }>;
      };
      expect(updatedOpts.options.find((o) => o.id === "model")?.value).toBe("openai/gpt-5.4");
      expect(
        updatedOpts.options
          .find((o) => o.id === "thinking_level")
          ?.choices?.some((c) => c.value === "xhigh"),
      ).toBe(true);

      const setThinkingRes = await fetch(
        `${handle.url}/usp/v1/sessions/${sessionId}/options/thinking_level`,
        {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ value: "xhigh" }),
        },
      );
      expect(setThinkingRes.status).toBe(200);

      // 4. Interactive extension_ui_request -> question.requested (widgets ignored)
      const qCountBefore = events.filter((e) => e.event === "run.finished").length;
      await sendPrompt(handle, token, sessionId, "Deploy [question]");
      await waitUntil(() => (log?.getOpenQuestions().length ?? 0) === 1);
      const openQ = log?.getOpenQuestions()[0];
      expect(openQ?.prompt).toContain("Proceed with deployment?");
      // Answer question
      const answerRes = await sendPrompt(handle, token, sessionId, "yes", {
        reply_to: openQ?.question_id,
        option_ids: ["yes"],
      });
      expect(answerRes.status).toBe(202);
      expect(answerRes.body.disposition).toBe("handled");
      await waitUntil(
        () =>
          (log?.getHistory({ limit: 200 }).events ?? []).filter((e) => e.event === "run.finished")
            .length > qCountBefore,
      );
      const allAfterQ = log?.getHistory({ limit: 200 }).events ?? [];
      // Clients drop any event that fails the public schema, so a drifted payload loses the question.
      expect(allAfterQ.some((e) => e.event === "question.requested")).toBe(true);
      for (const e of allAfterQ) DurableEventEnvelopeSchema.parse(e);
      expect(
        allAfterQ.some(
          (e) =>
            e.event === "message.created" && JSON.stringify(e.data).includes("[confirmed:true]"),
        ),
      ).toBe(true);

      // 5. Mid-run steer, follow_up queue, queued message cancel, and active run abort
      const slowRes = await sendPrompt(handle, token, sessionId, "Start [slow] run");
      expect(slowRes.status).toBe(202);
      expect(slowRes.body.disposition).toBe("started");
      await waitUntil(() => (log?.getActiveRuns().length ?? 0) > 0);

      const steerRes = await sendPrompt(handle, token, sessionId, "Steer now", { mode: "steer" });
      expect(steerRes.status).toBe(202);
      expect(steerRes.body.disposition).toBe("steered");

      const followRes = await sendPrompt(handle, token, sessionId, "Follow up to cancel", {
        mode: "follow_up",
      });
      expect(followRes.status).toBe(202);
      expect(followRes.body.disposition).toBe("queued");
      const queuedMsgId = followRes.body.message_id as string;

      // Cancel only the queued follow-up (must NOT abort the active run)
      const cancelQueueRes = await fetch(`${handle.url}/usp/v1/sessions/${sessionId}/stop`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ idempotency_key: generateUuidV7(), target_id: queuedMsgId }),
      });
      expect(cancelQueueRes.status).toBe(200);
      await waitUntil(() =>
        (log?.getHistory({ limit: 200 }).events ?? []).some(
          (e) =>
            e.event === "message.updated" &&
            (e.data as { message_id?: string; status?: string }).message_id === queuedMsgId &&
            (e.data as { status?: string }).status === "canceled",
        ),
      );
      expect(log?.getActiveRuns().length).toBeGreaterThan(0);

      // Now abort the active run
      const abortRes = await fetch(`${handle.url}/usp/v1/sessions/${sessionId}/stop`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ idempotency_key: generateUuidV7() }),
      });
      expect(abortRes.status).toBe(200);
      await waitUntil(() =>
        (log?.getHistory({ limit: 200 }).events ?? []).some(
          (e) => e.event === "run.finished" && (e.data as { status?: string }).status === "stopped",
        ),
      );
    } finally {
      await handle.stop();
      tmp.cleanup();
      sessionsDir.cleanup();
    }
  });

  const startPiBridge = async () => {
    const tmp = makeTempDir();
    const sessionsDir = makeTempDir("unh-pi-sessions-");
    const handle = await startBridgeServer({
      config: {
        db_path: ":memory:",
        web_dist_dir: false,
        roots: [{ id: "repo", label: "acme/repo", path: tmp.dir }],
        agents: [
          {
            id: "pi-native",
            label: "Pi (RPC)",
            tier: "pi_rpc",
            argv: fakePiPeerArgv(),
            session_dir: sessionsDir.dir,
            permission_policy: { mode: "safe", allow_unprompted_tools: true },
          },
        ],
      },
    });
    const token = await pairBearer(handle, ["read", "send"]);
    const sessionId = await createBridgeSession(handle, token, {
      agent_id: "pi-native",
      context_id: "repo",
    });
    const log = handle.hub.getSession(sessionId);
    return {
      handle,
      token,
      sessionId,
      activeRuns: () => log?.getActiveRuns().length ?? 0,
      events: () => log?.getHistory({ limit: 200 }).events ?? [],
      cleanup: async () => {
        await handle.stop();
        tmp.cleanup();
        sessionsDir.cleanup();
      },
    };
  };

  test("a Pi process that dies during a run fails the run, cancels what only it had queued, and the next message resumes", async () => {
    const { handle, token, sessionId, activeRuns, events, cleanup } = await startPiBridge();
    const killPi = () => {
      const live = handle.getLiveSession(sessionId) as unknown as {
        client: { proc: { pid: number } };
      };
      process.kill(live.client.proc.pid, "SIGKILL");
    };
    try {
      // Pi has saved nothing yet, so there is no session file to resume from.
      killPi();
      await waitUntil(() => handle.getLiveSession(sessionId) === null);
      const run = await sendPrompt(handle, token, sessionId, "Start [slow] run");
      await waitUntil(() => activeRuns() === 1);
      // Same text twice: losing track of one would leave it queued forever.
      // Pi reports a template by its expanded text, also once another message is queued after it.
      const queued = [
        await sendPrompt(handle, token, sessionId, "/review it", { mode: "follow_up" }),
        await sendPrompt(handle, token, sessionId, "continue", { mode: "follow_up" }),
        await sendPrompt(handle, token, sessionId, "continue", { mode: "follow_up" }),
      ];
      killPi();
      await waitUntil(() => activeRuns() === 0);

      const finished = events().filter((e) => e.event === "run.finished");
      expect(finished.map((e) => e.data)).toEqual([
        expect.objectContaining({
          run_id: run.body.run_id,
          status: "failed",
          error: "Agent process exited unexpectedly (code 137)",
        }),
      ]);
      expect(events().flatMap((e) => (e.event === "message.updated" ? [e.data] : []))).toEqual(
        queued.map((q) =>
          expect.objectContaining({ message_id: q.body.message_id, status: "canceled" }),
        ),
      );

      const next = await sendPrompt(handle, token, sessionId, "after the crash");
      expect(next.body.disposition).toBe("started");
      await waitUntil(() =>
        events().some(
          (e) =>
            e.event === "run.finished" &&
            e.data.run_id === next.body.run_id &&
            e.data.status === "completed",
        ),
      );

      // A cancel must put a waiting template back, or it is lost and the next one is mistaken for it.
      await sendPrompt(handle, token, sessionId, "Another [slow] run");
      await waitUntil(() => activeRuns() === 1);
      await sendPrompt(handle, token, sessionId, "/review one", { mode: "follow_up" });
      const plain = await sendPrompt(handle, token, sessionId, "plain", { mode: "follow_up" });
      await handle.getLiveSession(sessionId)?.cancel({ messageId: String(plain.body.message_id) });
      await sendPrompt(handle, token, sessionId, "/review two [slow]", { mode: "follow_up" });
      await waitUntil(() =>
        events().some((e) =>
          JSON.stringify(e.data).includes("reply to: Review the code changes: one"),
        ),
      );
      await Bun.sleep(100);
      killPi();
      await waitUntil(() => activeRuns() === 0);
      expect(
        events()
          .flatMap((e) => (e.event === "message.updated" ? [e.data.message_id] : []))
          .slice(queued.length),
      ).toEqual([plain.body.message_id]);
    } finally {
      await cleanup();
    }
  });

  test("a refused prompt is canceled with the agent's reason, and the next message starts a run", async () => {
    const { handle, token, sessionId, activeRuns, events, cleanup } = await startPiBridge();
    try {
      const key = generateUuidV7();
      const refused = await sendPrompt(handle, token, sessionId, "[reject]", {
        idempotency_key: key,
      });
      expect(refused).toEqual({
        status: 422,
        body: {
          title: "Agent Rejected",
          status: 422,
          code: "agent_rejected",
          detail: "No API key found for the selected model.",
        },
      });
      const recorded = events();
      expect(recorded.map((e) => e.data)).toEqual([
        expect.objectContaining({ role: "user", idempotency_key: key }),
        expect.objectContaining({ status: "canceled" }),
        expect.objectContaining({
          role: "system",
          parts: [
            {
              type: "text",
              text: "The agent refused this message: No API key found for the selected model.",
            },
          ],
        }),
      ]);
      expect(handle.hub.getSession(sessionId)?.getSummary().status).toBe("idle");

      const repeated = await sendPrompt(handle, token, sessionId, "[reject]", {
        idempotency_key: key,
      });
      expect(repeated).toEqual(refused);
      expect(events()).toEqual(recorded);

      const next = await sendPrompt(handle, token, sessionId, "accepted");
      expect(next.body.disposition).toBe("started");
      await waitUntil(() => events().some((e) => e.event === "run.finished"));
      expect(activeRuns()).toBe(0);
    } finally {
      await cleanup();
    }
  });

  test("a follow-up that reaches Pi after its run settled starts a run of its own", async () => {
    const { handle, token, sessionId, activeRuns, events, cleanup } = await startPiBridge();
    try {
      await sendPrompt(handle, token, sessionId, "first [hold]");
      await waitUntil(() => activeRuns() === 1);
      const late = await sendPrompt(handle, token, sessionId, "/review late", {
        mode: "follow_up",
      });
      expect(late.body).toEqual({
        message_id: expect.any(String),
        run_id: expect.any(String),
        disposition: "started",
      });
      await waitUntil(() => events().filter((e) => e.event === "run.finished").length === 2);
      expect(activeRuns()).toBe(0);
      const ofRun = events().filter(
        (e) => "run_id" in e.data && e.data.run_id === late.body.run_id,
      );
      expect(ofRun.map((e) => ("role" in e.data ? e.data.role : e.event))).toEqual([
        "user",
        "run.started",
        "assistant",
        "run.finished",
      ]);
    } finally {
      await cleanup();
    }
  });

  test("a repeated stop key returns the first answer and leaves a newer run alone", async () => {
    const { handle, token, sessionId, activeRuns, events, cleanup } = await startPiBridge();
    const stop = (body: Record<string, unknown>) =>
      fetch(`${handle.url}/usp/v1/sessions/${sessionId}/stop`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    const statusOf = (runId: unknown) =>
      events().flatMap((e) =>
        e.event === "run.finished" && e.data.run_id === runId ? [e.data.status] : [],
      );
    try {
      const key = generateUuidV7();
      const first = await sendPrompt(handle, token, sessionId, "first [slow]");
      await waitUntil(() => activeRuns() === 1);
      const answer = await (await stop({ idempotency_key: key })).json();
      await waitUntil(() => activeRuns() === 0);
      expect(statusOf(first.body.run_id)).toEqual(["stopped"]);

      const second = await sendPrompt(handle, token, sessionId, "second [slow]");
      await waitUntil(() => activeRuns() === 1);
      const repeated = await stop({ idempotency_key: key });
      expect(repeated.status).toBe(200);
      expect(await repeated.json()).toEqual(answer);
      expect((await stop({ idempotency_key: key, target_id: "other" })).status).toBe(409);
      await waitUntil(() => activeRuns() === 0);
      expect(statusOf(second.body.run_id)).toEqual(["completed"]);

      const third = await sendPrompt(handle, token, sessionId, "third [slow]");
      await waitUntil(() => activeRuns() === 1);
      const onItsWay = sendPrompt(handle, token, sessionId, "fourth [input] [slow]", {
        mode: "follow_up",
      });
      const live = handle.getLiveSession(sessionId) as unknown as { sendsInFlight: number };
      await waitUntil(() => live.sendsInFlight === 1);
      await stop({ idempotency_key: generateUuidV7() });
      const fourth = await onItsWay;
      await waitUntil(() => statusOf(fourth.body.run_id).length === 1);
      expect(statusOf(third.body.run_id)).toEqual(["stopped"]);
      expect(statusOf(fourth.body.run_id)).toEqual(["stopped"]);
    } finally {
      await cleanup();
    }
  });

  test("discovers and resumes a terminal-started Pi session JSONL file without duplicating history", async () => {
    const tmp = makeTempDir();
    const sessionsDir = makeTempDir("unh-pi-resume-");

    // Seed a terminal-started Pi JSONL session file inside sessionsDir
    const encodedDir = join(sessionsDir.dir, encodePiSessionDirName(tmp.dir));
    mkdirSync(encodedDir, { recursive: true });
    const nativeId = "term-session-42";
    const sessionFile = join(encodedDir, `2026-12-17T00-00-00_${nativeId}.jsonl`);
    const lines = [
      JSON.stringify({
        type: "session",
        version: 3,
        id: nativeId,
        timestamp: "2026-12-17T00:00:00.000Z",
        cwd: tmp.dir,
      }),
      JSON.stringify({
        type: "session_info",
        id: "info0001",
        parentId: null,
        timestamp: "2026-12-17T00:00:01.000Z",
        name: "Terminal Pi Session",
      }),
      JSON.stringify({
        type: "message",
        id: "u0000001",
        parentId: "info0001",
        timestamp: "2026-12-17T00:00:02.000Z",
        message: { role: "user", content: "Started in terminal", timestamp: 1700000002000 },
      }),
      JSON.stringify({
        type: "message",
        id: "a0000001",
        parentId: "u0000001",
        timestamp: "2026-12-17T00:00:03.000Z",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "Terminal reply ready" }],
          timestamp: 1700000003000,
        },
      }),
    ];
    writeFileSync(sessionFile, `${lines.join("\n")}\n`, "utf8");

    const handle = await startBridgeServer({
      config: {
        backend_id: "bridge-pi-resume",
        backend_name: "Bridge Pi Resume",
        db_path: ":memory:",
        web_dist_dir: false,
        roots: [{ id: "repo", label: "acme/repo", path: tmp.dir }],
        agents: [
          {
            id: "pi-native",
            label: "Pi (RPC)",
            tier: "pi_rpc",
            argv: fakePiPeerArgv(),
            session_dir: sessionsDir.dir,
            permission_policy: { mode: "safe", allow_unprompted_tools: true },
          },
        ],
      },
      discoverOnStart: true,
      keepaliveIntervalMs: 60_000,
    });

    try {
      const token = await pairBearer(handle, ["read", "send"]);
      const listRes = await fetch(`${handle.url}/usp/v1/sessions`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const listBody = (await listRes.json()) as {
        sessions: Array<{ id: string; title: string; capabilities?: { approvals?: boolean } }>;
      };
      expect(listBody.sessions).toHaveLength(1);
      expect(listBody.sessions[0]?.title).toBe("Terminal Pi Session");
      expect(listBody.sessions[0]?.capabilities?.approvals).toBe(false);

      const sessionId = listBody.sessions[0]?.id as string;
      const log = handle.hub.getSession(sessionId);

      // Sending a message lazily resumes the terminal session and imports its prior turns once
      await sendPrompt(handle, token, sessionId, "Continue from client");
      await waitUntil(() =>
        (log?.getHistory({ limit: 200 }).events ?? []).some((e) => e.event === "run.finished"),
      );

      const msgs = (log?.getHistory({ limit: 200 }).events ?? []).filter(
        (e) => e.event === "message.created",
      );
      const userTexts = msgs
        .filter((m) => (m.data as { role?: string }).role === "user")
        .map((m) => JSON.stringify(m.data));
      const assistantTexts = msgs
        .filter((m) => (m.data as { role?: string }).role === "assistant")
        .map((m) => JSON.stringify(m.data));
      expect(userTexts.filter((t) => t.includes("Started in terminal"))).toHaveLength(1);
      expect(assistantTexts.filter((t) => t.includes("Terminal reply ready"))).toHaveLength(1);
      expect(userTexts.filter((t) => t.includes("Continue from client"))).toHaveLength(1);
      expect(
        assistantTexts.filter((t) => t.includes("Fake Pi reply to: Continue from client")),
      ).toHaveLength(1);
    } finally {
      await handle.stop();
      tmp.cleanup();
      sessionsDir.cleanup();
    }
  });
});
