import * as z from "zod/mini";
import {
  BusyModeSchema,
  IdempotencyKeySchema,
  NonEmptyStringSchema,
  TimestampSchema,
} from "./common";
import { QuestionItemAnswerSchema } from "./questions";

export const TextPartSchema = z.looseObject({
  type: z.literal("text"),
  text: z.string(),
});
export type TextPart = z.infer<typeof TextPartSchema>;

export const ThinkingPartSchema = z.looseObject({
  type: z.literal("thinking"),
  text: z.string(),
});
export type ThinkingPart = z.infer<typeof ThinkingPartSchema>;

export const ArtifactPartSchema = z.looseObject({
  type: z.literal("artifact"),
  artifact_id: NonEmptyStringSchema,
});
export type ArtifactPart = z.infer<typeof ArtifactPartSchema>;

const KNOWN_PART_TYPES = new Set(["text", "thinking", "artifact"]);

/** Forward-compatible message part for unrecognized future part types. */
export const UnknownPartSchema = z
  .looseObject({
    type: NonEmptyStringSchema,
  })
  .check(
    z.refine((part) => !KNOWN_PART_TYPES.has(part.type), "Known message part failed validation"),
  );
export type UnknownPart = z.infer<typeof UnknownPartSchema>;

export const MessagePartSchema = z.union([
  TextPartSchema,
  ThinkingPartSchema,
  ArtifactPartSchema,
  UnknownPartSchema,
]);
export type MessagePart = z.infer<typeof MessagePartSchema>;

export const MessageRoleSchema = z.enum(["user", "assistant", "system"]);
export type MessageRole = z.infer<typeof MessageRoleSchema>;

export const MessageOriginSchema = z.enum(["user", "schedule", "proactive"]);
export type MessageOrigin = z.infer<typeof MessageOriginSchema>;

export const MessageDispositionSchema = z.enum(["started", "steered", "queued", "handled"]);
export type MessageDisposition = z.infer<typeof MessageDispositionSchema>;

export const MessageQueueStatusSchema = z.enum(["started", "canceled"]);
export type MessageQueueStatus = z.infer<typeof MessageQueueStatusSchema>;

export const AttachmentSchema = z.looseObject({
  name: NonEmptyStringSchema,
  mime_type: NonEmptyStringSchema,
  data: NonEmptyStringSchema,
});
export type Attachment = z.infer<typeof AttachmentSchema>;

export const ClientContextSchema = z.looseObject({
  device: z.optional(z.enum(["mobile", "desktop", "tablet", "other"])),
  input: z.optional(z.enum(["text", "voice", "share", "shortcut"])),
  timezone: z.optional(NonEmptyStringSchema),
});
export type ClientContext = z.infer<typeof ClientContextSchema>;

export const SendMessageRequestSchema = z
  .looseObject({
    idempotency_key: IdempotencyKeySchema,
    text: z.optional(z.string()),
    mode: z.optional(BusyModeSchema),
    reply_to: z.optional(NonEmptyStringSchema),
    option_ids: z.optional(z.array(NonEmptyStringSchema).check(z.minLength(1))),
    /** The reply to a grouped question: one entry per member, with `reply_to`. */
    answers: z.optional(z.array(QuestionItemAnswerSchema).check(z.minLength(1))),
    attachments: z.optional(z.array(AttachmentSchema)),
    client_context: z.optional(ClientContextSchema),
  })
  .check(
    z.refine(
      (msg) =>
        (msg.text !== undefined && msg.text.length > 0) ||
        msg.option_ids !== undefined ||
        msg.answers !== undefined ||
        (msg.attachments !== undefined && msg.attachments.length > 0),
      "Message must include non-empty text, option_ids, answers, or at least one attachment",
    ),
    z.refine(
      (msg) => msg.answers === undefined || msg.reply_to !== undefined,
      "answers require reply_to",
    ),
  );
export type SendMessageRequest = z.infer<typeof SendMessageRequestSchema>;

export const SendMessageResponseSchema = z.looseObject({
  message_id: NonEmptyStringSchema,
  disposition: MessageDispositionSchema,
});
export type SendMessageResponse = z.infer<typeof SendMessageResponseSchema>;

export const StopRequestSchema = z.looseObject({
  idempotency_key: IdempotencyKeySchema,
  target_id: z.optional(NonEmptyStringSchema),
});
export type StopRequest = z.infer<typeof StopRequestSchema>;

export const StopResponseSchema = z.looseObject({
  stopped: z.boolean(),
  target_id: z.optional(NonEmptyStringSchema),
});
export type StopResponse = z.infer<typeof StopResponseSchema>;

export const MessageFeedbackRatingSchema = z.enum(["up", "down"]);
export type MessageFeedbackRating = z.infer<typeof MessageFeedbackRatingSchema>;

export const MESSAGE_FEEDBACK_NOTE_MAX_LENGTH = 500;

export const MessageFeedbackRequestSchema = z.looseObject({
  rating: z.nullable(MessageFeedbackRatingSchema),
  note: z.optional(z.string().check(z.maxLength(MESSAGE_FEEDBACK_NOTE_MAX_LENGTH))),
});
export type MessageFeedbackRequest = z.infer<typeof MessageFeedbackRequestSchema>;

export const MessageFeedbackResponseSchema = z.looseObject({
  message_id: NonEmptyStringSchema,
  rating: z.nullable(MessageFeedbackRatingSchema),
  note: z.optional(z.string()),
  updated_at: TimestampSchema,
});
export type MessageFeedbackResponse = z.infer<typeof MessageFeedbackResponseSchema>;

export const MessageResolutionStateSchema = z.enum(["done", "snoozed"]);
export type MessageResolutionState = z.infer<typeof MessageResolutionStateSchema>;

export const MessageResolutionRequestSchema = z
  .looseObject({
    state: z.nullable(MessageResolutionStateSchema),
    snooze_until: z.optional(TimestampSchema),
  })
  .check(
    z.refine(
      (req) =>
        (req.state === "snoozed" && req.snooze_until !== undefined) ||
        (req.state !== "snoozed" && req.snooze_until === undefined),
      "snooze_until is required when state is 'snoozed' and forbidden otherwise",
    ),
  );
export type MessageResolutionRequest = z.infer<typeof MessageResolutionRequestSchema>;

export const MessageResolutionResponseSchema = z.looseObject({
  message_id: NonEmptyStringSchema,
  state: z.nullable(MessageResolutionStateSchema),
  snooze_until: z.optional(TimestampSchema),
  updated_at: TimestampSchema,
});
export type MessageResolutionResponse = z.infer<typeof MessageResolutionResponseSchema>;

export const MessageSpeechRequestSchema = z.looseObject({
  model: z.optional(NonEmptyStringSchema),
  voice: z.optional(NonEmptyStringSchema),
});
export type MessageSpeechRequest = z.infer<typeof MessageSpeechRequestSchema>;
