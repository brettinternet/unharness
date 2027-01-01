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

/** Default Gemini Live WebSocket endpoint (`BidiGenerateContent`, v1beta). */
export const DEFAULT_GEMINI_LIVE_BASE_URL =
  "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";

/** Default Gemini native-audio Live model. */
export const DEFAULT_GEMINI_LIVE_MODEL = "models/gemini-2.5-flash-native-audio-preview-12-2025";

/** Gemini Live expects 16 kHz mono signed 16-bit little-endian PCM on `realtimeInput.audio`. */
export const DEFAULT_GEMINI_LIVE_INPUT_SAMPLE_RATE = 16_000;

/** Gemini Live emits 24 kHz mono signed 16-bit little-endian PCM on `serverContent.modelTurn`. */
export const DEFAULT_GEMINI_LIVE_OUTPUT_SAMPLE_RATE = 24_000;

export interface GeminiLiveProviderOptions {
  /** Gemini API key sent via `x-goog-api-key` WebSocket handshake header (never in URL query strings). */
  apiKey?: string;
  /** WebSocket endpoint URL (default: Gemini v1beta `BidiGenerateContent`). */
  baseUrl?: string;
  /** Model resource name (default: `models/gemini-2.5-flash-native-audio-preview-12-2025`). */
  model?: string;
  /** Input PCM16 sample rate sent to Gemini `realtimeInput.audio` (default: `16000` Hz). */
  inputSampleRate?: number;
  /** Output PCM16 sample rate emitted by Gemini and exposed to `LiveAudioRelay` (default: `24000` Hz). */
  outputSampleRate?: number;
  /** Optional `sessionResumption.handle` from an earlier `sessionResumptionUpdate`. */
  resumptionHandle?: string;
  /** Automatically reconnect using the latest resumption handle on `goAway` (default: `true`). */
  autoResume?: boolean;
  /** Callback invoked whenever Gemini issues a new resumable session handle. */
  onResumptionHandle?: (handle: string) => void;
  /** Optional extra WebSocket handshake headers (e.g. `Authorization: Bearer <token>` for OAuth/Vertex). */
  headers?: Record<string, string>;
  createWebSocket?: AdapterWebSocketFactory;
}

const GEMINI_NON_BLOCKING_TOOLS = [
  {
    functionDeclarations: [
      {
        name: "delegate",
        description:
          "Execute any real task, web/live/current-info lookup (schedules, scores, news, weather, dates, prices), capability check, recent-chat check, memory/preference/rule update, reminder, or tool action. Call immediately and silently whenever up-to-date facts or tools are needed instead of guessing.",
        behavior: "NON_BLOCKING",
        parameters: {
          type: "OBJECT",
          properties: {
            task: { type: "STRING" },
            mode: { type: "STRING", enum: ["auto", "steer", "follow_up"] },
          },
          required: ["task"],
        },
      },
      {
        name: "steer",
        description: "Steer the currently active durable agent run with updated instructions.",
        behavior: "NON_BLOCKING",
        parameters: {
          type: "OBJECT",
          properties: { task: { type: "STRING" } },
          required: ["task"],
        },
      },
      {
        name: "status",
        description: "Check the current durable agent and background worker status.",
        behavior: "NON_BLOCKING",
        parameters: { type: "OBJECT", properties: {} },
      },
      {
        name: "cancel_current",
        description: "Cancel the currently running durable agent turn.",
        behavior: "NON_BLOCKING",
        parameters: { type: "OBJECT", properties: {} },
      },
      {
        name: "cancel_subagent",
        description: "Cancel an active background subagent.",
        behavior: "NON_BLOCKING",
        parameters: {
          type: "OBJECT",
          properties: { subagent_id: { type: "STRING" } },
        },
      },
      {
        name: "answer_question",
        description: "Answer an open non-approval question from the durable agent.",
        behavior: "NON_BLOCKING",
        parameters: {
          type: "OBJECT",
          properties: {
            question_id: { type: "STRING" },
            answer: { type: "STRING" },
            option_id: { type: "STRING" },
          },
          required: ["question_id", "answer"],
        },
      },
      {
        name: "take_composer_draft",
        description:
          "Pull the user's current unsubmitted composer draft (pasted text, links, lists, or attachments) into staged context when the user explicitly references what they pasted or typed in the input box.",
        behavior: "NON_BLOCKING",
        parameters: {
          type: "OBJECT",
          properties: {
            reason: { type: "STRING" },
          },
        },
      },
    ],
  },
];

function normalizeModelName(model: string): string {
  const trimmed = model.trim();
  if (trimmed.includes("/")) {
    return trimmed;
  }
  return `models/${trimmed}`;
}

function buildSetupFrame(options: {
  model: string;
  instructions: string;
  voice?: string;
  resumptionHandle?: string;
}): string {
  const generationConfig: Record<string, unknown> = {
    responseModalities: ["AUDIO"],
  };
  if (options.voice !== undefined && options.voice.trim().length > 0) {
    generationConfig.speechConfig = {
      voiceConfig: {
        prebuiltVoiceConfig: {
          voiceName: options.voice.trim(),
        },
      },
    };
  }

  return JSON.stringify({
    setup: {
      model: options.model,
      generationConfig,
      systemInstruction: {
        parts: [{ text: options.instructions }],
      },
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      sessionResumption:
        options.resumptionHandle !== undefined ? { handle: options.resumptionHandle } : {},
      tools: GEMINI_NON_BLOCKING_TOOLS,
    },
  });
}

interface GeminiSessionConfig {
  url: string;
  headers: Record<string, string>;
  model: string;
  instructions: string;
  voice?: string;
  inputSampleRate: number;
  outputSampleRate: number;
  resumptionHandle?: string;
  autoResume: boolean;
  onResumptionHandle?: (handle: string) => void;
  createWebSocket: AdapterWebSocketFactory;
}

/**
 * Active Gemini Live `BidiGenerateContent` WebSocket session.
 *
 * Exposes `getResumptionHandle()` so callers can persist the latest
 * `sessionResumptionUpdate.newHandle` across reconnects or call transfers.
 */
export class GeminiLiveSession implements LiveProviderSession {
  private readonly config: GeminiSessionConfig;
  private readonly listeners = new Set<(event: LiveProviderEvent) => void>();
  private readonly audioQueue: Uint8Array[] = [];
  private readonly audioWaiters: Array<(result: IteratorResult<Uint8Array>) => void> = [];
  private readonly cancelledCallIds = new Set<string>();
  /** Calls handed to the controller and not yet answered, with the socket that issued them. */
  private readonly pendingCalls = new Map<string, { name: string; socket: AdapterWebSocketLike }>();
  /** Results that arrived during a reconnect, replayed once it succeeds or fails. */
  private readonly deferredResults: LiveProviderActionResultInput[] = [];

  private ws: AdapterWebSocketLike;
  private resumptionHandle?: string;
  private closed = false;
  private muted = false;
  private resuming = false;
  private turnCounter = 0;
  private toolCallCounter = 0;
  private currentTurnId = "gemini_turn_1";
  private pendingInputTranscript = "";
  private pendingOutputTranscript = "";

  constructor(ws: AdapterWebSocketLike, config: GeminiSessionConfig) {
    this.ws = ws;
    this.config = config;
    this.resumptionHandle = config.resumptionHandle;
    this.turnCounter = 1;
    this.currentTurnId = "gemini_turn_1";
  }

  /** Latest resumable handle reported by `sessionResumptionUpdate`, if any. */
  getResumptionHandle(): string | undefined {
    return this.resumptionHandle;
  }

  /** Perform the initial `setup` -> `setupComplete` handshake on the active socket. */
  async initialize(signal?: AbortSignal): Promise<void> {
    await this.attachAndAwaitSetup(this.ws, this.resumptionHandle, signal);
  }

  onEvent(listener: (event: LiveProviderEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  appendContext(input: AppendLiveContextInput): void {
    if (this.closed || this.resuming || this.ws.readyState !== 1) {
      return;
    }
    this.ws.send(
      JSON.stringify({
        clientContent: {
          turns: [
            {
              role: "user",
              parts: [{ text: input.text }],
            },
          ],
          turnComplete: input.channel === "speakable",
        },
      }),
    );
  }

  /**
   * Send the one `FunctionResponse` of a pending call. Failures and `status` results are
   * scheduled `WHEN_IDLE` so the model speaks; other successes stay `SILENT`. A cancelled call,
   * or one whose socket was replaced, can no longer be answered: its outcome goes into silent
   * context, which cannot start a response while the action gate is still open.
   */
  sendActionResult(input: LiveProviderActionResultInput): void {
    const call = this.pendingCalls.get(input.callId);
    if (this.closed || call === undefined) {
      return;
    }
    if (this.resuming) {
      this.deferredResults.push(input);
      return;
    }
    this.pendingCalls.delete(input.callId);
    const response = parseJsonRecord(input.output) ?? { output: input.output };

    if (!this.cancelledCallIds.has(input.callId) && call.socket === this.ws) {
      const speak = input.speak !== false && (response.ok === false || call.name === "status");
      this.sendFunctionResponse({
        id: input.callId,
        name: call.name,
        response,
        scheduling: speak ? "WHEN_IDLE" : "SILENT",
      });
      return;
    }

    const text = response.error ?? response.message ?? response.summary;
    this.appendContext({
      channel: "commentary",
      text: typeof text === "string" ? text : `The ${call.name} call was accepted.`,
    });
  }

  mute(muted: boolean): void {
    this.muted = muted;
  }

  flush(): void {
    if (this.closed) {
      return;
    }
    this.audioQueue.length = 0;
    if (this.resuming || this.ws.readyState !== 1) {
      return;
    }
    this.ws.send(
      JSON.stringify({
        realtimeInput: {
          audioStreamEnd: true,
        },
      }),
    );
  }

  createAudioSink(): LiveAudioSink {
    return {
      write: (pcm16: Uint8Array) => {
        if (
          this.closed ||
          this.muted ||
          this.resuming ||
          this.ws.readyState !== 1 ||
          pcm16.byteLength === 0
        ) {
          return;
        }
        const resampled = resamplePcm16Mono(
          pcm16,
          this.config.outputSampleRate,
          this.config.inputSampleRate,
        );
        this.ws.send(
          JSON.stringify({
            realtimeInput: {
              audio: {
                mimeType: `audio/pcm;rate=${String(this.config.inputSampleRate)}`,
                data: bytesToBase64(resampled),
              },
            },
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

  private attachAndAwaitSetup(
    socket: AdapterWebSocketLike,
    resumptionHandle: string | undefined,
    signal?: AbortSignal,
  ): Promise<void> {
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
          socket.close(1000, "aborted");
        } catch {
          // Ignore
        }
        finish(new Error("Gemini Live setup aborted"));
      };
      if (signal?.aborted) {
        onAbort();
        return;
      }
      signal?.addEventListener("abort", onAbort, { once: true });

      socket.addEventListener("message", (event) => {
        const parsed = parseJsonRecord(event.data);
        if (parsed === null) {
          return;
        }
        if (!settled) {
          if ("setupComplete" in parsed) {
            finish();
            return;
          }
          if ("error" in parsed) {
            const errMsg = extractGeminiError(parsed.error).message;
            finish(new Error(`Gemini Live setup error: ${errMsg}`));
            return;
          }
        }
        if (socket !== this.ws) {
          return;
        }
        this.handleMessage(parsed);
      });

      socket.addEventListener("close", (event) => {
        if (!settled) {
          finish(
            new Error(
              `Gemini Live closed before setupComplete (code ${String(event.code ?? 1006)})`,
            ),
          );
          return;
        }
        if (socket !== this.ws || this.closed || this.resuming) {
          return;
        }
        this.closeAudioStream();
        this.emit({
          type: "disconnected",
          reason: event.reason || `gemini_live_closed_${String(event.code ?? 1006)}`,
        });
      });

      socket.addEventListener("error", () => {
        if (!settled) {
          finish(new Error("Gemini Live WebSocket error during setup"));
          return;
        }
        if (socket !== this.ws || this.closed) {
          return;
        }
        this.emit({
          type: "error",
          message: "Gemini Live WebSocket error",
          fatal: false,
        });
      });

      socket.send(
        buildSetupFrame({
          model: this.config.model,
          instructions: this.config.instructions,
          voice: this.config.voice,
          resumptionHandle,
        }),
      );
    });
  }

  private async resumeConnection(): Promise<void> {
    if (this.closed || this.resuming || this.resumptionHandle === undefined) {
      return;
    }
    this.resuming = true;
    const previousSocket = this.ws;
    try {
      const nextSocket = this.config.createWebSocket(this.config.url, {
        headers: this.config.headers,
      });
      await waitForSocketOpen(nextSocket);
      await this.attachAndAwaitSetup(nextSocket, this.resumptionHandle);
      if (this.closed) {
        try {
          nextSocket.close(1000, "ended");
        } catch {
          // Ignore
        }
        return;
      }
      this.ws = nextSocket;
      this.resuming = false;
      this.replayDeferredResults();
      try {
        previousSocket.close(1000, "session_resumed");
      } catch {
        // Ignore already closed socket.
      }
    } catch (err) {
      this.resuming = false;
      this.replayDeferredResults();
      if (!this.closed) {
        this.emit({
          type: "error",
          message: err instanceof Error ? err.message : "Gemini Live session resumption failed",
          code: "session_resumption_failed",
          fatal: false,
        });
        this.emit({
          type: "disconnected",
          reason: "go_away_resume_failed",
        });
      }
    }
  }

  private replayDeferredResults(): void {
    for (const result of this.deferredResults.splice(0)) {
      this.sendActionResult(result);
    }
  }

  private handleMessage(payload: Record<string, unknown>): void {
    if (this.closed) {
      return;
    }

    if ("sessionResumptionUpdate" in payload) {
      const update = asRecord(payload.sessionResumptionUpdate);
      if (update !== null) {
        const newHandle = typeof update.newHandle === "string" ? update.newHandle.trim() : "";
        const resumable = update.resumable !== false;
        if (resumable && newHandle.length > 0) {
          this.resumptionHandle = newHandle;
          this.config.onResumptionHandle?.(newHandle);
        } else if (!resumable) {
          this.resumptionHandle = undefined;
        }
      }
    }

    if ("goAway" in payload) {
      if (this.config.autoResume && this.resumptionHandle !== undefined) {
        void this.resumeConnection();
      } else {
        this.emit({ type: "disconnected", reason: "go_away" });
      }
      return;
    }

    if ("toolCallCancellation" in payload) {
      const cancellation = asRecord(payload.toolCallCancellation);
      const ids = cancellation !== null && Array.isArray(cancellation.ids) ? cancellation.ids : [];
      for (const id of ids) {
        if (typeof id === "string" && id.length > 0) {
          this.cancelledCallIds.add(id);
        }
      }
      this.emit({ type: "interrupted", turnId: this.currentTurnId });
    }

    if ("toolCall" in payload) {
      this.handleToolCall(payload.toolCall);
    }

    if ("serverContent" in payload) {
      this.handleServerContent(payload.serverContent);
    }

    if ("error" in payload) {
      const { message, code } = extractGeminiError(payload.error);
      this.emit({
        type: "error",
        message,
        ...(code !== undefined ? { code } : {}),
        fatal: false,
      });
    }
  }

  private handleToolCall(rawToolCall: unknown): void {
    const toolCall = asRecord(rawToolCall);
    if (toolCall === null || !Array.isArray(toolCall.functionCalls)) {
      return;
    }
    const functionCalls = toolCall.functionCalls;
    if (functionCalls.length === 0) {
      return;
    }

    // Ensure any streamed user inputTranscription is finalized before emitting actions so
    // LiveCallController recognizes an open finalized user speech turn.
    this.flushPendingInputTranscript();
    this.toolCallCounter += 1;
    const batchId = `gemini_tool_call_${String(this.toolCallCounter)}`;

    for (const rawFc of functionCalls) {
      const fc = asRecord(rawFc);
      if (fc === null) continue;
      const id = typeof fc.id === "string" ? fc.id : undefined;
      const name = typeof fc.name === "string" ? fc.name : "";
      if (id !== undefined && this.cancelledCallIds.has(id)) {
        continue;
      }

      const action = parseProviderAction(name, fc.args);
      if (action !== null && id !== undefined) {
        // Answered by `sendActionResult`, which the controller may call before `emit` returns.
        // The tools are NON_BLOCKING, so the model keeps talking while the call is pending.
        this.pendingCalls.set(id, { name, socket: this.ws });
      } else if (action === null && name.length > 0) {
        this.sendFunctionResponse({
          ...(id !== undefined ? { id } : {}),
          name,
          response: { status: "rejected", reason: "unknown_tool" },
          scheduling: "SILENT",
        });
      }
      if (action !== null) {
        this.emit({
          type: "action",
          action,
          turnId: this.currentTurnId,
          batchId,
          ...(id !== undefined ? { callId: id } : {}),
        });
      }
    }
  }

  private sendFunctionResponse(functionResponse: Record<string, unknown>): void {
    if (this.closed || this.resuming || this.ws.readyState !== 1) {
      return;
    }
    this.ws.send(
      JSON.stringify({
        toolResponse: {
          functionResponses: [functionResponse],
        },
      }),
    );
  }

  private handleServerContent(rawContent: unknown): void {
    const content = asRecord(rawContent);
    if (content === null) {
      return;
    }

    if (content.interrupted === true) {
      this.audioQueue.length = 0;
      this.pendingOutputTranscript = "";
      this.emit({ type: "interrupted", turnId: this.currentTurnId });
      // Speech that barged in is a new utterance, even if no `turnComplete` follows.
      this.advanceTurn();
    }

    const inputTranscription = asRecord(content.inputTranscription);
    if (inputTranscription !== null) {
      const text = typeof inputTranscription.text === "string" ? inputTranscription.text : "";
      const finished = inputTranscription.finished === true;
      if (finished) {
        const combined = `${this.pendingInputTranscript}${text}`.trim();
        this.pendingInputTranscript = "";
        if (combined.length > 0) {
          this.emit({
            type: "input_transcript",
            text: combined,
            finalized: true,
            turnId: this.currentTurnId,
          });
        }
      } else if (text.length > 0) {
        this.pendingInputTranscript += text;
        this.emit({
          type: "input_transcript",
          text,
          finalized: false,
          turnId: this.currentTurnId,
        });
      }
    }

    const modelTurn = asRecord(content.modelTurn);
    if (modelTurn !== null && Array.isArray(modelTurn.parts)) {
      this.flushPendingInputTranscript();
      for (const rawPart of modelTurn.parts) {
        const part = asRecord(rawPart);
        if (part === null || part.thought === true) {
          continue;
        }
        const inlineData = asRecord(part.inlineData);
        if (
          inlineData !== null &&
          typeof inlineData.data === "string" &&
          inlineData.data.length > 0
        ) {
          const mimeType = typeof inlineData.mimeType === "string" ? inlineData.mimeType : "";
          if (mimeType.length === 0 || mimeType.startsWith("audio/pcm")) {
            this.pushAudio(base64ToBytes(inlineData.data));
          }
        }
      }
    }

    const outputTranscription = asRecord(content.outputTranscription);
    if (outputTranscription !== null) {
      this.flushPendingInputTranscript();
      const text = typeof outputTranscription.text === "string" ? outputTranscription.text : "";
      const finished = outputTranscription.finished === true;
      if (finished) {
        const combined = `${this.pendingOutputTranscript}${text}`.trim();
        this.pendingOutputTranscript = "";
        if (combined.length > 0) {
          this.emit({
            type: "output_transcript",
            text: combined,
            finalized: true,
            turnId: this.currentTurnId,
          });
        }
      } else if (text.length > 0) {
        this.pendingOutputTranscript += text;
        this.emit({
          type: "output_transcript",
          text,
          finalized: false,
          turnId: this.currentTurnId,
        });
      }
    }

    if (content.generationComplete === true) {
      this.flushPendingOutputTranscript();
    }

    if (content.turnComplete === true) {
      this.flushPendingInputTranscript();
      this.flushPendingOutputTranscript();
      const completedTurnId = this.currentTurnId;
      this.advanceTurn();
      this.emit({ type: "turn_done", turnId: completedTurnId });
    }
  }

  private advanceTurn(): void {
    this.turnCounter += 1;
    this.currentTurnId = `gemini_turn_${String(this.turnCounter)}`;
  }

  private flushPendingInputTranscript(): void {
    const text = this.pendingInputTranscript.trim();
    this.pendingInputTranscript = "";
    if (text.length > 0) {
      this.emit({
        type: "input_transcript",
        text,
        finalized: true,
        turnId: this.currentTurnId,
      });
    }
  }

  private flushPendingOutputTranscript(): void {
    const text = this.pendingOutputTranscript.trim();
    this.pendingOutputTranscript = "";
    if (text.length > 0) {
      this.emit({
        type: "output_transcript",
        text,
        finalized: true,
        turnId: this.currentTurnId,
      });
    }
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

  private emit(event: LiveProviderEvent): void {
    for (const listener of Array.from(this.listeners)) {
      listener(event);
    }
  }
}

/**
 * Gemini Live (`BidiGenerateContent`) WebSocket adapter (`transport: "websocket"`).
 *
 * Proves `LiveVoiceProvider` against a non-OpenAI wire model:
 * - `x-goog-api-key` handshake header (never query-string credentials)
 * - `setup` / `setupComplete` handshake with `NON_BLOCKING` async tool declarations
 * - one `toolResponse` per call, sent with the action's outcome + `toolCallCancellation`
 * - `commentary` (`turnComplete: false`) and `speakable` (`turnComplete: true`) `clientContent`
 * - asymmetric PCM16 audio (16 kHz input resampled from 24 kHz relay; 24 kHz native output)
 * - barge-in (`serverContent.interrupted` + `realtimeInput.audioStreamEnd`)
 * - transparent session resumption (`sessionResumptionUpdate` + `goAway` reconnect)
 */
export class GeminiLiveProvider implements LiveVoiceProvider {
  readonly id = "gemini-live";
  readonly transports: readonly LiveVoiceTransport[] = ["websocket"];

  private readonly apiKey?: string;
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly inputSampleRate: number;
  private readonly outputSampleRate: number;
  private readonly resumptionHandle?: string;
  private readonly autoResume: boolean;
  private readonly onResumptionHandle?: (handle: string) => void;
  private readonly headers: Record<string, string>;
  private readonly createWebSocket: AdapterWebSocketFactory;
  private callCounter = 0;

  constructor(options: GeminiLiveProviderOptions = {}) {
    this.apiKey = options.apiKey;
    this.baseUrl = (options.baseUrl ?? DEFAULT_GEMINI_LIVE_BASE_URL).replace(/\/+$/, "");
    this.model = normalizeModelName(options.model ?? DEFAULT_GEMINI_LIVE_MODEL);
    this.inputSampleRate = options.inputSampleRate ?? DEFAULT_GEMINI_LIVE_INPUT_SAMPLE_RATE;
    this.outputSampleRate = options.outputSampleRate ?? DEFAULT_GEMINI_LIVE_OUTPUT_SAMPLE_RATE;
    this.resumptionHandle = options.resumptionHandle;
    this.autoResume = options.autoResume ?? true;
    this.onResumptionHandle = options.onResumptionHandle;
    this.headers = { ...options.headers };
    this.createWebSocket = options.createWebSocket ?? defaultCreateWebSocket;
  }

  async startWebSocketCall(input: StartWebSocketCallInput): Promise<StartWebSocketCallResult> {
    this.callCounter += 1;
    const providerCallId = `gemini_${String(this.callCounter)}`;

    const headers: Record<string, string> = { ...this.headers };
    if (
      this.apiKey !== undefined &&
      this.apiKey.trim().length > 0 &&
      headers["x-goog-api-key"] === undefined
    ) {
      headers["x-goog-api-key"] = this.apiKey;
    }

    const ws = this.createWebSocket(this.baseUrl, { headers });
    await waitForSocketOpen(ws, input.signal);

    const session = new GeminiLiveSession(ws, {
      url: this.baseUrl,
      headers,
      model: this.model,
      instructions: input.instructions,
      voice: input.voice,
      inputSampleRate: this.inputSampleRate,
      outputSampleRate: this.outputSampleRate,
      resumptionHandle: this.resumptionHandle,
      autoResume: this.autoResume,
      onResumptionHandle: this.onResumptionHandle,
      createWebSocket: this.createWebSocket,
    });
    await session.initialize(input.signal);

    return {
      providerCallId,
      session,
      sampleRate: this.outputSampleRate,
      encoding: "pcm16",
      audioSink: session.createAudioSink(),
      audioStream: session.createAudioStream(),
    };
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

function parseJsonRecord(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== "string") {
    return null;
  }
  try {
    return asRecord(JSON.parse(raw) as unknown);
  } catch {
    return null;
  }
}

function extractGeminiError(rawError: unknown): { message: string; code?: string } {
  const errObj = asRecord(rawError);
  if (errObj === null) {
    return { message: "Gemini Live provider error" };
  }
  const message =
    typeof errObj.message === "string" && errObj.message.length > 0
      ? errObj.message
      : "Gemini Live provider error";
  const code =
    typeof errObj.status === "string"
      ? errObj.status
      : typeof errObj.code === "number" || typeof errObj.code === "string"
        ? String(errObj.code)
        : undefined;
  return { message, ...(code !== undefined ? { code } : {}) };
}
