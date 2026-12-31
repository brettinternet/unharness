import { describe, expect, test } from "bun:test";
import { createSseStream, SessionEventLog, UspSessionHub } from "../server/index";
import { parseSseStream, type RawSseFrame } from "../sse-client";

async function collectFrames(
  response: Response,
  count: number,
  timeoutMs = 1500,
): Promise<RawSseFrame[]> {
  if (response.body === null) {
    throw new Error("Expected SSE response body");
  }
  const frames: RawSseFrame[] = [];
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeoutMs);

  try {
    await parseSseStream(
      response.body,
      (frame) => {
        frames.push(frame);
        if (frames.length >= count) {
          abort.abort();
        }
      },
      undefined,
      abort.signal,
    );
  } finally {
    clearTimeout(timer);
  }
  return frames;
}

function parseFrameJson(frame: RawSseFrame | undefined): Record<string, unknown> {
  if (frame === undefined) {
    throw new Error("Expected SSE frame");
  }
  return JSON.parse(frame.data) as Record<string, unknown>;
}

describe("SSE writer with keepalives", () => {
  test("emits : ping keepalives and formats frames cleanly", async () => {
    let closedCount = 0;
    const handle = createSseStream({
      keepaliveIntervalMs: 15,
      onClose: () => {
        closedCount += 1;
      },
    });
    const response = handle.response();
    expect(response.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");

    handle.send("replay.complete", { last_seq: 0 });

    if (response.body === null) {
      throw new Error("Expected SSE stream body");
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let collected = "";
    const deadline = Date.now() + 1000;

    while (!collected.includes(": ping") && Date.now() < deadline) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      collected += decoder.decode(value, { stream: true });
    }

    handle.close();
    await reader.cancel();

    expect(collected).toContain("event: replay.complete\n");
    expect(collected).toContain(": ping\n\n");
    expect(closedCount).toBe(1);
    expect(handle.send("replay.complete", { last_seq: 1 })).toBe(false);
  });
});

describe("SessionEventLog durable/live split, replay, snapshot fallback, resume partials, and read cursors", () => {
  test("replays durable events after <epoch>:<seq>, includes message.partial + latest tool.progress on resume, and falls back to snapshot", async () => {
    let now = Date.parse("2026-12-14T15:04:05.000Z");
    const log = new SessionEventLog({
      id: "main",
      title: "Personal Assistant",
      default: true,
      epoch: "ep_alpha",
      maxRetainedEvents: 3,
      now: () => now,
    });

    log.appendDurable("run.started", { run_id: "run_1", trigger: "user" });
    log.appendDurable("tool.started", {
      tool_call_id: "tc_1",
      name: "search",
      label: "Searching",
      args_preview: "q=weather",
      run_id: "run_1",
    });

    // Live events never allocate seq or advance last_seq.
    log.emitThinkingDelta({ run_id: "run_1", message_id: "msg_1", delta: "Checking " });
    log.emitThinkingDelta({ run_id: "run_1", message_id: "msg_1", delta: "forecast..." });
    log.emitTextDelta({ run_id: "run_1", message_id: "msg_1", delta: "It is " });
    log.emitTextDelta({ run_id: "run_1", message_id: "msg_1", delta: "sunny." });
    log.emitToolProgress({ tool_call_id: "tc_1", run_id: "run_1", text: "10%" });
    log.emitToolProgress({ tool_call_id: "tc_1", run_id: "run_1", text: "80%" });

    expect(log.getLastSeq()).toBe(2);

    // 1. Valid Last-Event-ID replays seq 2, then sends accumulated message.partial, latest tool.progress ("80%"), and replay.complete.
    const resumeResp = log.openStream("ep_alpha:1", { keepaliveIntervalMs: 0 });
    const resumeFrames = await collectFrames(resumeResp, 4);
    expect(resumeFrames.map((f) => f.event)).toEqual([
      "tool.started",
      "message.partial",
      "tool.progress",
      "replay.complete",
    ]);
    expect(resumeFrames[0]?.id).toBe("ep_alpha:2");
    expect(resumeFrames[1]?.id).toBeUndefined();
    expect(parseFrameJson(resumeFrames[1])).toEqual({
      run_id: "run_1",
      message_id: "msg_1",
      parts: [
        { type: "thinking", text: "Checking forecast..." },
        { type: "text", text: "It is sunny." },
      ],
    });
    expect(resumeFrames[2]?.id).toBeUndefined();
    expect(parseFrameJson(resumeFrames[2])).toEqual({
      tool_call_id: "tc_1",
      run_id: "run_1",
      text: "80%",
    });
    expect(resumeFrames[3]?.id).toBeUndefined();
    expect(parseFrameJson(resumeFrames[3])).toEqual({ last_seq: 2 });

    // Completing tool & creating durable message clears live resume partials/progress.
    log.appendDurable("tool.completed", {
      tool_call_id: "tc_1",
      run_id: "run_1",
      status: "ok",
      summary: "Sunny",
    });
    log.appendDurable("message.created", {
      message_id: "msg_1",
      role: "assistant",
      origin: "user",
      parts: [{ type: "text", text: "It is sunny." }],
    });
    // Now last_seq = 4, maxRetainedEvents = 3 => retained seqs are [2, 3, 4] (minRetainedSeq = 2).
    expect(log.getLastSeq()).toBe(4);
    expect(log.getMinRetainedSeq()).toBe(2);

    // 2. Cold start (no Last-Event-ID) -> session.snapshot (with SSE id <epoch>:<last_seq>) + replay.complete.
    const coldResp = log.openStream(null, { keepaliveIntervalMs: 0 });
    const coldFrames = await collectFrames(coldResp, 2);
    expect(coldFrames.map((f) => f.event)).toEqual(["session.snapshot", "replay.complete"]);
    expect(coldFrames[0]?.id).toBe("ep_alpha:4");
    const coldSnap = parseFrameJson(coldFrames[0]);
    expect(coldSnap.epoch).toBe("ep_alpha");
    expect(coldSnap.last_seq).toBe(4);
    expect((coldSnap.events as Array<{ data: { seq: number } }>).map((e) => e.data.seq)).toEqual([
      2, 3, 4,
    ]);

    // 3. Cursor older than retention (seq 0 when minRetainedSeq = 2, so seq 1 was evicted) -> snapshot fallback.
    const evictedResp = log.openStream("ep_alpha:0", { keepaliveIntervalMs: 0 });
    const evictedFrames = await collectFrames(evictedResp, 2);
    expect(evictedFrames[0]?.event).toBe("session.snapshot");

    // Cursor right before minRetainedSeq (seq 1 when retained is [2,3,4]) CAN replay cleanly.
    const boundaryResp = log.openStream("ep_alpha:1", { keepaliveIntervalMs: 0 });
    const boundaryFrames = await collectFrames(boundaryResp, 4);
    expect(boundaryFrames.map((f) => f.event)).toEqual([
      "tool.started",
      "tool.completed",
      "message.created",
      "replay.complete",
    ]);

    // 4. Cursor ahead of log -> snapshot fallback.
    const aheadResp = log.openStream("ep_alpha:999", { keepaliveIntervalMs: 0 });
    const aheadFrames = await collectFrames(aheadResp, 2);
    expect(aheadFrames[0]?.event).toBe("session.snapshot");

    // 5. History paging.
    const page1 = log.getHistory({ limit: 2 });
    expect(page1.events.map((e) => e.data.seq)).toEqual([3, 4]);
    expect(page1.has_more).toBe(true);
    const page2 = log.getHistory({ before_seq: 3, limit: 2 });
    expect(page2.events.map((e) => e.data.seq)).toEqual([2]);
    expect(page2.has_more).toBe(false);

    // 6. Epoch reset -> old epoch triggers snapshot fallback with new epoch.
    now += 1000;
    const newEpoch = log.resetEpoch("ep_beta");
    expect(newEpoch).toBe("ep_beta");
    const epochMismatchResp = log.openStream("ep_alpha:4", { keepaliveIntervalMs: 0 });
    const epochMismatchFrames = await collectFrames(epochMismatchResp, 2);
    expect(epochMismatchFrames[0]?.event).toBe("session.snapshot");
    expect(epochMismatchFrames[0]?.id).toBe("ep_beta:0");

    log.closeAllStreams();
  });

  test("read cursors never advance last_seq and broadcast non-durable session.updated on both streams", async () => {
    const hub = new UspSessionHub();
    const session = hub.createSession({ id: "main", title: "Assistant", default: true });

    // Non-message lifecycle events, user messages, and thinking-only assistant messages do not increment unread_count.
    session.appendDurable("message.created", {
      message_id: "msg_user_1",
      role: "user",
      origin: "user",
      parts: [{ type: "text", text: "Check status" }],
    });
    session.appendDurable("run.started", { run_id: "run_1", trigger: "user" });
    session.appendDurable("message.created", {
      message_id: "msg_think_1",
      run_id: "run_1",
      role: "assistant",
      origin: "user",
      parts: [{ type: "thinking", text: "Inspecting services" }],
    });
    session.appendDurable("tool.started", {
      tool_call_id: "tc_1",
      run_id: "run_1",
      name: "status",
      label: "Check status",
      args_preview: "",
    });
    session.appendDurable("tool.completed", {
      tool_call_id: "tc_1",
      run_id: "run_1",
      status: "ok",
      summary: "",
    });
    session.appendDurable("marker.created", { marker_id: "m1", kind: "context_compacted" });
    expect(session.getSummary().unread_count).toBe(0);

    // Visible assistant/system messages increment unread_count; deleting one decrements it.
    session.appendDurable("message.created", {
      message_id: "msg_asst_1",
      run_id: "run_1",
      role: "assistant",
      origin: "user",
      parts: [{ type: "text", text: "All services healthy." }],
    });
    session.appendDurable("message.created", {
      message_id: "msg_sys_1",
      role: "system",
      origin: "proactive",
      parts: [{ type: "artifact", artifact_id: "art_1" }],
    });
    session.appendDurable("message.created", {
      message_id: "msg_asst_deleted",
      role: "assistant",
      origin: "proactive",
      parts: [{ type: "text", text: "Retracted update" }],
    });
    expect(session.getSummary().unread_count).toBe(3);
    session.appendDurable("message.deleted", {
      message_id: "msg_asst_deleted",
      deleted_by: "user",
    });
    session.appendDurable("run.finished", { run_id: "run_1", status: "completed" });
    const tailSeq = session.getLastSeq();
    expect(tailSeq).toBe(11);
    expect(session.getSummary().unread_count).toBe(2);

    // Open both backend stream and session stream.
    const backendResp = hub.openBackendStream({ keepaliveIntervalMs: 0 });
    const sessionResp = hub.openSessionStream("main", `${session.getEpoch()}:${tailSeq}`, {
      keepaliveIntervalMs: 0,
    });
    if (sessionResp === null) {
      throw new Error("Expected session stream response");
    }

    const backendPromise = collectFrames(backendResp, 4);
    const sessionPromise = collectFrames(sessionResp, 3);

    // Advance read cursor to tailSeq; lower value is ignored.
    expect(session.advanceReadCursor(tailSeq)).toBe(tailSeq);
    expect(session.advanceReadCursor(tailSeq - 1)).toBe(tailSeq);
    expect(session.getLastSeq()).toBe(tailSeq);
    expect(session.getSummary().unread_count).toBe(0);

    // Emit a question to verify attention streaming on GET /events (does not bump unread_count).
    session.appendDurable("question.requested", {
      session_id: "main",
      question_id: "q_1",
      prompt: "Deploy now?",
      options: [
        { id: "yes", label: "Yes" },
        { id: "no", label: "No" },
      ],
      allow_text: false,
    });
    expect(session.getSummary().unread_count).toBe(0);

    const [backendFrames, sessionFrames] = await Promise.all([backendPromise, sessionPromise]);

    // Backend stream: sessions.snapshot -> session.updated (read cursor) -> question.requested -> session.updated.
    expect(backendFrames.map((f) => f.event)).toEqual([
      "sessions.snapshot",
      "session.updated",
      "question.requested",
      "session.updated",
    ]);
    for (const frame of backendFrames) {
      expect(frame.id).toBeUndefined();
    }
    const readCursorUpdate = parseFrameJson(backendFrames[1]);
    expect(readCursorUpdate.read_seq).toBe(tailSeq);
    expect(readCursorUpdate.last_seq).toBe(tailSeq);
    expect(readCursorUpdate.unread_count).toBe(0);

    // Session stream: replay.complete -> session.updated (no id, last_seq unchanged) -> question.requested (durable id seq tailSeq + 1).
    expect(sessionFrames.map((f) => f.event)).toEqual([
      "replay.complete",
      "session.updated",
      "question.requested",
    ]);
    expect(sessionFrames[1]?.id).toBeUndefined();
    expect(parseFrameJson(sessionFrames[1]).last_seq).toBe(tailSeq);
    expect(sessionFrames[2]?.id).toBe(`${session.getEpoch()}:${tailSeq + 1}`);

    hub.closeAllStreams();
  });

  test("hydrates pruned sequence numbers with initialLastSeq/explicit seq and allows background subagents without run_id", () => {
    const log = new SessionEventLog({
      id: "main",
      title: "Main",
      epoch: "ep_hydrated",
      initialLastSeq: 40,
      initialReadSeq: 38,
    });
    expect(log.getLastSeq()).toBe(40);
    expect(log.getReadSeq()).toBe(38);

    const started = log.appendDurable(
      "subagent.started",
      { subagent_id: "sub_bg_1", label: "Deep worker", tier: "deep" },
      { seq: 42 },
    );
    expect(started.data.seq).toBe(42);
    expect(started.data.run_id).toBeUndefined();

    const completed = log.appendDurable("subagent.completed", {
      subagent_id: "sub_bg_1",
      status: "ok",
      summary: "Finished background research",
    });
    expect(completed.data.seq).toBe(43);

    expect(() =>
      log.appendDurable(
        "marker.created",
        { marker_id: "m_bad", kind: "context_compacted" },
        { seq: 43 },
      ),
    ).toThrow(RangeError);
  });

  test("omits superseded message.created payloads on snapshot, history, and replay while keeping message.deleted tombstones and monotonic seq", async () => {
    const log = new SessionEventLog({ id: "main", title: "Main", epoch: "ep_del" });
    log.appendDurable("message.created", {
      message_id: "msg_user_1",
      role: "user",
      origin: "user",
      parts: [{ type: "text", text: "secret user message" }],
    });
    log.appendDurable("message.created", {
      message_id: "msg_asst_1",
      role: "assistant",
      origin: "user",
      parts: [{ type: "text", text: "assistant reply" }],
    });
    log.appendDurable("message.created", {
      message_id: "msg_queued_1",
      role: "user",
      origin: "user",
      disposition: "queued",
      parts: [{ type: "text", text: "queued follow-up" }],
    });

    expect(log.hasMessage("msg_user_1")).toBe(true);
    expect(log.isMessageDeleted("msg_user_1")).toBe(false);
    expect(log.isMessageActivelyQueued("msg_queued_1")).toBe(true);

    log.appendDurable("message.updated", { message_id: "msg_queued_1", status: "canceled" });
    expect(log.isMessageActivelyQueued("msg_queued_1")).toBe(false);

    log.appendDurable("message.deleted", { message_id: "msg_user_1" });
    expect(log.isMessageDeleted("msg_user_1")).toBe(true);
    expect(log.getLastSeq()).toBe(5);

    // Snapshot omits superseded msg_user_1 payload while keeping message.deleted tombstone and seq 5.
    const snap = log.buildSnapshot();
    expect(snap.last_seq).toBe(5);
    expect(
      snap.events.some(
        (ev) =>
          ev.event === "message.created" &&
          "message_id" in ev.data &&
          ev.data.message_id === "msg_user_1",
      ),
    ).toBe(false);
    expect(
      snap.events.some(
        (ev) =>
          ev.event === "message.deleted" &&
          "message_id" in ev.data &&
          ev.data.message_id === "msg_user_1",
      ),
    ).toBe(true);

    // History also omits superseded msg_user_1 while returning remaining events and tombstones.
    const hist = log.getHistory({ limit: 50 });
    expect(hist.events.map((ev) => ev.data.seq)).toEqual([2, 3, 4, 5]);
    expect(hist.events.map((ev) => ev.event)).toEqual([
      "message.created",
      "message.created",
      "message.updated",
      "message.deleted",
    ]);

    // Replay from seq 0 omits superseded seq 1 while sending seq 2..5 + replay.complete (5 frames total).
    const replayRes = log.openStream("ep_del:0");
    const frames = await collectFrames(replayRes, 5);
    expect(frames.at(-1)?.event).toBe("replay.complete");
    expect(frames.filter((f) => f.event !== "replay.complete").map((f) => f.id)).toEqual([
      "ep_del:2",
      "ep_del:3",
      "ep_del:4",
      "ep_del:5",
    ]);
  });
});
