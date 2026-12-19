import * as z from "zod/mini";
import { NonEmptyStringSchema, NonNegativeIntSchema } from "./common";

export const HANDOFF_ARTIFACT_MIME_TYPE = "application/vnd.unharness.handoff+json" as const;

export const HandoffFileRefSchema = z.looseObject({
  path: NonEmptyStringSchema,
  note: z.optional(z.string()),
});
export type HandoffFileRef = z.infer<typeof HandoffFileRefSchema>;

export const HandoffAnchorSchema = z.looseObject({
  entry_id: z.union([NonNegativeIntSchema, NonEmptyStringSchema]),
  preview: z.optional(z.string()),
});
export type HandoffAnchor = z.infer<typeof HandoffAnchorSchema>;

export const HandoffGitSchema = z.looseObject({
  repo: z.optional(NonEmptyStringSchema),
  branch: z.optional(NonEmptyStringSchema),
  base_sha: z.optional(NonEmptyStringSchema),
});
export type HandoffGit = z.infer<typeof HandoffGitSchema>;

export const HandoffArtifactSchema = z.looseObject({
  version: z.literal(1),
  source_backend_id: NonEmptyStringSchema,
  source_session_id: NonEmptyStringSchema,
  title: NonEmptyStringSchema,
  goal: NonEmptyStringSchema,
  summary: z.string(),
  constraints: z.array(z.string()),
  files: z.array(HandoffFileRefSchema),
  anchors: z.array(HandoffAnchorSchema),
  git: z.optional(HandoffGitSchema),
  open_questions: z.array(z.string()),
});
export type HandoffArtifact = z.infer<typeof HandoffArtifactSchema>;

export type HandoffParseResult =
  | { ok: true; handoff: HandoffArtifact }
  | { ok: false; error: string };

/**
 * Parse and validate a JSON-encoded portable handoff artifact payload.
 */
export function parseHandoffArtifact(text: string): HandoffParseResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Invalid JSON",
    };
  }
  const parsed = HandoffArtifactSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = issue?.path?.length ? `${issue.path.join(".")}: ` : "";
    return {
      ok: false,
      error: `${path}${issue?.message ?? "Invalid handoff artifact"}`,
    };
  }
  return { ok: true, handoff: parsed.data };
}
