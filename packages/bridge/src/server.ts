import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { basename, resolve } from "node:path";
import {
  type ArtifactMetadata,
  CreatePairingCodeRequestSchema,
  CreateSessionRequestSchema,
  DevicePresenceRequestSchema,
  type DurableEventType,
  HistoryQuerySchema,
  type InfoResponse,
  type MessageDisposition,
  type MessagePart,
  PairRequestSchema,
  type ProblemDetails,
  PushSubscriptionRequestSchema,
  ReadCursorRequestSchema,
  RetryWaitRequestSchema,
  RUN_TRACE_MAX_SPANS,
  type RunTraceResponse,
  type RunTraceSpan,
  type RunTraceSpanStatus,
  type RunUsage,
  type Scope,
  SendMessageRequestSchema,
  type SessionOption,
  SetSessionOptionRequestSchema,
  StopRequestSchema,
  UpdateSessionRequestSchema,
  USAGE_SUMMARY_DAYS_DEFAULT,
  USAGE_SUMMARY_DAYS_MAX,
  USP_BASE_PATH,
  USP_PROTOCOL_VERSION,
} from "@unharness/protocol";
import {
  ApprovalManager,
  type AuthenticatedDevice,
  buildClearCookieHeader,
  buildCorsHeaders,
  type CreateApprovalInput,
  createCorsOriginSet,
  createStaticBundleHandler,
  DevicePresenceRegistry,
  DeviceRegistry,
  type DurableEventPayload,
  formatPairingUrl,
  handleCorsPreflight,
  hasScope,
  type IdempotencyScope,
  IdempotencyStore,
  jsonResponse,
  type MintedPairingCode,
  type MintPairingCodeOptions,
  normalizeAllowedOrigin,
  PROBLEM_JSON_CONTENT_TYPE,
  PushDispatcher,
  PushSubscriptionRegistry,
  type PushTransport,
  problemDetails,
  problemResponse,
  type QuestionAnswer,
  randomBase64Url,
  resolveQuestionAnswer,
  type SessionEventLog,
  type StaticBundleHandler,
  UspSessionHub,
  validateCookieOrigin,
} from "@unharness/protocol/server";
import { AcpAdapter } from "./acp/adapter";
import {
  type AdapterEvent,
  type AdapterPromptInput,
  type AdapterPromptResult,
  AdapterRegistry,
  type AdapterSession,
  type AdapterTier,
  AgentRejectedError,
  AgentUnavailableError,
  type ResolvedRoot,
} from "./adapter";
import {
  type BridgeConfig,
  DEFAULT_IDLE_TIMEOUT_MS,
  resolveAllowedRoots,
  validateBridgeConfig,
} from "./config";
import { ExecAdapter } from "./exec/adapter";
import { formatHandoffSeedPrompt } from "./handoff";
import { PiRpcAdapter } from "./pi/adapter";
import { BridgeStore, type StoredBridgeSession } from "./store";
import { postAttentionWebhook } from "./webhook";

const DEFAULT_WEB_DIST_DIR = resolve(import.meta.dirname, "../../../apps/web/dist");
const DEFAULT_APPROVAL_TTL_MS = 10 * 60 * 1000;

export interface StartBridgeServerOptions {
  config: BridgeConfig;
  /** Optional pre-populated adapter registry (defaults to registering ACP adapters from config). */
  adapters?: AdapterRegistry;
  /** Optional custom push transport (for tests or custom VAPID delivery). */
  pushTransport?: PushTransport;
  /** Optional custom fetch for attention webhook (for tests). */
  webhookFetch?: typeof fetch;
  /** Optional SSE keepalive interval override (ms). */
  keepaliveIntervalMs?: number;
  /** Optional clock override (for tests). */
  now?: () => number;
  /** Scan configured agents/roots for existing sessions on startup (default: false). */
  discoverOnStart?: boolean;
}

export interface BridgeServerHandle {
  readonly url: string;
  readonly port: number;
  readonly hostname: string;
  readonly config: BridgeConfig;
  readonly roots: readonly ResolvedRoot[];
  readonly store: BridgeStore;
  readonly hub: UspSessionHub;
  readonly devices: DeviceRegistry;
  readonly adapters: AdapterRegistry;
  readonly pushRegistry: PushSubscriptionRegistry;
  readonly presence: DevicePresenceRegistry;
  readonly pushDispatcher: PushDispatcher | null;
  mintPairingCode(
    options?: MintPairingCodeOptions & { baseUrl?: string },
  ): Promise<MintedPairingCode & { url: string }>;
  discoverExternalSessions(): Promise<number>;
  getLiveSession(sessionId: string): AdapterSession | null;
  checkIdleSessions(): Promise<number>;
  stop(): Promise<void>;
}

interface OpenChildSpan {
  spanId: string;
  kind: string;
  name: string;
  startedAtMs: number;
}

interface ActiveRunTrace {
  runId: string;
  traceId: string;
  rootSpanId: string;
  rootName: string;
  startedAtMs: number;
  openToolSpans: Map<string, OpenChildSpan>;
  openSubagentSpans: Map<string, OpenChildSpan>;
  completedChildSpans: RunTraceSpan[];
  truncated: boolean;
}

interface LiveSessionEntry {
  sessionId: string;
  adapterId: string;
  adapterSession: AdapterSession;
  lastActivityMs: number;
  approvalToPermRequest: Map<string, string>;
  questionToElicitRequest: Map<string, string>;
  runPrompts: Map<string, string>;
  runTraces: Map<string, ActiveRunTrace>;
}

/** Events that show the agent worked in a session, so it must have saved one. */
const AGENT_WORK_EVENTS: ReadonlySet<AdapterEvent["type"]> = new Set([
  "text.delta",
  "thinking.delta",
  "message.created",
  "tool.started",
  "tool.progress",
  "tool.completed",
  "compaction",
  "run.finished",
]);

function sanitizeSpanName(raw: string | undefined, fallback: string): string {
  const cleaned = (raw ?? "").replace(/\s+/g, " ").trim();
  if (cleaned.length === 0) {
    return fallback;
  }
  return cleaned.length <= 120 ? cleaned : `${cleaned.slice(0, 119)}…`;
}

function sanitizeRunUsage(usage: RunUsage | undefined): RunUsage | undefined {
  if (usage === undefined) {
    return undefined;
  }
  const clean: RunUsage = {
    ...(typeof usage.input_tokens === "number" ? { input_tokens: usage.input_tokens } : {}),
    ...(typeof usage.output_tokens === "number" ? { output_tokens: usage.output_tokens } : {}),
    ...(typeof usage.cache_read_tokens === "number"
      ? { cache_read_tokens: usage.cache_read_tokens }
      : {}),
    ...(typeof usage.cache_write_tokens === "number"
      ? { cache_write_tokens: usage.cache_write_tokens }
      : {}),
    ...(typeof usage.cost_usd === "number" ? { cost_usd: usage.cost_usd } : {}),
    ...(typeof usage.duration_ms === "number" ? { duration_ms: usage.duration_ms } : {}),
    ...(typeof usage.model_id === "string" && usage.model_id.length > 0
      ? { model_id: usage.model_id }
      : {}),
    ...(typeof usage.thinking_level === "string" && usage.thinking_level.length > 0
      ? { thinking_level: usage.thinking_level }
      : {}),
    ...(typeof usage.tool_calls_count === "number"
      ? { tool_calls_count: usage.tool_calls_count }
      : {}),
    ...(typeof usage.budget_remaining_usd === "number"
      ? { budget_remaining_usd: usage.budget_remaining_usd }
      : {}),
  };
  return Object.keys(clean).length > 0 ? clean : undefined;
}

function buildRedactedSpan(span: RunTraceSpan): RunTraceSpan {
  const usage = sanitizeRunUsage(span.usage);
  return {
    span_id: span.span_id,
    ...(span.parent_span_id !== undefined ? { parent_span_id: span.parent_span_id } : {}),
    kind: span.kind,
    name: span.name,
    started_at: span.started_at,
    duration_ms: Math.max(0, Math.floor(span.duration_ms)),
    ...(usage !== undefined ? { usage } : {}),
    status: span.status,
    ...(span.error_code !== undefined ? { error_code: span.error_code } : {}),
  };
}

function pushChildSpan(trace: ActiveRunTrace, span: RunTraceSpan): void {
  // Reserve index 0 for the root span so total spans never exceed RUN_TRACE_MAX_SPANS.
  if (trace.completedChildSpans.length >= RUN_TRACE_MAX_SPANS - 1) {
    trace.truncated = true;
    return;
  }
  trace.completedChildSpans.push(buildRedactedSpan(span));
}

function resolveActiveTrace(
  entry: LiveSessionEntry,
  runId: string | undefined,
): ActiveRunTrace | undefined {
  if (runId !== undefined) {
    return entry.runTraces.get(runId);
  }
  if (entry.runTraces.size === 1) {
    return entry.runTraces.values().next().value;
  }
  return undefined;
}

function sendProblem(problem: ProblemDetails, extraHeaders?: Record<string, string>): Response {
  const headers = new Headers(extraHeaders);
  headers.set("Content-Type", PROBLEM_JSON_CONTENT_TYPE);
  return new Response(JSON.stringify(problem), {
    status: problem.status,
    headers,
  });
}

/** Say why an agent did not take a message. Its own text is untrusted, and ours may hold paths. */
function agentProblem(err: unknown): ProblemDetails {
  if (err instanceof AgentRejectedError) {
    const reason = err.message
      .replace(/\p{Cc}+/gu, " ")
      .trim()
      .slice(0, 500);
    return problemDetails(422, "agent_rejected", { detail: reason || "No reason given" });
  }
  if (err instanceof AgentUnavailableError) {
    return problemDetails(503, "agent_unavailable", {
      detail: "The agent could not be started or reached, so it did not get this message",
    });
  }
  return problemDetails(409, "delivery_unconfirmed", {
    detail: "The agent did not confirm this message, so it may still run",
  });
}

/** An agent that fails to start or resume has seen no message. */
function notStarted(err: unknown): never {
  console.error("Agent could not be started:", err instanceof Error ? err.message : err);
  throw new AgentUnavailableError("Agent could not be started");
}

/** Answer 503 outside the idempotency store, so that the same key may run the message later. */
function answerUnavailable(err: unknown) {
  if (!(err instanceof AgentUnavailableError)) throw err;
  return { status: "executed" as const, value: { status: 503, body: agentProblem(err) } };
}

function defaultContextEntries(root: ResolvedRoot) {
  return [
    { kind: "cwd" as const, value: basename(root.realPath) || root.label, label: root.label },
  ];
}

export async function startBridgeServer(
  options: StartBridgeServerOptions,
): Promise<BridgeServerHandle> {
  const config = validateBridgeConfig(options.config);
  const now = options.now ?? Date.now;
  const backendId = config.backend_id ?? "bridge";
  const backendName = config.backend_name ?? "Unharness Bridge";
  const bindHost = config.bind?.host ?? "127.0.0.1";
  const bindPort = config.bind?.port ?? 0;
  const dbPath = config.db_path ?? ":memory:";
  const idleTimeoutMs = config.idle_timeout_ms ?? DEFAULT_IDLE_TIMEOUT_MS;
  const keepaliveIntervalMs = options.keepaliveIntervalMs;

  // Canonicalize all allowed roots at startup (fail-closed)
  const roots = resolveAllowedRoots(config.roots);
  const rootById = new Map<string, ResolvedRoot>(roots.map((r) => [r.id, r]));

  // Register adapters
  const adapters = options.adapters ?? new AdapterRegistry();
  for (const agentCfg of config.agents) {
    if (!adapters.has(agentCfg.id)) {
      if (agentCfg.tier === "acp") {
        adapters.register(new AcpAdapter({ config: agentCfg, now }));
      } else if (agentCfg.tier === "pi_rpc") {
        adapters.register(new PiRpcAdapter({ config: agentCfg, now }));
      } else if (agentCfg.tier === "exec") {
        adapters.register(new ExecAdapter({ config: agentCfg }));
      } else {
        throw new Error(
          `Adapter tier "${String(agentCfg.tier)}" for agent "${agentCfg.id}" is not supported`,
        );
      }
    }
  }

  const store = new BridgeStore(dbPath);
  const devices = new DeviceRegistry({
    store: store.createDeviceStore(),
    pairingStore: store.createPairingCodeStore(),
    now,
  });
  const idempotency = new IdempotencyStore({ now });
  const executeForAgent = <T>(scope: IdempotencyScope, payload: unknown, fn: () => Promise<T>) =>
    idempotency.execute(scope, payload, fn).catch(answerUnavailable);
  const presence = new DevicePresenceRegistry({ now });
  const pushRegistry = new PushSubscriptionRegistry({
    store: store.createPushSubscriptionStore(),
    now,
  });

  const liveSessions = new Map<string, LiveSessionEntry>();
  const sessionResumeLocks = new Map<string, Promise<LiveSessionEntry>>();
  /** Sessions created by this process, not found on disk, whose agent has done no work yet. */
  const unusedSessions = new Set<string>();

  const doorbellPolicy = {
    on_approval: config.doorbell?.on_approval ?? true,
    on_question: config.doorbell?.on_question ?? true,
    on_run_completed: config.doorbell?.on_run_completed ?? true,
    on_run_failed: config.doorbell?.on_run_failed ?? true,
  };

  let hubRef: UspSessionHub | null = null;
  let pushDispatcherRef: PushDispatcher | null = null;

  const appendDurable = <T extends DurableEventType>(
    sessionId: string,
    eventType: T,
    payload: DurableEventPayload<T>,
    opts?: { ts?: string; seq?: number; nativeEventKey?: string },
  ) => {
    const log = hubRef?.getSession(sessionId);
    if (log === null || log === undefined) {
      return null;
    }
    if (
      opts?.nativeEventKey !== undefined &&
      store.hasNativeEventKey(sessionId, opts.nativeEventKey)
    ) {
      return null;
    }
    const appended = log.appendDurable(eventType, payload, { ts: opts?.ts, seq: opts?.seq });
    store.appendEvent(
      sessionId,
      appended.data.seq,
      eventType,
      appended.data.ts,
      appended.data,
      opts?.nativeEventKey,
    );
    return appended;
  };

  const countNeedsYouBadge = (): number => {
    if (hubRef === null) {
      return 0;
    }
    const attention = hubRef.getAttention();
    return attention.pending_approvals.length + attention.open_questions.length;
  };

  const notifyDoorbellAndWebhook = (input: {
    kind: "approval.requested" | "question.requested" | "run.finished";
    sessionId: string;
    targetId: string;
    urgency: "high" | "normal";
    expiresAt?: string;
    preview?: { title: string; body: string };
  }): void => {
    const log = hubRef?.getSession(input.sessionId);
    if (log === null || log === undefined || log.isArchived()) {
      return;
    }

    const badge = countNeedsYouBadge();
    if (pushDispatcherRef !== null) {
      void pushDispatcherRef
        .sendDoorbell({
          kind:
            input.kind === "approval.requested"
              ? "approval"
              : input.kind === "question.requested"
                ? "question"
                : "message",
          session_id: input.sessionId,
          target_id: input.targetId,
          urgency: input.urgency,
          badge,
          preview: input.preview,
        })
        .catch(() => {});
    }

    if (config.attention_webhook !== undefined) {
      const suppression = presence.evaluatePushSuppression(input.sessionId);
      if (!suppression.suppressAll) {
        void postAttentionWebhook(
          config.attention_webhook,
          {
            kind: input.kind,
            backend_id: backendId,
            session_id: input.sessionId,
            target_id: input.targetId,
            urgency: input.urgency,
            expires_at: input.expiresAt,
            badge,
          },
          options.webhookFetch,
        ).catch(() => {});
      }
    }
  };

  const approvals = new ApprovalManager({
    now,
    onRequested: (approval) => {
      appendDurable(approval.session_id, "approval.requested", approval);
      if (doorbellPolicy.on_approval) {
        notifyDoorbellAndWebhook({
          kind: "approval.requested",
          sessionId: approval.session_id,
          targetId: approval.approval_id,
          urgency: "high",
          expiresAt: approval.expires_at,
          preview: {
            title: approval.title,
            body: `Approval required for ${approval.tool_name}`,
          },
        });
      }
    },
    onResolved: (resolvedEvent) => {
      appendDurable(resolvedEvent.session_id, "approval.resolved", resolvedEvent);
      const live = liveSessions.get(resolvedEvent.session_id);
      if (
        live !== undefined &&
        resolvedEvent.status === "resolved" &&
        resolvedEvent.option_id !== undefined
      ) {
        const permRequestId = live.approvalToPermRequest.get(resolvedEvent.approval_id);
        if (permRequestId !== undefined) {
          live.approvalToPermRequest.delete(resolvedEvent.approval_id);
          void live.adapterSession
            .resolvePermission?.(permRequestId, resolvedEvent.option_id)
            .catch(() => {});
        }
      }
    },
  });

  const hub = new UspSessionHub({ now, approvals });
  hubRef = hub;

  store.pruneUsageRollup(now());

  // Hydrate persisted sessions & durable events from SQLite
  const storedSessions = store.listSessions();
  for (const stored of storedSessions) {
    const log = hub.createSession({
      id: stored.id,
      title: stored.title,
      customTitle: stored.custom_title === true,
      status: "idle",
      archived: stored.archived,
      archivedAt: stored.archived_at ?? undefined,
      agent: stored.agent,
      context: stored.context,
      capabilities: stored.capabilities ?? undefined,
      commands: stored.commands,
      sessionOptions: stored.options.length > 0 ? stored.options : undefined,
      epoch: stored.epoch,
    });
    const storedEvents = store.listEvents(stored.id);
    for (const ev of storedEvents) {
      const { seq, ts, ...rest } = ev.data as { seq: number; ts: string } & Record<string, unknown>;
      log.appendDurable(
        ev.event as DurableEventType,
        rest as DurableEventPayload<DurableEventType>,
        { seq, ts },
      );
    }
    if (stored.read_seq > 0) {
      log.advanceReadCursor(stored.read_seq);
    }
    // Any run active before a bridge restart lost its child process: mark failed-but-resumable
    for (const activeRun of log.getActiveRuns()) {
      appendDurable(stored.id, "run.finished", {
        run_id: activeRun.run_id,
        status: "failed",
        error: "Bridge restarted while run was in progress",
      });
      log.setSessionError({
        kind: "agent_crashed",
        message: "Bridge restarted while run was in progress",
        hint: "Send a message to resume the session.",
        recoverable: true,
        updated_at: new Date(now()).toISOString(),
      });
    }
    // Open questions lost their waiting adapter request with the old process
    for (const question of log.getOpenQuestions()) {
      appendDurable(stored.id, "question.resolved", {
        session_id: stored.id,
        question_id: question.question_id,
        status: "withdrawn",
        resolved_at: new Date(now()).toISOString(),
      });
    }
    // Withdraw any stale pending approvals from before restart
    for (const staleAppr of log.getPendingApprovals()) {
      appendDurable(stored.id, "approval.resolved", {
        session_id: stored.id,
        approval_id: staleAppr.approval_id,
        status: "withdrawn",
        resolved_at: new Date(now()).toISOString(),
      });
    }
  }

  const persistSessionRow = (sessionId: string): void => {
    const existing = store.getSession(sessionId);
    const log = hub.getSession(sessionId);
    if (existing === null || log === null) {
      return;
    }
    const summary = log.getSummary();
    store.saveSession({
      ...existing,
      title: summary.title,
      custom_title: summary.custom_title === true,
      status: summary.status,
      archived: summary.archived === true,
      archived_at: summary.archived_at ?? null,
      capabilities: summary.capabilities ?? null,
      commands: summary.commands ?? [],
      options: log.getSessionOptions() ?? existing.options,
      epoch: summary.epoch,
      last_seq: summary.last_seq,
      read_seq: summary.read_seq,
      updated_at: summary.updated_at,
    });
  };

  /** Give a message to the agent. `record` runs before the events of a run that it starts. */
  const sendToAgent = async (
    live: LiveSessionEntry,
    method: "prompt" | "steer" | "followUp",
    input: AdapterPromptInput,
    record: (disposition: MessageDisposition) => void,
  ): Promise<MessageDisposition> => {
    const { adapterSession, runPrompts } = live;
    live.lastActivityMs = now();
    if (method === "prompt") runPrompts.set(input.runId, input.text);
    const reports = adapterSession.reportsPromptDisposition === true;
    if (!reports) record("started");
    let result: AdapterPromptResult | undefined;
    try {
      result = await adapterSession[method]?.(input);
    } catch (err) {
      runPrompts.delete(input.runId);
      throw err;
    }
    const disposition = result?.disposition ?? "started";
    if (disposition !== "started") runPrompts.delete(input.runId);
    if (reports) record(disposition);
    return disposition;
  };

  const recordUserMessage = (
    sessionId: string,
    input: AdapterPromptInput,
    parts: MessagePart[],
    disposition?: MessageDisposition,
  ): void => {
    appendDurable(sessionId, "message.created", {
      message_id: input.messageId,
      ...(disposition === "started" ? { run_id: input.runId } : {}),
      role: "user",
      origin: "user",
      idempotency_key: input.idempotencyKey,
      ...(disposition !== undefined ? { disposition } : {}),
      parts,
    });
    persistSessionRow(sessionId);
  };

  /** Say in the transcript what became of a recorded message that the agent did not take. */
  const recordFailure = (sessionId: string, messageId: string, err: unknown): ProblemDetails => {
    const problem = agentProblem(err);
    if (problem.code !== "delivery_unconfirmed") {
      appendDurable(sessionId, "message.updated", { message_id: messageId, status: "canceled" });
    }
    const lead = problem.code === "agent_rejected" ? "The agent refused this message: " : "";
    appendDurable(sessionId, "message.created", {
      message_id: `msg_${randomBase64Url(10)}`,
      role: "system",
      origin: "user",
      parts: [{ type: "text", text: `${lead}${problem.detail}` }],
    });
    persistSessionRow(sessionId);
    return problem;
  };

  const dispatchNextQueuedFollowUp = async (sessionId: string): Promise<void> => {
    const next = store.dequeueNextFollowUp(sessionId);
    if (next === null) {
      return;
    }
    appendDurable(sessionId, "message.updated", {
      message_id: next.message_id,
      status: "started",
    });
    try {
      const live = await ensureLiveSession(sessionId).catch(notStarted);
      const input = {
        runId: `run_${randomBase64Url(10)}`,
        messageId: next.message_id,
        idempotencyKey: next.idempotency_key,
        text: next.text,
      };
      await sendToAgent(live, "prompt", input, () => {});
    } catch (err) {
      recordFailure(sessionId, next.message_id, err);
    }
  };

  const consumeAdapterEvents = async (entry: LiveSessionEntry): Promise<void> => {
    const { sessionId, adapterSession } = entry;
    let exited = false;
    for await (const ev of adapterSession.events()) {
      entry.lastActivityMs = now();
      // A run that ends after the exit was ended by the adapter, not by the agent.
      if (ev.type === "process.exited") exited = true;
      else if (!exited && AGENT_WORK_EVENTS.has(ev.type)) unusedSessions.delete(sessionId);
      const log = hub.getSession(sessionId);
      if (log === null) {
        break;
      }

      switch (ev.type) {
        case "run.started": {
          log.setSessionError(null);
          // The agent can start a run for a message it did not confirm in time.
          if (!entry.runPrompts.has(ev.runId)) entry.runPrompts.set(ev.runId, "");
          const startedAtMs = now();
          entry.runTraces.set(ev.runId, {
            runId: ev.runId,
            traceId: `trace_${randomBase64Url(10)}`,
            rootSpanId: `span_${randomBase64Url(8)}`,
            rootName: sanitizeSpanName(ev.model, entry.adapterId),
            startedAtMs,
            openToolSpans: new Map(),
            openSubagentSpans: new Map(),
            completedChildSpans: [],
            truncated: false,
          });
          appendDurable(sessionId, "run.started", {
            run_id: ev.runId,
            trigger: ev.trigger,
            ...(ev.model !== undefined ? { model: ev.model } : {}),
          });
          persistSessionRow(sessionId);
          break;
        }

        case "run.finished": {
          const finishedAtMs = now();
          const activeTrace = entry.runTraces.get(ev.runId);
          entry.runTraces.delete(ev.runId);
          const fallbackChildStatus: RunTraceSpanStatus =
            ev.status === "stopped" ? "canceled" : "error";
          const traceId = activeTrace?.traceId ?? `trace_${randomBase64Url(10)}`;
          const rootSpanId = activeTrace?.rootSpanId ?? `span_${randomBase64Url(8)}`;
          const rootStartedAtMs = activeTrace?.startedAtMs ?? finishedAtMs;
          const completedChildren: RunTraceSpan[] = [];
          let truncated = activeTrace?.truncated ?? false;

          if (activeTrace !== undefined) {
            for (const open of activeTrace.openToolSpans.values()) {
              pushChildSpan(activeTrace, {
                span_id: open.spanId,
                parent_span_id: rootSpanId,
                kind: open.kind,
                name: open.name,
                started_at: new Date(open.startedAtMs).toISOString(),
                duration_ms: Math.max(0, Math.floor(finishedAtMs - open.startedAtMs)),
                status: fallbackChildStatus,
                ...(fallbackChildStatus === "error" ? { error_code: "tool_incomplete" } : {}),
              });
            }
            for (const open of activeTrace.openSubagentSpans.values()) {
              pushChildSpan(activeTrace, {
                span_id: open.spanId,
                parent_span_id: rootSpanId,
                kind: open.kind,
                name: open.name,
                started_at: new Date(open.startedAtMs).toISOString(),
                duration_ms: Math.max(0, Math.floor(finishedAtMs - open.startedAtMs)),
                status: fallbackChildStatus,
                ...(fallbackChildStatus === "error" ? { error_code: "subagent_incomplete" } : {}),
              });
            }
            truncated = activeTrace.truncated;
            completedChildren.push(...activeTrace.completedChildSpans);
          }

          const rootStatus: RunTraceSpanStatus =
            ev.status === "completed" ? "ok" : ev.status === "stopped" ? "canceled" : "error";
          const rootSpan = buildRedactedSpan({
            span_id: rootSpanId,
            kind: "chat",
            name: sanitizeSpanName(ev.usage?.model_id ?? activeTrace?.rootName, entry.adapterId),
            started_at: new Date(rootStartedAtMs).toISOString(),
            duration_ms:
              ev.usage?.duration_ms ?? Math.max(0, Math.floor(finishedAtMs - rootStartedAtMs)),
            ...(ev.usage !== undefined ? { usage: ev.usage } : {}),
            status: rootStatus,
            ...(ev.status === "failed" ? { error_code: "run_failed" } : {}),
          });
          const trace: RunTraceResponse = {
            run_id: ev.runId,
            trace_id: traceId,
            truncated,
            spans: [rootSpan, ...completedChildren].slice(0, RUN_TRACE_MAX_SPANS),
          };
          store.saveRunTrace(sessionId, trace, new Date(finishedAtMs).toISOString());

          appendDurable(sessionId, "run.finished", {
            run_id: ev.runId,
            status: ev.status,
            ...(ev.usage !== undefined ? { usage: ev.usage } : {}),
            ...(ev.error !== undefined ? { error: ev.error } : {}),
          });
          entry.runPrompts.delete(ev.runId);
          persistSessionRow(sessionId);

          const shouldRing =
            (ev.status === "completed" && doorbellPolicy.on_run_completed) ||
            (ev.status === "failed" && doorbellPolicy.on_run_failed);
          if (shouldRing) {
            notifyDoorbellAndWebhook({
              kind: "run.finished",
              sessionId,
              targetId: ev.runId,
              urgency: "normal",
              preview: {
                title: log.getSummary().title,
                body: ev.status === "failed" ? "Agent run failed" : "Agent finished responding",
              },
            });
          }

          if (ev.status !== "stopped") {
            void dispatchNextQueuedFollowUp(sessionId);
          }
          break;
        }

        case "text.delta": {
          log.emitTextDelta({
            run_id: ev.runId,
            message_id: ev.messageId,
            delta: ev.delta,
          });
          break;
        }

        case "thinking.delta": {
          log.emitThinkingDelta({
            run_id: ev.runId,
            message_id: ev.messageId,
            delta: ev.delta,
          });
          break;
        }

        case "message.created": {
          if (ev.nativeCursorId !== undefined) {
            store.updateSessionCursor(sessionId, ev.nativeCursorId);
          }
          appendDurable(
            sessionId,
            "message.created",
            {
              message_id: ev.messageId,
              ...(ev.runId !== undefined ? { run_id: ev.runId } : {}),
              role: ev.role,
              origin: "user",
              parts: ev.parts,
            },
            { nativeEventKey: ev.nativeEventKey },
          );
          persistSessionRow(sessionId);
          break;
        }

        case "message.updated": {
          appendDurable(sessionId, "message.updated", {
            message_id: ev.messageId,
            status: ev.status,
          });
          persistSessionRow(sessionId);
          break;
        }

        case "tool.started": {
          if (ev.replayed !== true) {
            const trace = resolveActiveTrace(entry, ev.runId);
            if (trace !== undefined && !trace.openToolSpans.has(ev.toolCallId)) {
              trace.openToolSpans.set(ev.toolCallId, {
                spanId: `span_${randomBase64Url(8)}`,
                kind: "execute_tool",
                name: sanitizeSpanName(ev.name, "tool"),
                startedAtMs: now(),
              });
            }
          }
          appendDurable(
            sessionId,
            "tool.started",
            {
              ...(ev.runId !== undefined ? { run_id: ev.runId } : {}),
              tool_call_id: ev.toolCallId,
              name: ev.name,
              label: ev.label,
              args_preview: ev.argsPreview ?? "",
            },
            { nativeEventKey: ev.nativeEventKey },
          );
          break;
        }

        case "tool.progress": {
          const text = ev.output !== undefined && ev.output.length > 0 ? ev.output : ev.status;
          log.emitToolProgress({
            ...(ev.runId !== undefined ? { run_id: ev.runId } : {}),
            tool_call_id: ev.toolCallId,
            text,
          });
          break;
        }

        case "tool.completed": {
          if (ev.replayed !== true) {
            const trace = resolveActiveTrace(entry, ev.runId);
            if (trace !== undefined) {
              const completedAtMs = now();
              const open = trace.openToolSpans.get(ev.toolCallId);
              trace.openToolSpans.delete(ev.toolCallId);
              const startedAtMs = open?.startedAtMs ?? completedAtMs;
              const spanStatus: RunTraceSpanStatus =
                ev.status === "ok" ? "ok" : ev.status === "canceled" ? "canceled" : "error";
              pushChildSpan(trace, {
                span_id: open?.spanId ?? `span_${randomBase64Url(8)}`,
                parent_span_id: trace.rootSpanId,
                kind: open?.kind ?? "execute_tool",
                name: open?.name ?? "tool",
                started_at: new Date(startedAtMs).toISOString(),
                duration_ms: ev.durationMs ?? Math.max(0, Math.floor(completedAtMs - startedAtMs)),
                status: spanStatus,
                ...(spanStatus === "error" ? { error_code: "tool_error" } : {}),
              });
            }
          }
          appendDurable(
            sessionId,
            "tool.completed",
            {
              ...(ev.runId !== undefined ? { run_id: ev.runId } : {}),
              tool_call_id: ev.toolCallId,
              status: ev.status,
              summary: ev.summary,
              ...(ev.durationMs !== undefined ? { duration_ms: ev.durationMs } : {}),
            },
            { nativeEventKey: ev.nativeEventKey },
          );
          break;
        }

        case "artifact.diff": {
          if (
            ev.nativeEventKey !== undefined &&
            store.hasNativeEventKey(sessionId, ev.nativeEventKey)
          ) {
            break;
          }
          const artifactId = `art_${randomBase64Url(10)}`;
          const bodyBytes = new TextEncoder().encode(ev.diff);
          const etag = `"${createHash("sha256").update(ev.diff, "utf8").digest("hex").slice(0, 16)}"`;
          const metadata: ArtifactMetadata = {
            artifact_id: artifactId,
            ...(ev.messageId !== undefined ? { message_id: ev.messageId } : {}),
            ...(ev.runId !== undefined ? { run_id: ev.runId } : {}),
            kind: "diff",
            title: ev.title,
            mime_type: "text/x-diff",
            byte_size: bodyBytes.byteLength,
            url: `${USP_BASE_PATH}/artifacts/${encodeURIComponent(artifactId)}`,
            inline_safe: bodyBytes.byteLength <= 64 * 1024,
          };
          store.saveArtifact(sessionId, { metadata, body: bodyBytes, etag });
          appendDurable(sessionId, "artifact.created", metadata, {
            nativeEventKey: ev.nativeEventKey,
          });
          break;
        }

        case "permission.requested": {
          const expiresAt = ev.expiresAt ?? new Date(now() + DEFAULT_APPROVAL_TTL_MS).toISOString();
          const createInput: CreateApprovalInput = {
            session_id: sessionId,
            tool_name: ev.toolName,
            args: ev.rawInput,
            title: ev.title,
            risk: ev.risk,
            warnings: ev.warnings,
            expires_at: expiresAt,
            options: ev.options,
            ...(ev.runId !== undefined ? { run_id: ev.runId } : {}),
          };
          try {
            const req = await hub.requestApproval(createInput);
            entry.approvalToPermRequest.set(req.approval_id, ev.requestId);
          } catch {
            const rejectOpt =
              ev.options.find((o) => o.kind === "reject_once" || o.kind === "reject_always") ??
              ev.options[0];
            if (rejectOpt !== undefined) {
              await adapterSession.resolvePermission?.(ev.requestId, rejectOpt.id);
            }
          }
          break;
        }

        case "question.requested": {
          const questionId = `q_${randomBase64Url(10)}`;
          entry.questionToElicitRequest.set(questionId, ev.requestId);
          appendDurable(sessionId, "question.requested", {
            session_id: sessionId,
            question_id: questionId,
            ...(ev.runId !== undefined ? { run_id: ev.runId } : {}),
            prompt: ev.prompt,
            options: ev.options,
            ...(ev.multiSelect === true ? { multi_select: true } : {}),
            allow_text: ev.allowFreeText,
          });
          if (doorbellPolicy.on_question) {
            notifyDoorbellAndWebhook({
              kind: "question.requested",
              sessionId,
              targetId: questionId,
              urgency: "normal",
              preview: {
                title: "Agent needs input",
                body: ev.prompt,
              },
            });
          }
          break;
        }

        case "question.resolved": {
          for (const [qId, elicitId] of entry.questionToElicitRequest) {
            if (elicitId === ev.requestId) {
              entry.questionToElicitRequest.delete(qId);
              appendDurable(sessionId, "question.resolved", {
                session_id: sessionId,
                question_id: qId,
                status: ev.status,
                resolved_at: new Date(now()).toISOString(),
              });
              break;
            }
          }
          break;
        }

        case "plan.updated": {
          log.setPlan(ev.plan);
          break;
        }

        case "plan.removed": {
          log.removePlan({
            ...(ev.planId !== undefined ? { plan_id: ev.planId } : {}),
            ...(ev.runId !== undefined ? { run_id: ev.runId } : {}),
          });
          break;
        }

        case "options.updated": {
          log.setSessionOptions(ev.options, {
            changed_by: ev.changedBy,
            reason: ev.reason,
          });
          persistSessionRow(sessionId);
          break;
        }

        case "commands.updated": {
          log.updateMetadata({ commands: ev.commands });
          persistSessionRow(sessionId);
          break;
        }

        case "title.updated": {
          const existingRow = store.getSession(sessionId);
          if (existingRow !== null) {
            store.saveSession({
              ...existingRow,
              derived_title: ev.title,
            });
          }
          if (log.getSummary().custom_title !== true) {
            log.updateMetadata({ title: ev.title });
            persistSessionRow(sessionId);
          }
          break;
        }

        case "compaction": {
          appendDurable(
            sessionId,
            "marker.created",
            {
              marker_id: `mk_${randomBase64Url(8)}`,
              kind: "context_compacted",
              label: ev.summary,
            },
            { nativeEventKey: ev.nativeEventKey },
          );
          break;
        }

        case "subagent.started": {
          const trace = resolveActiveTrace(entry, ev.runId);
          if (trace !== undefined && !trace.openSubagentSpans.has(ev.subagentId)) {
            trace.openSubagentSpans.set(ev.subagentId, {
              spanId: `span_${randomBase64Url(8)}`,
              kind: "invoke_agent",
              name: sanitizeSpanName(ev.label, "subagent"),
              startedAtMs: now(),
            });
          }
          appendDurable(
            sessionId,
            "subagent.started",
            {
              ...(ev.runId !== undefined ? { run_id: ev.runId } : {}),
              subagent_id: ev.subagentId,
              label: ev.label,
              ...(ev.task !== undefined ? { task: ev.task } : {}),
            },
            { nativeEventKey: ev.nativeEventKey },
          );
          break;
        }

        case "subagent.completed": {
          const trace = resolveActiveTrace(entry, ev.runId);
          if (trace !== undefined) {
            const completedAtMs = now();
            const open = trace.openSubagentSpans.get(ev.subagentId);
            trace.openSubagentSpans.delete(ev.subagentId);
            const startedAtMs = open?.startedAtMs ?? completedAtMs;
            const spanStatus: RunTraceSpanStatus = ev.status;
            pushChildSpan(trace, {
              span_id: open?.spanId ?? `span_${randomBase64Url(8)}`,
              parent_span_id: trace.rootSpanId,
              kind: open?.kind ?? "invoke_agent",
              name: open?.name ?? "subagent",
              started_at: new Date(startedAtMs).toISOString(),
              duration_ms: Math.max(0, Math.floor(completedAtMs - startedAtMs)),
              status: spanStatus,
              ...(spanStatus === "error" ? { error_code: "subagent_error" } : {}),
            });
          }
          appendDurable(
            sessionId,
            "subagent.completed",
            {
              ...(ev.runId !== undefined ? { run_id: ev.runId } : {}),
              subagent_id: ev.subagentId,
              status: ev.status,
              summary: ev.summary,
            },
            { nativeEventKey: ev.nativeEventKey },
          );
          break;
        }

        case "wait.updated": {
          const targetRunId = ev.runId ?? log.getActiveRuns()[0]?.run_id;
          if (targetRunId !== undefined) {
            log.setRunWait(targetRunId, ev.wait);
          }
          break;
        }

        case "error.updated": {
          log.setSessionError(ev.error);
          break;
        }

        case "replay.complete": {
          if (ev.cursorId !== undefined) {
            store.updateSessionCursor(sessionId, ev.cursorId);
          }
          break;
        }

        case "process.exited": {
          if (liveSessions.get(sessionId) === entry) {
            liveSessions.delete(sessionId);
          }
          if (ev.unexpected) {
            for (const pending of log.getPendingApprovals()) {
              await hub.approvals.withdrawApproval(pending.approval_id);
            }
            for (const questionId of entry.questionToElicitRequest.keys()) {
              appendDurable(sessionId, "question.resolved", {
                session_id: sessionId,
                question_id: questionId,
                status: "withdrawn",
                resolved_at: new Date(now()).toISOString(),
              });
            }
            entry.questionToElicitRequest.clear();
            log.setSessionError({
              kind: "agent_crashed",
              message:
                ev.stderrExcerpt && ev.stderrExcerpt.length > 0
                  ? `Agent crashed: ${ev.stderrExcerpt}`.slice(0, 500)
                  : `Agent process exited unexpectedly (code ${String(ev.code)})`,
              hint: "Send a message to resume the session.",
              recoverable: true,
              updated_at: new Date(now()).toISOString(),
            });
            persistSessionRow(sessionId);
          }
          break;
        }
      }
    }
  };

  const attachLiveSession = (
    sessionId: string,
    adapterId: string,
    adapterSession: AdapterSession,
  ): LiveSessionEntry => {
    const entry: LiveSessionEntry = {
      sessionId,
      adapterId,
      adapterSession,
      lastActivityMs: now(),
      approvalToPermRequest: new Map(),
      questionToElicitRequest: new Map(),
      runPrompts: new Map(),
      runTraces: new Map(),
    };
    liveSessions.set(sessionId, entry);
    void consumeAdapterEvents(entry);
    return entry;
  };

  const ensureLiveSession = async (sessionId: string): Promise<LiveSessionEntry> => {
    const existing = liveSessions.get(sessionId);
    if (existing !== undefined) {
      existing.lastActivityMs = now();
      return existing;
    }

    const inflight = sessionResumeLocks.get(sessionId);
    if (inflight !== undefined) {
      return inflight;
    }

    const promise = (async () => {
      const stored = store.getSession(sessionId);
      if (stored === null) {
        throw new Error(`Session "${sessionId}" not found`);
      }
      const adapter = adapters.get(stored.agent.id);
      if (adapter === null) {
        throw new Error(`Adapter "${stored.agent.id}" is not configured`);
      }
      const root = rootById.get(stored.root_id);
      if (root === undefined) {
        throw new Error(`Allowed root "${stored.root_id}" is not configured`);
      }

      let adapterSession: AdapterSession;
      if (stored.native_session_id !== null) {
        adapterSession = await adapter.resumeSession({
          sessionId,
          nativeSessionId: stored.native_session_id,
          root,
          replayFrom: stored.native_cursor_id ?? undefined,
          knownNativeEventKeys: store.listNativeEventKeys(sessionId),
          neverSaved: unusedSessions.has(sessionId),
        });
      } else {
        adapterSession = await adapter.startSession({
          sessionId,
          root,
          title: stored.title,
        });
        store.saveSession({
          ...stored,
          native_session_id: adapterSession.nativeSessionId,
          capabilities: adapterSession.capabilities,
          commands: adapterSession.commands,
          options: adapterSession.options,
        });
      }

      const log = hub.getSession(sessionId);
      if (log !== null) {
        log.updateMetadata({
          capabilities: adapterSession.capabilities,
          commands: adapterSession.commands,
        });
        if (adapterSession.options.length > 0) {
          log.setSessionOptions(adapterSession.options, { changed_by: "backend" });
        }
        persistSessionRow(sessionId);
      }

      return attachLiveSession(sessionId, adapter.id, adapterSession);
    })();

    sessionResumeLocks.set(sessionId, promise);
    try {
      return await promise;
    } finally {
      sessionResumeLocks.delete(sessionId);
    }
  };

  const closeLiveSession = async (sessionId: string): Promise<void> => {
    const live = liveSessions.get(sessionId);
    if (live === undefined) {
      return;
    }
    liveSessions.delete(sessionId);
    await live.adapterSession.close().catch(() => {});
  };

  const checkIdleSessions = async (): Promise<number> => {
    const nowMs = now();
    let closedCount = 0;
    for (const [sessionId, entry] of Array.from(liveSessions.entries())) {
      const log = hub.getSession(sessionId);
      if (log === null) {
        await closeLiveSession(sessionId);
        closedCount += 1;
        continue;
      }
      const busy =
        log.getActiveRuns().length > 0 ||
        log.getPendingApprovals().length > 0 ||
        log.getOpenQuestions().length > 0;
      if (!busy && nowMs - entry.lastActivityMs >= idleTimeoutMs) {
        await closeLiveSession(sessionId);
        closedCount += 1;
      }
    }
    return closedCount;
  };

  const defaultCapabilitiesForTier = (tier: AdapterTier) => {
    if (tier === "pi_rpc") {
      return {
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
    }
    if (tier === "exec") {
      return {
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
        run_traces: true,
      };
    }
    return {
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
  };

  const discoverExternalSessions = async (): Promise<number> => {
    let added = 0;
    for (const adapter of adapters.list()) {
      for (const root of roots) {
        const discovered = await adapter.listSessions(root).catch(() => []);
        for (const item of discovered) {
          const existing = store.findSessionByNativeId(adapter.id, item.nativeSessionId);
          if (existing !== null) {
            continue;
          }
          const sessionId = `sess_${randomBase64Url(10)}`;
          const title = item.title ?? `${adapter.label} (${root.label})`;
          const log = hub.createSession({
            id: sessionId,
            title,
            status: "idle",
            agent: { id: adapter.id, label: adapter.label },
            context: defaultContextEntries(root),
            capabilities: defaultCapabilitiesForTier(adapter.tier),
          });
          const summary = log.getSummary();
          const row: StoredBridgeSession = {
            id: sessionId,
            title: summary.title,
            custom_title: false,
            derived_title: title,
            status: summary.status,
            archived: false,
            archived_at: null,
            agent: { id: adapter.id, label: adapter.label },
            root_id: root.id,
            cwd: item.cwd,
            native_session_id: item.nativeSessionId,
            native_cursor_id: null,
            context: summary.context ?? defaultContextEntries(root),
            capabilities: summary.capabilities ?? null,
            commands: [],
            options: [],
            epoch: summary.epoch,
            last_seq: 0,
            read_seq: 0,
            updated_at: item.updatedAt ?? summary.updated_at,
          };
          store.saveSession(row);
          added += 1;
        }
      }
    }
    return added;
  };

  if (options.discoverOnStart === true) {
    await discoverExternalSessions();
  }

  // Static PWA bundle handler (same-origin home backend mode)
  let staticHandler: StaticBundleHandler | null = null;
  if (config.web_dist_dir !== false) {
    const webDir = config.web_dist_dir ?? DEFAULT_WEB_DIST_DIR;
    if (existsSync(resolve(webDir, "index.html"))) {
      staticHandler = createStaticBundleHandler({
        rootDir: webDir,
        allowedConnectOrigins: config.allowed_connect_origins,
      });
    }
  }

  const allowedOrigins = createCorsOriginSet(config.allowed_origins);
  const publicOriginNormalized = normalizeAllowedOrigin(config.public_origin);
  if (publicOriginNormalized !== null) {
    allowedOrigins.add(publicOriginNormalized);
  }
  const getAllowedOriginList = (): string[] => Array.from(allowedOrigins);

  const authenticate = async (
    req: Request,
    requiredScope?: Scope,
    corsHeaders?: Record<string, string>,
  ): Promise<{ ok: true; device: AuthenticatedDevice } | { ok: false; response: Response }> => {
    const result = await devices.authenticateRequest(req, {
      allowedOrigins: getAllowedOriginList(),
      requiredScope,
    });
    if (!result.ok) {
      return {
        ok: false,
        response: sendProblem(result.problem, corsHeaders),
      };
    }
    return { ok: true, device: result.device };
  };

  const server = Bun.serve({
    hostname: bindHost,
    port: bindPort,
    idleTimeout: 255,
    async fetch(req: Request): Promise<Response> {
      const url = new URL(req.url);
      const pathname = url.pathname;
      const method = req.method.toUpperCase();

      if (method === "GET" && pathname === "/health") {
        return jsonResponse({ ok: true, protocol: USP_PROTOCOL_VERSION });
      }

      const corsHeaders = buildCorsHeaders(req, allowedOrigins);

      if (method === "OPTIONS" && pathname.startsWith(`${USP_BASE_PATH}/`)) {
        return handleCorsPreflight(req, allowedOrigins);
      }

      if (!pathname.startsWith(`${USP_BASE_PATH}/`)) {
        if (staticHandler !== null) {
          const staticRes = await staticHandler(req);
          if (staticRes !== null) {
            return staticRes;
          }
        }
        return problemResponse(
          404,
          "not_found",
          { detail: `Route not found: ${pathname}` },
          corsHeaders,
        );
      }

      const subPath = pathname.slice(USP_BASE_PATH.length);

      // -----------------------------------------------------------------------
      // POST /pair
      // -----------------------------------------------------------------------
      if (method === "POST" && subPath === "/pair") {
        let body: unknown;
        try {
          body = await req.json();
        } catch {
          return problemResponse(
            400,
            "invalid_request",
            { detail: "Request body must be valid JSON" },
            corsHeaders,
          );
        }
        const parsed = PairRequestSchema.safeParse(body);
        if (!parsed.success) {
          return problemResponse(
            400,
            "invalid_request",
            { title: "Invalid Pairing Request", detail: parsed.error.message },
            corsHeaders,
          );
        }
        if (parsed.data.credential === "cookie") {
          const originCheck = validateCookieOrigin(req, getAllowedOriginList());
          if (!originCheck.ok) {
            return sendProblem(originCheck.problem, corsHeaders);
          }
        }
        const exchanged = await devices.exchangePairingCode(parsed.data);
        if (!exchanged.ok) {
          return sendProblem(exchanged.problem, corsHeaders);
        }
        const extraHeaders: Record<string, string> = { ...(corsHeaders ?? {}) };
        if (exchanged.setCookieHeader !== undefined) {
          extraHeaders["Set-Cookie"] = exchanged.setCookieHeader;
        }
        return jsonResponse(exchanged.response, 200, extraHeaders);
      }

      // -----------------------------------------------------------------------
      // GET /info
      // -----------------------------------------------------------------------
      if (method === "GET" && subPath === "/info") {
        const auth = await authenticate(req, undefined, corsHeaders);
        if (!auth.ok) return auth.response;
        const hasAcp = config.agents.some((a) => a.tier === "acp");
        const hasPiRpc = config.agents.some((a) => a.tier === "pi_rpc");
        const info: InfoResponse = {
          protocol: USP_PROTOCOL_VERSION,
          backend_id: backendId,
          display_name: backendName,
          scopes: [...auth.device.scopes],
          capabilities: {
            default_busy_mode: "follow_up",
            steer: hasPiRpc,
            follow_up: true,
            stop: true,
            approvals: hasAcp,
            batch_approvals: hasAcp,
            questions: hasAcp || hasPiRpc,
            artifacts: true,
            push:
              config.push?.vapid_public_key !== undefined
                ? {
                    vapid_public_key: config.push.vapid_public_key,
                    sealed_previews: true,
                  }
                : false,
            presence: true,
            create_session: {
              agents: config.agents.map((a) => ({ id: a.id, label: a.label })),
              contexts: roots.map((r) => ({
                id: r.id,
                label: r.label,
                entries: defaultContextEntries(r),
              })),
              allow_title: true,
              allow_initial_message: true,
              handoff: true,
            },
            rename_session: true,
            archive_session: true,
            session_options: hasAcp || hasPiRpc,
            plans: hasAcp,
            wait_status: true,
            device_admin: true,
            run_traces: true,
            usage_summary: true,
          },
        };
        return jsonResponse(info, 200, corsHeaders);
      }

      // -----------------------------------------------------------------------
      // Device management
      // -----------------------------------------------------------------------
      if (method === "DELETE" && subPath === "/devices/current") {
        const auth = await authenticate(req, undefined, corsHeaders);
        if (!auth.ok) return auth.response;
        devices.revokeDevice(auth.device.device_id);
        pushRegistry.deleteForDevice(auth.device.device_id);
        presence.delete(auth.device.device_id);
        hub.closeStreamsForDevice(auth.device.device_id);
        const extraHeaders: Record<string, string> = { ...(corsHeaders ?? {}) };
        if (auth.device.credential === "cookie") {
          extraHeaders["Set-Cookie"] = buildClearCookieHeader();
        }
        return new Response(null, { status: 204, headers: extraHeaders });
      }

      if (method === "GET" && subPath === "/devices") {
        const auth = await authenticate(req, "admin", corsHeaders);
        if (!auth.ok) return auth.response;
        const list = devices.listDevices({ includeRevoked: false }).map((d) => ({
          ...d,
          current: d.device_id === auth.device.device_id,
        }));
        return jsonResponse({ devices: list }, 200, corsHeaders);
      }

      if (method === "POST" && subPath === "/devices/pairing-codes") {
        const auth = await authenticate(req, "admin", corsHeaders);
        if (!auth.ok) return auth.response;
        let body: unknown;
        try {
          body = await req.json();
        } catch {
          return problemResponse(
            400,
            "invalid_request",
            { detail: "Request body must be valid JSON" },
            corsHeaders,
          );
        }
        const parsed = CreatePairingCodeRequestSchema.safeParse(body);
        if (!parsed.success) {
          return problemResponse(
            400,
            "invalid_request",
            { title: "Invalid Pairing Code Request", detail: parsed.error.message },
            corsHeaders,
          );
        }
        const minted = await devices.mintPairingCodeForDevice(auth.device, {
          scopes: parsed.data.scopes,
          ttlMs:
            typeof parsed.data.ttl_seconds === "number"
              ? parsed.data.ttl_seconds * 1000
              : undefined,
        });
        if (!minted.ok) {
          return sendProblem(minted.problem, corsHeaders);
        }
        const publicBase = config.public_origin ?? `http://${bindHost}:${server.port}`;
        return jsonResponse(
          {
            code: minted.minted.code,
            pair_url: formatPairingUrl(publicBase, minted.minted.code),
            scopes: [...minted.minted.scopes],
            expires_at: minted.minted.expires_at,
          },
          201,
          corsHeaders,
        );
      }

      const deviceMatch = /^\/devices\/([^/]+)$/.exec(subPath);
      if (method === "DELETE" && deviceMatch?.[1] !== undefined) {
        const auth = await authenticate(req, "admin", corsHeaders);
        if (!auth.ok) return auth.response;
        const targetId = decodeURIComponent(deviceMatch[1]);
        const revoked = devices.revokeDevice(targetId);
        if (!revoked) {
          return problemResponse(
            404,
            "not_found",
            { title: "Device Not Found", detail: `Unknown device "${targetId}"` },
            corsHeaders,
          );
        }
        pushRegistry.deleteForDevice(targetId);
        presence.delete(targetId);
        hub.closeStreamsForDevice(targetId);
        return new Response(null, { status: 204, headers: corsHeaders });
      }

      // -----------------------------------------------------------------------
      // GET /sessions & POST /sessions (Daemon mode)
      // -----------------------------------------------------------------------
      if (method === "GET" && subPath === "/sessions") {
        const auth = await authenticate(req, "read", corsHeaders);
        if (!auth.ok) return auth.response;
        const includeArchived = url.searchParams.get("include_archived") === "true";
        const sessions = hub.listSessions().filter((s) => includeArchived || s.archived !== true);
        return jsonResponse({ sessions }, 200, corsHeaders);
      }

      if (method === "POST" && subPath === "/sessions") {
        const auth = await authenticate(req, "send", corsHeaders);
        if (!auth.ok) return auth.response;
        let body: unknown;
        try {
          body = await req.json();
        } catch {
          return problemResponse(
            400,
            "invalid_request",
            { detail: "Request body must be valid JSON" },
            corsHeaders,
          );
        }
        const parsed = CreateSessionRequestSchema.safeParse(body);
        if (!parsed.success) {
          return problemResponse(
            400,
            "invalid_request",
            { title: "Invalid Create Session Request", detail: parsed.error.message },
            corsHeaders,
          );
        }

        const reqData = parsed.data;
        const selectedAgentId = reqData.agent_id ?? config.agents[0]?.id;
        const selectedAgentCfg = config.agents.find((a) => a.id === selectedAgentId);
        if (selectedAgentCfg === undefined) {
          return problemResponse(
            400,
            "invalid_request",
            { title: "Unknown Agent", detail: `Unknown agent_id "${String(reqData.agent_id)}"` },
            corsHeaders,
          );
        }
        const selectedRootId = reqData.context_id ?? roots[0]?.id;
        const selectedRoot =
          selectedRootId !== undefined ? rootById.get(selectedRootId) : undefined;
        if (selectedRoot === undefined) {
          return problemResponse(
            400,
            "invalid_request",
            {
              title: "Unknown Context",
              detail: `Unknown context_id "${String(reqData.context_id)}"`,
            },
            corsHeaders,
          );
        }

        if (reqData.options !== undefined && Object.keys(reqData.options).length > 0) {
          const allowedCreationKeys = new Set(Object.keys(selectedAgentCfg.default_options ?? {}));
          for (const key of Object.keys(reqData.options)) {
            if (!allowedCreationKeys.has(key)) {
              return problemResponse(
                400,
                "invalid_request",
                { title: "Unknown Session Option", detail: `Unknown creation option "${key}"` },
                corsHeaders,
              );
            }
          }
        }

        const idemResult = await executeForAgent(
          {
            deviceId: auth.device.device_id,
            route: "POST /sessions",
            idempotencyKey: reqData.idempotency_key,
          },
          reqData,
          async () => {
            const adapter = adapters.get(selectedAgentCfg.id);
            if (adapter === null) {
              throw new Error(`Adapter "${selectedAgentCfg.id}" not registered`);
            }
            const sessionId = `sess_${randomBase64Url(10)}`;
            const defaultTitle =
              reqData.handoff !== undefined
                ? reqData.handoff.title
                : `${selectedAgentCfg.label} · ${selectedRoot.label}`;
            const customTitleInput = reqData.title?.trim() ?? "";
            const hasCustomTitle = customTitleInput.length > 0;
            const title = hasCustomTitle ? customTitleInput : defaultTitle;

            const adapterSession = await adapter
              .startSession({
                sessionId,
                root: selectedRoot,
                title,
                initialOptions: reqData.options,
              })
              .catch(notStarted);

            const log = hub.createSession({
              id: sessionId,
              title,
              customTitle: hasCustomTitle,
              status: "idle",
              agent: { id: selectedAgentCfg.id, label: selectedAgentCfg.label },
              context: defaultContextEntries(selectedRoot),
              capabilities: adapterSession.capabilities,
              commands: adapterSession.commands,
              sessionOptions:
                adapterSession.options.length > 0 ? adapterSession.options : undefined,
            });

            const summary = log.getSummary();
            store.saveSession({
              id: sessionId,
              title: summary.title,
              custom_title: hasCustomTitle,
              derived_title: defaultTitle,
              status: summary.status,
              archived: false,
              archived_at: null,
              agent: { id: selectedAgentCfg.id, label: selectedAgentCfg.label },
              root_id: selectedRoot.id,
              cwd: selectedRoot.realPath,
              native_session_id: adapterSession.nativeSessionId,
              native_cursor_id: null,
              context: summary.context ?? defaultContextEntries(selectedRoot),
              capabilities: summary.capabilities ?? null,
              commands: adapterSession.commands,
              options: adapterSession.options,
              epoch: summary.epoch,
              last_seq: summary.last_seq,
              read_seq: summary.read_seq,
              updated_at: summary.updated_at,
            });

            unusedSessions.add(sessionId);
            const liveEntry = attachLiveSession(sessionId, adapter.id, adapterSession);

            let initialMessageId: string | undefined;
            let initialRunId: string | undefined;
            const seedPrompt =
              reqData.handoff !== undefined
                ? formatHandoffSeedPrompt(reqData.handoff, reqData.initial_message)
                : reqData.initial_message !== undefined && reqData.initial_message.trim().length > 0
                  ? reqData.initial_message
                  : null;
            if (seedPrompt !== null) {
              initialMessageId = `msg_${randomBase64Url(10)}`;
              const input = {
                runId: `run_${randomBase64Url(10)}`,
                messageId: initialMessageId,
                idempotencyKey: reqData.idempotency_key,
                text: seedPrompt,
              };
              const record = (disposition?: MessageDisposition) =>
                recordUserMessage(
                  sessionId,
                  input,
                  [{ type: "text", text: seedPrompt }],
                  disposition,
                );
              try {
                const disposition = await sendToAgent(liveEntry, "prompt", input, record);
                if (disposition === "started") initialRunId = input.runId;
              } catch (err) {
                // The session exists, so the answer names it and its transcript tells the rest.
                record();
                recordFailure(sessionId, initialMessageId, err);
              }
            }

            return {
              status: 201,
              body: {
                session: log.getSummary(),
                ...(initialMessageId !== undefined ? { message_id: initialMessageId } : {}),
                ...(initialRunId !== undefined ? { run_id: initialRunId } : {}),
              },
            };
          },
        );

        if (idemResult.status === "conflict") {
          return sendProblem(idemResult.problem, corsHeaders);
        }
        if (idemResult.value.status >= 400) {
          return sendProblem(idemResult.value.body as ProblemDetails, corsHeaders);
        }
        return jsonResponse(idemResult.value.body, idemResult.value.status, corsHeaders);
      }

      // -----------------------------------------------------------------------
      // PATCH /sessions/:id (rename)
      // -----------------------------------------------------------------------
      const renameMatch = /^\/sessions\/([^/]+)$/.exec(subPath);
      if (method === "PATCH" && renameMatch?.[1] !== undefined) {
        const auth = await authenticate(req, "send", corsHeaders);
        if (!auth.ok) return auth.response;
        const sessionId = decodeURIComponent(renameMatch[1]);
        const log = hub.getSession(sessionId);
        if (log === null) {
          return problemResponse(
            404,
            "not_found",
            { title: "Session Not Found", detail: `Unknown session "${sessionId}"` },
            corsHeaders,
          );
        }
        let body: unknown;
        try {
          body = await req.json();
        } catch {
          return problemResponse(
            400,
            "invalid_request",
            { detail: "Request body must be valid JSON" },
            corsHeaders,
          );
        }
        const parsed = UpdateSessionRequestSchema.safeParse(body);
        if (!parsed.success) {
          return problemResponse(
            400,
            "invalid_request",
            { title: "Invalid Update Session Request", detail: parsed.error.message },
            corsHeaders,
          );
        }
        let nextTitle: string;
        let nextCustomTitle: boolean;
        if (parsed.data.title === null) {
          const existingRow = store.getSession(sessionId);
          const rootLabel =
            config.roots.find((r) => r.id === existingRow?.root_id)?.label ?? existingRow?.root_id;
          const fallbackTitle =
            existingRow !== null
              ? rootLabel
                ? `${existingRow.agent.label} · ${rootLabel}`
                : existingRow.agent.label
              : "Session";
          const derived = existingRow?.derived_title?.trim();
          nextTitle = derived && derived.length > 0 ? derived : fallbackTitle;
          nextCustomTitle = false;
        } else {
          const trimmedTitle = parsed.data.title.trim();
          if (trimmedTitle.length === 0) {
            return problemResponse(
              400,
              "invalid_request",
              { title: "Invalid Title", detail: "Session title must not be empty" },
              corsHeaders,
            );
          }
          nextTitle = trimmedTitle;
          nextCustomTitle = true;
        }
        const live = liveSessions.get(sessionId);
        if (live !== undefined) {
          await live.adapterSession.setTitle?.(nextTitle);
        }
        const summary = log.updateMetadata({
          title: nextTitle,
          customTitle: nextCustomTitle,
        });
        persistSessionRow(sessionId);
        return jsonResponse({ session: summary }, 200, corsHeaders);
      }

      // -----------------------------------------------------------------------
      // GET /attention & GET /events
      // -----------------------------------------------------------------------
      if (method === "GET" && subPath === "/attention") {
        const auth = await authenticate(req, "read", corsHeaders);
        if (!auth.ok) return auth.response;
        return jsonResponse(hub.getAttention(), 200, corsHeaders);
      }

      if (method === "GET" && subPath === "/events") {
        const auth = await authenticate(req, "read", corsHeaders);
        if (!auth.ok) return auth.response;
        return hub.openBackendStream({
          signal: req.signal,
          keepaliveIntervalMs,
          extraHeaders: corsHeaders,
          deviceId: auth.device.device_id,
        });
      }

      // -----------------------------------------------------------------------
      // POST /approvals/resolve
      // -----------------------------------------------------------------------
      if (method === "POST" && subPath === "/approvals/resolve") {
        const auth = await authenticate(req, "approve", corsHeaders);
        if (!auth.ok) return auth.response;
        let body: unknown;
        try {
          body = await req.json();
        } catch {
          return problemResponse(
            400,
            "invalid_request",
            { detail: "Request body must be valid JSON" },
            corsHeaders,
          );
        }
        const idemKey =
          typeof body === "object" &&
          body !== null &&
          typeof (body as Record<string, unknown>).idempotency_key === "string"
            ? ((body as Record<string, unknown>).idempotency_key as string)
            : null;
        if (idemKey === null) {
          const check = await hub.approvals.resolveBatch(body, {
            allowBatch: true,
            rejectAllowAlwaysInBatch: true,
            rejectHighRiskInBatch: true,
            resolvedBy: auth.device.device_id,
          });
          if (!check.ok) {
            return sendProblem(check.problem, corsHeaders);
          }
          return jsonResponse({ results: check.results }, 200, corsHeaders);
        }

        const idemResult = await idempotency.execute(
          {
            deviceId: auth.device.device_id,
            route: "POST /approvals/resolve",
            idempotencyKey: idemKey,
          },
          body,
          async () => {
            const resolved = await hub.approvals.resolveBatch(body, {
              allowBatch: true,
              rejectAllowAlwaysInBatch: true,
              rejectHighRiskInBatch: true,
              resolvedBy: auth.device.device_id,
            });
            if (!resolved.ok) {
              return { status: resolved.status, problem: resolved.problem };
            }
            return { status: 200 as const, body: { results: resolved.results } };
          },
        );
        if (idemResult.status === "conflict") {
          return sendProblem(idemResult.problem, corsHeaders);
        }
        if ("problem" in idemResult.value && idemResult.value.problem !== undefined) {
          return sendProblem(idemResult.value.problem, corsHeaders);
        }
        return jsonResponse(idemResult.value.body, idemResult.value.status, corsHeaders);
      }

      // -----------------------------------------------------------------------
      // GET /artifacts/:id
      // -----------------------------------------------------------------------
      const artifactMatch = /^\/artifacts\/([^/]+)$/.exec(subPath);
      if (method === "GET" && artifactMatch?.[1] !== undefined) {
        const auth = await authenticate(req, "read", corsHeaders);
        if (!auth.ok) return auth.response;
        const artifactId = decodeURIComponent(artifactMatch[1]);
        const artifact = store.getArtifact(artifactId);
        if (artifact === null) {
          return problemResponse(
            404,
            "not_found",
            { title: "Artifact Not Found", detail: `Unknown artifact "${artifactId}"` },
            corsHeaders,
          );
        }
        if (req.headers.get("if-none-match") === artifact.etag) {
          return new Response(null, {
            status: 304,
            headers: {
              ETag: artifact.etag,
              "Cache-Control": "private, max-age=31536000, immutable",
              ...(corsHeaders ?? {}),
            },
          });
        }
        const headers: Record<string, string> = {
          "Content-Type": artifact.metadata.mime_type,
          ETag: artifact.etag,
          "Cache-Control": "private, max-age=31536000, immutable",
          "X-Content-Type-Options": "nosniff",
          ...(corsHeaders ?? {}),
        };
        if (
          artifact.metadata.mime_type === "text/html" ||
          artifact.metadata.mime_type === "image/svg+xml"
        ) {
          headers["Content-Disposition"] = "attachment";
        }
        return new Response(Buffer.from(artifact.body), { status: 200, headers });
      }

      // -----------------------------------------------------------------------
      // Push subscriptions & presence
      // -----------------------------------------------------------------------
      if (method === "POST" && subPath === "/push/subscriptions") {
        const auth = await authenticate(req, "read", corsHeaders);
        if (!auth.ok) return auth.response;
        let body: unknown;
        try {
          body = await req.json();
        } catch {
          return problemResponse(
            400,
            "invalid_request",
            { detail: "Request body must be valid JSON" },
            corsHeaders,
          );
        }
        const parsed = PushSubscriptionRequestSchema.safeParse(body);
        if (!parsed.success) {
          return problemResponse(
            400,
            "invalid_request",
            { title: "Invalid Push Subscription", detail: parsed.error.message },
            corsHeaders,
          );
        }
        const record = pushRegistry.register(auth.device.device_id, parsed.data);
        return jsonResponse(
          {
            subscription_id: record.subscription_id,
            sealed_preview_enabled: record.preview_key !== null,
          },
          201,
          corsHeaders,
        );
      }

      const pushSubMatch = /^\/push\/subscriptions\/([^/]+)$/.exec(subPath);
      if (method === "DELETE" && pushSubMatch?.[1] !== undefined) {
        const auth = await authenticate(req, "read", corsHeaders);
        if (!auth.ok) return auth.response;
        const subId = decodeURIComponent(pushSubMatch[1]);
        const removed = pushRegistry.unregister(auth.device.device_id, subId);
        if (!removed) {
          return problemResponse(
            404,
            "not_found",
            { title: "Subscription Not Found", detail: `Unknown push subscription "${subId}"` },
            corsHeaders,
          );
        }
        return new Response(null, { status: 204, headers: corsHeaders });
      }

      if (method === "POST" && subPath === "/presence") {
        const auth = await authenticate(req, "read", corsHeaders);
        if (!auth.ok) return auth.response;
        let body: unknown;
        try {
          body = await req.json();
        } catch {
          return problemResponse(
            400,
            "invalid_request",
            { detail: "Request body must be valid JSON" },
            corsHeaders,
          );
        }
        const parsed = DevicePresenceRequestSchema.safeParse(body);
        if (!parsed.success) {
          return problemResponse(
            400,
            "invalid_request",
            { title: "Invalid Presence Request", detail: parsed.error.message },
            corsHeaders,
          );
        }
        const record = presence.update(auth.device.device_id, parsed.data);
        return jsonResponse(
          {
            device_id: record.device_id,
            state: record.state,
            session_id: record.session_id,
            expires_at: new Date(record.expires_at).toISOString(),
          },
          200,
          corsHeaders,
        );
      }

      // -----------------------------------------------------------------------
      // GET /usage (reads only the usage_rollup table)
      // -----------------------------------------------------------------------
      if (method === "GET" && subPath === "/usage") {
        const auth = await authenticate(req, "read", corsHeaders);
        if (!auth.ok) return auth.response;
        const daysParams = url.searchParams.getAll("days");
        const rawDays = daysParams[0];
        const days = rawDays === undefined ? USAGE_SUMMARY_DAYS_DEFAULT : Number(rawDays);
        if (
          daysParams.length > 1 ||
          (rawDays !== undefined && !/^[0-9]+$/.test(rawDays)) ||
          days < 1 ||
          days > USAGE_SUMMARY_DAYS_MAX
        ) {
          return problemResponse(
            400,
            "invalid_request",
            {
              title: "Invalid Usage Query",
              detail: `days must be a single integer from 1 to ${USAGE_SUMMARY_DAYS_MAX}`,
            },
            corsHeaders,
          );
        }
        const todayMs = Date.parse(`${new Date(now()).toISOString().slice(0, 10)}T00:00:00Z`);
        const to = new Date(todayMs).toISOString().slice(0, 10);
        const from = new Date(todayMs - (days - 1) * 86_400_000).toISOString().slice(0, 10);
        return jsonResponse(store.getUsageSummary(from, to), 200, corsHeaders);
      }

      // -----------------------------------------------------------------------
      // GET /sessions/:id/runs/:run_id/trace
      // -----------------------------------------------------------------------
      const runTraceMatch = /^\/sessions\/([^/]+)\/runs\/([^/]+)\/trace$/.exec(subPath);
      if (method === "GET" && runTraceMatch?.[1] !== undefined && runTraceMatch[2] !== undefined) {
        const auth = await authenticate(req, "read", corsHeaders);
        if (!auth.ok) return auth.response;
        const sessionId = decodeURIComponent(runTraceMatch[1]);
        const runId = decodeURIComponent(runTraceMatch[2]);
        const log = hub.getSession(sessionId);
        if (log === null) {
          return problemResponse(
            404,
            "not_found",
            { title: "Session Not Found", detail: `Unknown session "${sessionId}"` },
            corsHeaders,
          );
        }
        if (log.getCapabilities()?.run_traces === false) {
          return problemResponse(
            501,
            "capability_unsupported",
            {
              title: "Run Traces Unsupported",
              detail: "This session does not support run traces",
            },
            corsHeaders,
          );
        }
        const trace = store.getRunTrace(sessionId, runId);
        if (trace === null) {
          return problemResponse(
            404,
            "not_found",
            { title: "Run Trace Not Found", detail: `No trace recorded for run "${runId}"` },
            corsHeaders,
          );
        }
        return jsonResponse(trace, 200, corsHeaders);
      }

      // -----------------------------------------------------------------------
      // PUT /sessions/:id/options/:optionId
      // -----------------------------------------------------------------------
      const setOptionMatch = /^\/sessions\/([^/]+)\/options\/([^/]+)$/.exec(subPath);
      if (
        method === "PUT" &&
        setOptionMatch?.[1] !== undefined &&
        setOptionMatch[2] !== undefined
      ) {
        const auth = await authenticate(req, "send", corsHeaders);
        if (!auth.ok) return auth.response;
        const sessionId = decodeURIComponent(setOptionMatch[1]);
        const optionId = decodeURIComponent(setOptionMatch[2]);
        const log = hub.getSession(sessionId);
        if (log === null) {
          return problemResponse(
            404,
            "not_found",
            { title: "Session Not Found", detail: `Unknown session "${sessionId}"` },
            corsHeaders,
          );
        }
        if (log.getCapabilities()?.session_options === false) {
          return problemResponse(
            501,
            "capability_unsupported",
            {
              title: "Session Options Unsupported",
              detail: "This session's adapter does not support session options",
            },
            corsHeaders,
          );
        }
        let body: unknown;
        try {
          body = await req.json();
        } catch {
          return problemResponse(
            400,
            "invalid_request",
            { detail: "Request body must be valid JSON" },
            corsHeaders,
          );
        }
        const parsed = SetSessionOptionRequestSchema.safeParse(body);
        if (!parsed.success) {
          return problemResponse(
            400,
            "invalid_request",
            { title: "Invalid Option Value", detail: parsed.error.message },
            corsHeaders,
          );
        }

        const live = await ensureLiveSession(sessionId);
        const currentOptions: SessionOption[] =
          log.getSessionOptions() ?? live.adapterSession.options;
        const existingOpt = currentOptions.find((o) => o.id === optionId);
        if (existingOpt === undefined) {
          return problemResponse(
            404,
            "not_found",
            { title: "Option Not Found", detail: `Unknown option "${optionId}"` },
            corsHeaders,
          );
        }

        const val = parsed.data.value;
        if (existingOpt.type === "boolean" && typeof val !== "boolean") {
          return problemResponse(
            400,
            "invalid_request",
            {
              title: "Invalid Option Type",
              detail: `Option "${optionId}" requires a boolean value`,
            },
            corsHeaders,
          );
        }
        if (existingOpt.type === "select") {
          if (typeof val !== "string" || !existingOpt.choices.some((c) => c.value === val)) {
            return problemResponse(
              400,
              "invalid_request",
              {
                title: "Invalid Option Choice",
                detail: `Value "${String(val)}" is not a valid choice for "${optionId}"`,
              },
              corsHeaders,
            );
          }
        }

        try {
          const updated = (await live.adapterSession.setOption?.(optionId, val)) ?? currentOptions;
          log.setSessionOptions(updated, { changed_by: "user" });
          persistSessionRow(sessionId);
          return jsonResponse({ options: updated }, 200, corsHeaders);
        } catch (err) {
          return problemResponse(
            400,
            "invalid_request",
            {
              title: "Option Rejected",
              detail: err instanceof Error ? err.message : String(err),
            },
            corsHeaders,
          );
        }
      }

      // -----------------------------------------------------------------------
      // Per-session routes: /sessions/:id/<action>
      // -----------------------------------------------------------------------
      const sessionActionMatch = /^\/sessions\/([^/]+)\/([^/]+)$/.exec(subPath);
      if (sessionActionMatch?.[1] !== undefined && sessionActionMatch[2] !== undefined) {
        const sessionId = decodeURIComponent(sessionActionMatch[1]);
        const action = sessionActionMatch[2];
        const log = hub.getSession(sessionId);

        const requireSession = (): SessionEventLog | Response => {
          if (log === null) {
            return problemResponse(
              404,
              "not_found",
              { title: "Session Not Found", detail: `Unknown session "${sessionId}"` },
              corsHeaders,
            );
          }
          return log;
        };

        if (method === "GET" && action === "options") {
          const auth = await authenticate(req, "read", corsHeaders);
          if (!auth.ok) return auth.response;
          const s = requireSession();
          if (s instanceof Response) return s;
          if (s.getCapabilities()?.session_options === false) {
            return problemResponse(
              501,
              "capability_unsupported",
              {
                title: "Session Options Unsupported",
                detail: "This session's adapter does not support session options",
              },
              corsHeaders,
            );
          }
          let opts = s.getSessionOptions();
          if (opts === undefined) {
            const live = await ensureLiveSession(sessionId);
            opts = live.adapterSession.options;
          }
          return jsonResponse({ options: opts ?? [] }, 200, corsHeaders);
        }

        if (method === "POST" && action === "archive") {
          const auth = await authenticate(req, "send", corsHeaders);
          if (!auth.ok) return auth.response;
          const s = requireSession();
          if (s instanceof Response) return s;
          for (const appr of s.getPendingApprovals()) {
            await hub.approvals.withdrawApproval(appr.approval_id);
          }
          for (const q of s.getOpenQuestions()) {
            appendDurable(sessionId, "question.resolved", {
              session_id: sessionId,
              question_id: q.question_id,
              status: "withdrawn",
              resolved_at: new Date(now()).toISOString(),
            });
          }
          await closeLiveSession(sessionId);
          const summary = s.updateMetadata({
            archived: true,
            archivedAt: new Date(now()).toISOString(),
          });
          persistSessionRow(sessionId);
          return jsonResponse({ session: summary }, 200, corsHeaders);
        }

        if (method === "POST" && action === "restore") {
          const auth = await authenticate(req, "send", corsHeaders);
          if (!auth.ok) return auth.response;
          const s = requireSession();
          if (s instanceof Response) return s;
          const summary = s.updateMetadata({ archived: false, archivedAt: null });
          persistSessionRow(sessionId);
          return jsonResponse({ session: summary }, 200, corsHeaders);
        }

        if (method === "GET" && action === "events") {
          const auth = await authenticate(req, "read", corsHeaders);
          if (!auth.ok) return auth.response;
          const s = requireSession();
          if (s instanceof Response) return s;
          const stored = store.getSession(sessionId);
          if (
            stored !== null &&
            stored.native_session_id !== null &&
            stored.last_seq === 0 &&
            !liveSessions.has(sessionId)
          ) {
            await ensureLiveSession(sessionId).catch(() => {});
          }
          const streamRes = hub.openSessionStream(sessionId, req, {
            keepaliveIntervalMs,
            extraHeaders: corsHeaders,
            deviceId: auth.device.device_id,
          });
          if (streamRes === null) {
            return problemResponse(
              404,
              "not_found",
              { title: "Session Not Found", detail: `Unknown session "${sessionId}"` },
              corsHeaders,
            );
          }
          return streamRes;
        }

        if (method === "GET" && action === "history") {
          const auth = await authenticate(req, "read", corsHeaders);
          if (!auth.ok) return auth.response;
          const s = requireSession();
          if (s instanceof Response) return s;
          const rawBefore = url.searchParams.get("before_seq");
          const rawLimit = url.searchParams.get("limit");
          const parsed = HistoryQuerySchema.safeParse({
            ...(rawBefore !== null ? { before_seq: Number(rawBefore) } : {}),
            ...(rawLimit !== null ? { limit: Number(rawLimit) } : {}),
          });
          if (!parsed.success) {
            return problemResponse(
              400,
              "invalid_request",
              { title: "Invalid History Query", detail: parsed.error.message },
              corsHeaders,
            );
          }
          return jsonResponse(s.getHistory(parsed.data), 200, corsHeaders);
        }

        if (method === "POST" && action === "messages") {
          const auth = await authenticate(req, "send", corsHeaders);
          if (!auth.ok) return auth.response;
          const s = requireSession();
          if (s instanceof Response) return s;
          if (s.isArchived()) {
            return problemResponse(
              409,
              "invalid_request",
              {
                title: "Session Archived",
                detail: "Cannot send messages to an archived session; restore it first",
              },
              corsHeaders,
            );
          }
          let body: unknown;
          try {
            body = await req.json();
          } catch {
            return problemResponse(
              400,
              "invalid_request",
              { detail: "Request body must be valid JSON" },
              corsHeaders,
            );
          }
          const parsed = SendMessageRequestSchema.safeParse(body);
          if (!parsed.success) {
            return problemResponse(
              400,
              "invalid_request",
              { title: "Invalid Message Request", detail: parsed.error.message },
              corsHeaders,
            );
          }

          const msgData = parsed.data;
          if (msgData.mode === "steer" && s.getCapabilities()?.steer !== true) {
            return problemResponse(
              501,
              "capability_unsupported",
              {
                title: "Steer Unsupported",
                detail: "This session's adapter does not support mid-run steer",
              },
              corsHeaders,
            );
          }

          // Answers to open adapter questions are validated before anything is recorded. A replay
          // of an accepted answer finds the question gone and falls through to idempotency.
          let answer: Extract<QuestionAnswer, { ok: true }> | undefined;
          if (
            msgData.reply_to !== undefined &&
            liveSessions.get(sessionId)?.questionToElicitRequest.has(msgData.reply_to)
          ) {
            const question = s.getOpenQuestions().find((q) => q.question_id === msgData.reply_to);
            if (question !== undefined) {
              const resolved = resolveQuestionAnswer(question, msgData);
              if (!resolved.ok) {
                return problemResponse(
                  400,
                  "invalid_request",
                  { detail: resolved.detail },
                  corsHeaders,
                );
              }
              answer = resolved;
            }
          }

          const msgText =
            answer?.messageText ?? msgData.text ?? msgData.option_ids?.join(", ") ?? "";

          const idemResult = await executeForAgent(
            {
              deviceId: auth.device.device_id,
              route: `POST /sessions/${sessionId}/messages`,
              idempotencyKey: msgData.idempotency_key,
            },
            msgData,
            async () => {
              const buildUserParts = (
                messageId: string,
              ): {
                parts: Array<
                  { type: "text"; text: string } | { type: "artifact"; artifact_id: string }
                >;
                artifacts: ArtifactMetadata[];
              } => {
                const parts: Array<
                  { type: "text"; text: string } | { type: "artifact"; artifact_id: string }
                > = [];
                const artifacts: ArtifactMetadata[] = [];
                if (msgText.length > 0) {
                  parts.push({ type: "text", text: msgText });
                }
                for (const att of msgData.attachments ?? []) {
                  const artifactId = `art_${randomBase64Url(10)}`;
                  const bodyBytes = Buffer.from(att.data, "base64");
                  const etag = `"${createHash("sha256").update(bodyBytes).digest("hex").slice(0, 16)}"`;
                  const kind = att.mime_type.startsWith("image/")
                    ? "image"
                    : att.mime_type === "application/json"
                      ? "json"
                      : "text";
                  const metadata: ArtifactMetadata = {
                    artifact_id: artifactId,
                    message_id: messageId,
                    kind,
                    title: att.name,
                    mime_type: att.mime_type,
                    byte_size: bodyBytes.byteLength,
                    url: `${USP_BASE_PATH}/artifacts/${encodeURIComponent(artifactId)}`,
                    inline_safe: kind === "image" && bodyBytes.byteLength <= 1024 * 1024,
                  };
                  store.saveArtifact(sessionId, {
                    metadata,
                    body: new Uint8Array(bodyBytes),
                    etag,
                  });
                  artifacts.push(metadata);
                  parts.push({ type: "artifact", artifact_id: artifactId });
                }
                return {
                  parts: parts.length > 0 ? parts : [{ type: "text", text: "" }],
                  artifacts,
                };
              };

              // Answer an open question when reply_to matches a pending question
              if (msgData.reply_to !== undefined) {
                const live = liveSessions.get(sessionId);
                const elicitId = live?.questionToElicitRequest.get(msgData.reply_to);
                if (elicitId !== undefined && live !== undefined) {
                  const messageId = `msg_${randomBase64Url(10)}`;
                  const built = buildUserParts(messageId);
                  for (const art of built.artifacts) {
                    appendDurable(sessionId, "artifact.created", art);
                  }
                  appendDurable(sessionId, "message.created", {
                    message_id: messageId,
                    role: "user",
                    origin: "user",
                    idempotency_key: msgData.idempotency_key,
                    reply_to: msgData.reply_to,
                    ...(answer !== undefined && answer.optionIds.length > 0
                      ? { option_ids: answer.optionIds }
                      : {}),
                    ...(answer?.answers !== undefined ? { answers: answer.answers } : {}),
                    parts: built.parts,
                  });
                  live.questionToElicitRequest.delete(msgData.reply_to);
                  appendDurable(sessionId, "question.resolved", {
                    session_id: sessionId,
                    question_id: msgData.reply_to,
                    status: "answered",
                    answer_message_id: messageId,
                    resolved_by: auth.device.device_id,
                    resolved_at: new Date(now()).toISOString(),
                  });
                  await live.adapterSession.resolveQuestion?.(elicitId, {
                    optionIds: answer?.optionIds ?? [],
                    text: answer !== undefined ? answer.text : msgData.text,
                  });
                  return {
                    status: 202,
                    body: { message_id: messageId, disposition: "handled" as const },
                  };
                }
                // Never hand a stale answer to the agent as an ordinary prompt.
                return {
                  status: 409,
                  body: problemDetails(409, "question_closed", {
                    detail: `Question "${msgData.reply_to}" is not open`,
                  }),
                };
              }

              const hasActiveRun =
                s.getActiveRuns().length > 0 ||
                (liveSessions.get(sessionId)?.runPrompts.size ?? 0) > 0;
              const input = {
                runId: `run_${randomBase64Url(10)}`,
                messageId: `msg_${randomBase64Url(10)}`,
                idempotencyKey: msgData.idempotency_key,
                text: msgText,
              };
              const { messageId } = input;
              const record = (disposition?: MessageDisposition): void => {
                const built = buildUserParts(messageId);
                for (const art of built.artifacts) {
                  appendDurable(sessionId, "artifact.created", art);
                }
                recordUserMessage(sessionId, input, built.parts, disposition);
              };

              const liveBusy = hasActiveRun ? liveSessions.get(sessionId) : undefined;
              const method = !hasActiveRun
                ? "prompt"
                : msgData.mode === "steer" && liveBusy?.adapterSession.steer !== undefined
                  ? "steer"
                  : "followUp";
              if (hasActiveRun && liveBusy?.adapterSession[method] === undefined) {
                store.enqueueFollowUp({
                  session_id: sessionId,
                  message_id: messageId,
                  idempotency_key: msgData.idempotency_key,
                  text: msgText,
                  created_at: new Date(now()).toISOString(),
                });
                record("queued");
                return {
                  status: 202,
                  body: { message_id: messageId, disposition: "queued" as const },
                };
              }

              const live = liveBusy ?? (await ensureLiveSession(sessionId).catch(notStarted));
              try {
                const disposition = await sendToAgent(live, method, input, record);
                return {
                  status: 202,
                  body: {
                    message_id: messageId,
                    ...(disposition === "started" ? { run_id: input.runId } : {}),
                    disposition,
                  },
                };
              } catch (err) {
                if (err instanceof AgentUnavailableError) throw err;
                record();
                const problem = recordFailure(sessionId, messageId, err);
                return { status: problem.status, body: problem };
              }
            },
          );

          if (idemResult.status === "conflict") {
            return sendProblem(idemResult.problem, corsHeaders);
          }
          if (idemResult.value.status >= 400) {
            return sendProblem(idemResult.value.body as ProblemDetails, corsHeaders);
          }
          return jsonResponse(idemResult.value.body, idemResult.value.status, corsHeaders);
        }

        if (method === "POST" && action === "read") {
          const auth = await authenticate(req, "read", corsHeaders);
          if (!auth.ok) return auth.response;
          const s = requireSession();
          if (s instanceof Response) return s;
          let body: unknown;
          try {
            body = await req.json();
          } catch {
            return problemResponse(
              400,
              "invalid_request",
              { detail: "Request body must be valid JSON" },
              corsHeaders,
            );
          }
          const parsed = ReadCursorRequestSchema.safeParse(body);
          if (!parsed.success) {
            return problemResponse(
              400,
              "invalid_request",
              { title: "Invalid Read Cursor", detail: parsed.error.message },
              corsHeaders,
            );
          }
          const readSeq = s.advanceReadCursor(parsed.data.seq);
          store.updateReadSeq(sessionId, readSeq);
          return jsonResponse({ read_seq: readSeq }, 200, corsHeaders);
        }

        if (method === "POST" && action === "stop") {
          const auth = await authenticate(req, "send", corsHeaders);
          if (!auth.ok) return auth.response;
          const s = requireSession();
          if (s instanceof Response) return s;
          let body: unknown = {};
          try {
            const text = await req.text();
            if (text.trim().length > 0) body = JSON.parse(text);
          } catch {
            return problemResponse(
              400,
              "invalid_request",
              { detail: "Request body must be valid JSON" },
              corsHeaders,
            );
          }
          const parsed = StopRequestSchema.safeParse(body);
          if (!parsed.success) {
            return problemResponse(
              400,
              "invalid_request",
              { title: "Invalid Stop Request", detail: parsed.error.message },
              corsHeaders,
            );
          }
          const targetId = parsed.data.target_id;
          const idemResult = await idempotency.execute(
            {
              deviceId: auth.device.device_id,
              route: `POST /sessions/${sessionId}/stop`,
              idempotencyKey: parsed.data.idempotency_key,
            },
            parsed.data,
            async () => {
              if (targetId !== undefined && store.cancelFollowUp(sessionId, targetId)) {
                appendDurable(sessionId, "message.updated", {
                  message_id: targetId,
                  status: "canceled",
                });
                return { stopped: true };
              }

              const live = liveSessions.get(sessionId);
              if (live !== undefined) {
                await live.adapterSession.cancel(
                  targetId !== undefined
                    ? { toolCallId: targetId, messageId: targetId }
                    : undefined,
                );
              }
              for (const activeRun of s.getActiveRuns()) {
                if (
                  (targetId === undefined || activeRun.run_id === targetId) &&
                  !live?.runPrompts.has(activeRun.run_id)
                ) {
                  if (activeRun.wait !== undefined) {
                    s.setRunWait(activeRun.run_id, null);
                  }
                  appendDurable(sessionId, "run.finished", {
                    run_id: activeRun.run_id,
                    status: "stopped",
                  });
                }
              }
              if (targetId === undefined && s.getActiveRuns().length > 0) {
                for (const appr of s.getPendingApprovals()) {
                  await hub.approvals.withdrawApproval(appr.approval_id);
                }
              }
              return { stopped: true };
            },
          );
          if (idemResult.status === "conflict") {
            return sendProblem(idemResult.problem, corsHeaders);
          }
          return jsonResponse(idemResult.value, 200, corsHeaders);
        }

        if (method === "POST" && action === "retry") {
          const auth = await authenticate(req, "send", corsHeaders);
          if (!auth.ok) return auth.response;
          const s = requireSession();
          if (s instanceof Response) return s;
          let body: unknown;
          try {
            body = await req.json();
          } catch {
            return problemResponse(
              400,
              "invalid_request",
              { detail: "Request body must be valid JSON" },
              corsHeaders,
            );
          }
          const parsed = RetryWaitRequestSchema.safeParse(body);
          if (!parsed.success) {
            return problemResponse(
              400,
              "invalid_request",
              { title: "Invalid Retry Request", detail: parsed.error.message },
              corsHeaders,
            );
          }

          const idemResult = await idempotency.execute(
            {
              deviceId: auth.device.device_id,
              route: `POST /sessions/${sessionId}/retry`,
              idempotencyKey: parsed.data.idempotency_key,
            },
            parsed.data,
            async () => {
              const activeRuns = s.getActiveRuns();
              const waitingRun =
                parsed.data.run_id !== undefined
                  ? activeRuns.find((r) => r.run_id === parsed.data.run_id && r.wait !== undefined)
                  : activeRuns.find((r) => r.wait !== undefined);
              if (waitingRun === undefined) {
                return { status: 200, body: { retried: false } };
              }
              s.setRunWait(waitingRun.run_id, null);
              const live = liveSessions.get(sessionId);
              if (!live?.runPrompts.has(waitingRun.run_id)) {
                setTimeout(() => {
                  appendDurable(sessionId, "run.finished", {
                    run_id: waitingRun.run_id,
                    status: "completed",
                  });
                }, 10);
              }
              return { status: 200, body: { retried: true } };
            },
          );
          if (idemResult.status === "conflict") {
            return sendProblem(idemResult.problem, corsHeaders);
          }
          return jsonResponse(idemResult.value.body, idemResult.value.status, corsHeaders);
        }
      }

      // Unimplemented optional capability routes
      if (
        (method === "POST" && (subPath === "/search" || subPath === "/transcribe")) ||
        /^\/sessions\/[^/]+\/search$/.test(subPath) ||
        /^\/sessions\/[^/]+\/messages\/[^/]+(\/feedback)?$/.test(subPath)
      ) {
        const auth = await authenticate(req, "read", corsHeaders);
        if (!auth.ok) return auth.response;
        if (!hasScope(auth.device, "read")) {
          return problemResponse(403, "forbidden", { detail: "Insufficient scope" }, corsHeaders);
        }
        return problemResponse(
          501,
          "capability_unsupported",
          { detail: `Capability not supported on ${subPath}` },
          corsHeaders,
        );
      }

      return problemResponse(
        404,
        "not_found",
        { detail: `Unknown USP route: ${method} ${subPath}` },
        corsHeaders,
      );
    },
  });

  const serverUrl = `http://${bindHost}:${server.port}`;
  const publicOrigin = config.public_origin ?? serverUrl;
  allowedOrigins.add(new URL(serverUrl).origin);
  allowedOrigins.add(new URL(publicOrigin).origin);

  if (config.push?.vapid_public_key !== undefined && options.pushTransport !== undefined) {
    pushDispatcherRef = new PushDispatcher({
      registry: pushRegistry,
      transport: options.pushTransport,
      backendId,
      displayName: backendName,
      homeOrigin: publicOrigin,
      vapidPublicKey: config.push.vapid_public_key,
      vapidSubject: config.push.vapid_subject ?? "mailto:admin@example.com",
      sealedPreviews: true,
      presence,
    });
  }

  const idleIntervalMs = Math.max(1000, Math.min(30_000, Math.floor(idleTimeoutMs / 2)));
  const idleTimer = setInterval(() => {
    void checkIdleSessions();
  }, idleIntervalMs);

  return {
    url: serverUrl,
    port: server.port ?? bindPort,
    hostname: bindHost,
    config,
    roots,
    store,
    hub,
    devices,
    adapters,
    pushRegistry,
    presence,
    pushDispatcher: pushDispatcherRef,
    async mintPairingCode(mintOpts = {}) {
      const minted = await devices.mintPairingCode(mintOpts);
      const base = mintOpts.baseUrl ?? publicOrigin;
      return {
        ...minted,
        url: formatPairingUrl(base, minted.code),
      };
    },
    discoverExternalSessions,
    getLiveSession(sessionId: string) {
      return liveSessions.get(sessionId)?.adapterSession ?? null;
    },
    checkIdleSessions,
    async stop() {
      clearInterval(idleTimer);
      pushDispatcherRef?.shutdown();
      hub.closeAllStreams();
      // All at once: a signal to the process group ends every agent now, and none of them crashed.
      await Promise.all(Array.from(liveSessions.keys(), closeLiveSession));
      server.stop(true);
      store.close();
    },
  };
}
