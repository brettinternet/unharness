import type {
  BusyMode,
  Capabilities,
  CommandInfo,
  CreateSessionCapability,
  LiveVoiceCapability,
  SessionSummary,
  VoiceSttCapability,
  VoiceTtsCapability,
} from "@unharness/protocol";

export interface ResolvedSessionCapabilities {
  defaultBusyMode: BusyMode;
  steer: boolean;
  followUp: boolean;
  stop: boolean;
  approvals: boolean;
  batchApprovals: boolean;
  questions: boolean;
  dismissQuestion: boolean;
  artifacts: boolean;
  voiceStt: VoiceSttCapability | null;
  voiceTts: VoiceTtsCapability | null;
  liveVoice: LiveVoiceCapability | null;
  deleteMessage: boolean;
  messageFeedback: boolean;
  messageResolution: boolean;
  plans: boolean;
  runTraces: boolean;
  sessionOptions: boolean;
  renameSession: boolean;
  archiveSession: boolean;
  deleteSession: boolean;
}

/**
 * Resolve effective capabilities for a session by applying any per-session
 * `SessionSummary.capabilities` overrides on top of backend `GET /info` capabilities.
 */
export function resolveSessionCapabilities(
  backendCaps: Capabilities,
  backendDefaultBusyMode: BusyMode,
  session?: SessionSummary,
): ResolvedSessionCapabilities {
  const override = session?.capabilities;
  const pickBool = (
    overrideVal: boolean | undefined,
    backendVal: boolean | undefined,
    defaultVal = false,
  ): boolean => {
    if (overrideVal !== undefined) return overrideVal;
    if (backendVal !== undefined) return backendVal;
    return defaultVal;
  };

  return {
    defaultBusyMode: override?.default_busy_mode ?? backendDefaultBusyMode,
    steer: pickBool(override?.steer, backendCaps.steer, false),
    followUp: pickBool(override?.follow_up, backendCaps.follow_up, false),
    stop: pickBool(override?.stop, backendCaps.stop, false),
    approvals: pickBool(override?.approvals, backendCaps.approvals, true),
    batchApprovals: backendCaps.batch_approvals === true,
    questions: pickBool(override?.questions, backendCaps.questions, true),
    dismissQuestion: pickBool(override?.dismiss_question, backendCaps.dismiss_question, false),
    artifacts: pickBool(override?.artifacts, backendCaps.artifacts, true),
    voiceStt:
      backendCaps.voice_stt === true
        ? {}
        : backendCaps.voice_stt && typeof backendCaps.voice_stt === "object"
          ? backendCaps.voice_stt
          : null,
    voiceTts:
      backendCaps.voice_tts === true
        ? {}
        : backendCaps.voice_tts && typeof backendCaps.voice_tts === "object"
          ? backendCaps.voice_tts
          : null,
    liveVoice:
      backendCaps.live_voice &&
      typeof backendCaps.live_voice === "object" &&
      backendCaps.live_voice.transports.length > 0
        ? backendCaps.live_voice
        : null,
    deleteMessage: pickBool(override?.delete_message, backendCaps.delete_message, false),
    messageFeedback: pickBool(override?.message_feedback, backendCaps.message_feedback, false),
    messageResolution: pickBool(
      override?.message_resolution,
      backendCaps.message_resolution,
      false,
    ),
    plans: pickBool(override?.plans, backendCaps.plans, false),
    runTraces: backendCaps.run_traces === true && override?.run_traces !== false,
    sessionOptions: pickBool(override?.session_options, backendCaps.session_options, false),
    renameSession: pickBool(override?.rename_session, backendCaps.rename_session, false),
    archiveSession: pickBool(override?.archive_session, backendCaps.archive_session, false),
    deleteSession: pickBool(override?.delete_session, backendCaps.delete_session, false),
  };
}

/**
 * Resolve the slash command list for a session.
 * Per USP §2.2, `session.commands` replaces `info.commands` when present (an empty array
 * means no commands for this session; omitted inherits `info.commands`).
 */
export function resolveSessionCommands(
  backendCommands: readonly CommandInfo[],
  session?: SessionSummary,
): readonly CommandInfo[] {
  if (session?.commands !== undefined) {
    return session.commands;
  }
  return backendCommands;
}

export interface CreateSessionSpec {
  supported: boolean;
  spec: CreateSessionCapability | null;
}

/**
 * Inspect `Capabilities.create_session` to determine whether session creation is supported
 * and return its declared creation spec (if any).
 */
export function resolveCreateSessionSpec(
  createSessionCap: Capabilities["create_session"],
): CreateSessionSpec {
  if (!createSessionCap) {
    return { supported: false, spec: null };
  }
  if (createSessionCap === true) {
    return { supported: true, spec: null };
  }
  return {
    supported: true,
    spec: createSessionCap,
  };
}
