import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type {
  CommandInfo,
  MessagePart,
  RunUsage,
  SessionCapabilitiesOverride,
  SessionOption,
  SessionOptionChoice,
  SessionOptionValue,
} from "@unharness/protocol";
import { boundToolOutput, formatArgsPreview } from "../acp/mapper";
import type {
  AdapterEvent,
  AdapterPromptInput,
  AdapterPromptResult,
  AdapterSession,
  AgentAdapter,
  DiscoveredSession,
  QuestionReply,
  ResolvedRoot,
  ResumeSessionInput,
  StartSessionInput,
} from "../adapter";
import {
  type AgentConfig,
  assertPathWithinRoot,
  BridgeConfigError,
  buildChildEnv,
} from "../config";
import { LfJsonlSplitter, PiRpcClient } from "./jsonl";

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

export const PI_RPC_CAPABILITIES: SessionCapabilitiesOverride = {
  steer: true,
  follow_up: true,
  stop: true,
  approvals: false,
  questions: true,
  artifacts: true,
  session_options: true,
  plans: false,
  rename_session: true,
  archive_session: true,
  run_traces: true,
};

/**
 * Encode a working directory path into Pi's session subdirectory name:
 * `--<path-without-leading-sep-with-slashes-and-colons-replaced-by-hyphens>--`.
 */
export function encodePiSessionDirName(cwdPath: string): string {
  const stripped = cwdPath.replace(/^[/\\]+/, "");
  const encoded = stripped.replace(/[/\\:]/g, "-");
  return `--${encoded}--`;
}

interface ParsedPiSessionFile {
  readonly filePath: string;
  readonly sessionId: string;
  readonly cwd: string;
  readonly title?: string;
  readonly updatedAt: string;
  readonly entries: Record<string, unknown>[];
}

function parsePiSessionFile(filePath: string): ParsedPiSessionFile | null {
  let bytes: Uint8Array;
  try {
    bytes = readFileSync(filePath);
  } catch {
    return null;
  }
  const splitter = new LfJsonlSplitter();
  const lines = splitter.push(bytes);
  const trailing = splitter.flush();
  if (trailing !== null) {
    lines.push(trailing);
  }
  if (lines.length === 0) {
    return null;
  }

  let header: Record<string, unknown> | null = null;
  const entries: Record<string, unknown>[] = [];
  let title: string | undefined;
  let lastTimestamp: string | undefined;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      continue;
    }
    const rec = parsed as Record<string, unknown>;
    if (header === null && rec.type === "session") {
      header = rec;
      if (typeof rec.timestamp === "string") {
        lastTimestamp = rec.timestamp;
      }
      continue;
    }
    entries.push(rec);
    if (typeof rec.timestamp === "string") {
      lastTimestamp = rec.timestamp;
    }
    if (rec.type === "session_info" && typeof rec.name === "string" && rec.name.trim().length > 0) {
      title = rec.name.trim();
    } else if (title === undefined && rec.type === "message") {
      const msg = rec.message as Record<string, unknown> | undefined;
      if (msg?.role === "user") {
        const text = extractTextFromPiContent(msg.content).trim();
        if (text.length > 0) {
          title = text.length > 60 ? `${text.slice(0, 59)}…` : text;
        }
      }
    }
  }

  if (header === null || typeof header.id !== "string" || typeof header.cwd !== "string") {
    return null;
  }

  let mtimeIso: string;
  try {
    mtimeIso = statSync(filePath).mtime.toISOString();
  } catch {
    mtimeIso = new Date().toISOString();
  }

  return {
    filePath,
    sessionId: header.id,
    cwd: header.cwd,
    title,
    updatedAt: lastTimestamp ?? mtimeIso,
    entries,
  };
}

function extractTextFromPiContent(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return "";
  }
  const chunks: string[] = [];
  for (const block of content) {
    if (typeof block !== "object" || block === null) continue;
    const rec = block as Record<string, unknown>;
    if (rec.type === "text" && typeof rec.text === "string") {
      chunks.push(rec.text);
    }
  }
  return chunks.join("");
}

function extractPartsFromPiMessage(content: unknown): MessagePart[] {
  if (typeof content === "string") {
    return content.length > 0 ? [{ type: "text", text: content }] : [];
  }
  if (!Array.isArray(content)) {
    return [];
  }
  const parts: MessagePart[] = [];
  for (const block of content) {
    if (typeof block !== "object" || block === null) continue;
    const rec = block as Record<string, unknown>;
    if (rec.type === "text" && typeof rec.text === "string" && rec.text.length > 0) {
      parts.push({ type: "text", text: rec.text });
    } else if (rec.type === "thinking") {
      const thinkingText =
        typeof rec.thinking === "string"
          ? rec.thinking
          : typeof rec.text === "string"
            ? rec.text
            : "";
      if (thinkingText.length > 0) {
        parts.push({ type: "thinking", text: thinkingText });
      }
    }
  }
  return parts;
}

function extractPiToolContentText(container: unknown): string {
  if (typeof container === "string") {
    return container;
  }
  if (typeof container !== "object" || container === null) {
    return "";
  }
  const rec = container as Record<string, unknown>;
  if (Array.isArray(rec.content)) {
    return extractTextFromPiContent(rec.content);
  }
  if (typeof rec.text === "string") {
    return rec.text;
  }
  return "";
}

function synthesizeUnifiedDiff(path: string | undefined, oldText: string, newText: string): string {
  const oldLines = oldText.length > 0 ? oldText.split("\n").map((l) => `-${l}`) : [];
  const newLines = newText.length > 0 ? newText.split("\n").map((l) => `+${l}`) : [];
  const header =
    path !== undefined
      ? oldText.length === 0
        ? `--- /dev/null\n+++ b/${path}\n`
        : `--- a/${path}\n+++ b/${path}\n`
      : "";
  return `${header}${[...oldLines, ...newLines].join("\n")}`;
}

function extractPiToolDiff(
  toolName: string,
  args: Record<string, unknown>,
  result: unknown,
): { title: string; path?: string; diff: string } | null {
  const resultRec =
    typeof result === "object" && result !== null ? (result as Record<string, unknown>) : null;
  const details =
    typeof resultRec?.details === "object" && resultRec.details !== null
      ? (resultRec.details as Record<string, unknown>)
      : null;

  const rawPath =
    typeof details?.path === "string" && details.path.trim().length > 0
      ? details.path.trim()
      : typeof args.path === "string" && args.path.trim().length > 0
        ? args.path.trim()
        : typeof args.file_path === "string" && args.file_path.trim().length > 0
          ? args.file_path.trim()
          : undefined;
  const title = rawPath !== undefined ? `Diff: ${rawPath}` : "Diff";

  if (typeof details?.diff === "string" && details.diff.trim().length > 0) {
    return {
      title,
      ...(rawPath !== undefined ? { path: rawPath } : {}),
      diff: details.diff,
    };
  }

  const normalizedName = toolName.trim().toLowerCase();
  if (normalizedName === "edit" || normalizedName === "edit_file") {
    if (typeof args.oldText === "string" || typeof args.newText === "string") {
      const diff = synthesizeUnifiedDiff(
        rawPath,
        typeof args.oldText === "string" ? args.oldText : "",
        typeof args.newText === "string" ? args.newText : "",
      );
      if (diff.trim().length > 0) {
        return { title, ...(rawPath !== undefined ? { path: rawPath } : {}), diff };
      }
    }
    if (Array.isArray(args.edits) && args.edits.length > 0) {
      const chunks: string[] = [];
      for (const editItem of args.edits) {
        if (typeof editItem !== "object" || editItem === null) continue;
        const eRec = editItem as Record<string, unknown>;
        const oldText = typeof eRec.oldText === "string" ? eRec.oldText : "";
        const newText = typeof eRec.newText === "string" ? eRec.newText : "";
        if (oldText.length > 0 || newText.length > 0) {
          chunks.push(synthesizeUnifiedDiff(undefined, oldText, newText));
        }
      }
      if (chunks.length > 0) {
        const header = rawPath !== undefined ? `--- a/${rawPath}\n+++ b/${rawPath}\n` : "";
        return {
          title,
          ...(rawPath !== undefined ? { path: rawPath } : {}),
          diff: `${header}${chunks.join("\n")}`,
        };
      }
    }
  }

  if (
    (normalizedName === "write" || normalizedName === "write_file") &&
    typeof args.content === "string" &&
    args.content.length > 0
  ) {
    return {
      title,
      ...(rawPath !== undefined ? { path: rawPath } : {}),
      diff: synthesizeUnifiedDiff(rawPath, "", args.content),
    };
  }

  return null;
}

function mapPiUsage(raw: unknown): RunUsage | undefined {
  if (typeof raw !== "object" || raw === null) {
    return undefined;
  }
  const rec = raw as Record<string, unknown>;
  const input = typeof rec.input === "number" ? rec.input : undefined;
  const output = typeof rec.output === "number" ? rec.output : undefined;
  const cacheRead = typeof rec.cacheRead === "number" ? rec.cacheRead : undefined;
  const cacheWrite = typeof rec.cacheWrite === "number" ? rec.cacheWrite : undefined;
  const costObj =
    typeof rec.cost === "object" && rec.cost !== null
      ? (rec.cost as Record<string, unknown>)
      : undefined;
  const costUsd = typeof costObj?.total === "number" ? costObj.total : undefined;

  if (
    input === undefined &&
    output === undefined &&
    cacheRead === undefined &&
    cacheWrite === undefined &&
    costUsd === undefined
  ) {
    return undefined;
  }
  return {
    ...(input !== undefined ? { input_tokens: input } : {}),
    ...(output !== undefined ? { output_tokens: output } : {}),
    ...(cacheRead !== undefined ? { cache_read_tokens: cacheRead } : {}),
    ...(cacheWrite !== undefined ? { cache_write_tokens: cacheWrite } : {}),
    ...(costUsd !== undefined ? { cost_usd: costUsd } : {}),
  };
}

function mergeRunUsage(
  base: RunUsage | undefined,
  next: RunUsage | undefined,
): RunUsage | undefined {
  if (next === undefined) return base;
  if (base === undefined) return { ...next };
  const add = (a?: number, b?: number): number | undefined =>
    a === undefined && b === undefined ? undefined : (a ?? 0) + (b ?? 0);
  const input_tokens = add(base.input_tokens, next.input_tokens);
  const output_tokens = add(base.output_tokens, next.output_tokens);
  const cache_read_tokens = add(base.cache_read_tokens, next.cache_read_tokens);
  const cache_write_tokens = add(base.cache_write_tokens, next.cache_write_tokens);
  const cost_usd = add(base.cost_usd, next.cost_usd);
  return {
    ...(input_tokens !== undefined ? { input_tokens } : {}),
    ...(output_tokens !== undefined ? { output_tokens } : {}),
    ...(cache_read_tokens !== undefined ? { cache_read_tokens } : {}),
    ...(cache_write_tokens !== undefined ? { cache_write_tokens } : {}),
    ...(cost_usd !== undefined ? { cost_usd } : {}),
  };
}

interface PiModelSummary {
  provider: string;
  id: string;
  name: string;
}

function parsePiModels(raw: unknown): PiModelSummary[] {
  if (typeof raw !== "object" || raw === null) return [];
  const models = (raw as Record<string, unknown>).models;
  if (!Array.isArray(models)) return [];
  const out: PiModelSummary[] = [];
  for (const item of models) {
    if (typeof item !== "object" || item === null) continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.provider === "string" && typeof rec.id === "string") {
      out.push({
        provider: rec.provider,
        id: rec.id,
        name: typeof rec.name === "string" && rec.name.length > 0 ? rec.name : rec.id,
      });
    }
  }
  return out;
}

function parsePiThinkingLevels(raw: unknown): string[] {
  if (typeof raw !== "object" || raw === null) return [];
  const levels = (raw as Record<string, unknown>).levels;
  if (!Array.isArray(levels)) return [];
  return levels.filter((v): v is string => typeof v === "string" && v.length > 0);
}

function parsePiCommands(raw: unknown): CommandInfo[] {
  if (typeof raw !== "object" || raw === null) return [];
  const cmds = (raw as Record<string, unknown>).commands;
  if (!Array.isArray(cmds)) return [];
  const out: CommandInfo[] = [];
  const seen = new Set<string>();
  for (const item of cmds) {
    if (typeof item !== "object" || item === null) continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.name !== "string" || rec.name.length === 0) continue;
    const name = rec.name.startsWith("/") ? rec.name.slice(1) : rec.name;
    if (seen.has(name)) continue;
    seen.add(name);
    out.push({
      name,
      description: typeof rec.description === "string" ? rec.description : "",
    });
  }
  return out;
}

function buildPiOptions(
  models: readonly PiModelSummary[],
  currentModel: { provider?: string; id?: string } | null,
  thinkingLevels: readonly string[],
  currentThinkingLevel: string | null,
): SessionOption[] {
  const options: SessionOption[] = [];

  if (models.length > 0) {
    const choices: SessionOptionChoice[] = models.map((m) => ({
      value: `${m.provider}/${m.id}`,
      label: m.name,
      description: m.provider,
    }));
    const currentVal =
      currentModel?.provider !== undefined && currentModel?.id !== undefined
        ? `${currentModel.provider}/${currentModel.id}`
        : (choices[0]?.value ?? "");
    if (currentVal.length > 0 && !choices.some((c) => c.value === currentVal)) {
      choices.unshift({ value: currentVal, label: currentVal });
    }
    options.push({
      id: "model",
      label: "Model",
      type: "select",
      category: "model",
      value: currentVal,
      choices,
    });
  }

  if (thinkingLevels.length > 0) {
    const choices: SessionOptionChoice[] = thinkingLevels.map((lvl) => ({
      value: lvl,
      label: lvl,
    }));
    const currentVal =
      currentThinkingLevel !== null && currentThinkingLevel.length > 0
        ? currentThinkingLevel
        : (choices[0]?.value ?? "off");
    if (!choices.some((c) => c.value === currentVal)) {
      choices.unshift({ value: currentVal, label: currentVal });
    }
    options.push({
      id: "thinking_level",
      label: "Thinking",
      type: "select",
      category: "effort",
      value: currentVal,
      choices,
    });
  }

  return options;
}

function collectCandidateSessionFiles(baseDir: string, root: ResolvedRoot): string[] {
  if (!existsSync(baseDir)) {
    return [];
  }
  const files: string[] = [];
  const visited = new Set<string>();

  const scanDir = (dir: string): void => {
    if (!existsSync(dir) || visited.has(dir)) return;
    visited.add(dir);
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of entries) {
      const full = join(dir, name);
      if (name.endsWith(".jsonl")) {
        files.push(full);
      }
    }
  };

  // Direct encoded directories for this root
  scanDir(join(baseDir, encodePiSessionDirName(root.realPath)));
  scanDir(join(baseDir, encodePiSessionDirName(root.configuredPath)));

  // Also scan direct .jsonl files and subdirectories under baseDir (filtered by realpath confinement on header.cwd)
  let topEntries: string[];
  try {
    topEntries = readdirSync(baseDir);
  } catch {
    return files;
  }
  for (const name of topEntries) {
    const full = join(baseDir, name);
    if (name.endsWith(".jsonl")) {
      if (!files.includes(full)) {
        files.push(full);
      }
    } else if (name.startsWith("--") && name.endsWith("--")) {
      scanDir(full);
    }
  }

  return files;
}

interface TrackedQueuedMessage {
  readonly messageId: string;
  readonly kind: "steering" | "followUp";
  readonly text: string;
}

/** A message given to Pi that it has not started, kept until Pi starts it or it is canceled. */
interface WaitingMessage {
  readonly messageId: string;
  readonly kind: TrackedQueuedMessage["kind"];
  readonly text: string;
  /** The text Pi queued, which differs from `text` for skills and templates. */
  piText?: string;
}

interface PendingDialog {
  readonly method: "confirm" | "select" | "input" | "editor";
}

export interface PiRpcAdapterOptions {
  readonly config: AgentConfig;
  readonly now?: () => number;
}

class PiRpcAdapterSession implements AdapterSession {
  readonly nativeSessionId: string;
  readonly capabilities: SessionCapabilitiesOverride = PI_RPC_CAPABILITIES;
  readonly reportsPromptDisposition = true;
  commands: CommandInfo[];
  options: SessionOption[];

  private readonly client: PiRpcClient;
  private readonly queue = new AsyncEventQueue<AdapterEvent>();
  private readonly now: () => number;

  private models: PiModelSummary[];
  private currentModel: { provider?: string; id?: string } | null;
  private thinkingLevels: string[];
  private currentThinkingLevel: string | null;

  private activeRunId: string | null = null;
  private activeRunStartedAtMs: number | null = null;
  private activeRunToolCallsCount = 0;
  private activeRunModelId: string | undefined;
  private runStartedEmitted = false;
  private activeMessageId: string | null = null;
  private accumulatedUsage: RunUsage | undefined;
  private lastAssistantError: string | undefined;
  private inRetryWait = false;
  private closing = false;

  private bufferingPromptEvents = false;
  private deferredEvents: AdapterEvent[] = [];

  private readonly queuedMessages: TrackedQueuedMessage[] = [];
  private readonly waitingMessages: WaitingMessage[] = [];
  private readonly piQueueLengths = { steering: 0, followUp: 0 };
  private clearsInFlight = 0;
  /** Messages that left Pi's queue during a clear, until its answer tells whether they started. */
  private readonly maybeCleared = new Set<WaitingMessage>();
  private readonly pendingDialogs = new Map<string, PendingDialog>();
  private readonly activeToolCalls = new Map<
    string,
    { toolName: string; args: Record<string, unknown>; startedAtMs: number }
  >();

  constructor(params: {
    nativeSessionId: string;
    client: PiRpcClient;
    models: PiModelSummary[];
    currentModel: { provider?: string; id?: string } | null;
    thinkingLevels: string[];
    currentThinkingLevel: string | null;
    commands: CommandInfo[];
    now: () => number;
  }) {
    this.nativeSessionId = params.nativeSessionId;
    this.client = params.client;
    this.models = params.models;
    this.currentModel = params.currentModel;
    this.thinkingLevels = params.thinkingLevels;
    this.currentThinkingLevel = params.currentThinkingLevel;
    this.commands = params.commands;
    this.now = params.now;
    this.options = buildPiOptions(
      this.models,
      this.currentModel,
      this.thinkingLevels,
      this.currentThinkingLevel,
    );
  }

  private emit(ev: AdapterEvent): void {
    if (this.bufferingPromptEvents) {
      this.deferredEvents.push(ev);
      return;
    }
    this.queue.push(ev);
  }

  handleRpcEvent(record: Record<string, unknown>): void {
    const type = typeof record.type === "string" ? record.type : "";
    switch (type) {
      case "agent_start": {
        if (this.activeRunId === null) {
          this.activeRunId = randomId("run");
        }
        if (this.activeRunStartedAtMs === null) {
          this.activeRunStartedAtMs = this.now();
        }
        if (!this.runStartedEmitted) {
          this.runStartedEmitted = true;
          this.emit({
            type: "run.started",
            runId: this.activeRunId,
            trigger: "user",
            ...(this.currentModel?.provider !== undefined && this.currentModel?.id !== undefined
              ? { model: `${this.currentModel.provider}/${this.currentModel.id}` }
              : {}),
          });
        }
        break;
      }

      case "agent_settled": {
        const runId = this.activeRunId;
        if (runId !== null) {
          if (this.inRetryWait) {
            this.inRetryWait = false;
            this.emit({ type: "wait.updated", runId, wait: null });
          }
          const aborted = record.aborted === true;
          const status = aborted
            ? "stopped"
            : this.lastAssistantError !== undefined
              ? "failed"
              : "completed";
          const durationMs =
            this.activeRunStartedAtMs !== null
              ? Math.max(0, Math.floor(this.now() - this.activeRunStartedAtMs))
              : undefined;
          const modelId =
            this.activeRunModelId ??
            (this.currentModel?.provider !== undefined && this.currentModel?.id !== undefined
              ? `${this.currentModel.provider}/${this.currentModel.id}`
              : undefined);
          const enrichedUsage: RunUsage = {
            ...(this.accumulatedUsage ?? {}),
            ...(durationMs !== undefined ? { duration_ms: durationMs } : {}),
            ...(modelId !== undefined ? { model_id: modelId } : {}),
            ...(this.currentThinkingLevel !== null && this.currentThinkingLevel.length > 0
              ? { thinking_level: this.currentThinkingLevel }
              : {}),
            tool_calls_count: this.activeRunToolCallsCount,
          };
          this.emit({
            type: "run.finished",
            runId,
            status,
            usage: enrichedUsage,
            ...(status === "failed" && this.lastAssistantError !== undefined
              ? { error: this.lastAssistantError }
              : {}),
          });
        }
        this.activeRunId = null;
        this.activeRunStartedAtMs = null;
        this.activeRunToolCallsCount = 0;
        this.activeRunModelId = undefined;
        this.runStartedEmitted = false;
        this.activeMessageId = null;
        this.accumulatedUsage = undefined;
        this.lastAssistantError = undefined;
        this.activeToolCalls.clear();
        this.queuedMessages.length = 0;
        break;
      }

      case "message_start": {
        const msg = record.message as Record<string, unknown> | undefined;
        if (msg?.role === "assistant") {
          this.activeMessageId = randomId("msg");
        }
        break;
      }

      case "message_update": {
        const ame = record.assistantMessageEvent as Record<string, unknown> | undefined;
        if (ame === undefined || this.activeRunId === null) break;
        if (this.activeMessageId === null) {
          this.activeMessageId = randomId("msg");
        }
        if (ame.type === "text_delta" && typeof ame.delta === "string" && ame.delta.length > 0) {
          this.emit({
            type: "text.delta",
            runId: this.activeRunId,
            messageId: this.activeMessageId,
            delta: ame.delta,
          });
        } else if (
          ame.type === "thinking_delta" &&
          typeof ame.delta === "string" &&
          ame.delta.length > 0
        ) {
          this.emit({
            type: "thinking.delta",
            runId: this.activeRunId,
            messageId: this.activeMessageId,
            delta: ame.delta,
          });
        }
        break;
      }

      case "message_end": {
        const msg = record.message as Record<string, unknown> | undefined;
        if (msg?.role !== "assistant") break;
        const messageId = this.activeMessageId ?? randomId("msg");
        this.activeMessageId = null;

        const usage = mapPiUsage(msg.usage);
        this.accumulatedUsage = mergeRunUsage(this.accumulatedUsage, usage);
        if (typeof msg.provider === "string" && typeof msg.model === "string") {
          this.activeRunModelId = `${msg.provider}/${msg.model}`;
        } else if (typeof msg.model === "string" && msg.model.length > 0) {
          this.activeRunModelId = msg.model;
        }

        if (msg.stopReason === "error" && typeof msg.errorMessage === "string") {
          this.lastAssistantError = msg.errorMessage;
        }

        const parts = extractPartsFromPiMessage(msg.content);
        if (parts.length > 0) {
          this.emit({
            type: "message.created",
            messageId,
            ...(this.activeRunId !== null ? { runId: this.activeRunId } : {}),
            role: "assistant",
            parts,
          });
        }
        break;
      }

      case "tool_execution_start": {
        const toolCallId =
          typeof record.toolCallId === "string" ? record.toolCallId : randomId("tc");
        const toolName = typeof record.toolName === "string" ? record.toolName : "tool";
        const args =
          typeof record.args === "object" && record.args !== null && !Array.isArray(record.args)
            ? (record.args as Record<string, unknown>)
            : {};
        this.activeRunToolCallsCount += 1;
        this.activeToolCalls.set(toolCallId, { toolName, args, startedAtMs: this.now() });
        this.emit({
          type: "tool.started",
          ...(this.activeRunId !== null ? { runId: this.activeRunId } : {}),
          toolCallId,
          name: toolName,
          label: toolName,
          argsPreview: formatArgsPreview(args),
        });
        break;
      }

      case "tool_execution_update": {
        const toolCallId =
          typeof record.toolCallId === "string" ? record.toolCallId : randomId("tc");
        const rawText = extractPiToolContentText(record.partialResult);
        this.emit({
          type: "tool.progress",
          ...(this.activeRunId !== null ? { runId: this.activeRunId } : {}),
          toolCallId,
          status: "running",
          ...(rawText.length > 0 ? { output: boundToolOutput(rawText) } : {}),
        });
        break;
      }

      case "tool_execution_end": {
        const toolCallId =
          typeof record.toolCallId === "string" ? record.toolCallId : randomId("tc");
        const tracked = this.activeToolCalls.get(toolCallId);
        this.activeToolCalls.delete(toolCallId);
        const toolName =
          typeof record.toolName === "string" ? record.toolName : (tracked?.toolName ?? "tool");
        const isError = record.isError === true;
        const rawText = extractPiToolContentText(record.result);
        const summary =
          rawText.length > 0 ? boundToolOutput(rawText, 1024) : isError ? "Tool failed" : "Done";
        const durationMs =
          typeof record.durationMs === "number"
            ? record.durationMs
            : tracked !== undefined
              ? Math.max(0, Math.floor(this.now() - tracked.startedAtMs))
              : undefined;
        if (!isError) {
          const extractedDiff = extractPiToolDiff(toolName, tracked?.args ?? {}, record.result);
          if (extractedDiff !== null) {
            this.emit({
              type: "artifact.diff",
              ...(this.activeRunId !== null ? { runId: this.activeRunId } : {}),
              toolCallId,
              title: extractedDiff.title,
              ...(extractedDiff.path !== undefined ? { path: extractedDiff.path } : {}),
              diff: extractedDiff.diff,
            });
          }
        }
        this.emit({
          type: "tool.completed",
          ...(this.activeRunId !== null ? { runId: this.activeRunId } : {}),
          toolCallId,
          status: isError ? "error" : "ok",
          summary,
          ...(durationMs !== undefined ? { durationMs } : {}),
        });
        break;
      }

      case "compaction_end": {
        if (record.aborted === true) break;
        const result = record.result as Record<string, unknown> | undefined;
        if (result === undefined) break;
        const summary =
          typeof result.summary === "string" && result.summary.trim().length > 0
            ? result.summary.trim()
            : "Context compacted";
        this.emit({
          type: "compaction",
          summary,
        });
        break;
      }

      case "auto_retry_start": {
        const attempt = typeof record.attempt === "number" ? record.attempt : undefined;
        const maxAttempts = typeof record.maxAttempts === "number" ? record.maxAttempts : undefined;
        const delayMs = typeof record.delayMs === "number" ? record.delayMs : undefined;
        const errorMessage =
          typeof record.errorMessage === "string"
            ? record.errorMessage
            : "Retrying after transient error";
        this.inRetryWait = true;
        this.emit({
          type: "wait.updated",
          ...(this.activeRunId !== null ? { runId: this.activeRunId } : {}),
          wait: {
            kind: "retry_backoff",
            reason: errorMessage,
            ...(attempt !== undefined ? { attempt } : {}),
            ...(maxAttempts !== undefined ? { max_attempts: maxAttempts } : {}),
            ...(delayMs !== undefined
              ? { reset_at: new Date(this.now() + delayMs).toISOString() }
              : {}),
            retry_now: false,
          },
        });
        break;
      }

      case "auto_retry_end": {
        this.inRetryWait = false;
        this.emit({
          type: "wait.updated",
          ...(this.activeRunId !== null ? { runId: this.activeRunId } : {}),
          wait: null,
        });
        if (record.success === false && typeof record.finalError === "string") {
          this.lastAssistantError = record.finalError;
        }
        break;
      }

      case "session_info_changed": {
        if (typeof record.name === "string" && record.name.trim().length > 0) {
          this.emit({
            type: "title.updated",
            title: record.name.trim(),
          });
        }
        break;
      }

      case "thinking_level_changed": {
        if (typeof record.level === "string" && record.level.length > 0) {
          this.currentThinkingLevel = record.level;
          this.options = buildPiOptions(
            this.models,
            this.currentModel,
            this.thinkingLevels,
            this.currentThinkingLevel,
          );
          this.emit({
            type: "options.updated",
            options: this.options,
            changedBy: "backend",
          });
        }
        break;
      }

      case "queue_update": {
        const steering = Array.isArray(record.steering)
          ? record.steering.filter((s): s is string => typeof s === "string")
          : [];
        const followUp = Array.isArray(record.followUp)
          ? record.followUp.filter((s): s is string => typeof s === "string")
          : [];
        this.trackWaitingMessages("steering", steering);
        this.trackWaitingMessages("followUp", followUp);
        const remainingSteering = [...steering];
        const remainingFollowUp = [...followUp];
        for (let i = this.queuedMessages.length - 1; i >= 0; i -= 1) {
          const entry = this.queuedMessages[i];
          if (entry === undefined) continue;
          const pool = entry.kind === "steering" ? remainingSteering : remainingFollowUp;
          const idx = pool.indexOf(entry.text);
          if (idx === -1) {
            this.queuedMessages.splice(i, 1);
          } else {
            pool.splice(idx, 1);
          }
        }
        break;
      }

      case "extension_ui_request": {
        const id = typeof record.id === "string" ? record.id : undefined;
        const method = typeof record.method === "string" ? record.method : "";
        if (id === undefined) break;

        // Only interactive dialog methods map to USP questions; fire-and-forget widgets/status/notify are dropped.
        if (method === "confirm") {
          const title = typeof record.title === "string" ? record.title : "Confirm";
          const message = typeof record.message === "string" ? record.message : "";
          const prompt = message.length > 0 ? `${title}\n${message}` : title;
          this.pendingDialogs.set(id, { method: "confirm" });
          this.emit({
            type: "question.requested",
            requestId: id,
            ...(this.activeRunId !== null ? { runId: this.activeRunId } : {}),
            prompt,
            options: [
              { id: "yes", label: "Yes" },
              { id: "no", label: "No" },
            ],
            allowFreeText: false,
          });
        } else if (method === "select") {
          const title = typeof record.title === "string" ? record.title : "Select an option";
          const rawOpts = Array.isArray(record.options)
            ? record.options.filter((o): o is string => typeof o === "string")
            : [];
          this.pendingDialogs.set(id, { method: "select" });
          this.emit({
            type: "question.requested",
            requestId: id,
            ...(this.activeRunId !== null ? { runId: this.activeRunId } : {}),
            prompt: title,
            options: rawOpts.map((o) => ({ id: o, label: o })),
            allowFreeText: false,
          });
        } else if (method === "input" || method === "editor") {
          const title = typeof record.title === "string" ? record.title : "Enter input";
          this.pendingDialogs.set(id, { method });
          this.emit({
            type: "question.requested",
            requestId: id,
            ...(this.activeRunId !== null ? { runId: this.activeRunId } : {}),
            prompt: title,
            options: [],
            allowFreeText: true,
          });
        }
        break;
      }

      default:
        // Unmapped Pi events (turn_start, turn_end, agent_end, entry_appended, etc.) are safely ignored
        break;
    }
  }

  private trackWaitingMessages(kind: WaitingMessage["kind"], pool: readonly string[]): void {
    const grew = pool.length > this.piQueueLengths[kind];
    this.piQueueLengths[kind] = pool.length;
    const ours = this.waitingMessages.filter((m) => m.kind === kind);
    if (grew) {
      const added = pool[pool.length - 1];
      const unmatched = ours.filter((m) => m.piText === undefined);
      const message = unmatched.find((m) => m.text === added) ?? unmatched[0];
      if (message !== undefined) message.piText = added;
      return;
    }
    const held = ours.filter((m) => m.piText !== undefined);
    if (pool.length === 0 && this.clearsInFlight > 0) {
      for (const message of held) this.maybeCleared.add(message);
      return;
    }
    this.forgetStarted(held, pool);
  }

  /** Forget the messages Pi no longer holds. It starts the oldest of equal ones first. */
  private forgetStarted(held: WaitingMessage[], pool: readonly unknown[]): void {
    const remaining = [...pool];
    for (const message of held.reverse()) {
      const idx = remaining.lastIndexOf(message.piText);
      if (idx === -1) this.forgetWaiting(message);
      else remaining.splice(idx, 1);
    }
  }

  private forgetWaiting(message: WaitingMessage): void {
    const idx = this.waitingMessages.indexOf(message);
    if (idx !== -1) this.waitingMessages.splice(idx, 1);
  }

  /** Send a message for Pi's queue, tracked from before Pi can report it. */
  private async sendToQueue(
    command: "steer" | "follow_up",
    input: AdapterPromptInput,
  ): Promise<"queued" | "handled"> {
    const message: WaitingMessage = {
      messageId: input.messageId,
      kind: command === "steer" ? "steering" : "followUp",
      text: input.text,
    };
    this.waitingMessages.push(message);
    try {
      const data = await this.client.command<Record<string, unknown> | undefined>(command, {
        message: input.text,
      });
      if (data?.disposition !== "handled") return "queued";
      this.forgetWaiting(message);
      return "handled";
    } catch (err) {
      this.forgetWaiting(message);
      throw err;
    }
  }

  handleProcessExit(info: {
    code: number | null;
    signal: string | null;
    stderrExcerpt: string;
  }): void {
    const unexpected = !this.closing;
    if (unexpected) {
      // Pi held these in memory only.
      for (const { messageId } of this.waitingMessages.splice(0)) {
        this.queue.push({ type: "message.updated", messageId, status: "canceled" });
      }
    }
    // Reported before the run ends, so that the bridge starts its next queued message in a fresh
    // process instead of sending it to this one.
    this.queue.push({
      type: "process.exited",
      code: info.code,
      signal: info.signal,
      unexpected,
      ...(info.stderrExcerpt.length > 0 ? { stderrExcerpt: info.stderrExcerpt } : {}),
    });
    if (unexpected && this.activeRunId !== null) {
      this.lastAssistantError = `Agent process exited unexpectedly (code ${String(info.code)})`;
      this.handleRpcEvent({ type: "agent_settled" });
    }
    this.queue.close();
  }

  replayEntries(
    entries: readonly Record<string, unknown>[],
    knownNativeEventKeys?: ReadonlySet<string>,
    leafId?: string | null,
  ): void {
    for (const entry of entries) {
      const entryId = typeof entry.id === "string" ? entry.id : undefined;
      const nativeEventKey = entryId !== undefined ? `pi:entry:${entryId}` : undefined;
      if (nativeEventKey !== undefined && knownNativeEventKeys?.has(nativeEventKey)) {
        continue;
      }
      if (entry.type === "message") {
        const msg = entry.message as Record<string, unknown> | undefined;
        if (msg === undefined) continue;
        if (msg.role === "user") {
          const parts = extractPartsFromPiMessage(msg.content);
          if (parts.length > 0) {
            this.queue.push({
              type: "message.created",
              messageId: randomId("msg"),
              role: "user",
              parts,
              nativeEventKey,
              replayed: true,
            });
          }
        } else if (msg.role === "assistant") {
          const parts = extractPartsFromPiMessage(msg.content);
          if (parts.length > 0) {
            this.queue.push({
              type: "message.created",
              messageId: randomId("msg"),
              role: "assistant",
              parts,
              nativeEventKey,
              replayed: true,
            });
          }
        }
      } else if (entry.type === "compaction") {
        const summary =
          typeof entry.summary === "string" && entry.summary.trim().length > 0
            ? entry.summary.trim()
            : "Context compacted";
        this.queue.push({
          type: "compaction",
          summary,
          nativeEventKey,
        });
      }
    }
    this.queue.push({
      type: "replay.complete",
      ...(typeof leafId === "string" && leafId.length > 0 ? { cursorId: leafId } : {}),
    });
  }

  async prompt(input: AdapterPromptInput): Promise<AdapterPromptResult> {
    this.bufferingPromptEvents = true;
    this.deferredEvents = [];
    const prevRunId = this.activeRunId;
    this.activeRunId = input.runId;
    this.activeRunStartedAtMs = this.now();
    this.activeRunToolCallsCount = 0;
    this.activeRunModelId = undefined;
    this.runStartedEmitted = false;
    this.accumulatedUsage = undefined;
    this.lastAssistantError = undefined;

    try {
      const data = (await this.client.command<Record<string, unknown>>("prompt", {
        message: input.text,
      })) as Record<string, unknown> | undefined;

      const rawDisposition = typeof data?.disposition === "string" ? data.disposition : "started";
      const disposition =
        rawDisposition === "handled" || rawDisposition === "queued" ? rawDisposition : "started";

      if (disposition !== "started") {
        this.deferredEvents = [];
        this.bufferingPromptEvents = false;
      }

      if (disposition === "handled") {
        this.activeRunId = prevRunId;
        this.runStartedEmitted = false;
        return { accepted: true, runId: input.runId, disposition: "handled" };
      }

      if (disposition === "queued") {
        this.activeRunId = prevRunId;
        this.queuedMessages.push({
          messageId: input.messageId,
          kind: "followUp",
          text: input.text,
        });
        return { accepted: true, runId: input.runId, disposition: "queued" };
      }

      // disposition === "started": defer run.started + buffered events to microtask so server appends user message.created first.
      // Keep buffering until then: an event read in between must not overtake run.started, or a
      // run.finished that arrives first leaves the run active forever.
      queueMicrotask(() => {
        const buffered = this.deferredEvents;
        this.deferredEvents = [];
        this.bufferingPromptEvents = false;
        if (!this.runStartedEmitted && this.activeRunId === input.runId) {
          this.runStartedEmitted = true;
          this.queue.push({
            type: "run.started",
            runId: input.runId,
            trigger: "user",
            ...(this.currentModel?.provider !== undefined && this.currentModel?.id !== undefined
              ? { model: `${this.currentModel.provider}/${this.currentModel.id}` }
              : {}),
          });
        }
        for (const ev of buffered) {
          this.queue.push(ev);
        }
      });

      return { accepted: true, runId: input.runId, disposition: "started" };
    } catch (err) {
      this.bufferingPromptEvents = false;
      this.deferredEvents = [];
      this.activeRunId = prevRunId;
      throw err;
    }
  }

  async steer(input: AdapterPromptInput): Promise<AdapterPromptResult> {
    if ((await this.sendToQueue("steer", input)) === "handled") {
      return { accepted: true, runId: input.runId, disposition: "handled" };
    }
    this.queuedMessages.push({
      messageId: input.messageId,
      kind: "steering",
      text: input.text,
    });
    return { accepted: true, runId: input.runId, disposition: "steered" };
  }

  async followUp(input: AdapterPromptInput): Promise<AdapterPromptResult> {
    if ((await this.sendToQueue("follow_up", input)) === "handled") {
      return { accepted: true, runId: input.runId, disposition: "handled" };
    }
    this.queuedMessages.push({
      messageId: input.messageId,
      kind: "followUp",
      text: input.text,
    });
    return { accepted: true, runId: input.runId, disposition: "queued" };
  }

  async cancel(target?: { toolCallId?: string; messageId?: string }): Promise<void> {
    if (target?.messageId !== undefined) {
      const idx = this.queuedMessages.findIndex((q) => q.messageId === target.messageId);
      if (idx !== -1) {
        let remaining = this.queuedMessages.filter((q) => q.messageId !== target.messageId);
        const canceled = this.waitingMessages.find((m) => m.messageId === target.messageId);
        this.clearsInFlight += 1;
        let cleared: Record<string, unknown> | undefined;
        try {
          cleared = await this.client.command("clear_queue");
        } finally {
          this.clearsInFlight -= 1;
        }
        // Taken at once, so that a second cancel does not settle the same messages again.
        const taken = new Set(this.maybeCleared);
        this.maybeCleared.clear();
        this.queuedMessages.length = 0;
        if (Array.isArray(cleared?.steering) && Array.isArray(cleared.followUp)) {
          const held = [...taken];
          this.forgetStarted(
            held.filter((m) => m.kind === "steering"),
            cleared.steering,
          );
          this.forgetStarted(
            held.filter((m) => m.kind === "followUp"),
            cleared.followUp,
          );
          remaining = this.waitingMessages.filter((m) => taken.has(m) && m !== canceled);
        }
        if (canceled !== undefined) this.forgetWaiting(canceled);
        for (const message of taken) message.piText = undefined;
        try {
          for (const item of remaining) {
            if (item.kind === "steering") {
              await this.client.command("steer", { message: item.text });
            } else {
              await this.client.command("follow_up", { message: item.text });
            }
            this.queuedMessages.push(item);
          }
        } catch (err) {
          // Not reported as canceled yet, so the exit still has to.
          if (canceled !== undefined) this.waitingMessages.push(canceled);
          throw err;
        }
        this.queue.push({
          type: "message.updated",
          messageId: target.messageId,
          status: "canceled",
        });
        return;
      }
    }

    if (this.inRetryWait) {
      await this.client.command("abort_retry").catch(() => {});
    }
    await this.client.command("abort").catch(() => {});
  }

  async resolveQuestion(requestId: string, reply: QuestionReply): Promise<void> {
    const dialog = this.pendingDialogs.get(requestId);
    if (dialog === undefined) {
      return;
    }
    this.pendingDialogs.delete(requestId);
    // Pi dialogs are single-value, and our option ids are the values Pi expects.
    const answer = reply.optionIds[0] ?? reply.text ?? "";
    if (dialog.method === "confirm") {
      const confirmed = /^(y|yes|true|confirm|ok|1)$/i.test(answer.trim());
      this.client.sendRaw({
        type: "extension_ui_response",
        id: requestId,
        confirmed,
      });
      return;
    }
    this.client.sendRaw({
      type: "extension_ui_response",
      id: requestId,
      value: answer,
    });
  }

  async setOption(optionId: string, value: SessionOptionValue): Promise<SessionOption[]> {
    if (optionId === "model" && typeof value === "string") {
      const slashIdx = value.indexOf("/");
      if (slashIdx <= 0 || slashIdx === value.length - 1) {
        throw new Error(`Invalid model identifier "${value}"; expected "provider/modelId"`);
      }
      const provider = value.slice(0, slashIdx);
      const modelId = value.slice(slashIdx + 1);
      await this.client.command("set_model", { provider, modelId });
      this.currentModel = { provider, id: modelId };
      const [levelsRaw, stateRaw] = await Promise.all([
        this.client.command("get_available_thinking_levels").catch(() => null),
        this.client.command<Record<string, unknown>>("get_state").catch(() => null),
      ]);
      const nextLevels = parsePiThinkingLevels(levelsRaw);
      if (nextLevels.length > 0) {
        this.thinkingLevels = nextLevels;
      }
      if (typeof stateRaw?.thinkingLevel === "string") {
        this.currentThinkingLevel = stateRaw.thinkingLevel;
      }
      this.options = buildPiOptions(
        this.models,
        this.currentModel,
        this.thinkingLevels,
        this.currentThinkingLevel,
      );
      return this.options;
    }

    if (optionId === "thinking_level" && typeof value === "string") {
      await this.client.command("set_thinking_level", { level: value });
      this.currentThinkingLevel = value;
      this.options = buildPiOptions(
        this.models,
        this.currentModel,
        this.thinkingLevels,
        this.currentThinkingLevel,
      );
      return this.options;
    }

    throw new Error(`Unsupported Pi RPC option "${optionId}"`);
  }

  async setTitle(title: string): Promise<void> {
    await this.client.command("set_session_name", { name: title });
  }

  async close(): Promise<void> {
    this.closing = true;
    await this.client.close();
    this.queue.close();
  }

  events(): AsyncIterable<AdapterEvent> {
    return this.queue;
  }
}

export class PiRpcAdapter implements AgentAdapter {
  readonly id: string;
  readonly label: string;
  readonly tier = "pi_rpc" as const;

  private readonly config: AgentConfig;
  private readonly now: () => number;

  constructor(options: PiRpcAdapterOptions) {
    if (options.config.permission_policy?.allow_unprompted_tools !== true) {
      throw new BridgeConfigError(
        `PiRpcAdapter "${options.config.id}" requires explicit permission_policy.allow_unprompted_tools = true`,
      );
    }
    this.config = options.config;
    this.id = options.config.id;
    this.label = options.config.label;
    this.now = options.now ?? Date.now;
  }

  private getSessionBaseDir(): string {
    return this.config.session_dir ?? join(homedir(), ".pi", "agent", "sessions");
  }

  async listSessions(root: ResolvedRoot): Promise<DiscoveredSession[]> {
    const baseDir = this.getSessionBaseDir();
    const files = collectCandidateSessionFiles(baseDir, root);
    const byId = new Map<string, DiscoveredSession>();

    for (const filePath of files) {
      const parsed = parsePiSessionFile(filePath);
      if (parsed === null) continue;
      let canonicalCwd: string;
      try {
        canonicalCwd = assertPathWithinRoot(root, parsed.cwd);
      } catch {
        continue;
      }
      if (!byId.has(parsed.sessionId)) {
        byId.set(parsed.sessionId, {
          nativeSessionId: parsed.sessionId,
          ...(parsed.title !== undefined ? { title: parsed.title } : {}),
          updatedAt: parsed.updatedAt,
          cwd: canonicalCwd,
          rootId: root.id,
          agentId: this.id,
        });
      }
    }

    return Array.from(byId.values()).sort((a, b) =>
      (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""),
    );
  }

  private findSessionFile(root: ResolvedRoot, nativeSessionId: string): ParsedPiSessionFile | null {
    const baseDir = this.getSessionBaseDir();
    const files = collectCandidateSessionFiles(baseDir, root);
    for (const filePath of files) {
      const parsed = parsePiSessionFile(filePath);
      if (parsed === null || parsed.sessionId !== nativeSessionId) continue;
      try {
        assertPathWithinRoot(root, parsed.cwd);
        return parsed;
      } catch {
        // Ignore sessions outside allowed root
      }
    }
    return null;
  }

  private buildSpawnArgv(sessionFilePath?: string): string[] {
    const argv = [...this.config.argv];
    if (
      this.config.session_dir !== undefined &&
      !argv.includes("--session-dir") &&
      !argv.includes("--no-session")
    ) {
      argv.push("--session-dir", this.config.session_dir);
    }
    if (sessionFilePath !== undefined && !argv.includes("--session")) {
      argv.push("--session", sessionFilePath);
    }
    return argv;
  }

  private async spawnAndInitialize(params: {
    root: ResolvedRoot;
    sessionFilePath?: string;
    nativeSessionId?: string;
    initialOptions?: Record<string, SessionOptionValue>;
    title?: string;
    knownNativeEventKeys?: ReadonlySet<string>;
    fallbackEntries?: readonly Record<string, unknown>[];
  }): Promise<PiRpcAdapterSession> {
    const canonicalCwd = assertPathWithinRoot(params.root, params.root.realPath);
    const env = buildChildEnv(this.config.env_allowlist);
    const argv = this.buildSpawnArgv(params.sessionFilePath);
    if (params.nativeSessionId !== undefined) {
      argv.push("--session-id", params.nativeSessionId);
    }

    let sessionRef: PiRpcAdapterSession | null = null;
    const earlyEvents: Record<string, unknown>[] = [];

    const client = new PiRpcClient({
      argv,
      cwd: canonicalCwd,
      env,
      onEvent: (rec) => {
        if (sessionRef !== null) {
          sessionRef.handleRpcEvent(rec);
        } else {
          earlyEvents.push(rec);
        }
      },
      onExit: (info) => {
        sessionRef?.handleProcessExit(info);
      },
    });

    try {
      const [stateRaw, modelsRaw, levelsRaw, commandsRaw] = await Promise.all([
        client.command<Record<string, unknown>>("get_state"),
        client.command("get_available_models").catch(() => null),
        client.command("get_available_thinking_levels").catch(() => null),
        client.command("get_commands").catch(() => null),
      ]);

      const nativeSessionId =
        typeof stateRaw?.sessionId === "string" && stateRaw.sessionId.length > 0
          ? stateRaw.sessionId
          : randomId("pi");
      const rawModel =
        typeof stateRaw?.model === "object" && stateRaw.model !== null
          ? (stateRaw.model as Record<string, unknown>)
          : null;
      const currentModel =
        rawModel !== null &&
        typeof rawModel.provider === "string" &&
        typeof rawModel.id === "string"
          ? { provider: rawModel.provider, id: rawModel.id }
          : null;
      const currentThinkingLevel =
        typeof stateRaw?.thinkingLevel === "string" ? stateRaw.thinkingLevel : null;

      const models = parsePiModels(modelsRaw);
      const thinkingLevels = parsePiThinkingLevels(levelsRaw);
      const commands = parsePiCommands(commandsRaw);

      sessionRef = new PiRpcAdapterSession({
        nativeSessionId,
        client,
        models,
        currentModel,
        thinkingLevels,
        currentThinkingLevel,
        commands,
        now: this.now,
      });

      for (const rec of earlyEvents) {
        sessionRef.handleRpcEvent(rec);
      }
      earlyEvents.length = 0;

      // Apply default_options and initialOptions
      const mergedOptions: Record<string, SessionOptionValue> = {
        ...(this.config.default_options ?? {}),
        ...(params.initialOptions ?? {}),
      };
      for (const [optId, val] of Object.entries(mergedOptions)) {
        if (sessionRef.options.some((o) => o.id === optId)) {
          await sessionRef.setOption(optId, val).catch(() => {});
        }
      }

      if (params.title !== undefined && params.title.trim().length > 0) {
        await sessionRef.setTitle(params.title.trim()).catch(() => {});
      }

      if (params.sessionFilePath !== undefined) {
        let entries: readonly Record<string, unknown>[] = params.fallbackEntries ?? [];
        let leafId: string | null = null;
        try {
          const entriesRes = await client.command<Record<string, unknown>>("get_entries");
          if (Array.isArray(entriesRes?.entries)) {
            entries = entriesRes.entries.filter(
              (e): e is Record<string, unknown> =>
                typeof e === "object" && e !== null && !Array.isArray(e),
            );
          }
          if (typeof entriesRes?.leafId === "string") {
            leafId = entriesRes.leafId;
          }
        } catch {
          // Fall back to parsed JSONL entries
        }
        sessionRef.replayEntries(entries, params.knownNativeEventKeys, leafId);
      }

      return sessionRef;
    } catch (err) {
      await client.close();
      throw err;
    }
  }

  async startSession(input: StartSessionInput): Promise<AdapterSession> {
    return this.spawnAndInitialize({
      root: input.root,
      initialOptions: input.initialOptions,
      title: input.title,
    });
  }

  async resumeSession(input: ResumeSessionInput): Promise<AdapterSession> {
    const found = this.findSessionFile(input.root, input.nativeSessionId);
    if (found === null && input.neverSaved) {
      // Pi saves a session with its first message, so one that exited before that has no file.
      return this.spawnAndInitialize({ root: input.root, nativeSessionId: input.nativeSessionId });
    }
    if (found === null) {
      throw new Error(
        `Pi session "${input.nativeSessionId}" not found inside allowed root "${input.root.id}"`,
      );
    }
    return this.spawnAndInitialize({
      root: input.root,
      sessionFilePath: found.filePath,
      knownNativeEventKeys: input.knownNativeEventKeys,
      fallbackEntries: found.entries,
    });
  }
}
