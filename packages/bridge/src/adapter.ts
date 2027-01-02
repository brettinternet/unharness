import type {
  ApprovalOption,
  ApprovalRisk,
  CommandInfo,
  MessagePart,
  QuestionOption,
  RunTrigger,
  RunUsage,
  RunWait,
  SessionCapabilitiesOverride,
  SessionContextEntry,
  SessionError,
  SessionOption,
  SessionOptionValue,
  SessionPlan,
  SubagentCompletedStatus,
  ToolCompletedStatus,
} from "@unharness/protocol";

export type AdapterTier = "acp" | "pi_rpc" | "exec";

/** A validated question answer: the selected option ids plus any free-form text. */
export interface QuestionReply {
  optionIds: string[];
  text: string | undefined;
}

export interface ResolvedRoot {
  readonly id: string;
  readonly label: string;
  readonly configuredPath: string;
  readonly realPath: string;
}

export interface DiscoveredSession {
  readonly nativeSessionId: string;
  readonly title?: string;
  readonly updatedAt?: string;
  readonly cwd: string;
  readonly rootId: string;
  readonly agentId: string;
}

export interface StartSessionInput {
  readonly sessionId: string;
  readonly root: ResolvedRoot;
  readonly title?: string;
  readonly initialOptions?: Record<string, SessionOptionValue>;
}

export interface ResumeSessionInput {
  readonly sessionId: string;
  readonly nativeSessionId: string;
  readonly root: ResolvedRoot;
  /** Last recorded ACP v2 message/cursor ID for incremental `replayFrom`. */
  readonly replayFrom?: string;
  /** Known native event keys already stored in SQLite (used for ACP v1 deduplication). */
  readonly knownNativeEventKeys?: ReadonlySet<string>;
  /** The bridge started this session and recorded no work from the agent, so it may have no file. */
  readonly neverSaved: boolean;
}

export interface AdapterPromptInput {
  readonly runId: string;
  readonly messageId: string;
  readonly idempotencyKey: string;
  readonly text: string;
}

export interface AdapterPromptResult {
  readonly accepted: boolean;
  readonly runId: string;
  readonly disposition?: "started" | "queued" | "steered" | "handled";
}

/** The agent refused a message, for the reason it gives in its own words. */
export class AgentRejectedError extends Error {}

/** The agent could not be started or reached, so it never saw the message. */
export class AgentUnavailableError extends Error {}

export type AdapterEvent =
  | {
      type: "run.started";
      runId: string;
      trigger: RunTrigger;
      model?: string;
    }
  | {
      type: "run.finished";
      runId: string;
      status: "completed" | "stopped" | "failed";
      usage?: RunUsage;
      error?: string;
    }
  | {
      type: "text.delta";
      runId: string;
      messageId: string;
      delta: string;
    }
  | {
      type: "thinking.delta";
      runId: string;
      messageId: string;
      delta: string;
    }
  | {
      type: "message.created";
      messageId: string;
      runId?: string;
      role: "user" | "assistant" | "system";
      parts: MessagePart[];
      /** Deterministic key for deduplicating replayed history across restarts/resumes. */
      nativeEventKey?: string;
      /** ACP v2 native message/cursor ID for incremental `replayFrom`. */
      nativeCursorId?: string;
      /** True when emitted during session/load or session/resume replay. */
      replayed?: boolean;
    }
  | {
      type: "message.updated";
      messageId: string;
      status: "started" | "canceled";
    }
  | {
      type: "tool.started";
      runId?: string;
      toolCallId: string;
      name: string;
      label: string;
      argsPreview?: string;
      nativeEventKey?: string;
      replayed?: boolean;
    }
  | {
      type: "tool.progress";
      runId?: string;
      toolCallId: string;
      status: string;
      output?: string;
    }
  | {
      type: "tool.completed";
      runId?: string;
      toolCallId: string;
      status: ToolCompletedStatus;
      summary: string;
      durationMs?: number;
      nativeEventKey?: string;
      replayed?: boolean;
    }
  | {
      type: "artifact.diff";
      runId?: string;
      toolCallId?: string;
      messageId?: string;
      title: string;
      path?: string;
      diff: string;
      nativeEventKey?: string;
      replayed?: boolean;
    }
  | {
      type: "permission.requested";
      requestId: string;
      runId?: string;
      toolCallId?: string;
      toolName: string;
      rawInput: Record<string, unknown>;
      title: string;
      risk: ApprovalRisk;
      warnings: string[];
      options: ApprovalOption[];
      expiresAt?: string;
    }
  | {
      type: "question.requested";
      requestId: string;
      runId?: string;
      prompt: string;
      options: QuestionOption[];
      multiSelect?: boolean;
      allowFreeText: boolean;
    }
  | {
      type: "question.resolved";
      requestId: string;
      status: "answered" | "expired" | "withdrawn";
    }
  | {
      type: "plan.updated";
      plan: SessionPlan;
    }
  | {
      type: "plan.removed";
      planId?: string;
      runId?: string;
    }
  | {
      type: "options.updated";
      options: SessionOption[];
      changedBy?: "user" | "backend";
      reason?: string;
    }
  | {
      type: "commands.updated";
      commands: CommandInfo[];
    }
  | {
      type: "title.updated";
      title: string;
    }
  | {
      type: "compaction";
      summary: string;
      nativeEventKey?: string;
    }
  | {
      type: "subagent.started";
      runId?: string;
      subagentId: string;
      label: string;
      task?: string;
      nativeEventKey?: string;
    }
  | {
      type: "subagent.completed";
      runId?: string;
      subagentId: string;
      status: SubagentCompletedStatus;
      summary: string;
      nativeEventKey?: string;
    }
  | {
      type: "wait.updated";
      runId?: string;
      wait: RunWait | null;
    }
  | {
      type: "error.updated";
      error: SessionError | null;
    }
  | {
      type: "replay.complete";
      cursorId?: string;
    }
  | {
      type: "process.exited";
      code: number | null;
      signal: string | null;
      unexpected: boolean;
      stderrExcerpt?: string;
    };

export interface AdapterSession {
  readonly nativeSessionId: string;
  readonly protocolVersion?: number;
  readonly capabilities: SessionCapabilitiesOverride;
  readonly commands: CommandInfo[];
  readonly options: SessionOption[];
  readonly context?: SessionContextEntry[];
  /** When true, `prompt()` reports the final USP disposition (`started` | `queued` | `handled`). */
  readonly reportsPromptDisposition?: boolean;

  prompt(input: AdapterPromptInput): Promise<AdapterPromptResult>;
  steer?(input: AdapterPromptInput): Promise<AdapterPromptResult>;
  followUp?(input: AdapterPromptInput): Promise<AdapterPromptResult>;
  cancel(target?: { toolCallId?: string; messageId?: string }): Promise<void>;
  resolvePermission?(requestId: string, optionId: string): Promise<void>;
  resolveQuestion?(requestId: string, reply: QuestionReply): Promise<void>;
  setOption?(optionId: string, value: SessionOptionValue): Promise<SessionOption[]>;
  setTitle?(title: string): Promise<void>;
  close(): Promise<void>;

  events(): AsyncIterable<AdapterEvent>;
}

export interface AgentAdapter {
  readonly id: string;
  readonly label: string;
  readonly tier: AdapterTier;

  listSessions(root: ResolvedRoot): Promise<DiscoveredSession[]>;
  startSession(input: StartSessionInput): Promise<AdapterSession>;
  resumeSession(input: ResumeSessionInput): Promise<AdapterSession>;
}

export class AdapterRegistry {
  private readonly adapters = new Map<string, AgentAdapter>();

  register(adapter: AgentAdapter): void {
    if (this.adapters.has(adapter.id)) {
      throw new Error(`Adapter "${adapter.id}" is already registered`);
    }
    this.adapters.set(adapter.id, adapter);
  }

  get(id: string): AgentAdapter | null {
    return this.adapters.get(id) ?? null;
  }

  list(): AgentAdapter[] {
    return Array.from(this.adapters.values());
  }

  has(id: string): boolean {
    return this.adapters.has(id);
  }
}
