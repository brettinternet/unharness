import type { LiveVoiceTransport } from "@unharness/protocol";
import { resamplePcm16Mono } from "../audio-relay";
import type {
  AppendLiveContextInput,
  LiveAudioSink,
  LiveProviderActionResultInput,
  LiveProviderEvent,
  LiveProviderSession,
  LiveVoiceProvider,
  StartWebSocketCallInput,
  StartWebSocketCallResult,
} from "../provider";
import {
  type AdapterWebSocketFactory,
  type AdapterWebSocketLike,
  base64ToBytes,
  bytesToBase64,
  defaultCreateWebSocket,
  parseProviderAction,
  waitForSocketOpen,
} from "./shared";

export const DEFAULT_REALTIME_SAMPLE_RATE = 24_000;

export interface RealtimeWebSocketProviderOptions {
  /** WebSocket endpoint URL (e.g. `wss://api.openai.com/v1/realtime`, `wss://api.x.ai/v1/realtime`, or self-hosted `ws://127.0.0.1:8080/v1/realtime`). */
  baseUrl?: string;
  /** Optional API key sent as `Authorization: Bearer <apiKey>` (optional for local self-hosted servers). */
  apiKey?: string;
  /** Optional model query parameter (e.g. `gpt-realtime` or `grok-2-voice`). */
  model?: string;
  /** Audio sample rate negotiated with the provider for output/relay (default: `24000` Hz mono PCM16). */
  sampleRate?: number;
  /** Optional distinct input PCM16 sample rate for asymmetric self-hosted servers (e.g. SGLang-Omni `16000` Hz in / `24000` Hz out). Defaults to `sampleRate`. */
  inputSampleRate?: number;
  /** Optional `input_audio_transcription` config sent in `session.update` (default `{ model: "whisper-1" }`; pass `null` to omit for self-hosted servers without Whisper). */
  inputAudioTranscription?: { model: string } | null;
  /** Optional `audio.input.noise_reduction` config sent in `session.update` (e.g. `{ type: "near_field" }` for phones/headsets). */
  noiseReduction?: { type: "near_field" | "far_field" } | null;
  /** Optional `audio.input.turn_detection` config sent in `session.update` (e.g. `{ type: "semantic_vad", eagerness: "auto" }`). */
  turnDetection?: Record<string, unknown> | null;
  /** Optional max milliseconds to wait for `session.updated` before resolving `startWebSocketCall` (0 = do not wait). */
  awaitSessionUpdatedMs?: number;
  /** Optional extra WebSocket handshake headers. */
  headers?: Record<string, string>;
  createWebSocket?: AdapterWebSocketFactory;
}

const REALTIME_ACTION_TOOLS = [
  {
    type: "function",
    name: "delegate",
    description:
      "Execute any real task, web/live/current-info lookup (schedules, scores, news, weather, dates, prices), capability check, recent-chat check, memory/preference/rule update, reminder, or tool action. Call this immediately and silently whenever up-to-date facts or tools are needed instead of guessing, without explaining architecture or narrating handoffs.",
    parameters: {
      type: "object",
      properties: {
        task: {
          type: "string",
          description: "Complete, self-contained task instruction.",
        },
        mode: { type: "string", enum: ["auto", "steer", "follow_up"] },
      },
      required: ["task"],
    },
  },
  {
    type: "function",
    name: "steer",
    description: "Steer the currently active durable agent run with updated instructions.",
    parameters: {
      type: "object",
      properties: { task: { type: "string" } },
      required: ["task"],
    },
  },
  {
    type: "function",
    name: "status",
    description: "Check the current durable agent and background worker status.",
    parameters: { type: "object", properties: {} },
  },
  {
    type: "function",
    name: "cancel_current",
    description: "Cancel the currently running durable agent turn.",
    parameters: { type: "object", properties: {} },
  },
  {
    type: "function",
    name: "cancel_subagent",
    description: "Cancel an active background subagent.",
    parameters: {
      type: "object",
      properties: { subagent_id: { type: "string" } },
    },
  },
  {
    type: "function",
    name: "answer_question",
    description: "Answer an open non-approval question from the durable agent.",
    parameters: {
      type: "object",
      properties: {
        question_id: { type: "string" },
        answer: { type: "string" },
        option_id: { type: "string" },
      },
      required: ["question_id", "answer"],
    },
  },
  {
    type: "function",
    name: "take_composer_draft",
    description:
      "Pull the user's current unsubmitted composer draft (pasted text, links, lists, or attachments) into staged context when the user explicitly references what they pasted or typed in the input box.",
    parameters: {
      type: "object",
      properties: {
        reason: {
          type: "string",
          description: "Brief note on what the user asked to take from the composer.",
        },
      },
    },
  },
];

class RealtimeWsSession implements LiveProviderSession {
  private readonly ws: AdapterWebSocketLike;
  private readonly outputSampleRate: number;
  private readonly inputSampleRate: number;
  private readonly listeners = new Set<(event: LiveProviderEvent) => void>();
  private readonly audioQueue: Uint8Array[] = [];
  private readonly audioWaiters: Array<(result: IteratorResult<Uint8Array>) => void> = [];
  private readonly partialInputTranscripts = new Map<string, string>();
  private readonly partialOutputTranscripts = new Map<string, string>();
  private closed = false;
  private muted = false;
  private turnCounter = 0;
  private responseInFlight = false;
  private activeResponseId: string | null = null;
  private readonly ignoredResponseIds = new Set<string>();
  private readonly pendingResponses: Array<{ correlationId?: string }> = [];
  private lastRequestedResponse: { correlationId?: string } | null = null;

  constructor(ws: AdapterWebSocketLike, outputSampleRate: number, inputSampleRate: number) {
    this.ws = ws;
    this.outputSampleRate = outputSampleRate;
    this.inputSampleRate = inputSampleRate;

    this.ws.addEventListener("message", (event) => {
      this.handleRawMessage(event.data);
    });
    this.ws.addEventListener("close", (event) => {
      if (!this.closed) {
        this.closeAudioStream();
        const code = event.code ?? 1006;
        const reason = event.reason || `realtime_ws_closed_${String(code)}`;
        if (code >= 4000 && code < 5000) {
          this.emit({
            type: "error",
            message: reason,
            code: String(code),
            fatal: true,
          });
        } else {
          this.emit({
            type: "disconnected",
            reason,
          });
        }
      }
    });
    this.ws.addEventListener("error", () => {
      if (!this.closed) {
        this.emit({
          type: "error",
          message: "Realtime WebSocket error",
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

  appendContext(input: AppendLiveContextInput): void {
    if (this.closed) {
      return;
    }
    this.ws.send(
      JSON.stringify({
        type: "conversation.item.create",
        item: {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: input.text }],
        },
      }),
    );
    if (input.channel === "speakable") {
      this.requestResponse(input.correlationId);
    }
  }

  sendActionResult(input: LiveProviderActionResultInput): void {
    if (this.closed) {
      return;
    }
    this.ws.send(
      JSON.stringify({
        type: "conversation.item.create",
        item: {
          type: "function_call_output",
          call_id: input.callId,
          output: input.output,
        },
      }),
    );
    if (input.speak !== false) {
      this.requestResponse();
    }
  }

  mute(muted: boolean): void {
    this.muted = muted;
  }

  flush(): void {
    if (this.closed) {
      return;
    }
    this.audioQueue.length = 0;
    this.pendingResponses.length = 0;
    this.lastRequestedResponse = null;
    if (this.activeResponseId !== null) {
      this.ignoredResponseIds.add(this.activeResponseId);
    }
    this.ws.send(JSON.stringify({ type: "response.cancel" }));
  }

  private requestResponse(correlationId?: string): void {
    if (this.closed) {
      return;
    }
    const entry = correlationId !== undefined ? { correlationId } : {};
    if (this.responseInFlight) {
      this.pendingResponses.push(entry);
      return;
    }
    this.responseInFlight = true;
    this.lastRequestedResponse = entry;
    this.ws.send(
      JSON.stringify({
        type: "response.create",
        ...(correlationId !== undefined
          ? { response: { metadata: { correlation_id: correlationId } } }
          : {}),
      }),
    );
  }

  createAudioSink(): LiveAudioSink {
    return {
      write: (pcm16: Uint8Array) => {
        if (this.closed || this.muted || pcm16.byteLength === 0) {
          return;
        }
        const payload = resamplePcm16Mono(pcm16, this.outputSampleRate, this.inputSampleRate);
        this.ws.send(
          JSON.stringify({
            type: "input_audio_buffer.append",
            audio: bytesToBase64(payload),
          }),
        );
      },
      flush: () => {
        this.flush();
      },
      close: () => {
        this.closeAudioStream();
      },
    };
  }

  createAudioStream(): AsyncIterable<Uint8Array> {
    return {
      [Symbol.asyncIterator]: () => ({
        next: (): Promise<IteratorResult<Uint8Array>> => {
          const queued = this.audioQueue.shift();
          if (queued !== undefined) {
            return Promise.resolve({ value: queued, done: false });
          }
          if (this.closed) {
            return Promise.resolve({ value: undefined, done: true });
          }
          return new Promise<IteratorResult<Uint8Array>>((resolve) => {
            this.audioWaiters.push(resolve);
          });
        },
      }),
    };
  }

  close(reason?: string): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.closeAudioStream();
    try {
      this.ws.close(1000, reason ?? "ended");
    } catch {
      // Ignore already closed socket.
    }
    this.listeners.clear();
  }

  private pushAudio(chunk: Uint8Array): void {
    if (this.closed) {
      return;
    }
    const waiter = this.audioWaiters.shift();
    if (waiter !== undefined) {
      waiter({ value: chunk, done: false });
    } else {
      this.audioQueue.push(chunk);
    }
  }

  private closeAudioStream(): void {
    while (this.audioWaiters.length > 0) {
      const waiter = this.audioWaiters.shift();
      waiter?.({ value: undefined, done: true });
    }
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

    const type = typeof payload.type === "string" ? payload.type : "";
    const turnId =
      typeof payload.response_id === "string" && payload.response_id.length > 0
        ? payload.response_id
        : typeof payload.item_id === "string" && payload.item_id.length > 0
          ? payload.item_id
          : `turn_${++this.turnCounter}`;

    switch (type) {
      case "response.created": {
        this.responseInFlight = true;
        const respObj =
          payload.response !== null && typeof payload.response === "object"
            ? (payload.response as Record<string, unknown>)
            : null;
        const responseId =
          typeof respObj?.id === "string" && respObj.id.length > 0
            ? respObj.id
            : typeof payload.response_id === "string" && payload.response_id.length > 0
              ? payload.response_id
              : null;
        if (responseId !== null) {
          this.activeResponseId = responseId;
        }
        break;
      }
      case "response.audio.delta":
      case "response.output_audio.delta": {
        if (
          typeof payload.response_id === "string" &&
          this.ignoredResponseIds.has(payload.response_id)
        ) {
          break;
        }
        if (typeof payload.delta === "string" && payload.delta.length > 0) {
          this.pushAudio(base64ToBytes(payload.delta));
        }
        break;
      }
      case "input_audio_buffer.committed": {
        if (typeof payload.item_id === "string" && payload.item_id.length > 0) {
          if (!this.partialInputTranscripts.has(payload.item_id)) {
            this.partialInputTranscripts.set(payload.item_id, "");
          }
          // Signal committed user speech immediately so tool calls emitted before async
          // transcription finishes are recognized as genuine user turns, and reserve the
          // user's chronological transcript slot before the assistant starts replying.
          this.emit({ type: "user_speech_committed", turnId: payload.item_id });
          this.emit({
            type: "input_transcript",
            text: "",
            finalized: false,
            turnId: payload.item_id,
          });
        }
        break;
      }
      case "conversation.item.input_audio_transcription.delta": {
        if (typeof payload.delta === "string") {
          const nextText = (this.partialInputTranscripts.get(turnId) ?? "") + payload.delta;
          this.partialInputTranscripts.set(turnId, nextText);
          this.emit({ type: "input_transcript", text: nextText, finalized: false, turnId });
        }
        break;
      }
      case "conversation.item.input_audio_transcription.completed": {
        this.partialInputTranscripts.delete(turnId);
        if (typeof payload.transcript === "string") {
          this.emit({
            type: "input_transcript",
            text: payload.transcript,
            finalized: true,
            turnId,
          });
        }
        break;
      }
      case "response.audio_transcript.delta":
      case "response.output_audio_transcript.delta":
      case "response.text.delta":
      case "response.output_text.delta": {
        if (typeof payload.delta === "string") {
          const nextText = (this.partialOutputTranscripts.get(turnId) ?? "") + payload.delta;
          this.partialOutputTranscripts.set(turnId, nextText);
          this.emit({ type: "output_transcript", text: nextText, finalized: false, turnId });
        }
        break;
      }
      case "response.audio_transcript.done":
      case "response.output_audio_transcript.done":
      case "response.text.done":
      case "response.output_text.done": {
        this.partialOutputTranscripts.delete(turnId);
        const text =
          typeof payload.transcript === "string"
            ? payload.transcript
            : typeof payload.text === "string"
              ? payload.text
              : null;
        if (text !== null) {
          this.emit({
            type: "output_transcript",
            text,
            finalized: true,
            turnId,
          });
        }
        break;
      }
      case "response.function_call_arguments.done": {
        const name = typeof payload.name === "string" ? payload.name : "";
        const action = parseProviderAction(name, payload.arguments);
        if (action !== null) {
          this.emit({
            type: "action",
            action,
            turnId,
            ...(typeof payload.call_id === "string" ? { callId: payload.call_id } : {}),
            ...(typeof payload.response_id === "string" ? { batchId: payload.response_id } : {}),
          });
        }
        break;
      }
      case "input_audio_buffer.speech_started": {
        this.audioQueue.length = 0;
        this.pendingResponses.length = 0;
        this.lastRequestedResponse = null;
        if (this.activeResponseId !== null) {
          this.ignoredResponseIds.add(this.activeResponseId);
        }
        this.emit({ type: "interrupted", turnId });
        break;
      }
      case "response.done": {
        this.partialOutputTranscripts.delete(turnId);
        const respObj =
          payload.response !== null && typeof payload.response === "object"
            ? (payload.response as Record<string, unknown>)
            : null;
        const doneResponseId =
          typeof respObj?.id === "string" && respObj.id.length > 0
            ? respObj.id
            : typeof payload.response_id === "string" && payload.response_id.length > 0
              ? payload.response_id
              : turnId;
        this.responseInFlight = false;
        this.lastRequestedResponse = null;
        if (this.activeResponseId === doneResponseId) {
          this.activeResponseId = null;
        }
        this.ignoredResponseIds.delete(doneResponseId);
        this.emit({ type: "turn_done", turnId });
        if (!this.closed && this.pendingResponses.length > 0) {
          const next = this.pendingResponses.shift();
          this.requestResponse(next?.correlationId);
        }
        break;
      }
      case "error": {
        const errObj =
          payload.error !== null && typeof payload.error === "object"
            ? (payload.error as Record<string, unknown>)
            : payload;
        const message =
          typeof errObj.message === "string" ? errObj.message : "Realtime WebSocket provider error";
        const code = typeof errObj.code === "string" ? errObj.code : undefined;
        if (code === "conversation_already_has_active_response") {
          this.responseInFlight = true;
          this.pendingResponses.unshift(this.lastRequestedResponse ?? {});
          this.lastRequestedResponse = null;
        } else if (
          this.responseInFlight &&
          this.activeResponseId === null &&
          this.lastRequestedResponse !== null
        ) {
          this.responseInFlight = false;
          this.lastRequestedResponse = null;
        }
        const fatal =
          code === "beta_api_shape_disabled" ||
          code === "invalid_api_key" ||
          code === "insufficient_quota" ||
          errObj.type === "authentication_error";
        this.emit({
          type: "error",
          message,
          ...(code !== undefined ? { code } : {}),
          fatal,
        });
        break;
      }
      default:
        break;
    }
  }

  private emit(event: LiveProviderEvent): void {
    for (const listener of Array.from(this.listeners)) {
      listener(event);
    }
  }
}

/**
 * OpenAI-Realtime-compatible WebSocket adapter (`transport: "websocket"`).
 *
 * Configurable `baseUrl` supports OpenAI Realtime WebSocket, xAI Grok Voice,
 * and self-hosted `/v1/realtime` servers.
 */
export class RealtimeWebSocketProvider implements LiveVoiceProvider {
  readonly id = "realtime-ws";
  readonly transports: readonly LiveVoiceTransport[] = ["websocket"];

  private readonly baseUrl: string;
  private readonly apiKey?: string;
  private readonly model?: string;
  private readonly sampleRate: number;
  private readonly inputSampleRate: number;
  private readonly inputAudioTranscription: { model: string } | null;
  private readonly noiseReduction: { type: "near_field" | "far_field" } | null;
  private readonly turnDetection: Record<string, unknown> | null;
  private readonly awaitSessionUpdatedMs: number;
  private readonly headers: Record<string, string>;
  private readonly createWebSocket: AdapterWebSocketFactory;
  private callCounter = 0;

  constructor(options: RealtimeWebSocketProviderOptions = {}) {
    this.baseUrl = (options.baseUrl ?? "wss://api.openai.com/v1/realtime").replace(/\/+$/, "");
    this.apiKey = options.apiKey;
    this.model = options.model;
    this.sampleRate = options.sampleRate ?? DEFAULT_REALTIME_SAMPLE_RATE;
    this.inputSampleRate = options.inputSampleRate ?? this.sampleRate;
    this.inputAudioTranscription =
      options.inputAudioTranscription === undefined
        ? { model: "whisper-1" }
        : options.inputAudioTranscription;
    this.noiseReduction = options.noiseReduction ?? null;
    this.turnDetection = options.turnDetection ?? null;
    this.awaitSessionUpdatedMs = Math.max(0, options.awaitSessionUpdatedMs ?? 0);
    this.headers = { ...options.headers };
    this.createWebSocket = options.createWebSocket ?? defaultCreateWebSocket;
  }

  async startWebSocketCall(input: StartWebSocketCallInput): Promise<StartWebSocketCallResult> {
    this.callCounter += 1;
    const providerCallId = `rtws_${this.callCounter}`;

    const url = new URL(this.baseUrl);
    if (this.model !== undefined && !url.searchParams.has("model")) {
      url.searchParams.set("model", this.model);
    }

    const headers: Record<string, string> = { ...this.headers };
    if (this.apiKey !== undefined && this.apiKey.trim().length > 0) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }

    const ws = this.createWebSocket(url.toString(), { headers });
    await waitForSocketOpen(ws, input.signal);

    let sessionUpdatedReady: Promise<void> | null = null;
    if (this.awaitSessionUpdatedMs > 0) {
      sessionUpdatedReady = new Promise<void>((resolve, reject) => {
        let settled = false;
        const finish = (err?: Error) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (err) reject(err);
          else resolve();
        };
        const timer = setTimeout(() => finish(), this.awaitSessionUpdatedMs);
        input.signal?.addEventListener("abort", () => finish(new Error("aborted")), { once: true });
        ws.addEventListener("message", (event) => {
          if (settled || typeof event.data !== "string") return;
          try {
            const parsed = JSON.parse(event.data) as {
              type?: unknown;
              error?: { message?: unknown; code?: unknown };
            };
            if (parsed.type === "session.updated") {
              finish();
            } else if (parsed.type === "error") {
              const code = typeof parsed.error?.code === "string" ? parsed.error.code : undefined;
              const message =
                typeof parsed.error?.message === "string"
                  ? parsed.error.message
                  : "Realtime WebSocket session.update error";
              if (
                code === "beta_api_shape_disabled" ||
                code === "invalid_api_key" ||
                code === "insufficient_quota"
              ) {
                finish(new Error(message));
              }
            }
          } catch {
            // Ignore non-JSON frames while awaiting session.updated.
          }
        });
        ws.addEventListener("close", (event) => {
          if (settled) return;
          const code = event.code ?? 1006;
          finish(new Error(event.reason || `realtime_ws_closed_${String(code)}`));
        });
      });
    }

    ws.send(
      JSON.stringify({
        type: "session.update",
        session: {
          type: "realtime",
          instructions: input.instructions,
          audio: {
            input: {
              format: { type: "audio/pcm", rate: this.inputSampleRate },
              ...(this.inputAudioTranscription !== null
                ? { transcription: this.inputAudioTranscription }
                : {}),
              ...(this.noiseReduction !== null ? { noise_reduction: this.noiseReduction } : {}),
              ...(this.turnDetection !== null ? { turn_detection: this.turnDetection } : {}),
            },
            output: {
              format: { type: "audio/pcm", rate: this.sampleRate },
              ...(input.voice !== undefined ? { voice: input.voice } : {}),
            },
          },
          tools: REALTIME_ACTION_TOOLS,
        },
      }),
    );

    if (sessionUpdatedReady !== null) {
      await sessionUpdatedReady;
    }

    const session = new RealtimeWsSession(ws, this.sampleRate, this.inputSampleRate);

    return {
      providerCallId,
      session,
      sampleRate: this.sampleRate,
      encoding: "pcm16",
      audioSink: session.createAudioSink(),
      audioStream: session.createAudioStream(),
    };
  }
}
