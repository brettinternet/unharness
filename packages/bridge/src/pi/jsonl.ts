/**
 * Strict LF-only JSONL framing and subprocess RPC client for `pi --mode rpc`.
 *
 * Splits records strictly on ASCII LF (`0x0A`), stripping an optional single
 * preceding CR (`0x0D`) for CRLF tolerance. Never splits on Unicode line or
 * paragraph separators (`U+2028`, `U+2029`), which are valid inside JSON strings.
 */

import { AgentRejectedError, AgentUnavailableError } from "../adapter";

const LF_BYTE = 0x0a;
const CR_BYTE = 0x0d;

/** Pi answered a command with an error. */
export class PiRpcError extends AgentRejectedError {
  readonly command: string;

  constructor(command: string, message: string) {
    super(message);
    this.name = "PiRpcError";
    this.command = command;
  }
}

/**
 * Stateful byte-level LF-only frame splitter for strict JSONL streams.
 */
export class LfJsonlSplitter {
  private buffer: Uint8Array = new Uint8Array(0);
  private readonly decoder = new TextDecoder("utf-8");

  /**
   * Push a raw byte chunk and return all complete LF-terminated UTF-8 lines.
   */
  push(chunk: Uint8Array): string[] {
    if (chunk.byteLength === 0) {
      return [];
    }
    const combined = new Uint8Array(this.buffer.byteLength + chunk.byteLength);
    combined.set(this.buffer, 0);
    combined.set(chunk, this.buffer.byteLength);

    const lines: string[] = [];
    let frameStart = 0;

    for (let i = 0; i < combined.byteLength; i += 1) {
      if (combined[i] === LF_BYTE) {
        const frameEnd = i > frameStart && combined[i - 1] === CR_BYTE ? i - 1 : i;
        if (frameEnd > frameStart) {
          lines.push(this.decoder.decode(combined.subarray(frameStart, frameEnd)));
        }
        frameStart = i + 1;
      }
    }

    this.buffer = frameStart < combined.byteLength ? combined.slice(frameStart) : new Uint8Array(0);
    return lines;
  }

  /**
   * Flush any remaining non-empty trailing frame on EOF.
   */
  flush(): string | null {
    if (this.buffer.byteLength === 0) {
      return null;
    }
    let end = this.buffer.byteLength;
    if (end > 0 && this.buffer[end - 1] === CR_BYTE) {
      end -= 1;
    }
    const remaining = end > 0 ? this.decoder.decode(this.buffer.subarray(0, end)) : null;
    this.buffer = new Uint8Array(0);
    return remaining;
  }
}

export interface PiRpcClientOptions {
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly env: Record<string, string>;
  readonly onEvent?: (record: Record<string, unknown>) => void;
  readonly onExit?: (info: {
    code: number | null;
    signal: string | null;
    stderrExcerpt: string;
  }) => void;
  readonly requestTimeoutMs?: number;
}

interface PendingCommand {
  readonly command: string;
  resolve: (data: unknown) => void;
  readonly onSuccess?: (data: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const MAX_STDERR_BYTES = 4096;
/** How long output written before the exit may take to arrive once the process is gone. */
const EXIT_DRAIN_MS = 250;

export class PiRpcClient {
  private readonly proc: ReturnType<typeof Bun.spawn>;
  private readonly onEvent?: (record: Record<string, unknown>) => void;
  private readonly onExit?: (info: {
    code: number | null;
    signal: string | null;
    stderrExcerpt: string;
  }) => void;
  private readonly requestTimeoutMs: number;
  private readonly encoder = new TextEncoder();
  private readonly splitter = new LfJsonlSplitter();
  private readonly pending = new Map<string, PendingCommand>();

  private readonly exitReported: Promise<void>;
  private nextId = 1;
  private closed = false;
  private stderrBuf = "";

  constructor(options: PiRpcClientOptions) {
    this.onEvent = options.onEvent;
    this.onExit = options.onExit;
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;

    this.proc = Bun.spawn([...options.argv], {
      cwd: options.cwd,
      env: options.env,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });

    const stdoutDone = this.readStdout();
    void this.readStderr();
    this.exitReported = this.watchExit(stdoutDone);
  }

  private async readStdout(): Promise<void> {
    const stdout = this.proc.stdout;
    if (stdout === undefined || typeof stdout === "number") {
      return;
    }
    const reader = stdout.getReader();
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value === undefined) continue;
        const lines = this.splitter.push(value);
        for (const line of lines) {
          this.handleLine(line);
        }
      }
      const trailing = this.splitter.flush();
      if (trailing !== null) {
        this.handleLine(trailing);
      }
    } catch {
      // Stream closed on process exit
    } finally {
      reader.releaseLock();
    }
  }

  private async readStderr(): Promise<void> {
    const stderr = this.proc.stderr;
    if (stderr === undefined || typeof stderr === "number") {
      return;
    }
    const reader = stderr.getReader();
    const decoder = new TextDecoder("utf-8", { fatal: false });
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value === undefined) continue;
        if (this.stderrBuf.length < MAX_STDERR_BYTES) {
          this.stderrBuf += decoder.decode(value, { stream: true });
          if (this.stderrBuf.length > MAX_STDERR_BYTES) {
            this.stderrBuf = this.stderrBuf.slice(-MAX_STDERR_BYTES);
          }
        }
      }
    } catch {
      // Stream closed
    } finally {
      reader.releaseLock();
    }
  }

  private async watchExit(stdoutDone: Promise<void>): Promise<void> {
    const code = await this.proc.exited;
    const signal = typeof this.proc.signalCode === "string" ? this.proc.signalCode : null;
    this.closed = true;
    // The last records can still be in the pipe, such as the end of a run that did finish. A child
    // of the process may hold the pipe open, so the wait is bounded.
    await Promise.race([stdoutDone, Bun.sleep(EXIT_DRAIN_MS)]);

    const exitErr = new Error(
      `Pi RPC process exited (code=${String(code)}, signal=${String(signal)})`,
    );
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(exitErr);
      this.pending.delete(id);
    }
    // Callers record the outcome of their command before the exit is reported.
    await Bun.sleep(0);

    this.onExit?.({
      code: typeof code === "number" ? code : null,
      signal,
      stderrExcerpt: this.stderrBuf.trim(),
    });
  }

  private handleLine(line: string): void {
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return;
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return;
    }
    const record = parsed as Record<string, unknown>;

    if (record.type === "response" && typeof record.id === "string") {
      const entry = this.pending.get(record.id);
      if (entry !== undefined) {
        this.pending.delete(record.id);
        clearTimeout(entry.timer);
        if (record.success === true) {
          entry.onSuccess?.(record.data);
          entry.resolve(record.data);
        } else {
          const errMsg =
            typeof record.error === "string"
              ? record.error
              : `Pi RPC command "${entry.command}" failed`;
          entry.reject(new PiRpcError(entry.command, errMsg));
        }
        return;
      }
    }

    this.onEvent?.(record);
  }

  sendRaw(record: Record<string, unknown>): void {
    if (this.closed) {
      throw new AgentUnavailableError("Cannot write to closed Pi RPC process");
    }
    const stdin = this.proc.stdin;
    if (stdin === undefined || typeof stdin === "number") {
      throw new AgentUnavailableError("Pi RPC stdin is not writable");
    }
    const payload = `${JSON.stringify(record)}\n`;
    stdin.write(this.encoder.encode(payload));
  }

  /** `onSuccess` runs before the next record is read; the promise resolves after its whole chunk. */
  command<T = unknown>(
    type: string,
    params?: Record<string, unknown>,
    onSuccess?: (data: unknown) => void,
    timeoutMs = this.requestTimeoutMs,
  ): Promise<T> {
    if (this.closed) {
      return Promise.reject(
        new AgentUnavailableError(`Pi RPC process is closed (command=${type})`),
      );
    }
    const id = `rpc_${this.nextId++}`;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Pi RPC command "${type}" timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      this.pending.set(id, {
        command: type,
        resolve: resolve as (data: unknown) => void,
        onSuccess,
        reject,
        timer,
      });

      try {
        this.sendRaw({ id, type, ...(params ?? {}) });
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  async close(graceMs = 1500): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    const stdin = this.proc.stdin;
    if (stdin !== undefined && typeof stdin !== "number") {
      try {
        void stdin.end();
      } catch {
        // Ignore
      }
    }
    const exitedEarly = await Promise.race([
      this.proc.exited.then(() => true),
      Bun.sleep(Math.min(graceMs, 500)).then(() => false),
    ]);
    if (!exitedEarly) {
      try {
        this.proc.kill("SIGTERM");
      } catch {
        // Already exited
      }
      const exitedAfterTerm = await Promise.race([
        this.proc.exited.then(() => true),
        Bun.sleep(graceMs).then(() => false),
      ]);
      if (!exitedAfterTerm) {
        try {
          this.proc.kill("SIGKILL");
        } catch {
          // Already exited
        }
      }
    }
    await this.exitReported;
  }
}
