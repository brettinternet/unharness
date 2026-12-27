import * as z from "zod/mini";
import {
  Base64Url32BytesSchema,
  ErrorCodeSchema,
  IdempotencyKeySchema,
  NonEmptyStringSchema,
  NonNegativeIntSchema,
  PositiveIntSchema,
  TimestampSchema,
} from "./common";
import { AttachmentSchema } from "./messages";

/** Durable `message.created.channel` value for delegated Live Voice turns and call-end summaries. */
export const LIVE_VOICE_CHANNEL = "live_voice" as const;

/** Maximum lifetime in seconds for a single-use `audio_ticket`. */
export const LIVE_AUDIO_TICKET_TTL_SECONDS = 30 as const;

/** Maximum seconds a server waits for the first-frame `auth` message on the audio WebSocket. */
export const LIVE_AUDIO_AUTH_TIMEOUT_SECONDS = 5 as const;

/** Application-level WebSocket close code for missing, invalid, reused, or expired `audio_ticket`. */
export const LIVE_AUDIO_WS_CLOSE_UNAUTHORIZED = 4401 as const;

export const LiveVoiceTransportSchema = z.enum(["webrtc", "websocket"]);
export type LiveVoiceTransport = z.infer<typeof LiveVoiceTransportSchema>;

/** Negotiated audio encoding for `transport: "websocket"` binary frames (mono little-endian PCM16). */
export const LiveVoiceAudioEncodingSchema = z.enum(["pcm16"]);
export type LiveVoiceAudioEncoding = z.infer<typeof LiveVoiceAudioEncodingSchema>;

export const LiveVoiceVoiceSchema = z.looseObject({
  id: NonEmptyStringSchema,
  label: NonEmptyStringSchema,
});
export type LiveVoiceVoice = z.infer<typeof LiveVoiceVoiceSchema>;

export const LiveVoiceModelSchema = z.looseObject({
  id: NonEmptyStringSchema,
  label: NonEmptyStringSchema,
  transports: z.optional(z.array(LiveVoiceTransportSchema).check(z.minLength(1))),
  voices: z.array(LiveVoiceVoiceSchema),
  default_voice: z.optional(NonEmptyStringSchema),
});
export type LiveVoiceModel = z.infer<typeof LiveVoiceModelSchema>;

export const LiveVoiceCapabilitySchema = z.looseObject({
  transports: z.array(LiveVoiceTransportSchema).check(z.minLength(1)),
  models: z.optional(z.array(LiveVoiceModelSchema).check(z.minLength(1))),
  default_model: z.optional(NonEmptyStringSchema),
  voices: z.optional(z.array(LiveVoiceVoiceSchema)),
  default_voice: z.optional(NonEmptyStringSchema),
  context_staging: z.optional(z.boolean()),
});
export type LiveVoiceCapability = z.infer<typeof LiveVoiceCapabilitySchema>;

// ---------------------------------------------------------------------------
// Call lifecycle HTTP requests and responses
// ---------------------------------------------------------------------------

export const CreateLiveCallWebRtcRequestSchema = z.looseObject({
  idempotency_key: IdempotencyKeySchema,
  transport: z.literal("webrtc"),
  model: z.optional(NonEmptyStringSchema),
  voice: z.optional(NonEmptyStringSchema),
  sdp_offer: NonEmptyStringSchema,
});
export type CreateLiveCallWebRtcRequest = z.infer<typeof CreateLiveCallWebRtcRequestSchema>;

export const CreateLiveCallWebSocketRequestSchema = z.looseObject({
  idempotency_key: IdempotencyKeySchema,
  transport: z.literal("websocket"),
  model: z.optional(NonEmptyStringSchema),
  voice: z.optional(NonEmptyStringSchema),
});
export type CreateLiveCallWebSocketRequest = z.infer<typeof CreateLiveCallWebSocketRequestSchema>;

export const CreateLiveCallRequestSchema = z.discriminatedUnion("transport", [
  CreateLiveCallWebRtcRequestSchema,
  CreateLiveCallWebSocketRequestSchema,
]);
export type CreateLiveCallRequest = z.infer<typeof CreateLiveCallRequestSchema>;

export const CreateLiveCallWebRtcResponseSchema = z.looseObject({
  call_id: NonEmptyStringSchema,
  transport: z.literal("webrtc"),
  sdp_answer: NonEmptyStringSchema,
  expires_at: z.optional(TimestampSchema),
});
export type CreateLiveCallWebRtcResponse = z.infer<typeof CreateLiveCallWebRtcResponseSchema>;

export const CreateLiveCallWebSocketResponseSchema = z.looseObject({
  call_id: NonEmptyStringSchema,
  transport: z.literal("websocket"),
  audio_path: NonEmptyStringSchema,
  audio_ticket: Base64Url32BytesSchema,
  sample_rate: PositiveIntSchema,
  encoding: LiveVoiceAudioEncodingSchema,
  expires_at: z.optional(TimestampSchema),
});
export type CreateLiveCallWebSocketResponse = z.infer<typeof CreateLiveCallWebSocketResponseSchema>;

export const CreateLiveCallResponseSchema = z.discriminatedUnion("transport", [
  CreateLiveCallWebRtcResponseSchema,
  CreateLiveCallWebSocketResponseSchema,
]);
export type CreateLiveCallResponse = z.infer<typeof CreateLiveCallResponseSchema>;

export const StageLiveCallContextRequestSchema = z
  .looseObject({
    idempotency_key: IdempotencyKeySchema,
    text: z.optional(z.string()),
    attachments: z.optional(z.array(AttachmentSchema)),
    pull_id: z.optional(NonEmptyStringSchema),
    empty: z.optional(z.boolean()),
  })
  .check(
    z.refine(
      (ctx) =>
        (ctx.empty === true && ctx.pull_id !== undefined) ||
        (ctx.text !== undefined && ctx.text.trim().length > 0) ||
        (ctx.attachments !== undefined && ctx.attachments.length > 0),
      "Context staging must include non-empty text, at least one attachment, or empty: true with pull_id",
    ),
  );
export type StageLiveCallContextRequest = z.infer<typeof StageLiveCallContextRequestSchema>;

export const StageLiveCallContextResponseSchema = z.looseObject({
  staged_id: z.optional(NonEmptyStringSchema),
  call_id: NonEmptyStringSchema,
  empty: z.optional(z.boolean()),
});
export type StageLiveCallContextResponse = z.infer<typeof StageLiveCallContextResponseSchema>;

export const LiveComposerPresenceSchema = z.looseObject({
  has_text: z.boolean(),
  char_count: NonNegativeIntSchema,
  line_count: NonNegativeIntSchema,
  has_urls: z.boolean(),
  attachment_count: NonNegativeIntSchema,
});
export type LiveComposerPresence = z.infer<typeof LiveComposerPresenceSchema>;

// ---------------------------------------------------------------------------
// WebSocket audio control frames (JSON text frames; binary frames are PCM16)
// ---------------------------------------------------------------------------

export const LiveAudioAuthFrameSchema = z.looseObject({
  type: z.literal("auth"),
  ticket: Base64Url32BytesSchema,
});
export type LiveAudioAuthFrame = z.infer<typeof LiveAudioAuthFrameSchema>;

export const LiveAudioMuteFrameSchema = z.looseObject({
  type: z.literal("mute"),
  muted: z.boolean(),
});
export type LiveAudioMuteFrame = z.infer<typeof LiveAudioMuteFrameSchema>;

export const LiveAudioFlushFrameSchema = z.looseObject({
  type: z.literal("flush"),
});
export type LiveAudioFlushFrame = z.infer<typeof LiveAudioFlushFrameSchema>;

export const LiveAudioPingFrameSchema = z.looseObject({
  type: z.literal("ping"),
  ts: z.optional(TimestampSchema),
});
export type LiveAudioPingFrame = z.infer<typeof LiveAudioPingFrameSchema>;

export const LiveAudioClientFrameSchema = z.discriminatedUnion("type", [
  LiveAudioAuthFrameSchema,
  LiveAudioMuteFrameSchema,
  LiveAudioFlushFrameSchema,
  LiveAudioPingFrameSchema,
]);
export type LiveAudioClientFrame = z.infer<typeof LiveAudioClientFrameSchema>;

export const LiveAudioReadyFrameSchema = z.looseObject({
  type: z.literal("ready"),
  call_id: NonEmptyStringSchema,
  sample_rate: PositiveIntSchema,
  encoding: LiveVoiceAudioEncodingSchema,
});
export type LiveAudioReadyFrame = z.infer<typeof LiveAudioReadyFrameSchema>;

export const LiveAudioPongFrameSchema = z.looseObject({
  type: z.literal("pong"),
  ts: z.optional(TimestampSchema),
});
export type LiveAudioPongFrame = z.infer<typeof LiveAudioPongFrameSchema>;

export const LiveAudioErrorFrameSchema = z.looseObject({
  type: z.literal("error"),
  code: ErrorCodeSchema,
  message: NonEmptyStringSchema,
});
export type LiveAudioErrorFrame = z.infer<typeof LiveAudioErrorFrameSchema>;

export const LiveAudioServerFrameSchema = z.discriminatedUnion("type", [
  LiveAudioReadyFrameSchema,
  LiveAudioFlushFrameSchema,
  LiveAudioPongFrameSchema,
  LiveAudioErrorFrameSchema,
]);
export type LiveAudioServerFrame = z.infer<typeof LiveAudioServerFrameSchema>;

// ---------------------------------------------------------------------------
// Ephemeral session SSE events (`live.*`; no `seq`, never replayed)
// ---------------------------------------------------------------------------

export const LiveCallPhaseSchema = z.enum([
  "connecting",
  "listening",
  "thinking",
  "speaking",
  "delegating",
  "paused",
]);
export type LiveCallPhase = z.infer<typeof LiveCallPhaseSchema>;

export const LiveCallEndReasonSchema = z.enum([
  "ended",
  "transferred",
  "idle_timeout",
  "max_duration",
  "disconnected",
  "error",
]);
export type LiveCallEndReason = z.infer<typeof LiveCallEndReasonSchema>;

export const LiveTranscriptRoleSchema = z.enum(["user", "assistant"]);
export type LiveTranscriptRole = z.infer<typeof LiveTranscriptRoleSchema>;

export const LiveStartedEventSchema = z.looseObject({
  call_id: NonEmptyStringSchema,
  device_id: NonEmptyStringSchema,
  transport: LiveVoiceTransportSchema,
  voice: z.optional(NonEmptyStringSchema),
});
export type LiveStartedEvent = z.infer<typeof LiveStartedEventSchema>;

export const LiveTranscriptEventSchema = z.looseObject({
  call_id: NonEmptyStringSchema,
  role: LiveTranscriptRoleSchema,
  text: z.string(),
  finalized: z.boolean(),
  turn_id: NonEmptyStringSchema,
});
export type LiveTranscriptEvent = z.infer<typeof LiveTranscriptEventSchema>;

export const LiveStatusEventSchema = z.looseObject({
  call_id: NonEmptyStringSchema,
  phase: LiveCallPhaseSchema,
  queued_delegations: NonNegativeIntSchema,
  active_background_count: NonNegativeIntSchema,
  muted: z.optional(z.boolean()),
  staged_count: z.optional(NonNegativeIntSchema),
});
export type LiveStatusEvent = z.infer<typeof LiveStatusEventSchema>;

export const LiveComposerPullEventSchema = z.looseObject({
  call_id: NonEmptyStringSchema,
  pull_id: NonEmptyStringSchema,
  reason: z.optional(NonEmptyStringSchema),
});
export type LiveComposerPullEvent = z.infer<typeof LiveComposerPullEventSchema>;

export const LiveEndedEventSchema = z.looseObject({
  call_id: NonEmptyStringSchema,
  reason: LiveCallEndReasonSchema,
  error: z.optional(z.string()),
});
export type LiveEndedEvent = z.infer<typeof LiveEndedEventSchema>;
