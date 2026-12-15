import type { ExtraHeaders } from "./problem";

const utf8Encoder = new TextEncoder();

/** Default SSE keepalive interval (`: ping` comment every 20 seconds per USP §3). */
export const DEFAULT_SSE_KEEPALIVE_INTERVAL_MS = 20_000;

export const SSE_HEADERS: Readonly<Record<string, string>> = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
  Connection: "keep-alive",
  "X-Accel-Buffering": "no",
};

/** Format a single SSE event frame (`id?`, `event`, JSON `data`, terminating blank line). */
export function formatSseEvent(event: string, data: unknown, id?: string): string {
  if (event.length === 0 || /[\r\n]/.test(event)) {
    throw new TypeError(`Invalid SSE event name: ${JSON.stringify(event)}`);
  }
  const lines: string[] = [];
  if (id !== undefined) {
    if (/[\r\n\0]/.test(id)) {
      throw new TypeError(`Invalid SSE event id: ${JSON.stringify(id)}`);
    }
    lines.push(`id: ${id}`);
  }
  lines.push(`event: ${event}`);
  lines.push(`data: ${JSON.stringify(data)}`);
  lines.push("", "");
  return lines.join("\n");
}

/** Format an SSE comment line (defaults to `: ping` keepalive). */
export function formatSseComment(comment = "ping"): string {
  if (/[\r\n]/.test(comment)) {
    throw new TypeError(`Invalid SSE comment: ${JSON.stringify(comment)}`);
  }
  return `: ${comment}\n\n`;
}

export interface SseStreamOptions {
  /** Keepalive `: ping` interval in ms (default: 20_000). Set `0` to disable keepalives. */
  keepaliveIntervalMs?: number;
  /** Optional abort signal (e.g. `request.signal`) that closes the stream when aborted. */
  signal?: AbortSignal;
  /** Invoked at most once when the stream closes or the client disconnects. */
  onClose?: () => void;
}

export interface SseStreamHandle {
  readonly stream: ReadableStream<Uint8Array>;
  response: (extraHeaders?: ExtraHeaders) => Response;
  send: (event: string, data: unknown, id?: string) => boolean;
  sendComment: (comment?: string) => boolean;
  close: () => void;
  isClosed: () => boolean;
}

/**
 * Create a streaming SSE response handle with automatic `: ping` keepalives and
 * idempotent teardown on client disconnect, abort, or explicit `close()`.
 */
export function createSseStream(options: SseStreamOptions = {}): SseStreamHandle {
  const keepaliveIntervalMs = options.keepaliveIntervalMs ?? DEFAULT_SSE_KEEPALIVE_INTERVAL_MS;
  if (!Number.isFinite(keepaliveIntervalMs) || keepaliveIntervalMs < 0) {
    throw new RangeError(`keepaliveIntervalMs must be >= 0, got ${String(keepaliveIntervalMs)}`);
  }

  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  let closed = false;
  let keepaliveTimer: ReturnType<typeof setInterval> | null = null;

  const cleanup = (closeController: boolean): void => {
    if (closed) {
      return;
    }
    closed = true;
    if (keepaliveTimer !== null) {
      clearInterval(keepaliveTimer);
      keepaliveTimer = null;
    }
    options.signal?.removeEventListener("abort", onAbort);
    if (closeController && controller !== null) {
      try {
        controller.close();
      } catch {
        // Ignore if stream was already closed or errored by the consumer.
      }
    }
    controller = null;
    options.onClose?.();
  };

  const onAbort = (): void => {
    cleanup(true);
  };

  const enqueueText = (text: string): boolean => {
    if (closed || controller === null) {
      return false;
    }
    try {
      controller.enqueue(utf8Encoder.encode(text));
      return true;
    } catch {
      cleanup(false);
      return false;
    }
  };

  const stream = new ReadableStream<Uint8Array>({
    start(ctrl) {
      controller = ctrl;
      if (options.signal?.aborted) {
        cleanup(true);
        return;
      }
      options.signal?.addEventListener("abort", onAbort, { once: true });
      if (keepaliveIntervalMs > 0) {
        keepaliveTimer = setInterval(() => {
          enqueueText(formatSseComment("ping"));
        }, keepaliveIntervalMs);
      }
    },
    cancel() {
      cleanup(false);
    },
  });

  return {
    stream,
    response(extraHeaders?: ExtraHeaders): Response {
      const headers = new Headers(SSE_HEADERS);
      if (extraHeaders !== undefined) {
        const extra = new Headers(extraHeaders);
        extra.forEach((value, key) => {
          headers.set(key, value);
        });
      }
      return new Response(stream, { status: 200, headers });
    },
    send(event: string, data: unknown, id?: string): boolean {
      return enqueueText(formatSseEvent(event, data, id));
    },
    sendComment(comment = "ping"): boolean {
      return enqueueText(formatSseComment(comment));
    },
    close(): void {
      cleanup(true);
    },
    isClosed(): boolean {
      return closed;
    },
  };
}
