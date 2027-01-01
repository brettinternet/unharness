import type {
  ApprovalRequest,
  ApprovalResolvedPayload,
  ArtifactDraft,
  ArtifactKind,
  ArtifactMetadata,
  Attachment,
  BusyMode,
  CardArtifact,
  CommandInfo,
  DurableEventDataMap,
  DurableEventType,
  MessageDisposition,
  MessagePart,
  PlanEntry,
  PlanRemovedEvent,
  ProblemDetails,
  QuestionItem,
  QuestionOption,
  QuestionRequest,
  RetryWaitResponse,
  RunTraceResponse,
  RunTraceSpan,
  RunTrigger,
  RunUsage,
  RunWait,
  RunWaitKind,
  SendMessageRequest,
  SendMessageResponse,
  SessionError,
  SessionPlan,
  StopResponse,
} from "@unharness/protocol";
import {
  attachmentMimeToArtifactKind,
  CARD_ARTIFACT_MIME_TYPE,
  MAX_INLINE_PREVIEW_BYTES,
} from "@unharness/protocol";
import {
  type CreateApprovalInput,
  type DurableEventPayload,
  problemDetails,
  resolveQuestionAnswer,
  type SessionEventLog,
  type UspSessionHub,
} from "@unharness/protocol/server";
import { computeModelFallbackOptions } from "./session-options";
import type { ApprovalExecutionModel, ReferenceStore } from "./store";

const utf8Encoder = new TextEncoder();

export const REFERENCE_COMMANDS: readonly CommandInfo[] = [
  { name: "status", description: "Show reference server and session status" },
  { name: "new", description: "Start a fresh context", args_hint: "[handoff note]" },
  { name: "compact", description: "Compact earlier turns in this session" },
  { name: "help", description: "List available commands" },
] as const;

export interface ReferenceSimulatorOptions {
  hub: UspSessionHub;
  store: ReferenceStore;
  defaultBusyMode?: BusyMode;
  /** Delay between simulated streaming steps in ms (default: 20ms). */
  stepDelayMs?: number;
  /** Token delay for `fast-stream` runs (default: 10ms = 100 tokens/s). */
  fastStreamTokenDelayMs?: number;
  now?: () => number;
  /** Optional hook invoked whenever a live durable event is appended (skipped during rehydration). */
  onDurableEvent?: (
    session: SessionEventLog,
    eventType: DurableEventType,
    data: DurableEventDataMap[DurableEventType],
  ) => void;
}

interface QueuedFollowUp {
  messageId: string;
  text: string;
  attachmentsCount: number;
}

interface ActiveRunControl {
  runId: string;
  sessionId: string;
  stopped: boolean;
  steeredNotes: string[];
  activeSubagentId: string | null;
  subagentCanceled: boolean;
  activeToolCallId: string | null;
  toolCanceled: boolean;
  pausedApprovalId: string | null;
  resumePaused?: (approved: boolean, optionId?: string) => void;
  activeWait: RunWait | null;
  resumeWait?: (action: "retry" | "timer" | "stop") => void;
  timers: Set<ReturnType<typeof setTimeout>>;
}

export type SimulatorMessageResult =
  | { ok: true; status: 202; body: SendMessageResponse }
  | { ok: false; status: 400 | 404 | 409; problem: ProblemDetails };

function truncateUtf8(text: string, maxBytes: number): string {
  if (utf8Encoder.encode(text).byteLength <= maxBytes) {
    return text;
  }
  let end = Math.min(text.length, maxBytes);
  while (end > 0 && utf8Encoder.encode(text.slice(0, end)).byteLength > maxBytes) {
    end -= 1;
  }
  return text.slice(0, end);
}

/** The `grouped-question` reply: one member of each kind a group can hold. */
export function sampleQuestionGroup() {
  const members: QuestionItem[] = [
    {
      id: "target",
      header: "Target",
      prompt: "Where should this release go?",
      options: [
        { id: "staging", label: "Staging", description: "Internal users only." },
        { id: "prod", label: "Production", description: "Everyone." },
      ],
      allow_text: false,
    },
    {
      id: "checks",
      header: "Checks",
      prompt: "Which checks should run first?",
      options: [
        { id: "lint", label: "Lint" },
        { id: "tests", label: "Tests" },
        { id: "e2e", label: "End to end" },
      ],
      multi_select: true,
      allow_text: false,
    },
    {
      id: "timing",
      header: "Timing",
      prompt: "When?",
      options: [
        { id: "now", label: "Now" },
        { id: "later", label: "Tonight" },
      ],
      allow_text: true,
    },
    {
      id: "notes",
      header: "Notes",
      prompt: "Anything to watch?",
      options: [],
      allow_text: true,
    },
  ];
  return {
    prompt: "How should I ship this release?",
    options: [],
    allow_text: false,
    questions: members,
  };
}

/**
 * Deterministic USP simulation engine for the reference server.
 *
 * Drives streaming thinking/text deltas, tool calls, deep subagents, mid-run `steer` and
 * `follow_up` queuing, granular `stop` (run, subagent, tool, queued message cancel via
 * `message.updated`), commands (`handled` + system reply), context markers, questions,
 * lazy artifacts, unsolicited proactive events, and all three approval execution models.
 */
/**
 * Build a declarative `CardArtifact` fixture exercising every USP card block type
 * (header, fields, sortable table, list, callout, code, collapsible section, and safe actions).
 */
export function buildSampleCardArtifact(referencedArtifactId?: string): CardArtifact {
  const actions: Array<
    | { action: "send_message"; label: string; text: string; confirm?: boolean }
    | { action: "open_artifact"; label: string; artifact_id: string }
    | { action: "open_url"; label: string; url: string }
  > = [
    {
      action: "send_message",
      label: "Re-run checks",
      text: "Re-run homelab health checks and report any regressions.",
    },
    {
      action: "open_url",
      label: "Status docs",
      url: "https://status.example.test/homelab",
    },
  ];
  if (referencedArtifactId) {
    actions.splice(1, 0, {
      action: "open_artifact",
      label: "Inspect raw log",
      artifact_id: referencedArtifactId,
    });
  }

  return {
    version: 1,
    title: "Homelab Snapshot",
    subtitle: "Scheduled check · 09:00 UTC",
    badge: "Healthy",
    tone: "ok",
    blocks: [
      {
        type: "fields",
        items: [
          { label: "Host", value: "home-nas.example.test", mono: true, copyable: true },
          { label: "Uptime", value: "42d 6h" },
        ],
      },
      {
        type: "table",
        sortable: true,
        columns: [
          { key: "service", label: "Service" },
          { key: "status", label: "Status" },
          { key: "latency_ms", label: "Latency (ms)", align: "right" },
        ],
        rows: [
          {
            service: { text: "backup-sync", mono: true },
            status: { text: "ok", badge: "0 warnings", tone: "ok" },
            latency_ms: 18,
          },
          {
            service: { text: "media-index", mono: true },
            status: { text: "degraded", badge: "retry", tone: "warn" },
            latency_ms: 142,
          },
        ],
      },
      {
        type: "callout",
        tone: "warn",
        text: "media-index retried once during overnight compaction.",
      },
      {
        type: "section",
        title: "Diagnostics",
        default_open: false,
        blocks: [
          {
            type: "header",
            title: "Recent jobs",
            badge: "2 runs",
            tone: "neutral",
          },
          {
            type: "list",
            items: [
              {
                title: "zfs-scrub",
                subtitle: "Completed with 0 repaired bytes",
                badge: "ok",
                tone: "ok",
                mono: true,
              },
              {
                title: "cert-renew",
                subtitle: "Valid for 64 more days",
                badge: "ok",
                tone: "neutral",
                mono: true,
              },
            ],
          },
          {
            type: "code",
            label: "check-command",
            language: "bash",
            code: "systemctl --failed --no-pager",
          },
        ],
      },
      {
        type: "actions",
        items: actions,
      },
    ],
  };
}

export class ReferenceSimulator {
  private readonly hub: UspSessionHub;
  private readonly store: ReferenceStore;
  private readonly defaultBusyMode: BusyMode;
  private readonly stepDelayMs: number;
  private readonly fastStreamTokenDelayMs: number;
  private readonly now: () => number;
  private readonly onDurableEvent?: ReferenceSimulatorOptions["onDurableEvent"];

  private readonly activeRuns = new Map<string, ActiveRunControl>();
  private readonly queuedMessages = new Map<string, QueuedFollowUp[]>();
  private readonly pendingPostApprovalTimers = new Set<ReturnType<typeof setTimeout>>();
  private deferredPostApprovals: Array<() => void> | null = null;
  private idCounter = 0;
  private rehydrating = false;

  constructor(options: ReferenceSimulatorOptions) {
    this.hub = options.hub;
    this.store = options.store;
    this.defaultBusyMode = options.defaultBusyMode ?? "steer";
    this.stepDelayMs = options.stepDelayMs ?? 20;
    this.fastStreamTokenDelayMs = options.fastStreamTokenDelayMs ?? 10;
    this.now = options.now ?? Date.now;
    this.onDurableEvent = options.onDurableEvent;
  }

  setRehydrating(value: boolean): void {
    this.rehydrating = value;
  }

  isRehydrating(): boolean {
    return this.rehydrating;
  }

  private nextId(prefix: string): string {
    this.idCounter += 1;
    return `${prefix}_${String(this.idCounter).padStart(4, "0")}`;
  }

  private nowIso(): string {
    return new Date(this.now()).toISOString();
  }

  /** Append a durable event to both `SessionEventLog` and SQLite. */
  appendDurable<T extends DurableEventType>(
    session: SessionEventLog,
    eventType: T,
    payload: DurableEventPayload<T>,
    options: { ts?: string } = {},
  ): { event: T; data: DurableEventDataMap[T]; id: string } {
    const result = session.appendDurable(eventType, payload, options);
    if (!this.rehydrating) {
      this.store.appendEvent(
        session.id,
        result.data.seq,
        eventType,
        result.data.ts,
        result.data,
        session.getSummary().status,
      );
      this.onDurableEvent?.(session, eventType, result.data);
    }
    return result;
  }

  /** Create and persist a lazy artifact, enforcing the 4 KiB inline preview budget. */
  async createArtifact(
    session: SessionEventLog,
    input: {
      artifact_id?: string;
      message_id?: string;
      run_id?: string;
      kind: ArtifactKind;
      title: string;
      mime_type: string;
      body: string | Uint8Array;
      inline_preview?: string;
      draft?: ArtifactDraft;
      ts?: string;
    },
  ): Promise<ArtifactMetadata> {
    const bytes = typeof input.body === "string" ? utf8Encoder.encode(input.body) : input.body;
    const artifactId = input.artifact_id ?? this.nextId("art");
    const rawPreview =
      input.inline_preview ??
      (typeof input.body === "string"
        ? truncateUtf8(input.body, Math.min(512, MAX_INLINE_PREVIEW_BYTES))
        : undefined);

    const metadata: ArtifactMetadata = {
      artifact_id: artifactId,
      kind: input.kind,
      title: input.title,
      mime_type: input.mime_type,
      byte_size: bytes.byteLength,
    };
    if (input.message_id !== undefined) {
      metadata.message_id = input.message_id;
    }
    if (input.run_id !== undefined) {
      metadata.run_id = input.run_id;
    }
    if (rawPreview !== undefined) {
      metadata.inline_preview = truncateUtf8(rawPreview, MAX_INLINE_PREVIEW_BYTES);
    }
    if (input.draft !== undefined) {
      metadata.draft = { ...input.draft };
    }

    await this.store.saveArtifact(session.id, metadata, bytes);
    this.appendDurable(session, "artifact.created", metadata, { ts: input.ts });
    return metadata;
  }

  /** Create a content-bound approval with an explicit execution model and persist it in SQLite. */
  async requestApproval(
    input: CreateApprovalInput,
    executionModel: ApprovalExecutionModel = "direct_host",
    options: { ts?: string } = {},
  ): Promise<ApprovalRequest> {
    const session = this.hub.getSession(input.session_id);
    if (session === null) {
      throw new Error(`Unknown session "${input.session_id}"`);
    }

    // Create in ApprovalManager (its onRequested hook appends durable approval.requested).
    const request = await this.hub.approvals.createApproval(input);
    const expiresAtMs = Date.parse(request.expires_at);
    this.store.saveApproval({
      request,
      expires_at_ms: expiresAtMs,
      state: "pending",
      execution_model: executionModel,
      resolved_option_id: null,
      resolved_by: null,
      resolved_at: null,
    });

    // If a custom timestamp was requested (e.g. deterministic scenario seeding), note that
    // ApprovalManager uses the hub clock; callers seeding scenarios pass a deterministic clock.
    void options.ts;
    return request;
  }

  /** Request a question and persist it in SQLite. */
  requestQuestion(
    session: SessionEventLog,
    input: {
      question_id?: string;
      prompt: string;
      options: QuestionOption[];
      multi_select?: boolean;
      allow_text: boolean;
      questions?: QuestionItem[];
      expires_at?: string;
      run_id?: string;
      ts?: string;
    },
  ): QuestionRequest {
    const questionId = input.question_id ?? this.nextId("q");
    const request: QuestionRequest = {
      session_id: session.id,
      question_id: questionId,
      prompt: input.prompt,
      options: input.options.map((opt) => ({ ...opt })),
      allow_text: input.allow_text,
    };
    if (input.multi_select !== undefined) {
      request.multi_select = input.multi_select;
    }
    if (input.questions !== undefined) {
      request.questions = structuredClone(input.questions);
    }
    if (input.expires_at !== undefined) {
      request.expires_at = input.expires_at;
    }
    if (input.run_id !== undefined) {
      request.run_id = input.run_id;
    }

    this.store.saveQuestion({
      request,
      state: "open",
      answer_message_id: null,
      resolved_by: null,
      resolved_at: null,
    });
    this.appendDurable(session, "question.requested", request, { ts: input.ts });
    return request;
  }

  private async storeAttachmentsAsArtifacts(
    session: SessionEventLog,
    messageId: string,
    attachments: readonly Attachment[] | undefined,
  ): Promise<MessagePart[]> {
    if (!attachments || attachments.length === 0) {
      return [];
    }
    const artifactParts: MessagePart[] = [];
    for (const attachment of attachments) {
      const bytes = Uint8Array.from(Buffer.from(attachment.data, "base64"));
      const kind = attachmentMimeToArtifactKind(attachment.mime_type);
      const created = await this.createArtifact(session, {
        message_id: messageId,
        kind,
        title: attachment.name,
        mime_type: attachment.mime_type,
        body: bytes,
      });
      artifactParts.push({ type: "artifact", artifact_id: created.artifact_id });
    }
    return artifactParts;
  }

  /**
   * Handle `POST /usp/v1/sessions/:id/messages`.
   * Supports commands, question answers, idle starts, mid-run `steer`, and `follow_up` queuing.
   */
  async handleSendMessage(
    session: SessionEventLog,
    req: SendMessageRequest,
    deviceId: string,
  ): Promise<SimulatorMessageResult> {
    const text = req.text ?? "";

    // 1. Intercept listed slash commands regardless of run state (USP §4).
    const sessionCommands = session.getCommands() ?? REFERENCE_COMMANDS;
    const parsedCommand = this.matchCommand(text, sessionCommands);
    if (parsedCommand !== null && req.reply_to === undefined) {
      return this.handleCommand(
        session,
        req,
        parsedCommand.name,
        parsedCommand.args,
        sessionCommands,
      );
    }

    // 2. Question answer (bypasses busy mode checks per USP §4 & §6).
    if (req.reply_to !== undefined) {
      return await this.handleQuestionAnswer(session, req, deviceId);
    }

    // 3. Normal message: start immediately if idle, else steer or queue.
    const messageId = this.nextId("msg");
    const parts: MessagePart[] = [];
    if (text.length > 0) {
      parts.push({ type: "text", text });
    }
    const attachmentsCount = req.attachments?.length ?? 0;
    const attachmentParts = await this.storeAttachmentsAsArtifacts(
      session,
      messageId,
      req.attachments,
    );
    parts.push(...attachmentParts);

    const active = this.activeRuns.get(session.id);
    if (active === undefined) {
      this.appendDurable(session, "message.created", {
        message_id: messageId,
        role: "user",
        origin: "user",
        idempotency_key: req.idempotency_key,
        disposition: "started",
        parts,
      });
      this.startSimulatedRun(session, text, attachmentsCount, "user");
      return { ok: true, status: 202, body: { message_id: messageId, disposition: "started" } };
    }

    const sessionCaps = session.getCapabilities();
    const canSteer = sessionCaps?.steer !== false;
    const canFollowUp = sessionCaps?.follow_up !== false;
    const effectiveDefaultMode = sessionCaps?.default_busy_mode ?? this.defaultBusyMode;
    let mode = req.mode ?? effectiveDefaultMode;

    if (req.mode === undefined) {
      if (mode === "steer" && !canSteer && canFollowUp) {
        mode = "follow_up";
      } else if (mode === "follow_up" && !canFollowUp && canSteer) {
        mode = "steer";
      }
    }

    if ((mode === "steer" && !canSteer) || (mode === "follow_up" && !canFollowUp)) {
      return {
        ok: false,
        status: 409,
        problem: problemDetails(409, "run_active", {
          title: "Run Active",
          detail: `Session "${session.id}" does not support "${mode}" while a run is active`,
        }),
      };
    }

    if (mode === "steer") {
      this.appendDurable(session, "message.created", {
        message_id: messageId,
        role: "user",
        origin: "user",
        idempotency_key: req.idempotency_key,
        disposition: "steered",
        parts,
      });
      active.steeredNotes.push(text);
      return { ok: true, status: 202, body: { message_id: messageId, disposition: "steered" } };
    }

    // follow_up -> queue for execution after the active run completes
    this.appendDurable(session, "message.created", {
      message_id: messageId,
      role: "user",
      origin: "user",
      idempotency_key: req.idempotency_key,
      disposition: "queued",
      parts,
    });
    const queue = this.queuedMessages.get(session.id) ?? [];
    queue.push({ messageId, text, attachmentsCount });
    this.queuedMessages.set(session.id, queue);
    return { ok: true, status: 202, body: { message_id: messageId, disposition: "queued" } };
  }

  private matchCommand(
    text: string,
    commands: readonly CommandInfo[],
  ): { name: string; args: string } | null {
    const trimmed = text.trim();
    if (!trimmed.startsWith("/")) {
      return null;
    }
    const match = /^\/([a-zA-Z0-9_-]+)(?:\s+([\s\S]*))?$/.exec(trimmed);
    if (match?.[1] === undefined) {
      return null;
    }
    const name = match[1].toLowerCase();
    const isListed = commands.some((cmd) => cmd.name.toLowerCase() === name);
    if (!isListed) {
      return null;
    }
    return { name, args: (match[2] ?? "").trim() };
  }

  private handleCommand(
    session: SessionEventLog,
    req: SendMessageRequest,
    name: string,
    args: string,
    commands: readonly CommandInfo[],
  ): SimulatorMessageResult {
    const userMessageId = this.nextId("msg");
    this.appendDurable(session, "message.created", {
      message_id: userMessageId,
      role: "user",
      origin: "user",
      idempotency_key: req.idempotency_key,
      disposition: "handled",
      parts: [{ type: "text", text: req.text ?? `/${name}` }],
    });

    let replyText: string;
    if (name === "status") {
      const summary = session.getSummary();
      replyText = `Session "${summary.title}" (${summary.id}): status=${summary.status}, epoch=${summary.epoch}, last_seq=${summary.last_seq}, pending_approvals=${summary.pending_approvals}, open_questions=${summary.open_questions}.`;
    } else if (name === "new") {
      const markerLabel = args.length > 0 ? `Context reset: ${args}` : "Fresh context started";
      this.appendDurable(session, "marker.created", {
        marker_id: this.nextId("mrk"),
        kind: "context_reset",
        label: markerLabel,
      });
      replyText =
        args.length > 0
          ? `Started a fresh context with handoff: ${args}`
          : "Started a fresh context.";
    } else if (name === "compact") {
      this.appendDurable(session, "marker.created", {
        marker_id: this.nextId("mrk"),
        kind: "context_compacted",
        label: "Earlier turns compacted into summary",
      });
      replyText = "Compacted earlier turns in this session.";
    } else if (name === "help") {
      const list = commands
        .map((c) =>
          c.args_hint
            ? `/${c.name} ${c.args_hint} — ${c.description}`
            : `/${c.name} — ${c.description}`,
        )
        .join("\n");
      replyText = `Available commands:\n${list}`;
    } else {
      const matched = commands.find((c) => c.name.toLowerCase() === name);
      replyText =
        args.length > 0
          ? `Ran /${name} (${args}): ${matched?.description ?? "done"}.`
          : `Ran /${name}: ${matched?.description ?? "done"}.`;
    }

    this.appendDurable(session, "message.created", {
      message_id: this.nextId("msg"),
      role: "system",
      origin: "user",
      parts: [{ type: "text", text: replyText }],
    });

    return {
      ok: true,
      status: 202,
      body: { message_id: userMessageId, disposition: "handled" },
    };
  }

  private async handleQuestionAnswer(
    session: SessionEventLog,
    req: SendMessageRequest,
    deviceId: string,
  ): Promise<SimulatorMessageResult> {
    const questionId = req.reply_to;
    if (questionId === undefined) {
      return {
        ok: false,
        status: 400,
        problem: problemDetails(400, "invalid_request", {
          detail: "reply_to is required when answering a question",
        }),
      };
    }
    const stored = this.store.getQuestion(questionId);
    if (stored === null || stored.request.session_id !== session.id) {
      return {
        ok: false,
        status: 404,
        problem: problemDetails(404, "not_found", {
          detail: `Question "${questionId}" was not found in session "${session.id}"`,
        }),
      };
    }

    if (stored.state !== "open") {
      return {
        ok: false,
        status: 409,
        problem: problemDetails(409, "question_closed", {
          detail: `Question "${questionId}" is already ${stored.state}`,
        }),
      };
    }

    if (stored.request.expires_at !== undefined) {
      const expiresMs = Date.parse(stored.request.expires_at);
      if (Number.isFinite(expiresMs) && this.now() >= expiresMs) {
        stored.state = "expired";
        stored.resolved_at = this.nowIso();
        this.store.saveQuestion(stored);
        this.appendDurable(session, "question.resolved", {
          session_id: session.id,
          question_id: questionId,
          status: "expired",
        });
        return {
          ok: false,
          status: 409,
          problem: problemDetails(409, "question_closed", {
            detail: `Question "${questionId}" has expired`,
          }),
        };
      }
    }

    const answer = resolveQuestionAnswer(stored.request, req);
    if (!answer.ok) {
      return {
        ok: false,
        status: 400,
        problem: problemDetails(400, "invalid_request", { detail: answer.detail }),
      };
    }
    const answerText = answer.messageText;

    const messageId = this.nextId("msg");
    const disposition: MessageDisposition = this.activeRuns.has(session.id) ? "handled" : "started";

    stored.state = "answered";
    stored.answer_message_id = messageId;
    stored.resolved_by = deviceId;
    stored.resolved_at = this.nowIso();
    this.store.saveQuestion(stored);

    const answerParts: MessagePart[] = [];
    if (answerText.length > 0) {
      answerParts.push({ type: "text", text: answerText });
    }
    const attachmentParts = await this.storeAttachmentsAsArtifacts(
      session,
      messageId,
      req.attachments,
    );
    answerParts.push(...attachmentParts);

    this.appendDurable(session, "message.created", {
      message_id: messageId,
      role: "user",
      origin: "user",
      idempotency_key: req.idempotency_key,
      disposition,
      reply_to: questionId,
      ...(answer.optionIds.length > 0 ? { option_ids: answer.optionIds } : {}),
      ...(answer.answers !== undefined ? { answers: answer.answers } : {}),
      parts: answerParts,
    });

    this.appendDurable(session, "question.resolved", {
      session_id: session.id,
      question_id: questionId,
      status: "answered",
      answer_message_id: messageId,
      resolved_by: deviceId,
    });

    if (disposition === "started") {
      this.startQuestionFollowUpRun(session, questionId, answerText);
    }

    return { ok: true, status: 202, body: { message_id: messageId, disposition } };
  }

  /**
   * Handle `DELETE /usp/v1/sessions/:id/questions/:question_id`.
   * Withdraws an open question without answering or starting a turn (idempotent when already withdrawn).
   */
  dismissQuestion(
    session: SessionEventLog,
    questionId: string,
    deviceId: string,
  ): { ok: true } | { ok: false; status: number; problem: ProblemDetails } {
    const stored = this.store.getQuestion(questionId);
    if (stored === null || stored.request.session_id !== session.id) {
      return {
        ok: false,
        status: 404,
        problem: problemDetails(404, "not_found", {
          detail: `Question "${questionId}" was not found in session "${session.id}"`,
        }),
      };
    }

    if (stored.state === "withdrawn") {
      return { ok: true };
    }

    if (stored.state !== "open") {
      return {
        ok: false,
        status: 409,
        problem: problemDetails(409, "question_closed", {
          detail: `Question "${questionId}" is already ${stored.state}`,
        }),
      };
    }

    if (stored.request.expires_at !== undefined) {
      const expiresMs = Date.parse(stored.request.expires_at);
      if (Number.isFinite(expiresMs) && this.now() >= expiresMs) {
        stored.state = "expired";
        stored.resolved_at = this.nowIso();
        this.store.saveQuestion(stored);
        this.appendDurable(session, "question.resolved", {
          session_id: session.id,
          question_id: questionId,
          status: "expired",
        });
        return {
          ok: false,
          status: 409,
          problem: problemDetails(409, "question_closed", {
            detail: `Question "${questionId}" has expired`,
          }),
        };
      }
    }

    stored.state = "withdrawn";
    stored.resolved_by = deviceId;
    stored.resolved_at = this.nowIso();
    this.store.saveQuestion(stored);
    this.appendDurable(session, "question.resolved", {
      session_id: session.id,
      question_id: questionId,
      status: "withdrawn",
      resolved_by: deviceId,
    });
    return { ok: true };
  }

  /**
   * Handle `POST /usp/v1/sessions/:id/retry`.
   * Triggers an immediate retry when the active run is in a retryable provider wait (`retry_now: true`).
   */
  handleRetryWait(session: SessionEventLog, runId?: string): RetryWaitResponse {
    const active = this.activeRuns.get(session.id);
    if (
      active === undefined ||
      active.stopped ||
      active.activeWait === null ||
      active.activeWait.retry_now !== true
    ) {
      return { retried: false };
    }
    if (runId !== undefined && runId !== active.runId) {
      return { retried: false };
    }
    const resume = active.resumeWait;
    active.resumeWait = undefined;
    if (resume === undefined) {
      return { retried: false };
    }
    resume("retry");
    return { retried: true };
  }

  /** Emit one completed scheduled run per usage record (usage summary test/conformance hook). */
  emitUsageRuns(session: SessionEventLog, usages: readonly RunUsage[]): void {
    for (const usage of usages) {
      const runId = this.nextId("run");
      this.appendDurable(session, "run.started", {
        run_id: runId,
        trigger: "schedule",
        model: usage.model_id,
      });
      this.appendDurable(session, "run.finished", { run_id: runId, status: "completed", usage });
    }
  }

  /** Set or clear an actionable session/agent-health error on a session (non-durable). */
  setSessionError(session: SessionEventLog, error: SessionError | null): void {
    session.setSessionError(error);
  }

  /** Replace the current active plan on a session (non-durable `plan.updated`). */
  setPlan(session: SessionEventLog, plan: SessionPlan): SessionPlan {
    return session.setPlan(plan);
  }

  /** Clear the current active plan on a session (non-durable `plan.removed`). */
  removePlan(session: SessionEventLog, filter?: PlanRemovedEvent): boolean {
    return session.removePlan(filter);
  }

  /**
   * Programmatically start a run that emits a run-scoped plan and completes without sending
   * `plan.removed`, verifying automatic clear on `run.finished` (used by conformance/tests).
   */
  startPlanAutoClearRun(session: SessionEventLog): string {
    const runId = this.nextId("run");
    const control = this.createRunControl(session.id, runId);
    this.activeRuns.set(session.id, control);

    this.appendDurable(session, "run.started", {
      run_id: runId,
      trigger: "user",
      model: "reference-sim-v0",
    });

    const planId = this.nextId("plan");
    session.setPlan({
      plan_id: planId,
      run_id: runId,
      title: "Run-scoped plan",
      entries: [
        { id: "step_1", content: "Prepare workspace", status: "in_progress" },
        { id: "step_2", content: "Finish run", status: "pending" },
      ],
      updated_at: new Date(this.now()).toISOString(),
    });

    void (async () => {
      await this.sleepForRun(control, Math.max(this.stepDelayMs, 20));
      if (control.stopped) {
        return;
      }
      session.setPlan({
        plan_id: planId,
        run_id: runId,
        title: "Run-scoped plan",
        entries: [
          { id: "step_1", content: "Prepare workspace", status: "completed" },
          { id: "step_2", content: "Finish run", status: "completed" },
        ],
        updated_at: new Date(this.now()).toISOString(),
      });
      await this.sleepForRun(control, Math.max(this.stepDelayMs, 20));
      if (control.stopped) {
        return;
      }
      this.activeRuns.delete(session.id);
      this.appendDurable(session, "run.finished", {
        run_id: runId,
        status: "completed",
      });
      this.drainNextQueuedMessage(session);
    })();

    return runId;
  }

  /**
   * Programmatically start a run that enters a deterministic provider wait state
   * (used by conformance and integration tests).
   */
  startWaitRun(
    session: SessionEventLog,
    kind: RunWaitKind,
    options: { durationMs?: number; retryNow?: boolean } = {},
  ): string {
    const runId = this.nextId("run");
    const control = this.createRunControl(session.id, runId);
    this.activeRuns.set(session.id, control);

    this.appendDurable(session, "run.started", {
      run_id: runId,
      trigger: "user",
      model: "reference-sim-v0",
    });

    const durationMs = options.durationMs ?? (kind === "quota_reset" ? 2 * 60 * 60_000 : 60_000);
    const wait = this.buildWaitMetadata(kind, durationMs, options.retryNow);
    void this.executeWaitRun(session, control, wait, durationMs);
    return runId;
  }

  /**
   * Handle `POST /usp/v1/sessions/:id/stop`.
   * Supports stopping the active run, a running subagent, a running tool, or a queued message.
   */
  async handleStop(session: SessionEventLog, targetId?: string): Promise<StopResponse> {
    // 1. Queued message cancel -> durable `message.updated` (`status: "canceled"`)
    if (targetId !== undefined) {
      const queue = this.queuedMessages.get(session.id);
      if (queue !== undefined) {
        const idx = queue.findIndex((item) => item.messageId === targetId);
        if (idx !== -1) {
          queue.splice(idx, 1);
          this.appendDurable(session, "message.updated", {
            message_id: targetId,
            status: "canceled",
          });
          return { stopped: true, target_id: targetId };
        }
      }
    }

    const active = this.activeRuns.get(session.id);
    if (active === undefined) {
      return targetId !== undefined ? { stopped: false, target_id: targetId } : { stopped: false };
    }

    // 2. Targeted subagent stop
    if (targetId !== undefined && active.activeSubagentId === targetId) {
      active.subagentCanceled = true;
      active.activeSubagentId = null;
      this.appendDurable(session, "subagent.completed", {
        run_id: active.runId,
        subagent_id: targetId,
        status: "canceled",
        summary: "Subagent canceled by user",
      });
      return { stopped: true, target_id: targetId };
    }

    // 3. Targeted tool stop
    if (targetId !== undefined && active.activeToolCallId === targetId) {
      active.toolCanceled = true;
      active.activeToolCallId = null;
      this.appendDurable(session, "tool.completed", {
        tool_call_id: targetId,
        run_id: active.runId,
        status: "canceled",
        summary: "Tool call canceled by user",
      });
      return { stopped: true, target_id: targetId };
    }

    // 4. Unknown target_id that does not match active run
    if (targetId !== undefined && targetId !== active.runId) {
      return { stopped: false, target_id: targetId };
    }

    // 5. Stop the active run
    await this.stopActiveRun(session, active);
    return targetId !== undefined ? { stopped: true, target_id: targetId } : { stopped: true };
  }

  private async stopActiveRun(session: SessionEventLog, active: ActiveRunControl): Promise<void> {
    if (active.stopped) {
      return;
    }
    active.stopped = true;
    for (const timer of active.timers) {
      clearTimeout(timer);
    }
    active.timers.clear();

    if (active.activeToolCallId !== null) {
      const toolId = active.activeToolCallId;
      active.activeToolCallId = null;
      this.appendDurable(session, "tool.completed", {
        tool_call_id: toolId,
        run_id: active.runId,
        status: "canceled",
        summary: "Tool call canceled when run stopped",
      });
    }

    if (active.activeSubagentId !== null) {
      const subId = active.activeSubagentId;
      active.activeSubagentId = null;
      this.appendDurable(session, "subagent.completed", {
        run_id: active.runId,
        subagent_id: subId,
        status: "canceled",
        summary: "Subagent canceled when run stopped",
      });
    }

    if (active.pausedApprovalId !== null) {
      const apprId = active.pausedApprovalId;
      active.pausedApprovalId = null;
      await this.hub.approvals.withdrawApproval(apprId);
    }

    if (active.activeWait !== null) {
      active.activeWait = null;
      const resume = active.resumeWait;
      active.resumeWait = undefined;
      session.setRunWait(active.runId, null);
      resume?.("stop");
    }

    this.activeRuns.delete(session.id);
    this.appendDurable(session, "run.finished", {
      run_id: active.runId,
      status: "stopped",
    });
    this.drainNextQueuedMessage(session);
  }

  /**
   * Archive cleanup per USP §4.1: cancel queued follow-ups, stop any active run,
   * and withdraw all pending approvals and open questions for the session.
   */
  async archiveSession(session: SessionEventLog): Promise<void> {
    const queue = this.queuedMessages.get(session.id);
    if (queue !== undefined) {
      this.queuedMessages.delete(session.id);
      for (const item of queue) {
        this.appendDurable(session, "message.updated", {
          message_id: item.messageId,
          status: "canceled",
        });
      }
    }

    const active = this.activeRuns.get(session.id);
    if (active !== undefined) {
      await this.stopActiveRun(session, active);
    }

    for (const approval of session.getPendingApprovals()) {
      await this.hub.approvals.withdrawApproval(approval.approval_id);
    }

    for (const question of session.getOpenQuestions()) {
      const stored = this.store.getQuestion(question.question_id);
      if (stored !== null && stored.state === "open") {
        stored.state = "withdrawn";
        stored.resolved_at = this.nowIso();
        this.store.saveQuestion(stored);
      }
      this.appendDurable(session, "question.resolved", {
        session_id: session.id,
        question_id: question.question_id,
        status: "withdrawn",
      });
    }
  }

  /**
   * Called by `ApprovalManager.onResolved` after atomic state transition and `approval.resolved`
   * broadcast. Updates SQLite and dispatches asynchronous post-approval execution.
   */
  onApprovalResolved(resolvedEvent: ApprovalResolvedPayload, approval: ApprovalRequest): void {
    const stored = this.store.getApproval(approval.approval_id);
    const executionModel: ApprovalExecutionModel = stored?.execution_model ?? "direct_host";
    this.store.saveApproval({
      request: approval,
      expires_at_ms: Date.parse(approval.expires_at),
      state: resolvedEvent.status,
      execution_model: executionModel,
      resolved_option_id: resolvedEvent.option_id ?? null,
      resolved_by: resolvedEvent.resolved_by ?? null,
      resolved_at: resolvedEvent.resolved_at,
    });

    if (resolvedEvent.status !== "resolved") {
      return;
    }

    const chosenOption = approval.options.find((opt) => opt.id === resolvedEvent.option_id);
    const approved = chosenOption?.kind === "allow_once" || chosenOption?.kind === "allow_always";

    if (executionModel === "single_use_grant" && approved) {
      this.store.recordSingleUseGrant({
        approval_id: approval.approval_id,
        session_id: approval.session_id,
        tool_name: approval.tool_name,
        action_hash: approval.action_hash,
      });
    }

    // Run post-approval execution asynchronously so POST /approvals/resolve returns 200 promptly.
    const schedule = () => {
      const timer = setTimeout(
        () => {
          this.pendingPostApprovalTimers.delete(timer);
          void this.executePostApproval(
            approval,
            executionModel,
            approved,
            resolvedEvent.option_id,
          );
        },
        Math.min(this.stepDelayMs, 10),
      );
      this.pendingPostApprovalTimers.add(timer);
    };
    if (this.deferredPostApprovals !== null) {
      this.deferredPostApprovals.push(schedule);
    } else {
      schedule();
    }
  }

  /**
   * Run `seed` without putting post-approval execution on a real timer, so seeded state does not
   * depend on how long seeding or a later capture takes. Returns a function that schedules it.
   */
  async deferPostApprovals(seed: () => Promise<void>): Promise<() => void> {
    const deferred: Array<() => void> = [];
    this.deferredPostApprovals = deferred;
    try {
      await seed();
    } finally {
      this.deferredPostApprovals = null;
    }
    return () => {
      for (const schedule of deferred.splice(0)) {
        schedule();
      }
    };
  }

  private async executePostApproval(
    approval: ApprovalRequest,
    executionModel: ApprovalExecutionModel,
    approved: boolean,
    optionId?: string,
  ): Promise<void> {
    const session = this.hub.getSession(approval.session_id);
    if (session === null) {
      return;
    }

    if (executionModel === "direct_host") {
      // Model 1: Direct host execution with `approval_id` and NO `run_id`.
      const toolCallId = this.nextId("tool");
      if (approved) {
        this.appendDurable(session, "tool.started", {
          tool_call_id: toolCallId,
          name: approval.tool_name,
          label: approval.title,
          args_preview: JSON.stringify(approval.args).slice(0, 120),
          approval_id: approval.approval_id,
        });
        session.emitToolProgress({
          tool_call_id: toolCallId,
          text: `Executing ${approval.tool_name} directly on host...`,
        });
        await this.sleep(this.stepDelayMs);
        this.appendDurable(session, "tool.completed", {
          tool_call_id: toolCallId,
          status: "ok",
          summary: `Direct host execution of ${approval.tool_name} succeeded`,
          approval_id: approval.approval_id,
        });
        this.appendDurable(session, "message.created", {
          message_id: this.nextId("msg"),
          role: "assistant",
          origin: "proactive",
          parts: [
            {
              type: "text",
              text: `Executed **${approval.tool_name}** directly on host (approval \`${approval.approval_id}\`).`,
            },
          ],
        });
      } else {
        this.appendDurable(session, "tool.completed", {
          tool_call_id: toolCallId,
          status: "denied",
          summary: `Direct host execution of ${approval.tool_name} denied (${optionId ?? "rejected"})`,
          approval_id: approval.approval_id,
        });
      }
      return;
    }

    if (executionModel === "single_use_grant") {
      // Model 2: Single-use grant consumed by an exact retry run.
      const runId = this.nextId("run");
      this.appendDurable(session, "run.started", {
        run_id: runId,
        trigger: "event",
        model: "reference-sim-v0",
      });
      const toolCallId = this.nextId("tool");
      if (approved) {
        const grant = this.store.consumeSingleUseGrant(
          approval.approval_id,
          approval.action_hash,
          this.nowIso(),
        );
        if (grant === null) {
          this.appendDurable(session, "tool.completed", {
            tool_call_id: toolCallId,
            run_id: runId,
            approval_id: approval.approval_id,
            status: "denied",
            summary: "Single-use grant missing or already consumed",
          });
        } else {
          this.appendDurable(session, "tool.started", {
            tool_call_id: toolCallId,
            run_id: runId,
            approval_id: approval.approval_id,
            name: approval.tool_name,
            label: `Retry ${approval.tool_name} with single-use grant`,
            args_preview: JSON.stringify(approval.args).slice(0, 120),
          });
          session.emitToolProgress({
            run_id: runId,
            tool_call_id: toolCallId,
            text: `Consumed single-use grant for ${approval.action_hash.slice(0, 19)}...`,
          });
          await this.sleep(this.stepDelayMs);
          this.appendDurable(session, "tool.completed", {
            tool_call_id: toolCallId,
            run_id: runId,
            approval_id: approval.approval_id,
            status: "ok",
            summary: `Single-use grant consumed and ${approval.tool_name} completed`,
          });
          this.appendDurable(session, "message.created", {
            message_id: this.nextId("msg"),
            role: "assistant",
            origin: "proactive",
            parts: [
              {
                type: "text",
                text: `Consumed single-use grant for \`${approval.approval_id}\` and completed **${approval.tool_name}** in retry run \`${runId}\`.`,
              },
            ],
          });
        }
      } else {
        this.appendDurable(session, "tool.completed", {
          tool_call_id: toolCallId,
          run_id: runId,
          approval_id: approval.approval_id,
          status: "denied",
          summary: `Retry run skipped: approval ${approval.approval_id} denied`,
        });
        this.appendDurable(session, "message.created", {
          message_id: this.nextId("msg"),
          role: "assistant",
          origin: "proactive",
          parts: [
            {
              type: "text",
              text: `Approval \`${approval.approval_id}\` was denied; no grant was issued.`,
            },
          ],
        });
      }
      this.appendDurable(session, "run.finished", {
        run_id: runId,
        status: "completed",
      });
      return;
    }

    // Model 3: Resume a paused run.
    const active = this.activeRuns.get(session.id);
    if (
      active !== undefined &&
      active.pausedApprovalId === approval.approval_id &&
      active.resumePaused !== undefined
    ) {
      const resume = active.resumePaused;
      active.pausedApprovalId = null;
      active.resumePaused = undefined;
      resume(approved, optionId);
      return;
    }

    // Also support resuming a pre-seeded paused run (e.g. `approval-race` scenario).
    const pausedRunId = approval.run_id ?? this.nextId("run");
    const toolCallId = this.nextId("tool");
    const msgId = this.nextId("msg");

    if (approved) {
      this.appendDurable(session, "tool.started", {
        tool_call_id: toolCallId,
        run_id: pausedRunId,
        approval_id: approval.approval_id,
        name: approval.tool_name,
        label: `Resumed ${approval.tool_name}`,
        args_preview: JSON.stringify(approval.args).slice(0, 120),
      });
      session.emitToolProgress({
        run_id: pausedRunId,
        tool_call_id: toolCallId,
        text: `Resuming paused run ${pausedRunId}...`,
      });
      await this.sleep(this.stepDelayMs);
      this.appendDurable(session, "tool.completed", {
        tool_call_id: toolCallId,
        run_id: pausedRunId,
        approval_id: approval.approval_id,
        status: "ok",
        summary: `Paused run ${pausedRunId} resumed and completed ${approval.tool_name}`,
      });
      const finalText = `Resumed paused run \`${pausedRunId}\` and finished **${approval.tool_name}**.`;
      session.emitTextDelta({ run_id: pausedRunId, message_id: msgId, delta: finalText });
      this.appendDurable(session, "message.created", {
        message_id: msgId,
        role: "assistant",
        origin: "user",
        parts: [{ type: "text", text: finalText }],
      });
    } else {
      this.appendDurable(session, "tool.completed", {
        tool_call_id: toolCallId,
        run_id: pausedRunId,
        approval_id: approval.approval_id,
        status: "denied",
        summary: `Paused run ${pausedRunId} did not execute ${approval.tool_name} (denied)`,
      });
      this.appendDurable(session, "message.created", {
        message_id: msgId,
        role: "assistant",
        origin: "user",
        parts: [
          {
            type: "text",
            text: `Paused run \`${pausedRunId}\` acknowledged denial of **${approval.tool_name}**.`,
          },
        ],
      });
    }

    this.appendDurable(session, "run.finished", {
      run_id: pausedRunId,
      status: "completed",
    });
  }

  /** Emit an unsolicited server-originated proactive run on a session. */
  async emitProactiveEvent(
    session: SessionEventLog,
    input: {
      trigger?: RunTrigger;
      origin?: "schedule" | "proactive";
      text: string;
      thinking?: string;
      runId?: string;
      messageId?: string;
      ts?: string;
    },
  ): Promise<void> {
    const runId = input.runId ?? this.nextId("run");
    const msgId = input.messageId ?? this.nextId("msg");
    this.appendDurable(
      session,
      "run.started",
      {
        run_id: runId,
        trigger: input.trigger ?? "schedule",
        model: "reference-sim-v0",
      },
      { ts: input.ts },
    );
    if (input.thinking !== undefined) {
      session.emitThinkingDelta({ run_id: runId, message_id: msgId, delta: input.thinking });
    }
    session.emitTextDelta({ run_id: runId, message_id: msgId, delta: input.text });
    const parts: MessagePart[] = [];
    if (input.thinking !== undefined) {
      parts.push({ type: "thinking", text: input.thinking });
    }
    parts.push({ type: "text", text: input.text });
    this.appendDurable(
      session,
      "message.created",
      {
        message_id: msgId,
        role: "assistant",
        origin: input.origin ?? "proactive",
        parts,
      },
      { ts: input.ts },
    );
    this.appendDurable(
      session,
      "run.finished",
      {
        run_id: runId,
        status: "completed",
      },
      { ts: input.ts },
    );
  }

  /** Stream a fast-stream run at the configured token cadence (default 100 tokens/s). */
  startFastStreamRun(session: SessionEventLog, prompt: string, tokenCount = 40): string {
    const runId = this.nextId("run");
    const control = this.createRunControl(session.id, runId);
    this.activeRuns.set(session.id, control);

    this.appendDurable(session, "run.started", {
      run_id: runId,
      trigger: "user",
      model: "reference-fast-v0",
    });

    void this.runFastStreamBody(session, control, prompt, tokenCount);
    return runId;
  }

  private async runFastStreamBody(
    session: SessionEventLog,
    control: ActiveRunControl,
    prompt: string,
    tokenCount: number,
  ): Promise<void> {
    const msgId = this.nextId("msg");
    const thinking = "Planning fast-stream response tokens.";
    session.emitThinkingDelta({ run_id: control.runId, message_id: msgId, delta: thinking });

    const words = [
      "Deterministic",
      "streaming",
      "token",
      "output",
      "for",
      "60fps",
      "client",
      "rendering",
      "and",
      "frame",
      "budget",
      "verification.",
    ];
    let fullText = `### Fast Stream Response\n\nPrompt: ${prompt}\n\n`;
    session.emitTextDelta({ run_id: control.runId, message_id: msgId, delta: fullText });

    for (let i = 0; i < tokenCount; i += 1) {
      if (control.stopped) {
        return;
      }
      await this.sleepForRun(control, this.fastStreamTokenDelayMs);
      if (control.stopped) {
        return;
      }
      const token = `${words[i % words.length]} `;
      fullText += token;
      session.emitTextDelta({ run_id: control.runId, message_id: msgId, delta: token });
    }

    if (control.steeredNotes.length > 0) {
      const steerText = `\n\nApplied steer: ${control.steeredNotes.join(" | ")}`;
      fullText += steerText;
      session.emitTextDelta({ run_id: control.runId, message_id: msgId, delta: steerText });
    }

    if (control.stopped) {
      return;
    }

    this.appendDurable(session, "message.created", {
      message_id: msgId,
      role: "assistant",
      origin: "user",
      parts: [
        { type: "thinking", text: thinking },
        { type: "text", text: fullText.trimEnd() },
      ],
    });
    const usage: RunUsage = {
      input_tokens: 48,
      output_tokens: tokenCount + 12,
      cache_read_tokens: 16,
      cost_usd: 0.0012,
      duration_ms: Math.max(1, tokenCount * this.fastStreamTokenDelayMs),
      model_id: "reference-fast-v0",
      thinking_level: "medium",
      tool_calls_count: 0,
      budget_remaining_usd: 4.9988,
    };
    this.recordRunTrace(session.id, control.runId, "reference-fast-v0", usage, "ok");
    this.activeRuns.delete(session.id);
    this.appendDurable(session, "run.finished", {
      run_id: control.runId,
      status: "completed",
      usage,
    });
    this.drainNextQueuedMessage(session);
  }

  private startQuestionFollowUpRun(
    session: SessionEventLog,
    questionId: string,
    answerText: string,
  ): void {
    const runId = this.nextId("run");
    const control = this.createRunControl(session.id, runId);
    this.activeRuns.set(session.id, control);

    this.appendDurable(session, "run.started", {
      run_id: runId,
      trigger: "user",
      model: "reference-sim-v0",
    });

    void (async () => {
      await this.sleepForRun(control, this.stepDelayMs);
      if (control.stopped) {
        return;
      }
      const msgId = this.nextId("msg");
      const reply = `Got it — proceeding with "${answerText}" for question \`${questionId}\`.`;
      session.emitTextDelta({ run_id: runId, message_id: msgId, delta: reply });
      this.appendDurable(session, "message.created", {
        message_id: msgId,
        role: "assistant",
        origin: "user",
        parts: [{ type: "text", text: reply }],
      });
      this.activeRuns.delete(session.id);
      this.appendDurable(session, "run.finished", {
        run_id: runId,
        status: "completed",
      });
      this.drainNextQueuedMessage(session);
    })();
  }

  private startSimulatedRun(
    session: SessionEventLog,
    prompt: string,
    attachmentsCount: number,
    trigger: RunTrigger,
  ): void {
    const lower = prompt.toLowerCase();
    if (lower.includes("fast-stream")) {
      this.startFastStreamRun(session, prompt, 30);
      return;
    }

    const runId = this.nextId("run");
    const control = this.createRunControl(session.id, runId);
    this.activeRuns.set(session.id, control);

    this.appendDurable(session, "run.started", {
      run_id: runId,
      trigger,
      model: "reference-sim-v0",
    });

    void this.executeSimulatedRun(session, control, prompt, attachmentsCount);
  }

  private async executeSimulatedRun(
    session: SessionEventLog,
    control: ActiveRunControl,
    prompt: string,
    attachmentsCount: number,
  ): Promise<void> {
    const lower = prompt.toLowerCase();
    const isSlow = lower.includes("slow") || lower.includes("deep") || lower.includes("subagent");
    const stepMs = isSlow ? Math.max(this.stepDelayMs * 3, 40) : this.stepDelayMs;

    if (
      lower.includes("wait-rate-limit") ||
      lower.includes("wait-quota-reset") ||
      lower.includes("wait-retry-backoff")
    ) {
      const kind: RunWaitKind = lower.includes("wait-quota-reset")
        ? "quota_reset"
        : lower.includes("wait-retry-backoff")
          ? "retry_backoff"
          : "rate_limit";
      const durationMs =
        kind === "quota_reset" ? 2 * 60 * 60_000 : kind === "retry_backoff" ? 15_000 : 60_000;
      const wait = this.buildWaitMetadata(kind, durationMs);
      await this.executeWaitRun(session, control, wait, durationMs);
      return;
    }

    const introMsgId = this.nextId("msg");
    const emitPlanLifecycle =
      lower.includes("plan-demo") ||
      lower.includes("plan-lifecycle") ||
      lower.includes("plan-auto-clear") ||
      session.getCapabilities()?.plans === true;
    const keepPlanUntilFinish = lower.includes("plan-auto-clear");
    const planId = emitPlanLifecycle ? this.nextId("plan") : null;
    const updateRunPlan = (entries: PlanEntry[], title = "Implementation plan"): void => {
      if (planId === null || control.stopped) return;
      session.setPlan({
        plan_id: planId,
        run_id: control.runId,
        title,
        entries,
        updated_at: new Date(this.now()).toISOString(),
      });
    };

    if (emitPlanLifecycle) {
      // 1. Create plan
      updateRunPlan([
        { id: "s1", content: "Inspect session context", status: "in_progress" },
        { id: "s2", content: "Draft implementation changes", status: "pending" },
        { id: "s3", content: "Run targeted checks", status: "pending" },
        { id: "s4", content: "Verify snapshot recovery", status: "pending" },
        { id: "s5", content: "Summarize result", status: "pending" },
      ]);
    }

    const thinking = `Analyzing request: "${prompt.slice(0, 80)}"`;
    session.emitThinkingDelta({ run_id: control.runId, message_id: introMsgId, delta: thinking });
    await this.sleepForRun(control, stepMs);
    if (control.stopped) {
      return;
    }

    if (lower.includes("fallback")) {
      const currentOptions = session.getSessionOptions();
      if (currentOptions !== undefined) {
        const fallback = computeModelFallbackOptions(currentOptions);
        if (fallback !== null) {
          session.setSessionOptions(fallback.options, {
            changed_by: "backend",
            reason: fallback.reason,
          });
          this.store.updateSessionOptions(session.id, fallback.values);
        }
      }
      await this.sleepForRun(control, stepMs);
      if (control.stopped) {
        return;
      }
    }

    // Handle paused-run approval model when requested via prompt keyword
    if (lower.includes("approve-resume")) {
      const approval = await this.requestApproval(
        {
          session_id: session.id,
          tool_name: "deploy_release",
          args: { environment: "staging", version: "2026.12.14", prompt },
          title: "Deploy release 2026.12.14 to staging",
          risk: "high",
          host_badge: "prod",
          warnings: ["DESTRUCTIVE ACTION"],
          expires_at: new Date(this.now() + 15 * 60_000).toISOString(),
          options: [
            { id: "allow", label: "Deploy", kind: "allow_once" },
            { id: "deny", label: "Cancel", kind: "reject_once" },
          ],
          run_id: control.runId,
        },
        "resume_paused_run",
      );

      control.pausedApprovalId = approval.approval_id;
      const decision = await new Promise<{ approved: boolean; optionId?: string }>((resolve) => {
        control.resumePaused = (approved, optionId) => resolve({ approved, optionId });
      });
      if (control.stopped) {
        return;
      }

      const toolCallId = this.nextId("tool");
      if (decision.approved) {
        this.appendDurable(session, "tool.started", {
          tool_call_id: toolCallId,
          run_id: control.runId,
          approval_id: approval.approval_id,
          name: approval.tool_name,
          label: approval.title,
          args_preview: JSON.stringify(approval.args).slice(0, 120),
        });
        session.emitToolProgress({
          run_id: control.runId,
          tool_call_id: toolCallId,
          text: "Deploying release 2026.12.14...",
        });
        await this.sleepForRun(control, stepMs);
        if (control.stopped) {
          return;
        }
        this.appendDurable(session, "tool.completed", {
          tool_call_id: toolCallId,
          run_id: control.runId,
          approval_id: approval.approval_id,
          status: "ok",
          summary: "Release 2026.12.14 deployed to staging",
        });
      } else {
        this.appendDurable(session, "tool.completed", {
          tool_call_id: toolCallId,
          run_id: control.runId,
          approval_id: approval.approval_id,
          status: "denied",
          summary: `Deployment denied (${decision.optionId ?? "rejected"})`,
        });
      }

      const finalText = decision.approved
        ? `Paused run \`${control.runId}\` resumed and completed deployment.`
        : `Paused run \`${control.runId}\` canceled deployment after denial.`;
      session.emitTextDelta({ run_id: control.runId, message_id: introMsgId, delta: finalText });
      this.appendDurable(session, "message.created", {
        message_id: introMsgId,
        role: "assistant",
        origin: "user",
        parts: [
          { type: "thinking", text: thinking },
          { type: "text", text: finalText },
        ],
      });
      this.activeRuns.delete(session.id);
      this.appendDurable(session, "run.finished", {
        run_id: control.runId,
        status: "completed",
      });
      this.drainNextQueuedMessage(session);
      return;
    }

    // Stream initial assistant message before tools (per USP §3 timeline order)
    const introChunks = ["Working on ", `"${prompt.slice(0, 48)}"`, "."];
    for (const chunk of introChunks) {
      session.emitTextDelta({ run_id: control.runId, message_id: introMsgId, delta: chunk });
      await this.sleepForRun(control, stepMs);
      if (control.stopped) {
        return;
      }
    }
    this.appendDurable(session, "message.created", {
      message_id: introMsgId,
      role: "assistant",
      origin: "user",
      parts: [
        { type: "thinking", text: thinking },
        { type: "text", text: introChunks.join("") },
      ],
    });

    if (emitPlanLifecycle) {
      // 2. Update as first entry completes
      updateRunPlan([
        { id: "s1", content: "Inspect session context", status: "completed" },
        { id: "s2", content: "Draft implementation changes", status: "in_progress" },
        { id: "s3", content: "Run targeted checks", status: "pending" },
        { id: "s4", content: "Verify snapshot recovery", status: "pending" },
        { id: "s5", content: "Summarize result", status: "pending" },
      ]);
    }

    // Optional deep subagent branch
    if (lower.includes("deep") || lower.includes("subagent")) {
      const subagentId = this.nextId("sub");
      control.activeSubagentId = subagentId;
      control.subagentCanceled = false;
      this.appendDurable(session, "subagent.started", {
        run_id: control.runId,
        subagent_id: subagentId,
        label: "Deep research worker",
        tier: "deep",
        model: "reference-deep-v0",
      });

      const subToolId = this.nextId("tool");
      control.activeToolCallId = subToolId;
      control.toolCanceled = false;
      this.appendDurable(session, "tool.started", {
        tool_call_id: subToolId,
        run_id: control.runId,
        subagent_id: subagentId,
        name: "workspace_scan",
        label: "Scan notes and calendar",
        args_preview: '{"scope":"today"}',
      });
      session.emitToolProgress({
        run_id: control.runId,
        tool_call_id: subToolId,
        text: "Indexed 12 notes and 4 calendar events",
      });
      await this.sleepForRun(control, stepMs * 2);
      if (control.stopped) {
        return;
      }

      if (!control.toolCanceled && control.activeToolCallId === subToolId) {
        control.activeToolCallId = null;
        this.appendDurable(session, "tool.completed", {
          tool_call_id: subToolId,
          run_id: control.runId,
          status: "ok",
          summary: "Scanned 12 notes and 4 calendar events",
        });
      }

      await this.sleepForRun(control, stepMs);
      if (control.stopped) {
        return;
      }

      if (!control.subagentCanceled && control.activeSubagentId === subagentId) {
        control.activeSubagentId = null;
        const report = await this.createArtifact(session, {
          run_id: control.runId,
          kind: "markdown",
          title: "Deep Research Summary",
          mime_type: "text/markdown; charset=utf-8",
          body: "# Deep Research Summary\n\n- 12 notes scanned\n- 4 calendar events checked\n- Zero unresolved conflicts\n",
        });
        this.appendDurable(session, "subagent.completed", {
          run_id: control.runId,
          subagent_id: subagentId,
          status: "ok",
          summary: "Deep research finished with summary artifact",
          artifact_id: report.artifact_id,
        });
      }
    } else {
      // Standard tool call
      const toolCallId = this.nextId("tool");
      control.activeToolCallId = toolCallId;
      control.toolCanceled = false;
      this.appendDurable(session, "tool.started", {
        tool_call_id: toolCallId,
        run_id: control.runId,
        name: "calendar_check",
        label: "Check calendar",
        args_preview: '{"range":"today"}',
      });
      session.emitToolProgress({
        run_id: control.runId,
        tool_call_id: toolCallId,
        text: "Reading today's events...",
      });
      if (emitPlanLifecycle) {
        // 3. Update as second entry completes, then rewrite the list mid-run
        updateRunPlan([
          { id: "s1", content: "Inspect session context", status: "completed" },
          { id: "s2", content: "Draft implementation changes", status: "completed" },
          { id: "s3", content: "Run targeted checks", status: "in_progress" },
          { id: "s4", content: "Verify snapshot recovery", status: "pending" },
          { id: "s5", content: "Summarize result", status: "pending" },
        ]);
        await this.sleepForRun(control, stepMs);
        if (control.stopped) {
          return;
        }
        // 4. Mid-run rewrite of the plan list (replaces entries whole)
        updateRunPlan([
          { id: "s1", content: "Inspect session context", status: "completed" },
          { id: "s2", content: "Draft implementation changes", status: "completed" },
          {
            id: "s3_rev",
            content: "Apply revised checks and verify edge cases",
            status: "in_progress",
            priority: "high",
          },
          { id: "s4_rev", content: "Summarize result", status: "pending" },
        ]);
      }
      await this.sleepForRun(control, stepMs);
      if (control.stopped) {
        return;
      }
      if (!control.toolCanceled && control.activeToolCallId === toolCallId) {
        control.activeToolCallId = null;
        this.appendDurable(session, "tool.completed", {
          tool_call_id: toolCallId,
          run_id: control.runId,
          status: "ok",
          summary: "Checked 3 events for today",
        });
      }
    }

    // Optional prompt-triggered approval, question, or artifact
    if (lower.includes("approve-direct")) {
      await this.requestApproval(
        {
          session_id: session.id,
          tool_name: "calendar_block",
          args: { title: "Focus block", duration_minutes: 60 },
          title: "Add 60-minute Focus block to calendar",
          risk: "normal",
          host_badge: "home",
          warnings: [],
          expires_at: new Date(this.now() + 15 * 60_000).toISOString(),
          options: [
            { id: "allow", label: "Allow once", kind: "allow_once" },
            { id: "deny", label: "Deny", kind: "reject_once" },
          ],
        },
        "direct_host",
      );
    }

    if (lower.includes("approve-grant")) {
      await this.requestApproval(
        {
          session_id: session.id,
          tool_name: "mail_send",
          args: {
            to: ["pat@example.com"],
            subject: "Thursday update",
            body: "Confirming our 14:00 UTC meeting.",
          },
          title: "Send email to pat@example.com",
          risk: "high",
          host_badge: "work",
          warnings: ["CROSS-HOST WARNING"],
          expires_at: new Date(this.now() + 15 * 60_000).toISOString(),
          options: [
            { id: "send", label: "Send", kind: "allow_once" },
            { id: "deny", label: "Don't send", kind: "reject_once" },
          ],
        },
        "single_use_grant",
      );
    }

    if (lower.includes("grouped-question")) {
      this.requestQuestion(session, {
        run_id: control.runId,
        ...sampleQuestionGroup(),
        expires_at: new Date(this.now() + 15 * 60_000).toISOString(),
      });
    } else if (lower.includes("multi-question")) {
      this.requestQuestion(session, {
        run_id: control.runId,
        prompt: "Which checks should run before the release?",
        options: [
          { id: "lint", label: "Lint", description: "Static analysis and formatting." },
          { id: "tests", label: "Tests", description: "Unit and integration suites." },
          { id: "e2e", label: "End to end", description: "Browser scenarios. Slowest." },
        ],
        multi_select: true,
        allow_text: !lower.includes("strict"),
        expires_at: new Date(this.now() + 15 * 60_000).toISOString(),
      });
    } else if (lower.includes("question")) {
      this.requestQuestion(session, {
        run_id: control.runId,
        prompt: "Which time works best for the follow-up?",
        options: [
          { id: "opt_14", label: "14:00 UTC" },
          { id: "opt_16", label: "16:00 UTC" },
        ],
        allow_text: !lower.includes("strict-question"),
      });
    }

    let createdArtifactId: string | undefined;
    if (lower.includes("card")) {
      const card = buildSampleCardArtifact();
      const cardJson = JSON.stringify(card, null, 2);
      const art = await this.createArtifact(session, {
        run_id: control.runId,
        kind: "card",
        title: card.title ?? "Homelab Snapshot",
        mime_type: CARD_ARTIFACT_MIME_TYPE,
        body: cardJson,
        inline_preview: cardJson,
      });
      createdArtifactId = art.artifact_id;
    } else if (lower.includes("artifact") || lower.includes("draft")) {
      const art = await this.createArtifact(session, {
        run_id: control.runId,
        kind: "draft",
        title: "Email draft to Pat",
        mime_type: "text/plain; charset=utf-8",
        body: "Hi Pat,\n\nLet's meet at 14:00 UTC to review the Thursday milestones.\n\nBest,\nAlex",
        draft: {
          channel: "email",
          to: "pat@example.com",
          subject: "Thursday milestones",
        },
      });
      createdArtifactId = art.artifact_id;
    }

    if (control.stopped) {
      return;
    }

    if (emitPlanLifecycle) {
      // 5. Complete remaining entries
      updateRunPlan([
        { id: "s1", content: "Inspect session context", status: "completed" },
        { id: "s2", content: "Draft implementation changes", status: "completed" },
        {
          id: "s3_rev",
          content: "Apply revised checks and verify edge cases",
          status: "completed",
          priority: "high",
        },
        { id: "s4_rev", content: "Summarize result", status: "completed" },
      ]);
      await this.sleepForRun(control, stepMs);
      if (control.stopped) {
        return;
      }
      // 6. Explicit removal before run ends (unless testing auto-clear on run.finished)
      if (!keepPlanUntilFinish && planId !== null) {
        session.removePlan({ plan_id: planId, run_id: control.runId });
      }
    }

    const finalMsgId = this.nextId("msg");
    const steerNote =
      control.steeredNotes.length > 0
        ? ` Steered mid-run with: ${control.steeredNotes.join("; ")}.`
        : "";
    const attachNote = attachmentsCount > 0 ? ` Received ${attachmentsCount} attachment(s).` : "";
    const finalText = `Completed request.${steerNote}${attachNote}`;

    session.emitTextDelta({ run_id: control.runId, message_id: finalMsgId, delta: finalText });
    const finalParts: MessagePart[] = [{ type: "text", text: finalText }];
    if (createdArtifactId !== undefined) {
      finalParts.push({ type: "artifact", artifact_id: createdArtifactId });
    }

    this.appendDurable(session, "message.created", {
      message_id: finalMsgId,
      role: "assistant",
      origin: "user",
      parts: finalParts,
    });

    const usage: RunUsage = {
      input_tokens: 64,
      output_tokens: 32,
      cache_read_tokens: 24,
      cost_usd: 0.0015,
      duration_ms: Math.max(1, this.stepDelayMs * 4),
      model_id: "reference-sim-v0",
      thinking_level: "medium",
      tool_calls_count: 1,
      budget_remaining_usd: 4.9985,
    };
    this.recordRunTrace(session.id, control.runId, "reference-sim-v0", usage, "ok", [
      "reference.inspect",
    ]);
    this.activeRuns.delete(session.id);
    this.appendDurable(session, "run.finished", {
      run_id: control.runId,
      status: "completed",
      usage,
    });
    this.drainNextQueuedMessage(session);
  }

  private drainNextQueuedMessage(session: SessionEventLog): void {
    const queue = this.queuedMessages.get(session.id);
    if (queue === undefined || queue.length === 0) {
      return;
    }
    const next = queue.shift();
    if (next === undefined) {
      return;
    }
    this.appendDurable(session, "message.updated", {
      message_id: next.messageId,
      status: "started",
    });
    this.startSimulatedRun(session, next.text, next.attachmentsCount, "user");
  }

  private buildWaitMetadata(
    kind: RunWaitKind,
    durationMs: number,
    retryNowOverride?: boolean,
  ): RunWait {
    const resetAt = new Date(this.now() + durationMs).toISOString();
    if (kind === "quota_reset") {
      return {
        kind: "quota_reset",
        provider: "Acme Pro",
        pool: "5h rolling",
        reason: "5-hour rolling quota reached; resumes automatically at window reset.",
        reset_at: resetAt,
        retry_now: retryNowOverride ?? false,
      };
    }
    if (kind === "retry_backoff") {
      return {
        kind: "retry_backoff",
        provider: "Acme Cloud",
        reason: "Transient 503 from provider; retrying automatically.",
        reset_at: resetAt,
        attempt: 1,
        max_attempts: 3,
        retry_now: retryNowOverride ?? true,
      };
    }
    return {
      kind: "rate_limit",
      provider: "Acme Cloud",
      pool: "requests_per_minute",
      reason: "Rate limit reached for Acme Cloud; waiting for window reset.",
      reset_at: resetAt,
      retry_now: retryNowOverride ?? true,
    };
  }

  private async executeWaitRun(
    session: SessionEventLog,
    control: ActiveRunControl,
    wait: RunWait,
    durationMs: number,
  ): Promise<void> {
    if (control.stopped) {
      return;
    }

    control.activeWait = wait;
    session.setRunWait(control.runId, wait);

    const outcome = await new Promise<"retry" | "timer" | "stop">((resolve) => {
      let settled = false;
      const finish = (action: "retry" | "timer" | "stop") => {
        if (settled) return;
        settled = true;
        control.resumeWait = undefined;
        resolve(action);
      };
      control.resumeWait = finish;
      const timer = setTimeout(() => {
        control.timers.delete(timer);
        finish("timer");
      }, durationMs);
      control.timers.add(timer);
    });

    if (control.stopped || outcome === "stop") {
      return;
    }

    control.activeWait = null;
    session.setRunWait(control.runId, null);

    await this.sleepForRun(control, this.stepDelayMs);
    if (control.stopped) {
      return;
    }

    const msgId = this.nextId("msg");
    const steerNote =
      control.steeredNotes.length > 0 ? ` (steered with: ${control.steeredNotes.join("; ")})` : "";
    const reply =
      outcome === "retry"
        ? `Resumed immediately after ${wait.kind} wait and completed.${steerNote}`
        : `Resumed automatically after ${wait.kind} wait and completed.${steerNote}`;

    session.emitTextDelta({ run_id: control.runId, message_id: msgId, delta: reply });
    this.appendDurable(session, "message.created", {
      message_id: msgId,
      role: "assistant",
      origin: "user",
      parts: [{ type: "text", text: reply }],
    });

    const usage: RunUsage = {
      input_tokens: 18,
      output_tokens: 24,
      cost_usd: 0.0006,
      duration_ms: Math.max(1, this.stepDelayMs * 2),
      model_id: "reference-sim-v0",
      thinking_level: "low",
      tool_calls_count: 0,
      budget_remaining_usd: 4.9994,
    };
    this.recordRunTrace(session.id, control.runId, "reference-sim-v0", usage, "ok");
    this.activeRuns.delete(session.id);
    this.appendDurable(session, "run.finished", {
      run_id: control.runId,
      status: "completed",
      usage,
    });
    this.drainNextQueuedMessage(session);
  }

  private recordRunTrace(
    sessionId: string,
    runId: string,
    modelId: string,
    usage: RunUsage,
    status: RunTraceSpan["status"],
    toolNames: readonly string[] = [],
  ): void {
    const durationMs = usage.duration_ms ?? 1;
    const endedAtMs = this.now();
    const startedAtMs = Math.max(0, endedAtMs - durationMs);
    const rootSpanId = `span_${runId}_root`;
    const spans: RunTraceSpan[] = [
      {
        span_id: rootSpanId,
        kind: "chat",
        name: modelId,
        started_at: new Date(startedAtMs).toISOString(),
        duration_ms: durationMs,
        usage,
        status,
      },
    ];
    for (let i = 0; i < toolNames.length; i += 1) {
      const toolName = toolNames[i];
      if (toolName === undefined) continue;
      spans.push({
        span_id: `span_${runId}_tool_${i + 1}`,
        parent_span_id: rootSpanId,
        kind: "execute_tool",
        name: toolName,
        started_at: new Date(startedAtMs + Math.min(durationMs, (i + 1) * 5)).toISOString(),
        duration_ms: Math.max(1, Math.floor(durationMs / (toolNames.length + 1))),
        status,
      });
    }
    const trace: RunTraceResponse = {
      run_id: runId,
      trace_id: `trace_${runId}`,
      truncated: false,
      spans,
    };
    this.store.saveRunTrace(sessionId, trace);
  }

  private createRunControl(sessionId: string, runId: string): ActiveRunControl {
    return {
      runId,
      sessionId,
      stopped: false,
      steeredNotes: [],
      activeSubagentId: null,
      subagentCanceled: false,
      activeToolCallId: null,
      toolCanceled: false,
      pausedApprovalId: null,
      activeWait: null,
      timers: new Set(),
    };
  }

  private sleep(ms: number): Promise<void> {
    if (ms <= 0) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pendingPostApprovalTimers.delete(timer);
        resolve();
      }, ms);
      this.pendingPostApprovalTimers.add(timer);
    });
  }

  private sleepForRun(control: ActiveRunControl, ms: number): Promise<void> {
    if (ms <= 0 || control.stopped) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        control.timers.delete(timer);
        resolve();
      }, ms);
      control.timers.add(timer);
    });
  }

  /** Cancel all active simulated timers on server shutdown. */
  shutdown(): void {
    for (const control of this.activeRuns.values()) {
      control.stopped = true;
      for (const timer of control.timers) {
        clearTimeout(timer);
      }
      control.timers.clear();
    }
    this.activeRuns.clear();
    for (const timer of this.pendingPostApprovalTimers) {
      clearTimeout(timer);
    }
    this.pendingPostApprovalTimers.clear();
  }
}
