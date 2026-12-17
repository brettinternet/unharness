import { describe, expect, test } from "bun:test";
import { parseSseStream, type RawSseFrame } from "../index";
import {
  type AudioTicketRecord,
  InMemoryAudioTicketStore,
  LiveAudioTicketManager,
  LiveCallRegistry,
  SessionEventLog,
  validateWebSocketOrigin,
} from "../server";

describe("LiveAudioTicketManager", () => {
  test("mints 256-bit tickets stored only as SHA-256 hashes, enforces single-use atomically, and checks expiry + binding", async () => {
    let nowMs = Date.parse("2026-12-17T20:00:00.000Z");
    const saved: AudioTicketRecord[] = [];
    const inner = new InMemoryAudioTicketStore();
    const store = {
      save(record: AudioTicketRecord) {
        saved.push(record);
        inner.save(record);
      },
      consume: (hash: string) => inner.consume(hash),
      revokeForCall: (callId: string) => inner.revokeForCall(callId),
      pruneExpired: (t: number) => inner.pruneExpired(t),
    };

    const manager = new LiveAudioTicketManager({ store, now: () => nowMs });
    const issued = await manager.issue({
      sessionId: "main",
      callId: "call_01",
      deviceId: "dev_01",
    });

    // 256-bit unpadded base64url is 43 chars; plaintext must never be stored
    expect(issued.ticket).toHaveLength(43);
    expect(saved).toHaveLength(1);
    expect(saved[0]?.ticket_hash).toHaveLength(64);
    expect(saved[0]?.ticket_hash).not.toBe(issued.ticket);
    expect(issued.expires_at_ms - nowMs).toBe(30_000);

    // Concurrent verification attempts succeed at most once
    const attempts = await Promise.all(
      Array.from({ length: 10 }, () =>
        manager.verifyAndConsume({
          ticket: issued.ticket,
          sessionId: "main",
          callId: "call_01",
        }),
      ),
    );
    expect(attempts.filter((a) => a.ok)).toHaveLength(1);
    expect(attempts.filter((a) => !a.ok)).toHaveLength(9);

    // Expiry check (30s TTL)
    const expiring = await manager.issue({
      sessionId: "main",
      callId: "call_02",
      deviceId: "dev_01",
    });
    nowMs += 30_000;
    const expiredResult = await manager.verifyAndConsume({
      ticket: expiring.ticket,
      sessionId: "main",
      callId: "call_02",
    });
    expect(expiredResult).toEqual({ ok: false, reason: "expired" });

    // Session/call binding mismatch consumes and rejects
    const bound = await manager.issue({
      sessionId: "main",
      callId: "call_03",
      deviceId: "dev_01",
    });
    const mismatchResult = await manager.verifyAndConsume({
      ticket: bound.ticket,
      sessionId: "main",
      callId: "call_other",
    });
    expect(mismatchResult).toEqual({ ok: false, reason: "mismatch" });
    // Second attempt after mismatch must also fail (consumed)
    const replayAfterMismatch = await manager.verifyAndConsume({
      ticket: bound.ticket,
      sessionId: "main",
      callId: "call_03",
    });
    expect(replayAfterMismatch).toEqual({ ok: false, reason: "invalid" });
  });
});

describe("validateWebSocketOrigin", () => {
  test("fails closed on missing Origin, mismatched Origin, or cross-site Sec-Fetch-Site", () => {
    const allowed = ["https://agent.example.ts.net"];

    const missing = new Request(
      "https://agent.example.ts.net/usp/v1/sessions/main/live/calls/c1/audio",
    );
    expect(validateWebSocketOrigin(missing, allowed).ok).toBe(false);

    const wrongOrigin = new Request(
      "https://agent.example.ts.net/usp/v1/sessions/main/live/calls/c1/audio",
      { headers: { Origin: "https://other.example.ts.net" } },
    );
    expect(validateWebSocketOrigin(wrongOrigin, allowed).ok).toBe(false);

    const crossSite = new Request(
      "https://agent.example.ts.net/usp/v1/sessions/main/live/calls/c1/audio",
      {
        headers: {
          Origin: "https://agent.example.ts.net",
          "Sec-Fetch-Site": "same-site",
        },
      },
    );
    expect(validateWebSocketOrigin(crossSite, allowed).ok).toBe(false);

    const valid = new Request(
      "https://agent.example.ts.net/usp/v1/sessions/main/live/calls/c1/audio",
      {
        headers: {
          Origin: "https://agent.example.ts.net",
          "Sec-Fetch-Site": "same-origin",
        },
      },
    );
    expect(validateWebSocketOrigin(valid, allowed)).toEqual({
      ok: true,
      origin: "https://agent.example.ts.net",
    });
  });
});

describe("LiveCallRegistry", () => {
  test("enforces single active call per session, supports transfer, and ignores stale end calls", () => {
    const registry = new LiveCallRegistry();

    const first = registry.startOrTransfer({
      callId: "call_1",
      sessionId: "main",
      deviceId: "dev_phone",
      transport: "websocket",
      voice: "ash",
    });
    expect(first.previous).toBeNull();
    expect(registry.getActive("main")?.call_id).toBe("call_1");

    const transferred = registry.startOrTransfer({
      callId: "call_2",
      sessionId: "main",
      deviceId: "dev_desktop",
      transport: "webrtc",
    });
    expect(transferred.previous?.call_id).toBe("call_1");
    expect(registry.getActive("main")?.call_id).toBe("call_2");

    // Late teardown for the displaced call must NOT clobber the active call
    expect(registry.end("call_1")).toBeNull();
    expect(registry.getActive("main")?.call_id).toBe("call_2");

    expect(
      registry.updateStatus("call_2", {
        call_id: "call_2",
        phase: "listening",
        queued_delegations: 1,
        active_background_count: 0,
      }),
    ).toBe(true);
    expect(registry.getActive("main")?.status.phase).toBe("listening");

    expect(registry.end("call_2")?.call_id).toBe("call_2");
    expect(registry.getActive("main")).toBeNull();
  });
});

describe("SessionEventLog Live Voice ephemeral events and reconnect mirroring", () => {
  test("re-emits live.started and latest live.status before replay.complete without allocating seq", async () => {
    const log = new SessionEventLog({ id: "main", title: "Main", epoch: "ep_lv" });
    log.emitLiveStarted({
      call_id: "call_1",
      device_id: "dev_1",
      transport: "websocket",
      voice: "ash",
    });
    log.emitLiveStatus({
      call_id: "call_1",
      phase: "listening",
      queued_delegations: 0,
      active_background_count: 1,
      muted: false,
    });
    log.emitLiveTranscript({
      call_id: "call_1",
      role: "user",
      text: "Check my calendar",
      finalized: true,
      turn_id: "turn_1",
    });

    // Ephemeral live.* events never advance last_seq
    expect(log.getLastSeq()).toBe(0);

    const controller = new AbortController();
    const response = log.openStream(null, { keepaliveIntervalMs: 0, signal: controller.signal });
    if (response.body === null) throw new Error("Expected SSE response body");
    const frames: RawSseFrame[] = [];
    try {
      await parseSseStream(
        response.body,
        (frame) => {
          frames.push(frame);
          if (frame.event === "replay.complete") {
            controller.abort();
          }
        },
        undefined,
        controller.signal,
      );
    } catch {
      // Expected abort on replay.complete
    }

    const events = frames.map((f) => f.event);
    expect(events).toEqual(["session.snapshot", "live.started", "live.status", "replay.complete"]);
    // live.started and live.status must have no SSE id
    expect(frames[1]?.id).toBeUndefined();
    expect(frames[2]?.id).toBeUndefined();
    expect(JSON.parse(frames[2]?.data ?? "{}")).toMatchObject({
      call_id: "call_1",
      phase: "listening",
      active_background_count: 1,
    });

    // After live.ended, reconnect no longer emits live.started/live.status
    log.emitLiveEnded({ call_id: "call_1", reason: "ended" });
    expect(log.getActiveLiveCallState()).toBeNull();
  });
});
