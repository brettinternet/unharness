#!/usr/bin/env bun
/**
 * Deterministic fake `pi --mode rpc` subprocess for CI tests, USP conformance,
 * and Playwright E2E tests. Speaks strict LF-only JSONL per `docs/rpc.md`.
 */
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { encodePiSessionDirName } from "./adapter";
import { LfJsonlSplitter } from "./jsonl";

interface FakeModel {
  provider: string;
  id: string;
  name: string;
  reasoning: boolean;
}

const MODELS: FakeModel[] = [
  {
    provider: "anthropic",
    id: "claude-sonnet-4-6",
    name: "Claude Sonnet 4.6",
    reasoning: true,
  },
  {
    provider: "openai",
    id: "gpt-5.4",
    name: "GPT-5.4",
    reasoning: true,
  },
];

const THINKING_BY_PROVIDER: Record<string, string[]> = {
  anthropic: ["off", "low", "medium", "high"],
  openai: ["off", "medium", "high", "xhigh"],
};

const COMMANDS = [
  {
    name: "ping",
    description: "Instant handled extension command",
    source: "extension",
    sourceInfo: {
      path: "builtin:ping",
      source: "builtin",
      scope: "user",
      origin: "top-level",
    },
  },
  {
    name: "review",
    description: "Review code changes",
    source: "prompt",
    sourceInfo: {
      path: "builtin:review",
      source: "builtin",
      scope: "project",
      origin: "top-level",
    },
  },
];

function parseCliArgs(argv: readonly string[]): {
  sessionFile?: string;
  sessionDir?: string;
  sessionId?: string;
  noSession: boolean;
} {
  let sessionFile: string | undefined;
  let sessionDir: string | undefined;
  let sessionId: string | undefined;
  let noSession = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--session" && argv[i + 1] !== undefined) {
      sessionFile = argv[++i];
    } else if (arg === "--session-dir" && argv[i + 1] !== undefined) {
      sessionDir = argv[++i];
    } else if (arg === "--session-id" && argv[i + 1] !== undefined) {
      sessionId = argv[++i];
    } else if (arg === "--no-session") {
      noSession = true;
    }
  }
  return { sessionFile, sessionDir, sessionId, noSession };
}

const cli = parseCliArgs(process.argv.slice(2));
const cwd = process.cwd();

let sessionId = cli.sessionId ?? `pi_${randomBytes(6).toString("hex")}`;
let sessionFilePath: string | null = null;
let sessionName: string | undefined;
let currentModel: FakeModel = MODELS[0] as FakeModel;
let thinkingLevel = "medium";
const entries: Record<string, unknown>[] = [];
let leafId: string | null = null;

function writeRecord(record: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(record)}\n`);
}

function respond(id: string | undefined, command: string, data?: unknown): void {
  writeRecord({
    ...(id !== undefined ? { id } : {}),
    type: "response",
    command,
    success: true,
    ...(data !== undefined ? { data } : {}),
  });
}

function respondError(id: string | undefined, command: string, error: string): void {
  writeRecord({
    ...(id !== undefined ? { id } : {}),
    type: "response",
    command,
    success: false,
    error,
  });
}

function appendEntry(entry: Record<string, unknown>): void {
  const id = randomBytes(4).toString("hex");
  const full = {
    ...entry,
    id,
    parentId: leafId,
    timestamp: new Date().toISOString(),
  };
  leafId = id;
  entries.push(full);
  if (sessionFilePath === null) return;
  if (existsSync(sessionFilePath)) {
    appendFileSync(sessionFilePath, `${JSON.stringify(full)}\n`, "utf8");
  } else if (entry.type === "message") {
    // Like Pi, save nothing before the first message.
    const header = {
      type: "session",
      version: 3,
      id: sessionId,
      timestamp: new Date().toISOString(),
      cwd,
    };
    const lines = [header, ...entries].map((rec) => `${JSON.stringify(rec)}\n`);
    writeFileSync(sessionFilePath, lines.join(""), "utf8");
  }
}

function initSessionStorage(): void {
  if (cli.noSession) {
    return;
  }
  if (cli.sessionFile !== undefined && existsSync(cli.sessionFile)) {
    sessionFilePath = cli.sessionFile;
    const raw = readFileSync(cli.sessionFile);
    const splitter = new LfJsonlSplitter();
    const lines = splitter.push(raw);
    const tail = splitter.flush();
    if (tail !== null) lines.push(tail);
    for (const line of lines) {
      if (line.trim().length === 0) continue;
      try {
        const rec = JSON.parse(line) as Record<string, unknown>;
        if (rec.type === "session" && typeof rec.id === "string") {
          sessionId = rec.id;
        } else {
          entries.push(rec);
          if (typeof rec.id === "string") leafId = rec.id;
          if (rec.type === "session_info" && typeof rec.name === "string") {
            sessionName = rec.name;
          }
        }
      } catch {
        // Skip malformed
      }
    }
    return;
  }

  if (cli.sessionDir !== undefined) {
    const dir = join(cli.sessionDir, encodePiSessionDirName(cwd));
    mkdirSync(dir, { recursive: true });
    const ts = new Date().toISOString().replace(/[:.]/g, "-");
    sessionFilePath = join(dir, `${ts}_${sessionId}.jsonl`);
  }
}

initSessionStorage();

let isStreaming = false;
let aborted = false;
let retryAborted = false;
const steeringQueue: string[] = [];
const followUpQueue: string[] = [];
/** Ends a `[hold]` turn. The next input does so, and is then read by a settled peer. */
let releaseHold: (() => void) | undefined;
let currentRun = Promise.resolve();
const pendingUiWaiters = new Map<string, (resp: Record<string, unknown>) => void>();

function emitQueueUpdate(): void {
  writeRecord({
    type: "queue_update",
    steering: [...steeringQueue],
    followUp: [...followUpQueue],
  });
}

async function waitInterruptible(ms: number): Promise<void> {
  const step = 20;
  let elapsed = 0;
  while (elapsed < ms && !aborted && !retryAborted) {
    await Bun.sleep(Math.min(step, ms - elapsed));
    elapsed += step;
  }
}

async function executeTurn(promptText: string): Promise<void> {
  writeRecord({
    type: "message_start",
    message: { role: "user", content: promptText, timestamp: Date.now() },
  });
  writeRecord({
    type: "message_end",
    message: { role: "user", content: promptText, timestamp: Date.now() },
  });
  appendEntry({
    type: "message",
    message: { role: "user", content: promptText, timestamp: Date.now() },
  });

  if (promptText.includes("[retry]")) {
    retryAborted = false;
    writeRecord({
      type: "auto_retry_start",
      attempt: 1,
      maxAttempts: 3,
      delayMs: 300,
      errorMessage: "529 overloaded",
    });
    await waitInterruptible(120);
    if (aborted || retryAborted) {
      writeRecord({
        type: "auto_retry_end",
        success: false,
        attempt: 1,
        finalError: "Retry aborted",
      });
      return;
    }
    writeRecord({
      type: "auto_retry_end",
      success: true,
      attempt: 2,
    });
  }

  if (promptText.includes("[tool]")) {
    const toolCallId = `call_${randomBytes(4).toString("hex")}`;
    writeRecord({
      type: "tool_execution_start",
      toolCallId,
      toolName: "bash",
      args: { command: "echo hi" },
    });
    writeRecord({
      type: "tool_execution_update",
      toolCallId,
      toolName: "bash",
      args: { command: "echo hi" },
      partialResult: { content: [{ type: "text", text: "running..." }] },
    });
    await Bun.sleep(15);
    writeRecord({
      type: "tool_execution_end",
      toolCallId,
      toolName: "bash",
      result: { content: [{ type: "text", text: "hi\n" }] },
      isError: false,
      durationMs: 15,
    });
  }

  if (promptText.includes("[diff]")) {
    const toolCallId = `call_edit_${randomBytes(4).toString("hex")}`;
    writeRecord({
      type: "tool_execution_start",
      toolCallId,
      toolName: "edit",
      args: { path: "src/app.ts", oldText: "const x = 1;", newText: "const x = 2;" },
    });
    await Bun.sleep(10);
    writeRecord({
      type: "tool_execution_end",
      toolCallId,
      toolName: "edit",
      result: {
        content: [{ type: "text", text: "Successfully replaced text in src/app.ts." }],
        details: {
          path: "src/app.ts",
          diff: "--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1 +1 @@\n-const x = 1;\n+const x = 2;",
        },
      },
      isError: false,
      durationMs: 10,
    });
  }

  let questionAnswer = "";
  if (promptText.includes("[question]")) {
    // Emit fire-and-forget widget first (must be ignored by adapter)
    writeRecord({
      type: "extension_ui_request",
      id: `ui_widget_${randomBytes(3).toString("hex")}`,
      method: "setWidget",
      widgetKey: "status",
      widgetLines: ["Working..."],
    });
    const uiId = `ui_${randomBytes(4).toString("hex")}`;
    const waitResp = new Promise<Record<string, unknown>>((resolve) => {
      pendingUiWaiters.set(uiId, resolve);
    });
    writeRecord({
      type: "extension_ui_request",
      id: uiId,
      method: "confirm",
      title: "Proceed with deployment?",
      message: "Target: staging",
    });
    const resp = await waitResp;
    questionAnswer = ` [confirmed:${String(resp.confirmed === true)}]`;
  }

  if (promptText.includes("[compaction]")) {
    writeRecord({ type: "compaction_start", reason: "threshold" });
    writeRecord({
      type: "compaction_end",
      reason: "threshold",
      result: {
        summary: "Compacted earlier turns into summary",
        firstKeptEntryId: leafId ?? "root",
        tokensBefore: 120000,
        estimatedTokensAfter: 18000,
      },
      aborted: false,
      willRetry: false,
    });
    appendEntry({
      type: "compaction",
      summary: "Compacted earlier turns into summary",
      firstKeptEntryId: leafId ?? "root",
      tokensBefore: 120000,
    });
  }

  if (promptText.includes("[hold]")) {
    await new Promise<void>((resolve) => {
      releaseHold = resolve;
    });
  }

  const isSlow = promptText.includes("[slow]") || promptText.toLowerCase().includes("slow");
  if (isSlow) {
    // Wait long enough for mid-run steer / follow_up / cancel / stop tests
    await waitInterruptible(1200);
    if (aborted) {
      return;
    }
  }

  let replyText = `Fake Pi reply to: ${promptText}${questionAnswer}`;
  if (promptText.includes("[unicode]")) {
    // Embed literal U+2028 (line separator) and U+2029 (paragraph separator) inside JSON string
    replyText = "LineA\u2028LineB\u2029End";
  }

  const contentBlocks: Array<Record<string, unknown>> = [];
  writeRecord({
    type: "message_start",
    message: { role: "assistant", content: [], stopReason: "pending", timestamp: Date.now() },
  });

  if (promptText.includes("[thinking]")) {
    const thought = "Considering options carefully.";
    writeRecord({
      type: "message_update",
      usage: {
        input: 10,
        output: 2,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 12,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: thought },
    });
    contentBlocks.push({ type: "thinking", thinking: thought });
  }

  const mid = Math.max(1, Math.floor(replyText.length / 2));
  writeRecord({
    type: "message_update",
    usage: {
      input: 20,
      output: 5,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 25,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    assistantMessageEvent: {
      type: "text_delta",
      contentIndex: contentBlocks.length,
      delta: replyText.slice(0, mid),
    },
  });
  writeRecord({
    type: "message_update",
    usage: {
      input: 20,
      output: 10,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 30,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    assistantMessageEvent: {
      type: "text_delta",
      contentIndex: contentBlocks.length,
      delta: replyText.slice(mid),
    },
  });
  contentBlocks.push({ type: "text", text: replyText });

  const finalMessage = {
    role: "assistant",
    content: contentBlocks,
    provider: currentModel.provider,
    model: currentModel.id,
    stopReason: "stop",
    usage: {
      input: 20,
      output: 10,
      cacheRead: 12,
      cacheWrite: 4,
      totalTokens: 46,
      cost: {
        input: 0.0001,
        output: 0.0002,
        cacheRead: 0.00005,
        cacheWrite: 0.00005,
        total: 0.0004,
      },
    },
    timestamp: Date.now(),
  };

  writeRecord({ type: "message_end", message: finalMessage });
  appendEntry({ type: "message", message: finalMessage });
}

async function runLoop(initialPrompt: string): Promise<void> {
  isStreaming = true;
  aborted = false;
  retryAborted = false;
  writeRecord({ type: "agent_start" });

  let nextPrompt: string | undefined = initialPrompt;
  while (nextPrompt !== undefined && !aborted) {
    await executeTurn(nextPrompt);
    if (aborted) break;

    if (steeringQueue.length > 0) {
      nextPrompt = steeringQueue.shift();
      emitQueueUpdate();
      continue;
    }
    if (followUpQueue.length > 0) {
      nextPrompt = followUpQueue.shift();
      emitQueueUpdate();
      continue;
    }
    nextPrompt = undefined;
  }

  isStreaming = false;
  writeRecord({ type: "agent_end", messages: [], willRetry: false });
  writeRecord({ type: "agent_settled", aborted });
}

/** Like Pi, queue the expanded text of a prompt template. */
function expandTemplate(message: string): string {
  return message.replace(/^\/review\b/, "Review the code changes:");
}

function handleRecord(rec: Record<string, unknown>): void {
  const id = typeof rec.id === "string" ? rec.id : undefined;
  const type = typeof rec.type === "string" ? rec.type : "";

  if (type === "extension_ui_response") {
    if (typeof rec.id === "string") {
      const waiter = pendingUiWaiters.get(rec.id);
      if (waiter !== undefined) {
        pendingUiWaiters.delete(rec.id);
        waiter(rec);
      }
    }
    return;
  }

  if (releaseHold !== undefined && ["prompt", "steer", "follow_up"].includes(type)) {
    releaseHold();
    releaseHold = undefined;
    void currentRun.then(() => handleRecord(rec));
    return;
  }

  // An `[input]` message is with an input handler until the current turn ends.
  if (isStreaming && type === "prompt" && String(rec.message).includes("[input]")) {
    void currentRun.then(() => handleRecord(rec));
    return;
  }

  switch (type) {
    case "get_state": {
      respond(id, "get_state", {
        model: currentModel,
        thinkingLevel,
        isStreaming,
        isCompacting: false,
        steeringMode: "one-at-a-time",
        followUpMode: "one-at-a-time",
        ...(sessionFilePath !== null ? { sessionFile: sessionFilePath } : {}),
        sessionId,
        ...(sessionName !== undefined ? { sessionName } : {}),
        autoCompactionEnabled: true,
        messageCount: entries.length,
        pendingMessageCount: steeringQueue.length + followUpQueue.length,
      });
      break;
    }

    case "get_available_models": {
      respond(id, "get_available_models", { models: MODELS });
      break;
    }

    case "get_available_thinking_levels": {
      const levels = THINKING_BY_PROVIDER[currentModel.provider] ?? ["off", "medium", "high"];
      respond(id, "get_available_thinking_levels", { levels });
      break;
    }

    case "get_commands": {
      respond(id, "get_commands", { commands: COMMANDS });
      break;
    }

    case "get_entries": {
      respond(id, "get_entries", { entries, leafId });
      break;
    }

    case "set_model": {
      const provider = typeof rec.provider === "string" ? rec.provider : "";
      const modelId = typeof rec.modelId === "string" ? rec.modelId : "";
      const found = MODELS.find((m) => m.provider === provider && m.id === modelId);
      if (found === undefined) {
        respondError(id, "set_model", `Model not found: ${provider}/${modelId}`);
        break;
      }
      currentModel = found;
      const levels = THINKING_BY_PROVIDER[currentModel.provider] ?? ["off"];
      if (!levels.includes(thinkingLevel)) {
        thinkingLevel = levels[0] ?? "off";
      }
      respond(id, "set_model", currentModel);
      break;
    }

    case "set_thinking_level": {
      const level = typeof rec.level === "string" ? rec.level : "";
      const levels = THINKING_BY_PROVIDER[currentModel.provider] ?? ["off"];
      if (!levels.includes(level)) {
        respondError(id, "set_thinking_level", `Unsupported thinking level: ${level}`);
        break;
      }
      thinkingLevel = level;
      respond(id, "set_thinking_level");
      writeRecord({ type: "thinking_level_changed", level });
      break;
    }

    case "set_session_name": {
      const name = typeof rec.name === "string" ? rec.name : "";
      sessionName = name;
      appendEntry({ type: "session_info", name });
      respond(id, "set_session_name");
      writeRecord({ type: "session_info_changed", name });
      break;
    }

    case "prompt": {
      const message = typeof rec.message === "string" ? rec.message : "";
      if (message.trim() === "/ping") {
        respond(id, "prompt", { disposition: "handled" });
        break;
      }
      if (message.includes("[reject]")) {
        respondError(id, "prompt", "No API key found for the selected model.\n");
        break;
      }
      if (isStreaming) {
        const behavior = typeof rec.streamingBehavior === "string" ? rec.streamingBehavior : "";
        if (behavior === "steer") {
          steeringQueue.push(expandTemplate(message));
          emitQueueUpdate();
          respond(id, "prompt", { disposition: "queued" });
        } else if (behavior === "followUp") {
          followUpQueue.push(expandTemplate(message));
          emitQueueUpdate();
          respond(id, "prompt", { disposition: "queued" });
        } else {
          respondError(id, "prompt", "Agent is streaming; specify streamingBehavior");
        }
        break;
      }
      respond(id, "prompt", { disposition: "started" });
      currentRun = runLoop(message);
      break;
    }

    case "steer": {
      const message = expandTemplate(typeof rec.message === "string" ? rec.message : "");
      steeringQueue.push(message);
      emitQueueUpdate();
      respond(id, "steer", { disposition: "queued" });
      break;
    }

    case "follow_up": {
      const message = expandTemplate(typeof rec.message === "string" ? rec.message : "");
      followUpQueue.push(message);
      emitQueueUpdate();
      respond(id, "follow_up", { disposition: "queued" });
      break;
    }

    case "clear_queue": {
      const clearedSteering = [...steeringQueue];
      const clearedFollowUp = [...followUpQueue];
      steeringQueue.length = 0;
      followUpQueue.length = 0;
      emitQueueUpdate();
      respond(id, "clear_queue", {
        steering: clearedSteering,
        followUp: clearedFollowUp,
      });
      break;
    }

    case "abort_retry": {
      retryAborted = true;
      respond(id, "abort_retry");
      break;
    }

    case "abort": {
      aborted = true;
      retryAborted = true;
      respond(id, "abort");
      break;
    }

    default: {
      respondError(id, type || "unknown", `Unknown command: ${type}`);
      break;
    }
  }
}

async function main(): Promise<void> {
  const splitter = new LfJsonlSplitter();
  const reader = Bun.stdin.stream().getReader();
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value === undefined) continue;
      for (const line of splitter.push(value)) {
        if (line.trim().length === 0) continue;
        try {
          const parsed = JSON.parse(line) as Record<string, unknown>;
          handleRecord(parsed);
        } catch (err) {
          respondError(undefined, "parse", `Failed to parse command: ${String(err)}`);
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
  process.exit(0);
}

void main();
