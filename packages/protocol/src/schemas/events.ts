import * as z from "zod/mini";
import { type DurableEventType, isDurableEventType } from "../event-ids";
import { ApprovalRequestSchema, ApprovalResolutionEventStatusSchema } from "./approvals";
import { ArtifactMetadataSchema } from "./artifacts";
import {
  EpochSchema,
  IdempotencyKeySchema,
  NonEmptyStringSchema,
  NonNegativeIntSchema,
  PositiveIntSchema,
  TimestampSchema,
} from "./common";
import {
  LiveComposerPullEventSchema,
  LiveEndedEventSchema,
  LiveStartedEventSchema,
  LiveStatusEventSchema,
  LiveTranscriptEventSchema,
} from "./live-voice";
import {
  MessageDispositionSchema,
  MessageFeedbackRatingSchema,
  MessageOriginSchema,
  MessagePartSchema,
  MessageQueueStatusSchema,
  MessageResolutionStateSchema,
  MessageRoleSchema,
} from "./messages";
import {
  QuestionItemAnswerSchema,
  QuestionRequestSchema,
  QuestionResolutionStatusSchema,
} from "./questions";
import {
  PlanRemovedEventSchema,
  RunWaitSchema,
  RunWaitUpdatedEventSchema,
  SessionOptionSchema,
  SessionOptionsUpdatedEventSchema,
  SessionPlanSchema,
} from "./session-model";
import { SessionSummarySchema } from "./sessions";

/** Base fields required on every durable session event. */
export const DurableEventBaseSchema = z.looseObject({
  seq: PositiveIntSchema,
  ts: TimestampSchema,
});
export type DurableEventBase = z.infer<typeof DurableEventBaseSchema>;

const durableFields = {
  seq: PositiveIntSchema,
  ts: TimestampSchema,
};

// ---------------------------------------------------------------------------
// Durable session events (16)
// ---------------------------------------------------------------------------

export const MessageCreatedEventSchema = z.looseObject({
  ...durableFields,
  message_id: NonEmptyStringSchema,
  role: MessageRoleSchema,
  origin: MessageOriginSchema,
  channel: z.optional(NonEmptyStringSchema),
  idempotency_key: z.optional(IdempotencyKeySchema),
  disposition: z.optional(MessageDispositionSchema),
  reply_to: z.optional(NonEmptyStringSchema),
  option_ids: z.optional(z.array(NonEmptyStringSchema).check(z.minLength(1))),
  answers: z.optional(z.array(QuestionItemAnswerSchema).check(z.minLength(1))),
  parts: z.array(MessagePartSchema),
});
export type MessageCreatedEvent = z.infer<typeof MessageCreatedEventSchema>;

export const MessageUpdatedEventSchema = z.looseObject({
  ...durableFields,
  message_id: NonEmptyStringSchema,
  status: MessageQueueStatusSchema,
});
export type MessageUpdatedEvent = z.infer<typeof MessageUpdatedEventSchema>;

export const MessageDeletedEventSchema = z.looseObject({
  ...durableFields,
  message_id: NonEmptyStringSchema,
});
export type MessageDeletedEvent = z.infer<typeof MessageDeletedEventSchema>;

export const MessageFeedbackEventSchema = z.looseObject({
  ...durableFields,
  message_id: NonEmptyStringSchema,
  rating: z.nullable(MessageFeedbackRatingSchema),
  note: z.optional(z.string()),
  updated_by: z.optional(NonEmptyStringSchema),
});
export type MessageFeedbackEvent = z.infer<typeof MessageFeedbackEventSchema>;

export const MessageResolutionEventSchema = z.looseObject({
  ...durableFields,
  message_id: NonEmptyStringSchema,
  state: z.nullable(MessageResolutionStateSchema),
  snooze_until: z.optional(TimestampSchema),
  updated_by: z.optional(NonEmptyStringSchema),
});
export type MessageResolutionEvent = z.infer<typeof MessageResolutionEventSchema>;

export const RunTriggerSchema = z.enum(["user", "schedule", "event"]);
export type RunTrigger = z.infer<typeof RunTriggerSchema>;

export const RunStartedEventSchema = z.looseObject({
  ...durableFields,
  run_id: NonEmptyStringSchema,
  trigger: RunTriggerSchema,
  model: z.optional(NonEmptyStringSchema),
});
export type RunStartedEvent = z.infer<typeof RunStartedEventSchema>;

export const ToolStartedEventSchema = z.looseObject({
  ...durableFields,
  tool_call_id: NonEmptyStringSchema,
  name: NonEmptyStringSchema,
  label: z.string(),
  args_preview: z.string(),
  run_id: z.optional(NonEmptyStringSchema),
  approval_id: z.optional(NonEmptyStringSchema),
  subagent_id: z.optional(NonEmptyStringSchema),
});
export type ToolStartedEvent = z.infer<typeof ToolStartedEventSchema>;

export const ToolCompletedStatusSchema = z.enum(["ok", "error", "denied", "canceled"]);
export type ToolCompletedStatus = z.infer<typeof ToolCompletedStatusSchema>;

export const ToolCompletedEventSchema = z.looseObject({
  ...durableFields,
  tool_call_id: NonEmptyStringSchema,
  status: ToolCompletedStatusSchema,
  summary: z.string(),
  run_id: z.optional(NonEmptyStringSchema),
  approval_id: z.optional(NonEmptyStringSchema),
  artifact_id: z.optional(NonEmptyStringSchema),
});
export type ToolCompletedEvent = z.infer<typeof ToolCompletedEventSchema>;

export const SubagentTierSchema = z.enum(["fast", "deep"]);
export type SubagentTier = z.infer<typeof SubagentTierSchema>;

export const SubagentStartedEventSchema = z.looseObject({
  ...durableFields,
  run_id: z.optional(NonEmptyStringSchema),
  subagent_id: NonEmptyStringSchema,
  label: z.string(),
  tier: z.optional(SubagentTierSchema),
  model: z.optional(NonEmptyStringSchema),
});
export type SubagentStartedEvent = z.infer<typeof SubagentStartedEventSchema>;

export const SubagentCompletedStatusSchema = z.enum(["ok", "error", "canceled"]);
export type SubagentCompletedStatus = z.infer<typeof SubagentCompletedStatusSchema>;

export const SubagentCompletedEventSchema = z.looseObject({
  ...durableFields,
  run_id: z.optional(NonEmptyStringSchema),
  subagent_id: NonEmptyStringSchema,
  status: SubagentCompletedStatusSchema,
  summary: z.string(),
  artifact_id: z.optional(NonEmptyStringSchema),
});
export type SubagentCompletedEvent = z.infer<typeof SubagentCompletedEventSchema>;

export const ApprovalRequestedEventSchema = z.extend(ApprovalRequestSchema, durableFields);
export type ApprovalRequestedEvent = z.infer<typeof ApprovalRequestedEventSchema>;

export const ApprovalResolvedPayloadSchema = z.looseObject({
  session_id: NonEmptyStringSchema,
  approval_id: NonEmptyStringSchema,
  option_id: z.optional(NonEmptyStringSchema),
  status: ApprovalResolutionEventStatusSchema,
  resolved_by: z.optional(NonEmptyStringSchema),
  resolved_at: TimestampSchema,
});
export type ApprovalResolvedPayload = z.infer<typeof ApprovalResolvedPayloadSchema>;

export const ApprovalResolvedEventSchema = z.extend(ApprovalResolvedPayloadSchema, durableFields);
export type ApprovalResolvedEvent = z.infer<typeof ApprovalResolvedEventSchema>;

export const QuestionRequestedEventSchema = z.extend(QuestionRequestSchema, durableFields);
export type QuestionRequestedEvent = z.infer<typeof QuestionRequestedEventSchema>;

export const QuestionResolvedPayloadSchema = z.looseObject({
  session_id: NonEmptyStringSchema,
  question_id: NonEmptyStringSchema,
  status: QuestionResolutionStatusSchema,
  answer_message_id: z.optional(NonEmptyStringSchema),
  resolved_by: z.optional(NonEmptyStringSchema),
});
export type QuestionResolvedPayload = z.infer<typeof QuestionResolvedPayloadSchema>;

export const QuestionResolvedEventSchema = z.extend(QuestionResolvedPayloadSchema, durableFields);
export type QuestionResolvedEvent = z.infer<typeof QuestionResolvedEventSchema>;

export const ArtifactCreatedEventSchema = z.extend(ArtifactMetadataSchema, durableFields);
export type ArtifactCreatedEvent = z.infer<typeof ArtifactCreatedEventSchema>;

export const RunFinishedStatusSchema = z.enum(["completed", "stopped", "failed"]);
export type RunFinishedStatus = z.infer<typeof RunFinishedStatusSchema>;

export const RunUsageSchema = z.looseObject({
  input_tokens: z.optional(NonNegativeIntSchema),
  output_tokens: z.optional(NonNegativeIntSchema),
  cache_read_tokens: z.optional(NonNegativeIntSchema),
  cache_write_tokens: z.optional(NonNegativeIntSchema),
  cost_usd: z.optional(z.number()),
  duration_ms: z.optional(NonNegativeIntSchema),
  model_id: z.optional(NonEmptyStringSchema),
  thinking_level: z.optional(NonEmptyStringSchema),
  tool_calls_count: z.optional(NonNegativeIntSchema),
  budget_remaining_usd: z.optional(z.number()),
});
export type RunUsage = z.infer<typeof RunUsageSchema>;

export const RunFinishedEventSchema = z.looseObject({
  ...durableFields,
  run_id: NonEmptyStringSchema,
  status: RunFinishedStatusSchema,
  usage: z.optional(RunUsageSchema),
  error: z.optional(z.string()),
});
export type RunFinishedEvent = z.infer<typeof RunFinishedEventSchema>;

export const MarkerKindSchema = z.enum(["context_reset", "context_compacted"]);
export type MarkerKind = z.infer<typeof MarkerKindSchema>;

export const MarkerCreatedEventSchema = z.looseObject({
  ...durableFields,
  marker_id: NonEmptyStringSchema,
  kind: MarkerKindSchema,
  label: z.optional(z.string()),
});
export type MarkerCreatedEvent = z.infer<typeof MarkerCreatedEventSchema>;

export const DURABLE_EVENT_SCHEMAS = {
  "message.created": MessageCreatedEventSchema,
  "message.updated": MessageUpdatedEventSchema,
  "message.deleted": MessageDeletedEventSchema,
  "message.feedback": MessageFeedbackEventSchema,
  "message.resolution": MessageResolutionEventSchema,
  "run.started": RunStartedEventSchema,
  "tool.started": ToolStartedEventSchema,
  "tool.completed": ToolCompletedEventSchema,
  "subagent.started": SubagentStartedEventSchema,
  "subagent.completed": SubagentCompletedEventSchema,
  "approval.requested": ApprovalRequestedEventSchema,
  "approval.resolved": ApprovalResolvedEventSchema,
  "question.requested": QuestionRequestedEventSchema,
  "question.resolved": QuestionResolvedEventSchema,
  "artifact.created": ArtifactCreatedEventSchema,
  "run.finished": RunFinishedEventSchema,
  "marker.created": MarkerCreatedEventSchema,
} as const satisfies Record<DurableEventType, z.core.$ZodType>;

export { DURABLE_EVENT_TYPES, type DurableEventType, isDurableEventType } from "../event-ids";

export type DurableEventDataMap = {
  [K in DurableEventType]: z.infer<(typeof DURABLE_EVENT_SCHEMAS)[K]>;
};

export const KnownDurableEventEnvelopeSchema = z.discriminatedUnion("event", [
  z.looseObject({ event: z.literal("message.created"), data: MessageCreatedEventSchema }),
  z.looseObject({ event: z.literal("message.updated"), data: MessageUpdatedEventSchema }),
  z.looseObject({ event: z.literal("message.deleted"), data: MessageDeletedEventSchema }),
  z.looseObject({ event: z.literal("message.feedback"), data: MessageFeedbackEventSchema }),
  z.looseObject({ event: z.literal("message.resolution"), data: MessageResolutionEventSchema }),
  z.looseObject({ event: z.literal("run.started"), data: RunStartedEventSchema }),
  z.looseObject({ event: z.literal("tool.started"), data: ToolStartedEventSchema }),
  z.looseObject({ event: z.literal("tool.completed"), data: ToolCompletedEventSchema }),
  z.looseObject({ event: z.literal("subagent.started"), data: SubagentStartedEventSchema }),
  z.looseObject({ event: z.literal("subagent.completed"), data: SubagentCompletedEventSchema }),
  z.looseObject({ event: z.literal("approval.requested"), data: ApprovalRequestedEventSchema }),
  z.looseObject({ event: z.literal("approval.resolved"), data: ApprovalResolvedEventSchema }),
  z.looseObject({ event: z.literal("question.requested"), data: QuestionRequestedEventSchema }),
  z.looseObject({ event: z.literal("question.resolved"), data: QuestionResolvedEventSchema }),
  z.looseObject({ event: z.literal("artifact.created"), data: ArtifactCreatedEventSchema }),
  z.looseObject({ event: z.literal("run.finished"), data: RunFinishedEventSchema }),
  z.looseObject({ event: z.literal("marker.created"), data: MarkerCreatedEventSchema }),
]);
export type KnownDurableEventEnvelope = z.infer<typeof KnownDurableEventEnvelopeSchema>;

export const UnknownDurableEventEnvelopeSchema = z
  .looseObject({
    event: NonEmptyStringSchema,
    data: DurableEventBaseSchema,
  })
  .check(
    z.refine(
      (envelope) => !(envelope.event in DURABLE_EVENT_SCHEMAS),
      "Known durable event failed schema validation",
    ),
  );
export type UnknownDurableEventEnvelope = z.infer<typeof UnknownDurableEventEnvelopeSchema>;

export const DurableEventEnvelopeSchema = z.union([
  KnownDurableEventEnvelopeSchema,
  UnknownDurableEventEnvelopeSchema,
]);
export type DurableEventEnvelope = z.infer<typeof DurableEventEnvelopeSchema>;

export const HistoryResponseSchema = z.looseObject({
  events: z.array(DurableEventEnvelopeSchema),
  has_more: z.boolean(),
});
export type HistoryResponse = z.infer<typeof HistoryResponseSchema>;

// ---------------------------------------------------------------------------
// Live & control events (12)
// ---------------------------------------------------------------------------

export const ActiveRunSchema = z.looseObject({
  run_id: NonEmptyStringSchema,
  trigger: RunTriggerSchema,
  model: z.optional(NonEmptyStringSchema),
  started_at: TimestampSchema,
  wait: z.optional(RunWaitSchema),
});
export type ActiveRun = z.infer<typeof ActiveRunSchema>;

export const SessionSnapshotEventSchema = z.looseObject({
  epoch: EpochSchema,
  last_seq: NonNegativeIntSchema,
  session: SessionSummarySchema,
  events: z.array(DurableEventEnvelopeSchema),
  pending_approvals: z.array(ApprovalRequestSchema),
  open_questions: z.array(QuestionRequestSchema),
  active_runs: z.array(ActiveRunSchema),
  options: z.optional(z.array(SessionOptionSchema)),
  plan: z.optional(z.nullable(SessionPlanSchema)),
});
export type SessionSnapshotEvent = z.infer<typeof SessionSnapshotEventSchema>;

/** Non-durable session summary update (carries no durable `seq`). */
export const SessionUpdatedEventSchema = SessionSummarySchema;
export type SessionUpdatedEvent = z.infer<typeof SessionUpdatedEventSchema>;

/** Non-durable session deletion notice (carries no durable `seq`). */
export const SessionDeletedEventSchema = z.looseObject({
  session_id: NonEmptyStringSchema,
});
export type SessionDeletedEvent = z.infer<typeof SessionDeletedEventSchema>;

/** Initial snapshot event on the backend stream (`GET /usp/v1/events`). */
export const SessionsSnapshotEventSchema = z.looseObject({
  sessions: z.array(SessionSummarySchema),
  pending_approvals: z.array(ApprovalRequestSchema),
  open_questions: z.array(QuestionRequestSchema),
});
export type SessionsSnapshotEvent = z.infer<typeof SessionsSnapshotEventSchema>;

export const MessagePartialEventSchema = z.looseObject({
  run_id: NonEmptyStringSchema,
  message_id: NonEmptyStringSchema,
  parts: z.array(MessagePartSchema),
});
export type MessagePartialEvent = z.infer<typeof MessagePartialEventSchema>;

export const TextDeltaEventSchema = z.looseObject({
  run_id: NonEmptyStringSchema,
  message_id: NonEmptyStringSchema,
  delta: z.string(),
});
export type TextDeltaEvent = z.infer<typeof TextDeltaEventSchema>;

export const ThinkingDeltaEventSchema = z.looseObject({
  run_id: NonEmptyStringSchema,
  message_id: NonEmptyStringSchema,
  delta: z.string(),
});
export type ThinkingDeltaEvent = z.infer<typeof ThinkingDeltaEventSchema>;

export const ToolProgressEventSchema = z.looseObject({
  tool_call_id: NonEmptyStringSchema,
  text: z.string(),
  run_id: z.optional(NonEmptyStringSchema),
});
export type ToolProgressEvent = z.infer<typeof ToolProgressEventSchema>;

export const ReplayCompleteEventSchema = z.looseObject({
  last_seq: NonNegativeIntSchema,
});
export type ReplayCompleteEvent = z.infer<typeof ReplayCompleteEventSchema>;

export const LIVE_AND_CONTROL_EVENT_SCHEMAS = {
  "session.snapshot": SessionSnapshotEventSchema,
  "session.updated": SessionUpdatedEventSchema,
  "session.deleted": SessionDeletedEventSchema,
  "sessions.snapshot": SessionsSnapshotEventSchema,
  "session.options.updated": SessionOptionsUpdatedEventSchema,
  "plan.updated": SessionPlanSchema,
  "plan.removed": PlanRemovedEventSchema,
  "run.wait.updated": RunWaitUpdatedEventSchema,
  "message.partial": MessagePartialEventSchema,
  "text.delta": TextDeltaEventSchema,
  "thinking.delta": ThinkingDeltaEventSchema,
  "tool.progress": ToolProgressEventSchema,
  "live.started": LiveStartedEventSchema,
  "live.transcript": LiveTranscriptEventSchema,
  "live.status": LiveStatusEventSchema,
  "live.composer_pull": LiveComposerPullEventSchema,
  "live.ended": LiveEndedEventSchema,
  "replay.complete": ReplayCompleteEventSchema,
} as const;

export type LiveOrControlEventType = keyof typeof LIVE_AND_CONTROL_EVENT_SCHEMAS;

/** All 34 canonical USP SSE event schemas (used for per-event JSON Schema generation). */
export const ALL_EVENT_SCHEMAS = {
  ...DURABLE_EVENT_SCHEMAS,
  ...LIVE_AND_CONTROL_EVENT_SCHEMAS,
} as const;

export type UspEventType = keyof typeof ALL_EVENT_SCHEMAS;

export const SESSION_STREAM_EVENT_SCHEMAS = {
  ...DURABLE_EVENT_SCHEMAS,
  "session.snapshot": SessionSnapshotEventSchema,
  "session.updated": SessionUpdatedEventSchema,
  "session.deleted": SessionDeletedEventSchema,
  "session.options.updated": SessionOptionsUpdatedEventSchema,
  "plan.updated": SessionPlanSchema,
  "plan.removed": PlanRemovedEventSchema,
  "run.wait.updated": RunWaitUpdatedEventSchema,
  "message.partial": MessagePartialEventSchema,
  "text.delta": TextDeltaEventSchema,
  "thinking.delta": ThinkingDeltaEventSchema,
  "tool.progress": ToolProgressEventSchema,
  "live.started": LiveStartedEventSchema,
  "live.transcript": LiveTranscriptEventSchema,
  "live.status": LiveStatusEventSchema,
  "live.composer_pull": LiveComposerPullEventSchema,
  "live.ended": LiveEndedEventSchema,
  "replay.complete": ReplayCompleteEventSchema,
} as const;

export type SessionStreamEventType = keyof typeof SESSION_STREAM_EVENT_SCHEMAS;

export type SessionStreamEventDataMap = {
  [K in SessionStreamEventType]: z.infer<(typeof SESSION_STREAM_EVENT_SCHEMAS)[K]>;
};

export type KnownSessionStreamEvent = {
  [K in SessionStreamEventType]: {
    known: true;
    durable: K extends DurableEventType ? true : false;
    event: K;
    data: SessionStreamEventDataMap[K];
  };
}[SessionStreamEventType];

export interface UnknownStreamEvent {
  known: false;
  durable: false;
  event: string;
  data: unknown;
}

export type ParsedSessionStreamEvent = KnownSessionStreamEvent | UnknownStreamEvent;

const optionalDurableFields = {
  seq: z.optional(PositiveIntSchema),
  ts: z.optional(TimestampSchema),
};

export const BACKEND_STREAM_EVENT_SCHEMAS = {
  "sessions.snapshot": SessionsSnapshotEventSchema,
  "session.updated": SessionUpdatedEventSchema,
  "session.deleted": SessionDeletedEventSchema,
  "approval.requested": z.extend(ApprovalRequestSchema, optionalDurableFields),
  "approval.resolved": z.extend(ApprovalResolvedPayloadSchema, optionalDurableFields),
  "question.requested": z.extend(QuestionRequestSchema, optionalDurableFields),
  "question.resolved": z.extend(QuestionResolvedPayloadSchema, optionalDurableFields),
} as const;

export type BackendStreamEventType = keyof typeof BACKEND_STREAM_EVENT_SCHEMAS;

export type BackendStreamEventDataMap = {
  [K in BackendStreamEventType]: z.infer<(typeof BACKEND_STREAM_EVENT_SCHEMAS)[K]>;
};

export type KnownBackendStreamEvent = {
  [K in BackendStreamEventType]: {
    known: true;
    event: K;
    data: BackendStreamEventDataMap[K];
  };
}[BackendStreamEventType];

export type ParsedBackendStreamEvent =
  | KnownBackendStreamEvent
  | { known: false; event: string; data: unknown };

export type EventParseResult<T> = { ok: true; value: T } | { ok: false; error: z.core.$ZodError };

export function isSessionStreamEventType(event: string): event is SessionStreamEventType {
  return Object.hasOwn(SESSION_STREAM_EVENT_SCHEMAS, event);
}

export function isBackendStreamEventType(event: string): event is BackendStreamEventType {
  return Object.hasOwn(BACKEND_STREAM_EVENT_SCHEMAS, event);
}

/**
 * Parse a session SSE event. Rejects malformed known events; tolerates unknown event types
 * and unknown fields on known events per USP forward-compatibility rules.
 */
export function parseSessionStreamEvent(
  event: string,
  data: unknown,
): EventParseResult<ParsedSessionStreamEvent> {
  if (!isSessionStreamEventType(event)) {
    return {
      ok: true,
      value: { known: false, durable: false, event, data },
    };
  }
  const schema = SESSION_STREAM_EVENT_SCHEMAS[event];
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    return { ok: false, error: parsed.error };
  }
  return {
    ok: true,
    value: {
      known: true,
      durable: isDurableEventType(event),
      event,
      data: parsed.data,
    } as KnownSessionStreamEvent,
  };
}

/**
 * Parse a backend SSE event (`GET /usp/v1/events`). Rejects malformed known events;
 * tolerates unknown event types and unknown fields.
 */
export function parseBackendStreamEvent(
  event: string,
  data: unknown,
): EventParseResult<ParsedBackendStreamEvent> {
  if (!isBackendStreamEventType(event)) {
    return {
      ok: true,
      value: { known: false, event, data },
    };
  }
  const schema = BACKEND_STREAM_EVENT_SCHEMAS[event];
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    return { ok: false, error: parsed.error };
  }
  return {
    ok: true,
    value: {
      known: true,
      event,
      data: parsed.data,
    } as KnownBackendStreamEvent,
  };
}
