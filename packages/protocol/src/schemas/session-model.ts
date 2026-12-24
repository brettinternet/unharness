import * as z from "zod/mini";
import {
  BusyModeSchema,
  IdempotencyKeySchema,
  NonEmptyStringSchema,
  PositiveIntSchema,
  TimestampSchema,
} from "./common";

// ---------------------------------------------------------------------------
// Session metadata (agent identity & working context)
// ---------------------------------------------------------------------------

export const AgentIdentitySchema = z.looseObject({
  id: NonEmptyStringSchema,
  label: NonEmptyStringSchema,
});
export type AgentIdentity = z.infer<typeof AgentIdentitySchema>;

export const SessionContextKindSchema = z.enum(["cwd", "repo", "branch", "host", "other"]);
export type SessionContextKind = z.infer<typeof SessionContextKindSchema>;

export const SessionContextEntrySchema = z.looseObject({
  kind: SessionContextKindSchema,
  value: NonEmptyStringSchema,
  label: z.optional(NonEmptyStringSchema),
});
export type SessionContextEntry = z.infer<typeof SessionContextEntrySchema>;

export const SessionContextOptionSchema = z.looseObject({
  id: NonEmptyStringSchema,
  label: NonEmptyStringSchema,
  entries: z.optional(z.array(SessionContextEntrySchema)),
});
export type SessionContextOption = z.infer<typeof SessionContextOptionSchema>;

// ---------------------------------------------------------------------------
// Session options (select / boolean with category hints)
// ---------------------------------------------------------------------------

export const SessionOptionCategorySchema = z.enum(["model", "mode", "effort", "speed", "other"]);
export type SessionOptionCategory = z.infer<typeof SessionOptionCategorySchema>;

export const SessionOptionChoiceSchema = z.looseObject({
  value: NonEmptyStringSchema,
  label: NonEmptyStringSchema,
  description: z.optional(z.string()),
  group: z.optional(NonEmptyStringSchema),
});
export type SessionOptionChoice = z.infer<typeof SessionOptionChoiceSchema>;

export const SelectSessionOptionSchema = z.looseObject({
  id: NonEmptyStringSchema,
  label: NonEmptyStringSchema,
  description: z.optional(z.string()),
  type: z.literal("select"),
  category: z.optional(SessionOptionCategorySchema),
  value: NonEmptyStringSchema,
  choices: z.array(SessionOptionChoiceSchema),
  mutable_during_run: z.optional(z.boolean()),
});
export type SelectSessionOption = z.infer<typeof SelectSessionOptionSchema>;

export const BooleanSessionOptionSchema = z.looseObject({
  id: NonEmptyStringSchema,
  label: NonEmptyStringSchema,
  description: z.optional(z.string()),
  type: z.literal("boolean"),
  category: z.optional(SessionOptionCategorySchema),
  value: z.boolean(),
  mutable_during_run: z.optional(z.boolean()),
});
export type BooleanSessionOption = z.infer<typeof BooleanSessionOptionSchema>;

export const SessionOptionSchema = z.discriminatedUnion("type", [
  SelectSessionOptionSchema,
  BooleanSessionOptionSchema,
]);
export type SessionOption = z.infer<typeof SessionOptionSchema>;

export const SessionOptionValueSchema = z.union([NonEmptyStringSchema, z.boolean()]);
export type SessionOptionValue = z.infer<typeof SessionOptionValueSchema>;

export const SessionOptionsResponseSchema = z.looseObject({
  options: z.array(SessionOptionSchema),
});
export type SessionOptionsResponse = z.infer<typeof SessionOptionsResponseSchema>;

export const SetSessionOptionRequestSchema = z.looseObject({
  value: SessionOptionValueSchema,
});
export type SetSessionOptionRequest = z.infer<typeof SetSessionOptionRequestSchema>;

export const SessionOptionsChangedBySchema = z.enum(["user", "backend"]);
export type SessionOptionsChangedBy = z.infer<typeof SessionOptionsChangedBySchema>;

export const SessionOptionsUpdatedEventSchema = z.looseObject({
  options: z.array(SessionOptionSchema),
  changed_by: z.optional(SessionOptionsChangedBySchema),
  reason: z.optional(z.string().check(z.maxLength(500))),
});
export type SessionOptionsUpdatedEvent = z.infer<typeof SessionOptionsUpdatedEventSchema>;

// ---------------------------------------------------------------------------
// Session creation capability & per-session capability overrides
// ---------------------------------------------------------------------------

export const CreateSessionCapabilitySchema = z.looseObject({
  agents: z.optional(z.array(AgentIdentitySchema)),
  contexts: z.optional(z.array(SessionContextOptionSchema)),
  allow_title: z.optional(z.boolean()),
  allow_initial_message: z.optional(z.boolean()),
  handoff: z.optional(z.boolean()),
  options: z.optional(z.array(SessionOptionSchema)),
});
export type CreateSessionCapability = z.infer<typeof CreateSessionCapabilitySchema>;

export const SessionCapabilitiesOverrideSchema = z.looseObject({
  default_busy_mode: z.optional(BusyModeSchema),
  steer: z.optional(z.boolean()),
  follow_up: z.optional(z.boolean()),
  stop: z.optional(z.boolean()),
  approvals: z.optional(z.boolean()),
  questions: z.optional(z.boolean()),
  dismiss_question: z.optional(z.boolean()),
  artifacts: z.optional(z.boolean()),
  delete_message: z.optional(z.boolean()),
  message_feedback: z.optional(z.boolean()),
  message_resolution: z.optional(z.boolean()),
  search: z.optional(z.boolean()),
  run_traces: z.optional(z.boolean()),
  session_options: z.optional(z.boolean()),
  plans: z.optional(z.boolean()),
  rename_session: z.optional(z.boolean()),
  archive_session: z.optional(z.boolean()),
  delete_session: z.optional(z.boolean()),
});
export type SessionCapabilitiesOverride = z.infer<typeof SessionCapabilitiesOverrideSchema>;

// ---------------------------------------------------------------------------
// Plans (replaceable non-durable state)
// ---------------------------------------------------------------------------

export const PlanEntryStatusSchema = z.enum(["pending", "in_progress", "completed", "canceled"]);
export type PlanEntryStatus = z.infer<typeof PlanEntryStatusSchema>;

export const PlanEntryPrioritySchema = z.enum(["low", "medium", "high"]);
export type PlanEntryPriority = z.infer<typeof PlanEntryPrioritySchema>;

export const PlanEntrySchema = z.looseObject({
  id: z.optional(NonEmptyStringSchema),
  content: NonEmptyStringSchema,
  status: PlanEntryStatusSchema,
  priority: z.optional(PlanEntryPrioritySchema),
});
export type PlanEntry = z.infer<typeof PlanEntrySchema>;

export const SessionPlanSchema = z.looseObject({
  plan_id: NonEmptyStringSchema,
  run_id: z.optional(NonEmptyStringSchema),
  title: z.optional(NonEmptyStringSchema),
  entries: z.array(PlanEntrySchema),
  updated_at: TimestampSchema,
});
export type SessionPlan = z.infer<typeof SessionPlanSchema>;

export const PlanRemovedEventSchema = z.looseObject({
  plan_id: z.optional(NonEmptyStringSchema),
  run_id: z.optional(NonEmptyStringSchema),
});
export type PlanRemovedEvent = z.infer<typeof PlanRemovedEventSchema>;

// ---------------------------------------------------------------------------
// Provider waits & actionable session/agent-health errors
// ---------------------------------------------------------------------------

export const RunWaitKindSchema = z.enum(["rate_limit", "quota_reset", "retry_backoff"]);
export type RunWaitKind = z.infer<typeof RunWaitKindSchema>;

export const RunWaitSchema = z.looseObject({
  kind: RunWaitKindSchema,
  provider: z.optional(NonEmptyStringSchema),
  pool: z.optional(NonEmptyStringSchema),
  reason: z.string().check(z.maxLength(500)),
  reset_at: z.optional(TimestampSchema),
  attempt: z.optional(PositiveIntSchema),
  max_attempts: z.optional(PositiveIntSchema),
  retry_now: z.optional(z.boolean()),
});
export type RunWait = z.infer<typeof RunWaitSchema>;

export const RunWaitUpdatedEventSchema = z.looseObject({
  run_id: NonEmptyStringSchema,
  wait: z.nullable(RunWaitSchema),
});
export type RunWaitUpdatedEvent = z.infer<typeof RunWaitUpdatedEventSchema>;

export const RetryWaitRequestSchema = z.looseObject({
  idempotency_key: IdempotencyKeySchema,
  run_id: z.optional(NonEmptyStringSchema),
});
export type RetryWaitRequest = z.infer<typeof RetryWaitRequestSchema>;

export const RetryWaitResponseSchema = z.looseObject({
  retried: z.boolean(),
});
export type RetryWaitResponse = z.infer<typeof RetryWaitResponseSchema>;

export const SessionErrorKindSchema = z.enum([
  "auth_required",
  "agent_crashed",
  "quota_exceeded",
  "unavailable",
  "other",
]);
export type SessionErrorKind = z.infer<typeof SessionErrorKindSchema>;

export const SessionErrorSchema = z.looseObject({
  kind: SessionErrorKindSchema,
  message: z.string().check(z.maxLength(500)),
  hint: z.optional(z.string().check(z.maxLength(500))),
  recoverable: z.optional(z.boolean()),
  updated_at: TimestampSchema,
});
export type SessionError = z.infer<typeof SessionErrorSchema>;
