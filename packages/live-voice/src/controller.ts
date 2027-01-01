import type {
  ArtifactMetadata,
  Attachment,
  KnownDurableEventEnvelope,
  LiveCallEndReason,
  LiveCallPhase,
  LiveComposerPresence,
  LiveComposerPullEvent,
  LiveEndedEvent,
  LiveStartedEvent,
  LiveStatusEvent,
  LiveTranscriptEvent,
  LiveVoiceTransport,
} from "@unharness/protocol";
import {
  createDefaultLiveContextPolicy,
  frameUntrustedVoiceContext,
  type LiveContextInjection,
  type LiveContextPolicy,
} from "./context-policy";
import type { LiveProviderAction, LiveProviderEvent, LiveProviderSession } from "./provider";

export const DEFAULT_MAX_RECENT_UTTERANCES = 8;
export const DEFAULT_IDLE_TIMEOUT_MS = 180_000;
export const DEFAULT_MAX_DURATION_MS = 3_600_000;
export const DEFAULT_DISCONNECT_TIMEOUT_MS = 15_000;
export const DEFAULT_METERING_INTERVAL_MS = 15_000;
export const DEFAULT_COMPOSER_PULL_TIMEOUT_MS = 4_000;

export interface StagedLiveContextItem {
  stagedId: string;
  text?: string;
  attachments?: readonly Attachment[];
  stagedAt: string;
}

export interface LiveUtteranceRecord {
  role: "user" | "assistant";
  text: string;
  turnId: string;
  ts: string;
}

export interface LiveCallMemorySnapshot {
  recentUtterances: LiveUtteranceRecord[];
  missedUpdates: string[];
  stagedContext: StagedLiveContextItem[];
  fullTranscript: LiveUtteranceRecord[];
}

export interface LiveDelegationInput {
  task: string;
  userTranscript: string;
  turnId: string;
  mode: "steer" | "follow_up";
  stagedContext: readonly StagedLiveContextItem[];
}

export interface LiveDelegationResult {
  messageId?: string;
  disposition?: "started" | "steered" | "queued" | "handled";
}

export interface LiveCallBackendBridge {
  delegate(input: LiveDelegationInput): Promise<LiveDelegationResult> | LiveDelegationResult;
  cancelCurrent(): Promise<void> | void;
  cancelSubagent(subagentId?: string): Promise<void> | void;
  /**
   * Record a spoken answer. Reject (throw) when the answer was not recorded, for example because
   * the question is closed or expired or the answer is invalid. A rejection, or omitting this
   * method, makes the controller tell the voice model `ok: false` so the user answers on screen.
   * The error itself is never forwarded to the voice model.
   *
   * Resolve with `{ followUpStarted: false }` when the answer was recorded but the turn that
   * should follow it did not start. The voice model is then told `ok: true`, that the answer was
   * recorded and no follow-up is coming. Resolving with nothing means the answer was recorded.
   */
  answerQuestion?(input: {
    questionId: string;
    answer: string;
    optionId?: string;
    callId: string;
    // biome-ignore lint/suspicious/noConfusingVoidType: existing backends return nothing.
  }): Promise<void | { followUpStarted: false }> | void | { followUpStarted: false };
  getStatus?(): {
    activeRun: boolean;
    queuedCount: number;
    activeSubagentCount: number;
    pendingApprovals: number;
  };
}

export interface LiveCallEventSink {
  onStarted?(event: LiveStartedEvent): void;
  onStatus?(event: LiveStatusEvent): void;
  onTranscript?(event: LiveTranscriptEvent): void;
  onComposerPull?(event: LiveComposerPullEvent): void;
  onEnded?(event: LiveEndedEvent): void;
}

export interface LiveCallTraceSink {
  appendDelegatedTurn(input: {
    sessionId: string;
    callId: string;
    task: string;
    userTranscript: string;
    turnId: string;
    mode: "steer" | "follow_up";
    stagedContext: readonly StagedLiveContextItem[];
  }): Promise<void> | void;
  appendCallSummary(input: {
    sessionId: string;
    callId: string;
    durationSeconds: number;
    reason: LiveCallEndReason;
    title: string;
    markdown: string;
  }): Promise<void> | void;
}

export interface LiveCallMeteringSample {
  callId: string;
  sessionId: string;
  deviceId: string;
  transport: LiveVoiceTransport;
  elapsedSeconds: number;
  deltaSeconds: number;
  final: boolean;
  reason?: LiveCallEndReason;
}

export interface RejectedLiveActionRecord {
  action: LiveProviderAction;
  turnId: string;
  reason: "non_user_turn" | "screen_only_approval" | "after_failure";
}

/** Failed action kinds since the user last spoke, each with the batch that first failed. */
type ActionFailures = Map<string, string | undefined>;

interface ActionCall {
  kind: string;
  callId?: string;
  batchId?: string;
  failures: ActionFailures;
}

export interface LiveCallControllerOptions {
  callId: string;
  sessionId: string;
  deviceId: string;
  transport: LiveVoiceTransport;
  voice?: string;
  providerSession: LiveProviderSession;
  backend: LiveCallBackendBridge;
  events: LiveCallEventSink;
  traceSink: LiveCallTraceSink;
  contextPolicy?: LiveContextPolicy;
  /** Optional bounded memory transferred from a displaced call on the same session. */
  initialMemory?: LiveCallMemorySnapshot;
  maxRecentUtterances?: number;
  /** Default delegation mode when provider does not specify `steer` or `follow_up`. */
  defaultBusyMode?: "steer" | "follow_up";
  idleTimeoutMs?: number | null;
  maxDurationMs?: number | null;
  disconnectTimeoutMs?: number | null;
  meteringIntervalMs?: number | null;
  composerPullTimeoutMs?: number;
  onMeter?: (sample: LiveCallMeteringSample) => void;
  onActionRejected?: (record: RejectedLiveActionRecord) => void;
  now?: () => number;
}

/** Format a call duration in seconds as a concise human-readable label (e.g. `2m 15s`, `45s`). */
export function formatCallDuration(durationSeconds: number): string {
  const clamped = Math.max(0, Math.round(durationSeconds));
  const hours = Math.floor(clamped / 3600);
  const minutes = Math.floor((clamped % 3600) / 60);
  const seconds = clamped % 60;
  if (hours > 0) {
    return `${hours}h ${minutes}m ${seconds}s`;
  }
  if (minutes > 0) {
    return `${minutes}m ${seconds}s`;
  }
  return `${seconds}s`;
}

/**
 * Append bounded recent transcript and missed updates to base provider instructions when
 * transferring or resuming a call without triggering an unprompted re-greeting.
 */
export function buildResumeInstructions(
  baseInstructions: string,
  memory: LiveCallMemorySnapshot | undefined,
): string {
  if (
    memory === undefined ||
    (memory.recentUtterances.length === 0 && memory.missedUpdates.length === 0)
  ) {
    return baseInstructions;
  }

  const sections: string[] = [
    baseInstructions.trim(),
    "",
    "You are resuming an ongoing Live Voice call. Do NOT greet the user again or repeat prior summaries unless asked.",
  ];

  if (memory.recentUtterances.length > 0) {
    const transcriptLines = memory.recentUtterances.map(
      (u) => `${u.role === "user" ? "User" : "Assistant"}: ${u.text}`,
    );
    sections.push(
      frameUntrustedVoiceContext("resume.recent_transcript", transcriptLines.join("\n"), 1600),
    );
  }

  if (memory.missedUpdates.length > 0) {
    sections.push(
      frameUntrustedVoiceContext("resume.missed_updates", memory.missedUpdates.join("\n"), 1200),
    );
  }

  return sections.join("\n");
}

/**
 * Provider-agnostic Live Voice call state machine.
 *
 * Bridges a normalized `LiveProviderSession` to a durable USP session while enforcing:
 * - actions accepted ONLY on finalized user speech turns
 * - screen-only content-bound approvals (never approved by voice)
 * - silent context staging attached to the next delegated turn
 * - commentary vs speakable injection through a backend-supplied `contextPolicy`
 * - required durable trace (`channel: "live_voice"` user turns + call-end transcript artifact)
 * - pause/resume memory, single-call transfer, watchdogs, and call-seconds metering
 */
export class LiveCallController {
  readonly callId: string;
  readonly sessionId: string;
  readonly deviceId: string;
  readonly transport: LiveVoiceTransport;
  readonly voice?: string;

  private readonly providerSession: LiveProviderSession;
  private readonly backend: LiveCallBackendBridge;
  private readonly events: LiveCallEventSink;
  private readonly traceSink: LiveCallTraceSink;
  private readonly contextPolicy: LiveContextPolicy;
  private readonly maxRecentUtterances: number;
  private readonly defaultBusyMode: "steer" | "follow_up";
  private readonly idleTimeoutMs: number | null;
  private readonly maxDurationMs: number | null;
  private readonly disconnectTimeoutMs: number | null;
  private readonly meteringIntervalMs: number | null;
  private readonly composerPullTimeoutMs: number;
  private readonly onMeter?: (sample: LiveCallMeteringSample) => void;
  private readonly onActionRejected?: (record: RejectedLiveActionRecord) => void;
  private readonly now: () => number;

  private readonly startedAtMs: number;
  private lastMeteredAtMs: number;
  private phase: LiveCallPhase = "connecting";
  private muted = false;
  private paused = false;
  private ended = false;
  private activeRun = false;
  private queuedDelegations = 0;
  private activeBackgroundCount = 0;

  /**
   * Action security gate: `true` ONLY after a finalized `input_transcript` arrives and
   * before `turn_done` or a `speakable` backend context injection triggers a new response.
   */
  private userSpeechTurnOpen = false;
  private readonly spokenTurns = new Set<string>();
  /** Replaced when the user speaks again, which lifts the block on retries. */
  private failures: ActionFailures = new Map();
  /**
   * Signs of speech since the last recorded failure. A barge-in and transcript text together,
   * in either order, are new speech even under a turn id already counted.
   */
  private readonly sinceFailure = new Set<"barge_in" | "text">();
  private lastUserTranscript = "";
  private lastUserTurnId = "";

  private readonly recentUtterances: LiveUtteranceRecord[] = [];
  private readonly fullTranscript: LiveUtteranceRecord[] = [];
  private readonly utteranceOrder = new Map<string, number>();
  private readonly entryOrder = new WeakMap<LiveUtteranceRecord, number>();
  private nextUtteranceOrder = 0;
  private readonly missedUpdates: string[] = [];
  private readonly stagedContext: StagedLiveContextItem[] = [];
  /** Staged items handed to a delegation that has not settled; they stay in `stagedContext`. */
  private readonly claimedStaged = new Set<StagedLiveContextItem>();
  private readonly artifacts = new Map<string, ArtifactMetadata>();

  private unsubscribeProvider: (() => void) | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private maxDurationTimer: ReturnType<typeof setTimeout> | null = null;
  private disconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private meteringTimer: ReturnType<typeof setInterval> | null = null;
  private stagedCounter = 0;
  private pullCounter = 0;
  private lastPresenceSignature: string | null = null;
  private readonly pendingComposerPulls = new Map<
    string,
    {
      resolve: (item: StagedLiveContextItem | null) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  constructor(options: LiveCallControllerOptions) {
    this.callId = options.callId;
    this.sessionId = options.sessionId;
    this.deviceId = options.deviceId;
    this.transport = options.transport;
    this.voice = options.voice;
    this.providerSession = options.providerSession;
    this.backend = options.backend;
    this.events = options.events;
    this.traceSink = options.traceSink;
    this.contextPolicy = options.contextPolicy ?? createDefaultLiveContextPolicy();
    this.maxRecentUtterances = options.maxRecentUtterances ?? DEFAULT_MAX_RECENT_UTTERANCES;
    this.defaultBusyMode = options.defaultBusyMode ?? "follow_up";
    this.idleTimeoutMs =
      options.idleTimeoutMs === undefined ? DEFAULT_IDLE_TIMEOUT_MS : options.idleTimeoutMs;
    this.maxDurationMs =
      options.maxDurationMs === undefined ? DEFAULT_MAX_DURATION_MS : options.maxDurationMs;
    this.disconnectTimeoutMs =
      options.disconnectTimeoutMs === undefined
        ? DEFAULT_DISCONNECT_TIMEOUT_MS
        : options.disconnectTimeoutMs;
    this.meteringIntervalMs =
      options.meteringIntervalMs === undefined
        ? DEFAULT_METERING_INTERVAL_MS
        : options.meteringIntervalMs;
    this.composerPullTimeoutMs =
      options.composerPullTimeoutMs === undefined
        ? DEFAULT_COMPOSER_PULL_TIMEOUT_MS
        : options.composerPullTimeoutMs;
    this.onMeter = options.onMeter;
    this.onActionRejected = options.onActionRejected;
    this.now = options.now ?? Date.now;

    this.startedAtMs = this.now();
    this.lastMeteredAtMs = this.startedAtMs;

    if (options.initialMemory !== undefined) {
      for (const item of options.initialMemory.fullTranscript) {
        const order = this.reserveUtteranceOrder(item.role, item.turnId);
        this.entryOrder.set(item, order);
        this.fullTranscript.push(item);
      }
      this.recentUtterances.push(
        ...options.initialMemory.recentUtterances.slice(-this.maxRecentUtterances),
      );
      this.missedUpdates.push(...options.initialMemory.missedUpdates);
      this.stagedContext.push(...options.initialMemory.stagedContext);
    }
  }

  /** Attach to the provider session, emit `live.started` + `live.status`, and arm watchdogs. */
  start(): void {
    if (this.ended || this.unsubscribeProvider !== null) {
      return;
    }
    this.unsubscribeProvider = this.providerSession.onEvent((event) => {
      void this.handleProviderEvent(event);
    });

    this.events.onStarted?.({
      call_id: this.callId,
      device_id: this.deviceId,
      transport: this.transport,
      ...(this.voice !== undefined ? { voice: this.voice } : {}),
    });

    this.phase = "listening";
    this.emitStatus();
    this.armWatchdogs();
  }

  isEnded(): boolean {
    return this.ended;
  }

  getStatus(): LiveStatusEvent {
    return {
      call_id: this.callId,
      phase: this.phase,
      queued_delegations: this.queuedDelegations,
      active_background_count: this.activeBackgroundCount,
      muted: this.muted,
      staged_count: this.stagedContext.length,
    };
  }

  /** Export bounded conversational memory for clean single-call transfer. */
  exportMemory(): LiveCallMemorySnapshot {
    return {
      recentUtterances: this.recentUtterances.map((u) => ({ ...u })),
      missedUpdates: [...this.missedUpdates],
      stagedContext: this.unclaimedStaged().map((item) => ({
        ...item,
        ...(item.attachments !== undefined ? { attachments: [...item.attachments] } : {}),
      })),
      fullTranscript: this.fullTranscript.map((u) => ({ ...u })),
    };
  }

  /** Mute or unmute microphone capture without pausing context memory. */
  async setMuted(muted: boolean): Promise<void> {
    if (this.ended) {
      return;
    }
    this.muted = muted;
    await this.providerSession.mute?.(muted);
    this.emitStatus();
  }

  /**
   * Pause the call (e.g. phone backgrounded / screen locked).
   * Mutes capture and buffers incoming durable updates until `resume()`.
   */
  async pause(): Promise<void> {
    if (this.ended || this.paused) {
      return;
    }
    this.paused = true;
    this.phase = "paused";
    this.muted = true;
    await this.providerSession.mute?.(true);
    this.emitStatus();
  }

  /**
   * Resume a paused call: silently injects bounded recent transcript and missed updates
   * as `commentary` without triggering an unprompted re-greeting.
   */
  async resume(): Promise<void> {
    if (this.ended || !this.paused) {
      return;
    }
    this.paused = false;
    this.muted = false;
    await this.providerSession.mute?.(false);
    this.phase = "listening";
    this.resetIdleWatchdog();
    this.emitStatus();

    if (this.recentUtterances.length > 0 || this.missedUpdates.length > 0) {
      const parts: string[] = [
        "Call resumed after pause. Do not greet the user again; wait for user speech.",
      ];
      if (this.recentUtterances.length > 0) {
        const recentText = this.recentUtterances
          .map((u) => `${u.role === "user" ? "User" : "Assistant"}: ${u.text}`)
          .join("\n");
        parts.push(`Recent transcript:\n${recentText}`);
      }
      if (this.missedUpdates.length > 0) {
        parts.push(`Updates while paused:\n${this.missedUpdates.join("\n")}`);
        this.missedUpdates.length = 0;
      }
      await this.providerSession.appendContext({
        channel: "commentary",
        text: frameUntrustedVoiceContext("call.resumed", parts.join("\n\n"), 1800),
      });
    }
  }

  /**
   * Stage silent text notes and/or image attachments for the next spoken delegation.
   * Immediately injects silent `commentary` reference context without starting a turn,
   * or resolves a pending `take_composer_draft` pull when `pullId` is supplied.
   */
  async stageContext(input: {
    text?: string;
    attachments?: readonly Attachment[];
    stagedId?: string;
    pullId?: string;
  }): Promise<StagedLiveContextItem> {
    if (this.ended) {
      throw new Error(`Cannot stage context on ended call "${this.callId}"`);
    }

    this.stagedCounter += 1;
    const item: StagedLiveContextItem = {
      stagedId: input.stagedId ?? `stg_${this.callId}_${this.stagedCounter}`,
      ...(input.text !== undefined ? { text: input.text } : {}),
      ...(input.attachments !== undefined ? { attachments: [...input.attachments] } : {}),
      stagedAt: new Date(this.now()).toISOString(),
    };
    this.stagedContext.push(item);
    this.emitStatus();

    if (input.pullId !== undefined && this.resolveComposerPull(input.pullId, item)) {
      return item;
    }

    const injection = this.contextPolicy.evaluateStagedContext?.({
      stagedId: item.stagedId,
      text: item.text,
      attachments: item.attachments,
    });
    if (injection !== null && injection !== undefined) {
      await this.deliverContextInjection({ ...injection, channel: "commentary" });
    }
    return item;
  }

  /**
   * Resolve a pending `take_composer_draft` pull when the client's composer is empty.
   */
  resolveEmptyComposerPull(pullId: string): boolean {
    if (this.ended) {
      return false;
    }
    return this.resolveComposerPull(pullId, null);
  }

  /**
   * Remove a previously staged context item before it is consumed by a delegation.
   * Idempotent: returns `false` if the item was already removed or consumed.
   */
  unstageContext(stagedId: string): boolean {
    if (this.ended) {
      return false;
    }
    const idx = this.stagedContext.findIndex((item) => item.stagedId === stagedId);
    if (idx === -1) {
      return false;
    }
    this.stagedContext.splice(idx, 1);
    this.emitStatus();
    return true;
  }

  /**
   * Record privacy-preserving composer presence metadata (never draft content) and inject
   * silent `commentary` only when the presence bucket meaningfully changes.
   */
  async updateComposerPresence(presence: LiveComposerPresence): Promise<void> {
    if (this.ended) {
      return;
    }
    const isEmpty = !presence.has_text && presence.attachment_count === 0;
    if (isEmpty && this.lastPresenceSignature === null) {
      return;
    }
    const charBucket =
      presence.char_count === 0
        ? 0
        : presence.char_count < 100
          ? 1
          : presence.char_count < 500
            ? 2
            : 3;
    const signature = `${presence.has_text ? 1 : 0}:${charBucket}:${presence.line_count > 1 ? 1 : 0}:${presence.has_urls ? 1 : 0}:${presence.attachment_count}`;
    if (signature === this.lastPresenceSignature) {
      return;
    }
    this.lastPresenceSignature = isEmpty ? null : signature;

    const injection = this.contextPolicy.evaluateComposerPresence?.(presence);
    if (injection !== null && injection !== undefined) {
      await this.deliverContextInjection({ ...injection, channel: "commentary" });
    }
  }

  /** Feed intermediate assistant text as silent `commentary` via `contextPolicy`. */
  async handleIntermediateText(text: string): Promise<void> {
    if (this.ended) {
      return;
    }
    const injection = this.contextPolicy.evaluateIntermediateText?.(text);
    if (injection !== null && injection !== undefined) {
      await this.deliverContextInjection(injection);
    }
  }

  /**
   * Bridge a durable USP session event through the backend-supplied `contextPolicy`.
   * Tracks artifacts, active runs, and background subagent counts automatically.
   */
  async handleDurableEvent(event: KnownDurableEventEnvelope): Promise<void> {
    if (this.ended) {
      return;
    }

    switch (event.event) {
      case "artifact.created": {
        this.artifacts.set(event.data.artifact_id, event.data);
        break;
      }
      case "run.started": {
        this.activeRun = true;
        break;
      }
      case "run.finished": {
        this.activeRun = false;
        if (this.queuedDelegations > 0) {
          this.queuedDelegations -= 1;
        }
        if (this.phase === "delegating") {
          this.phase = this.paused ? "paused" : "listening";
          this.emitStatus();
        }
        break;
      }
      case "subagent.started": {
        this.activeBackgroundCount += 1;
        this.emitStatus();
        break;
      }
      case "subagent.completed": {
        this.activeBackgroundCount = Math.max(0, this.activeBackgroundCount - 1);
        this.emitStatus();
        break;
      }
      default:
        break;
    }

    const injection = this.contextPolicy.evaluateDurableEvent({
      event,
      artifacts: this.artifacts,
    });
    if (injection !== null) {
      await this.deliverContextInjection(injection);
    }
  }

  /**
   * End the call cleanly, close the provider session, report final metering, emit `live.ended`,
   * and write the call-end Markdown transcript artifact on terminal end reasons.
   */
  async end(reason: LiveCallEndReason = "ended", error?: string): Promise<void> {
    if (this.ended) {
      return;
    }
    this.ended = true;
    this.clearTimers();

    if (this.unsubscribeProvider !== null) {
      this.unsubscribeProvider();
      this.unsubscribeProvider = null;
    }

    try {
      await this.providerSession.close(reason);
    } catch {
      // Best-effort provider teardown; call end still finalizes cleanly.
    }

    const durationSeconds = Math.max(0, (this.now() - this.startedAtMs) / 1000);
    this.reportMetering(true, reason);

    this.events.onEnded?.({
      call_id: this.callId,
      reason,
      ...(error !== undefined ? { error } : {}),
    });

    // On transfer, bounded memory + transcript move to the replacement call; terminal ends
    // append the required durable Markdown transcript artifact and system message.
    if (reason !== "transferred") {
      const title = `Live Voice Transcript (${formatCallDuration(durationSeconds)})`;
      const markdown = this.buildTranscriptMarkdown(title, durationSeconds, reason);
      await this.traceSink.appendCallSummary({
        sessionId: this.sessionId,
        callId: this.callId,
        durationSeconds,
        reason,
        title,
        markdown,
      });
    }
  }

  private async deliverContextInjection(injection: LiveContextInjection): Promise<void> {
    if (this.ended) {
      return;
    }
    if (this.paused) {
      this.missedUpdates.push(injection.text);
      return;
    }
    if (injection.channel === "speakable") {
      // A backend-triggered speakable response MUST NOT be able to execute actions.
      this.userSpeechTurnOpen = false;
    }
    await this.providerSession.appendContext({
      channel: injection.channel,
      text: injection.text,
      ...(injection.correlationId !== undefined ? { correlationId: injection.correlationId } : {}),
    });
  }

  private async handleProviderEvent(event: LiveProviderEvent): Promise<void> {
    if (this.ended) {
      return;
    }

    switch (event.type) {
      case "user_speech_committed": {
        this.clearDisconnectWatchdog();
        this.resetIdleWatchdog();
        this.userSpeechTurnOpen = true;
        this.noteSpeech(event.turnId);
        this.lastUserTurnId = event.turnId;
        this.lastUserTranscript = "";
        this.reserveUtteranceOrder("user", event.turnId);
        break;
      }

      case "input_transcript": {
        this.clearDisconnectWatchdog();
        this.resetIdleWatchdog();
        this.reserveUtteranceOrder("user", event.turnId);
        if (event.text.trim().length > 0) {
          this.noteSinceFailure("text");
        }
        this.events.onTranscript?.({
          call_id: this.callId,
          role: "user",
          text: event.text,
          finalized: event.finalized,
          turn_id: event.turnId,
        });
        if (event.finalized && event.text.trim().length > 0) {
          this.userSpeechTurnOpen = true;
          this.noteSpeech(event.turnId);
          this.lastUserTranscript = event.text.trim();
          this.lastUserTurnId = event.turnId;
          this.recordUtterance("user", event.text.trim(), event.turnId);
          this.phase = "thinking";
          this.emitStatus();
        }
        break;
      }

      case "output_transcript": {
        this.clearDisconnectWatchdog();
        this.resetIdleWatchdog();
        this.reserveUtteranceOrder("assistant", event.turnId);
        this.events.onTranscript?.({
          call_id: this.callId,
          role: "assistant",
          text: event.text,
          finalized: event.finalized,
          turn_id: event.turnId,
        });
        if (event.finalized && event.text.trim().length > 0) {
          this.recordUtterance("assistant", event.text.trim(), event.turnId);
        }
        if (this.phase !== "speaking" && !this.paused) {
          this.phase = "speaking";
          this.emitStatus();
        }
        break;
      }

      case "turn_done": {
        this.userSpeechTurnOpen = false;
        if (!this.paused && this.phase !== "delegating") {
          this.phase = "listening";
          this.emitStatus();
        }
        break;
      }

      case "interrupted": {
        this.resetIdleWatchdog();
        if (!event.cancellation) {
          this.noteSinceFailure("barge_in");
        }
        if (!this.paused) {
          this.phase = "listening";
          this.emitStatus();
        }
        break;
      }

      case "action": {
        const call: ActionCall = {
          // Both reach `backend.delegate`, so a `steer` can retry a `delegate`.
          kind: event.action.kind === "steer" ? "delegate" : event.action.kind,
          callId: event.callId,
          batchId: event.batchId,
          failures: this.failures,
        };
        try {
          await this.handleProviderAction(event.action, event.turnId, call);
        } catch {
          // Backend errors stay out of the voice model; nothing may escape to the host.
          const msg = `Action "${event.action.kind}" failed and may not have been applied.`;
          await this.sendActionFeedback(call, { ok: false, error: msg }, msg).catch(() => {});
        }
        break;
      }

      case "disconnected": {
        this.armDisconnectWatchdog(event.reason);
        break;
      }

      case "error": {
        if (event.fatal) {
          await this.end("error", event.message);
        }
        break;
      }
    }
  }

  private noteSpeech(turnId: string): void {
    if (!this.spokenTurns.has(turnId)) {
      this.spokenTurns.add(turnId);
      this.failures = new Map();
    }
  }

  private noteSinceFailure(sign: "barge_in" | "text"): void {
    this.sinceFailure.add(sign);
    if (this.sinceFailure.size === 2) {
      this.sinceFailure.clear();
      this.failures = new Map();
    }
  }

  private async sendActionFeedback(
    call: ActionCall,
    payload: Record<string, unknown>,
    fallbackText: string,
    speak = true,
  ): Promise<void> {
    if (payload.ok === false && !call.failures.has(call.kind)) {
      call.failures.set(call.kind, call.batchId);
      // A failure from older speech blocks nothing, so it must not discard the current signs.
      if (call.failures === this.failures) {
        this.sinceFailure.clear();
      }
    }
    const { callId } = call;
    if (callId !== undefined && this.providerSession.sendActionResult !== undefined) {
      await this.providerSession.sendActionResult({
        callId,
        output: JSON.stringify(payload),
        speak,
      });
      return;
    }
    await this.providerSession.appendContext({
      channel: "commentary",
      text: fallbackText,
    });
  }

  private async handleProviderAction(
    action: LiveProviderAction,
    turnId: string,
    call: ActionCall,
  ): Promise<void> {
    const { callId } = call;
    // A retry is rejected silently, so the model is not kept talking.
    const retry =
      call.failures.has(call.kind) &&
      (call.batchId === undefined || call.failures.get(call.kind) !== call.batchId);

    // 1. Content-bound approvals stay strictly screen-only.
    if (action.kind === "approve") {
      this.onActionRejected?.({
        action,
        turnId,
        reason: "screen_only_approval",
      });
      const msg =
        "Action rejected: approvals cannot be approved by voice. Tell the user to review and confirm the approval on screen in the Needs You dock.";
      await this.sendActionFeedback(call, { ok: false, error: msg }, msg, !retry);
      return;
    }

    // 2. Actions are accepted ONLY in response to a user speech turn.
    if (!this.userSpeechTurnOpen) {
      this.onActionRejected?.({
        action,
        turnId,
        reason: "non_user_turn",
      });
      const msg = `Action "${action.kind}" rejected: actions are only accepted in response to user speech, never in response to backend-injected context.`;
      await this.sendActionFeedback(call, { ok: false, error: msg }, msg, !retry);
      return;
    }

    // 3. A failed action is not repeated until the user speaks again.
    if (retry) {
      this.onActionRejected?.({
        action,
        turnId,
        reason: "after_failure",
      });
      const msg = `Action "${action.kind}" rejected: it already failed. Do not try it again until the user speaks.`;
      await this.sendActionFeedback(call, { ok: false, error: msg }, msg, false);
      return;
    }

    this.resetIdleWatchdog();

    switch (action.kind) {
      case "delegate":
      case "steer": {
        const mode: "steer" | "follow_up" =
          action.kind === "steer"
            ? "steer"
            : action.mode === "steer" || action.mode === "follow_up"
              ? action.mode
              : this.activeRun
                ? this.defaultBusyMode
                : "steer";

        const staged = this.unclaimedStaged();
        for (const item of staged) {
          this.claimedStaged.add(item);
        }
        const effectiveTurnId = this.lastUserTurnId || turnId;
        const userTranscript = this.lastUserTranscript || action.task;

        let result: LiveDelegationResult;
        try {
          await this.traceSink.appendDelegatedTurn({
            sessionId: this.sessionId,
            callId: this.callId,
            task: action.task,
            userTranscript,
            turnId: effectiveTurnId,
            mode,
            stagedContext: staged,
          });

          result = await this.backend.delegate({
            task: action.task,
            userTranscript,
            turnId: effectiveTurnId,
            mode,
            stagedContext: staged,
          });
        } finally {
          for (const item of staged) {
            this.claimedStaged.delete(item);
          }
        }
        for (const item of staged) {
          // The user may have removed it while the delegation was running.
          const index = this.stagedContext.indexOf(item);
          if (index !== -1) {
            this.stagedContext.splice(index, 1);
          }
        }

        if (result.disposition === "queued") {
          this.queuedDelegations += 1;
        }
        this.activeRun = true;
        this.phase = "delegating";
        this.emitStatus();
        if (callId !== undefined && this.providerSession.sendActionResult !== undefined) {
          await this.providerSession.sendActionResult({
            callId,
            output: JSON.stringify({
              ok: true,
              disposition: result.disposition ?? "started",
            }),
            speak: false,
          });
        } else if (this.providerSession.sendActionResult !== undefined) {
          // The adapter has results but this call has no id to attach one to.
          await this.providerSession.appendContext({
            channel: "commentary",
            text: `The ${action.kind} call was accepted.`,
          });
        }
        break;
      }

      case "cancel_current": {
        await this.backend.cancelCurrent();
        this.activeRun = false;
        this.phase = this.paused ? "paused" : "listening";
        this.emitStatus();
        const msg = "Current durable agent run cancellation requested.";
        await this.sendActionFeedback(call, { ok: true, message: msg }, msg);
        break;
      }

      case "cancel_subagent": {
        await this.backend.cancelSubagent(action.subagentId);
        this.activeBackgroundCount = Math.max(0, this.activeBackgroundCount - 1);
        this.emitStatus();
        const msg = action.subagentId
          ? `Cancellation requested for background worker ${action.subagentId}.`
          : "Cancellation requested for active background worker.";
        await this.sendActionFeedback(call, { ok: true, message: msg }, msg);
        break;
      }

      case "status": {
        const backendStatus = this.backend.getStatus?.();
        const summary =
          backendStatus !== undefined
            ? `Status: activeRun=${backendStatus.activeRun}, queued=${backendStatus.queuedCount}, backgroundWorkers=${backendStatus.activeSubagentCount}, pendingApprovals=${backendStatus.pendingApprovals}.`
            : `Status: activeRun=${this.activeRun}, queued=${this.queuedDelegations}, backgroundWorkers=${this.activeBackgroundCount}.`;
        if (callId !== undefined && this.providerSession.sendActionResult !== undefined) {
          await this.providerSession.sendActionResult({
            callId,
            output: JSON.stringify({
              ok: true,
              status: backendStatus ?? {
                activeRun: this.activeRun,
                queuedCount: this.queuedDelegations,
                activeSubagentCount: this.activeBackgroundCount,
                pendingApprovals: 0,
              },
              summary,
            }),
            speak: true,
          });
        } else {
          await this.deliverContextInjection({
            channel: "speakable",
            text: frameUntrustedVoiceContext("status.report", summary),
          });
        }
        break;
      }

      case "answer_question": {
        let recorded = false;
        let followUpMissing = false;
        try {
          if (this.backend.answerQuestion !== undefined) {
            const outcome = await this.backend.answerQuestion({
              questionId: action.questionId,
              answer: action.answer,
              ...(action.optionId !== undefined ? { optionId: action.optionId } : {}),
              callId: this.callId,
            });
            recorded = true;
            followUpMissing = typeof outcome === "object" && outcome?.followUpStarted === false;
          }
        } catch {
          // Rejected answer: reported below without the backend's error text.
        }
        const msg = !recorded
          ? "The answer was not recorded. Tell the user to answer the question on screen."
          : followUpMissing
            ? "The answer was recorded, but the follow-up did not start. Do not ask the question again and do not promise a result."
            : `Recorded user answer for question ${action.questionId}.`;
        await this.sendActionFeedback(
          call,
          recorded ? { ok: true, message: msg } : { ok: false, error: msg },
          msg,
        );
        break;
      }

      case "take_composer_draft": {
        const pulled = await this.requestComposerPull(action.reason);
        if (pulled === null) {
          const msg = "Composer draft is empty or unavailable.";
          await this.sendActionFeedback(call, { ok: false, empty: true, message: msg }, msg);
          break;
        }
        const summary =
          this.contextPolicy.evaluateStagedContext?.({
            stagedId: pulled.stagedId,
            text: pulled.text,
            attachments: pulled.attachments,
          })?.text ??
          frameUntrustedVoiceContext(
            "staged.context",
            pulled.text ?? `${pulled.attachments?.length ?? 0} attachment(s) staged`,
          );
        const payload = {
          ok: true,
          staged_id: pulled.stagedId,
          summary,
          full_content_queued_for_delegation: true,
        };
        if (callId !== undefined && this.providerSession.sendActionResult !== undefined) {
          await this.providerSession.sendActionResult({
            callId,
            output: JSON.stringify(payload),
            speak: true,
          });
        } else {
          await this.deliverContextInjection({
            channel: "commentary",
            text: summary,
            correlationId: pulled.stagedId,
          });
        }
        break;
      }
    }
  }

  private unclaimedStaged(): StagedLiveContextItem[] {
    return this.stagedContext.filter((item) => !this.claimedStaged.has(item));
  }

  private requestComposerPull(reason?: string): Promise<StagedLiveContextItem | null> {
    if (this.ended || this.events.onComposerPull === undefined) {
      return Promise.resolve(null);
    }
    this.pullCounter += 1;
    const pullId = `pull_${this.callId}_${this.pullCounter}`;
    return new Promise<StagedLiveContextItem | null>((resolve) => {
      const timer = setTimeout(() => {
        this.pendingComposerPulls.delete(pullId);
        resolve(null);
      }, this.composerPullTimeoutMs);
      this.pendingComposerPulls.set(pullId, { resolve, timer });
      this.events.onComposerPull?.({
        call_id: this.callId,
        pull_id: pullId,
        ...(reason !== undefined ? { reason } : {}),
      });
    });
  }

  private resolveComposerPull(pullId: string, item: StagedLiveContextItem | null): boolean {
    const pending = this.pendingComposerPulls.get(pullId);
    if (pending === undefined) {
      return false;
    }
    this.pendingComposerPulls.delete(pullId);
    clearTimeout(pending.timer);
    pending.resolve(item);
    return true;
  }

  private reserveUtteranceOrder(role: "user" | "assistant", turnId: string): number {
    const key = `${role}:${turnId}`;
    const existing = this.utteranceOrder.get(key);
    if (existing !== undefined) {
      return existing;
    }
    const order = ++this.nextUtteranceOrder;
    this.utteranceOrder.set(key, order);
    return order;
  }

  private recordUtterance(role: "user" | "assistant", text: string, turnId: string): void {
    const order = this.reserveUtteranceOrder(role, turnId);
    const entry: LiveUtteranceRecord = {
      role,
      text,
      turnId,
      ts: new Date(this.now()).toISOString(),
    };
    this.entryOrder.set(entry, order);

    // Insert in chronological turn order so late-arriving async input transcriptions
    // appear before the assistant reply they triggered.
    let insertIdx = this.fullTranscript.length;
    while (insertIdx > 0) {
      const prev = this.fullTranscript[insertIdx - 1];
      const prevOrder = prev ? (this.entryOrder.get(prev) ?? 0) : 0;
      if (prevOrder <= order) {
        break;
      }
      insertIdx -= 1;
    }
    this.fullTranscript.splice(insertIdx, 0, entry);

    this.recentUtterances.length = 0;
    this.recentUtterances.push(...this.fullTranscript.slice(-this.maxRecentUtterances));
  }

  private buildTranscriptMarkdown(
    title: string,
    durationSeconds: number,
    reason: LiveCallEndReason,
  ): string {
    const lines: string[] = [
      `# ${title}`,
      "",
      `- **Call ID:** \`${this.callId}\``,
      `- **Transport:** \`${this.transport}\``,
      `- **Duration:** ${formatCallDuration(durationSeconds)}`,
      `- **Ended:** \`${reason}\``,
      "",
      "## Transcript",
      "",
    ];
    if (this.fullTranscript.length === 0) {
      lines.push("_No finalized utterances were recorded during this call._", "");
    } else {
      for (const entry of this.fullTranscript) {
        const speaker = entry.role === "user" ? "User" : "Assistant";
        lines.push(`- **${speaker}:** ${entry.text}`);
      }
      lines.push("");
    }
    return lines.join("\n");
  }

  private emitStatus(): void {
    this.events.onStatus?.(this.getStatus());
  }

  private armWatchdogs(): void {
    this.resetIdleWatchdog();

    if (this.maxDurationMs !== null && this.maxDurationMs > 0) {
      this.maxDurationTimer = setTimeout(() => {
        void this.end("max_duration");
      }, this.maxDurationMs);
    }

    if (this.meteringIntervalMs !== null && this.meteringIntervalMs > 0 && this.onMeter) {
      this.meteringTimer = setInterval(() => {
        this.reportMetering(false);
      }, this.meteringIntervalMs);
    }
  }

  private resetIdleWatchdog(): void {
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    if (!this.ended && this.idleTimeoutMs !== null && this.idleTimeoutMs > 0) {
      this.idleTimer = setTimeout(() => {
        void this.end("idle_timeout");
      }, this.idleTimeoutMs);
    }
  }

  private armDisconnectWatchdog(reason?: string): void {
    if (this.ended || this.disconnectTimer !== null) {
      return;
    }
    if (this.disconnectTimeoutMs === null || this.disconnectTimeoutMs <= 0) {
      void this.end("disconnected", reason);
      return;
    }
    this.disconnectTimer = setTimeout(() => {
      void this.end("disconnected", reason);
    }, this.disconnectTimeoutMs);
  }

  private clearDisconnectWatchdog(): void {
    if (this.disconnectTimer !== null) {
      clearTimeout(this.disconnectTimer);
      this.disconnectTimer = null;
    }
  }

  private reportMetering(final: boolean, reason?: LiveCallEndReason): void {
    if (this.onMeter === undefined) {
      return;
    }
    const nowMs = this.now();
    const elapsedSeconds = Math.max(0, (nowMs - this.startedAtMs) / 1000);
    const deltaSeconds = Math.max(0, (nowMs - this.lastMeteredAtMs) / 1000);
    this.lastMeteredAtMs = nowMs;
    this.onMeter({
      callId: this.callId,
      sessionId: this.sessionId,
      deviceId: this.deviceId,
      transport: this.transport,
      elapsedSeconds,
      deltaSeconds,
      final,
      ...(reason !== undefined ? { reason } : {}),
    });
  }

  private clearTimers(): void {
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    if (this.maxDurationTimer !== null) {
      clearTimeout(this.maxDurationTimer);
      this.maxDurationTimer = null;
    }
    if (this.disconnectTimer !== null) {
      clearTimeout(this.disconnectTimer);
      this.disconnectTimer = null;
    }
    if (this.meteringTimer !== null) {
      clearInterval(this.meteringTimer);
      this.meteringTimer = null;
    }
    for (const [, pending] of this.pendingComposerPulls) {
      clearTimeout(pending.timer);
      pending.resolve(null);
    }
    this.pendingComposerPulls.clear();
  }
}
