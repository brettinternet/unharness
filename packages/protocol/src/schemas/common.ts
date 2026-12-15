import * as z from "zod/mini";

export const USP_PROTOCOL_VERSION = "usp/1" as const;
export const USP_BASE_PATH = "/usp/v1" as const;

export type UspProtocolVersion = typeof USP_PROTOCOL_VERSION;

export const NonEmptyStringSchema = z.string().check(z.minLength(1));

export const NonNegativeIntSchema = z.int().check(z.gte(0));
export const PositiveIntSchema = z.int().check(z.gte(1));

/** RFC 3339 UTC timestamp (e.g. `2026-12-14T15:04:05Z` or with fractional seconds). */
export const TimestampSchema = z.iso.datetime();

/** UUIDv7 idempotency key scoped per `(device_id, route)`. */
export const IdempotencyKeySchema = z.uuidv7();

/** Random per-session log epoch; must not contain `:` so `<epoch>:<seq>` splits unambiguously. */
export const EpochSchema = z
  .string()
  .check(z.minLength(1), z.regex(/^[^:\s]+$/, "Epoch must not contain ':' or whitespace"));

/** SSE event ID in `<epoch>:<seq>` form. */
export const EventIdSchema = z
  .string()
  .check(z.regex(/^[^:\s]+:[0-9]+$/, "Event ID must be formatted as <epoch>:<seq>"));

export interface ParsedEventId {
  epoch: string;
  seq: number;
}

export function formatEventId(epoch: string, seq: number): string {
  if (!EpochSchema.safeParse(epoch).success) {
    throw new TypeError(`Invalid epoch: ${JSON.stringify(epoch)}`);
  }
  if (!Number.isSafeInteger(seq) || seq < 0) {
    throw new TypeError(`Invalid sequence number: ${String(seq)}`);
  }
  return `${epoch}:${seq}`;
}

export function parseEventId(id: string): ParsedEventId | null {
  const sep = id.indexOf(":");
  if (sep <= 0 || sep !== id.lastIndexOf(":")) {
    return null;
  }
  const epoch = id.slice(0, sep);
  const seqStr = id.slice(sep + 1);
  if (!/^[^:\s]+$/.test(epoch) || !/^(0|[1-9][0-9]*)$/.test(seqStr)) {
    return null;
  }
  const seq = Number(seqStr);
  if (!Number.isSafeInteger(seq)) {
    return null;
  }
  return { epoch, seq };
}

/** Content-bound approval hash: `"sha256:" + 64 lowercase hex chars`. */
export const ActionHashSchema = z
  .string()
  .check(z.regex(/^sha256:[0-9a-f]{64}$/, "action_hash must be sha256:<64 lowercase hex chars>"));

export const ScopeSchema = z.enum(["read", "send", "approve"]);
export type Scope = z.infer<typeof ScopeSchema>;

export const BusyModeSchema = z.enum(["steer", "follow_up"]);
export type BusyMode = z.infer<typeof BusyModeSchema>;

export const ErrorCodeSchema = z.enum([
  "unauthorized",
  "forbidden",
  "not_found",
  "invalid_request",
  "pairing_invalid",
  "run_active",
  "question_closed",
  "capability_unsupported",
  "payload_too_large",
  "rate_limited",
]);
export type ErrorCode = z.infer<typeof ErrorCodeSchema>;

/** RFC 9457 Problem Details (`application/problem+json`) with stable USP `code`. */
export const ProblemDetailsSchema = z.looseObject({
  type: z.optional(NonEmptyStringSchema),
  title: NonEmptyStringSchema,
  status: z.int().check(z.gte(400), z.lte(599)),
  detail: z.optional(z.string()),
  instance: z.optional(NonEmptyStringSchema),
  code: ErrorCodeSchema,
});
export type ProblemDetails = z.infer<typeof ProblemDetailsSchema>;

/** Base64url string without padding. */
export const Base64UrlSchema = z
  .string()
  .check(z.minLength(1), z.regex(/^[A-Za-z0-9_-]+$/, "Must be unpadded base64url"));

/** 32-byte key encoded as unpadded base64url (43 characters). */
export const Base64Url32BytesSchema = z
  .string()
  .check(
    z.regex(
      /^[A-Za-z0-9_-]{43}$/,
      "Must be 32 bytes encoded as unpadded base64url (43 characters)",
    ),
  );

/** 12-byte AES-GCM nonce encoded as unpadded base64url (16 characters). */
export const Base64Url12BytesSchema = z
  .string()
  .check(
    z.regex(
      /^[A-Za-z0-9_-]{16}$/,
      "Must be 12 bytes encoded as unpadded base64url (16 characters)",
    ),
  );
