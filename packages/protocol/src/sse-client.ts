import { formatEventId, parseEventId } from "./schemas/common";
import {
  type KnownBackendStreamEvent,
  type KnownSessionStreamEvent,
  type ParsedBackendStreamEvent,
  type ParsedSessionStreamEvent,
  parseBackendStreamEvent,
  parseSessionStreamEvent,
  type SessionSnapshotEvent,
} from "./schemas/events";
import type { MessagePart } from "./schemas/messages";
import { assertSecureUspUrl } from "./transport";

export type UspAuth = { mode: "bearer"; token: string } | { mode: "cookie" };

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface RawSseFrame {
  event: string;
  data: string;
  id?: string;
  retry?: number;
}

export interface DraftMessage {
  message_id: string;
  run_id: string;
  parts: MessagePart[];
}

export interface SseClientOptions {
  /** Full USP SSE endpoint URL (e.g. `https://agent.example.ts.net/usp/v0/sessions/main/events`). */
  url: string | URL;
  /** Credentials sent via `Authorization: Bearer ...` header or same-origin `HttpOnly` cookie. */
  auth: UspAuth;
  /** Custom fetch implementation (defaults to global `fetch`). */
  fetch?: FetchLike;
  /** Reconnect after this many ms without any bytes/keepalive comments (default: 45_000). */
  keepaliveTimeoutMs?: number;
  /** Initial reconnect backoff delay in ms (default: 500). */
  reconnectBaseDelayMs?: number;
  /** Maximum reconnect backoff delay in ms (default: 30_000). */
  reconnectMaxDelayMs?: number;
  /** Injectable PRNG for deterministic jitter in tests (defaults to `Math.random`). */
  random?: () => number;
  /** Optional external AbortSignal to stop the stream. */
  signal?: AbortSignal;
  /** Called whenever a connection opens (`200 text/event-stream`). */
  onOpen?: () => void;
  /** Called on recoverable stream/network/parse errors (client will reconnect unless closed). */
  onError?: (error: Error) => void;
  /** Called when a keepalive timeout triggers a reconnect. */
  onKeepaliveTimeout?: () => void;
}

export interface SessionStreamOptions extends SseClientOptions {
  /** Optional initial `<epoch>:<seq>` cursor from local cache for cold-start resume. */
  initialLastEventId?: string | null;
  /** Called on every known or unknown parsed session event (after deduplication). */
  onEvent?: (event: ParsedSessionStreamEvent) => void;
  /** Called when `session.snapshot` is received. `epochChanged` is true when replacing a prior epoch. */
  onSnapshot?: (snapshot: SessionSnapshotEvent, meta: { epochChanged: boolean }) => void;
  /** Called when a live draft is created or updated (`message.partial`, `text.delta`, `thinking.delta`). */
  onDraftChange?: (draft: DraftMessage) => void;
  /** Called when a draft is cleared (replaced by durable `message.created` or reset by `session.snapshot`). */
  onDraftClear?: (messageId: string) => void;
}

export interface BackendStreamOptions extends SseClientOptions {
  /** Called on every known or unknown parsed backend event. */
  onEvent?: (event: ParsedBackendStreamEvent) => void;
}

export const DEFAULT_KEEPALIVE_TIMEOUT_MS = 45_000;
export const DEFAULT_RECONNECT_BASE_DELAY_MS = 500;
export const DEFAULT_RECONNECT_MAX_DELAY_MS = 30_000;

export class SseHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "SseHttpError";
    this.status = status;
  }
}

export class SseKeepaliveTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`SSE stream silent for ${timeoutMs}ms; reconnecting`);
    this.name = "SseKeepaliveTimeoutError";
  }
}

/**
 * Parse a `ReadableStream<Uint8Array>` of `text/event-stream` bytes into SSE frames.
 * Invokes `onActivity` on any received bytes (including `: ping` keepalive comments).
 */
export async function parseSseStream(
  stream: ReadableStream<Uint8Array>,
  onFrame: (frame: RawSseFrame) => void,
  onActivity?: () => void,
  signal?: AbortSignal,
): Promise<void> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();

  const onAbort = (): void => {
    void reader.cancel().catch(() => {});
  };
  if (signal?.aborted) {
    onAbort();
  } else {
    signal?.addEventListener("abort", onAbort, { once: true });
  }

  let buffer = "";
  let eventName = "";
  let dataLines: string[] = [];
  let eventId: string | undefined;
  let retryMs: number | undefined;
  let hasData = false;

  const dispatch = (): void => {
    if (!hasData && eventName === "" && eventId === undefined && retryMs === undefined) {
      return;
    }
    if (hasData) {
      const frame: RawSseFrame = {
        event: eventName === "" ? "message" : eventName,
        data: dataLines.join("\n"),
      };
      if (eventId !== undefined) {
        frame.id = eventId;
      }
      if (retryMs !== undefined) {
        frame.retry = retryMs;
      }
      onFrame(frame);
    }
    eventName = "";
    dataLines = [];
    eventId = undefined;
    retryMs = undefined;
    hasData = false;
  };

  const processLine = (rawLine: string): void => {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (line === "") {
      dispatch();
      return;
    }
    if (line.startsWith(":")) {
      // SSE comment (e.g. `: ping` keepalive). Activity already recorded.
      return;
    }
    const colonIndex = line.indexOf(":");
    const field = colonIndex === -1 ? line : line.slice(0, colonIndex);
    let value = colonIndex === -1 ? "" : line.slice(colonIndex + 1);
    if (value.startsWith(" ")) {
      value = value.slice(1);
    }

    switch (field) {
      case "event":
        eventName = value;
        break;
      case "data":
        dataLines.push(value);
        hasData = true;
        break;
      case "id":
        if (!value.includes("\0")) {
          eventId = value;
        }
        break;
      case "retry":
        if (/^[0-9]+$/.test(value)) {
          retryMs = Number(value);
        }
        break;
      default:
        // Unknown SSE field: ignore per WHATWG EventSource spec.
        break;
    }
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      onActivity?.();
      buffer += decoder.decode(value, { stream: true });

      let lineStart = 0;
      for (let i = 0; i < buffer.length; i += 1) {
        const ch = buffer.charCodeAt(i);
        if (ch === 10 /* \n */) {
          processLine(buffer.slice(lineStart, i));
          lineStart = i + 1;
        } else if (ch === 13 /* \r */) {
          // Wait if `\r` is the last char in chunk (could be `\r\n` split across chunks).
          if (i + 1 === buffer.length) {
            break;
          }
          processLine(buffer.slice(lineStart, i));
          if (buffer.charCodeAt(i + 1) === 10) {
            i += 1;
          }
          lineStart = i + 1;
        }
      }
      buffer = buffer.slice(lineStart);
    }

    const tail = decoder.decode();
    if (tail.length > 0) {
      buffer += tail;
    }
    if (buffer.length > 0) {
      processLine(buffer);
    }
    dispatch();
  } finally {
    signal?.removeEventListener("abort", onAbort);
    reader.releaseLock();
  }
}

function buildAuthFetchInit(
  auth: UspAuth,
  lastEventId: string | null,
  signal: AbortSignal,
): RequestInit {
  const headers: Record<string, string> = {
    Accept: "text/event-stream",
    "Cache-Control": "no-cache",
  };
  if (lastEventId !== null) {
    headers["Last-Event-ID"] = lastEventId;
  }

  if (auth.mode === "bearer") {
    if (auth.token.length === 0) {
      throw new TypeError("Bearer token must be non-empty");
    }
    headers.Authorization = `Bearer ${auth.token}`;
    return {
      method: "GET",
      headers,
      credentials: "omit",
      signal,
    };
  }

  return {
    method: "GET",
    headers,
    credentials: "same-origin",
    signal,
  };
}

function computeJitteredBackoffMs(
  attempt: number,
  baseDelayMs: number,
  maxDelayMs: number,
  random: () => number,
): number {
  const exp = Math.min(maxDelayMs, baseDelayMs * 2 ** Math.min(attempt, 16));
  const factor = 0.5 + random() * 0.5; // [0.5x, 1.0x] full jitter around exponential cap
  return Math.max(0, Math.round(exp * factor));
}

function appendDeltaPart(
  parts: MessagePart[],
  type: "text" | "thinking",
  delta: string,
): MessagePart[] {
  const next = parts.slice();
  const last = next[next.length - 1];
  if (last !== undefined && last.type === type) {
    next[next.length - 1] = { ...last, text: last.text + delta };
  } else {
    next.push({ type, text: delta });
  }
  return next;
}

class EpochMismatchResetError extends Error {
  constructor(expectedEpoch: string, receivedEpoch: string) {
    super(`Durable event epoch changed from "${expectedEpoch}" to "${receivedEpoch}"`);
    this.name = "EpochMismatchResetError";
  }
}

/**
 * Shared fetch-based ReadableStream SSE connection loop with keepalive watchdog and
 * jittered exponential backoff. Never places credentials in URL query strings.
 */
abstract class BaseSseClient {
  protected readonly url: URL;
  protected readonly auth: UspAuth;
  protected readonly fetchImpl: FetchLike;
  protected readonly keepaliveTimeoutMs: number;
  protected readonly reconnectBaseDelayMs: number;
  protected readonly reconnectMaxDelayMs: number;
  protected readonly random: () => number;
  protected readonly onOpen?: () => void;
  protected readonly onError?: (error: Error) => void;
  protected readonly onKeepaliveTimeout?: () => void;

  private closed = false;
  private started = false;
  private attempt = 0;
  private serverRetryMs: number | null = null;
  private activeAbort: AbortController | null = null;
  private keepaliveTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private wakeReconnect: (() => void) | null = null;
  private loopPromise: Promise<void> | null = null;
  private readonly externalSignal?: AbortSignal;
  private readonly onExternalAbort: () => void;

  constructor(options: SseClientOptions) {
    this.url = assertSecureUspUrl(options.url);
    this.auth = options.auth;
    this.fetchImpl = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.keepaliveTimeoutMs = options.keepaliveTimeoutMs ?? DEFAULT_KEEPALIVE_TIMEOUT_MS;
    this.reconnectBaseDelayMs = options.reconnectBaseDelayMs ?? DEFAULT_RECONNECT_BASE_DELAY_MS;
    this.reconnectMaxDelayMs = options.reconnectMaxDelayMs ?? DEFAULT_RECONNECT_MAX_DELAY_MS;
    this.random = options.random ?? Math.random;
    this.onOpen = options.onOpen;
    this.onError = options.onError;
    this.onKeepaliveTimeout = options.onKeepaliveTimeout;
    this.externalSignal = options.signal;
    this.onExternalAbort = () => this.close();
  }

  protected abstract getLastEventId(): string | null;
  protected abstract handleFrame(frame: RawSseFrame): void;
  protected onConnectionOpen(): void {}

  start(): void {
    if (this.started || this.closed) {
      return;
    }
    if (this.externalSignal?.aborted) {
      this.closed = true;
      return;
    }
    this.externalSignal?.addEventListener("abort", this.onExternalAbort, { once: true });
    this.started = true;
    this.loopPromise = this.runLoop();
  }

  /** Force an immediate reconnect (for example on `visibilitychange` visible or `online`). */
  reconnectNow(): void {
    if (this.closed) {
      return;
    }
    if (!this.started) {
      this.start();
      return;
    }
    this.attempt = 0;
    this.clearKeepaliveTimer();
    this.activeAbort?.abort();
    if (this.wakeReconnect !== null) {
      const wake = this.wakeReconnect;
      this.wakeReconnect = null;
      this.clearReconnectTimer();
      wake();
    }
  }

  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.externalSignal?.removeEventListener("abort", this.onExternalAbort);
    this.clearKeepaliveTimer();
    this.clearReconnectTimer();
    this.activeAbort?.abort();
    this.activeAbort = null;
    if (this.wakeReconnect !== null) {
      const wake = this.wakeReconnect;
      this.wakeReconnect = null;
      wake();
    }
  }

  /** Resolves once the client loop has fully exited after `close()`. */
  async waitUntilClosed(): Promise<void> {
    if (this.loopPromise !== null) {
      await this.loopPromise;
    }
  }

  private clearKeepaliveTimer(): void {
    if (this.keepaliveTimer !== null) {
      clearTimeout(this.keepaliveTimer);
      this.keepaliveTimer = null;
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private resetKeepaliveTimer(abortController: AbortController, onTimeout: () => void): void {
    this.clearKeepaliveTimer();
    if (this.closed || this.keepaliveTimeoutMs <= 0) {
      return;
    }
    this.keepaliveTimer = setTimeout(() => {
      onTimeout();
      abortController.abort();
    }, this.keepaliveTimeoutMs);
  }

  private async sleepBackoff(): Promise<void> {
    if (this.closed) {
      return;
    }
    const base = this.serverRetryMs ?? this.reconnectBaseDelayMs;
    const delayMs = computeJitteredBackoffMs(
      this.attempt,
      base,
      this.reconnectMaxDelayMs,
      this.random,
    );
    this.attempt += 1;

    await new Promise<void>((resolve) => {
      this.wakeReconnect = resolve;
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null;
        this.wakeReconnect = null;
        resolve();
      }, delayMs);
    });
  }

  private async runLoop(): Promise<void> {
    while (!this.closed) {
      const abortController = new AbortController();
      this.activeAbort = abortController;
      let timedOut = false;
      let immediateReconnect = false;

      const triggerKeepaliveTimeout = (): void => {
        timedOut = true;
        this.onKeepaliveTimeout?.();
      };

      try {
        // Re-validate URL before every request so invariants cannot be bypassed.
        const targetUrl = assertSecureUspUrl(this.url);
        const init = buildAuthFetchInit(this.auth, this.getLastEventId(), abortController.signal);
        this.resetKeepaliveTimer(abortController, triggerKeepaliveTimeout);

        const fetchFn = this.fetchImpl;
        const response = await fetchFn(targetUrl.toString(), init);
        if (!response.ok) {
          throw new SseHttpError(
            response.status,
            `SSE endpoint returned HTTP ${String(response.status)}`,
          );
        }
        if (response.body === null) {
          throw new Error("SSE response had an empty body");
        }

        this.attempt = 0;
        this.onConnectionOpen();
        this.onOpen?.();
        this.resetKeepaliveTimer(abortController, triggerKeepaliveTimeout);

        await parseSseStream(
          response.body,
          (frame) => {
            if (frame.retry !== undefined) {
              this.serverRetryMs = frame.retry;
            }
            this.handleFrame(frame);
          },
          () => {
            this.resetKeepaliveTimer(abortController, triggerKeepaliveTimeout);
          },
          abortController.signal,
        );
      } catch (err: unknown) {
        if (this.closed) {
          break;
        }
        if (err instanceof EpochMismatchResetError) {
          immediateReconnect = true;
        } else if (timedOut) {
          this.onError?.(new SseKeepaliveTimeoutError(this.keepaliveTimeoutMs));
        } else {
          const error = err instanceof Error ? err : new Error(String(err));
          this.onError?.(error);
        }
      } finally {
        this.clearKeepaliveTimer();
        if (this.activeAbort === abortController) {
          this.activeAbort = null;
        }
      }

      if (this.closed) {
        break;
      }
      if (!immediateReconnect) {
        await this.sleepBackoff();
      }
    }
  }
}

export interface SessionStreamState {
  epoch: string | null;
  lastDurableSeq: number;
  lastEventId: string | null;
  replaying: boolean;
}

/**
 * Resumable USP session SSE client (`GET /usp/v0/sessions/:id/events`).
 *
 * - Sends credentials exclusively via `Authorization: Bearer ...` header or same-origin cookie.
 * - Resumes from the last durable `<epoch>:<seq>` via `Last-Event-ID`.
 * - Deduplicates replayed durable events by `(epoch, seq)`.
 * - Resets local cursor and drafts on epoch-change `session.snapshot` (and forces a
 *   snapshot reconnect if an unexpected epoch change appears on a non-snapshot event).
 * - Maintains live `message.partial` / `text.delta` / `thinking.delta` drafts until replaced
 *   by the durable `message.created`.
 */
export class UspSessionStream extends BaseSseClient {
  private epoch: string | null = null;
  private lastDurableSeq = 0;
  private lastEventId: string | null = null;
  private replaying = true;
  private readonly drafts = new Map<string, DraftMessage>();
  private readonly onEvent?: (event: ParsedSessionStreamEvent) => void;
  private readonly onSnapshot?: (
    snapshot: SessionSnapshotEvent,
    meta: { epochChanged: boolean },
  ) => void;
  private readonly onDraftChange?: (draft: DraftMessage) => void;
  private readonly onDraftClear?: (messageId: string) => void;

  constructor(options: SessionStreamOptions) {
    super(options);
    this.onEvent = options.onEvent;
    this.onSnapshot = options.onSnapshot;
    this.onDraftChange = options.onDraftChange;
    this.onDraftClear = options.onDraftClear;

    if (options.initialLastEventId !== undefined && options.initialLastEventId !== null) {
      const parsed = parseEventId(options.initialLastEventId);
      if (parsed === null) {
        throw new TypeError(`Invalid initialLastEventId: "${options.initialLastEventId}"`);
      }
      this.epoch = parsed.epoch;
      this.lastDurableSeq = parsed.seq;
      this.lastEventId = formatEventId(parsed.epoch, parsed.seq);
    }
  }

  getState(): SessionStreamState {
    return {
      epoch: this.epoch,
      lastDurableSeq: this.lastDurableSeq,
      lastEventId: this.lastEventId,
      replaying: this.replaying,
    };
  }

  getDraft(messageId: string): DraftMessage | undefined {
    const draft = this.drafts.get(messageId);
    return draft === undefined ? undefined : { ...draft, parts: draft.parts.slice() };
  }

  getDrafts(): DraftMessage[] {
    return Array.from(this.drafts.values(), (draft) => ({
      ...draft,
      parts: draft.parts.slice(),
    }));
  }

  protected override getLastEventId(): string | null {
    return this.lastEventId;
  }

  protected override onConnectionOpen(): void {
    this.replaying = true;
  }

  protected override handleFrame(frame: RawSseFrame): void {
    let rawData: unknown;
    try {
      rawData = JSON.parse(frame.data);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.onError?.(new Error(`Invalid JSON in SSE event "${frame.event}": ${message}`));
      return;
    }

    const parsed = parseSessionStreamEvent(frame.event, rawData);
    if (!parsed.ok) {
      this.onError?.(
        new Error(`Malformed USP session event "${frame.event}": ${parsed.error.message}`),
      );
      return;
    }

    const event = parsed.value;
    if (!event.known) {
      // Forward compatibility: tolerate unknown event types without touching durable cursor.
      this.onEvent?.(event);
      return;
    }

    if (event.durable) {
      this.handleDurableEvent(event, frame.id);
      return;
    }

    this.handleLiveOrControlEvent(event, frame.id);
  }

  private handleDurableEvent(
    event: Extract<KnownSessionStreamEvent, { durable: true }>,
    frameId: string | undefined,
  ): void {
    const dataSeq = event.data.seq;
    let frameEpoch: string | null = this.epoch;
    let effectiveSeq = dataSeq;

    if (frameId !== undefined) {
      const parsedId = parseEventId(frameId);
      if (parsedId === null) {
        this.onError?.(new Error(`Malformed SSE event id "${frameId}" on "${event.event}"`));
        return;
      }
      if (parsedId.seq !== dataSeq) {
        this.onError?.(
          new Error(
            `SSE id seq (${String(parsedId.seq)}) does not match payload seq (${String(dataSeq)})`,
          ),
        );
        return;
      }
      if (this.epoch !== null && parsedId.epoch !== this.epoch) {
        // Epoch changed without a snapshot: reset cursor and force reconnect for a fresh snapshot.
        const previousEpoch = this.epoch;
        this.epoch = null;
        this.lastDurableSeq = 0;
        this.lastEventId = null;
        this.clearAllDrafts();
        throw new EpochMismatchResetError(previousEpoch, parsedId.epoch);
      }
      frameEpoch = parsedId.epoch;
      effectiveSeq = parsedId.seq;
    }

    // Deduplicate replayed durable events within the same epoch.
    if (this.epoch !== null && frameEpoch === this.epoch && effectiveSeq <= this.lastDurableSeq) {
      return;
    }

    if (frameEpoch !== null) {
      this.epoch = frameEpoch;
      this.lastEventId = formatEventId(frameEpoch, effectiveSeq);
    }
    this.lastDurableSeq = effectiveSeq;

    if (event.event === "message.created") {
      this.clearDraft(event.data.message_id);
    }

    this.onEvent?.(event);
  }

  private handleLiveOrControlEvent(
    event: Extract<KnownSessionStreamEvent, { durable: false }>,
    _frameId: string | undefined,
  ): void {
    switch (event.event) {
      case "session.snapshot": {
        const snapshot = event.data;
        const epochChanged = this.epoch !== null && this.epoch !== snapshot.epoch;
        this.epoch = snapshot.epoch;
        this.lastDurableSeq = snapshot.last_seq;
        this.lastEventId = formatEventId(snapshot.epoch, snapshot.last_seq);
        this.replaying = true;
        this.clearAllDrafts();
        this.onSnapshot?.(snapshot, { epochChanged });
        this.onEvent?.(event);
        return;
      }
      case "replay.complete": {
        this.replaying = false;
        this.onEvent?.(event);
        return;
      }
      case "message.partial": {
        const draft: DraftMessage = {
          message_id: event.data.message_id,
          run_id: event.data.run_id,
          parts: event.data.parts.slice(),
        };
        this.drafts.set(draft.message_id, draft);
        this.onDraftChange?.({ ...draft, parts: draft.parts.slice() });
        this.onEvent?.(event);
        return;
      }
      case "text.delta": {
        const existing = this.drafts.get(event.data.message_id);
        const draft: DraftMessage = {
          message_id: event.data.message_id,
          run_id: event.data.run_id,
          parts: appendDeltaPart(existing?.parts ?? [], "text", event.data.delta),
        };
        this.drafts.set(draft.message_id, draft);
        this.onDraftChange?.({ ...draft, parts: draft.parts.slice() });
        this.onEvent?.(event);
        return;
      }
      case "thinking.delta": {
        const existing = this.drafts.get(event.data.message_id);
        const draft: DraftMessage = {
          message_id: event.data.message_id,
          run_id: event.data.run_id,
          parts: appendDeltaPart(existing?.parts ?? [], "thinking", event.data.delta),
        };
        this.drafts.set(draft.message_id, draft);
        this.onDraftChange?.({ ...draft, parts: draft.parts.slice() });
        this.onEvent?.(event);
        return;
      }
      default: {
        // `session.updated`, `tool.progress`: non-durable live events (never advance lastEventId).
        this.onEvent?.(event);
        return;
      }
    }
  }

  private clearDraft(messageId: string): void {
    if (this.drafts.delete(messageId)) {
      this.onDraftClear?.(messageId);
    }
  }

  private clearAllDrafts(): void {
    const ids = Array.from(this.drafts.keys());
    this.drafts.clear();
    for (const id of ids) {
      this.onDraftClear?.(id);
    }
  }
}

/**
 * USP backend SSE client (`GET /usp/v0/events`).
 * Has no replay cursor: every reconnect receives a fresh `sessions.snapshot`.
 */
export class UspBackendStream extends BaseSseClient {
  private readonly onEvent?: (event: ParsedBackendStreamEvent) => void;

  constructor(options: BackendStreamOptions) {
    super(options);
    this.onEvent = options.onEvent;
  }

  protected override getLastEventId(): string | null {
    return null;
  }

  protected override handleFrame(frame: RawSseFrame): void {
    let rawData: unknown;
    try {
      rawData = JSON.parse(frame.data);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.onError?.(new Error(`Invalid JSON in backend SSE event "${frame.event}": ${message}`));
      return;
    }

    const parsed = parseBackendStreamEvent(frame.event, rawData);
    if (!parsed.ok) {
      this.onError?.(
        new Error(`Malformed USP backend event "${frame.event}": ${parsed.error.message}`),
      );
      return;
    }
    this.onEvent?.(parsed.value);
  }
}

export function createSessionStream(options: SessionStreamOptions): UspSessionStream {
  return new UspSessionStream(options);
}

export function createBackendStream(options: BackendStreamOptions): UspBackendStream {
  return new UspBackendStream(options);
}

export type { KnownBackendStreamEvent, KnownSessionStreamEvent };
