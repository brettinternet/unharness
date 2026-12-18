import { ArtifactCreatedEventSchema, MessageCreatedEventSchema } from "../../schemas/events";
import {
  CreateLiveCallResponseSchema,
  CreateLiveCallWebSocketResponseSchema,
  LIVE_AUDIO_WS_CLOSE_UNAUTHORIZED,
  LIVE_VOICE_CHANNEL,
  LiveAudioServerFrameSchema,
  LiveEndedEventSchema,
  LiveStartedEventSchema,
  LiveStatusEventSchema,
  type LiveVoiceCapability,
  StageLiveCallContextResponseSchema,
} from "../../schemas/live-voice";
import {
  assert,
  assertProblem,
  CheckSkipError,
  type ConformanceContext,
  generateUuidV7,
  openCollectedStream,
  parseFrameJson,
} from "../context";

const SAMPLE_SDP_OFFER = [
  "v=0",
  "o=- 0 2 IN IP4 127.0.0.1",
  "s=usp-conformance",
  "t=0 0",
  "m=audio 9 UDP/TLS/RTP/SAVPF 111",
  "a=rtpmap:111 opus/48000/2",
  "",
].join("\r\n");

function getLiveVoiceCapability(ctx: ConformanceContext): LiveVoiceCapability | null {
  const cap = ctx.info?.capabilities.live_voice;
  if (cap === undefined || cap === false) {
    return null;
  }
  return cap;
}

function toWebSocketUrl(baseUrl: string, path: string): string {
  const url = new URL(path, `${baseUrl}/`);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.toString();
}

function openWsWithHeaders(url: string, headers: Record<string, string>): WebSocket {
  const WS = WebSocket as unknown as new (
    url: string,
    opts?: { headers?: Record<string, string> },
  ) => WebSocket;
  return new WS(url, { headers });
}

function waitForWsClose(
  ws: WebSocket,
  timeoutMs: number,
): Promise<{ code: number; reason: string }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      try {
        ws.close();
      } catch {
        // Ignore
      }
      reject(new Error(`Timed out after ${timeoutMs}ms waiting for WebSocket close`));
    }, timeoutMs);

    ws.addEventListener(
      "close",
      (ev) => {
        clearTimeout(timer);
        resolve({ code: ev.code, reason: ev.reason });
      },
      { once: true },
    );
    ws.addEventListener(
      "error",
      () => {
        // Close event follows on rejected upgrades; if not, timer catches it.
      },
      { once: true },
    );
  });
}

function waitForWsOpen(ws: WebSocket, timeoutMs: number): Promise<void> {
  if (ws.readyState === WebSocket.OPEN) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      try {
        ws.close();
      } catch {
        // Ignore
      }
      reject(new Error(`Timed out after ${timeoutMs}ms waiting for WebSocket open`));
    }, timeoutMs);

    ws.addEventListener(
      "open",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
    ws.addEventListener(
      "close",
      (ev) => {
        clearTimeout(timer);
        reject(new Error(`WebSocket closed before open (code ${ev.code})`));
      },
      { once: true },
    );
  });
}

function waitForWsTextMessage(ws: WebSocket, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out after ${timeoutMs}ms waiting for WebSocket text message`));
    }, timeoutMs);

    const onMessage = (ev: MessageEvent) => {
      if (typeof ev.data === "string") {
        clearTimeout(timer);
        ws.removeEventListener("message", onMessage);
        resolve(ev.data);
      }
    };
    ws.addEventListener("message", onMessage);
  });
}

function buildCreateCallBody(
  transport: "webrtc" | "websocket",
  voice?: string,
): Record<string, unknown> {
  if (transport === "webrtc") {
    return {
      idempotency_key: generateUuidV7(),
      transport: "webrtc",
      sdp_offer: SAMPLE_SDP_OFFER,
      ...(voice !== undefined ? { voice } : {}),
    };
  }
  return {
    idempotency_key: generateUuidV7(),
    transport: "websocket",
    ...(voice !== undefined ? { voice } : {}),
  };
}

export async function runLiveVoiceChecks(ctx: ConformanceContext): Promise<void> {
  await ctx.recordCheck(
    "live_voice.lifecycle_auth",
    "Live Voice HTTP lifecycle routes enforce auth, read+send scopes, and cookie Origin CSRF checks",
    async () => {
      const cap = getLiveVoiceCapability(ctx);
      if (cap === null) {
        throw new CheckSkipError("Backend does not advertise live_voice capability");
      }

      const encodedSession = encodeURIComponent(ctx.sessionId);
      const callsPath = `/sessions/${encodedSession}/live/calls`;
      const primaryTransport = cap.transports[0] ?? "websocket";

      // 1. Unauthenticated -> 401 unauthorized
      const unauthRes = await fetch(ctx.apiUrl(callsPath), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildCreateCallBody(primaryTransport, cap.default_voice)),
      });
      await assertProblem(unauthRes, 401, "unauthorized", "unauthenticated POST /live/calls");

      // 2. Scope enforcement: requires BOTH read and send
      const checkedScopes: string[] = [];
      if (ctx.readOnlyToken !== null) {
        const readOnlyRes = await fetch(ctx.apiUrl(callsPath), {
          method: "POST",
          headers: {
            Authorization: `Bearer ${ctx.readOnlyToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(buildCreateCallBody(primaryTransport, cap.default_voice)),
        });
        await assertProblem(readOnlyRes, 403, "forbidden", "read-only POST /live/calls");
        checkedScopes.push("read-only");
      }
      if (ctx.sendOnlyToken !== null) {
        const sendOnlyRes = await fetch(ctx.apiUrl(callsPath), {
          method: "POST",
          headers: {
            Authorization: `Bearer ${ctx.sendOnlyToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(buildCreateCallBody(primaryTransport, cap.default_voice)),
        });
        await assertProblem(sendOnlyRes, 403, "forbidden", "send-only POST /live/calls");
        checkedScopes.push("send-only");
      }

      // 3. Cookie Origin CSRF check (when mintPairingCode is available)
      if (ctx.options.mintPairingCode !== undefined) {
        const cookieMinted = await ctx.options.mintPairingCode({
          scopes: ["read", "send", "approve"],
        });
        const pairRes = await fetch(ctx.apiUrl("/pair"), {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: ctx.secureOrigin,
            "Sec-Fetch-Site": "same-origin",
          },
          body: JSON.stringify({
            code: cookieMinted.code,
            device_name: "Conformance Live Voice Cookie Device",
            credential: "cookie",
          }),
        });
        assert(pairRes.status === 200, `Cookie pair failed: HTTP ${pairRes.status}`);
        const cookieHeader = (pairRes.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
        assert(cookieHeader.length > 0, "Cookie pair did not return Set-Cookie header");

        try {
          const badOriginRes = await fetch(ctx.apiUrl(callsPath), {
            method: "POST",
            headers: {
              Cookie: cookieHeader,
              Origin: "https://sibling-evil.example.test",
              "Content-Type": "application/json",
            },
            body: JSON.stringify(buildCreateCallBody(primaryTransport, cap.default_voice)),
          });
          await assertProblem(
            badOriginRes,
            403,
            "forbidden",
            "cookie Origin mismatch on POST /live/calls",
          );
        } finally {
          await fetch(ctx.apiUrl("/devices/current"), {
            method: "DELETE",
            headers: {
              Cookie: cookieHeader,
              Origin: ctx.secureOrigin,
              "Sec-Fetch-Site": "same-origin",
            },
          }).catch(() => {});
        }
      }

      const scopeDetail =
        checkedScopes.length > 0 ? ` (rejected scopes: ${checkedScopes.join(", ")})` : "";
      return `Verified 401/403 auth, scope, and Origin enforcement on Live Voice lifecycle routes${scopeDetail}`;
    },
  );

  await ctx.recordCheck(
    "live_voice.websocket_audio_security",
    "WebSocket audio enforces Origin, 5s unauthenticated timeout (4401), single-use audio_ticket, expiry, and ready/ping/PCM16 framing",
    async () => {
      const cap = getLiveVoiceCapability(ctx);
      if (cap === null || !cap.transports.includes("websocket")) {
        throw new CheckSkipError("Backend does not advertise live_voice websocket transport");
      }

      const encodedSession = encodeURIComponent(ctx.sessionId);
      const createRes = await fetch(ctx.apiUrl(`/sessions/${encodedSession}/live/calls`), {
        method: "POST",
        headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify(buildCreateCallBody("websocket", cap.default_voice)),
      });
      assert(createRes.status === 201, `POST /live/calls (websocket) returned ${createRes.status}`);
      const created = CreateLiveCallWebSocketResponseSchema.parse(await createRes.json());
      const wsUrl = toWebSocketUrl(ctx.normalizedBaseUrl, created.audio_path);

      try {
        // 1. Mismatched Origin on WS Upgrade must fail closed
        const badOriginWs = openWsWithHeaders(wsUrl, { Origin: "https://evil.example.test" });
        const badOriginClose = await waitForWsClose(badOriginWs, ctx.timeoutMs);
        assert(
          badOriginClose.code !== 1000,
          `Expected non-1000 close for bad Origin upgrade, got ${badOriginClose.code}`,
        );

        // 2. Unauthenticated socket timeout (~5s) closes with 4401
        const timeoutWs = openWsWithHeaders(wsUrl, { Origin: ctx.secureOrigin });
        await waitForWsOpen(timeoutWs, ctx.timeoutMs);
        const timeoutClose = await waitForWsClose(timeoutWs, 7_000);
        assert(
          timeoutClose.code === LIVE_AUDIO_WS_CLOSE_UNAUTHORIZED,
          `Expected 4401 on unauthenticated timeout, got ${timeoutClose.code}`,
        );

        // 3. Invalid audio_ticket closes with 4401
        const badTicketWs = openWsWithHeaders(wsUrl, { Origin: ctx.secureOrigin });
        await waitForWsOpen(badTicketWs, ctx.timeoutMs);
        badTicketWs.send(
          JSON.stringify({
            type: "auth",
            ticket: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
          }),
        );
        const badTicketClose = await waitForWsClose(badTicketWs, ctx.timeoutMs);
        assert(
          badTicketClose.code === LIVE_AUDIO_WS_CLOSE_UNAUTHORIZED,
          `Expected 4401 on invalid ticket, got ${badTicketClose.code}`,
        );

        // 4. Expired audio_ticket (when programmatic helper is available) closes with 4401
        let checkedExpiry = false;
        if (ctx.options.createExpiredAudioTicket !== undefined) {
          const expiredTicket = await ctx.options.createExpiredAudioTicket({
            sessionId: ctx.sessionId,
            callId: created.call_id,
            deviceId: ctx.primaryDeviceId,
          });
          const expiredWs = openWsWithHeaders(wsUrl, { Origin: ctx.secureOrigin });
          await waitForWsOpen(expiredWs, ctx.timeoutMs);
          expiredWs.send(JSON.stringify({ type: "auth", ticket: expiredTicket }));
          const expiredClose = await waitForWsClose(expiredWs, ctx.timeoutMs);
          assert(
            expiredClose.code === LIVE_AUDIO_WS_CLOSE_UNAUTHORIZED,
            `Expected 4401 on expired ticket, got ${expiredClose.code}`,
          );
          checkedExpiry = true;
        }

        // 5. Valid ticket -> ready + ping/pong + binary PCM16
        const validWs = openWsWithHeaders(wsUrl, { Origin: ctx.secureOrigin });
        await waitForWsOpen(validWs, ctx.timeoutMs);
        const readyPromise = waitForWsTextMessage(validWs, ctx.timeoutMs);
        validWs.send(JSON.stringify({ type: "auth", ticket: created.audio_ticket }));
        const readyFrame = LiveAudioServerFrameSchema.parse(JSON.parse(await readyPromise));
        assert(readyFrame.type === "ready", `Expected ready frame, got ${readyFrame.type}`);
        assert(readyFrame.call_id === created.call_id, "ready frame call_id mismatch");

        const pongPromise = waitForWsTextMessage(validWs, ctx.timeoutMs);
        const pingTs = new Date().toISOString();
        validWs.send(JSON.stringify({ type: "ping", ts: pingTs }));
        const pongFrame = LiveAudioServerFrameSchema.parse(JSON.parse(await pongPromise));
        assert(pongFrame.type === "pong", `Expected pong frame, got ${pongFrame.type}`);

        // Send 10ms of silent PCM16
        validWs.send(new Uint8Array(480));

        // 6. Single-use ticket replay MUST close with 4401
        const replayWs = openWsWithHeaders(wsUrl, { Origin: ctx.secureOrigin });
        await waitForWsOpen(replayWs, ctx.timeoutMs);
        replayWs.send(JSON.stringify({ type: "auth", ticket: created.audio_ticket }));
        const replayClose = await waitForWsClose(replayWs, ctx.timeoutMs);
        assert(
          replayClose.code === LIVE_AUDIO_WS_CLOSE_UNAUTHORIZED,
          `Expected 4401 on reused audio_ticket, got ${replayClose.code}`,
        );

        validWs.close(1000, "conformance_done");

        return `Verified Origin rejection, 5s unauth timeout (4401), single-use ticket${checkedExpiry ? ", expiry (4401)" : ""}, ready/pong, and PCM16 framing`;
      } finally {
        await fetch(
          ctx.apiUrl(
            `/sessions/${encodedSession}/live/calls/${encodeURIComponent(created.call_id)}`,
          ),
          { method: "DELETE", headers: ctx.bearerHeaders() },
        ).catch(() => {});
      }
    },
  );

  await ctx.recordCheck(
    "live_voice.transfer_reconnect_and_trace",
    "Live Voice supports single-call transfer, SSE reconnect state mirroring, context staging, and durable call-end transcript trace",
    async () => {
      const cap = getLiveVoiceCapability(ctx);
      if (cap === null) {
        throw new CheckSkipError("Backend does not advertise live_voice capability");
      }

      const encodedSession = encodeURIComponent(ctx.sessionId);
      const firstTransport = cap.transports[0] ?? "websocket";
      const secondTransport = cap.transports[1] ?? firstTransport;

      const liveStream = await openCollectedStream(
        ctx.apiUrl(`/sessions/${encodedSession}/events`),
        ctx.bearerHeaders(),
        ctx.timeoutMs,
      );

      let call1Id = "";
      let call2Id = "";

      try {
        await liveStream.waitFor(
          (f) => f.event === "replay.complete",
          "live-voice replay.complete",
        );
        const startCount = liveStream.frames.length;

        // 1. Start call 1
        const res1 = await fetch(ctx.apiUrl(`/sessions/${encodedSession}/live/calls`), {
          method: "POST",
          headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify(buildCreateCallBody(firstTransport, cap.default_voice)),
        });
        assert(res1.status === 201, `Start call 1 returned HTTP ${res1.status}`);
        const call1 = CreateLiveCallResponseSchema.parse(await res1.json());
        call1Id = call1.call_id;

        const started1Frame = await liveStream.waitFor((f) => {
          if (liveStream.frames.indexOf(f) < startCount || f.event !== "live.started") return false;
          const parsed = LiveStartedEventSchema.safeParse(parseFrameJson(f));
          return parsed.success && parsed.data.call_id === call1Id;
        }, "call 1 live.started");
        assert(started1Frame.id === undefined, "live.started must be ephemeral (no SSE id)");

        // 2. Reconnect state: fresh SSE stream while call 1 is active must emit live.started + live.status before replay.complete
        const reconnectStream = await openCollectedStream(
          ctx.apiUrl(`/sessions/${encodedSession}/events`),
          ctx.bearerHeaders(),
          ctx.timeoutMs,
        );
        try {
          const replayComplete = await reconnectStream.waitFor(
            (f) => f.event === "replay.complete",
            "reconnect replay.complete",
          );
          const beforeComplete = reconnectStream.frames.slice(
            0,
            reconnectStream.frames.indexOf(replayComplete),
          );
          const mirroredStart = beforeComplete.find(
            (f) =>
              f.event === "live.started" &&
              LiveStartedEventSchema.safeParse(parseFrameJson(f)).data?.call_id === call1Id,
          );
          const mirroredStatus = beforeComplete.find(
            (f) =>
              f.event === "live.status" &&
              LiveStatusEventSchema.safeParse(parseFrameJson(f)).data?.call_id === call1Id,
          );
          assert(
            mirroredStart !== undefined,
            "Reconnect stream missing live.started before replay.complete",
          );
          assert(
            mirroredStatus !== undefined,
            "Reconnect stream missing live.status before replay.complete",
          );
          assert(mirroredStart.id === undefined, "Reconnected live.started must have no SSE id");
          assert(mirroredStatus.id === undefined, "Reconnected live.status must have no SSE id");
        } finally {
          reconnectStream.close();
        }

        // 3. Context staging, composer presence, and unstaging (when advertised)
        if (cap.context_staging === true) {
          const presenceRes = await fetch(
            ctx.apiUrl(
              `/sessions/${encodedSession}/live/calls/${encodeURIComponent(call1Id)}/composer`,
            ),
            {
              method: "PUT",
              headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
              body: JSON.stringify({
                has_text: true,
                char_count: 32,
                line_count: 2,
                has_urls: false,
                attachment_count: 0,
              }),
            },
          );
          assert(
            presenceRes.status === 204,
            `PUT /live/calls/:id/composer returned ${presenceRes.status}`,
          );

          const stageRes = await fetch(
            ctx.apiUrl(
              `/sessions/${encodedSession}/live/calls/${encodeURIComponent(call1Id)}/context`,
            ),
            {
              method: "POST",
              headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
              body: JSON.stringify({
                idempotency_key: generateUuidV7(),
                text: "Conformance staged context note",
              }),
            },
          );
          assert(
            stageRes.status === 202,
            `POST /live/calls/:id/context returned ${stageRes.status}`,
          );
          const staged = StageLiveCallContextResponseSchema.parse(await stageRes.json());
          assert(staged.call_id === call1Id, "staged context call_id mismatch");
          assert(
            typeof staged.staged_id === "string" && staged.staged_id.length > 0,
            "staged context missing staged_id",
          );

          const unstageRes = await fetch(
            ctx.apiUrl(
              `/sessions/${encodedSession}/live/calls/${encodeURIComponent(call1Id)}/context/${encodeURIComponent(staged.staged_id)}`,
            ),
            {
              method: "DELETE",
              headers: ctx.bearerHeaders(),
            },
          );
          assert(
            unstageRes.status === 204,
            `DELETE /live/calls/:id/context/:staged_id returned ${unstageRes.status}`,
          );
        }

        // 4. Single-call transfer: start call 2 while call 1 is active
        const res2 = await fetch(ctx.apiUrl(`/sessions/${encodedSession}/live/calls`), {
          method: "POST",
          headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify(buildCreateCallBody(secondTransport, cap.default_voice)),
        });
        assert(res2.status === 201, `Transfer call 2 returned HTTP ${res2.status}`);
        const call2 = CreateLiveCallResponseSchema.parse(await res2.json());
        call2Id = call2.call_id;

        const transferredFrame = await liveStream.waitFor((f) => {
          if (liveStream.frames.indexOf(f) < startCount || f.event !== "live.ended") return false;
          const parsed = LiveEndedEventSchema.safeParse(parseFrameJson(f));
          return (
            parsed.success &&
            parsed.data.call_id === call1Id &&
            parsed.data.reason === "transferred"
          );
        }, "call 1 live.ended (transferred)");
        assert(transferredFrame.id === undefined, "live.ended must be ephemeral (no SSE id)");

        await liveStream.waitFor((f) => {
          if (liveStream.frames.indexOf(f) < startCount || f.event !== "live.started") return false;
          const parsed = LiveStartedEventSchema.safeParse(parseFrameJson(f));
          return parsed.success && parsed.data.call_id === call2Id;
        }, "call 2 live.started");

        // 5. End call 2 -> 204 + idempotent repeat 204 + durable transcript artifact + system message
        const delPath = `/sessions/${encodedSession}/live/calls/${encodeURIComponent(call2Id)}`;
        const delRes = await fetch(ctx.apiUrl(delPath), {
          method: "DELETE",
          headers: ctx.bearerHeaders(),
        });
        assert(delRes.status === 204, `DELETE /live/calls/:id returned HTTP ${delRes.status}`);

        const repeatDelRes = await fetch(ctx.apiUrl(delPath), {
          method: "DELETE",
          headers: ctx.bearerHeaders(),
        });
        assert(
          repeatDelRes.status === 204,
          `Idempotent repeat DELETE /live/calls/:id returned HTTP ${repeatDelRes.status}`,
        );

        await liveStream.waitFor((f) => {
          if (liveStream.frames.indexOf(f) < startCount || f.event !== "live.ended") return false;
          const parsed = LiveEndedEventSchema.safeParse(parseFrameJson(f));
          return (
            parsed.success && parsed.data.call_id === call2Id && parsed.data.reason === "ended"
          );
        }, "call 2 live.ended (ended)");

        const artifactFrame = await liveStream.waitFor((f) => {
          if (liveStream.frames.indexOf(f) < startCount || f.event !== "artifact.created") {
            return false;
          }
          const parsed = ArtifactCreatedEventSchema.safeParse(parseFrameJson(f));
          return parsed.success && parsed.data.kind === "markdown";
        }, "durable transcript artifact.created");
        assert(artifactFrame.id !== undefined, "artifact.created must be durable (carry SSE id)");
        const artifact = ArtifactCreatedEventSchema.parse(parseFrameJson(artifactFrame));

        const summaryMsgFrame = await liveStream.waitFor((f) => {
          if (liveStream.frames.indexOf(f) < startCount || f.event !== "message.created") {
            return false;
          }
          const parsed = MessageCreatedEventSchema.safeParse(parseFrameJson(f));
          if (!parsed.success) return false;
          return (
            parsed.data.role === "system" &&
            parsed.data.channel === LIVE_VOICE_CHANNEL &&
            parsed.data.parts.some(
              (p) => p.type === "artifact" && p.artifact_id === artifact.artifact_id,
            )
          );
        }, "durable call-end system message.created");
        assert(
          summaryMsgFrame.id !== undefined,
          "call-end message.created must be durable (carry SSE id)",
        );

        return `Verified transfer (${firstTransport} -> ${secondTransport}), reconnect mirroring, and durable transcript trace (${artifact.artifact_id})`;
      } finally {
        if (call2Id.length > 0) {
          await fetch(
            ctx.apiUrl(`/sessions/${encodedSession}/live/calls/${encodeURIComponent(call2Id)}`),
            { method: "DELETE", headers: ctx.bearerHeaders() },
          ).catch(() => {});
        } else if (call1Id.length > 0) {
          await fetch(
            ctx.apiUrl(`/sessions/${encodedSession}/live/calls/${encodeURIComponent(call1Id)}`),
            { method: "DELETE", headers: ctx.bearerHeaders() },
          ).catch(() => {});
        }
        liveStream.close();
      }
    },
  );
}
