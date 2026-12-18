import type { LiveVoiceTransport } from "@unharness/protocol";
import type {
  AppendLiveContextInput,
  LiveProviderEvent,
  LiveProviderSession,
  LiveVoiceProvider,
  StartWebRtcCallInput,
  StartWebRtcCallResult,
} from "../provider";
import {
  type AdapterWebSocketFactory,
  type AdapterWebSocketLike,
  defaultCreateWebSocket,
  parseProviderAction,
  waitForSocketOpen,
} from "./shared";

export type { AdapterWebSocketFactory, AdapterWebSocketLike };

/** Default GPT-Live model for `POST /v1/live/sessions`. */
export const DEFAULT_GPT_LIVE_MODEL = "gpt-live-1.1";

/** Default 3-second replay deduplication window for GPT-Live sideband attach. */
export const DEFAULT_GPT_LIVE_REPLAY_DEDUPE_MS = 3_000;

export interface GptLiveProviderOptions {
  apiKey: string;
  /** HTTP base URL (default: `https://api.openai.com`). */
  baseUrl?: string;
  /** Optional model override sent to `POST /v1/live/sessions`. */
  model?: string;
  /** Optional extra headers sent on SDP exchange and sideband WebSocket attach. */
  headers?: Record<string, string>;
  /** Replay deduplication window in ms for `event_id` (default: 3,000 ms). */
  replayDedupeWindowMs?: number;
  fetch?: typeof fetch;
  createWebSocket?: AdapterWebSocketFactory;
  now?: () => number;
}

function toWebSocketBaseUrl(httpBaseUrl: string): string {
  const trimmed = httpBaseUrl.replace(/\/+$/, "");
  if (trimmed.startsWith("https://")) {
    return `wss://${trimmed.slice("https://".length)}`;
  }
  if (trimmed.startsWith("http://")) {
    return `ws://${trimmed.slice("http://".length)}`;
  }
  return trimmed;
}

class GptLiveSidebandSession implements LiveProviderSession {
  private readonly ws: AdapterWebSocketLike;
  private readonly listeners = new Set<(event: LiveProviderEvent) => void>();
  private readonly seenEventIds = new Map<string, number>();
  private readonly replayDedupeWindowMs: number;
  private readonly now: () => number;
  private closed = false;
  private turnCounter = 0;

  constructor(options: {
    ws: AdapterWebSocketLike;
    replayDedupeWindowMs: number;
    now: () => number;
  }) {
    this.ws = options.ws;
    this.replayDedupeWindowMs = options.replayDedupeWindowMs;
    this.now = options.now;

    this.ws.addEventListener("message", (event) => {
      this.handleRawMessage(event.data);
    });
    this.ws.addEventListener("close", (event) => {
      if (!this.closed) {
        this.emit({
          type: "disconnected",
          reason: event.reason || `sideband_closed_${String(event.code ?? 1006)}`,
        });
      }
    });
    this.ws.addEventListener("error", () => {
      if (!this.closed) {
        this.emit({
          type: "error",
          message: "GPT-Live sideband WebSocket error",
          fatal: false,
        });
      }
    });
  }

  onEvent(listener: (event: LiveProviderEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Channel mapping per UNH-74 / GPT-Live wire naming:
   * - controller silent `"commentary"` -> `session.thinking.append`
   * - controller `"speakable"` -> `session.commentary.append`
   */
  appendContext(input: AppendLiveContextInput): void {
    if (this.closed) {
      return;
    }
    const wireType =
      input.channel === "commentary" ? "session.thinking.append" : "session.commentary.append";
    this.ws.send(
      JSON.stringify({
        type: wireType,
        delegation_id: null,
        content: input.text,
        ...(input.correlationId !== undefined ? { event_id: input.correlationId } : {}),
      }),
    );
  }

  mute(muted: boolean): void {
    if (this.closed) {
      return;
    }
    this.ws.send(JSON.stringify({ type: "session.mute", muted }));
  }

  close(reason?: string): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    try {
      this.ws.close(1000, reason ?? "ended");
    } catch {
      // Ignore already closed socket.
    }
    this.listeners.clear();
  }

  private handleRawMessage(raw: unknown): void {
    if (this.closed || typeof raw !== "string") {
      return;
    }
    let payload: Record<string, unknown>;
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
        return;
      }
      payload = parsed as Record<string, unknown>;
    } catch {
      return;
    }

    // Deduplicate sideband 3-second reconnect replay by `event_id`.
    if (typeof payload.event_id === "string" && payload.event_id.length > 0) {
      const nowMs = this.now();
      this.pruneSeenEventIds(nowMs);
      if (this.seenEventIds.has(payload.event_id)) {
        return;
      }
      this.seenEventIds.set(payload.event_id, nowMs);
    }

    const type = typeof payload.type === "string" ? payload.type : "";
    const turnId =
      typeof payload.turn_id === "string" && payload.turn_id.length > 0
        ? payload.turn_id
        : typeof payload.response_id === "string" && payload.response_id.length > 0
          ? payload.response_id
          : `turn_${++this.turnCounter}`;

    switch (type) {
      case "session.input_transcript.delta":
      case "input.transcript.delta":
      case "conversation.item.input_audio_transcription.delta": {
        const text =
          typeof payload.delta === "string"
            ? payload.delta
            : typeof payload.text === "string"
              ? payload.text
              : "";
        this.emit({ type: "input_transcript", text, finalized: false, turnId });
        break;
      }
      case "session.input_transcript.done":
      case "input.transcript.completed":
      case "conversation.item.input_audio_transcription.completed": {
        const text =
          typeof payload.transcript === "string"
            ? payload.transcript
            : typeof payload.text === "string"
              ? payload.text
              : "";
        this.emit({ type: "input_transcript", text, finalized: true, turnId });
        break;
      }
      case "session.output_transcript.delta":
      case "output.transcript.delta":
      case "response.audio_transcript.delta":
      case "response.output_audio_transcript.delta": {
        const text =
          typeof payload.delta === "string"
            ? payload.delta
            : typeof payload.text === "string"
              ? payload.text
              : "";
        this.emit({ type: "output_transcript", text, finalized: false, turnId });
        break;
      }
      case "session.output_transcript.done":
      case "output.transcript.done":
      case "response.audio_transcript.done":
      case "response.output_audio_transcript.done": {
        const text =
          typeof payload.transcript === "string"
            ? payload.transcript
            : typeof payload.text === "string"
              ? payload.text
              : "";
        this.emit({ type: "output_transcript", text, finalized: true, turnId });
        break;
      }
      case "session.delegation.created": {
        const delegation =
          payload.delegation !== null && typeof payload.delegation === "object"
            ? (payload.delegation as Record<string, unknown>)
            : null;
        const callId = typeof delegation?.id === "string" ? delegation.id : undefined;
        const task =
          typeof payload.task === "string" && payload.task.trim().length > 0
            ? payload.task.trim()
            : "Handle delegated live voice request";
        this.emit({
          type: "action",
          action: { kind: "delegate", task },
          turnId,
          ...(callId !== undefined ? { callId } : {}),
        });
        break;
      }
      case "response.function_call_arguments.done":
      case "session.action": {
        const name = typeof payload.name === "string" ? payload.name : "";
        const rawArgs = payload.arguments ?? payload.args;
        const action = parseProviderAction(name, rawArgs);
        if (action !== null) {
          this.emit({
            type: "action",
            action,
            turnId,
            ...(typeof payload.call_id === "string" ? { callId: payload.call_id } : {}),
          });
        }
        break;
      }
      case "input_audio_buffer.speech_started":
      case "session.interrupted": {
        this.emit({ type: "interrupted", turnId });
        break;
      }
      case "response.done":
      case "turn.done": {
        this.emit({ type: "turn_done", turnId });
        break;
      }
      case "error": {
        const errObj =
          payload.error !== null && typeof payload.error === "object"
            ? (payload.error as Record<string, unknown>)
            : payload;
        const message =
          typeof errObj.message === "string" ? errObj.message : "GPT-Live provider error";
        const code = typeof errObj.code === "string" ? errObj.code : undefined;
        const fatal = errObj.fatal === true;
        this.emit({ type: "error", message, ...(code !== undefined ? { code } : {}), fatal });
        break;
      }
      default:
        break;
    }
  }

  private pruneSeenEventIds(nowMs: number): void {
    for (const [id, seenAt] of this.seenEventIds) {
      if (nowMs - seenAt > this.replayDedupeWindowMs) {
        this.seenEventIds.delete(id);
      }
    }
  }

  private emit(event: LiveProviderEvent): void {
    for (const listener of Array.from(this.listeners)) {
      listener(event);
    }
  }
}

/**
 * GPT-Live (`webrtc` + sideband WebSocket) adapter.
 *
 * - Exchanges browser SDP offer via `POST /v1/live/sessions`.
 * - Attaches a backend sideband WebSocket and deduplicates the 3-second reconnect replay by `event_id`.
 * - Maps controller silent `commentary` -> `session.thinking.append` and `speakable` -> `session.commentary.append`.
 */
export class GptLiveProvider implements LiveVoiceProvider {
  readonly id = "gpt-live";
  readonly transports: readonly LiveVoiceTransport[] = ["webrtc"];

  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly model?: string;
  private readonly headers: Record<string, string>;
  private readonly replayDedupeWindowMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly createWebSocket: AdapterWebSocketFactory;
  private readonly now: () => number;

  constructor(options: GptLiveProviderOptions) {
    if (options.apiKey.trim().length === 0) {
      throw new TypeError("GptLiveProvider requires a non-empty apiKey");
    }
    this.apiKey = options.apiKey;
    this.baseUrl = (options.baseUrl ?? "https://api.openai.com").replace(/\/+$/, "");
    this.model = options.model ?? DEFAULT_GPT_LIVE_MODEL;
    this.headers = { ...options.headers };
    this.replayDedupeWindowMs = options.replayDedupeWindowMs ?? DEFAULT_GPT_LIVE_REPLAY_DEDUPE_MS;
    this.fetchFn = options.fetch ?? fetch;
    this.createWebSocket = options.createWebSocket ?? defaultCreateWebSocket;
    this.now = options.now ?? Date.now;
  }

  async startWebRtcCall(input: StartWebRtcCallInput): Promise<StartWebRtcCallResult> {
    const authHeaders: Record<string, string> = {
      Authorization: `Bearer ${this.apiKey}`,
      ...this.headers,
    };

    const response = await this.fetchFn(`${this.baseUrl}/v1/live/sessions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...authHeaders,
      },
      body: JSON.stringify({
        session: {
          model: this.model,
          instructions: input.instructions,
          ...(input.voice !== undefined ? { audio: { output: { voice: input.voice } } } : {}),
        },
        transport: {
          type: "webrtc",
          sdp: input.sdpOffer,
        },
      }),
      signal: input.signal,
    });

    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error(
        `GPT-Live SDP exchange failed: HTTP ${response.status} ${detail.slice(0, 200)}`,
      );
    }

    const body = (await response.json()) as {
      id?: string;
      call_id?: string;
      sdp?: string;
      sdp_answer?: string;
      sideband_url?: string;
      session?: { id?: string };
      transport?: { type?: string; sdp?: string };
    };
    const providerCallId = body.session?.id ?? body.id ?? body.call_id;
    const sdpAnswer = body.transport?.sdp ?? body.sdp ?? body.sdp_answer;
    if (!providerCallId || !sdpAnswer) {
      throw new Error("GPT-Live SDP exchange response missing session.id or transport.sdp answer");
    }

    const sidebandUrl =
      body.sideband_url ??
      `${toWebSocketBaseUrl(this.baseUrl)}/v1/live/sessions/${encodeURIComponent(providerCallId)}/attach`;

    const ws = this.createWebSocket(sidebandUrl, { headers: authHeaders });
    await waitForSocketOpen(ws, input.signal);

    const session = new GptLiveSidebandSession({
      ws,
      replayDedupeWindowMs: this.replayDedupeWindowMs,
      now: this.now,
    });

    return {
      sdpAnswer,
      providerCallId,
      session,
    };
  }
}
