import * as z from "zod/mini";
import { NonEmptyStringSchema, NonNegativeIntSchema } from "./common";
import { HANDOFF_ARTIFACT_MIME_TYPE } from "./handoff";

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
  "handoff",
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

function normalizeMimeType(mimeType: string): string {
  return mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
}

/**
 * Canonical MIME-to-`ArtifactKind` mapping for user message attachments stored as artifacts.
 * Non-image binary attachments (such as PDFs and archives) map to `"text"` and rely on
 * `mime_type` for client binary metadata/download rendering (`BinaryArtifactCard`).
 */
export function attachmentMimeToArtifactKind(mimeType: string): ArtifactKind {
  const normalized = normalizeMimeType(mimeType);
  if (normalized === "image/svg+xml") return "svg";
  if (normalized.startsWith("image/")) return "image";
  if (normalized === "text/markdown" || normalized === "text/x-markdown") return "markdown";
  if (normalized === "text/html" || normalized === "application/xhtml+xml") return "html";
  if (normalized === "text/x-diff" || normalized === "text/x-patch") return "diff";
  if (normalized === HANDOFF_ARTIFACT_MIME_TYPE) return "handoff";
  if (normalized === "application/json" || normalized.endsWith("+json")) return "json";
  return "text";
}

/**
 * Check whether an attachment MIME type matches a backend's `accepted_attachment_types` list.
 * When `acceptedTypes` is absent (`undefined` or `null`), every MIME type is accepted.
 */
export function isAcceptedAttachmentType(
  mimeType: string,
  acceptedTypes: readonly string[] | null | undefined,
): boolean {
  if (acceptedTypes === undefined || acceptedTypes === null) {
    return true;
  }
  const normalized = normalizeMimeType(mimeType);
  const slashIdx = normalized.indexOf("/");
  if (slashIdx <= 0 || slashIdx === normalized.length - 1) {
    return false;
  }
  const type = normalized.slice(0, slashIdx);
  for (const rawPattern of acceptedTypes) {
    const pattern = normalizeMimeType(rawPattern);
    if (pattern === "*/*") return true;
    if (pattern.endsWith("/*")) {
      if (type === pattern.slice(0, -2)) return true;
    } else if (pattern === normalized) {
      return true;
    }
  }
  return false;
}

export * from "./card";
export * from "./handoff";
