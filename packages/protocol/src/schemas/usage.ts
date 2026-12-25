import * as z from "zod/mini";
import { NonEmptyStringSchema, NonNegativeIntSchema, TimestampSchema } from "./common";

/** Default `days` window for `GET /usp/v1/usage`. */
export const USAGE_SUMMARY_DAYS_DEFAULT = 7;
/** Maximum `days` window and maximum `UsageSummaryResponse.days` length. */
export const USAGE_SUMMARY_DAYS_MAX = 90;
/** Maximum rows in one `UsageGroup`; extra rows are cut and the group sets `truncated: true`. */
export const USAGE_SUMMARY_GROUP_ROWS_MAX = 50;

/**
 * Well-known `UsageGroup.dimension` values. `dimension` is an open non-empty
 * string: backends may emit custom dimensions and clients render unknown ones
 * generically.
 */
export const WELL_KNOWN_USAGE_DIMENSIONS = ["caller", "model", "session", "tool"] as const;
export type WellKnownUsageDimension = (typeof WELL_KNOWN_USAGE_DIMENSIONS)[number];

/**
 * Well-known `UsageBudget.unit` values. `unit` is an open non-empty string:
 * clients render unknown units generically.
 */
export const WELL_KNOWN_USAGE_BUDGET_UNITS = ["usd", "seconds"] as const;
export type WellKnownUsageBudgetUnit = (typeof WELL_KNOWN_USAGE_BUDGET_UNITS)[number];

/** UTC calendar day (`YYYY-MM-DD`). */
export const UsageDateSchema = z.iso.date();

/** Query parameters for `GET /usp/v1/usage` (`days` is a window of UTC days ending today). */
export const UsageSummaryRequestSchema = z.looseObject({
  days: z.optional(z.int().check(z.gte(1), z.lte(USAGE_SUMMARY_DAYS_MAX))),
});
export type UsageSummaryRequest = z.infer<typeof UsageSummaryRequestSchema>;

const usageTotalsFields = {
  input_tokens: z.optional(NonNegativeIntSchema),
  output_tokens: z.optional(NonNegativeIntSchema),
  cache_read_tokens: z.optional(NonNegativeIntSchema),
  cache_write_tokens: z.optional(NonNegativeIntSchema),
  cost_usd: z.optional(z.number()),
  requests: z.optional(NonNegativeIntSchema),
  runs: z.optional(NonNegativeIntSchema),
};

/** `RunUsage` token and cost fields plus `requests` and `runs`; every field is optional. */
export const UsageTotalsSchema = z.looseObject(usageTotalsFields);
export type UsageTotals = z.infer<typeof UsageTotalsSchema>;

export const UsageBudgetSchema = z.looseObject({
  key: NonEmptyStringSchema,
  unit: NonEmptyStringSchema,
  used: z.number(),
  limit: z.number(),
  resets_at: z.optional(TimestampSchema),
});
export type UsageBudget = z.infer<typeof UsageBudgetSchema>;

export const UsageDaySchema = z.looseObject({
  date: UsageDateSchema,
  ...usageTotalsFields,
});
export type UsageDay = z.infer<typeof UsageDaySchema>;

export const UsageGroupRowSchema = z.looseObject({
  key: NonEmptyStringSchema,
  label: z.optional(z.string()),
  session_id: z.optional(NonEmptyStringSchema),
  ...usageTotalsFields,
  calls: z.optional(NonNegativeIntSchema),
  errors: z.optional(NonNegativeIntSchema),
  p50_ms: z.optional(NonNegativeIntSchema),
  p95_ms: z.optional(NonNegativeIntSchema),
});
export type UsageGroupRow = z.infer<typeof UsageGroupRowSchema>;

export const UsageGroupSchema = z.looseObject({
  dimension: NonEmptyStringSchema,
  from: z.optional(UsageDateSchema),
  rows: z.array(UsageGroupRowSchema).check(z.maxLength(USAGE_SUMMARY_GROUP_ROWS_MAX)),
  truncated: z.boolean(),
});
export type UsageGroup = z.infer<typeof UsageGroupSchema>;

/**
 * Backend-wide, metadata-only usage aggregate for `GET /usp/v1/usage`
 * (capability `usage_summary`, scope `read`). Every section is optional.
 */
export const UsageSummaryResponseSchema = z.looseObject({
  from: UsageDateSchema,
  to: UsageDateSchema,
  totals: z.optional(UsageTotalsSchema),
  budgets: z.optional(z.array(UsageBudgetSchema)),
  days: z.optional(z.array(UsageDaySchema).check(z.maxLength(USAGE_SUMMARY_DAYS_MAX))),
  groups: z.optional(z.array(UsageGroupSchema)),
});
export type UsageSummaryResponse = z.infer<typeof UsageSummaryResponseSchema>;
