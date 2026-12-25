import * as z from "zod/mini";
import { NonEmptyStringSchema } from "./common";
import { MessageResolutionStateSchema } from "./messages";

export const CARD_ARTIFACT_MIME_TYPE = "application/vnd.unharness.card+json" as const;
export const CARD_MAX_SECTION_DEPTH = 3 as const;
export const CARD_MAX_SNOOZE_SECONDS = 30 * 86_400;

export const CardToneSchema = z.enum(["neutral", "accent", "ok", "warn", "error"]);
export type CardTone = z.infer<typeof CardToneSchema>;

export const CardTableAlignSchema = z.enum(["left", "center", "right"]);
export type CardTableAlign = z.infer<typeof CardTableAlignSchema>;

export interface SafeCardUrl {
  href: string;
  host: string;
}

/**
 * Validate a card action URL strictly to `http:` or `https:` with a non-empty hostname
 * and no embedded credentials (preventing `javascript:`, `data:`, `file:`, or userinfo spoofing).
 */
export function parseSafeCardUrl(raw: string): SafeCardUrl | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return null;
  }
  if (!parsed.hostname || parsed.username !== "" || parsed.password !== "") {
    return null;
  }
  return { href: parsed.href, host: parsed.host };
}

export const CardHttpUrlSchema = NonEmptyStringSchema.check(
  z.refine(
    (value) => parseSafeCardUrl(value) !== null,
    "URL must be a valid http: or https: URL without embedded credentials",
  ),
);

export const CardHeaderBlockSchema = z.strictObject({
  type: z.literal("header"),
  title: NonEmptyStringSchema,
  subtitle: z.optional(z.string()),
  badge: z.optional(z.string()),
  tone: z.optional(CardToneSchema),
});
export type CardHeaderBlock = z.infer<typeof CardHeaderBlockSchema>;

export const CardFieldItemSchema = z.strictObject({
  label: NonEmptyStringSchema,
  value: z.string(),
  mono: z.optional(z.boolean()),
  copyable: z.optional(z.boolean()),
});
export type CardFieldItem = z.infer<typeof CardFieldItemSchema>;

export const CardFieldsBlockSchema = z.strictObject({
  type: z.literal("fields"),
  items: z.array(CardFieldItemSchema).check(z.minLength(1)),
});
export type CardFieldsBlock = z.infer<typeof CardFieldsBlockSchema>;

export const CardTableColumnSchema = z.strictObject({
  key: NonEmptyStringSchema,
  label: NonEmptyStringSchema,
  align: z.optional(CardTableAlignSchema),
});
export type CardTableColumn = z.infer<typeof CardTableColumnSchema>;

export const CardTableRichCellSchema = z.strictObject({
  text: z.string(),
  badge: z.optional(z.string()),
  tone: z.optional(CardToneSchema),
  mono: z.optional(z.boolean()),
});
export type CardTableRichCell = z.infer<typeof CardTableRichCellSchema>;

export const CardTableCellSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  CardTableRichCellSchema,
]);
export type CardTableCell = z.infer<typeof CardTableCellSchema>;

export const CardTableBlockSchema = z.strictObject({
  type: z.literal("table"),
  columns: z.array(CardTableColumnSchema).check(z.minLength(1)),
  rows: z.array(z.record(z.string(), CardTableCellSchema)),
  sortable: z.optional(z.boolean()),
});
export type CardTableBlock = z.infer<typeof CardTableBlockSchema>;

export const CardListItemSchema = z.strictObject({
  title: NonEmptyStringSchema,
  subtitle: z.optional(z.string()),
  badge: z.optional(z.string()),
  tone: z.optional(CardToneSchema),
  mono: z.optional(z.boolean()),
});
export type CardListItem = z.infer<typeof CardListItemSchema>;

export const CardListBlockSchema = z.strictObject({
  type: z.literal("list"),
  items: z.array(CardListItemSchema).check(z.minLength(1)),
});
export type CardListBlock = z.infer<typeof CardListBlockSchema>;

export const CardCalloutBlockSchema = z.strictObject({
  type: z.literal("callout"),
  tone: CardToneSchema,
  text: NonEmptyStringSchema,
});
export type CardCalloutBlock = z.infer<typeof CardCalloutBlockSchema>;

export const CardCodeBlockSchema = z.strictObject({
  type: z.literal("code"),
  code: z.string(),
  language: z.optional(NonEmptyStringSchema),
  label: z.optional(NonEmptyStringSchema),
});
export type CardCodeBlock = z.infer<typeof CardCodeBlockSchema>;

export const CardActionPlacementSchema = z.enum(["primary", "overflow"]);
export type CardActionPlacement = z.infer<typeof CardActionPlacementSchema>;

export const CardSendMessageActionSchema = z.strictObject({
  action: z.literal("send_message"),
  label: NonEmptyStringSchema,
  text: NonEmptyStringSchema,
  confirm: z.optional(z.boolean()),
  placement: z.optional(CardActionPlacementSchema),
});
export type CardSendMessageAction = z.infer<typeof CardSendMessageActionSchema>;

export const CardOpenArtifactActionSchema = z.strictObject({
  action: z.literal("open_artifact"),
  label: NonEmptyStringSchema,
  artifact_id: NonEmptyStringSchema,
  placement: z.optional(CardActionPlacementSchema),
});
export type CardOpenArtifactAction = z.infer<typeof CardOpenArtifactActionSchema>;

export const CardOpenUrlActionSchema = z.strictObject({
  action: z.literal("open_url"),
  label: NonEmptyStringSchema,
  url: CardHttpUrlSchema,
  placement: z.optional(CardActionPlacementSchema),
});
export type CardOpenUrlAction = z.infer<typeof CardOpenUrlActionSchema>;

export const CardResolveActionSchema = z
  .strictObject({
    action: z.literal("resolve"),
    label: NonEmptyStringSchema,
    state: MessageResolutionStateSchema,
    snooze_seconds: z.optional(z.int().check(z.minimum(60), z.maximum(CARD_MAX_SNOOZE_SECONDS))),
    placement: z.optional(CardActionPlacementSchema),
  })
  .check(
    z.refine(
      (item) =>
        (item.state === "snoozed" && item.snooze_seconds !== undefined) ||
        (item.state !== "snoozed" && item.snooze_seconds === undefined),
      "snooze_seconds is required when state is 'snoozed' and forbidden otherwise",
    ),
  );
export type CardResolveAction = z.infer<typeof CardResolveActionSchema>;

export const CardActionSchema = z.discriminatedUnion("action", [
  CardSendMessageActionSchema,
  CardOpenArtifactActionSchema,
  CardOpenUrlActionSchema,
  CardResolveActionSchema,
]);
export type CardAction = z.infer<typeof CardActionSchema>;

export const CardActionsBlockSchema = z.strictObject({
  type: z.literal("actions"),
  items: z.array(CardActionSchema).check(z.minLength(1)),
});
export type CardActionsBlock = z.infer<typeof CardActionsBlockSchema>;

const LEAF_BLOCK_SCHEMAS = [
  CardHeaderBlockSchema,
  CardFieldsBlockSchema,
  CardTableBlockSchema,
  CardListBlockSchema,
  CardCalloutBlockSchema,
  CardCodeBlockSchema,
  CardActionsBlockSchema,
] as const;

export const CardLeafBlockSchema = z.discriminatedUnion("type", [...LEAF_BLOCK_SCHEMAS]);
export type CardLeafBlock = z.infer<typeof CardLeafBlockSchema>;

// Bounded section nesting depth (max 3 nested sections; depth 4 is rejected).
const CardSectionDepth3Schema = z.strictObject({
  type: z.literal("section"),
  title: NonEmptyStringSchema,
  default_open: z.optional(z.boolean()),
  blocks: z.array(CardLeafBlockSchema),
});

const CardBlockDepth2Schema = z.discriminatedUnion("type", [
  ...LEAF_BLOCK_SCHEMAS,
  CardSectionDepth3Schema,
]);

const CardSectionDepth2Schema = z.strictObject({
  type: z.literal("section"),
  title: NonEmptyStringSchema,
  default_open: z.optional(z.boolean()),
  blocks: z.array(CardBlockDepth2Schema),
});

const CardBlockDepth1Schema = z.discriminatedUnion("type", [
  ...LEAF_BLOCK_SCHEMAS,
  CardSectionDepth2Schema,
]);

export const CardSectionBlockSchema = z.strictObject({
  type: z.literal("section"),
  title: NonEmptyStringSchema,
  default_open: z.optional(z.boolean()),
  blocks: z.array(CardBlockDepth1Schema),
});

export interface CardSectionBlock {
  type: "section";
  title: string;
  default_open?: boolean;
  blocks: CardBlock[];
}

export type CardBlock = CardLeafBlock | CardSectionBlock;

export const CardBlockSchema = z.discriminatedUnion("type", [
  ...LEAF_BLOCK_SCHEMAS,
  CardSectionBlockSchema,
]);

export const CardArtifactSchema = z.strictObject({
  version: z.literal(1),
  title: z.optional(z.string()),
  subtitle: z.optional(z.string()),
  badge: z.optional(z.string()),
  tone: z.optional(CardToneSchema),
  blocks: z.array(CardBlockSchema),
});
export type CardArtifact = z.infer<typeof CardArtifactSchema>;

export type CardParseResult = { ok: true; card: CardArtifact } | { ok: false; error: string };

/**
 * Parse and validate a JSON-encoded declarative card artifact payload.
 */
export function parseCardArtifact(text: string): CardParseResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Invalid JSON",
    };
  }
  const parsed = CardArtifactSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = issue?.path?.length ? `${issue.path.join(".")}: ` : "";
    return {
      ok: false,
      error: `${path}${issue?.message ?? "Invalid card artifact"}`,
    };
  }
  return { ok: true, card: parsed.data };
}
