import { type ErrorCode, ProblemDetailsSchema, USP_BASE_PATH } from "../schemas/common";
import type { InfoResponse } from "../schemas/info";
import { SendMessageResponseSchema } from "../schemas/messages";
import { ListSessionsResponseSchema, type SessionSummary } from "../schemas/sessions";
import { parseSseStream, type RawSseFrame } from "../sse-client";
import { generateUuidV7 } from "../uuidv7";
import type { ConformanceCheckResult, ConformanceRunnerOptions } from "./types";

export { generateUuidV7 };

export const LIVE_EVENT_NAMES = new Set([
  "message.partial",
  "text.delta",
  "thinking.delta",
  "tool.progress",
  "run.wait.updated",
  "session.options.updated",
  "plan.updated",
  "plan.removed",
  "session.updated",
  "live.started",
  "live.transcript",
  "live.status",
  "live.composer_pull",
  "live.ended",
  "replay.complete",
]);

export const WRONG_ACTION_HASH =
  "sha256:0000000000000000000000000000000000000000000000000000000000000000";

/** Extract the pairing code from a `#pair=<code>` link or return a bare code as-is. */
export function extractPairingCode(linkOrCode: string): string {
  const trimmed = linkOrCode.trim();
  if (trimmed.length === 0) {
    throw new TypeError("Pairing link or code must be non-empty");
  }
  const hashIndex = trimmed.indexOf("#pair=");
  if (hashIndex !== -1) {
    const code = trimmed.slice(hashIndex + "#pair=".length).split("&")[0] ?? "";
    if (code.length === 0) {
      throw new TypeError(`Pairing link "${linkOrCode}" has an empty #pair= fragment`);
    }
    return decodeURIComponent(code);
  }
  return trimmed;
}

/** Derive base URL from a pairing link when `--url` is omitted. */
export function extractBaseUrlFromPairingLink(link: string): string | null {
  try {
    const parsed = new URL(link);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.origin;
    }
    return null;
  } catch {
    return null;
  }
}

export class CheckSkipError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "CheckSkipError";
  }
}

export function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function assertProblem(
  response: Response,
  expectedStatus: number,
  expectedCode: ErrorCode,
  context: string,
): Promise<void> {
  const text = await response.text();
  assert(
    response.status === expectedStatus,
    `${context}: expected HTTP ${expectedStatus}, got ${response.status} (${text.slice(0, 200)})`,
  );
  const contentType = response.headers.get("content-type") ?? "";
  assert(
    contentType.toLowerCase().includes("application/problem+json"),
    `${context}: expected application/problem+json Content-Type, got "${contentType}"`,
  );
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(text);
  } catch {
    throw new Error(`${context}: response body is not valid JSON: ${text.slice(0, 200)}`);
  }
  const parsed = ProblemDetailsSchema.safeParse(parsedJson);
  assert(
    parsed.success,
    `${context}: response did not match RFC 9457 ProblemDetailsSchema: ${parsed.success ? "" : parsed.error.message}`,
  );
  assert(
    parsed.data.code === expectedCode,
    `${context}: expected problem code "${expectedCode}", got "${parsed.data.code}"`,
  );
}

export interface CollectedStream {
  readonly frames: RawSseFrame[];
  waitFor: (
    predicate: (frame: RawSseFrame) => boolean,
    label: string,
    timeoutMs?: number,
  ) => Promise<RawSseFrame>;
  waitForClose: (timeoutMs?: number) => Promise<void>;
  close: () => void;
}

export async function openCollectedStream(
  url: string,
  headers: Record<string, string>,
  defaultTimeoutMs: number,
): Promise<CollectedStream> {
  const controller = new AbortController();
  const response = await fetch(url, {
    method: "GET",
    headers: {
      Accept: "text/event-stream",
      "Cache-Control": "no-cache",
      ...headers,
    },
    signal: controller.signal,
  });
  if (!response.ok || response.body === null) {
    const bodyText = await response.text().catch(() => "");
    controller.abort();
    throw new Error(
      `Failed to open SSE stream ${url}: HTTP ${response.status} (${bodyText.slice(0, 200)})`,
    );
  }

  const frames: RawSseFrame[] = [];
  const waiters: Array<{
    predicate: (frame: RawSseFrame) => boolean;
    resolve: (frame: RawSseFrame) => void;
  }> = [];

  let closed = false;
  const closeWaiters: Array<() => void> = [];
  const markClosed = (): void => {
    if (closed) return;
    closed = true;
    while (closeWaiters.length > 0) {
      closeWaiters.shift()?.();
    }
  };

  void parseSseStream(
    response.body,
    (frame) => {
      frames.push(frame);
      for (let i = waiters.length - 1; i >= 0; i -= 1) {
        const waiter = waiters[i];
        if (waiter?.predicate(frame)) {
          waiters.splice(i, 1);
          waiter.resolve(frame);
        }
      }
    },
    undefined,
    controller.signal,
  )
    .catch(() => {
      // Stream aborted/closed cleanly.
    })
    .finally(() => {
      markClosed();
    });

  return {
    frames,
    waitFor(predicate, label, timeoutMs = defaultTimeoutMs): Promise<RawSseFrame> {
      const existing = frames.find(predicate);
      if (existing !== undefined) {
        return Promise.resolve(existing);
      }
      return new Promise<RawSseFrame>((resolve, reject) => {
        const entry = {
          predicate,
          resolve: (frame: RawSseFrame) => {
            clearTimeout(timer);
            resolve(frame);
          },
        };
        const timer = setTimeout(() => {
          const idx = waiters.indexOf(entry);
          if (idx !== -1) {
            waiters.splice(idx, 1);
          }
          reject(
            new Error(
              `Timed out after ${timeoutMs}ms waiting for SSE frame (${label}); received ${frames.length} frames [${frames.map((f) => f.event).join(", ")}]`,
            ),
          );
        }, timeoutMs);
        waiters.push(entry);
      });
    },
    waitForClose(timeoutMs = defaultTimeoutMs): Promise<void> {
      if (closed) {
        return Promise.resolve();
      }
      return new Promise<void>((resolve, reject) => {
        const onClosed = (): void => {
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(() => {
          const idx = closeWaiters.indexOf(onClosed);
          if (idx !== -1) {
            closeWaiters.splice(idx, 1);
          }
          reject(new Error(`Timed out after ${timeoutMs}ms waiting for SSE stream to close`));
        }, timeoutMs);
        closeWaiters.push(onClosed);
      });
    },
    close(): void {
      controller.abort();
    },
  };
}

export function parseFrameJson(frame: RawSseFrame): Record<string, unknown> {
  return JSON.parse(frame.data) as Record<string, unknown>;
}

export interface ConformanceContext {
  readonly options: ConformanceRunnerOptions;
  readonly timeoutMs: number;
  readonly checks: ConformanceCheckResult[];
  normalizedBaseUrl: string;
  secureOrigin: string;
  primaryToken: string;
  primaryDeviceId: string;
  readOnlyToken: string | null;
  sendOnlyToken: string | null;
  info: InfoResponse | null;
  sessionId: string;
  initialSession: SessionSummary | null;
  apiUrl: (path: string) => string;
  bearerHeaders: (extra?: Record<string, string>) => Record<string, string>;
  recordCheck: (
    id: string,
    name: string,
    fn: () => Promise<string | undefined>,
  ) => Promise<boolean>;
  discoverSession: () => Promise<SessionSummary>;
  emitQuickDurableEvent: () => Promise<void>;
  cleanupScopedCredentials: () => Promise<void>;
}

export function createConformanceContext(options: ConformanceRunnerOptions): ConformanceContext {
  const timeoutMs = options.timeoutMs ?? 5_000;
  const checks: ConformanceCheckResult[] = [];

  const ctx: ConformanceContext = {
    options,
    timeoutMs,
    checks,
    normalizedBaseUrl: options.baseUrl.replace(/\/+$/, ""),
    secureOrigin: "",
    primaryToken: "",
    primaryDeviceId: "",
    readOnlyToken: null,
    sendOnlyToken: null,
    info: null,
    sessionId: options.sessionId ?? "",
    initialSession: null,

    apiUrl(path: string): string {
      return `${ctx.normalizedBaseUrl}${USP_BASE_PATH}${path}`;
    },

    bearerHeaders(extra?: Record<string, string>): Record<string, string> {
      return {
        Authorization: `Bearer ${ctx.primaryToken}`,
        ...extra,
      };
    },

    async recordCheck(
      id: string,
      name: string,
      fn: () => Promise<string | undefined>,
    ): Promise<boolean> {
      const t0 = Date.now();
      try {
        const detail = await fn();
        checks.push({
          id,
          name,
          status: "pass",
          duration_ms: Date.now() - t0,
          ...(detail !== undefined ? { detail } : {}),
        });
        return true;
      } catch (err) {
        if (err instanceof CheckSkipError) {
          checks.push({
            id,
            name,
            status: "skip",
            duration_ms: Date.now() - t0,
            detail: err.message,
          });
          return true;
        }
        checks.push({
          id,
          name,
          status: "fail",
          duration_ms: Date.now() - t0,
          detail: err instanceof Error ? err.message : String(err),
        });
        return false;
      }
    },

    async discoverSession(): Promise<SessionSummary> {
      const res = await fetch(ctx.apiUrl("/sessions"), { headers: ctx.bearerHeaders() });
      const text = await res.text();
      assert(res.status === 200, `GET /sessions returned HTTP ${res.status}: ${text}`);
      const parsed = ListSessionsResponseSchema.safeParse(JSON.parse(text));
      assert(
        parsed.success,
        `GET /sessions schema invalid: ${parsed.success ? "" : parsed.error.message}`,
      );
      assert(parsed.data.sessions.length > 0, "Backend must expose at least one session");
      const chosen =
        (ctx.sessionId !== ""
          ? parsed.data.sessions.find((s) => s.id === ctx.sessionId)
          : parsed.data.sessions.find((s) => s.default === true)) ?? parsed.data.sessions[0];
      assert(chosen !== undefined, `Target session "${ctx.sessionId}" not found`);
      ctx.sessionId = chosen.id;
      return chosen;
    },

    // Without an advertised command the ping starts a real run, so wait for it to finish: later
    // checks need an idle session and a `last_seq` that has stopped moving.
    async emitQuickDurableEvent(): Promise<void> {
      const firstCommand = ctx.info?.commands?.[0];
      const text = firstCommand !== undefined ? `/${firstCommand.name}` : "conformance ping";
      const sessionPath = `/sessions/${encodeURIComponent(ctx.sessionId)}`;
      const stream = await openCollectedStream(
        ctx.apiUrl(`${sessionPath}/events`),
        ctx.bearerHeaders(),
        ctx.timeoutMs,
      );
      try {
        await stream.waitFor((f) => f.event === "replay.complete", "ping replay.complete");
        const startCount = stream.frames.length;

        const res = await fetch(ctx.apiUrl(`${sessionPath}/messages`), {
          method: "POST",
          headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({
            idempotency_key: generateUuidV7(),
            text,
            _usp_unknown_ok: true,
          }),
        });
        assert(
          res.status === 202,
          `emitQuickDurableEvent POST /messages returned HTTP ${res.status}`,
        );
        const sent = SendMessageResponseSchema.parse(await res.json());
        if (sent.disposition !== "handled") {
          await stream.waitFor(
            (f) =>
              f.event === "run.finished" &&
              stream.frames.indexOf(f) >= startCount &&
              (sent.run_id === undefined || parseFrameJson(f).run_id === sent.run_id),
            "ping run.finished",
            ctx.timeoutMs * 2,
          );
        }
      } finally {
        stream.close();
      }
    },

    async cleanupScopedCredentials(): Promise<void> {
      const tokens = [ctx.readOnlyToken, ctx.sendOnlyToken].filter((t): t is string => t !== null);
      ctx.readOnlyToken = null;
      ctx.sendOnlyToken = null;
      await Promise.all(
        tokens.map((token) =>
          fetch(ctx.apiUrl("/devices/current"), {
            method: "DELETE",
            headers: { Authorization: `Bearer ${token}` },
          }).catch(() => undefined),
        ),
      );
    },
  };

  return ctx;
}
