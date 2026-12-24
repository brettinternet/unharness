import * as z from "zod/mini";
import {
  ActionHashSchema,
  IdempotencyKeySchema,
  NonEmptyStringSchema,
  TimestampSchema,
} from "./common";

export const ApprovalRiskSchema = z.enum(["normal", "high"]);
export type ApprovalRisk = z.infer<typeof ApprovalRiskSchema>;

export const ApprovalOptionKindSchema = z.enum([
  "allow_once",
  "allow_always",
  "reject_once",
  "reject_always",
]);
export type ApprovalOptionKind = z.infer<typeof ApprovalOptionKindSchema>;

export const ApprovalOptionSchema = z.looseObject({
  id: NonEmptyStringSchema,
  label: NonEmptyStringSchema,
  kind: ApprovalOptionKindSchema,
});
export type ApprovalOption = z.infer<typeof ApprovalOptionSchema>;

export const ApprovalProvenanceIntegritySchema = z.enum(["trusted", "untrusted"]);
export type ApprovalProvenanceIntegrity = z.infer<typeof ApprovalProvenanceIntegritySchema>;

export const ApprovalProvenanceConfidentialitySchema = z.enum(["public", "private", "restricted"]);
export type ApprovalProvenanceConfidentiality = z.infer<
  typeof ApprovalProvenanceConfidentialitySchema
>;

export const ApprovalProvenanceScopeSchema = z.enum(["turn", "session"]);
export type ApprovalProvenanceScope = z.infer<typeof ApprovalProvenanceScopeSchema>;

/** Optional provenance display metadata outside `action_hash` (like `warnings`). */
export const ApprovalProvenanceSchema = z.looseObject({
  integrity: ApprovalProvenanceIntegritySchema,
  confidentiality: z.optional(ApprovalProvenanceConfidentialitySchema),
  scope: z.optional(ApprovalProvenanceScopeSchema),
  sources: z.optional(z.array(z.string())),
  turn_sources: z.optional(z.array(z.string())),
});
export type ApprovalProvenance = z.infer<typeof ApprovalProvenanceSchema>;

/** Pending approval payload (shared by `GET /attention`, snapshots, and `approval.requested`). */
export const ApprovalRequestSchema = z.looseObject({
  session_id: NonEmptyStringSchema,
  approval_id: NonEmptyStringSchema,
  tool_name: NonEmptyStringSchema,
  args: z.record(z.string(), z.unknown()),
  action_hash: ActionHashSchema,
  title: z.string(),
  risk: ApprovalRiskSchema,
  host_badge: z.optional(NonEmptyStringSchema),
  warnings: z.array(z.string()),
  provenance: z.optional(ApprovalProvenanceSchema),
  expires_at: TimestampSchema,
  options: z.array(ApprovalOptionSchema).check(z.minLength(1)),
  run_id: z.optional(NonEmptyStringSchema),
});
export type ApprovalRequest = z.infer<typeof ApprovalRequestSchema>;

export const ApprovalResolutionEventStatusSchema = z.enum(["resolved", "expired", "withdrawn"]);
export type ApprovalResolutionEventStatus = z.infer<typeof ApprovalResolutionEventStatusSchema>;

export const ApprovalResolutionItemSchema = z.looseObject({
  approval_id: NonEmptyStringSchema,
  option_id: NonEmptyStringSchema,
  action_hash: ActionHashSchema,
});
export type ApprovalResolutionItem = z.infer<typeof ApprovalResolutionItemSchema>;

export const ResolveApprovalsRequestSchema = z.looseObject({
  idempotency_key: IdempotencyKeySchema,
  resolutions: z.array(ApprovalResolutionItemSchema).check(z.minLength(1)),
});
export type ResolveApprovalsRequest = z.infer<typeof ResolveApprovalsRequestSchema>;

export const ApprovalResolveResultStatusSchema = z.enum([
  "resolved",
  "action_hash_mismatch",
  "already_resolved",
  "expired",
  "not_found",
  "invalid_option",
]);
export type ApprovalResolveResultStatus = z.infer<typeof ApprovalResolveResultStatusSchema>;

export const ApprovalResolutionResultSchema = z.looseObject({
  approval_id: NonEmptyStringSchema,
  status: ApprovalResolveResultStatusSchema,
});
export type ApprovalResolutionResult = z.infer<typeof ApprovalResolutionResultSchema>;

export const ResolveApprovalsResponseSchema = z.looseObject({
  results: z.array(ApprovalResolutionResultSchema),
});
export type ResolveApprovalsResponse = z.infer<typeof ResolveApprovalsResponseSchema>;
