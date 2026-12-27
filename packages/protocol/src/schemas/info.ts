import * as z from "zod/mini";
import {
  BusyModeSchema,
  MimeTypePatternSchema,
  NonEmptyStringSchema,
  NonNegativeIntSchema,
  ScopeSchema,
  USP_PROTOCOL_VERSION,
} from "./common";
import { LiveVoiceCapabilitySchema } from "./live-voice";
import { CreateSessionCapabilitySchema } from "./session-model";

const commandArgFields = {
  value: NonEmptyStringSchema,
  label: z.optional(NonEmptyStringSchema),
  description: z.optional(z.string()),
  args_hint: z.optional(z.string()),
};

export const CommandArgChoiceSchema = z.looseObject(commandArgFields);
export type CommandArgChoice = z.infer<typeof CommandArgChoiceSchema>;

export const CommandArgOptionSchema = z.looseObject({
  ...commandArgFields,
  args: z.optional(z.array(CommandArgChoiceSchema)),
});
export type CommandArgOption = z.infer<typeof CommandArgOptionSchema>;

export const CommandInfoSchema = z.looseObject({
  name: NonEmptyStringSchema,
  description: z.string(),
  args_hint: z.optional(z.string()),
  args: z.optional(z.array(CommandArgOptionSchema)),
});
export type CommandInfo = z.infer<typeof CommandInfoSchema>;

export const PushCapabilitySchema = z.looseObject({
  vapid_public_key: NonEmptyStringSchema,
  sealed_previews: z.optional(z.boolean()),
});
export type PushCapability = z.infer<typeof PushCapabilitySchema>;

export const VoiceTtsVoiceSchema = z.looseObject({
  id: NonEmptyStringSchema,
  label: NonEmptyStringSchema,
});
export type VoiceTtsVoice = z.infer<typeof VoiceTtsVoiceSchema>;

export const VoiceTtsModelSchema = z.looseObject({
  id: NonEmptyStringSchema,
  label: NonEmptyStringSchema,
  voices: z.array(VoiceTtsVoiceSchema).check(z.minLength(1)),
  default_voice: z.optional(NonEmptyStringSchema),
});
export type VoiceTtsModel = z.infer<typeof VoiceTtsModelSchema>;

export const VoiceTtsCapabilitySchema = z.looseObject({
  models: z.optional(z.array(VoiceTtsModelSchema)),
  default_model: z.optional(NonEmptyStringSchema),
  default_voice: z.optional(NonEmptyStringSchema),
});
export type VoiceTtsCapability = z.infer<typeof VoiceTtsCapabilitySchema>;

export const VoiceSttModelSchema = z.looseObject({
  id: NonEmptyStringSchema,
  label: NonEmptyStringSchema,
});
export type VoiceSttModel = z.infer<typeof VoiceSttModelSchema>;

export const VoiceSttCapabilitySchema = z.looseObject({
  models: z.optional(z.array(VoiceSttModelSchema).check(z.minLength(1))),
  default_model: z.optional(NonEmptyStringSchema),
});
export type VoiceSttCapability = z.infer<typeof VoiceSttCapabilitySchema>;

export const CapabilitiesSchema = z.looseObject({
  create_session: z.optional(z.union([z.boolean(), CreateSessionCapabilitySchema])),
  rename_session: z.optional(z.boolean()),
  archive_session: z.optional(z.boolean()),
  delete_session: z.optional(z.boolean()),
  session_options: z.optional(z.boolean()),
  plans: z.optional(z.boolean()),
  wait_status: z.optional(z.boolean()),
  steer: z.optional(z.boolean()),
  follow_up: z.optional(z.boolean()),
  stop: z.optional(z.boolean()),
  approvals: z.optional(z.boolean()),
  batch_approvals: z.optional(z.boolean()),
  questions: z.optional(z.boolean()),
  dismiss_question: z.optional(z.boolean()),
  artifacts: z.optional(z.boolean()),
  voice_stt: z.optional(z.union([z.boolean(), VoiceSttCapabilitySchema])),
  voice_tts: z.optional(z.union([z.boolean(), VoiceTtsCapabilitySchema])),
  delete_message: z.optional(z.boolean()),
  message_feedback: z.optional(z.boolean()),
  message_resolution: z.optional(z.boolean()),
  device_admin: z.optional(z.boolean()),
  search: z.optional(z.boolean()),
  run_traces: z.optional(z.boolean()),
  usage_summary: z.optional(z.boolean()),
  live_voice: z.optional(z.union([z.literal(false), LiveVoiceCapabilitySchema])),
  push: z.optional(z.union([z.literal(false), PushCapabilitySchema])),
});
export type Capabilities = z.infer<typeof CapabilitiesSchema>;

export const InfoResponseSchema = z.looseObject({
  protocol: z.literal(USP_PROTOCOL_VERSION),
  backend_id: NonEmptyStringSchema,
  display_name: NonEmptyStringSchema,
  version: z.optional(NonEmptyStringSchema),
  default_busy_mode: z.optional(BusyModeSchema),
  max_attachment_bytes: z.optional(NonNegativeIntSchema),
  accepted_attachment_types: z.optional(z.array(MimeTypePatternSchema)),
  scopes: z.array(ScopeSchema),
  commands: z.optional(z.array(CommandInfoSchema)),
  capabilities: CapabilitiesSchema,
});
export type InfoResponse = z.infer<typeof InfoResponseSchema>;
