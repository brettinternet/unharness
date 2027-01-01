import {
  buildResumeInstructions,
  FakeLiveVoiceProvider,
  LiveCallController,
} from "@unharness/live-voice";
import {
  type AgentIdentity,
  type CommandInfo,
  type CreateSessionCapability,
  HANDOFF_ARTIFACT_MIME_TYPE,
  type HandoffArtifact,
  LIVE_VOICE_CHANNEL,
  type SessionCapabilitiesOverride,
  type SessionContextEntry,
  type SessionOption,
} from "@unharness/protocol";
import type { SessionEventLog, UspSessionHub } from "@unharness/protocol/server";
import { buildMultiAgentSessionOptions, extractSessionOptionValues } from "./session-options";
import type { ReferenceSimulator } from "./simulator";
import type { ReferenceStore } from "./store";

export const NAMED_SCENARIOS = [
  "fast-stream",
  "long-thread",
  "approval-race",
  "plan-approval",
  "untrusted-provenance",
  "proactive-briefing",
  "offline-resume",
  "wait-and-errors",
  "multi-agent",
  "live-voice",
  "handoff",
] as const;

export interface MultiAgentProfile {
  agent: AgentIdentity;
  capabilities: SessionCapabilitiesOverride;
  commands: readonly CommandInfo[];
}

export const MULTI_AGENT_PROFILES = {
  pi: {
    agent: { id: "pi", label: "Pi" },
    capabilities: {
      default_busy_mode: "steer",
      steer: true,
      follow_up: true,
      stop: true,
      approvals: true,
      questions: true,
      plans: true,
      session_options: true,
    },
    commands: [
      { name: "status", description: "Show Pi session status" },
      { name: "new", description: "Start a fresh Pi context", args_hint: "[handoff note]" },
      { name: "diff", description: "Summarize current git diff" },
    ],
  },
  claude: {
    agent: { id: "claude", label: "Claude Code" },
    capabilities: {
      default_busy_mode: "follow_up",
      steer: false,
      follow_up: true,
      stop: true,
      approvals: true,
      questions: true,
      plans: true,
      session_options: true,
    },
    commands: [
      { name: "status", description: "Show Claude Code session status" },
      { name: "compact", description: "Compact earlier turns in this session" },
      { name: "review", description: "Review working tree changes" },
    ],
  },
} as const satisfies Record<string, MultiAgentProfile>;

export const MULTI_AGENT_CREATE_CAPABILITY: CreateSessionCapability = {
  agents: [MULTI_AGENT_PROFILES.pi.agent, MULTI_AGENT_PROFILES.claude.agent],
  contexts: [
    {
      id: "unharness",
      label: "unharness",
      entries: [
        { kind: "repo", value: "acme/unharness" },
        { kind: "branch", value: "main" },
        { kind: "host", value: "workstation.example.test" },
      ],
    },
    {
      id: "homelab",
      label: "homelab",
      entries: [
        { kind: "repo", value: "acme/homelab" },
        { kind: "branch", value: "ops" },
        { kind: "host", value: "nas.example.test" },
      ],
    },
  ],
  allow_title: true,
  allow_initial_message: true,
  handoff: true,
  options: [
    {
      id: "model",
      label: "Model",
      type: "select",
      category: "model",
      value: "sonnet",
      choices: [
        { value: "sonnet", label: "Sonnet 4" },
        { value: "opus", label: "Opus 4" },
        { value: "haiku", label: "Haiku 4" },
      ],
    },
    {
      id: "effort",
      label: "Effort",
      type: "select",
      category: "effort",
      value: "medium",
      choices: [
        { value: "low", label: "Low" },
        { value: "medium", label: "Medium" },
        { value: "high", label: "High" },
      ],
    },
    {
      id: "fast",
      label: "Fast mode",
      type: "boolean",
      category: "speed",
      value: false,
    },
  ],
};

export type ScenarioName = (typeof NAMED_SCENARIOS)[number];

export function isScenarioName(value: string): value is ScenarioName {
  return (NAMED_SCENARIOS as readonly string[]).includes(value);
}

export interface ScenarioSeedContext {
  hub: UspSessionHub;
  store: ReferenceStore;
  simulator: ReferenceSimulator;
  /** Advance the deterministic scenario clock and return its ISO timestamp. */
  tick: (stepMs?: number) => string;
}

const BASE_SCENARIO_TIME_MS = Date.parse("2026-12-14T15:00:00.000Z");
/** Deterministic future expiry so seeded pending approvals remain valid across runs. */
const FUTURE_APPROVAL_EXPIRES_AT = "2030-12-14T15:19:00.000Z";

function createPersistedSession(
  ctx: ScenarioSeedContext,
  options: {
    id: string;
    title: string;
    epoch: string;
    default?: boolean;
    durable?: boolean;
    archived?: boolean;
    archivedAt?: string;
    agent?: AgentIdentity;
    context?: readonly SessionContextEntry[];
    capabilities?: SessionCapabilitiesOverride;
    commands?: readonly CommandInfo[];
    sessionOptions?: readonly SessionOption[];
  },
): SessionEventLog {
  const session = ctx.hub.createSession({
    id: options.id,
    title: options.title,
    epoch: options.epoch,
    default: options.default,
    durable: options.durable,
    archived: options.archived,
    archivedAt: options.archivedAt,
    agent: options.agent,
    context: options.context,
    capabilities: options.capabilities,
    commands: options.commands,
    sessionOptions: options.sessionOptions,
  });
  const summary = session.getSummary();
  ctx.store.saveSession({
    id: summary.id,
    title: summary.title,
    status: summary.status,
    is_default: summary.default === true,
    is_durable: summary.durable === true,
    archived: summary.archived === true,
    archived_at: summary.archived_at ?? null,
    agent: summary.agent,
    context: summary.context,
    capabilities: summary.capabilities,
    commands: summary.commands,
    options:
      options.sessionOptions !== undefined
        ? extractSessionOptionValues(options.sessionOptions)
        : undefined,
    epoch: summary.epoch,
    last_seq: summary.last_seq,
    read_seq: summary.read_seq,
    updated_at: summary.updated_at,
  });
  return session;
}

function persistReadSeq(ctx: ScenarioSeedContext, session: SessionEventLog, seq: number): void {
  session.advanceReadCursor(seq);
  ctx.store.updateSessionReadSeq(session.id, session.getReadSeq());
}

/** Seed default development session when no named scenario is requested and DB is empty. */
export async function seedDefaultSession(ctx: ScenarioSeedContext): Promise<void> {
  const main = createPersistedSession(ctx, {
    id: "main",
    title: "Personal Assistant",
    epoch: "ep_default_main",
    default: true,
    durable: true,
  });

  ctx.simulator.appendDurable(
    main,
    "message.created",
    {
      message_id: "msg_welcome_01",
      role: "assistant",
      origin: "proactive",
      parts: [
        {
          type: "text",
          text: "Reference USP server ready. Send a message, try `/status` or `/new`, or start a named scenario.",
        },
      ],
    },
    { ts: ctx.tick() },
  );
  persistReadSeq(ctx, main, main.getLastSeq());
}

/**
 * `fast-stream`: High-throughput token streaming fixture (100 tokens/s) with Markdown blocks,
 * thinking deltas, tool calls, and a lazy artifact.
 */
async function seedFastStream(ctx: ScenarioSeedContext): Promise<void> {
  const main = createPersistedSession(ctx, {
    id: "main",
    title: "Fast Stream Benchmark",
    epoch: "ep_fast_stream",
    default: true,
  });

  ctx.simulator.appendDurable(
    main,
    "message.created",
    {
      message_id: "msg_fs_01",
      role: "user",
      origin: "user",
      disposition: "started",
      parts: [{ type: "text", text: "Stream a detailed performance report at 100 tokens/s." }],
    },
    { ts: ctx.tick() },
  );

  ctx.simulator.appendDurable(
    main,
    "run.started",
    {
      run_id: "run_fs_01",
      trigger: "user",
      model: "reference-fast-v0",
    },
    { ts: ctx.tick() },
  );

  ctx.simulator.appendDurable(
    main,
    "tool.started",
    {
      tool_call_id: "tool_fs_01",
      run_id: "run_fs_01",
      name: "metrics_collect",
      label: "Collect streaming metrics",
      args_preview: '{"target":"fast-stream","rate_tps":100}',
    },
    { ts: ctx.tick() },
  );

  const reportArtifact = await ctx.simulator.createArtifact(main, {
    artifact_id: "art_fs_01",
    run_id: "run_fs_01",
    kind: "markdown",
    title: "Fast Stream Trace Notes",
    mime_type: "text/markdown; charset=utf-8",
    body: [
      "# Fast Stream Trace Notes",
      "",
      "- Target cadence: 100 tokens/s (10 ms per token)",
      "- Frame budget: no main-thread task > 50 ms at 4x CPU throttle",
      "- Live deltas are never persisted in the durable event log",
      "",
      "```ts",
      "export const TARGET_TOKENS_PER_SEC = 100;",
      "```",
      "",
    ].join("\n"),
    ts: ctx.tick(),
  });

  ctx.simulator.appendDurable(
    main,
    "tool.completed",
    {
      tool_call_id: "tool_fs_01",
      run_id: "run_fs_01",
      status: "ok",
      summary: "Collected streaming benchmark profile",
      artifact_id: reportArtifact.artifact_id,
    },
    { ts: ctx.tick() },
  );

  ctx.simulator.appendDurable(
    main,
    "message.created",
    {
      message_id: "msg_fs_02",
      role: "assistant",
      origin: "user",
      parts: [
        { type: "thinking", text: "Assembling deterministic benchmark summary." },
        {
          type: "text",
          text: "Baseline trace ready. Send any message containing `fast-stream` to trigger a live 100 tokens/s stream.",
        },
        { type: "artifact", artifact_id: reportArtifact.artifact_id },
      ],
    },
    { ts: ctx.tick() },
  );

  ctx.simulator.appendDurable(
    main,
    "run.finished",
    {
      run_id: "run_fs_01",
      status: "completed",
      usage: {
        input_tokens: 42,
        output_tokens: 120,
        cache_read_tokens: 24,
        cache_write_tokens: 8,
        cost_usd: 0.0014,
        duration_ms: 1450,
        model_id: "reference-fast-v0",
        thinking_level: "medium",
        tool_calls_count: 1,
        budget_remaining_usd: 4.9986,
      },
    },
    { ts: ctx.tick() },
  );

  ctx.store.saveRunTrace(main.id, {
    run_id: "run_fs_01",
    trace_id: "trace_fs_01",
    truncated: false,
    spans: [
      {
        span_id: "span_fs_01_root",
        kind: "chat",
        name: "reference-fast-v0",
        started_at: "2026-12-14T15:00:02.000Z",
        duration_ms: 1450,
        usage: {
          input_tokens: 42,
          output_tokens: 120,
          cache_read_tokens: 24,
          cache_write_tokens: 8,
          cost_usd: 0.0014,
          duration_ms: 1450,
          model_id: "reference-fast-v0",
          thinking_level: "medium",
          tool_calls_count: 1,
          budget_remaining_usd: 4.9986,
        },
        status: "ok",
      },
      {
        span_id: "span_fs_01_tool",
        parent_span_id: "span_fs_01_root",
        kind: "execute_tool",
        name: "benchmark_report",
        started_at: "2026-12-14T15:00:02.350Z",
        duration_ms: 210,
        status: "ok",
      },
    ],
  });

  persistReadSeq(ctx, main, main.getLastSeq());
}

/**
 * `long-thread`: 2,000 durable events in `main` (for bounded DOM & history paging E2E),
 * spanning messages, tools, deep subagents, artifacts, and context markers.
 */
async function seedLongThread(ctx: ScenarioSeedContext): Promise<void> {
  const main = createPersistedSession(ctx, {
    id: "main",
    title: "Long Thread (2,000 events)",
    epoch: "ep_long_thread",
    default: true,
  });

  const work = createPersistedSession(ctx, {
    id: "work",
    title: "Work Notes",
    epoch: "ep_long_thread_work",
  });

  ctx.simulator.appendDurable(
    work,
    "message.created",
    {
      message_id: "msg_work_01",
      role: "assistant",
      origin: "proactive",
      parts: [{ type: "text", text: "Secondary session ready for multi-session checks." }],
    },
    { ts: ctx.tick() },
  );
  persistReadSeq(ctx, work, work.getLastSeq());

  // Create one lazy artifact up front (1 event), then 399 structured turns * 5 events = 1,995 events,
  // plus 4 marker/summary events = exactly 2,000 durable events in `main`.
  const sampleArtifact = await ctx.simulator.createArtifact(main, {
    artifact_id: "art_lt_0001",
    kind: "markdown",
    title: "Archived Thread Digest",
    mime_type: "text/markdown; charset=utf-8",
    body: "# Archived Thread Digest\n\nThis lazy artifact verifies that history replay keeps inline previews <= 4 KiB while serving full bodies on demand.\n",
    ts: ctx.tick(),
  });

  const totalTurns = 399;
  for (let turn = 1; turn <= totalTurns; turn += 1) {
    const id = String(turn).padStart(4, "0");
    ctx.simulator.appendDurable(
      main,
      "message.created",
      {
        message_id: `msg_lt_u_${id}`,
        role: "user",
        origin: "user",
        disposition: "started",
        parts: [{ type: "text", text: `Turn ${turn}: check status item #${turn}.` }],
      },
      { ts: ctx.tick() },
    );

    ctx.simulator.appendDurable(
      main,
      "run.started",
      {
        run_id: `run_lt_${id}`,
        trigger: "user",
        model: "reference-sim-v0",
      },
      { ts: ctx.tick() },
    );

    if (turn % 50 === 0) {
      ctx.simulator.appendDurable(
        main,
        "marker.created",
        {
          marker_id: `mrk_lt_${id}`,
          kind: "context_compacted",
          label: `Compacted turns 1..${turn}`,
        },
        { ts: ctx.tick() },
      );
    } else {
      ctx.simulator.appendDurable(
        main,
        "tool.completed",
        {
          tool_call_id: `tool_lt_${id}`,
          run_id: `run_lt_${id}`,
          status: "ok",
          summary: `Verified item #${turn}`,
        },
        { ts: ctx.tick() },
      );
    }

    ctx.simulator.appendDurable(
      main,
      "message.created",
      {
        message_id: `msg_lt_a_${id}`,
        role: "assistant",
        origin: "user",
        parts:
          turn === totalTurns
            ? [
                { type: "text", text: `Completed turn ${turn}. Digest attached.` },
                { type: "artifact", artifact_id: sampleArtifact.artifact_id },
              ]
            : [{ type: "text", text: `Item #${turn} is healthy and up to date.` }],
      },
      { ts: ctx.tick() },
    );

    ctx.simulator.appendDurable(
      main,
      "run.finished",
      {
        run_id: `run_lt_${id}`,
        status: "completed",
      },
      { ts: ctx.tick() },
    );
  }

  // Add 4 final durable events to reach exactly 2,000 events.
  ctx.simulator.appendDurable(
    main,
    "marker.created",
    {
      marker_id: "mrk_lt_final_reset",
      kind: "context_reset",
      label: "Fresh context window after 399 turns",
    },
    { ts: ctx.tick() },
  );
  ctx.simulator.appendDurable(
    main,
    "subagent.started",
    {
      run_id: "run_lt_0399",
      subagent_id: "sub_lt_final",
      label: "Archive indexer",
      tier: "deep",
      model: "reference-deep-v0",
    },
    { ts: ctx.tick() },
  );
  ctx.simulator.appendDurable(
    main,
    "subagent.completed",
    {
      run_id: "run_lt_0399",
      subagent_id: "sub_lt_final",
      status: "ok",
      summary: "Indexed 2,000 durable events",
      artifact_id: sampleArtifact.artifact_id,
    },
    { ts: ctx.tick() },
  );
  ctx.simulator.appendDurable(
    main,
    "message.created",
    {
      message_id: "msg_lt_summary",
      role: "assistant",
      origin: "proactive",
      parts: [{ type: "text", text: "Long thread fixture ready with 2,000 durable events." }],
    },
    { ts: ctx.tick() },
  );

  persistReadSeq(ctx, main, main.getLastSeq() - 5);
}

/**
 * `approval-race`: Demonstrates all three approval execution models, host/warning badges,
 * and cross-device atomic resolution races.
 */
async function seedApprovalRace(ctx: ScenarioSeedContext): Promise<void> {
  const main = createPersistedSession(ctx, {
    id: "main",
    title: "Approval Race",
    epoch: "ep_approval_race",
    default: true,
    durable: true,
  });

  ctx.simulator.appendDurable(
    main,
    "message.created",
    {
      message_id: "msg_ar_01",
      role: "user",
      origin: "user",
      disposition: "started",
      parts: [
        {
          type: "text",
          text: "Prepare the calendar block, email to Pat, and staging release for approval.",
        },
      ],
    },
    { ts: ctx.tick() },
  );

  // Model 1: Direct host execution (`approval_id`, no `run_id`)
  ctx.tick();
  await ctx.simulator.requestApproval(
    {
      session_id: main.id,
      approval_id: "appr_direct_01",
      tool_name: "calendar_block",
      args: {
        title: "Deep work block",
        start: "2026-12-14T16:00:00Z",
        duration_minutes: 60,
      },
      title: "Block 60 minutes on home calendar",
      risk: "normal",
      host_badge: "home",
      warnings: [],
      expires_at: FUTURE_APPROVAL_EXPIRES_AT,
      options: [
        { id: "allow", label: "Allow once", kind: "allow_once" },
        { id: "deny", label: "Deny", kind: "reject_once" },
      ],
    },
    "direct_host",
  );

  // Model 2: Single-use grant consumed by an exact retry run
  ctx.tick();
  await ctx.simulator.requestApproval(
    {
      session_id: main.id,
      approval_id: "appr_grant_01",
      tool_name: "mail_send",
      args: {
        to: ["pat@example.com"],
        subject: "Thursday schedule confirmation",
        body: "Hi Pat, confirming our 14:00 UTC meeting on Thursday.",
      },
      title: "Send email to pat@example.com",
      risk: "high",
      host_badge: "work",
      warnings: ["CROSS-HOST WARNING", "EXTERNAL RECIPIENT"],
      expires_at: FUTURE_APPROVAL_EXPIRES_AT,
      options: [
        { id: "send", label: "Send", kind: "allow_once" },
        { id: "deny", label: "Don't send", kind: "reject_once" },
      ],
    },
    "single_use_grant",
  );

  // Model 3: Resuming a paused run (`run_paused_01` stays active until approval resolves)
  ctx.simulator.appendDurable(
    main,
    "run.started",
    {
      run_id: "run_paused_01",
      trigger: "user",
      model: "reference-sim-v0",
    },
    { ts: ctx.tick() },
  );

  ctx.tick();
  await ctx.simulator.requestApproval(
    {
      session_id: main.id,
      approval_id: "appr_resume_01",
      tool_name: "deploy_release",
      args: {
        environment: "staging",
        version: "2026.12.14",
        rollback_on_error: true,
      },
      title: "Deploy release 2026.12.14 to staging",
      risk: "high",
      host_badge: "prod",
      warnings: ["DESTRUCTIVE ACTION"],
      expires_at: FUTURE_APPROVAL_EXPIRES_AT,
      options: [
        { id: "deploy", label: "Deploy", kind: "allow_once" },
        { id: "deny", label: "Cancel", kind: "reject_once" },
      ],
      run_id: "run_paused_01",
    },
    "resume_paused_run",
  );
}

/**
 * `plan-approval`: Demonstrates the `propose_plan` convention — an ordinary content-bound
 * approval whose `args.steps` array binds every step's tool name and exact arguments under
 * the single existing `action_hash`.
 */
async function seedPlanApproval(ctx: ScenarioSeedContext): Promise<void> {
  const main = createPersistedSession(ctx, {
    id: "main",
    title: "Plan Approval",
    epoch: "ep_plan_approval",
    default: true,
    durable: true,
  });

  ctx.simulator.appendDurable(
    main,
    "message.created",
    {
      message_id: "msg_plan_01",
      role: "user",
      origin: "user",
      disposition: "started",
      parts: [
        {
          type: "text",
          text: "Prepare a release plan to update CHANGELOG.md, tag v2.4.0, and notify #ops.",
        },
      ],
    },
    { ts: ctx.tick() },
  );

  ctx.tick();
  await ctx.simulator.requestApproval(
    {
      session_id: main.id,
      approval_id: "appr_plan_01",
      tool_name: "propose_plan",
      args: {
        steps: [
          {
            tool_name: "file_write",
            args: {
              path: "CHANGELOG.md",
              content: "## v2.4.0\n- Add plan approvals and provenance banners\n",
            },
          },
          {
            tool_name: "git_tag",
            args: {
              tag: "v2.4.0",
              message: "Release v2.4.0",
            },
          },
          {
            tool_name: "slack_post",
            args: {
              channel: "#ops",
              text: "Release v2.4.0 is tagged and ready for staging verification.",
            },
          },
        ],
      },
      title: "Run 3-step release plan (v2.4.0)",
      risk: "normal",
      host_badge: "work",
      warnings: [],
      expires_at: FUTURE_APPROVAL_EXPIRES_AT,
      options: [
        { id: "approve_plan", label: "Approve plan", kind: "allow_once" },
        { id: "deny", label: "Cancel", kind: "reject_once" },
      ],
    },
    "direct_host",
  );

  // Seed an active session-level plan matching the 3-step release plan so the golden
  // `plan-approval` stream and snapshot exercise non-null plan restoration.
  ctx.simulator.setPlan(main, {
    plan_id: "plan_release_01",
    title: "Release v2.4.0",
    entries: [
      {
        id: "step_1",
        content: "Update CHANGELOG.md for v2.4.0",
        status: "in_progress",
        priority: "high",
      },
      { id: "step_2", content: "Tag v2.4.0 in git", status: "pending", priority: "high" },
      { id: "step_3", content: "Notify #ops after tagging", status: "pending", priority: "medium" },
    ],
    updated_at: ctx.tick(),
  });
}

/**
 * `untrusted-provenance`: Demonstrates an approval requested after reading untrusted external
 * content, carrying optional `provenance` display metadata outside `action_hash`.
 */
async function seedUntrustedProvenance(ctx: ScenarioSeedContext): Promise<void> {
  const main = createPersistedSession(ctx, {
    id: "main",
    title: "Untrusted Provenance",
    epoch: "ep_untrusted_provenance",
    default: true,
    durable: true,
  });

  ctx.simulator.appendDurable(
    main,
    "message.created",
    {
      message_id: "msg_prov_01",
      role: "user",
      origin: "user",
      disposition: "started",
      parts: [
        {
          type: "text",
          text: "Review the latest vendor invoice email and prepare any follow-up.",
        },
      ],
    },
    { ts: ctx.tick() },
  );

  ctx.tick();
  await ctx.simulator.requestApproval(
    {
      session_id: main.id,
      approval_id: "appr_untrusted_01",
      tool_name: "mail_send",
      args: {
        to: ["billing@external.example.com"],
        subject: "Invoice #4821 wire transfer confirmation",
        body: "Confirming updated bank routing details per your message.",
      },
      title: "Send email to billing@external.example.com",
      risk: "high",
      host_badge: "work",
      warnings: ["EXTERNAL RECIPIENT"],
      provenance: {
        integrity: "untrusted",
        confidentiality: "restricted",
        sources: ["mail:vendor@external.example.com", "web:https://invoice.example.test/4821"],
      },
      expires_at: FUTURE_APPROVAL_EXPIRES_AT,
      options: [
        { id: "send", label: "Send", kind: "allow_once" },
        { id: "deny", label: "Don't send", kind: "reject_once" },
      ],
    },
    "direct_host",
  );
}

/**
 * `proactive-briefing`: Unsolicited scheduled briefing with deep subagent, email draft artifact,
 * open question, and secondary proactive alerts session.
 */
async function seedProactiveBriefing(ctx: ScenarioSeedContext): Promise<void> {
  const main = createPersistedSession(ctx, {
    id: "main",
    title: "Morning Briefing",
    epoch: "ep_proactive_briefing",
    default: true,
    durable: true,
  });

  const alerts = createPersistedSession(ctx, {
    id: "alerts",
    title: "Proactive Alerts",
    epoch: "ep_proactive_alerts",
    durable: true,
  });

  // Scheduled briefing run on `main`
  ctx.simulator.appendDurable(
    main,
    "run.started",
    {
      run_id: "run_pb_01",
      trigger: "schedule",
      model: "reference-sim-v0",
    },
    { ts: ctx.tick() },
  );

  ctx.simulator.appendDurable(
    main,
    "subagent.started",
    {
      run_id: "run_pb_01",
      subagent_id: "sub_pb_01",
      label: "Inbox & calendar triage",
      tier: "deep",
      model: "reference-deep-v0",
    },
    { ts: ctx.tick() },
  );

  ctx.simulator.appendDurable(
    main,
    "tool.started",
    {
      tool_call_id: "tool_pb_01",
      run_id: "run_pb_01",
      subagent_id: "sub_pb_01",
      name: "calendar_digest",
      label: "Read today's calendar",
      args_preview: '{"date":"2026-12-14"}',
    },
    { ts: ctx.tick() },
  );

  ctx.simulator.appendDurable(
    main,
    "tool.completed",
    {
      tool_call_id: "tool_pb_01",
      run_id: "run_pb_01",
      status: "ok",
      summary: "Found 3 meetings and 1 afternoon conflict",
    },
    { ts: ctx.tick() },
  );

  const draft = await ctx.simulator.createArtifact(main, {
    artifact_id: "art_pb_draft_01",
    run_id: "run_pb_01",
    kind: "draft",
    title: "Reply to Pat about afternoon conflict",
    mime_type: "text/plain; charset=utf-8",
    body: "Hi Pat,\n\nCould we move our 14:00 UTC sync to 15:30 UTC today?\n\nThanks,\nAlex",
    draft: {
      channel: "email",
      to: "pat@example.com",
      subject: "Moving today's 14:00 UTC sync",
    },
    ts: ctx.tick(),
  });

  ctx.simulator.appendDurable(
    main,
    "subagent.completed",
    {
      run_id: "run_pb_01",
      subagent_id: "sub_pb_01",
      status: "ok",
      summary: "Prepared morning briefing and conflict reschedule draft",
      artifact_id: draft.artifact_id,
    },
    { ts: ctx.tick() },
  );

  ctx.simulator.appendDurable(
    main,
    "message.created",
    {
      message_id: "msg_pb_01",
      role: "assistant",
      origin: "schedule",
      parts: [
        {
          type: "text",
          text: "## Morning Briefing\n\n- 10:00 UTC: Design review\n- 14:00 UTC: Conflict between Team Sync and Pat's 1:1\n- Drafted a reschedule email for Pat.",
        },
        { type: "artifact", artifact_id: draft.artifact_id },
      ],
    },
    { ts: ctx.tick() },
  );

  ctx.simulator.requestQuestion(main, {
    question_id: "q_pb_01",
    run_id: "run_pb_01",
    prompt: "How should we resolve the 14:00 UTC calendar conflict?",
    options: [
      { id: "move_pat", label: "Move Pat's 1:1 to 15:30 UTC" },
      { id: "skip_sync", label: "Skip Team Sync and send notes" },
    ],
    allow_text: true,
    ts: ctx.tick(),
  });

  ctx.simulator.appendDurable(
    main,
    "run.finished",
    {
      run_id: "run_pb_01",
      status: "completed",
      usage: {
        input_tokens: 180,
        output_tokens: 95,
        cache_read_tokens: 120,
        cost_usd: 0.0032,
        duration_ms: 2800,
        model_id: "reference-sim-v0",
        thinking_level: "high",
        tool_calls_count: 2,
        budget_remaining_usd: 4.9968,
      },
    },
    { ts: ctx.tick() },
  );

  ctx.store.saveRunTrace(main.id, {
    run_id: "run_pb_01",
    trace_id: "trace_pb_01",
    truncated: false,
    spans: [
      {
        span_id: "span_pb_01_root",
        kind: "chat",
        name: "reference-sim-v0",
        started_at: "2026-12-14T15:00:01.000Z",
        duration_ms: 2800,
        usage: {
          input_tokens: 180,
          output_tokens: 95,
          cache_read_tokens: 120,
          cost_usd: 0.0032,
          duration_ms: 2800,
          model_id: "reference-sim-v0",
          thinking_level: "high",
          tool_calls_count: 2,
          budget_remaining_usd: 4.9968,
        },
        status: "ok",
      },
      {
        span_id: "span_pb_01_memory",
        parent_span_id: "span_pb_01_root",
        kind: "memory.recall",
        name: "calendar_preferences",
        started_at: "2026-12-14T15:00:01.120Z",
        duration_ms: 85,
        status: "ok",
      },
      {
        span_id: "span_pb_01_tool_1",
        parent_span_id: "span_pb_01_root",
        kind: "execute_tool",
        name: "calendar.list_events",
        started_at: "2026-12-14T15:00:01.300Z",
        duration_ms: 420,
        status: "ok",
      },
      {
        span_id: "span_pb_01_subagent",
        parent_span_id: "span_pb_01_root",
        kind: "invoke_agent",
        name: "draft_reschedule_email",
        started_at: "2026-12-14T15:00:01.900Z",
        duration_ms: 680,
        usage: {
          input_tokens: 60,
          output_tokens: 40,
          duration_ms: 680,
          model_id: "reference-fast-v0",
        },
        status: "ok",
      },
    ],
  });

  // Unsolicited proactive alert on `alerts` session
  await ctx.simulator.emitProactiveEvent(alerts, {
    runId: "run_pb_alert_01",
    messageId: "msg_pb_alert_01",
    trigger: "event",
    origin: "proactive",
    text: "Proactive alert: Backup job on home-nas completed with 0 warnings.",
    ts: ctx.tick(),
  });
}

/**
 * `offline-resume`: Multi-turn log with unread tail + active streaming partial + active tool
 * progress to exercise `Last-Event-ID` replay, epoch-mismatch snapshot fallback, and live resume.
 */
async function seedOfflineResume(ctx: ScenarioSeedContext): Promise<void> {
  const main = createPersistedSession(ctx, {
    id: "main",
    title: "Offline Resume",
    epoch: "ep_offline_resume",
    default: true,
  });

  // Seed 4 completed turns (4 * 4 = 16 durable events)
  for (let i = 1; i <= 4; i += 1) {
    const id = String(i).padStart(2, "0");
    ctx.simulator.appendDurable(
      main,
      "message.created",
      {
        message_id: `msg_or_u_${id}`,
        role: "user",
        origin: "user",
        disposition: "started",
        parts: [{ type: "text", text: `Offline checkpoint prompt #${i}` }],
      },
      { ts: ctx.tick() },
    );
    ctx.simulator.appendDurable(
      main,
      "run.started",
      {
        run_id: `run_or_${id}`,
        trigger: "user",
        model: "reference-sim-v0",
      },
      { ts: ctx.tick() },
    );
    ctx.simulator.appendDurable(
      main,
      "message.created",
      {
        message_id: `msg_or_a_${id}`,
        role: "assistant",
        origin: "user",
        parts: [{ type: "text", text: `Checkpoint #${i} recorded cleanly.` }],
      },
      { ts: ctx.tick() },
    );
    ctx.simulator.appendDurable(
      main,
      "run.finished",
      {
        run_id: `run_or_${id}`,
        status: "completed",
      },
      { ts: ctx.tick() },
    );
  }

  // Seed an active in-progress run (events 17..19) with live partial + tool progress
  ctx.simulator.appendDurable(
    main,
    "message.created",
    {
      message_id: "msg_or_u_05",
      role: "user",
      origin: "user",
      disposition: "started",
      parts: [{ type: "text", text: "Continue syncing while my phone is offline." }],
    },
    { ts: ctx.tick() },
  );
  ctx.simulator.appendDurable(
    main,
    "run.started",
    {
      run_id: "run_or_05",
      trigger: "user",
      model: "reference-sim-v0",
    },
    { ts: ctx.tick() },
  );
  ctx.simulator.appendDurable(
    main,
    "tool.started",
    {
      tool_call_id: "tool_or_05",
      run_id: "run_or_05",
      name: "sync_notes",
      label: "Sync offline notes",
      args_preview: '{"since_seq":10}',
    },
    { ts: ctx.tick() },
  );

  // Set read cursor behind the tail so unread_count > 0
  persistReadSeq(ctx, main, 10);

  // Active live state (sent on connect/resume before replay.complete, never persisted as durable)
  main.emitMessagePartial({
    run_id: "run_or_05",
    message_id: "msg_or_a_05",
    parts: [
      { type: "thinking", text: "Reconciling missed offline updates." },
      { type: "text", text: "Syncing notes while offline: 3 of 5 folders processed..." },
    ],
  });
  main.emitToolProgress({
    run_id: "run_or_05",
    tool_call_id: "tool_or_05",
    text: "Processed 3/5 note folders",
  });
}

/**
 * `wait-and-errors`: Multi-session scenario for provider wait states (`rate_limit`,
 * `quota_reset`, `retry_backoff`) and actionable session/agent-health errors (`auth_required`).
 */
async function seedWaitAndErrors(ctx: ScenarioSeedContext): Promise<void> {
  const main = createPersistedSession(ctx, {
    id: "main",
    title: "Personal Assistant",
    epoch: "ep_wait_errors_main",
    default: true,
    durable: true,
  });

  ctx.simulator.appendDurable(
    main,
    "message.created",
    {
      message_id: "msg_we_01",
      role: "assistant",
      origin: "proactive",
      parts: [
        {
          type: "text",
          text: "Wait and error scenario ready. Send `wait-rate-limit`, `wait-quota-reset`, or `wait-retry-backoff` to simulate provider waits.",
        },
      ],
    },
    { ts: ctx.tick() },
  );
  persistReadSeq(ctx, main, main.getLastSeq());

  const agentAuth = createPersistedSession(ctx, {
    id: "agent-auth",
    title: "Signed-out Agent",
    epoch: "ep_wait_errors_auth",
  });

  ctx.simulator.appendDurable(
    agentAuth,
    "message.created",
    {
      message_id: "msg_we_auth_01",
      role: "assistant",
      origin: "proactive",
      parts: [
        {
          type: "text",
          text: "Session connected to local coding agent.",
        },
      ],
    },
    { ts: ctx.tick() },
  );
  persistReadSeq(ctx, agentAuth, agentAuth.getLastSeq());

  ctx.simulator.setSessionError(agentAuth, {
    kind: "auth_required",
    message: "Coding agent CLI is signed out on this host.",
    hint: "Run `agent auth login` on the host machine, then send a message to reconnect.",
    recoverable: true,
    updated_at: ctx.tick(),
  });
}

/**
 * `multi-agent`: Deterministic multi-agent fixture with sessions from two agents
 * (`Pi` with steer + `diff`, `Claude Code` without steer + `review`), distinct working
 * contexts, and per-session capability and command overrides.
 */
async function seedMultiAgent(ctx: ScenarioSeedContext): Promise<void> {
  const pi = MULTI_AGENT_PROFILES.pi;
  const claude = MULTI_AGENT_PROFILES.claude;

  const main = createPersistedSession(ctx, {
    id: "main",
    title: "Pi · unharness",
    epoch: "ep_ma_main",
    default: true,
    agent: pi.agent,
    context: [
      { kind: "repo", value: "acme/unharness" },
      { kind: "branch", value: "main" },
      { kind: "host", value: "workstation.example.test" },
    ],
    capabilities: pi.capabilities,
    commands: pi.commands,
    sessionOptions: buildMultiAgentSessionOptions({
      model: "sonnet",
      effort: "medium",
      mode: "code",
      fast: false,
    }),
  });

  ctx.simulator.appendDurable(
    main,
    "message.created",
    {
      message_id: "msg_ma_main_01",
      role: "assistant",
      origin: "proactive",
      parts: [
        {
          type: "text",
          text: "Pi session ready in acme/unharness (main). Mid-run steering and `/diff` are enabled.",
        },
      ],
    },
    { ts: ctx.tick() },
  );
  persistReadSeq(ctx, main, main.getLastSeq());

  const claudeSession = createPersistedSession(ctx, {
    id: "claude-unharness",
    title: "Claude · unharness",
    epoch: "ep_ma_claude",
    agent: claude.agent,
    context: [
      { kind: "repo", value: "acme/unharness" },
      { kind: "branch", value: "feat/session-lifecycle" },
      { kind: "host", value: "workstation.example.test" },
    ],
    capabilities: claude.capabilities,
    commands: claude.commands,
    sessionOptions: buildMultiAgentSessionOptions({
      model: "opus",
      effort: "high",
      mode: "code",
      fast: false,
    }),
  });

  ctx.simulator.appendDurable(
    claudeSession,
    "message.created",
    {
      message_id: "msg_ma_claude_01",
      role: "assistant",
      origin: "proactive",
      parts: [
        {
          type: "text",
          text: "Claude Code session ready in acme/unharness (feat/session-lifecycle). Steering is disabled; use follow-up queuing or `/review`.",
        },
      ],
    },
    { ts: ctx.tick() },
  );
  persistReadSeq(ctx, claudeSession, claudeSession.getLastSeq());

  // Seed an active session-level plan on claude-unharness so snapshot restoration is
  // immediately observable when connecting or switching sessions.
  ctx.simulator.setPlan(claudeSession, {
    plan_id: "plan_ma_claude_01",
    title: "Review session lifecycle",
    entries: [
      { id: "p1", content: "Inspect session capability overrides", status: "completed" },
      { id: "p2", content: "Verify per-session command lists", status: "completed" },
      { id: "p3", content: "Audit archive and restore paths", status: "in_progress" },
      { id: "p4", content: "Confirm multi-agent dock behavior", status: "pending" },
    ],
    updated_at: ctx.tick(),
  });

  const homelabSession = createPersistedSession(ctx, {
    id: "pi-homelab",
    title: "Pi · homelab",
    epoch: "ep_ma_homelab",
    agent: pi.agent,
    context: [
      { kind: "repo", value: "acme/homelab" },
      { kind: "branch", value: "ops" },
      { kind: "host", value: "nas.example.test" },
    ],
    capabilities: pi.capabilities,
    commands: pi.commands,
    sessionOptions: buildMultiAgentSessionOptions({
      model: "sonnet",
      effort: "medium",
      mode: "code",
      fast: true,
    }),
  });

  ctx.simulator.appendDurable(
    homelabSession,
    "message.created",
    {
      message_id: "msg_ma_homelab_01",
      role: "assistant",
      origin: "proactive",
      parts: [
        {
          type: "text",
          text: "Pi session ready in acme/homelab (ops) on nas.example.test.",
        },
      ],
    },
    { ts: ctx.tick() },
  );
  persistReadSeq(ctx, homelabSession, homelabSession.getLastSeq());
}

/**
 * `live-voice`: Deterministic Live Voice scenario driven by `FakeLiveVoiceProvider` and
 * `LiveCallController` exercising both `websocket` and `webrtc` transports with zero
 * provider network access: call start, context staging, delegation, screen-only approval
 * round-trip, cross-device transfer, and durable call-end transcript trace.
 */
async function seedLiveVoice(ctx: ScenarioSeedContext): Promise<void> {
  const main = createPersistedSession(ctx, {
    id: "main",
    title: "Live Voice Session",
    epoch: "ep_live_voice",
    default: true,
  });

  const provider = new FakeLiveVoiceProvider();
  let delegatedMsgCounter = 0;
  let summaryArtifactCounter = 0;

  const makeTraceSink = () => ({
    appendDelegatedTurn(input: {
      task: string;
      userTranscript: string;
      turnId: string;
      mode: "steer" | "follow_up";
    }) {
      delegatedMsgCounter += 1;
      ctx.simulator.appendDurable(
        main,
        "message.created",
        {
          message_id: `msg_lv_u_${String(delegatedMsgCounter).padStart(2, "0")}`,
          role: "user",
          origin: "user",
          channel: LIVE_VOICE_CHANNEL,
          disposition: input.mode === "steer" ? "steered" : "started",
          parts: [{ type: "text", text: input.task }],
        },
        { ts: ctx.tick() },
      );
    },
    async appendCallSummary(input: { title: string; markdown: string }) {
      summaryArtifactCounter += 1;
      const artifact = await ctx.simulator.createArtifact(main, {
        artifact_id: `art_lv_tx_${String(summaryArtifactCounter).padStart(2, "0")}`,
        kind: "markdown",
        title: input.title,
        mime_type: "text/markdown",
        body: input.markdown,
        ts: ctx.tick(),
      });
      ctx.simulator.appendDurable(
        main,
        "message.created",
        {
          message_id: `msg_lv_sys_${String(summaryArtifactCounter).padStart(2, "0")}`,
          role: "system",
          origin: "user",
          channel: LIVE_VOICE_CHANNEL,
          parts: [{ type: "artifact", artifact_id: artifact.artifact_id }],
        },
        { ts: ctx.tick() },
      );
    },
  });

  // 1. Start initial call on `websocket` transport (phone)
  const wsCall = await provider.startWebSocketCall({
    instructions: "You are the Live Voice front-end for the deterministic reference scenario.",
    voice: "ash",
    sessionId: main.id,
  });
  const wsFakeSession = provider.getLatestSession();
  if (!wsFakeSession) throw new Error("Expected wsFakeSession");
  let clockMs = Date.parse(ctx.tick(0));

  const controller1 = new LiveCallController({
    callId: "call_lv_01",
    sessionId: main.id,
    deviceId: "dev_phone_lv",
    transport: "websocket",
    voice: "ash",
    providerSession: wsCall.session,
    idleTimeoutMs: null,
    maxDurationMs: null,
    disconnectTimeoutMs: null,
    meteringIntervalMs: null,
    now: () => clockMs,
    backend: {
      delegate: () => ({ disposition: "started" }),
      cancelCurrent: () => {},
      cancelSubagent: () => {},
    },
    events: {
      onStarted: (ev) => main.emitLiveStarted(ev),
      onStatus: (ev) => main.emitLiveStatus(ev),
      onTranscript: (ev) => main.emitLiveTranscript(ev),
      onEnded: (ev) => main.emitLiveEnded(ev),
    },
    traceSink: makeTraceSink(),
  });
  controller1.start();

  // 2. Stage silent reference context
  await controller1.stageContext({
    stagedId: "stg_lv_01",
    text: "Use the Q4 launch checklist.",
  });

  // 3. Finalized user speech turn -> delegation
  wsFakeSession.emit({
    type: "input_transcript",
    text: "Draft the Q4 launch update email and ask me on screen before sending.",
    finalized: true,
    turnId: "turn_lv_01",
  });
  wsFakeSession.emit({
    type: "action",
    action: {
      kind: "delegate",
      task: "Draft the Q4 launch update email using the staged checklist and request approval before sending.",
      mode: "steer",
    },
    turnId: "turn_lv_01",
  });
  wsFakeSession.emit({
    type: "output_transcript",
    text: "On it. I delegated that to your agent with your Q4 launch checklist.",
    finalized: true,
    turnId: "turn_lv_01",
  });
  wsFakeSession.emit({ type: "turn_done", turnId: "turn_lv_01" });

  // 4. Durable run + tool + screen-only approval round-trip
  ctx.simulator.appendDurable(
    main,
    "run.started",
    {
      run_id: "run_lv_01",
      trigger: "user",
      model: "reference-live-voice-v0",
    },
    { ts: ctx.tick() },
  );

  const toolStart = ctx.simulator.appendDurable(
    main,
    "tool.started",
    {
      tool_call_id: "tool_lv_01",
      run_id: "run_lv_01",
      name: "email_send",
      label: "Prepare Q4 launch update email",
      args_preview: '{"to":"team@example.com","subject":"Q4 Launch Update"}',
    },
    { ts: ctx.tick() },
  );
  await controller1.handleDurableEvent({ event: "tool.started", data: toolStart.data });

  const approval = await ctx.simulator.requestApproval(
    {
      approval_id: "appr_lv_01",
      session_id: main.id,
      run_id: "run_lv_01",
      tool_name: "email_send",
      args: {
        to: "team@example.com",
        subject: "Q4 Launch Update",
        body: "All Q4 launch checklist items are verified and ready.",
      },
      title: "Send Q4 Launch Update email",
      risk: "normal",
      warnings: [],
      expires_at: FUTURE_APPROVAL_EXPIRES_AT,
      options: [
        { id: "allow", label: "Send Email", kind: "allow_once" },
        { id: "deny", label: "Cancel", kind: "reject_once" },
      ],
    },
    "direct_host",
  );
  await controller1.handleDurableEvent({
    event: "approval.requested",
    data: { ...approval, seq: main.getLastSeq(), ts: ctx.tick(0) },
  });

  // Resolve on screen via normal action_hash verification
  ctx.tick();
  const resolveOutcome = await ctx.hub.approvals.resolveOne(
    {
      approval_id: approval.approval_id,
      option_id: "allow",
      action_hash: approval.action_hash,
    },
    { resolvedBy: "dev_phone_lv" },
  );
  if (resolveOutcome.status !== "resolved") {
    throw new Error(`Failed to resolve approval in live-voice scenario: ${resolveOutcome.status}`);
  }
  await controller1.handleDurableEvent({
    event: "approval.resolved",
    data: {
      seq: main.getLastSeq(),
      ts: ctx.tick(0),
      session_id: main.id,
      approval_id: approval.approval_id,
      option_id: "allow",
      status: "resolved",
      resolved_by: "dev_phone_lv",
      resolved_at: ctx.tick(0),
    },
  });

  ctx.simulator.appendDurable(
    main,
    "tool.completed",
    {
      tool_call_id: "tool_lv_01",
      run_id: "run_lv_01",
      approval_id: approval.approval_id,
      status: "ok",
      summary: "Sent Q4 Launch Update email to team@example.com",
    },
    { ts: ctx.tick() },
  );

  const reply = ctx.simulator.appendDurable(
    main,
    "message.created",
    {
      message_id: "msg_lv_a_01",
      role: "assistant",
      origin: "user",
      parts: [
        {
          type: "text",
          text: "Sent the Q4 Launch Update email to team@example.com after your on-screen approval.",
        },
      ],
    },
    { ts: ctx.tick() },
  );
  await controller1.handleDurableEvent({ event: "message.created", data: reply.data });

  ctx.simulator.appendDurable(
    main,
    "run.finished",
    {
      run_id: "run_lv_01",
      status: "completed",
      usage: {
        input_tokens: 96,
        output_tokens: 48,
        cache_read_tokens: 32,
        cost_usd: 0.0018,
        duration_ms: 920,
        model_id: "reference-sim-v0",
        thinking_level: "low",
        tool_calls_count: 1,
        budget_remaining_usd: 4.9982,
      },
    },
    { ts: ctx.tick() },
  );

  ctx.store.saveRunTrace(main.id, {
    run_id: "run_lv_01",
    trace_id: "trace_lv_01",
    truncated: false,
    spans: [
      {
        span_id: "span_lv_01_root",
        kind: "chat",
        name: "reference-sim-v0",
        started_at: "2026-12-14T15:00:10.000Z",
        duration_ms: 920,
        usage: {
          input_tokens: 96,
          output_tokens: 48,
          cache_read_tokens: 32,
          cost_usd: 0.0018,
          duration_ms: 920,
          model_id: "reference-sim-v0",
          thinking_level: "low",
          tool_calls_count: 1,
          budget_remaining_usd: 4.9982,
        },
        status: "ok",
      },
      {
        span_id: "span_lv_01_tool",
        parent_span_id: "span_lv_01_root",
        kind: "execute_tool",
        name: "voice.delegate_summary",
        started_at: "2026-12-14T15:00:10.220Z",
        duration_ms: 310,
        status: "ok",
      },
    ],
  });

  // 5. Transfer call from `websocket` (phone) to `webrtc` (desktop) carrying bounded memory
  clockMs = Date.parse(ctx.tick(15_000));
  const transferredMemory = controller1.exportMemory();
  await controller1.end("transferred");

  const webrtcCall = await provider.startWebRtcCall({
    sdpOffer: "v=0\r\no=- 0 2 IN IP4 127.0.0.1\r\ns=desktop\r\nt=0 0\r\n",
    instructions: buildResumeInstructions(
      "You are the Live Voice front-end for the deterministic reference scenario.",
      transferredMemory,
    ),
    voice: "ash",
    sessionId: main.id,
  });
  const webrtcFakeSession = provider.getLatestSession();
  if (!webrtcFakeSession) throw new Error("Expected webrtcFakeSession");

  const controller2 = new LiveCallController({
    callId: "call_lv_02",
    sessionId: main.id,
    deviceId: "dev_desktop_lv",
    transport: "webrtc",
    voice: "ash",
    providerSession: webrtcCall.session,
    initialMemory: transferredMemory,
    idleTimeoutMs: null,
    maxDurationMs: null,
    disconnectTimeoutMs: null,
    meteringIntervalMs: null,
    now: () => clockMs,
    backend: {
      delegate: () => ({ disposition: "started" }),
      cancelCurrent: () => {},
      cancelSubagent: () => {},
    },
    events: {
      onStarted: (ev) => main.emitLiveStarted(ev),
      onStatus: (ev) => main.emitLiveStatus(ev),
      onTranscript: (ev) => main.emitLiveTranscript(ev),
      onEnded: (ev) => main.emitLiveEnded(ev),
    },
    traceSink: makeTraceSink(),
  });
  controller2.start();

  webrtcFakeSession.emit({
    type: "input_transcript",
    text: "Great, that is all for now.",
    finalized: true,
    turnId: "turn_lv_02",
  });
  webrtcFakeSession.emit({
    type: "output_transcript",
    text: "Talk soon.",
    finalized: true,
    turnId: "turn_lv_02",
  });
  webrtcFakeSession.emit({ type: "turn_done", turnId: "turn_lv_02" });

  // 6. End transferred call -> appends durable Markdown transcript artifact + system message
  clockMs = Date.parse(ctx.tick(30_000));
  await controller2.end("ended");

  persistReadSeq(ctx, main, main.getLastSeq());
}

/**
 * `handoff`: Portable handoff artifact scenario (UNH-96).
 *
 * Seeds a personal-assistant thread that produces an `application/vnd.unharness.handoff+json`
 * artifact carrying title, goal, summary, constraints, files, transcript anchors, git context,
 * and open questions so the client can render the full payload and hand off to another backend.
 */
async function seedHandoff(ctx: ScenarioSeedContext): Promise<void> {
  const main = createPersistedSession(ctx, {
    id: "main",
    title: "Personal Assistant",
    epoch: "ep_handoff",
    default: true,
    durable: true,
  });

  ctx.simulator.appendDurable(
    main,
    "message.created",
    {
      message_id: "msg_ho_01",
      role: "user",
      origin: "user",
      disposition: "started",
      parts: [
        {
          type: "text",
          text: "Prepare a handoff for splitting the relay config loader into per-module schemas.",
        },
      ],
    },
    { ts: ctx.tick() },
  );

  ctx.simulator.appendDurable(
    main,
    "run.started",
    {
      run_id: "run_ho_01",
      trigger: "user",
      model: "reference-v0",
    },
    { ts: ctx.tick() },
  );

  const handoffPayload: HandoffArtifact = {
    version: 1,
    source_backend_id: "personal-agent",
    source_session_id: "main",
    title: "Refactor relay config loader",
    goal: "Split the config loader into per-module schemas",
    summary: "Agreed on schema_version: 2 with fail-closed validation.",
    constraints: ["No legacy v1 runtime fallback", "Preserve secret prefixes"],
    files: [
      { path: "src/config.ts", note: "Current monolithic schema" },
      { path: "src/schemas/relay.ts", note: "Target per-module relay schema" },
    ],
    anchors: [{ entry_id: 1, preview: "Decision on the config layout" }],
    git: { repo: "acme/watch", branch: "main", base_sha: "0a1b2c3" },
    open_questions: ["Should unknown top-level keys warn or fail closed in dev mode?"],
  };

  const handoffBody = JSON.stringify(handoffPayload, null, 2);

  const handoffArtifact = await ctx.simulator.createArtifact(main, {
    artifact_id: "art_handoff_01",
    message_id: "msg_ho_02",
    run_id: "run_ho_01",
    kind: "handoff",
    title: handoffPayload.title,
    mime_type: HANDOFF_ARTIFACT_MIME_TYPE,
    body: handoffBody,
    ts: ctx.tick(),
  });

  ctx.simulator.appendDurable(
    main,
    "message.created",
    {
      message_id: "msg_ho_02",
      run_id: "run_ho_01",
      role: "assistant",
      origin: "user",
      parts: [
        {
          type: "text",
          text: "Handoff prepared. Review the full payload below and continue in your coding backend.",
        },
        { type: "artifact", artifact_id: handoffArtifact.artifact_id },
      ],
    },
    { ts: ctx.tick() },
  );

  ctx.simulator.appendDurable(
    main,
    "run.finished",
    {
      run_id: "run_ho_01",
      status: "completed",
      usage: { input_tokens: 420, output_tokens: 185 },
    },
    { ts: ctx.tick() },
  );

  persistReadSeq(ctx, main, main.getLastSeq());
}

export async function seedScenario(
  scenario: ScenarioName | undefined,
  options: {
    hub: UspSessionHub;
    store: ReferenceStore;
    simulator: ReferenceSimulator;
    setClock: (ms: number | null) => void;
  },
): Promise<() => void> {
  let clockMs = BASE_SCENARIO_TIME_MS;
  options.setClock(clockMs);

  const ctx: ScenarioSeedContext = {
    hub: options.hub,
    store: options.store,
    simulator: options.simulator,
    tick(stepMs = 1000): string {
      clockMs += stepMs;
      options.setClock(clockMs);
      return new Date(clockMs).toISOString();
    },
  };

  const seed = async (): Promise<void> => {
    switch (scenario) {
      case "fast-stream":
        await seedFastStream(ctx);
        break;
      case "long-thread":
        await seedLongThread(ctx);
        break;
      case "approval-race":
        await seedApprovalRace(ctx);
        break;
      case "plan-approval":
        await seedPlanApproval(ctx);
        break;
      case "untrusted-provenance":
        await seedUntrustedProvenance(ctx);
        break;
      case "proactive-briefing":
        await seedProactiveBriefing(ctx);
        break;
      case "offline-resume":
        await seedOfflineResume(ctx);
        break;
      case "wait-and-errors":
        await seedWaitAndErrors(ctx);
        break;
      case "multi-agent":
        await seedMultiAgent(ctx);
        break;
      case "live-voice":
        await seedLiveVoice(ctx);
        break;
      case "handoff":
        await seedHandoff(ctx);
        break;
      case undefined:
        await seedDefaultSession(ctx);
        break;
    }
  };

  try {
    return await options.simulator.deferPostApprovals(seed);
  } finally {
    options.setClock(null);
  }
}
