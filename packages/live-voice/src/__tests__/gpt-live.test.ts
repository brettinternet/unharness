import { describe, expect, test } from "bun:test";
import { type AdapterWebSocketLike, GptLiveProvider, type LiveProviderEvent } from "../index";

class RecordedFixtureSocket implements AdapterWebSocketLike {
  readyState = 1;
  readonly sent: string[] = [];
  closedWith: { code?: number; reason?: string } | null = null;
  private readonly handlers = {
    open: new Set<() => void>(),
    message: new Set<(ev: { data: unknown }) => void>(),
    close: new Set<(ev: { code?: number; reason?: string }) => void>(),
    error: new Set<(ev: unknown) => void>(),
  };

  send(data: string): void {
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    this.readyState = 3;
    this.closedWith = { code, reason };
    for (const fn of this.handlers.close) {
      fn({ code, reason });
    }
  }

  addEventListener(type: "open", listener: () => void): void;
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  addEventListener(
    type: "close",
    listener: (event: { code?: number; reason?: string }) => void,
  ): void;
  addEventListener(type: "error", listener: (event: unknown) => void): void;
  addEventListener(type: string, listener: (...args: never[]) => void): void {
    if (type === "open") this.handlers.open.add(listener as () => void);
    else if (type === "message")
      this.handlers.message.add(listener as (ev: { data: unknown }) => void);
    else if (type === "close")
      this.handlers.close.add(listener as (ev: { code?: number; reason?: string }) => void);
    else if (type === "error") this.handlers.error.add(listener as (ev: unknown) => void);
  }

  emitFixture(payload: Record<string, unknown>): void {
    const raw = JSON.stringify(payload);
    for (const fn of this.handlers.message) {
      fn({ data: raw });
    }
  }
}

describe("GptLiveProvider (recorded-fixture tests)", () => {
  test("exchanges SDP via POST /v1/live/sessions, attaches sideband, maps commentary/speakable channels, and deduplicates 3-second replay by event_id", async () => {
    let clockMs = 10_000;
    const fetchCalls: Array<{ url: string; auth: string | null; body: Record<string, unknown> }> =
      [];
    const wsCalls: Array<{ url: string; headers: Record<string, string> }> = [];
    const socket = new RecordedFixtureSocket();

    const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      fetchCalls.push({
        url: String(input),
        auth: headers.get("authorization"),
        body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
      });
      return new Response(
        JSON.stringify({
          session: { id: "live_call_abc123" },
          transport: {
            type: "webrtc",
            sdp: "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=gpt-live\r\nt=0 0\r\n",
          },
        }),
        { status: 201, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const provider = new GptLiveProvider({
      apiKey: "test-key-synthetic",
      baseUrl: "https://api.openai.com",
      model: "gpt-live-preview",
      fetch: mockFetch,
      createWebSocket: (url, opts) => {
        wsCalls.push({ url, headers: opts.headers });
        return socket;
      },
      now: () => clockMs,
    });

    const result = await provider.startWebRtcCall({
      sdpOffer: "v=0\r\no=- 0 2 IN IP4 127.0.0.1\r\ns=browser\r\nt=0 0\r\n",
      instructions: "Be concise.",
      voice: "ash",
      sessionId: "main",
    });

    expect(result.providerCallId).toBe("live_call_abc123");
    expect(result.sdpAnswer).toContain("s=gpt-live");
    expect(fetchCalls[0]?.url).toBe("https://api.openai.com/v1/live/sessions");
    expect(fetchCalls[0]?.auth).toBe("Bearer test-key-synthetic");
    expect(fetchCalls[0]?.body).toEqual({
      session: {
        model: "gpt-live-preview",
        instructions: "Be concise.",
        audio: { output: { voice: "ash" } },
      },
      transport: {
        type: "webrtc",
        sdp: "v=0\r\no=- 0 2 IN IP4 127.0.0.1\r\ns=browser\r\nt=0 0\r\n",
      },
    });
    expect(wsCalls[0]?.url).toBe("wss://api.openai.com/v1/live/sessions/live_call_abc123/attach");
    expect(wsCalls[0]?.headers.Authorization).toBe("Bearer test-key-synthetic");

    // Verify channel wire naming:
    // controller silent `commentary` -> `session.thinking.append`
    // controller `speakable` -> `session.commentary.append`
    await result.session.appendContext({
      channel: "commentary",
      text: "Tool started: calendar_list",
      correlationId: "tc_1",
    });
    await result.session.appendContext({
      channel: "speakable",
      text: "Your 2pm meeting moved to 3pm.",
      correlationId: "msg_1",
    });

    const sentPayloads = socket.sent.map((raw) => JSON.parse(raw) as Record<string, unknown>);
    expect(sentPayloads[0]).toEqual({
      type: "session.thinking.append",
      delegation_id: null,
      content: "Tool started: calendar_list",
      event_id: "tc_1",
    });
    expect(sentPayloads[1]).toEqual({
      type: "session.commentary.append",
      delegation_id: null,
      content: "Your 2pm meeting moved to 3pm.",
      event_id: "msg_1",
    });

    // Verify 3-second replay deduplication by `event_id` and normalized event emission
    const events: LiveProviderEvent[] = [];
    result.session.onEvent((ev) => events.push(ev));

    socket.emitFixture({
      event_id: "evt_001",
      type: "input.transcript.completed",
      turn_id: "turn_1",
      transcript: "Check my inbox",
    });
    // Replayed duplicate within 3-second window -> MUST be dropped
    clockMs += 1_500;
    socket.emitFixture({
      event_id: "evt_001",
      type: "input.transcript.completed",
      turn_id: "turn_1",
      transcript: "Check my inbox",
    });
    // Distinct action event -> normalized
    socket.emitFixture({
      event_id: "evt_002",
      type: "session.action",
      turn_id: "turn_1",
      name: "delegate",
      arguments: JSON.stringify({ task: "Check inbox for urgent emails", mode: "steer" }),
    });
    socket.emitFixture({
      event_id: "evt_003",
      type: "response.done",
      turn_id: "turn_1",
    });

    expect(events).toEqual([
      {
        type: "input_transcript",
        text: "Check my inbox",
        finalized: true,
        turnId: "turn_1",
      },
      {
        type: "action",
        action: { kind: "delegate", task: "Check inbox for urgent emails", mode: "steer" },
        turnId: "turn_1",
      },
      {
        type: "turn_done",
        turnId: "turn_1",
      },
    ]);

    await result.session.close("ended");
    expect(socket.closedWith?.code).toBe(1000);
  });
});
