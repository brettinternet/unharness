import * as z from "zod/mini";
import { NonEmptyStringSchema, PositiveIntSchema, TimestampSchema } from "./common";
import { MessageRoleSchema } from "./messages";

export const SEARCH_QUERY_MAX_LENGTH = 500;
export const SEARCH_LIMIT_DEFAULT = 20;
export const SEARCH_LIMIT_MAX = 50;
export const SEARCH_SNIPPET_MAX_LENGTH = 300;
export const SEARCH_CURSOR_MAX_LENGTH = 512;

export const SearchMatchKindSchema = z.enum(["message", "artifact", "activity"]);
export type SearchMatchKind = z.infer<typeof SearchMatchKindSchema>;

export const SearchRequestSchema = z.looseObject({
  query: z.string().check(z.minLength(1), z.maxLength(SEARCH_QUERY_MAX_LENGTH)),
  limit: z.optional(z.int().check(z.gte(1), z.lte(SEARCH_LIMIT_MAX))),
  cursor: z.optional(z.string().check(z.minLength(1), z.maxLength(SEARCH_CURSOR_MAX_LENGTH))),
});
export type SearchRequest = z.infer<typeof SearchRequestSchema>;

export const SearchMatchSchema = z.looseObject({
  session_id: NonEmptyStringSchema,
  session_title: z.optional(z.string()),
  seq: PositiveIntSchema,
  ts: TimestampSchema,
  kind: SearchMatchKindSchema,
  message_id: z.optional(NonEmptyStringSchema),
  role: z.optional(MessageRoleSchema),
  artifact_id: z.optional(NonEmptyStringSchema),
  snippet: z.string().check(z.maxLength(SEARCH_SNIPPET_MAX_LENGTH)),
});
export type SearchMatch = z.infer<typeof SearchMatchSchema>;

export const SearchResponseSchema = z.looseObject({
  matches: z.array(SearchMatchSchema),
  has_more: z.boolean(),
  next_cursor: z.optional(z.string().check(z.minLength(1), z.maxLength(SEARCH_CURSOR_MAX_LENGTH))),
});
export type SearchResponse = z.infer<typeof SearchResponseSchema>;
