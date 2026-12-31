import type {
  CommandInfo,
  MessagePart,
  QuestionOption,
  RunUsage,
  SessionCapabilitiesOverride,
  SessionOption,
  SessionOptionValue,
} from "@unharness/protocol";
import { randomBase64Url } from "@unharness/protocol/server";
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
import { type AgentConfig, assertPathWithinRoot, buildChildEnv } from "../config";
import { JsonRpcError, StdioJsonRpcClient } from "./jsonrpc";
import {
  boundToolOutput,
  computeNativeEventKey,
  deriveApprovalRisk,
  extractAcpCostUsd,
  extractDiffsFromToolContent,
  formatArgsPreview,
  isBypassModeValue,
  type MergedToolCallState,
  mapAcpAuthStatus,
  mapAcpCommands,
  mapAcpConfigOptions,
  mapAcpPermissionOptions,
  mapAcpPlan,
  mapAcpQuotaToWait,
  mapAcpUsage,
  mapToolStatus,
  mergeAcpToolCall,
  selectSafeModeValue,
} from "./mapper";

class AsyncEventQueue<T> implements AsyncIterable<T> {
  private readonly buffer: T[] = [];
  private readonly waiters: Array<(res: IteratorResult<T>) => void> = [];
  private closed = false;

  push(item: T): void {
    if (this.closed) {
      return;
    }
    const waiter = this.waiters.shift();
    if (waiter !== undefined) {
      waiter({ value: item, done: false });
    } else {
      this.buffer.push(item);
    }
  }

  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    while (this.waiters.length > 0) {
      const waiter = this.waiters.shift();
      waiter?.({ value: undefined as unknown as T, done: true });
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: (): Promise<IteratorResult<T>> => {
        const nextItem = this.buffer.shift();
        if (nextItem !== undefined) {
          return Promise.resolve({ value: nextItem, done: false });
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

interface PendingPermission {
  resolve: (result: unknown) => void;
}

interface PendingQuestion {
  resolve: (result: unknown) => void;
  multiSelect: boolean;
}

interface MergedSubagentState {
  subagentId: string;
  label: string;
  task?: string;
  startedEmitted: boolean;
  completedEmitted: boolean;
}

function extractTextFromContent(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (typeof content === "object" && content !== null) {
    const rec = content as Record<string, unknown>;
    if (typeof rec.text === "string") {
      return rec.text;
    }
    if (Array.isArray(rec.content)) {
      return rec.content.map(extractTextFromContent).join("");
    }
  }
  if (Array.isArray(content)) {
    return content.map(extractTextFromContent).join("");
  }
  return "";
}

function isQuotaError(err: unknown): {
  isQuota: boolean;
  data?: Record<string, unknown>;
  message: string;
} {
  if (err instanceof JsonRpcError) {
    const msg = err.message;
    const data =
      typeof err.data === "object" && err.data !== null
        ? (err.data as Record<string, unknown>)
        : undefined;
    const lower = msg.toLowerCase();
    if (
      lower.includes("quota") ||
      lower.includes("rate limit") ||
      lower.includes("rate_limit") ||
      data?.kind === "quota_exceeded" ||
      data?.quota !== undefined
    ) {
      return {
        isQuota: true,
        data: (typeof data?.quota === "object" && data.quota !== null
          ? (data.quota as Record<string, unknown>)
          : data) ?? { message: msg, exceeded: true },
        message: msg,
      };
    }
  }
  return { isQuota: false, message: err instanceof Error ? err.message : String(err) };
}

function isAuthError(err: unknown): { isAuth: boolean; message: string; hint?: string } {
  if (err instanceof JsonRpcError) {
    const lower = err.message.toLowerCase();
    const data =
      typeof err.data === "object" && err.data !== null
        ? (err.data as Record<string, unknown>)
        : undefined;
    if (
      err.code === -32001 ||
      err.code === 401 ||
      lower.includes("auth") ||
      lower.includes("signed out") ||
      lower.includes("sign in") ||
      lower.includes("unauthenticated") ||
      data?.kind === "auth_required"
    ) {
      return {
        isAuth: true,
        message: err.message,
        hint: typeof data?.hint === "string" ? data.hint : undefined,
      };
    }
  }
  return { isAuth: false, message: err instanceof Error ? err.message : String(err) };
}

/**
 * Negotiate ACP protocol version: attempt v2 first, fall back cleanly to v1.
 * Never advertises `fs` or `terminal` client capabilities (docs/security.md §8).
 */
async function initializeAcpClient(client: StdioJsonRpcClient): Promise<{
  protocolVersion: 1 | 2;
  agentCapabilities: Record<string, unknown>;
}> {
  const clientInfo = { name: "unharness-bridge", version: "0.1.0" };
  const clientCapabilities = {}; // Explicitly NO fs or terminal capabilities

  try {
    const res = (await client.request<Record<string, unknown>>("initialize", {
      protocolVersion: 2,
      clientInfo,
      clientCapabilities,
    })) as Record<string, unknown> | undefined;
    const negotiated = res?.protocolVersion === 2 ? 2 : 1;
    const agentCapabilities =
      typeof res?.agentCapabilities === "object" && res.agentCapabilities !== null
        ? (res.agentCapabilities as Record<string, unknown>)
        : typeof res?.capabilities === "object" && res.capabilities !== null
          ? (res.capabilities as Record<string, unknown>)
          : {};
    return { protocolVersion: negotiated, agentCapabilities };
  } catch (err) {
    // Fall back to ACP v1 when agent rejects protocolVersion: 2
    if (err instanceof JsonRpcError) {
      const res = (await client.request<Record<string, unknown>>("initialize", {
        protocolVersion: 1,
        clientInfo,
        clientCapabilities,
      })) as Record<string, unknown> | undefined;
      const agentCapabilities =
        typeof res?.agentCapabilities === "object" && res.agentCapabilities !== null
          ? (res.agentCapabilities as Record<string, unknown>)
          : {};
      return { protocolVersion: 1, agentCapabilities };
    }
    throw err;
  }
}

export interface AcpAdapterOptions {
  config: AgentConfig;
  now?: () => number;
  requestTimeoutMs?: number;
  sourceEnv?: NodeJS.ProcessEnv;
}

class AcpAdapterSession implements AdapterSession {
  readonly nativeSessionId: string;
  readonly protocolVersion: 1 | 2;
  readonly capabilities: SessionCapabilitiesOverride;
  commands: CommandInfo[];
  options: SessionOption[];

  private readonly client: StdioJsonRpcClient;
  private readonly agentConfig: AgentConfig;
  private readonly now: () => number;
  private readonly queue = new AsyncEventQueue<AdapterEvent>();
  private readonly mergedToolCalls = new Map<string, MergedToolCallState>();
  private readonly subagents = new Map<string, MergedSubagentState>();
  private readonly pendingPermissions = new Map<string, PendingPermission>();
  private readonly pendingQuestions = new Map<string, PendingQuestion>();

  private activeRunId: string | null = null;
  private activeRunStartedAtMs: number | null = null;
  private activeRunToolCallsCount = 0;
  private activeRunUsage?: RunUsage;
  private sessionCumulativeCostUsd: number | undefined;
  private runStartCostUsd: number | undefined;
  private activeMessageId: string | null = null;
  private activeParts: MessagePart[] = [];
  private activeNativeMessageId: string | undefined;
  private replaying = false;
  private replayOrdinal = 0;
  private replayRole: "user" | "assistant" | null = null;
  private replayParts: MessagePart[] = [];
  private replayNativeId: string | undefined;
  private usesLegacyModes = false;
  private closed = false;

  constructor(params: {
    client: StdioJsonRpcClient;
    agentConfig: AgentConfig;
    nativeSessionId: string;
    protocolVersion: 1 | 2;
    commands: CommandInfo[];
    options: SessionOption[];
    usesLegacyModes: boolean;
    now: () => number;
  }) {
    this.client = params.client;
    this.agentConfig = params.agentConfig;
    this.nativeSessionId = params.nativeSessionId;
    this.protocolVersion = params.protocolVersion;
    this.commands = params.commands;
    this.options = params.options;
    this.usesLegacyModes = params.usesLegacyModes;
    this.now = params.now;
    this.capabilities = {
      steer: false,
      follow_up: true,
      stop: true,
      approvals: true,
      questions: true,
      artifacts: true,
      session_options: true,
      plans: true,
      rename_session: true,
      archive_session: true,
      run_traces: true,
    };
  }

  private currentModelId(): string | undefined {
    const opt = this.options.find((o) => o.category === "model" || o.id === "model");
    return opt?.type === "select" && opt.value.length > 0 ? opt.value : undefined;
  }

  private currentThinkingLevel(): string | undefined {
    const opt = this.options.find(
      (o) => o.category === "effort" || o.id === "thinking_level" || o.id === "thought_level",
    );
    return opt?.type === "select" && opt.value.length > 0 ? opt.value : undefined;
  }

  private enrichRunUsage(rawUsage?: RunUsage): RunUsage {
    const durationMs =
      rawUsage?.duration_ms ??
      (this.activeRunStartedAtMs !== null
        ? Math.max(0, Math.floor(this.now() - this.activeRunStartedAtMs))
        : undefined);
    const modelId = rawUsage?.model_id ?? this.currentModelId();
    const thinkingLevel = rawUsage?.thinking_level ?? this.currentThinkingLevel();
    const toolCallsCount = rawUsage?.tool_calls_count ?? this.activeRunToolCallsCount;
    let costUsd = rawUsage?.cost_usd;
    if (costUsd === undefined && this.sessionCumulativeCostUsd !== undefined) {
      const delta = this.sessionCumulativeCostUsd - (this.runStartCostUsd ?? 0);
      if (Number.isFinite(delta) && delta >= 0) {
        costUsd = Number(delta.toFixed(8));
      }
    }
    return {
      ...(rawUsage ?? {}),
      ...(costUsd !== undefined ? { cost_usd: costUsd } : {}),
      ...(durationMs !== undefined ? { duration_ms: durationMs } : {}),
      ...(modelId !== undefined ? { model_id: modelId } : {}),
      ...(thinkingLevel !== undefined ? { thinking_level: thinkingLevel } : {}),
      tool_calls_count: toolCallsCount,
    };
  }

  private clearActiveRunState(): void {
    this.activeRunId = null;
    this.activeRunStartedAtMs = null;
    this.activeRunToolCallsCount = 0;
    this.activeRunUsage = undefined;
    this.runStartCostUsd = undefined;
  }

  setReplaying(value: boolean): void {
    if (!value && this.replaying) {
      this.flushReplayBuffer();
    }
    this.replaying = value;
  }

  events(): AsyncIterable<AdapterEvent> {
    return this.queue;
  }

  handleExit(info: {
    code: number | null;
    signal: string | null;
    unexpected: boolean;
    stderrExcerpt: string;
  }): void {
    // Reject any unresolved permission/question prompts
    for (const [reqId, pending] of this.pendingPermissions) {
      pending.resolve({ outcome: { outcome: "cancelled" } });
      this.pendingPermissions.delete(reqId);
    }
    for (const [reqId, pending] of this.pendingQuestions) {
      pending.resolve({ action: "cancel" });
      this.pendingQuestions.delete(reqId);
    }

    if (info.unexpected && this.activeRunId !== null) {
      const runId = this.activeRunId;
      const usage = this.enrichRunUsage();
      this.flushActiveAssistantMessage();
      this.clearActiveRunState();
      this.queue.push({
        type: "run.finished",
        runId,
        status: "failed",
        usage,
        error:
          info.stderrExcerpt || `Agent process exited unexpectedly (code ${String(info.code)})`,
      });
    }

    this.queue.push({
      type: "process.exited",
      code: info.code,
      signal: info.signal,
      unexpected: info.unexpected,
      stderrExcerpt: info.stderrExcerpt || undefined,
    });
    this.queue.close();
  }

  handleNotification(method: string, params: unknown): void {
    if (typeof params !== "object" || params === null) {
      return;
    }
    const rec = params as Record<string, unknown>;

    if (method === "auth/status_update") {
      const err = mapAcpAuthStatus(rec, this.now());
      this.queue.push({ type: "error.updated", error: err });
      return;
    }

    if (method === "quota/status" || method === "quota/status_update") {
      const wait = mapAcpQuotaToWait(rec);
      this.queue.push({
        type: "wait.updated",
        runId: this.activeRunId ?? undefined,
        wait,
      });
      return;
    }

    if (method === "elicitation/complete") {
      const requestId =
        typeof rec.elicitationId === "string"
          ? rec.elicitationId
          : typeof rec.id === "string"
            ? rec.id
            : undefined;
      if (requestId !== undefined) {
        this.queue.push({
          type: "question.resolved",
          requestId,
          status: "answered",
        });
      }
      return;
    }

    if (method !== "session/update") {
      return;
    }

    // Filter notifications for other sessions if sessionId is present
    if (typeof rec.sessionId === "string" && rec.sessionId !== this.nativeSessionId) {
      return;
    }

    const update =
      typeof rec.update === "object" && rec.update !== null
        ? (rec.update as Record<string, unknown>)
        : rec;

    const kind =
      typeof update.sessionUpdate === "string"
        ? update.sessionUpdate
        : typeof update.type === "string"
          ? update.type
          : "";

    this.handleSessionUpdate(kind, update);
  }

  private appendPart(parts: MessagePart[], type: "text" | "thinking", delta: string): void {
    if (delta.length === 0) {
      return;
    }
    const last = parts[parts.length - 1];
    if (last !== undefined && last.type === type && typeof last.text === "string") {
      last.text += delta;
    } else {
      parts.push({ type, text: delta });
    }
  }

  private flushReplayBuffer(): void {
    if (this.replayRole === null || this.replayParts.length === 0) {
      this.replayRole = null;
      this.replayParts = [];
      this.replayNativeId = undefined;
      return;
    }
    const role = this.replayRole;
    const parts = this.replayParts.map((p) => ({ ...p }));
    const nativeId = this.replayNativeId;
    const ordinal = this.replayOrdinal++;
    this.replayRole = null;
    this.replayParts = [];
    this.replayNativeId = undefined;

    const textSummary = parts
      .map((p) => (p.type === "text" || p.type === "thinking" ? p.text : ""))
      .join("\n");
    const nativeEventKey = computeNativeEventKey("msg", nativeId, [role, textSummary, ordinal]);

    this.queue.push({
      type: "message.created",
      messageId: `msg_${randomBase64Url(10)}`,
      role,
      parts,
      nativeEventKey,
      nativeCursorId: nativeId,
      replayed: true,
    });
  }

  private flushActiveAssistantMessage(): void {
    if (this.activeParts.length === 0) {
      return;
    }
    const messageId = this.activeMessageId ?? `msg_${randomBase64Url(10)}`;
    const parts = this.activeParts.map((p) => ({ ...p }));
    const nativeId = this.activeNativeMessageId;
    const textSummary = parts
      .map((p) => (p.type === "text" || p.type === "thinking" ? p.text : ""))
      .join("\n");
    const nativeEventKey = computeNativeEventKey("msg", nativeId, [
      "assistant",
      textSummary,
      this.replayOrdinal++,
    ]);

    this.activeMessageId = null;
    this.activeParts = [];
    this.activeNativeMessageId = undefined;

    this.queue.push({
      type: "message.created",
      messageId,
      runId: this.activeRunId ?? undefined,
      role: "assistant",
      parts,
      nativeEventKey,
      nativeCursorId: nativeId,
    });
  }

  private handleSessionUpdate(kind: string, update: Record<string, unknown>): void {
    switch (kind) {
      case "user_message_chunk": {
        const text = extractTextFromContent(update.content ?? update.text);
        if (this.replaying) {
          if (this.replayRole !== null && this.replayRole !== "user") {
            this.flushReplayBuffer();
          }
          this.replayRole = "user";
          if (typeof update.messageId === "string") {
            this.replayNativeId = update.messageId;
          }
          this.appendPart(this.replayParts, "text", text);
        }
        break;
      }

      case "agent_message_chunk": {
        const text = extractTextFromContent(update.content ?? update.text);
        if (text.length === 0) {
          break;
        }
        if (this.replaying) {
          if (this.replayRole !== null && this.replayRole !== "assistant") {
            this.flushReplayBuffer();
          }
          this.replayRole = "assistant";
          if (typeof update.messageId === "string") {
            this.replayNativeId = update.messageId;
          }
          this.appendPart(this.replayParts, "text", text);
          break;
        }
        if (this.activeMessageId === null) {
          this.activeMessageId = `msg_${randomBase64Url(10)}`;
        }
        if (typeof update.messageId === "string") {
          this.activeNativeMessageId = update.messageId;
        }
        this.appendPart(this.activeParts, "text", text);
        this.queue.push({
          type: "text.delta",
          runId: this.activeRunId ?? "run_acp",
          messageId: this.activeMessageId,
          delta: text,
        });
        break;
      }

      case "agent_thought_chunk": {
        const text = extractTextFromContent(update.content ?? update.text);
        if (text.length === 0) {
          break;
        }
        if (this.replaying) {
          if (this.replayRole !== null && this.replayRole !== "assistant") {
            this.flushReplayBuffer();
          }
          this.replayRole = "assistant";
          this.appendPart(this.replayParts, "thinking", text);
          break;
        }
        if (this.activeMessageId === null) {
          this.activeMessageId = `msg_${randomBase64Url(10)}`;
        }
        this.appendPart(this.activeParts, "thinking", text);
        this.queue.push({
          type: "thinking.delta",
          runId: this.activeRunId ?? "run_acp",
          messageId: this.activeMessageId,
          delta: text,
        });
        break;
      }

      case "agent_message":
      case "user_message": {
        const role = kind === "user_message" ? "user" : "assistant";
        const text = extractTextFromContent(update.content ?? update.text);
        if (text.length === 0) {
          break;
        }
        const nativeId = typeof update.messageId === "string" ? update.messageId : undefined;
        const nativeEventKey = computeNativeEventKey("msg", nativeId, [
          role,
          text,
          this.replayOrdinal++,
        ]);
        this.queue.push({
          type: "message.created",
          messageId: `msg_${randomBase64Url(10)}`,
          runId: this.replaying ? undefined : (this.activeRunId ?? undefined),
          role,
          parts: [{ type: "text", text }],
          nativeEventKey,
          nativeCursorId: nativeId,
          replayed: this.replaying,
        });
        break;
      }

      case "tool_call":
      case "tool_call_update": {
        if (this.replaying) {
          this.flushReplayBuffer();
        }
        const existing =
          typeof update.toolCallId === "string"
            ? this.mergedToolCalls.get(update.toolCallId)
            : undefined;
        const merged = mergeAcpToolCall(existing, update, this.now());
        this.mergedToolCalls.set(merged.toolCallId, merged);

        if (!merged.startedEmitted) {
          merged.startedEmitted = true;
          if (!this.replaying) {
            this.activeRunToolCallsCount += 1;
          }
          this.queue.push({
            type: "tool.started",
            runId: this.replaying ? undefined : (this.activeRunId ?? undefined),
            toolCallId: merged.toolCallId,
            name: merged.name,
            label: merged.title,
            argsPreview: formatArgsPreview(merged.rawInput),
            nativeEventKey: computeNativeEventKey("tool_start", merged.toolCallId, [
              merged.toolCallId,
            ]),
            replayed: this.replaying,
          });
        } else if (
          merged.status === "in_progress" ||
          merged.status === "running" ||
          merged.status === "paused"
        ) {
          this.queue.push({
            type: "tool.progress",
            runId: this.activeRunId ?? undefined,
            toolCallId: merged.toolCallId,
            status: merged.title,
          });
        }

        // Extract any diff content -> diff artifact
        const diffs = extractDiffsFromToolContent(update.content);
        for (const diff of diffs) {
          if (!merged.emittedDiffKeys.has(diff.key)) {
            merged.emittedDiffKeys.add(diff.key);
            this.queue.push({
              type: "artifact.diff",
              runId: this.replaying ? undefined : (this.activeRunId ?? undefined),
              toolCallId: merged.toolCallId,
              title: diff.title,
              path: diff.path,
              diff: diff.diff,
              nativeEventKey: computeNativeEventKey("diff", `${merged.toolCallId}:${diff.key}`, [
                merged.toolCallId,
                diff.key,
              ]),
              replayed: this.replaying,
            });
          }
        }

        const completedStatus = mapToolStatus(merged.status);
        if (completedStatus !== null && !merged.completedEmitted) {
          merged.completedEmitted = true;
          const summaryText =
            typeof update.summary === "string" && update.summary.trim().length > 0
              ? update.summary.trim()
              : typeof merged.rawOutput === "string" && merged.rawOutput.trim().length > 0
                ? merged.rawOutput.trim().slice(0, 200)
                : `${merged.title} (${completedStatus})`;
          const durationMs = Math.max(0, Math.floor(this.now() - merged.startedAtMs));
          this.queue.push({
            type: "tool.completed",
            runId: this.replaying ? undefined : (this.activeRunId ?? undefined),
            toolCallId: merged.toolCallId,
            status: completedStatus,
            summary: summaryText,
            durationMs,
            nativeEventKey: computeNativeEventKey("tool_done", merged.toolCallId, [
              merged.toolCallId,
            ]),
            replayed: this.replaying,
          });
        }
        break;
      }

      case "tool_call_content_chunk": {
        const toolCallId = typeof update.toolCallId === "string" ? update.toolCallId : undefined;
        if (toolCallId !== undefined) {
          const text = extractTextFromContent(update.content ?? update.delta);
          if (text.length > 0) {
            this.queue.push({
              type: "tool.progress",
              runId: this.activeRunId ?? undefined,
              toolCallId,
              status: "running",
              output: boundToolOutput(text),
            });
          }
        }
        break;
      }

      case "terminal_update":
      case "terminal_output_chunk": {
        const toolCallId =
          typeof update.toolCallId === "string"
            ? update.toolCallId
            : typeof update.terminalId === "string"
              ? update.terminalId
              : "term_output";
        const outputRaw =
          typeof update.output === "string"
            ? update.output
            : typeof update.data === "string"
              ? Buffer.from(update.data, "base64").toString("utf8")
              : typeof update.chunk === "string"
                ? update.chunk
                : "";
        this.queue.push({
          type: "tool.progress",
          runId: this.activeRunId ?? undefined,
          toolCallId,
          status: typeof update.status === "string" ? update.status : "running",
          ...(outputRaw.length > 0 ? { output: boundToolOutput(outputRaw) } : {}),
        });
        break;
      }

      case "plan":
      case "plan_update": {
        const plan = mapAcpPlan(update, this.activeRunId ?? undefined, this.now());
        this.queue.push({ type: "plan.updated", plan });
        break;
      }

      case "plan_removed": {
        this.queue.push({
          type: "plan.removed",
          planId: typeof update.planId === "string" ? update.planId : undefined,
          runId: this.activeRunId ?? undefined,
        });
        break;
      }

      case "config_option_update":
      case "config_options_update": {
        const nextOptions = mapAcpConfigOptions(update.configOptions ?? update.options);
        if (nextOptions.length > 0) {
          this.options = nextOptions;
          this.queue.push({
            type: "options.updated",
            options: structuredClone(nextOptions),
            changedBy: "backend",
          });
        }
        break;
      }

      case "current_mode_update": {
        const modeId = typeof update.currentModeId === "string" ? update.currentModeId : undefined;
        if (modeId !== undefined) {
          const updated = this.options.map((opt) =>
            opt.id === "mode" && opt.type === "select" ? { ...opt, value: modeId } : opt,
          );
          this.options = updated;
          this.queue.push({
            type: "options.updated",
            options: structuredClone(updated),
            changedBy: "backend",
          });
        }
        break;
      }

      case "available_commands_update": {
        const commands = mapAcpCommands(update.availableCommands ?? update.commands);
        this.commands = commands;
        this.queue.push({ type: "commands.updated", commands });
        break;
      }

      case "session_info_update": {
        if (typeof update.title === "string" && update.title.trim().length > 0) {
          this.queue.push({ type: "title.updated", title: update.title.trim() });
        }
        break;
      }

      case "compaction_update": {
        const summaryFromBlocks = Array.isArray(update.summary)
          ? extractTextFromContent(update.summary).trim()
          : "";
        const summary =
          typeof update.summary === "string" && update.summary.trim().length > 0
            ? update.summary.trim()
            : summaryFromBlocks.length > 0
              ? summaryFromBlocks
              : "Context compacted";
        const compactionId =
          typeof update.compactionId === "string"
            ? update.compactionId
            : typeof update.id === "string"
              ? update.id
              : undefined;
        this.queue.push({
          type: "compaction",
          summary,
          nativeEventKey: computeNativeEventKey("compaction", compactionId, [
            summary,
            this.replayOrdinal++,
          ]),
        });
        break;
      }

      case "token_usage": {
        const mapped = mapAcpUsage(update.usage);
        if (mapped !== undefined) {
          const prev = this.activeRunUsage;
          this.activeRunUsage = {
            ...(prev ?? {}),
            ...(mapped.input_tokens !== undefined
              ? { input_tokens: (prev?.input_tokens ?? 0) + mapped.input_tokens }
              : {}),
            ...(mapped.output_tokens !== undefined
              ? { output_tokens: (prev?.output_tokens ?? 0) + mapped.output_tokens }
              : {}),
            ...(mapped.cache_read_tokens !== undefined
              ? { cache_read_tokens: (prev?.cache_read_tokens ?? 0) + mapped.cache_read_tokens }
              : {}),
            ...(mapped.cache_write_tokens !== undefined
              ? { cache_write_tokens: (prev?.cache_write_tokens ?? 0) + mapped.cache_write_tokens }
              : {}),
            ...(typeof update.model === "string" && update.model.trim().length > 0
              ? { model_id: update.model.trim() }
              : {}),
          };
        }
        break;
      }

      case "usage_update": {
        if ("cost" in update) {
          if (update.cost === null) {
            this.sessionCumulativeCostUsd = undefined;
          } else {
            const costUsd = extractAcpCostUsd(update.cost);
            if (costUsd !== undefined) {
              this.sessionCumulativeCostUsd = costUsd;
            }
          }
        }
        break;
      }

      case "subagent_update": {
        // ACP v2 (schema-v2.0.0-beta.8) identifies child sessions by `sessionId` with patch
        // semantics (`title`, `description`, `state: StateUpdate | null`); keep legacy
        // `subagentId` / `status` compatibility as well.
        const subagentId =
          typeof update.sessionId === "string" && update.sessionId.length > 0
            ? update.sessionId
            : typeof update.subagentId === "string" && update.subagentId.length > 0
              ? update.subagentId
              : typeof update.id === "string" && update.id.length > 0
                ? update.id
                : `sub_${randomBase64Url(6)}`;

        const existing = this.subagents.get(subagentId);
        let label = existing?.label ?? "Subagent";
        if ("title" in update) {
          label =
            typeof update.title === "string" && update.title.trim().length > 0
              ? update.title.trim()
              : "Subagent";
        } else if (typeof update.label === "string" && update.label.trim().length > 0) {
          label = update.label.trim();
        }

        let task = existing?.task;
        if ("description" in update) {
          task =
            typeof update.description === "string" && update.description.trim().length > 0
              ? update.description.trim()
              : undefined;
        } else if ("task" in update) {
          task =
            typeof update.task === "string" && update.task.trim().length > 0
              ? update.task.trim()
              : undefined;
        }

        const entry: MergedSubagentState = existing ?? {
          subagentId,
          label,
          task,
          startedEmitted: false,
          completedEmitted: false,
        };
        entry.label = label;
        entry.task = task;
        this.subagents.set(subagentId, entry);

        const stateObj =
          typeof update.state === "object" && update.state !== null
            ? (update.state as Record<string, unknown>)
            : null;

        if (stateObj !== null) {
          const stateName = typeof stateObj.state === "string" ? stateObj.state.toLowerCase() : "";
          if (stateName === "idle") {
            if (entry.startedEmitted && !entry.completedEmitted) {
              entry.completedEmitted = true;
              entry.startedEmitted = false;
              const stopReason =
                typeof stateObj.stopReason === "string"
                  ? stateObj.stopReason.toLowerCase()
                  : "end_turn";
              const completedStatus =
                stopReason === "cancelled" || stopReason === "canceled"
                  ? "canceled"
                  : stopReason === "error" || stopReason === "failed"
                    ? "error"
                    : "ok";
              const defaultSummary =
                completedStatus === "canceled"
                  ? `${entry.label} stopped`
                  : completedStatus === "error"
                    ? `${entry.label} failed`
                    : `${entry.label} completed`;
              this.queue.push({
                type: "subagent.completed",
                runId: this.activeRunId ?? undefined,
                subagentId,
                status: completedStatus,
                summary:
                  typeof update.summary === "string" && update.summary.trim().length > 0
                    ? update.summary.trim()
                    : defaultSummary,
              });
            }
          } else if (stateName === "running" || stateName === "requires_action") {
            if (!entry.startedEmitted) {
              entry.startedEmitted = true;
              entry.completedEmitted = false;
              this.queue.push({
                type: "subagent.started",
                runId: this.activeRunId ?? undefined,
                subagentId,
                label: entry.label,
                ...(entry.task !== undefined ? { task: entry.task } : {}),
              });
            }
          }
          break;
        }

        const status = typeof update.status === "string" ? update.status.toLowerCase() : "";
        if (status === "completed" || status === "done" || status === "ok") {
          if (!entry.completedEmitted) {
            entry.completedEmitted = true;
            entry.startedEmitted = false;
            this.queue.push({
              type: "subagent.completed",
              runId: this.activeRunId ?? undefined,
              subagentId,
              status: "ok",
              summary:
                typeof update.summary === "string" && update.summary.trim().length > 0
                  ? update.summary.trim()
                  : `${entry.label} completed`,
            });
          }
        } else if (status === "failed" || status === "error") {
          if (!entry.completedEmitted) {
            entry.completedEmitted = true;
            entry.startedEmitted = false;
            this.queue.push({
              type: "subagent.completed",
              runId: this.activeRunId ?? undefined,
              subagentId,
              status: "error",
              summary:
                typeof update.summary === "string" && update.summary.trim().length > 0
                  ? update.summary.trim()
                  : `${entry.label} failed`,
            });
          }
        } else if (status === "stopped" || status === "cancelled" || status === "canceled") {
          if (!entry.completedEmitted) {
            entry.completedEmitted = true;
            entry.startedEmitted = false;
            this.queue.push({
              type: "subagent.completed",
              runId: this.activeRunId ?? undefined,
              subagentId,
              status: "canceled",
              summary: `${entry.label} stopped`,
            });
          }
        } else if (!entry.startedEmitted && (!("state" in update) || update.state !== null)) {
          entry.startedEmitted = true;
          entry.completedEmitted = false;
          this.queue.push({
            type: "subagent.started",
            runId: this.activeRunId ?? undefined,
            subagentId,
            label: entry.label,
            ...(entry.task !== undefined ? { task: entry.task } : {}),
          });
        }
        break;
      }

      case "state_update": {
        const state = typeof update.state === "string" ? update.state.toLowerCase() : "";
        if (state === "running") {
          if (this.activeRunId === null) {
            this.activeRunId = `run_${randomBase64Url(10)}`;
            this.activeRunStartedAtMs = this.now();
            this.activeRunToolCallsCount = 0;
            this.activeRunUsage = undefined;
            this.runStartCostUsd = this.sessionCumulativeCostUsd;
            const model = this.currentModelId();
            this.queue.push({
              type: "run.started",
              runId: this.activeRunId,
              trigger: "user",
              ...(model !== undefined ? { model } : {}),
            });
          }
        } else if (state === "idle") {
          if (this.activeRunId !== null) {
            const runId = this.activeRunId;
            const usage = this.enrichRunUsage(mapAcpUsage(update.usage) ?? this.activeRunUsage);
            this.flushActiveAssistantMessage();
            this.clearActiveRunState();
            const stopReason =
              typeof update.stopReason === "string" ? update.stopReason.toLowerCase() : "end_turn";
            const finishedStatus =
              stopReason === "cancelled" || stopReason === "canceled"
                ? "stopped"
                : stopReason === "error" || stopReason === "failed"
                  ? "failed"
                  : "completed";
            this.queue.push({
              type: "run.finished",
              runId,
              status: finishedStatus,
              usage,
            });
          }
        }
        break;
      }

      case "replay_complete": {
        this.flushReplayBuffer();
        this.replaying = false;
        this.queue.push({
          type: "replay.complete",
          cursorId:
            typeof update.cursorId === "string"
              ? update.cursorId
              : typeof update.lastMessageId === "string"
                ? update.lastMessageId
                : undefined,
        });
        break;
      }

      case "auth_status_update":
      case "auth/status_update": {
        const err = mapAcpAuthStatus(update, this.now());
        this.queue.push({ type: "error.updated", error: err });
        break;
      }

      case "quota_update":
      case "quota/status": {
        const wait = mapAcpQuotaToWait(update);
        this.queue.push({
          type: "wait.updated",
          runId: this.activeRunId ?? undefined,
          wait,
        });
        break;
      }

      default:
        // Forward-compatible: ignore unmapped ACP updates (cursor_update, prompt suggestions, etc.)
        break;
    }
  }

  async handleRequest(_id: string | number, method: string, params: unknown): Promise<unknown> {
    const rec =
      typeof params === "object" && params !== null ? (params as Record<string, unknown>) : {};

    if (method === "session/request_permission") {
      const requestId = `perm_${randomBase64Url(10)}`;
      const subjectObj =
        typeof rec.subject === "object" && rec.subject !== null
          ? (rec.subject as Record<string, unknown>)
          : null;
      const toolCallParam =
        typeof rec.toolCall === "object" && rec.toolCall !== null
          ? (rec.toolCall as Record<string, unknown>)
          : subjectObj !== null &&
              typeof subjectObj.toolCall === "object" &&
              subjectObj.toolCall !== null
            ? (subjectObj.toolCall as Record<string, unknown>)
            : (subjectObj ?? {});

      const toolCallId =
        typeof toolCallParam.toolCallId === "string" ? toolCallParam.toolCallId : undefined;
      const existing = toolCallId !== undefined ? this.mergedToolCalls.get(toolCallId) : undefined;
      const merged = mergeAcpToolCall(existing, toolCallParam);
      if (toolCallId !== undefined) {
        this.mergedToolCalls.set(toolCallId, merged);
      }

      const rawInput = merged.rawInput;
      const title =
        typeof rec.title === "string" && rec.title.trim().length > 0
          ? rec.title.trim()
          : merged.title;
      const options = mapAcpPermissionOptions(rec.options);
      const risk = deriveApprovalRisk(merged.name, merged.kind, rec.risk);
      const warnings = Array.isArray(rec.warnings)
        ? rec.warnings.filter((w): w is string => typeof w === "string")
        : [];

      const responsePromise = new Promise<unknown>((resolve) => {
        this.pendingPermissions.set(requestId, { resolve });
      });

      this.queue.push({
        type: "permission.requested",
        requestId,
        runId: this.activeRunId ?? undefined,
        toolCallId,
        toolName: merged.name,
        rawInput,
        title,
        risk,
        warnings,
        options,
      });

      return responsePromise;
    }

    if (method === "elicitation/create") {
      const requestId =
        typeof rec.elicitationId === "string" && rec.elicitationId.length > 0
          ? rec.elicitationId
          : `q_${randomBase64Url(10)}`;
      const prompt =
        typeof rec.message === "string" && rec.message.trim().length > 0
          ? rec.message.trim()
          : typeof rec.prompt === "string" && rec.prompt.trim().length > 0
            ? rec.prompt.trim()
            : "Agent requested input";
      const rawOptions = Array.isArray(rec.options) ? rec.options : [];
      const options: QuestionOption[] = [];
      for (const item of rawOptions) {
        if (typeof item === "object" && item !== null) {
          const o = item as Record<string, unknown>;
          const id = typeof o.id === "string" ? o.id : typeof o.value === "string" ? o.value : "";
          const label =
            typeof o.label === "string" ? o.label : typeof o.name === "string" ? o.name : id;
          if (id.length > 0 && label.length > 0) {
            options.push({
              id,
              label,
              ...(typeof o.description === "string" ? { description: o.description } : {}),
            });
          }
        }
      }

      const multiSelect = rec.multiSelect === true;
      const responsePromise = new Promise<unknown>((resolve) => {
        this.pendingQuestions.set(requestId, { resolve, multiSelect });
      });

      this.queue.push({
        type: "question.requested",
        requestId,
        runId: this.activeRunId ?? undefined,
        prompt,
        options,
        multiSelect,
        allowFreeText: options.length === 0 || rec.allowFreeText !== false,
      });

      return responsePromise;
    }

    throw new JsonRpcError(-32601, `Unsupported client method: ${method}`);
  }

  async enforceSafePermissionMode(): Promise<void> {
    if (this.agentConfig.permission_policy?.mode === "allow_bypass") {
      return;
    }
    const modeOpt = this.options.find((opt) => opt.category === "mode" || opt.id === "mode");
    if (modeOpt === undefined) {
      return;
    }
    const targetSafe = selectSafeModeValue(
      modeOpt,
      this.agentConfig.permission_policy?.safe_mode_value,
    );
    if (targetSafe !== null) {
      await this.setOption(modeOpt.id, targetSafe);
    }
  }

  async prompt(input: AdapterPromptInput): Promise<AdapterPromptResult> {
    this.activeRunId = input.runId;
    this.activeRunStartedAtMs = this.now();
    this.activeRunToolCallsCount = 0;
    this.runStartCostUsd = this.sessionCumulativeCostUsd;
    this.activeMessageId = null;
    this.activeParts = [];
    this.activeNativeMessageId = undefined;

    const model = this.currentModelId();
    this.queue.push({
      type: "run.started",
      runId: input.runId,
      trigger: "user",
      ...(model !== undefined ? { model } : {}),
    });

    if (this.protocolVersion === 2) {
      try {
        await this.client.request("session/prompt", {
          sessionId: this.nativeSessionId,
          idempotencyKey: input.idempotencyKey,
          prompt: [{ type: "text", text: input.text }],
        });
      } catch (err) {
        this.handlePromptError(input.runId, err);
      }
      return { accepted: true, runId: input.runId };
    }

    // ACP v1: session/prompt blocks until turn completion; run asynchronously so POST /messages returns 202.
    void this.client
      .request<Record<string, unknown>>(
        "session/prompt",
        {
          sessionId: this.nativeSessionId,
          prompt: [{ type: "text", text: input.text }],
        },
        10 * 60 * 1000,
      )
      .then((res) => {
        if (this.activeRunId !== input.runId) {
          return;
        }
        const usage = this.enrichRunUsage(mapAcpUsage(res?.usage));
        this.flushActiveAssistantMessage();
        this.clearActiveRunState();
        const stopReason =
          typeof res?.stopReason === "string" ? res.stopReason.toLowerCase() : "end_turn";
        const status =
          stopReason === "cancelled" || stopReason === "canceled"
            ? "stopped"
            : stopReason === "error" || stopReason === "failed"
              ? "failed"
              : "completed";
        this.queue.push({
          type: "run.finished",
          runId: input.runId,
          status,
          usage,
        });
      })
      .catch((err) => {
        if (this.activeRunId !== input.runId) {
          return;
        }
        this.handlePromptError(input.runId, err);
      });

    return { accepted: true, runId: input.runId };
  }

  private handlePromptError(runId: string, err: unknown): void {
    const quota = isQuotaError(err);
    if (quota.isQuota) {
      const wait = mapAcpQuotaToWait(quota.data ?? { exceeded: true, message: quota.message });
      if (wait !== null) {
        this.queue.push({ type: "wait.updated", runId, wait });
        return;
      }
    }
    const auth = isAuthError(err);
    if (auth.isAuth) {
      this.queue.push({
        type: "error.updated",
        error: {
          kind: "auth_required",
          message: auth.message.slice(0, 500),
          hint: (auth.hint ?? "Sign in to the agent on the bridge host and retry.").slice(0, 500),
          recoverable: true,
          updated_at: new Date(this.now()).toISOString(),
        },
      });
    }
    const usage = this.enrichRunUsage();
    this.flushActiveAssistantMessage();
    this.clearActiveRunState();
    this.queue.push({
      type: "run.finished",
      runId,
      status: "failed",
      usage,
      error: err instanceof Error ? err.message : String(err),
    });
  }

  async cancel(target?: { toolCallId?: string; messageId?: string }): Promise<void> {
    if (this.closed) {
      return;
    }
    if (this.protocolVersion === 2 && target?.toolCallId !== undefined) {
      await this.client
        .request("tool_call/cancel", {
          sessionId: this.nativeSessionId,
          toolCallId: target.toolCallId,
        })
        .catch(() => {});
      return;
    }
    try {
      this.client.notify("session/cancel", { sessionId: this.nativeSessionId });
    } catch {
      // Ignore if transport already closing
    }
  }

  async resolvePermission(requestId: string, optionId: string): Promise<void> {
    const pending = this.pendingPermissions.get(requestId);
    if (pending === undefined) {
      return;
    }
    this.pendingPermissions.delete(requestId);
    pending.resolve({
      outcome: {
        outcome: "selected",
        optionId,
      },
    });
  }

  async resolveQuestion(requestId: string, reply: QuestionReply): Promise<void> {
    const pending = this.pendingQuestions.get(requestId);
    if (pending === undefined) {
      return;
    }
    this.pendingQuestions.delete(requestId);
    // Multi-select answers are an id array; text sent alongside selections travels as `text`.
    const selected = pending.multiSelect ? reply.optionIds : reply.optionIds[0];
    const content =
      reply.optionIds.length === 0
        ? { answer: reply.text ?? "" }
        : { answer: selected, ...(reply.text !== undefined ? { text: reply.text } : {}) };
    pending.resolve({ action: "accept", content });
  }

  async setOption(optionId: string, value: SessionOptionValue): Promise<SessionOption[]> {
    // Enforce fail-closed permission-bypass policy even on dynamic option updates
    const existingOpt = this.options.find((o) => o.id === optionId);
    if (
      this.agentConfig.permission_policy?.mode !== "allow_bypass" &&
      (existingOpt?.category === "mode" || optionId === "mode") &&
      typeof value === "string" &&
      isBypassModeValue(value)
    ) {
      throw new Error(
        `Permission-bypass mode "${value}" is disallowed by bridge policy for agent "${this.agentConfig.id}"`,
      );
    }

    if (this.usesLegacyModes && optionId === "mode" && typeof value === "string") {
      await this.client.request("session/set_mode", {
        sessionId: this.nativeSessionId,
        modeId: value,
      });
      this.options = this.options.map((opt) =>
        opt.id === "mode" && opt.type === "select" ? { ...opt, value } : opt,
      );
      return structuredClone(this.options);
    }

    const res = (await this.client.request<Record<string, unknown>>("session/set_config_option", {
      sessionId: this.nativeSessionId,
      configId: optionId,
      value,
    })) as Record<string, unknown> | undefined;

    const updated = mapAcpConfigOptions(res?.configOptions);
    if (updated.length > 0) {
      this.options = updated;
    } else {
      this.options = this.options.map((opt) => {
        if (opt.id !== optionId) {
          return opt;
        }
        if (opt.type === "boolean" && typeof value === "boolean") {
          return { ...opt, value };
        }
        if (opt.type === "select" && typeof value === "string") {
          return { ...opt, value };
        }
        return opt;
      });
    }
    return structuredClone(this.options);
  }

  async setTitle(title: string): Promise<void> {
    if (this.closed) {
      return;
    }
    await this.client
      .request("session/set_title", {
        sessionId: this.nativeSessionId,
        title,
      })
      .catch(() => {
        // Optional in ACP v1 agents
      });
  }

  async close(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    for (const [reqId, pending] of this.pendingPermissions) {
      pending.resolve({ outcome: { outcome: "cancelled" } });
      this.pendingPermissions.delete(reqId);
    }
    for (const [reqId, pending] of this.pendingQuestions) {
      pending.resolve({ action: "cancel" });
      this.pendingQuestions.delete(reqId);
    }
    if (this.protocolVersion === 2 && !this.client.isClosed()) {
      await this.client
        .request("session/close", { sessionId: this.nativeSessionId }, 2000)
        .catch(() => {});
    }
    await this.client.close();
    this.queue.close();
  }
}

export class AcpAdapter implements AgentAdapter {
  readonly id: string;
  readonly label: string;
  readonly tier = "acp" as const;

  private readonly config: AgentConfig;
  private readonly now: () => number;
  private readonly requestTimeoutMs: number;
  private readonly sourceEnv: NodeJS.ProcessEnv;

  constructor(options: AcpAdapterOptions) {
    this.config = options.config;
    this.id = options.config.id;
    this.label = options.config.label;
    this.now = options.now ?? Date.now;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 30_000;
    this.sourceEnv = options.sourceEnv ?? process.env;
  }

  private spawnClient(
    cwd: string,
    handlers: {
      onNotification?: (method: string, params: unknown) => void;
      onRequest?: (id: string | number, method: string, params: unknown) => Promise<unknown>;
      onExit?: (info: {
        code: number | null;
        signal: string | null;
        unexpected: boolean;
        stderrExcerpt: string;
      }) => void;
    } = {},
  ): StdioJsonRpcClient {
    const env = buildChildEnv(this.config.env_allowlist, this.sourceEnv);
    return new StdioJsonRpcClient({
      argv: this.config.argv,
      cwd,
      env,
      requestTimeoutMs: this.requestTimeoutMs,
      onNotification: handlers.onNotification,
      onRequest: handlers.onRequest,
      onExit: handlers.onExit,
    });
  }

  async listSessions(root: ResolvedRoot): Promise<DiscoveredSession[]> {
    const canonicalCwd = assertPathWithinRoot(root, root.realPath);
    const client = this.spawnClient(canonicalCwd);
    try {
      await initializeAcpClient(client);
      const res = (await client
        .request<Record<string, unknown>>("session/list", { cwd: canonicalCwd }, 10_000)
        .catch(() => null)) as Record<string, unknown> | null;
      if (res === null || !Array.isArray(res.sessions)) {
        return [];
      }
      const discovered: DiscoveredSession[] = [];
      for (const item of res.sessions) {
        if (typeof item !== "object" || item === null) {
          continue;
        }
        const rec = item as Record<string, unknown>;
        const nativeSessionId =
          typeof rec.sessionId === "string"
            ? rec.sessionId
            : typeof rec.id === "string"
              ? rec.id
              : "";
        const itemCwd = typeof rec.cwd === "string" ? rec.cwd : canonicalCwd;
        if (nativeSessionId.length === 0) {
          continue;
        }
        // Fail-closed root confinement: never surface sessions outside the allowed root
        let confinedCwd: string;
        try {
          confinedCwd = assertPathWithinRoot(root, itemCwd);
        } catch {
          continue;
        }
        discovered.push({
          nativeSessionId,
          title: typeof rec.title === "string" ? rec.title : undefined,
          updatedAt:
            typeof rec.updatedAt === "string"
              ? rec.updatedAt
              : typeof rec.updated_at === "string"
                ? rec.updated_at
                : undefined,
          cwd: confinedCwd,
          rootId: root.id,
          agentId: this.id,
        });
      }
      return discovered;
    } finally {
      await client.close();
    }
  }

  async startSession(input: StartSessionInput): Promise<AdapterSession> {
    const canonicalCwd = assertPathWithinRoot(input.root, input.root.realPath);
    let sessionRef: AcpAdapterSession | null = null;
    const earlyNotifications: Array<{ method: string; params: unknown }> = [];

    const client = this.spawnClient(canonicalCwd, {
      onNotification: (method, params) => {
        if (sessionRef !== null) {
          sessionRef.handleNotification(method, params);
        } else {
          earlyNotifications.push({ method, params });
        }
      },
      onRequest: async (id, method, params) => {
        if (sessionRef === null) {
          throw new JsonRpcError(-32002, "Session not initialized yet");
        }
        return sessionRef.handleRequest(id, method, params);
      },
      onExit: (info) => {
        sessionRef?.handleExit(info);
      },
    });

    try {
      const { protocolVersion } = await initializeAcpClient(client);
      const res = (await client.request<Record<string, unknown>>("session/new", {
        cwd: canonicalCwd,
        mcpServers: [],
      })) as Record<string, unknown>;

      const nativeSessionId =
        typeof res?.sessionId === "string" && res.sessionId.length > 0
          ? res.sessionId
          : `acp_${randomBase64Url(10)}`;
      const hasConfigOptions = Array.isArray(res?.configOptions) && res.configOptions.length > 0;
      const options = mapAcpConfigOptions(res?.configOptions, res?.modes);
      const commands = mapAcpCommands(res?.availableCommands ?? res?.commands);

      sessionRef = new AcpAdapterSession({
        client,
        agentConfig: this.config,
        nativeSessionId,
        protocolVersion,
        commands,
        options,
        usesLegacyModes: !hasConfigOptions && res?.modes !== undefined,
        now: this.now,
      });

      for (const note of earlyNotifications) {
        sessionRef.handleNotification(note.method, note.params);
      }

      // Explicitly enforce safe permission mode at session start (docs/security.md §8)
      await sessionRef.enforceSafePermissionMode();

      // Apply operator default_options and caller initialOptions
      const mergedDefaults: Record<string, SessionOptionValue> = {
        ...(this.config.default_options ?? {}),
        ...(input.initialOptions ?? {}),
      };
      for (const [optId, optVal] of Object.entries(mergedDefaults)) {
        if (sessionRef.options.some((o) => o.id === optId)) {
          await sessionRef.setOption(optId, optVal);
        }
      }

      if (input.title !== undefined && input.title.trim().length > 0) {
        await sessionRef.setTitle(input.title.trim());
      }

      return sessionRef;
    } catch (err) {
      await client.close();
      throw err;
    }
  }

  async resumeSession(input: ResumeSessionInput): Promise<AdapterSession> {
    const canonicalCwd = assertPathWithinRoot(input.root, input.root.realPath);
    let sessionRef: AcpAdapterSession | null = null;
    const earlyNotifications: Array<{ method: string; params: unknown }> = [];

    const client = this.spawnClient(canonicalCwd, {
      onNotification: (method, params) => {
        if (sessionRef !== null) {
          sessionRef.handleNotification(method, params);
        } else {
          earlyNotifications.push({ method, params });
        }
      },
      onRequest: async (id, method, params) => {
        if (sessionRef === null) {
          throw new JsonRpcError(-32002, "Session not initialized yet");
        }
        return sessionRef.handleRequest(id, method, params);
      },
      onExit: (info) => {
        sessionRef?.handleExit(info);
      },
    });

    try {
      const { protocolVersion } = await initializeAcpClient(client);

      let res: Record<string, unknown> = {};
      if (protocolVersion === 2) {
        res = (await client.request<Record<string, unknown>>("session/resume", {
          sessionId: input.nativeSessionId,
          cwd: canonicalCwd,
          mcpServers: [],
          ...(input.replayFrom !== undefined ? { replayFrom: input.replayFrom } : {}),
        })) as Record<string, unknown>;
      } else {
        res = (await client.request<Record<string, unknown>>("session/load", {
          sessionId: input.nativeSessionId,
          cwd: canonicalCwd,
          mcpServers: [],
        })) as Record<string, unknown>;
      }

      const hasConfigOptions = Array.isArray(res?.configOptions) && res.configOptions.length > 0;
      const options = mapAcpConfigOptions(res?.configOptions, res?.modes);
      const commands = mapAcpCommands(res?.availableCommands ?? res?.commands);

      sessionRef = new AcpAdapterSession({
        client,
        agentConfig: this.config,
        nativeSessionId: input.nativeSessionId,
        protocolVersion,
        commands,
        options,
        usesLegacyModes: !hasConfigOptions && res?.modes !== undefined,
        now: this.now,
      });

      sessionRef.setReplaying(true);
      for (const note of earlyNotifications) {
        sessionRef.handleNotification(note.method, note.params);
      }
      // For ACP v1, session/load replays synchronously before returning the response.
      // For ACP v2, replay_complete clears replaying (or if no replay notifications arrived, clear it).
      if (protocolVersion === 1) {
        sessionRef.setReplaying(false);
      } else if (!earlyNotifications.some((n) => n.method === "session/update")) {
        sessionRef.setReplaying(false);
      }

      await sessionRef.enforceSafePermissionMode();
      return sessionRef;
    } catch (err) {
      await client.close();
      throw err;
    }
  }
}
