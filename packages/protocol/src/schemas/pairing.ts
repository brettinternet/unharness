import * as z from "zod/mini";
import { NonEmptyStringSchema, ScopeSchema, TimestampSchema } from "./common";

export const CredentialKindSchema = z.enum(["cookie", "bearer"]);
export type CredentialKind = z.infer<typeof CredentialKindSchema>;

export const PairRequestSchema = z.looseObject({
  code: NonEmptyStringSchema,
  device_name: NonEmptyStringSchema,
  credential: CredentialKindSchema,
});
export type PairRequest = z.infer<typeof PairRequestSchema>;

export const PairResponseSchema = z.looseObject({
  device_id: NonEmptyStringSchema,
  token: z.optional(NonEmptyStringSchema),
  scopes: z.array(ScopeSchema),
});
export type PairResponse = z.infer<typeof PairResponseSchema>;

/** Public device metadata returned by `GET /devices` (never includes token material). */
export const DeviceSummarySchema = z.looseObject({
  device_id: NonEmptyStringSchema,
  device_name: NonEmptyStringSchema,
  scopes: z.array(ScopeSchema),
  credential: CredentialKindSchema,
  created_at: TimestampSchema,
  last_seen_at: z.optional(TimestampSchema),
  current: z.boolean(),
});
export type DeviceSummary = z.infer<typeof DeviceSummarySchema>;

export const ListDevicesResponseSchema = z.looseObject({
  devices: z.array(DeviceSummarySchema),
});
export type ListDevicesResponse = z.infer<typeof ListDevicesResponseSchema>;

export const CreatePairingCodeRequestSchema = z.looseObject({
  scopes: z.optional(z.array(ScopeSchema).check(z.minLength(1))),
});
export type CreatePairingCodeRequest = z.infer<typeof CreatePairingCodeRequestSchema>;

export const CreatePairingCodeResponseSchema = z.looseObject({
  code: NonEmptyStringSchema,
  pair_url: NonEmptyStringSchema,
  scopes: z.array(ScopeSchema),
  expires_at: TimestampSchema,
});
export type CreatePairingCodeResponse = z.infer<typeof CreatePairingCodeResponseSchema>;
