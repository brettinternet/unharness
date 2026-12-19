import * as z from "zod/mini";
import { ApprovalRequestSchema } from "./approvals";
import {
  EpochSchema,
  IdempotencyKeySchema,
  NonEmptyStringSchema,
  NonNegativeIntSchema,
  PositiveIntSchema,
  TimestampSchema,
} from "./common";
import { HandoffArtifactSchema } from "./handoff";
import { CommandInfoSchema } from "./info";
import { QuestionRequestSchema } from "./questions";
import {
  AgentIdentitySchema,
  RunWaitSchema,
  SessionCapabilitiesOverrideSchema,
  SessionContextEntrySchema,
  SessionErrorSchema,
  SessionOptionValueSchema,
} from "./session-model";

export const SessionStatusSchema = z.enum(["idle", "working", "waiting", "error"]);
export type SessionStatus = z.infer<typeof SessionStatusSchema>;

export const SessionSummarySchema = z.looseObject({
  id: NonEmptyStringSchema,
  title: z.string(),
  custom_title: z.optional(z.boolean()),
  status: SessionStatusSchema,
  default: z.optional(z.boolean()),
  durable: z.optional(z.boolean()),
  archived: z.optional(z.boolean()),
  archived_at: z.optional(TimestampSchema),
  agent: z.optional(AgentIdentitySchema),
  context: z.optional(z.array(SessionContextEntrySchema)),
  capabilities: z.optional(SessionCapabilitiesOverrideSchema),
  commands: z.optional(z.array(CommandInfoSchema)),
  wait: z.optional(z.nullable(RunWaitSchema)),
  error: z.optional(z.nullable(SessionErrorSchema)),
  unread_count: NonNegativeIntSchema,
  pending_approvals: NonNegativeIntSchema,
  open_questions: NonNegativeIntSchema,
  updated_at: TimestampSchema,
  epoch: EpochSchema,
  last_seq: NonNegativeIntSchema,
  read_seq: NonNegativeIntSchema,
});
export type SessionSummary = z.infer<typeof SessionSummarySchema>;

export const ListSessionsResponseSchema = z.looseObject({
  sessions: z.array(SessionSummarySchema),
});
export type ListSessionsResponse = z.infer<typeof ListSessionsResponseSchema>;

export const CreateSessionRequestSchema = z.looseObject({
  idempotency_key: IdempotencyKeySchema,
  title: z.optional(z.string()),
  agent_id: z.optional(NonEmptyStringSchema),
  context_id: z.optional(NonEmptyStringSchema),
  initial_message: z.optional(z.string()),
  handoff: z.optional(HandoffArtifactSchema),
  options: z.optional(z.record(NonEmptyStringSchema, SessionOptionValueSchema)),
});
export type CreateSessionRequest = z.infer<typeof CreateSessionRequestSchema>;

export const CreateSessionResponseSchema = z.looseObject({
  session: SessionSummarySchema,
});
export type CreateSessionResponse = z.infer<typeof CreateSessionResponseSchema>;

export const UpdateSessionRequestSchema = z.looseObject({
  title: z.nullable(z.string().check(z.minLength(1), z.maxLength(200))),
});
export type UpdateSessionRequest = z.infer<typeof UpdateSessionRequestSchema>;

export const UpdateSessionResponseSchema = z.looseObject({
  session: SessionSummarySchema,
});
export type UpdateSessionResponse = z.infer<typeof UpdateSessionResponseSchema>;

export const ArchiveSessionResponseSchema = z.looseObject({
  session: SessionSummarySchema,
});
export type ArchiveSessionResponse = z.infer<typeof ArchiveSessionResponseSchema>;

export const AttentionResponseSchema = z.looseObject({
  pending_approvals: z.array(ApprovalRequestSchema),
  open_questions: z.array(QuestionRequestSchema),
});
export type AttentionResponse = z.infer<typeof AttentionResponseSchema>;

export const ReadCursorRequestSchema = z.looseObject({
  seq: NonNegativeIntSchema,
});
export type ReadCursorRequest = z.infer<typeof ReadCursorRequestSchema>;

export const ReadCursorResponseSchema = z.looseObject({
  read_seq: NonNegativeIntSchema,
});
export type ReadCursorResponse = z.infer<typeof ReadCursorResponseSchema>;

export const HistoryQuerySchema = z.looseObject({
  before_seq: z.optional(PositiveIntSchema),
  limit: z.optional(z.int().check(z.gte(1), z.lte(200))),
});
export type HistoryQuery = z.infer<typeof HistoryQuerySchema>;
