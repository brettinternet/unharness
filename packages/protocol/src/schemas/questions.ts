import * as z from "zod/mini";
import { NonEmptyStringSchema, TimestampSchema } from "./common";

export const QuestionOptionSchema = z.looseObject({
  id: NonEmptyStringSchema,
  label: NonEmptyStringSchema,
});
export type QuestionOption = z.infer<typeof QuestionOptionSchema>;

/** Open question payload (shared by `GET /attention`, snapshots, and `question.requested`). */
export const QuestionRequestSchema = z.looseObject({
  session_id: NonEmptyStringSchema,
  question_id: NonEmptyStringSchema,
  prompt: NonEmptyStringSchema,
  options: z.array(QuestionOptionSchema),
  allow_text: z.boolean(),
  expires_at: z.optional(TimestampSchema),
  run_id: z.optional(NonEmptyStringSchema),
});
export type QuestionRequest = z.infer<typeof QuestionRequestSchema>;

export const QuestionResolutionStatusSchema = z.enum(["answered", "expired", "withdrawn"]);
export type QuestionResolutionStatus = z.infer<typeof QuestionResolutionStatusSchema>;
