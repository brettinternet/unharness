import * as z from "zod/mini";
import { NonEmptyStringSchema, ScopeSchema } from "./common";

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
