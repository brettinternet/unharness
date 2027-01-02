import { randomBytes } from "node:crypto";
import type { CommandInfo, SessionCapabilitiesOverride, SessionOption } from "@unharness/protocol";
import { stripAnsi } from "../acp/mapper";
import type {
  AdapterEvent,
  AdapterPromptInput,
  AdapterPromptResult,
  AdapterSession,
  AgentAdapter,
  DiscoveredSession,
  ResolvedRoot,
  ResumeSessionInput,
  StartSessionInput,
} from "../adapter";
import { AgentUnavailableError } from "../adapter";
import { type AgentConfig, assertPathWithinRoot, buildChildEnv } from "../config";

export const DEFAULT_EXEC_MAX_OUTPUT_BYTES = 256 * 1024;
export const DEFAULT_EXEC_STOP_GRACE_MS = 2000;
const MAX_STDERR_CHARS = 2048;

function randomId(prefix: string): string {
  return `${prefix}_${randomBytes(8).toString("base64url")}`;
}

class AsyncEventQueue<T> implements AsyncIterable<T> {
  private readonly items: T[] = [];
  private readonly waiters: Array<(result: IteratorResult<T>) => void> = [];
  private closed = false;

  push(item: T): void {
    if (this.closed) return;
    const waiter = this.waiters.shift();
    if (waiter !== undefined) {
      waiter({ value: item, done: false });
    } else {
      this.items.push(item);
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    while (this.waiters.length > 0) {
      const waiter = this.waiters.shift();
      waiter?.({ value: undefined as unknown as T, done: true });
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: () => {
        if (this.items.length > 0) {
          const item = this.items.shift() as T;
          return Promise.resolve({ value: item, done: false });
        }
        if (this.closed) {
          return Promise.resolve({ value: undefined as unknown as T, done: true });
        }
        return new Promise<IteratorResult<T>>((resolve) => {
          this.waiters.push(resolve);
        });
      },
    };
  }
}

/**
 * Truncate a UTF-8 string so its encoded byte length is at most `maxBytes`
 * without splitting a multi-byte code point.
 */
function truncateUtf8(text: string, maxBytes: number): string {
  if (maxBytes <= 0 || text.length === 0) {
    return "";
  }
  const encoder = new TextEncoder();
  if (encoder.encode(text).byteLength <= maxBytes) {
    return text;
  }
  let out = "";
  let used = 0;
  for (const ch of text) {
    const chBytes = encoder.encode(ch).byteLength;
    if (used + chBytes > maxBytes) {
      break;
    }
    out += ch;
    used += chBytes;
  }
  return out;
}

/**
 * Hold back an incomplete trailing ANSI escape sequence so chunk boundaries
 * do not leak partial CSI/OSC sequences into streamed text.
 */
function splitTrailingIncompleteAnsi(text: string): { safe: string; carry: string } {
  const lastEsc = text.lastIndexOf("\x1B");
  if (lastEsc === -1) {
    return { safe: text, carry: "" };
  }
  const tail = text.slice(lastEsc);
  // Complete CSI: ESC [ ... final byte 0x40..0x7E
  // Complete OSC: ESC ] ... BEL or ST (ESC \)
  // Complete 2-byte ESC sequence: ESC + [@-Z\-_]
  if (tail.length === 1) {
    return { safe: text.slice(0, lastEsc), carry: tail };
  }
  const second = tail[1];
  if (second === "[") {
    // Check if CSI has a final byte
    // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional ANSI escape detection
    if (!/^\x1B\[[0-?]*[ -/]*[@-~]/.test(tail)) {
      return { safe: text.slice(0, lastEsc), carry: tail };
    }
  } else if (second === "]") {
    // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional ANSI escape detection
    if (!/^\x1B\][^\x07]*(?:\x07|\x1B\\)/.test(tail)) {
      return { safe: text.slice(0, lastEsc), carry: tail };
    }
  }
  return { safe: text, carry: "" };
}

export interface ExecAdapterOptions {
  readonly config: AgentConfig;
}

const EXEC_CAPABILITIES: SessionCapabilitiesOverride = {
  steer: false,
  follow_up: true,
  stop: true,
  approvals: false,
  questions: false,
  artifacts: false,
  session_options: false,
  plans: false,
  rename_session: true,
  archive_session: true,
};

class ExecAdapterSession implements AdapterSession {
  readonly nativeSessionId: string;
  readonly capabilities: SessionCapabilitiesOverride = EXEC_CAPABILITIES;
  readonly reportsPromptDisposition = true;
  readonly commands: CommandInfo[] = [];
  readonly options: SessionOption[] = [];

  private readonly queue = new AsyncEventQueue<AdapterEvent>();
  private readonly config: AgentConfig;
  private readonly root: ResolvedRoot;
  private readonly maxOutputBytes: number;
  private readonly stopGraceMs: number;

  private activeProc: ReturnType<typeof Bun.spawn> | null = null;
  private stopRequested = false;
  private killTimer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;

  constructor(config: AgentConfig, root: ResolvedRoot, nativeSessionId: string) {
    this.config = config;
    this.root = root;
    this.nativeSessionId = nativeSessionId;
    this.maxOutputBytes = config.max_output_bytes ?? DEFAULT_EXEC_MAX_OUTPUT_BYTES;
    this.stopGraceMs = config.stop_grace_ms ?? DEFAULT_EXEC_STOP_GRACE_MS;
  }

  async prompt(input: AdapterPromptInput): Promise<AdapterPromptResult> {
    if (this.closed) {
      throw new AgentUnavailableError("Exec session is closed");
    }
    if (this.activeProc !== null) {
      throw new AgentUnavailableError("Exec session already has an active process");
    }

    // Re-verify root confinement before every child spawn (fail-closed)
    const canonicalCwd = assertPathWithinRoot(this.root, this.root.realPath);
    const childEnv = buildChildEnv(this.config.env_allowlist);

    this.stopRequested = false;

    // Spawn strictly the operator-configured argv array (shell: false; prompt goes ONLY to stdin)
    let proc: ReturnType<typeof Bun.spawn>;
    try {
      proc = Bun.spawn([...this.config.argv], {
        cwd: canonicalCwd,
        env: childEnv,
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
      });
    } catch (err) {
      throw new AgentUnavailableError(String(err));
    }
    this.activeProc = proc;
    // Deferred, so that the bridge records the message first.
    queueMicrotask(() =>
      this.queue.push({ type: "run.started", runId: input.runId, trigger: "user" }),
    );

    // Write prompt to stdin and close stdin immediately (EOF)
    if (proc.stdin !== undefined && typeof proc.stdin !== "number") {
      try {
        proc.stdin.write(new TextEncoder().encode(input.text));
        void proc.stdin.end();
      } catch {
        // Child may exit before consuming stdin
      }
    }

    void this.driveProcess(proc, input.runId);
    return { accepted: true, runId: input.runId, disposition: "started" };
  }

  private async driveProcess(proc: ReturnType<typeof Bun.spawn>, runId: string): Promise<void> {
    const messageId = randomId("msg");
    const encoder = new TextEncoder();
    const stdoutDecoder = new TextDecoder("utf-8", { fatal: false });
    const stderrDecoder = new TextDecoder("utf-8", { fatal: false });

    let accumulatedText = "";
    let emittedBytes = 0;
    let truncated = false;
    let ansiCarry = "";
    let stderrBuf = "";

    const emitTextChunk = (raw: string): void => {
      if (raw.length === 0) return;
      const combined = ansiCarry + raw;
      const { safe, carry } = splitTrailingIncompleteAnsi(combined);
      ansiCarry = carry;
      const clean = stripAnsi(safe);
      if (clean.length === 0 || truncated) return;

      const remaining = this.maxOutputBytes - emittedBytes;
      const cleanBytes = encoder.encode(clean).byteLength;
      if (cleanBytes <= remaining) {
        emittedBytes += cleanBytes;
        accumulatedText += clean;
        this.queue.push({
          type: "text.delta",
          runId,
          messageId,
          delta: clean,
        });
      } else {
        const fitted = truncateUtf8(clean, remaining);
        const notice = `\n[output truncated at ${this.maxOutputBytes} bytes]`;
        const delta = fitted + notice;
        emittedBytes = this.maxOutputBytes;
        truncated = true;
        accumulatedText += delta;
        this.queue.push({
          type: "text.delta",
          runId,
          messageId,
          delta,
        });
      }
    };

    const readStdout = async (): Promise<void> => {
      const stdout = proc.stdout;
      if (stdout === undefined || typeof stdout === "number") return;
      const reader = stdout.getReader();
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          if (value === undefined) continue;
          if (!truncated) {
            emitTextChunk(stdoutDecoder.decode(value, { stream: true }));
          }
          // Even after truncation, continue draining stdout so child never stalls on a full pipe
        }
        if (!truncated) {
          const tail = stdoutDecoder.decode();
          if (tail.length > 0 || ansiCarry.length > 0) {
            const finalClean = stripAnsi(ansiCarry + tail);
            ansiCarry = "";
            if (finalClean.length > 0) {
              const remaining = this.maxOutputBytes - emittedBytes;
              const finalBytes = encoder.encode(finalClean).byteLength;
              if (finalBytes <= remaining) {
                emittedBytes += finalBytes;
                accumulatedText += finalClean;
                this.queue.push({ type: "text.delta", runId, messageId, delta: finalClean });
              } else {
                const fitted = truncateUtf8(finalClean, remaining);
                const notice = `\n[output truncated at ${this.maxOutputBytes} bytes]`;
                const delta = fitted + notice;
                truncated = true;
                accumulatedText += delta;
                this.queue.push({ type: "text.delta", runId, messageId, delta });
              }
            }
          }
        }
      } catch {
        // Stream closed on kill
      } finally {
        reader.releaseLock();
      }
    };

    const readStderr = async (): Promise<void> => {
      const stderr = proc.stderr;
      if (stderr === undefined || typeof stderr === "number") return;
      const reader = stderr.getReader();
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          if (value === undefined) continue;
          if (stderrBuf.length < MAX_STDERR_CHARS) {
            stderrBuf += stderrDecoder.decode(value, { stream: true });
            if (stderrBuf.length > MAX_STDERR_CHARS) {
              stderrBuf = stderrBuf.slice(0, MAX_STDERR_CHARS);
            }
          }
        }
      } catch {
        // Stream closed
      } finally {
        reader.releaseLock();
      }
    };

    const [exitCode] = await Promise.all([proc.exited, readStdout(), readStderr()]);

    if (this.killTimer !== null) {
      clearTimeout(this.killTimer);
      this.killTimer = null;
    }

    const wasStopped = this.stopRequested;
    if (this.activeProc === proc) {
      this.activeProc = null;
      this.stopRequested = false;
    }

    if (accumulatedText.length > 0) {
      this.queue.push({
        type: "message.created",
        messageId,
        runId,
        role: "assistant",
        parts: [{ type: "text", text: accumulatedText }],
      });
    }

    if (wasStopped) {
      this.queue.push({
        type: "run.finished",
        runId,
        status: "stopped",
      });
      return;
    }

    if (exitCode === 0) {
      this.queue.push({
        type: "run.finished",
        runId,
        status: "completed",
      });
      return;
    }

    const cleanStderr = stripAnsi(stderrBuf).trim();
    const signal = proc.signalCode;
    const baseMsg =
      signal !== null && signal !== undefined
        ? `Command terminated by signal ${signal}`
        : `Command exited with status ${String(exitCode)}`;
    const errorMsg = cleanStderr.length > 0 ? `${baseMsg}: ${cleanStderr}` : baseMsg;

    this.queue.push({
      type: "run.finished",
      runId,
      status: "failed",
      error: errorMsg,
    });
  }

  async cancel(): Promise<void> {
    const proc = this.activeProc;
    if (proc === null) {
      return;
    }
    this.stopRequested = true;
    try {
      proc.kill("SIGINT");
    } catch {
      // Already exited
      return;
    }
    if (this.killTimer === null) {
      this.killTimer = setTimeout(() => {
        this.killTimer = null;
        if (this.activeProc === proc) {
          try {
            proc.kill("SIGKILL");
          } catch {
            // Already exited
          }
        }
      }, this.stopGraceMs);
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const proc = this.activeProc;
    if (proc !== null) {
      await this.cancel();
      await Promise.race([proc.exited, Bun.sleep(this.stopGraceMs + 500)]);
    }
    if (this.killTimer !== null) {
      clearTimeout(this.killTimer);
      this.killTimer = null;
    }
    this.queue.close();
  }

  events(): AsyncIterable<AdapterEvent> {
    return this.queue;
  }
}

export class ExecAdapter implements AgentAdapter {
  readonly id: string;
  readonly label: string;
  readonly tier = "exec" as const;

  private readonly config: AgentConfig;

  constructor(options: ExecAdapterOptions) {
    this.config = options.config;
    this.id = options.config.id;
    this.label = options.config.label;
  }

  async listSessions(_root: ResolvedRoot): Promise<DiscoveredSession[]> {
    return [];
  }

  async startSession(input: StartSessionInput): Promise<AdapterSession> {
    assertPathWithinRoot(input.root, input.root.realPath);
    return new ExecAdapterSession(this.config, input.root, randomId("exec"));
  }

  async resumeSession(input: ResumeSessionInput): Promise<AdapterSession> {
    assertPathWithinRoot(input.root, input.root.realPath);
    return new ExecAdapterSession(this.config, input.root, input.nativeSessionId);
  }
}
