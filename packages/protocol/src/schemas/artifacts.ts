import * as z from "zod/mini";
import { NonEmptyStringSchema, NonNegativeIntSchema } from "./common";

export const MAX_INLINE_PREVIEW_BYTES = 4096;

export const ArtifactKindSchema = z.enum([
  "markdown",
  "html",
  "svg",
  "diff",
  "image",
  "json",
  "text",
  "draft",
  "card",
]);
export type ArtifactKind = z.infer<typeof ArtifactKindSchema>;

export const ArtifactDraftChannelSchema = z.enum(["email", "sms", "other"]);
export type ArtifactDraftChannel = z.infer<typeof ArtifactDraftChannelSchema>;

export const ArtifactDraftSchema = z.looseObject({
  channel: ArtifactDraftChannelSchema,
  to: z.optional(z.string()),
  subject: z.optional(z.string()),
});
export type ArtifactDraft = z.infer<typeof ArtifactDraftSchema>;

const utf8Encoder = new TextEncoder();

export const InlinePreviewSchema = z.string().check(
  z.maxLength(MAX_INLINE_PREVIEW_BYTES),
  z.refine(
    (value) => utf8Encoder.encode(value).byteLength <= MAX_INLINE_PREVIEW_BYTES,
    `inline_preview must be at most ${MAX_INLINE_PREVIEW_BYTES} UTF-8 bytes`,
  ),
);

export const ArtifactMetadataSchema = z.looseObject({
  artifact_id: NonEmptyStringSchema,
  message_id: z.optional(NonEmptyStringSchema),
  run_id: z.optional(NonEmptyStringSchema),
  kind: ArtifactKindSchema,
  title: z.string(),
  mime_type: NonEmptyStringSchema,
  byte_size: NonNegativeIntSchema,
  inline_preview: z.optional(InlinePreviewSchema),
  draft: z.optional(ArtifactDraftSchema),
});
export type ArtifactMetadata = z.infer<typeof ArtifactMetadataSchema>;

export const TranscribeResponseSchema = z.looseObject({
  text: z.string(),
});
export type TranscribeResponse = z.infer<typeof TranscribeResponseSchema>;

export * from "./card";
