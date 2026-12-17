export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id: string | number;
  method: string;
  params?: unknown;
}

export interface JsonRpcNotification {
  jsonrpc: "2.0";
  method: string;
  params?: unknown;
}

export interface JsonRpcErrorObject {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number;
  result?: unknown;
  error?: JsonRpcErrorObject;
}

export class JsonRpcError extends Error {
  readonly code: number;
  readonly data?: unknown;

  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = "JsonRpcError";
    this.code = code;
    this.data = data;
  }
}

export interface StdioJsonRpcOptions {
  argv: readonly string[];
  cwd: string;
  env: Record<string, string>;
  requestTimeoutMs?: number;
  onNotification?: (method: string, params: unknown) => void;
  onRequest?: (id: string | number, method: string, params: unknown) => Promise<unknown>;
  onExit?: (info: {
    code: number | null;
    signal: string | null;
    unexpected: boolean;
    stderrExcerpt: string;
  }) => void;
}

const MAX_STDERR_BYTES = 4096;

/**
 * Line-delimited JSON-RPC 2.0 client over child-process stdio (`Bun.spawn` with explicit `argv`,
 * never a shell).
 */
export class StdioJsonRpcClient {
  private readonly proc: ReturnType<typeof Bun.spawn>;
  private readonly requestTimeoutMs: number;
  private readonly onNotification?: (method: string, params: unknown) => void;
  private readonly onRequest?: (
    id: string | number,
    method: string,
    params: unknown,
  ) => Promise<unknown>;
  private readonly onExit?: StdioJsonRpcOptions["onExit"];

  private nextId = 1;
  private closing = false;
  private closed = false;
  private stderrBuf = "";
  private readonly pending = new Map<
    string | number,
    {
      resolve: (value: unknown) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  constructor(options: StdioJsonRpcOptions) {
    if (options.argv.length === 0) {
      throw new Error("StdioJsonRpcClient requires a non-empty argv array");
    }
    this.requestTimeoutMs = options.requestTimeoutMs ?? 30_000;
    this.onNotification = options.onNotification;
    this.onRequest = options.onRequest;
    this.onExit = options.onExit;

    // Strictly argv-only spawn: Bun.spawn never invokes a shell.
    this.proc = Bun.spawn([...options.argv], {
      cwd: options.cwd,
      env: options.env,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });

    void this.readStdout();
    void this.readStderr();
    void this.watchExit();
  }

  isClosed(): boolean {
    return this.closed;
  }

  private writeMessage(msg: object): void {
    if (this.closed) {
      throw new Error("JSON-RPC transport is closed");
    }
    const stdin = this.proc.stdin;
    if (stdin === undefined || typeof stdin === "number") {
      throw new Error("Child process stdin is not a writable pipe");
    }
    stdin.write(`${JSON.stringify(msg)}\n`);
  }

  request<T = unknown>(method: string, params?: unknown, timeoutMs?: number): Promise<T> {
    if (this.closed) {
      return Promise.reject(new Error(`JSON-RPC transport is closed (method: ${method})`));
    }
    const id = this.nextId++;
    const effectiveTimeout = timeoutMs ?? this.requestTimeoutMs;

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`JSON-RPC request "${method}" timed out after ${effectiveTimeout}ms`));
      }, effectiveTimeout);

      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
        timer,
      });

      const payload: JsonRpcRequest = {
        jsonrpc: "2.0",
        id,
        method,
        ...(params !== undefined ? { params } : {}),
      };
      try {
        this.writeMessage(payload);
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  notify(method: string, params?: unknown): void {
    const payload: JsonRpcNotification = {
      jsonrpc: "2.0",
      method,
      ...(params !== undefined ? { params } : {}),
    };
    this.writeMessage(payload);
  }

  private sendResponse(id: string | number, result: unknown): void {
    if (this.closed) {
      return;
    }
    const payload: JsonRpcResponse = {
      jsonrpc: "2.0",
      id,
      result,
    };
    try {
      this.writeMessage(payload);
    } catch {
      // Transport already closing
    }
  }

  private sendErrorResponse(id: string | number, code: number, message: string): void {
    if (this.closed) {
      return;
    }
    const payload: JsonRpcResponse = {
      jsonrpc: "2.0",
      id,
      error: { code, message },
    };
    try {
      this.writeMessage(payload);
    } catch {
      // Transport already closing
    }
  }

  private handleLine(line: string): void {
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      return;
    }
    let msg: Record<string, unknown>;
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (typeof parsed !== "object" || parsed === null) {
        return;
      }
      msg = parsed as Record<string, unknown>;
    } catch {
      // Ignore non-JSON diagnostic lines written to stdout by noisy CLIs
      return;
    }

    const hasId = typeof msg.id === "string" || typeof msg.id === "number";
    const hasMethod = typeof msg.method === "string";

    // Server -> Client response
    if (hasId && !hasMethod) {
      const id = msg.id as string | number;
      const entry = this.pending.get(id);
      if (entry === undefined) {
        return;
      }
      clearTimeout(entry.timer);
      this.pending.delete(id);
      if (typeof msg.error === "object" && msg.error !== null) {
        const errObj = msg.error as Record<string, unknown>;
        entry.reject(
          new JsonRpcError(
            typeof errObj.code === "number" ? errObj.code : -32000,
            typeof errObj.message === "string" ? errObj.message : "JSON-RPC error",
            errObj.data,
          ),
        );
      } else {
        entry.resolve(msg.result);
      }
      return;
    }

    // Server -> Client request (e.g. session/request_permission, elicitation/create)
    if (hasId && hasMethod) {
      const id = msg.id as string | number;
      const method = msg.method as string;
      // Defense in depth: never service fs/* or terminal/* client tools
      if (method.startsWith("fs/") || method.startsWith("terminal/")) {
        this.sendErrorResponse(
          id,
          -32601,
          `Client method "${method}" is disabled by bridge policy`,
        );
        return;
      }
      if (this.onRequest === undefined) {
        this.sendErrorResponse(id, -32601, `Method not found: ${method}`);
        return;
      }
      void this.onRequest(id, method, msg.params)
        .then((result) => {
          this.sendResponse(id, result);
        })
        .catch((err) => {
          if (err instanceof JsonRpcError) {
            this.sendErrorResponse(id, err.code, err.message);
          } else {
            this.sendErrorResponse(id, -32000, err instanceof Error ? err.message : String(err));
          }
        });
      return;
    }

    // Server -> Client notification
    if (!hasId && hasMethod) {
      this.onNotification?.(msg.method as string, msg.params);
    }
  }

  private async readStdout(): Promise<void> {
    const stdout = this.proc.stdout;
    if (stdout === undefined || typeof stdout === "number") {
      return;
    }
    const reader = stdout.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) {
          break;
        }
        buffer += decoder.decode(value, { stream: true });
        let newlineIdx = buffer.indexOf("\n");
        while (newlineIdx !== -1) {
          const line = buffer.slice(0, newlineIdx);
          buffer = buffer.slice(newlineIdx + 1);
          this.handleLine(line);
          newlineIdx = buffer.indexOf("\n");
        }
      }
      buffer += decoder.decode();
      if (buffer.trim().length > 0) {
        this.handleLine(buffer);
      }
    } catch {
      // Stream closed during shutdown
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
    const decoder = new TextDecoder();
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) {
          break;
        }
        this.stderrBuf += decoder.decode(value, { stream: true });
        if (this.stderrBuf.length > MAX_STDERR_BYTES) {
          this.stderrBuf = this.stderrBuf.slice(this.stderrBuf.length - MAX_STDERR_BYTES);
        }
      }
    } catch {
      // Ignore
    } finally {
      reader.releaseLock();
    }
  }

  private async watchExit(): Promise<void> {
    const exitCode = await this.proc.exited;
    const rawSignal = this.proc.signalCode;
    const signal = rawSignal === null || rawSignal === undefined ? null : String(rawSignal);
    this.closed = true;
    const unexpected = !this.closing;

    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(
        new Error(
          `Agent process exited (code=${String(exitCode)}, signal=${String(signal)}) while awaiting response for request ${String(id)}`,
        ),
      );
    }
    this.pending.clear();

    this.onExit?.({
      code: exitCode,
      signal,
      unexpected,
      stderrExcerpt: this.stderrBuf.trim(),
    });
  }

  async close(graceMs = 1500): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closing = true;
    try {
      const stdin = this.proc.stdin;
      if (stdin !== undefined && typeof stdin !== "number") {
        stdin.end();
      }
    } catch {
      // Ignore
    }

    const exitedCleanly = await Promise.race([
      this.proc.exited.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), graceMs)),
    ]);

    if (!exitedCleanly) {
      try {
        this.proc.kill("SIGTERM");
      } catch {
        // Ignore
      }
      const exitedAfterTerm = await Promise.race([
        this.proc.exited.then(() => true),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 1000)),
      ]);
      if (!exitedAfterTerm) {
        try {
          this.proc.kill("SIGKILL");
        } catch {
          // Ignore
        }
        await this.proc.exited.catch(() => {});
      }
    }
    this.closed = true;
  }
}
