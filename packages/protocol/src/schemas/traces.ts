import * as z from "zod/mini";
import { NonEmptyStringSchema, NonNegativeIntSchema, TimestampSchema } from "./common";
import { RunUsageSchema } from "./events";

/** Maximum number of spans a single `RunTraceResponse` may contain. */
export const RUN_TRACE_MAX_SPANS = 500;

/**
 * Well-known `RunTraceSpan.kind` values borrowed from the OpenTelemetry GenAI
 * `gen_ai.operation.name` vocabulary.
 *
 * `RunTraceSpan.kind` is intentionally an open string, not a closed enum:
 * backends may emit additional custom values and clients render unknown kinds
 * generically.
 */
export const WELL_KNOWN_RUN_TRACE_SPAN_KINDS = [
  "chat",
  "execute_tool",
  "invoke_agent",
  "generate_content",
  "text_completion",
  "embeddings",
  "create_agent",
] as const;

export type WellKnownRunTraceSpanKind = (typeof WELL_KNOWN_RUN_TRACE_SPAN_KINDS)[number];

/** Open non-empty string for span kind; well-known values live in `WELL_KNOWN_RUN_TRACE_SPAN_KINDS`. */
export const RunTraceSpanKindSchema = NonEmptyStringSchema;
export type RunTraceSpanKind = z.infer<typeof RunTraceSpanKindSchema>;

export const RunTraceSpanStatusSchema = z.enum([
  "ok",
  "error",
  "budget_exceeded",
  "denied",
  "canceled",
]);
export type RunTraceSpanStatus = z.infer<typeof RunTraceSpanStatusSchema>;

/**
 * Metadata-only execution span for `GET /usp/v1/sessions/:id/runs/:run_id/trace`.
 * Spans MUST NOT carry raw tool arguments, outputs, or secrets.
 */
export const RunTraceSpanSchema = z.looseObject({
  span_id: NonEmptyStringSchema,
  parent_span_id: z.optional(NonEmptyStringSchema),
  kind: RunTraceSpanKindSchema,
  name: NonEmptyStringSchema,
  started_at: TimestampSchema,
  duration_ms: NonNegativeIntSchema,
  usage: z.optional(RunUsageSchema),
  status: RunTraceSpanStatusSchema,
  error_code: z.optional(NonEmptyStringSchema),
});
export type RunTraceSpan = z.infer<typeof RunTraceSpanSchema>;

export const RunTraceResponseSchema = z.looseObject({
  run_id: NonEmptyStringSchema,
  trace_id: NonEmptyStringSchema,
  truncated: z.optional(z.boolean()),
  spans: z.array(RunTraceSpanSchema).check(z.maxLength(RUN_TRACE_MAX_SPANS)),
});
export type RunTraceResponse = z.infer<typeof RunTraceResponseSchema>;
