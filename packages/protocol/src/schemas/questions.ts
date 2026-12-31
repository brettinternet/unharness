import * as z from "zod/mini";
import { NonEmptyStringSchema, TimestampSchema } from "./common";

export const QuestionOptionSchema = z.looseObject({
  id: NonEmptyStringSchema,
  label: NonEmptyStringSchema,
  /** Untrusted plain text shown next to the option. */
  description: z.optional(z.string()),
});
export type QuestionOption = z.infer<typeof QuestionOptionSchema>;

/** The fields that make up one question, shared by a plain question and each member of a group. */
const questionFields = {
  prompt: NonEmptyStringSchema,
  options: z.array(QuestionOptionSchema),
  /** A reply may carry several `option_ids`. Omitted means single-select. */
  multi_select: z.optional(z.boolean()),
  allow_text: z.boolean(),
};

/** One member of a grouped question. */
export const QuestionItemSchema = z.looseObject({
  /** Unique within the group; replies name the member with it. */
  id: NonEmptyStringSchema,
  /** Short untrusted plain-text title of the member. */
  header: NonEmptyStringSchema,
  ...questionFields,
});
export type QuestionItem = z.infer<typeof QuestionItemSchema>;

export const QUESTION_GROUP_MIN = 2;
export const QUESTION_GROUP_MAX = 4;

/** Open question payload (shared by `GET /attention`, snapshots, and `question.requested`). */
export const QuestionRequestSchema = z
  .looseObject({
    session_id: NonEmptyStringSchema,
    question_id: NonEmptyStringSchema,
    ...questionFields,
    /**
     * Present for a grouped question, which is answered, dismissed, and expired as one unit.
     * The top-level `prompt` then summarizes the group, `options` is empty, and `allow_text` is
     * `false`.
     */
    questions: z.optional(
      z
        .array(QuestionItemSchema)
        .check(z.minLength(QUESTION_GROUP_MIN), z.maxLength(QUESTION_GROUP_MAX)),
    ),
    expires_at: z.optional(TimestampSchema),
    run_id: z.optional(NonEmptyStringSchema),
  })
  .check(
    z.refine(
      (question) =>
        question.questions === undefined ||
        (question.options.length === 0 &&
          !question.allow_text &&
          question.multi_select !== true &&
          new Set(question.questions.map((item) => item.id)).size === question.questions.length),
      "A grouped question has no top-level options or free text, and unique member ids",
    ),
  );
export type QuestionRequest = z.infer<typeof QuestionRequestSchema>;

/** The answer to one member of a grouped question. */
export const QuestionItemAnswerSchema = z.looseObject({
  id: NonEmptyStringSchema,
  option_ids: z.optional(z.array(NonEmptyStringSchema).check(z.minLength(1))),
  text: z.optional(z.string()),
});
export type QuestionItemAnswer = z.infer<typeof QuestionItemAnswerSchema>;

export const QuestionResolutionStatusSchema = z.enum(["answered", "expired", "withdrawn"]);
export type QuestionResolutionStatus = z.infer<typeof QuestionResolutionStatusSchema>;
