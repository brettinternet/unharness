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
import { QuestionRequestSchema } from "./questions";

export const SessionStatusSchema = z.enum(["idle", "working", "error"]);
export type SessionStatus = z.infer<typeof SessionStatusSchema>;

export const SessionSummarySchema = z.looseObject({
  id: NonEmptyStringSchema,
  title: z.string(),
  status: SessionStatusSchema,
  default: z.optional(z.boolean()),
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
});
export type CreateSessionRequest = z.infer<typeof CreateSessionRequestSchema>;

export const CreateSessionResponseSchema = z.looseObject({
  session: SessionSummarySchema,
});
export type CreateSessionResponse = z.infer<typeof CreateSessionResponseSchema>;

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
