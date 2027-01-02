import * as z from "zod/mini";
import {
  ApprovalOptionSchema,
  ApprovalProvenanceSchema,
  ApprovalRequestSchema,
  ApprovalResolutionItemSchema,
  ApprovalResolutionResultSchema,
  ResolveApprovalsRequestSchema,
  ResolveApprovalsResponseSchema,
} from "./schemas/approvals";
import {
  ArtifactDraftSchema,
  ArtifactMetadataSchema,
  CardArtifactSchema,
  HandoffAnchorSchema,
  HandoffArtifactSchema,
  HandoffFileRefSchema,
  HandoffGitSchema,
  TranscribeResponseSchema,
} from "./schemas/artifacts";
import { ProblemDetailsSchema, USP_BASE_PATH, USP_PROTOCOL_VERSION } from "./schemas/common";
import {
  ActiveRunSchema,
  ALL_EVENT_SCHEMAS,
  BACKEND_STREAM_EVENT_SCHEMAS,
  DURABLE_EVENT_SCHEMAS,
  DurableEventEnvelopeSchema,
  HistoryResponseSchema,
  RunUsageSchema,
  SESSION_STREAM_EVENT_SCHEMAS,
  type UspEventType,
} from "./schemas/events";
import {
  CapabilitiesSchema,
  CommandInfoSchema,
  InfoResponseSchema,
  PushCapabilitySchema,
  VoiceSttCapabilitySchema,
  VoiceSttModelSchema,
  VoiceTtsCapabilitySchema,
  VoiceTtsModelSchema,
  VoiceTtsVoiceSchema,
} from "./schemas/info";
import {
  CreateLiveCallRequestSchema,
  CreateLiveCallResponseSchema,
  LiveAudioClientFrameSchema,
  LiveAudioServerFrameSchema,
  LiveComposerPresenceSchema,
  LiveVoiceCapabilitySchema,
  LiveVoiceModelSchema,
  LiveVoiceVoiceSchema,
  StageLiveCallContextRequestSchema,
  StageLiveCallContextResponseSchema,
} from "./schemas/live-voice";
import {
  AttachmentSchema,
  ClientContextSchema,
  MessageFeedbackRequestSchema,
  MessageFeedbackResponseSchema,
  MessagePartSchema,
  MessageResolutionRequestSchema,
  MessageResolutionResponseSchema,
  MessageSpeechRequestSchema,
  SendMessageRequestSchema,
  SendMessageResponseSchema,
  StopRequestSchema,
  StopResponseSchema,
} from "./schemas/messages";
import {
  CreatePairingCodeRequestSchema,
  CreatePairingCodeResponseSchema,
  DeviceSummarySchema,
  ListDevicesResponseSchema,
  PairRequestSchema,
  PairResponseSchema,
} from "./schemas/pairing";
import {
  DeclarativePushMessageSchema,
  DevicePresenceRequestSchema,
  DevicePresenceResponseSchema,
  PushDoorbellSchema,
  PushSubscriptionRequestSchema,
  PushSubscriptionResponseSchema,
  SealedPreviewPlaintextSchema,
  SealedPreviewSchema,
} from "./schemas/push";
import {
  QuestionItemAnswerSchema,
  QuestionItemSchema,
  QuestionOptionSchema,
  QuestionRequestSchema,
} from "./schemas/questions";
import {
  SearchMatchKindSchema,
  SearchMatchSchema,
  SearchRequestSchema,
  SearchResponseSchema,
} from "./schemas/search";
import {
  AgentIdentitySchema,
  BooleanSessionOptionSchema,
  CreateSessionCapabilitySchema,
  PlanEntrySchema,
  RetryWaitRequestSchema,
  RetryWaitResponseSchema,
  RunWaitSchema,
  SelectSessionOptionSchema,
  SessionCapabilitiesOverrideSchema,
  SessionContextEntrySchema,
  SessionContextOptionSchema,
  SessionErrorSchema,
  SessionOptionChoiceSchema,
  SessionOptionSchema,
  SessionOptionsResponseSchema,
  SessionPlanSchema,
  SetSessionOptionRequestSchema,
} from "./schemas/session-model";
import {
  ArchiveSessionResponseSchema,
  AttentionResponseSchema,
  CreateSessionRequestSchema,
  CreateSessionResponseSchema,
  ListSessionsResponseSchema,
  ReadCursorRequestSchema,
  ReadCursorResponseSchema,
  SessionSummarySchema,
  UpdateSessionRequestSchema,
  UpdateSessionResponseSchema,
} from "./schemas/sessions";
import {
  RunTraceResponseSchema,
  RunTraceSpanSchema,
  RunTraceSpanStatusSchema,
} from "./schemas/traces";
import {
  USAGE_SUMMARY_DAYS_DEFAULT,
  USAGE_SUMMARY_DAYS_MAX,
  UsageBudgetSchema,
  UsageDaySchema,
  UsageGroupRowSchema,
  UsageGroupSchema,
  UsageSummaryResponseSchema,
  UsageTotalsSchema,
} from "./schemas/usage";

export const JSON_SCHEMA_DRAFT_2020_12 = "https://json-schema.org/draft/2020-12/schema" as const;
export const OPENAPI_VERSION = "3.2.0" as const;
export const SCHEMA_BASE_URL = "https://unharness.dev/schemas/usp/v1" as const;

type JsonObject = Record<string, unknown>;

function toComponentSchema(schema: z.core.$ZodType): JsonObject {
  const generated = z.toJSONSchema(schema, {
    target: "draft-2020-12",
    unrepresentable: "any",
  }) as JsonObject;
  const { $schema: _ignored, ...rest } = generated;
  return rest;
}

function eventSchemaComponentName(eventName: string): string {
  const pascal = eventName
    .split(".")
    .map((segment) => (segment[0]?.toUpperCase() ?? "") + segment.slice(1))
    .join("");
  return `${pascal}Event`;
}

export function generatePerEventJsonSchemas(): Record<UspEventType, JsonObject> {
  const result = {} as Record<UspEventType, JsonObject>;
  const eventNames = Object.keys(ALL_EVENT_SCHEMAS).sort() as UspEventType[];

  for (const eventName of eventNames) {
    const schema = ALL_EVENT_SCHEMAS[eventName];
    const generated = z.toJSONSchema(schema, {
      target: "draft-2020-12",
      unrepresentable: "any",
    }) as JsonObject;
    const { $schema: _ignored, ...rest } = generated;
    result[eventName] = {
      $schema: JSON_SCHEMA_DRAFT_2020_12,
      $id: `${SCHEMA_BASE_URL}/events/${eventName}.schema.json`,
      title: eventName,
      ...rest,
    };
  }

  return result;
}

const problemErrorResponse = (description: string): JsonObject => ({
  description,
  content: {
    "application/problem+json": {
      schema: { $ref: "#/components/schemas/ProblemDetails" },
    },
  },
});

const jsonContent = (refName: string): JsonObject => ({
  "application/json": {
    schema: { $ref: `#/components/schemas/${refName}` },
  },
});

export function generateOpenApiDocument(): JsonObject {
  const componentSchemas: Record<string, JsonObject> = {
    ProblemDetails: toComponentSchema(ProblemDetailsSchema),
    CommandInfo: toComponentSchema(CommandInfoSchema),
    LiveVoiceVoice: toComponentSchema(LiveVoiceVoiceSchema),
    LiveVoiceModel: toComponentSchema(LiveVoiceModelSchema),
    LiveVoiceCapability: toComponentSchema(LiveVoiceCapabilitySchema),
    VoiceTtsVoice: toComponentSchema(VoiceTtsVoiceSchema),
    VoiceTtsModel: toComponentSchema(VoiceTtsModelSchema),
    VoiceTtsCapability: toComponentSchema(VoiceTtsCapabilitySchema),
    VoiceSttModel: toComponentSchema(VoiceSttModelSchema),
    VoiceSttCapability: toComponentSchema(VoiceSttCapabilitySchema),
    PushCapability: toComponentSchema(PushCapabilitySchema),
    Capabilities: toComponentSchema(CapabilitiesSchema),
    CreateSessionCapability: toComponentSchema(CreateSessionCapabilitySchema),
    AgentIdentity: toComponentSchema(AgentIdentitySchema),
    SessionContextEntry: toComponentSchema(SessionContextEntrySchema),
    SessionContextOption: toComponentSchema(SessionContextOptionSchema),
    SessionCapabilitiesOverride: toComponentSchema(SessionCapabilitiesOverrideSchema),
    SessionOptionChoice: toComponentSchema(SessionOptionChoiceSchema),
    SelectSessionOption: toComponentSchema(SelectSessionOptionSchema),
    BooleanSessionOption: toComponentSchema(BooleanSessionOptionSchema),
    SessionOption: toComponentSchema(SessionOptionSchema),
    SessionOptionsResponse: toComponentSchema(SessionOptionsResponseSchema),
    SetSessionOptionRequest: toComponentSchema(SetSessionOptionRequestSchema),
    PlanEntry: toComponentSchema(PlanEntrySchema),
    SessionPlan: toComponentSchema(SessionPlanSchema),
    RunWait: toComponentSchema(RunWaitSchema),
    RetryWaitRequest: toComponentSchema(RetryWaitRequestSchema),
    RetryWaitResponse: toComponentSchema(RetryWaitResponseSchema),
    SessionError: toComponentSchema(SessionErrorSchema),
    InfoResponse: toComponentSchema(InfoResponseSchema),
    CreateLiveCallRequest: toComponentSchema(CreateLiveCallRequestSchema),
    CreateLiveCallResponse: toComponentSchema(CreateLiveCallResponseSchema),
    StageLiveCallContextRequest: toComponentSchema(StageLiveCallContextRequestSchema),
    StageLiveCallContextResponse: toComponentSchema(StageLiveCallContextResponseSchema),
    LiveComposerPresence: toComponentSchema(LiveComposerPresenceSchema),
    LiveAudioClientFrame: toComponentSchema(LiveAudioClientFrameSchema),
    LiveAudioServerFrame: toComponentSchema(LiveAudioServerFrameSchema),
    PairRequest: toComponentSchema(PairRequestSchema),
    PairResponse: toComponentSchema(PairResponseSchema),
    DeviceSummary: toComponentSchema(DeviceSummarySchema),
    ListDevicesResponse: toComponentSchema(ListDevicesResponseSchema),
    CreatePairingCodeRequest: toComponentSchema(CreatePairingCodeRequestSchema),
    CreatePairingCodeResponse: toComponentSchema(CreatePairingCodeResponseSchema),
    SessionSummary: toComponentSchema(SessionSummarySchema),
    ListSessionsResponse: toComponentSchema(ListSessionsResponseSchema),
    CreateSessionRequest: toComponentSchema(CreateSessionRequestSchema),
    CreateSessionResponse: toComponentSchema(CreateSessionResponseSchema),
    UpdateSessionRequest: toComponentSchema(UpdateSessionRequestSchema),
    UpdateSessionResponse: toComponentSchema(UpdateSessionResponseSchema),
    ArchiveSessionResponse: toComponentSchema(ArchiveSessionResponseSchema),
    AttentionResponse: toComponentSchema(AttentionResponseSchema),
    ReadCursorRequest: toComponentSchema(ReadCursorRequestSchema),
    ReadCursorResponse: toComponentSchema(ReadCursorResponseSchema),
    HistoryResponse: toComponentSchema(HistoryResponseSchema),
    SearchMatchKind: toComponentSchema(SearchMatchKindSchema),
    SearchRequest: toComponentSchema(SearchRequestSchema),
    SearchMatch: toComponentSchema(SearchMatchSchema),
    SearchResponse: toComponentSchema(SearchResponseSchema),
    MessagePart: toComponentSchema(MessagePartSchema),
    Attachment: toComponentSchema(AttachmentSchema),
    ClientContext: toComponentSchema(ClientContextSchema),
    SendMessageRequest: toComponentSchema(SendMessageRequestSchema),
    SendMessageResponse: toComponentSchema(SendMessageResponseSchema),
    MessageFeedbackRequest: toComponentSchema(MessageFeedbackRequestSchema),
    MessageFeedbackResponse: toComponentSchema(MessageFeedbackResponseSchema),
    MessageResolutionRequest: toComponentSchema(MessageResolutionRequestSchema),
    MessageResolutionResponse: toComponentSchema(MessageResolutionResponseSchema),
    MessageSpeechRequest: toComponentSchema(MessageSpeechRequestSchema),
    StopRequest: toComponentSchema(StopRequestSchema),
    StopResponse: toComponentSchema(StopResponseSchema),
    ApprovalOption: toComponentSchema(ApprovalOptionSchema),
    ApprovalProvenance: toComponentSchema(ApprovalProvenanceSchema),
    ApprovalRequest: toComponentSchema(ApprovalRequestSchema),
    ApprovalResolutionItem: toComponentSchema(ApprovalResolutionItemSchema),
    ResolveApprovalsRequest: toComponentSchema(ResolveApprovalsRequestSchema),
    ApprovalResolutionResult: toComponentSchema(ApprovalResolutionResultSchema),
    ResolveApprovalsResponse: toComponentSchema(ResolveApprovalsResponseSchema),
    QuestionOption: toComponentSchema(QuestionOptionSchema),
    QuestionItem: toComponentSchema(QuestionItemSchema),
    QuestionItemAnswer: toComponentSchema(QuestionItemAnswerSchema),
    QuestionRequest: toComponentSchema(QuestionRequestSchema),
    ArtifactDraft: toComponentSchema(ArtifactDraftSchema),
    ArtifactMetadata: toComponentSchema(ArtifactMetadataSchema),
    CardArtifact: toComponentSchema(CardArtifactSchema),
    HandoffFileRef: toComponentSchema(HandoffFileRefSchema),
    HandoffAnchor: toComponentSchema(HandoffAnchorSchema),
    HandoffGit: toComponentSchema(HandoffGitSchema),
    HandoffArtifact: toComponentSchema(HandoffArtifactSchema),
    TranscribeResponse: toComponentSchema(TranscribeResponseSchema),
    PushSubscriptionRequest: toComponentSchema(PushSubscriptionRequestSchema),
    PushSubscriptionResponse: toComponentSchema(PushSubscriptionResponseSchema),
    DevicePresenceRequest: toComponentSchema(DevicePresenceRequestSchema),
    DevicePresenceResponse: toComponentSchema(DevicePresenceResponseSchema),
    SealedPreview: toComponentSchema(SealedPreviewSchema),
    SealedPreviewPlaintext: toComponentSchema(SealedPreviewPlaintextSchema),
    PushDoorbell: toComponentSchema(PushDoorbellSchema),
    DeclarativePushMessage: toComponentSchema(DeclarativePushMessageSchema),
    ActiveRun: toComponentSchema(ActiveRunSchema),
    RunUsage: toComponentSchema(RunUsageSchema),
    RunTraceSpanStatus: toComponentSchema(RunTraceSpanStatusSchema),
    RunTraceSpan: toComponentSchema(RunTraceSpanSchema),
    RunTraceResponse: toComponentSchema(RunTraceResponseSchema),
    UsageTotals: toComponentSchema(UsageTotalsSchema),
    UsageBudget: toComponentSchema(UsageBudgetSchema),
    UsageDay: toComponentSchema(UsageDaySchema),
    UsageGroupRow: toComponentSchema(UsageGroupRowSchema),
    UsageGroup: toComponentSchema(UsageGroupSchema),
    UsageSummaryResponse: toComponentSchema(UsageSummaryResponseSchema),
    DurableEventEnvelope: toComponentSchema(DurableEventEnvelopeSchema),
  };

  const eventNames = Object.keys(ALL_EVENT_SCHEMAS).sort() as UspEventType[];
  for (const eventName of eventNames) {
    componentSchemas[eventSchemaComponentName(eventName)] = toComponentSchema(
      ALL_EVENT_SCHEMAS[eventName],
    );
  }

  const sessionStreamEventRefs = (Object.keys(SESSION_STREAM_EVENT_SCHEMAS).sort() as string[]).map(
    (name) => ({
      type: "object",
      required: ["event", "data"],
      properties: {
        id:
          Object.hasOwn(DURABLE_EVENT_SCHEMAS, name) || name === "session.snapshot"
            ? { type: "string", pattern: "^[^:\\s]+:[0-9]+$" }
            : undefined,
        event: { const: name },
        data: { $ref: `#/components/schemas/${eventSchemaComponentName(name)}` },
      },
    }),
  );

  const backendStreamEventRefs = (Object.keys(BACKEND_STREAM_EVENT_SCHEMAS).sort() as string[]).map(
    (name) => ({
      type: "object",
      required: ["event", "data"],
      properties: {
        event: { const: name },
        data: { $ref: `#/components/schemas/${eventSchemaComponentName(name)}` },
      },
    }),
  );

  // Strip undefined properties from sessionStreamEventRefs cleanly.
  const cleanSessionStreamRefs = sessionStreamEventRefs.map((item) => {
    const props: Record<string, unknown> = {
      event: item.properties.event,
      data: item.properties.data,
    };
    if (item.properties.id !== undefined) {
      props.id = item.properties.id;
    }
    return {
      type: item.type,
      required: item.required,
      properties: props,
    };
  });

  const sessionIdParam: JsonObject = {
    name: "id",
    in: "path",
    required: true,
    description: "Opaque session identifier",
    schema: { type: "string", minLength: 1 },
  };

  const runIdParam: JsonObject = {
    name: "run_id",
    in: "path",
    required: true,
    description: "Opaque run identifier",
    schema: { type: "string", minLength: 1 },
  };

  const liveCallIdParam: JsonObject = {
    name: "call_id",
    in: "path",
    required: true,
    description: "Opaque live voice call identifier",
    schema: { type: "string", minLength: 1 },
  };

  const stagedIdParam: JsonObject = {
    name: "staged_id",
    in: "path",
    required: true,
    description: "Opaque staged live context identifier",
    schema: { type: "string", minLength: 1 },
  };

  const deviceIdParam: JsonObject = {
    name: "device_id",
    in: "path",
    required: true,
    description: "Opaque device identifier",
    schema: { type: "string", minLength: 1 },
  };

  const defaultAuthErrors: Record<string, JsonObject> = {
    "401": problemErrorResponse("Unauthorized"),
    "403": problemErrorResponse("Forbidden (missing required scope)"),
  };

  return {
    openapi: OPENAPI_VERSION,
    jsonSchemaDialect: JSON_SCHEMA_DRAFT_2020_12,
    info: {
      title: "Unharness Session Protocol (USP)",
      version: USP_PROTOCOL_VERSION,
      summary: "Minimal HTTP + resumable SSE protocol for durable personal AI assistants",
      description:
        "Canonical wire contract for USP (usp/1) under /usp/v1. Credentials are passed only via Authorization: Bearer header or same-origin HttpOnly cookie, never in URL query strings.",
    },
    servers: [
      {
        url: USP_BASE_PATH,
        description: "USP v0 base path mounted on the backend origin",
      },
    ],
    security: [{ bearerAuth: [] }, { cookieAuth: [] }],
    paths: {
      "/info": {
        get: {
          operationId: "getInfo",
          summary: "Backend identity, protocol version, scopes, commands, and capabilities",
          responses: {
            "200": {
              description: "Backend capability metadata",
              content: jsonContent("InfoResponse"),
            },
            "401": problemErrorResponse("Unauthorized"),
          },
        },
      },
      "/pair": {
        post: {
          operationId: "pairDevice",
          summary: "Exchange a single-use pairing code for a scoped device credential",
          security: [],
          requestBody: {
            required: true,
            content: jsonContent("PairRequest"),
          },
          responses: {
            "200": {
              description: "Paired device credential (token omitted when credential is cookie)",
              content: jsonContent("PairResponse"),
            },
            "400": problemErrorResponse("Invalid pairing request"),
            "401": problemErrorResponse("Invalid or expired pairing code"),
          },
        },
      },
      "/devices/current": {
        delete: {
          operationId: "revokeCurrentDevice",
          summary: "Revoke the calling device credential",
          responses: {
            "204": { description: "Credential revoked" },
            "401": problemErrorResponse("Unauthorized"),
          },
        },
      },
      "/devices": {
        get: {
          operationId: "listDevices",
          summary:
            "List active paired devices without token material (requires device_admin capability and admin scope)",
          responses: {
            "200": {
              description: "Active paired devices",
              content: jsonContent("ListDevicesResponse"),
            },
            "501": problemErrorResponse("Capability unsupported"),
            ...defaultAuthErrors,
          },
        },
      },
      "/devices/{device_id}": {
        delete: {
          operationId: "revokeDevice",
          summary:
            "Revoke a paired device, closing its live streams and deleting its push state (requires device_admin capability and admin scope)",
          parameters: [deviceIdParam],
          responses: {
            "204": { description: "Device revoked" },
            "404": problemErrorResponse("Device not found"),
            "501": problemErrorResponse("Capability unsupported"),
            ...defaultAuthErrors,
          },
        },
      },
      "/devices/pairing-codes": {
        post: {
          operationId: "createPairingCode",
          summary:
            "Mint a single-use expiring pairing code whose scopes never exceed the caller's (requires device_admin capability and admin scope)",
          requestBody: {
            required: false,
            content: jsonContent("CreatePairingCodeRequest"),
          },
          responses: {
            "201": {
              description: "Minted pairing code and fragment URL",
              content: jsonContent("CreatePairingCodeResponse"),
            },
            "400": problemErrorResponse("Invalid request"),
            "429": problemErrorResponse("Rate limited"),
            "501": problemErrorResponse("Capability unsupported"),
            ...defaultAuthErrors,
          },
        },
      },
      "/sessions": {
        get: {
          operationId: "listSessions",
          summary: "List sessions with unread, approval, and question counts",
          responses: {
            "200": {
              description: "Session index",
              content: jsonContent("ListSessionsResponse"),
            },
            ...defaultAuthErrors,
          },
        },
        post: {
          operationId: "createSession",
          summary: "Create a new session (requires create_session capability and send scope)",
          requestBody: {
            required: true,
            content: jsonContent("CreateSessionRequest"),
          },
          responses: {
            "201": {
              description: "Created session",
              content: jsonContent("CreateSessionResponse"),
            },
            "400": problemErrorResponse("Invalid request"),
            "409": problemErrorResponse("Idempotency key reused with different payload"),
            "501": problemErrorResponse("Capability unsupported"),
            "503": problemErrorResponse("Agent could not be started"),
            ...defaultAuthErrors,
          },
        },
      },
      "/sessions/{id}": {
        patch: {
          operationId: "updateSession",
          summary:
            "Rename a session or reset a custom title to null (requires rename_session capability and send scope)",
          parameters: [sessionIdParam],
          requestBody: {
            required: true,
            content: jsonContent("UpdateSessionRequest"),
          },
          responses: {
            "200": {
              description: "Updated session summary",
              content: jsonContent("UpdateSessionResponse"),
            },
            "400": problemErrorResponse("Invalid title"),
            "404": problemErrorResponse("Session not found"),
            "501": problemErrorResponse("rename_session capability unsupported"),
            ...defaultAuthErrors,
          },
        },
        delete: {
          operationId: "deleteSession",
          summary:
            "Permanently delete a session, stopping active runs and withdrawing pending attention (requires delete_session capability and read + send scopes)",
          parameters: [sessionIdParam],
          responses: {
            "204": { description: "Session deleted" },
            "404": problemErrorResponse("Session not found"),
            "409": problemErrorResponse("Cannot delete the default session"),
            "501": problemErrorResponse("delete_session capability unsupported"),
            ...defaultAuthErrors,
          },
        },
      },
      "/sessions/{id}/archive": {
        post: {
          operationId: "archiveSession",
          summary:
            "Archive a session, stopping active runs and withdrawing pending attention (requires archive_session capability and send scope)",
          parameters: [sessionIdParam],
          responses: {
            "200": {
              description: "Archived session summary",
              content: jsonContent("ArchiveSessionResponse"),
            },
            "404": problemErrorResponse("Session not found"),
            "409": problemErrorResponse("Cannot archive the default session"),
            "501": problemErrorResponse("archive_session capability unsupported"),
            ...defaultAuthErrors,
          },
        },
      },
      "/sessions/{id}/restore": {
        post: {
          operationId: "restoreSession",
          summary:
            "Restore an archived session (requires archive_session capability and send scope)",
          parameters: [sessionIdParam],
          responses: {
            "200": {
              description: "Restored session summary",
              content: jsonContent("ArchiveSessionResponse"),
            },
            "404": problemErrorResponse("Session not found"),
            "501": problemErrorResponse("archive_session capability unsupported"),
            ...defaultAuthErrors,
          },
        },
      },
      "/sessions/{id}/options": {
        get: {
          operationId: "getSessionOptions",
          summary:
            "Fetch backend-declared options and current values for a session (requires session_options capability and read scope)",
          parameters: [sessionIdParam],
          responses: {
            "200": {
              description: "Session options",
              content: jsonContent("SessionOptionsResponse"),
            },
            "404": problemErrorResponse("Session not found"),
            "501": problemErrorResponse("session_options capability unsupported"),
            ...defaultAuthErrors,
          },
        },
      },
      "/sessions/{id}/options/{option_id}": {
        put: {
          operationId: "setSessionOption",
          summary:
            "Set a session option and receive the full updated options list (requires session_options capability and send scope)",
          parameters: [
            sessionIdParam,
            {
              name: "option_id",
              in: "path",
              required: true,
              description: "Opaque session option identifier",
              schema: { type: "string", minLength: 1 },
            },
          ],
          requestBody: {
            required: true,
            content: jsonContent("SetSessionOptionRequest"),
          },
          responses: {
            "200": {
              description: "Full updated list of session options (including dependent changes)",
              content: jsonContent("SessionOptionsResponse"),
            },
            "400": problemErrorResponse("Invalid option value"),
            "404": problemErrorResponse("Session or option not found"),
            "409": problemErrorResponse("Option cannot be changed while a run is active"),
            "501": problemErrorResponse("session_options capability unsupported"),
            ...defaultAuthErrors,
          },
        },
      },
      "/sessions/{id}/retry": {
        post: {
          operationId: "retrySessionWait",
          summary:
            "Retry an active retryable provider wait immediately (requires wait_status capability and send scope)",
          parameters: [sessionIdParam],
          requestBody: {
            required: true,
            content: jsonContent("RetryWaitRequest"),
          },
          responses: {
            "200": {
              description: "Retry trigger result",
              content: jsonContent("RetryWaitResponse"),
            },
            "404": problemErrorResponse("Session not found"),
            "409": problemErrorResponse("No retryable wait active or idempotency conflict"),
            "501": problemErrorResponse("wait_status capability unsupported"),
            ...defaultAuthErrors,
          },
        },
      },
      "/usage": {
        get: {
          operationId: "getUsageSummary",
          summary:
            "Fetch a bounded backend-wide metadata-only usage aggregate (requires usage_summary capability and read scope)",
          parameters: [
            {
              name: "days",
              in: "query",
              required: false,
              description: `Window of UTC days ending today (default ${USAGE_SUMMARY_DAYS_DEFAULT}, max ${USAGE_SUMMARY_DAYS_MAX}); the backend clamps it to what it retains`,
              schema: {
                type: "integer",
                minimum: 1,
                maximum: USAGE_SUMMARY_DAYS_MAX,
                default: USAGE_SUMMARY_DAYS_DEFAULT,
              },
            },
          ],
          responses: {
            "200": {
              description: "Bounded metadata-only usage summary",
              content: jsonContent("UsageSummaryResponse"),
            },
            "400": problemErrorResponse("Invalid days window"),
            "501": problemErrorResponse("usage_summary capability unsupported"),
            ...defaultAuthErrors,
          },
        },
      },
      "/search": {
        post: {
          operationId: "searchBackendHistory",
          summary:
            "Search durable message text, artifact titles, and activity summaries across all sessions (requires search capability and read scope; query in JSON body, never in URL)",
          requestBody: {
            required: true,
            content: jsonContent("SearchRequest"),
          },
          responses: {
            "200": {
              description: "Bounded plain-text search matches with cursor pagination",
              content: jsonContent("SearchResponse"),
            },
            "400": problemErrorResponse("Invalid search query, limit, or cursor"),
            "501": problemErrorResponse("search capability unsupported"),
            ...defaultAuthErrors,
          },
        },
      },
      "/sessions/{id}/search": {
        post: {
          operationId: "searchSessionHistory",
          summary:
            "Search durable message text, artifact titles, and activity summaries within one session (requires search capability and read scope; query in JSON body, never in URL)",
          parameters: [sessionIdParam],
          requestBody: {
            required: true,
            content: jsonContent("SearchRequest"),
          },
          responses: {
            "200": {
              description: "Bounded plain-text search matches with cursor pagination",
              content: jsonContent("SearchResponse"),
            },
            "400": problemErrorResponse("Invalid search query, limit, or cursor"),
            "404": problemErrorResponse("Session not found"),
            "501": problemErrorResponse("search capability unsupported"),
            ...defaultAuthErrors,
          },
        },
      },
      "/attention": {
        get: {
          operationId: "getAttention",
          summary: "Fetch all pending approvals and open questions across sessions",
          responses: {
            "200": {
              description: "Pending attention items",
              content: jsonContent("AttentionResponse"),
            },
            ...defaultAuthErrors,
          },
        },
      },
      "/events": {
        get: {
          operationId: "streamBackendEvents",
          summary: "Backend SSE stream of session summaries and attention changes",
          responses: {
            "200": {
              description: "Server-Sent Events stream beginning with sessions.snapshot",
              content: {
                "text/event-stream": {
                  itemSchema: {
                    oneOf: [
                      ...backendStreamEventRefs,
                      {
                        type: "object",
                        description: "Forward-compatible unknown event type",
                        required: ["event", "data"],
                        properties: {
                          event: { type: "string", minLength: 1 },
                          data: {},
                        },
                      },
                    ],
                  },
                },
              },
            },
            ...defaultAuthErrors,
          },
        },
      },
      "/sessions/{id}/events": {
        get: {
          operationId: "streamSessionEvents",
          summary: "Resumable session SSE stream (durable replay + live events)",
          parameters: [
            sessionIdParam,
            {
              name: "Last-Event-ID",
              in: "header",
              required: false,
              description: "Last durable event ID in <epoch>:<seq> format",
              schema: { type: "string", pattern: "^[^:\\s]+:[0-9]+$" },
            },
          ],
          responses: {
            "200": {
              description: "Server-Sent Events stream with replay and live deltas",
              content: {
                "text/event-stream": {
                  itemSchema: {
                    oneOf: [
                      ...cleanSessionStreamRefs,
                      {
                        type: "object",
                        description: "Forward-compatible unknown event type",
                        required: ["event", "data"],
                        properties: {
                          id: { type: "string" },
                          event: { type: "string", minLength: 1 },
                          data: {},
                        },
                      },
                    ],
                  },
                },
              },
            },
            "404": problemErrorResponse("Session not found"),
            ...defaultAuthErrors,
          },
        },
      },
      "/sessions/{id}/history": {
        get: {
          operationId: "getSessionHistory",
          summary: "Page older durable session events",
          parameters: [
            sessionIdParam,
            {
              name: "before_seq",
              in: "query",
              required: false,
              description: "Return durable events strictly older than this sequence number",
              schema: { type: "integer", minimum: 1 },
            },
            {
              name: "limit",
              in: "query",
              required: false,
              description: "Maximum number of events to return (1-200)",
              schema: { type: "integer", minimum: 1, maximum: 200 },
            },
          ],
          responses: {
            "200": {
              description: "Page of durable events",
              content: jsonContent("HistoryResponse"),
            },
            "404": problemErrorResponse("Session not found"),
            ...defaultAuthErrors,
          },
        },
      },
      "/sessions/{id}/runs/{run_id}/trace": {
        get: {
          operationId: "getRunTrace",
          summary:
            "Fetch bounded metadata-only execution spans for a run (requires run_traces capability and read scope)",
          parameters: [sessionIdParam, runIdParam],
          responses: {
            "200": {
              description: "Bounded metadata-only run trace",
              content: jsonContent("RunTraceResponse"),
            },
            "404": problemErrorResponse("Session or run trace not found"),
            "501": problemErrorResponse("Capability unsupported"),
            ...defaultAuthErrors,
          },
        },
      },
      "/sessions/{id}/messages": {
        post: {
          operationId: "sendMessage",
          summary:
            "Send a message, steer or queue while busy, invoke a command, or answer a question",
          parameters: [sessionIdParam],
          requestBody: {
            required: true,
            content: jsonContent("SendMessageRequest"),
          },
          responses: {
            "202": {
              description: "Message accepted",
              content: jsonContent("SendMessageResponse"),
            },
            "400": problemErrorResponse("Invalid message or option"),
            "404": problemErrorResponse("Session not found"),
            "409": problemErrorResponse(
              "Run active, question closed, idempotency conflict, or delivery unconfirmed",
            ),
            "413": problemErrorResponse("Attachment or request payload too large"),
            "415": problemErrorResponse("Attachment MIME type is not accepted by this backend"),
            "422": problemErrorResponse("Agent refused the message"),
            "503": problemErrorResponse("Agent could not be started or reached"),
            ...defaultAuthErrors,
          },
        },
      },
      "/sessions/{id}/messages/{message_id}": {
        delete: {
          operationId: "deleteMessage",
          summary: "Permanently remove a settled message from the session timeline",
          parameters: [
            sessionIdParam,
            {
              name: "message_id",
              in: "path",
              required: true,
              description: "Opaque message identifier to remove from the timeline",
              schema: { type: "string", minLength: 1 },
            },
          ],
          responses: {
            "204": { description: "Message removed from the timeline" },
            "404": problemErrorResponse("Session or message not found"),
            "409": problemErrorResponse("Queued message must be canceled before removal"),
            "501": problemErrorResponse("delete_message capability unsupported"),
            ...defaultAuthErrors,
          },
        },
      },
      "/sessions/{id}/messages/{message_id}/feedback": {
        put: {
          operationId: "setMessageFeedback",
          summary: "Rate (or clear the rating of) a settled assistant message",
          parameters: [
            sessionIdParam,
            {
              name: "message_id",
              in: "path",
              required: true,
              description: "Opaque identifier of the assistant message being rated",
              schema: { type: "string", minLength: 1 },
            },
          ],
          requestBody: {
            required: true,
            content: jsonContent("MessageFeedbackRequest"),
          },
          responses: {
            "200": {
              description: "Feedback recorded",
              content: jsonContent("MessageFeedbackResponse"),
            },
            "400": problemErrorResponse("Invalid feedback payload"),
            "404": problemErrorResponse("Session or message not found, or message deleted"),
            "409": problemErrorResponse("Target is not an assistant message"),
            "501": problemErrorResponse("message_feedback capability unsupported"),
            ...defaultAuthErrors,
          },
        },
      },
      "/sessions/{id}/messages/{message_id}/resolution": {
        put: {
          operationId: "setMessageResolution",
          summary: "Mark a settled assistant message done, snoozed, or clear its resolution state",
          parameters: [
            sessionIdParam,
            {
              name: "message_id",
              in: "path",
              required: true,
              description: "Opaque identifier of the assistant message being resolved",
              schema: { type: "string", minLength: 1 },
            },
          ],
          requestBody: {
            required: true,
            content: jsonContent("MessageResolutionRequest"),
          },
          responses: {
            "200": {
              description: "Resolution state recorded",
              content: jsonContent("MessageResolutionResponse"),
            },
            "400": problemErrorResponse("Invalid resolution payload"),
            "404": problemErrorResponse("Session or message not found, or message deleted"),
            "409": problemErrorResponse("Target is not an assistant message"),
            "501": problemErrorResponse("message_resolution capability unsupported"),
            ...defaultAuthErrors,
          },
        },
      },
      "/sessions/{id}/messages/{message_id}/speech": {
        post: {
          operationId: "synthesizeMessageSpeech",
          summary: "Synthesize spoken audio for a settled assistant message",
          parameters: [
            sessionIdParam,
            {
              name: "message_id",
              in: "path",
              required: true,
              description: "Opaque identifier of the assistant message to read aloud",
              schema: { type: "string", minLength: 1 },
            },
          ],
          requestBody: {
            required: false,
            content: jsonContent("MessageSpeechRequest"),
          },
          responses: {
            "200": {
              description: "Synthesized spoken audio, streamed as it is synthesized when supported",
              content: {
                "audio/mpeg": {
                  schema: { type: "string", contentEncoding: "binary" },
                },
                "audio/wav": {
                  schema: { type: "string", contentEncoding: "binary" },
                },
                "audio/ogg": {
                  schema: { type: "string", contentEncoding: "binary" },
                },
              },
            },
            "400": problemErrorResponse("Invalid speech request or unsupported model/voice"),
            "404": problemErrorResponse("Session or message not found, or message deleted"),
            "409": problemErrorResponse(
              "Target is not an assistant message or has no speakable text",
            ),
            "501": problemErrorResponse("voice_tts capability unsupported"),
            "502": problemErrorResponse("Upstream speech synthesis error"),
            ...defaultAuthErrors,
          },
        },
      },
      "/sessions/{id}/questions/{question_id}": {
        delete: {
          operationId: "dismissQuestion",
          summary: "Dismiss an open question without answering or waking the assistant",
          parameters: [
            sessionIdParam,
            {
              name: "question_id",
              in: "path",
              required: true,
              description: "Opaque identifier of the open question to dismiss",
              schema: { type: "string", minLength: 1 },
            },
          ],
          responses: {
            "204": { description: "Question dismissed (withdrawn)" },
            "404": problemErrorResponse("Session or question not found"),
            "409": problemErrorResponse("Question is already answered or expired"),
            "501": problemErrorResponse("dismiss_question capability unsupported"),
            ...defaultAuthErrors,
          },
        },
      },
      "/sessions/{id}/read": {
        post: {
          operationId: "advanceReadCursor",
          summary: "Advance the device-independent read cursor for a session",
          parameters: [sessionIdParam],
          requestBody: {
            required: true,
            content: jsonContent("ReadCursorRequest"),
          },
          responses: {
            "200": {
              description: "Updated read cursor",
              content: jsonContent("ReadCursorResponse"),
            },
            "404": problemErrorResponse("Session not found"),
            ...defaultAuthErrors,
          },
        },
      },
      "/sessions/{id}/stop": {
        post: {
          operationId: "stopSessionWork",
          summary: "Stop the active run, a subagent/tool, or cancel a queued message",
          parameters: [sessionIdParam],
          requestBody: {
            required: true,
            content: jsonContent("StopRequest"),
          },
          responses: {
            "200": {
              description: "Stop result",
              content: jsonContent("StopResponse"),
            },
            "404": problemErrorResponse("Session or target not found"),
            "409": problemErrorResponse("Idempotency conflict"),
            "501": problemErrorResponse("Stop target unsupported"),
            ...defaultAuthErrors,
          },
        },
      },
      "/sessions/{id}/live/calls": {
        post: {
          operationId: "createLiveCall",
          summary:
            "Start or transfer a Live Voice call on a session (requires live_voice capability and read + send scopes)",
          parameters: [sessionIdParam],
          requestBody: {
            required: true,
            content: jsonContent("CreateLiveCallRequest"),
          },
          responses: {
            "201": {
              description:
                "Live Voice call established (returns SDP answer for webrtc or single-use audio_ticket for websocket)",
              content: jsonContent("CreateLiveCallResponse"),
            },
            "400": problemErrorResponse("Invalid live call request or malformed SDP offer"),
            "404": problemErrorResponse("Session not found"),
            "409": problemErrorResponse("Idempotency key reused with different payload"),
            "501": problemErrorResponse("live_voice capability or requested transport unsupported"),
            ...defaultAuthErrors,
          },
        },
      },
      "/sessions/{id}/live/calls/{call_id}/context": {
        post: {
          operationId: "stageLiveCallContext",
          summary:
            "Stage silent reference context (notes or attachments) for the next spoken delegation without starting a turn",
          parameters: [sessionIdParam, liveCallIdParam],
          requestBody: {
            required: true,
            content: jsonContent("StageLiveCallContextRequest"),
          },
          responses: {
            "202": {
              description: "Silent context staged for the active live call",
              content: jsonContent("StageLiveCallContextResponse"),
            },
            "400": problemErrorResponse("Invalid context payload"),
            "404": problemErrorResponse("Session or active live call not found"),
            "409": problemErrorResponse("Idempotency key reused with different payload"),
            "413": problemErrorResponse("Attachment or request payload too large"),
            "415": problemErrorResponse("Attachment MIME type is not accepted by this backend"),
            "501": problemErrorResponse("live_voice or context_staging capability unsupported"),
            ...defaultAuthErrors,
          },
        },
      },
      "/sessions/{id}/live/calls/{call_id}/context/{staged_id}": {
        delete: {
          operationId: "unstageLiveCallContext",
          summary:
            "Remove a previously staged silent context item before it is consumed by a delegation",
          parameters: [sessionIdParam, liveCallIdParam, stagedIdParam],
          responses: {
            "204": {
              description: "Staged context removed (idempotent if already removed or consumed)",
            },
            "404": problemErrorResponse("Session or active live call not found"),
            "501": problemErrorResponse("live_voice or context_staging capability unsupported"),
            ...defaultAuthErrors,
          },
        },
      },
      "/sessions/{id}/live/calls/{call_id}/composer": {
        put: {
          operationId: "updateLiveCallComposerPresence",
          summary:
            "Report privacy-preserving composer draft presence metadata (never draft content) for an active live call",
          parameters: [sessionIdParam, liveCallIdParam],
          requestBody: {
            required: true,
            content: jsonContent("LiveComposerPresence"),
          },
          responses: {
            "204": { description: "Composer presence metadata updated" },
            "400": problemErrorResponse("Invalid composer presence payload"),
            "404": problemErrorResponse("Session or active live call not found"),
            "501": problemErrorResponse("live_voice or context_staging capability unsupported"),
            ...defaultAuthErrors,
          },
        },
      },
      "/sessions/{id}/live/calls/{call_id}": {
        delete: {
          operationId: "endLiveCall",
          summary:
            "End an active Live Voice call, close the provider session, release the lock, and append the transcript artifact",
          parameters: [sessionIdParam, liveCallIdParam],
          responses: {
            "204": { description: "Live Voice call ended (idempotent if already ended)" },
            "404": problemErrorResponse("Session not found"),
            "501": problemErrorResponse("live_voice capability unsupported"),
            ...defaultAuthErrors,
          },
        },
      },
      "/sessions/{id}/live/calls/{call_id}/audio": {
        get: {
          operationId: "connectLiveCallAudio",
          summary:
            "Upgrade to a full-duplex WebSocket carrying mono PCM16 binary audio frames and JSON control frames (authenticated via first-frame single-use audio_ticket, never URL credentials)",
          security: [],
          parameters: [sessionIdParam, liveCallIdParam],
          responses: {
            "101": {
              description:
                "Switching Protocols to WebSocket. Client sends LiveAudioClientFrame (`auth`) within 5 seconds; server replies with LiveAudioServerFrame (`ready`) or closes with 4401.",
            },
            "403": problemErrorResponse("Forbidden origin on WebSocket upgrade"),
            "404": problemErrorResponse("Session or active live call not found"),
            "501": problemErrorResponse("websocket live_voice transport unsupported"),
          },
        },
      },
      "/approvals/resolve": {
        post: {
          operationId: "resolveApprovals",
          summary: "Atomically resolve one or more content-bound approvals with echoed action_hash",
          requestBody: {
            required: true,
            content: jsonContent("ResolveApprovalsRequest"),
          },
          responses: {
            "200": {
              description: "Per-item approval resolution results",
              content: jsonContent("ResolveApprovalsResponse"),
            },
            "400": problemErrorResponse("Invalid resolution request"),
            "409": problemErrorResponse("Idempotency conflict"),
            "501": problemErrorResponse("Approvals or batch_approvals unsupported"),
            ...defaultAuthErrors,
          },
        },
      },
      "/artifacts/{id}": {
        get: {
          operationId: "getArtifact",
          summary: "Fetch a full artifact body with ETag and sandboxed CSP headers",
          parameters: [
            {
              name: "id",
              in: "path",
              required: true,
              description: "Opaque artifact identifier",
              schema: { type: "string", minLength: 1 },
            },
          ],
          responses: {
            "200": {
              description: "Artifact body served with its MIME type",
              headers: {
                ETag: { schema: { type: "string" } },
                "X-Content-Type-Options": { schema: { type: "string", const: "nosniff" } },
                "Content-Security-Policy": {
                  schema: { type: "string", const: "sandbox; default-src 'none'" },
                },
              },
              content: {
                "*/*": {
                  schema: { type: "string", contentEncoding: "binary" },
                },
              },
            },
            "304": { description: "Not Modified" },
            "404": problemErrorResponse("Artifact not found"),
            ...defaultAuthErrors,
          },
        },
      },
      "/transcribe": {
        post: {
          operationId: "transcribeAudio",
          summary: "Upload recorded audio and receive a text transcript",
          parameters: [
            {
              name: "model",
              in: "query",
              required: false,
              description:
                "Optional STT model id listed in capabilities.voice_stt.models; unknown or unavailable models fail closed with 400",
              schema: { type: "string", minLength: 1 },
            },
          ],
          requestBody: {
            required: true,
            content: {
              "audio/webm;codecs=opus": {
                schema: { type: "string", contentEncoding: "binary" },
              },
              "audio/mp4": {
                schema: { type: "string", contentEncoding: "binary" },
              },
            },
          },
          responses: {
            "200": {
              description: "Transcript text",
              content: jsonContent("TranscribeResponse"),
            },
            "400": problemErrorResponse("Unsupported audio type or STT model"),
            "413": problemErrorResponse("Audio payload too large"),
            "501": problemErrorResponse("voice_stt capability unsupported"),
            ...defaultAuthErrors,
          },
        },
      },
      "/push/subscriptions": {
        post: {
          operationId: "registerPushSubscription",
          summary: "Register or update a Web Push subscription (and optional sealed preview key)",
          requestBody: {
            required: true,
            content: jsonContent("PushSubscriptionRequest"),
          },
          responses: {
            "200": {
              description: "Registered push subscription",
              content: jsonContent("PushSubscriptionResponse"),
            },
            "400": problemErrorResponse("Invalid push subscription"),
            "501": problemErrorResponse("Push capability unsupported"),
            ...defaultAuthErrors,
          },
        },
      },
      "/push/subscriptions/{id}": {
        delete: {
          operationId: "deletePushSubscription",
          summary: "Unregister a Web Push subscription and delete any stored preview key",
          parameters: [
            {
              name: "id",
              in: "path",
              required: true,
              description: "Opaque push subscription identifier",
              schema: { type: "string", minLength: 1 },
            },
          ],
          responses: {
            "204": { description: "Subscription deleted" },
            "404": problemErrorResponse("Subscription not found"),
            ...defaultAuthErrors,
          },
        },
      },
      "/presence": {
        post: {
          operationId: "reportDevicePresence",
          summary:
            "Report ephemeral device focus/visibility state for cross-device push suppression",
          requestBody: {
            required: true,
            content: jsonContent("DevicePresenceRequest"),
          },
          responses: {
            "200": {
              description: "Recorded device presence with TTL expiration",
              content: jsonContent("DevicePresenceResponse"),
            },
            "400": problemErrorResponse("Invalid presence payload"),
            ...defaultAuthErrors,
          },
        },
      },
    },
    components: {
      securitySchemes: {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
          description: "Per-device 256-bit bearer token sent in Authorization header only",
        },
        cookieAuth: {
          type: "apiKey",
          in: "cookie",
          name: "unharness_session",
          description:
            "Same-origin HttpOnly; Secure; SameSite=Strict cookie issued at pairing (requires exact Origin validation)",
        },
      },
      schemas: componentSchemas,
    },
  };
}

/**
 * Return the full map of relative paths under `packages/protocol/schemas/` to
 * deterministically formatted JSON strings.
 */
export function generateContractFiles(): Map<string, string> {
  const files = new Map<string, string>();

  const perEvent = generatePerEventJsonSchemas();
  for (const eventName of Object.keys(perEvent).sort() as UspEventType[]) {
    files.set(
      `events/${eventName}.schema.json`,
      `${JSON.stringify(perEvent[eventName], null, 2)}\n`,
    );
  }

  files.set("openapi.json", `${JSON.stringify(generateOpenApiDocument(), null, 2)}\n`);
  return files;
}
