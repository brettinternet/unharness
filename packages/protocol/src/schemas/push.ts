import * as z from "zod/mini";
import {
  Base64Url12BytesSchema,
  Base64Url32BytesSchema,
  Base64UrlSchema,
  NonEmptyStringSchema,
  NonNegativeIntSchema,
  TimestampSchema,
} from "./common";

export const PushSubscriptionKeysSchema = z.looseObject({
  p256dh: NonEmptyStringSchema,
  auth: NonEmptyStringSchema,
});
export type PushSubscriptionKeys = z.infer<typeof PushSubscriptionKeysSchema>;

export const PushSubscriptionRequestSchema = z.looseObject({
  endpoint: z.url(),
  keys: PushSubscriptionKeysSchema,
  expirationTime: z.optional(z.nullable(z.number())),
  preview_key: z.optional(z.nullable(Base64Url32BytesSchema)),
});
export type PushSubscriptionRequest = z.infer<typeof PushSubscriptionRequestSchema>;

export const PushSubscriptionResponseSchema = z.looseObject({
  subscription_id: NonEmptyStringSchema,
});
export type PushSubscriptionResponse = z.infer<typeof PushSubscriptionResponseSchema>;

export const DevicePresenceStateSchema = z.enum(["focused", "visible", "hidden"]);
export type DevicePresenceState = z.infer<typeof DevicePresenceStateSchema>;

export const DevicePresenceRequestSchema = z.looseObject({
  state: DevicePresenceStateSchema,
  session_id: z.optional(z.nullable(NonEmptyStringSchema)),
});
export type DevicePresenceRequest = z.infer<typeof DevicePresenceRequestSchema>;

export const DevicePresenceResponseSchema = z.looseObject({
  state: DevicePresenceStateSchema,
  session_id: z.nullable(NonEmptyStringSchema),
  expires_at: TimestampSchema,
});
export type DevicePresenceResponse = z.infer<typeof DevicePresenceResponseSchema>;

export const PushDoorbellKindSchema = z.enum(["approval", "question", "message"]);
export type PushDoorbellKind = z.infer<typeof PushDoorbellKindSchema>;

export const PushUrgencySchema = z.enum(["low", "normal", "high"]);
export type PushUrgency = z.infer<typeof PushUrgencySchema>;

/** Optional bounded notification tag (1..128 safe chars) to avoid clobbering distinct alerts in the same session. */
export const PushDoorbellTagSchema = z
  .string()
  .check(
    z.minLength(1),
    z.maxLength(128),
    z.regex(
      /^[A-Za-z0-9._:/-]+$/,
      "Notification tag must be 1..128 characters using A-Z, a-z, 0-9, '.', '_', ':', '/', or '-'",
    ),
  );
export type PushDoorbellTag = z.infer<typeof PushDoorbellTagSchema>;

export const SealedPreviewSchema = z.looseObject({
  nonce: Base64Url12BytesSchema,
  ciphertext: Base64UrlSchema,
});
export type SealedPreview = z.infer<typeof SealedPreviewSchema>;

export const SealedPreviewPlaintextSchema = z.looseObject({
  title: z.string(),
  body: z.string(),
});
export type SealedPreviewPlaintext = z.infer<typeof SealedPreviewPlaintextSchema>;

export const PushDoorbellSchema = z.looseObject({
  kind: PushDoorbellKindSchema,
  backend_id: NonEmptyStringSchema,
  session_id: NonEmptyStringSchema,
  target_id: NonEmptyStringSchema,
  urgency: PushUrgencySchema,
  tag: z.optional(PushDoorbellTagSchema),
  expires_at: z.optional(TimestampSchema),
  badge: NonNegativeIntSchema,
  sealed: z.optional(SealedPreviewSchema),
});
export type PushDoorbell = z.infer<typeof PushDoorbellSchema>;

/** W3C Declarative Push API wrapper (`web_push: 8030`) carrying the USP doorbell. */
export const DeclarativePushMessageSchema = z.looseObject({
  web_push: z.literal(8030),
  mutable: z.literal(true),
  app_badge: NonNegativeIntSchema,
  notification: z.looseObject({
    title: z.string(),
    body: z.string(),
    mutable: z.literal(true),
    navigate: z.url(),
    tag: NonEmptyStringSchema,
    data: PushDoorbellSchema,
  }),
});
export type DeclarativePushMessage = z.infer<typeof DeclarativePushMessageSchema>;
