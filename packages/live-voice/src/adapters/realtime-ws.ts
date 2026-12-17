import type { LiveVoiceTransport } from "@unharness/protocol";
import type {
  AppendLiveContextInput,
  LiveAudioSink,
  LiveProviderAction,
  LiveProviderEvent,
  LiveProviderSession,
  LiveVoiceProvider,
  StartWebSocketCallInput,
  StartWebSocketCallResult,
} from "../provider";
import type { AdapterWebSocketFactory, AdapterWebSocketLike } from "./gpt-live";

export const DEFAULT_REALTIME_SAMPLE_RATE = 24_000;

export interface RealtimeWebSocketProviderOptions {
  /** WebSocket endpoint URL (e.g. `wss://api.openai.com/v1/realtime`, `wss://api.x.ai/v1/realtime`, or self-hosted `ws://127.0.0.1:8080/v1/realtime`). */
  baseUrl?: string;
  /** Optional API key sent as `Authorization: Bearer <apiKey>` (optional for local self-hosted servers). */
  apiKey?: string;
  /** Optional model query parameter (e.g. `gpt-realtime` or `grok-2-voice`). */
  model?: string;
  /** Audio sample rate negotiated with the provider (default: `24000` Hz mono PCM16). */
  sampleRate?: number;
  /** Optional extra WebSocket handshake headers (e.g. `OpenAI-Beta: realtime=v1`). */
  headers?: Record<string, string>;
  createWebSocket?: AdapterWebSocketFactory;
}

function defaultCreateWebSocket(
  url: string,
  options: { headers: Record<string, string> },
): AdapterWebSocketLike {
  const WS = WebSocket as unknown as new (
    url: string,
    opts?: { headers?: Record<string, string> },
  ) => AdapterWebSocketLike;
  return new WS(url, { headers: options.headers });
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function parseRealtimeAction(name: string, rawArgs: unknown): LiveProviderAction | null {
  let args: Record<string, unknown> = {};
  if (typeof rawArgs === "string" && rawArgs.trim().length > 0) {
    try {
      const parsed = JSON.parse(rawArgs) as unknown;
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
        args = parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  } else if (rawArgs !== null && typeof rawArgs === "object" && !Array.isArray(rawArgs)) {
    args = rawArgs as Record<string, unknown>;
  }

  switch (name) {
    case "delegate": {
      const task = typeof args.task === "string" ? args.task.trim() : "";
      if (task.length === 0) return null;
      const mode =
        args.mode === "steer" || args.mode === "follow_up" || args.mode === "auto"
          ? args.mode
          : undefined;
      return { kind: "delegate", task, ...(mode !== undefined ? { mode } : {}) };
    }
    case "steer": {
      const task = typeof args.task === "string" ? args.task.trim() : "";
      if (task.length === 0) return null;
      return { kind: "steer", task };
    }
    case "status":
      return { kind: "status" };
    case "cancel_current":
      return { kind: "cancel_current" };
    case "cancel_subagent":
      return {
        kind: "cancel_subagent",
        ...(typeof args.subagent_id === "string"
          ? { subagentId: args.subagent_id }
          : typeof args.subagentId === "string"
            ? { subagentId: args.subagentId }
            : {}),
      };
    case "answer_question": {
      const questionId =
        typeof args.question_id === "string"
          ? args.question_id
          : typeof args.questionId === "string"
            ? args.questionId
            : "";
      const answer = typeof args.answer === "string" ? args.answer : "";
      if (questionId.length === 0 || answer.length === 0) return null;
      const optionId =
        typeof args.option_id === "string"
          ? args.option_id
          : typeof args.optionId === "string"
            ? args.optionId
            : undefined;
      return {
        kind: "answer_question",
        questionId,
        answer,
        ...(optionId !== undefined ? { optionId } : {}),
      };
    }
    case "approve":
      return {
        kind: "approve",
        ...(typeof args.approval_id === "string"
          ? { approvalId: args.approval_id }
          : typeof args.approvalId === "string"
            ? { approvalId: args.approvalId }
            : {}),
      };
    default:
      return null;
  }
}

const REALTIME_ACTION_TOOLS = [
  {
    type: "function",
    name: "delegate",
    description: "Delegate a task to the durable background agent.",
    parameters: {
      type: "object",
      properties: {
        task: { type: "string" },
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
];

class RealtimeWsSession implements LiveProviderSession {
  private readonly ws: AdapterWebSocketLike;
  private readonly listeners = new Set<(event: LiveProviderEvent) => void>();
  private readonly audioQueue: Uint8Array[] = [];
  private readonly audioWaiters: Array<(result: IteratorResult<Uint8Array>) => void> = [];
  private closed = false;
  private muted = false;
  private turnCounter = 0;

  constructor(ws: AdapterWebSocketLike) {
    this.ws = ws;

    this.ws.addEventListener("message", (event) => {
      this.handleRawMessage(event.data);
    });
    this.ws.addEventListener("close", (event) => {
      if (!this.closed) {
        this.closeAudioStream();
        this.emit({
          type: "disconnected",
          reason: event.reason || `realtime_ws_closed_${String(event.code ?? 1006)}`,
        });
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
      this.ws.send(
        JSON.stringify({
          type: "response.create",
          ...(input.correlationId !== undefined
            ? { response: { metadata: { correlation_id: input.correlationId } } }
            : {}),
        }),
      );
    }
  }

  mute(muted: boolean): void {
    this.muted = muted;
  }

  flush(): void {
    if (this.closed) {
      return;
    }
    this.ws.send(JSON.stringify({ type: "response.cancel" }));
    this.ws.send(JSON.stringify({ type: "output_audio_buffer.clear" }));
  }

  createAudioSink(): LiveAudioSink {
    return {
      write: (pcm16: Uint8Array) => {
        if (this.closed || this.muted || pcm16.byteLength === 0) {
          return;
        }
        this.ws.send(
          JSON.stringify({
            type: "input_audio_buffer.append",
            audio: bytesToBase64(pcm16),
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
      case "response.audio.delta":
      case "response.output_audio.delta": {
        if (typeof payload.delta === "string" && payload.delta.length > 0) {
          this.pushAudio(base64ToBytes(payload.delta));
        }
        break;
      }
      case "conversation.item.input_audio_transcription.delta": {
        if (typeof payload.delta === "string") {
          this.emit({ type: "input_transcript", text: payload.delta, finalized: false, turnId });
        }
        break;
      }
      case "conversation.item.input_audio_transcription.completed": {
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
      case "response.output_audio_transcript.delta": {
        if (typeof payload.delta === "string") {
          this.emit({ type: "output_transcript", text: payload.delta, finalized: false, turnId });
        }
        break;
      }
      case "response.audio_transcript.done":
      case "response.output_audio_transcript.done": {
        if (typeof payload.transcript === "string") {
          this.emit({
            type: "output_transcript",
            text: payload.transcript,
            finalized: true,
            turnId,
          });
        }
        break;
      }
      case "response.function_call_arguments.done": {
        const name = typeof payload.name === "string" ? payload.name : "";
        const action = parseRealtimeAction(name, payload.arguments);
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
      case "input_audio_buffer.speech_started": {
        this.emit({ type: "interrupted", turnId });
        break;
      }
      case "response.done": {
        this.emit({ type: "turn_done", turnId });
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
        this.emit({
          type: "error",
          message,
          ...(code !== undefined ? { code } : {}),
          fatal: false,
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
  private readonly headers: Record<string, string>;
  private readonly createWebSocket: AdapterWebSocketFactory;
  private callCounter = 0;

  constructor(options: RealtimeWebSocketProviderOptions = {}) {
    this.baseUrl = (options.baseUrl ?? "wss://api.openai.com/v1/realtime").replace(/\/+$/, "");
    this.apiKey = options.apiKey;
    this.model = options.model;
    this.sampleRate = options.sampleRate ?? DEFAULT_REALTIME_SAMPLE_RATE;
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

    ws.send(
      JSON.stringify({
        type: "session.update",
        session: {
          instructions: input.instructions,
          ...(input.voice !== undefined ? { voice: input.voice } : {}),
          input_audio_format: "pcm16",
          output_audio_format: "pcm16",
          input_audio_transcription: { model: "whisper-1" },
          tools: REALTIME_ACTION_TOOLS,
        },
      }),
    );

    const session = new RealtimeWsSession(ws);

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

function waitForSocketOpen(ws: AdapterWebSocketLike, signal?: AbortSignal): Promise<void> {
  if (ws.readyState === 1) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      if (err) reject(err);
      else resolve();
    };
    const onAbort = () => {
      try {
        ws.close(1000, "aborted");
      } catch {
        // Ignore
      }
      finish(new Error("WebSocket connection aborted"));
    };
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    ws.addEventListener("open", () => finish());
    ws.addEventListener("error", () => finish(new Error("WebSocket connection failed")));
    ws.addEventListener("close", (ev) =>
      finish(new Error(`WebSocket closed before open (code ${String(ev.code ?? 1006)})`)),
    );
  });
}
