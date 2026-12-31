import { describe, expect, test } from "bun:test";
import {
  ALL_EVENT_SCHEMAS,
  ArchiveSessionResponseSchema,
  ArtifactMetadataSchema,
  AttentionResponseSchema,
  attachmentMimeToArtifactKind,
  CARD_ARTIFACT_MIME_TYPE,
  CardArtifactSchema,
  CreateLiveCallRequestSchema,
  CreateLiveCallResponseSchema,
  CreateSessionRequestSchema,
  DeclarativePushMessageSchema,
  ErrorCodeSchema,
  formatEventId,
  HANDOFF_ARTIFACT_MIME_TYPE,
  HandoffArtifactSchema,
  HistoryResponseSchema,
  InfoResponseSchema,
  isAcceptedAttachmentType,
  LIVE_VOICE_CHANNEL,
  LiveAudioClientFrameSchema,
  LiveAudioServerFrameSchema,
  PairRequestSchema,
  PairResponseSchema,
  ProblemDetailsSchema,
  PushDoorbellSchema,
  PushDoorbellTagSchema,
  PushSubscriptionRequestSchema,
  PushUrgencySchema,
  parseBackendStreamEvent,
  parseCardArtifact,
  parseEventId,
  parseHandoffArtifact,
  parseSafeCardUrl,
  parseSessionStreamEvent,
  ResolveApprovalsRequestSchema,
  ResolveApprovalsResponseSchema,
  RetryWaitRequestSchema,
  RetryWaitResponseSchema,
  RUN_TRACE_MAX_SPANS,
  RunTraceResponseSchema,
  RunUsageSchema,
  SendMessageRequestSchema,
  SendMessageResponseSchema,
  SessionOptionsResponseSchema,
  SessionSnapshotEventSchema,
  SessionSummarySchema,
  SetSessionOptionRequestSchema,
  StageLiveCallContextRequestSchema,
  StageLiveCallContextResponseSchema,
  StopRequestSchema,
  UpdateSessionRequestSchema,
  USAGE_SUMMARY_DAYS_MAX,
  USAGE_SUMMARY_GROUP_ROWS_MAX,
  USP_PROTOCOL_VERSION,
  UsageSummaryResponseSchema,
  WELL_KNOWN_RUN_TRACE_SPAN_KINDS,
} from "../index";

const VALID_UUID_V7 = "01945c90-7a10-7000-8000-000000000001";
const VALID_TS = "2026-12-14T15:04:05Z";
const VALID_HASH = "sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";
const VALID_SESSION_SUMMARY = {
  id: "main",
  title: "Personal Assistant",
  status: "working" as const,
  default: true,
  unread_count: 2,
  pending_approvals: 1,
  open_questions: 0,
  updated_at: VALID_TS,
  epoch: "e7f3a1",
  last_seq: 42,
  read_seq: 40,
};

describe("USP event IDs (<epoch>:<seq>)", () => {
  test("formats and parses valid <epoch>:<seq> IDs", () => {
    expect(formatEventId("e7f3a1", 42)).toBe("e7f3a1:42");
    expect(formatEventId("e7f3a1", 0)).toBe("e7f3a1:0");
    expect(parseEventId("e7f3a1:42")).toEqual({ epoch: "e7f3a1", seq: 42 });
    expect(parseEventId("e7f3a1:0")).toEqual({ epoch: "e7f3a1", seq: 0 });
  });

  test("rejects malformed event IDs", () => {
    expect(parseEventId("")).toBeNull();
    expect(parseEventId("42")).toBeNull();
    expect(parseEventId(":42")).toBeNull();
    expect(parseEventId("e7f3a1:")).toBeNull();
    expect(parseEventId("e7f3a1:-1")).toBeNull();
    expect(parseEventId("e7f3a1:01")).toBeNull();
    expect(parseEventId("a:b:1")).toBeNull();
  });
});

describe("USP request, response, and error schemas", () => {
  test("validates GET /info with capabilities, scopes, commands, and tolerates unknown fields", () => {
    const parsed = InfoResponseSchema.parse({
      protocol: USP_PROTOCOL_VERSION,
      backend_id: "acme-personal",
      display_name: "Personal Assistant",
      default_busy_mode: "steer",
      max_attachment_bytes: 10_485_760,
      scopes: ["read", "send", "approve"],
      commands: [
        { name: "status", description: "Show status", future_flag: true },
        { name: "new", description: "Fresh context", args_hint: "[note]" },
        {
          name: "schedules",
          description: "Manage schedules",
          args_hint: "[all | pause <id>]",
          args: [
            { value: "all", description: "Include inactive" },
            {
              value: "pause",
              description: "Pause schedule",
              args_hint: "<id>",
              args: [{ value: "sched_1", label: "Daily brief", description: "Active" }],
            },
          ],
        },
      ],
      capabilities: {
        create_session: false,
        steer: true,
        follow_up: true,
        stop: true,
        approvals: true,
        batch_approvals: true,
        questions: true,
        artifacts: true,
        voice_stt: true,
        push: { vapid_public_key: "BExamplePublicKey", sealed_previews: true },
        future_capability: true,
      },
      extra_server_field: "kept-for-forward-compat",
    });

    expect(parsed.protocol).toBe("usp/1");
    expect((parsed as Record<string, unknown>).extra_server_field).toBe("kept-for-forward-compat");
  });

  test("rejects GET /info with wrong protocol version or invalid scope", () => {
    expect(
      InfoResponseSchema.safeParse({
        protocol: "usp/99",
        backend_id: "acme",
        display_name: "Acme",
        scopes: ["read"],
        capabilities: {},
      }).success,
    ).toBe(false);

    expect(
      InfoResponseSchema.safeParse({
        protocol: "usp/1",
        backend_id: "acme",
        display_name: "Acme",
        scopes: ["superuser"],
        capabilities: {},
      }).success,
    ).toBe(false);

    expect(
      InfoResponseSchema.safeParse({
        protocol: "usp/1",
        backend_id: "acme",
        display_name: "Acme",
        scopes: ["read", "send", "approve", "admin"],
        capabilities: { device_admin: true },
      }).success,
    ).toBe(true);

    expect(
      InfoResponseSchema.safeParse({
        protocol: "usp/1",
        backend_id: "acme",
        display_name: "Acme",
        accepted_attachment_types: ["image/*", "application/pdf", "text/*"],
        scopes: ["read", "send"],
        capabilities: {},
      }).success,
    ).toBe(true);

    expect(
      InfoResponseSchema.safeParse({
        protocol: "usp/1",
        backend_id: "acme",
        display_name: "Acme",
        accepted_attachment_types: ["not-a-mime-pattern"],
        scopes: ["read"],
        capabilities: {},
      }).success,
    ).toBe(false);
  });

  test("maps attachment MIME types to ArtifactKind and evaluates accepted_attachment_types", () => {
    expect(ErrorCodeSchema.safeParse("unsupported_media_type").success).toBe(true);
    expect(attachmentMimeToArtifactKind("image/png")).toBe("image");
    expect(attachmentMimeToArtifactKind("image/svg+xml")).toBe("svg");
    expect(attachmentMimeToArtifactKind("text/markdown; charset=utf-8")).toBe("markdown");
    expect(attachmentMimeToArtifactKind("text/html")).toBe("html");
    expect(attachmentMimeToArtifactKind("text/x-diff")).toBe("diff");
    expect(attachmentMimeToArtifactKind("application/json")).toBe("json");
    expect(attachmentMimeToArtifactKind("application/pdf")).toBe("text");
    expect(attachmentMimeToArtifactKind("application/zip")).toBe("text");
    expect(attachmentMimeToArtifactKind("application/octet-stream")).toBe("text");

    expect(isAcceptedAttachmentType("application/pdf", undefined)).toBe(true);
    expect(isAcceptedAttachmentType("application/pdf", null)).toBe(true);
    expect(isAcceptedAttachmentType("application/pdf", [])).toBe(false);
    expect(isAcceptedAttachmentType("application/pdf", ["*/*"])).toBe(true);
    expect(isAcceptedAttachmentType("image/jpeg", ["image/*", "application/pdf"])).toBe(true);
    expect(isAcceptedAttachmentType("text/plain; charset=utf-8", ["text/*"])).toBe(true);
    expect(isAcceptedAttachmentType("application/zip", ["image/*", "application/pdf"])).toBe(false);
  });

  test("validates pairing request/response with cookie (omitted token) and bearer", () => {
    expect(
      PairRequestSchema.safeParse({
        code: "secret-code",
        device_name: "Phone",
        credential: "cookie",
      }).success,
    ).toBe(true);

    expect(
      PairResponseSchema.safeParse({
        device_id: "dev_01",
        scopes: ["read", "send", "approve"],
      }).success,
    ).toBe(true);

    expect(
      PairResponseSchema.safeParse({
        device_id: "dev_02",
        token: "tok_256bit",
        scopes: ["send"],
      }).success,
    ).toBe(true);

    expect(
      PairRequestSchema.safeParse({
        code: "",
        device_name: "Phone",
        credential: "cookie",
      }).success,
    ).toBe(false);
  });

  test("validates send message dispositions, quick replies, stop, and rejects empty messages", () => {
    expect(
      SendMessageRequestSchema.safeParse({
        idempotency_key: VALID_UUID_V7,
        text: "Check conflicts",
        mode: "steer",
        client_context: { device: "mobile", input: "voice", timezone: "UTC" },
      }).success,
    ).toBe(true);

    // Quick-reply answer without text
    expect(
      SendMessageRequestSchema.safeParse({
        idempotency_key: VALID_UUID_V7,
        reply_to: "q_01",
        option_ids: ["opt_yes"],
      }).success,
    ).toBe(true);

    // Rejects empty message with neither text, option_ids, nor attachments
    expect(
      SendMessageRequestSchema.safeParse({
        idempotency_key: VALID_UUID_V7,
      }).success,
    ).toBe(false);

    for (const disposition of ["started", "steered", "queued", "handled"] as const) {
      expect(
        SendMessageResponseSchema.safeParse({
          message_id: "msg_01",
          disposition,
        }).success,
      ).toBe(true);
    }

    expect(
      StopRequestSchema.safeParse({
        idempotency_key: VALID_UUID_V7,
        target_id: "msg_queued_01",
      }).success,
    ).toBe(true);
  });

  test("validates approval resolution with all per-item statuses including not_found and invalid_option", () => {
    expect(
      ResolveApprovalsRequestSchema.safeParse({
        idempotency_key: VALID_UUID_V7,
        resolutions: [
          {
            approval_id: "appr_01",
            option_id: "send",
            action_hash: VALID_HASH,
          },
        ],
      }).success,
    ).toBe(true);

    // Rejects malformed action_hash
    expect(
      ResolveApprovalsRequestSchema.safeParse({
        idempotency_key: VALID_UUID_V7,
        resolutions: [
          {
            approval_id: "appr_01",
            option_id: "send",
            action_hash: "md5:1234",
          },
        ],
      }).success,
    ).toBe(false);

    const statuses = [
      "resolved",
      "action_hash_mismatch",
      "already_resolved",
      "expired",
      "not_found",
      "invalid_option",
    ] as const;

    const response = ResolveApprovalsResponseSchema.safeParse({
      results: statuses.map((status, idx) => ({
        approval_id: `appr_${String(idx)}`,
        status,
      })),
    });
    expect(response.success).toBe(true);
  });

  test("validates RFC 9457 Problem Details errors and rejects unknown codes", () => {
    expect(
      ProblemDetailsSchema.safeParse({
        type: "https://unharness.dev/errors/run-active",
        title: "Run Active",
        status: 409,
        detail: "Session already has an active run",
        code: "run_active",
        retry_after_seconds: 5,
      }).success,
    ).toBe(true);

    expect(
      ProblemDetailsSchema.safeParse({
        title: "Unknown",
        status: 500,
        code: "not_a_real_code",
      }).success,
    ).toBe(false);
  });

  test("validates push subscription, doorbell with optional sealed preview, and declarative wrapper", () => {
    const key32 = "A".repeat(43);
    const nonce12 = "B".repeat(16);

    expect(
      PushSubscriptionRequestSchema.safeParse({
        endpoint: "https://push.example.test/sub/1",
        keys: { p256dh: "key1", auth: "key2" },
        preview_key: key32,
      }).success,
    ).toBe(true);

    // Clearing preview_key with null is valid
    expect(
      PushSubscriptionRequestSchema.safeParse({
        endpoint: "https://push.example.test/sub/1",
        keys: { p256dh: "key1", auth: "key2" },
        preview_key: null,
      }).success,
    ).toBe(true);

    const doorbell = {
      kind: "approval" as const,
      backend_id: "acme-personal",
      session_id: "main",
      target_id: "appr_01",
      urgency: "high" as const,
      expires_at: VALID_TS,
      badge: 2,
      sealed: {
        nonce: nonce12,
        ciphertext: "YWJjZGVmZ2hpamtsbW5vcHFyc3R1dnd4eXo",
      },
    };
    expect(PushDoorbellSchema.safeParse(doorbell).success).toBe(true);

    expect(
      DeclarativePushMessageSchema.safeParse({
        web_push: 8030,
        mutable: true,
        app_badge: 2,
        notification: {
          title: "Approval waiting · Personal Assistant",
          body: "Open to review",
          mutable: true,
          navigate: "https://agent.example.com/s/main/appr_01",
          tag: "main",
          data: doorbell,
        },
      }).success,
    ).toBe(true);

    // WebKit rejects origin-relative navigate URLs and missing top-level app_badge/mutable.
    expect(
      DeclarativePushMessageSchema.safeParse({
        web_push: 8030,
        mutable: true,
        app_badge: 2,
        notification: {
          title: "Approval waiting",
          body: "Open to review",
          mutable: true,
          navigate: "/s/main/appr_01",
          tag: "main",
          data: doorbell,
        },
      }).success,
    ).toBe(false);

    // Urgency supports low | normal | high
    expect(PushUrgencySchema.safeParse("low").success).toBe(true);
    expect(PushUrgencySchema.safeParse("normal").success).toBe(true);
    expect(PushUrgencySchema.safeParse("high").success).toBe(true);
    expect(PushUrgencySchema.safeParse("very-low").success).toBe(false);

    // Optional bounded per-alert tag (1..128 safe chars)
    expect(
      PushDoorbellSchema.safeParse({
        ...doorbell,
        urgency: "low" as const,
        tag: "alert:disk-pressure/vol_1.warn",
      }).success,
    ).toBe(true);
    expect(PushDoorbellTagSchema.safeParse("a".repeat(128)).success).toBe(true);
    expect(PushDoorbellTagSchema.safeParse("").success).toBe(false);
    expect(PushDoorbellTagSchema.safeParse("a".repeat(129)).success).toBe(false);
    expect(PushDoorbellTagSchema.safeParse("bad tag with spaces").success).toBe(false);
    expect(PushDoorbellTagSchema.safeParse("<script>").success).toBe(false);
  });
});

describe("USP SSE events: durable vs live, unknown tolerance, and strict known validation", () => {
  test("validates tool.* without run_id when linked via approval_id", () => {
    const started = parseSessionStreamEvent("tool.started", {
      seq: 10,
      ts: VALID_TS,
      tool_call_id: "tc_1",
      name: "mail_send",
      label: "Sending email",
      args_preview: "to: pat@example.com",
      approval_id: "appr_01",
    });
    expect(started.ok).toBe(true);
    if (started.ok && started.value.known && started.value.event === "tool.started") {
      expect(started.value.durable).toBe(true);
      expect(started.value.data.run_id).toBeUndefined();
      expect(started.value.data.approval_id).toBe("appr_01");
    }

    const completed = parseSessionStreamEvent("tool.completed", {
      seq: 11,
      ts: VALID_TS,
      tool_call_id: "tc_1",
      status: "ok",
      summary: "Sent",
      approval_id: "appr_01",
    });
    expect(completed.ok).toBe(true);
  });

  test("validates marker.created, message.updated, and enforces 4 KiB UTF-8 inline_preview bound", () => {
    expect(
      parseSessionStreamEvent("marker.created", {
        seq: 12,
        ts: VALID_TS,
        marker_id: "mk_1",
        kind: "context_compacted",
        label: "Older turns summarized",
      }).ok,
    ).toBe(true);

    expect(
      parseSessionStreamEvent("message.updated", {
        seq: 13,
        ts: VALID_TS,
        message_id: "msg_q1",
        status: "canceled",
      }).ok,
    ).toBe(true);

    // 2000 multi-byte chars (3 bytes each = 6000 bytes > 4096 bytes) must be rejected
    const oversizedPreview = "\u2603".repeat(2000);
    expect(
      parseSessionStreamEvent("artifact.created", {
        seq: 14,
        ts: VALID_TS,
        artifact_id: "art_1",
        kind: "text",
        title: "Too large preview",
        mime_type: "text/plain",
        byte_size: 6000,
        inline_preview: oversizedPreview,
      }).ok,
    ).toBe(false);
  });

  test("tolerates unknown event types and unknown fields while rejecting malformed known events", () => {
    const unknownSession = parseSessionStreamEvent("future.unrecognized_event", {
      seq: 99,
      ts: VALID_TS,
      steps: ["step 1"],
    });
    expect(unknownSession.ok).toBe(true);
    if (unknownSession.ok) {
      expect(unknownSession.value.known).toBe(false);
    }

    const unknownBackend = parseBackendStreamEvent("backend.notice", { text: "hello" });
    expect(unknownBackend.ok).toBe(true);
    if (unknownBackend.ok) {
      expect(unknownBackend.value.known).toBe(false);
    }

    // Malformed known event MUST fail
    const malformed = parseSessionStreamEvent("message.created", {
      seq: 1,
      ts: VALID_TS,
      // missing message_id, role, origin, parts
    });
    expect(malformed.ok).toBe(false);

    // Snapshot and history tolerate unknown durable events but reject malformed known ones
    const snapshotOk = SessionSnapshotEventSchema.safeParse({
      epoch: "e7f3a1",
      last_seq: 2,
      session: VALID_SESSION_SUMMARY,
      events: [
        {
          event: "marker.created",
          data: { seq: 1, ts: VALID_TS, marker_id: "mk_1", kind: "context_reset" },
        },
        {
          event: "future.custom_event",
          data: { seq: 2, ts: VALID_TS, payload: { hello: "world" } },
        },
      ],
      pending_approvals: [],
      open_questions: [],
      active_runs: [],
    });
    expect(snapshotOk.success).toBe(true);

    const historyMalformedKnown = HistoryResponseSchema.safeParse({
      events: [
        {
          event: "marker.created",
          data: { seq: 1, ts: VALID_TS }, // missing marker_id & kind
        },
      ],
      has_more: false,
    });
    expect(historyMalformedKnown.success).toBe(false);
  });

  test("attention and non-durable session.updated validate cleanly", () => {
    expect(
      AttentionResponseSchema.safeParse({
        pending_approvals: [],
        open_questions: [],
      }).success,
    ).toBe(true);

    const sessionUpdated = parseSessionStreamEvent("session.updated", VALID_SESSION_SUMMARY);
    expect(sessionUpdated.ok).toBe(true);
    if (sessionUpdated.ok) {
      expect(sessionUpdated.value.known).toBe(true);
      expect(sessionUpdated.value.durable).toBe(false);
    }

    const sessionDeleted = parseSessionStreamEvent("session.deleted", { session_id: "s-1" });
    expect(sessionDeleted.ok).toBe(true);
    if (sessionDeleted.ok) {
      expect(sessionDeleted.value.known).toBe(true);
      expect(sessionDeleted.value.durable).toBe(false);
    }

    expect(Object.keys(ALL_EVENT_SCHEMAS).length).toBe(35);

    const messageDeleted = parseSessionStreamEvent("message.deleted", {
      seq: 15,
      ts: VALID_TS,
      message_id: "msg_deleted_1",
    });
    expect(messageDeleted.ok).toBe(true);
    if (messageDeleted.ok) {
      expect(messageDeleted.value.known).toBe(true);
      expect(messageDeleted.value.durable).toBe(true);
    }
    expect(parseSessionStreamEvent("message.deleted", { seq: 15, ts: VALID_TS }).ok).toBe(false);
  });
});

describe("declarative card artifact schema (usp/1)", () => {
  const VALID_CARD = {
    version: 1 as const,
    title: "Homelab Snapshot",
    subtitle: "09:00 UTC",
    badge: "Healthy",
    tone: "ok" as const,
    blocks: [
      {
        type: "header" as const,
        title: "Cluster Summary",
        subtitle: "2 nodes",
        badge: "live",
        tone: "accent" as const,
      },
      {
        type: "fields" as const,
        items: [
          { label: "Host", value: "home-nas.example.test", mono: true, copyable: true },
          { label: "Uptime", value: "42d 6h" },
        ],
      },
      {
        type: "table" as const,
        sortable: true,
        columns: [
          { key: "service", label: "Service" },
          { key: "latency", label: "Latency", align: "right" as const },
        ],
        rows: [
          {
            service: { text: "backup-sync", badge: "ok", tone: "ok" as const, mono: true },
            latency: 18,
          },
          { service: "media-index", latency: 142 },
        ],
      },
      {
        type: "list" as const,
        items: [
          {
            title: "zfs-scrub",
            subtitle: "0 repaired bytes",
            badge: "ok",
            tone: "ok" as const,
            mono: true,
          },
        ],
      },
      {
        type: "callout" as const,
        tone: "warn" as const,
        text: "One retry during overnight compaction.",
      },
      {
        type: "code" as const,
        label: "check",
        language: "bash",
        code: "systemctl --failed",
      },
      {
        type: "section" as const,
        title: "Level 1",
        default_open: true,
        blocks: [
          {
            type: "section" as const,
            title: "Level 2",
            blocks: [
              {
                type: "section" as const,
                title: "Level 3",
                blocks: [{ type: "callout" as const, tone: "neutral" as const, text: "Depth 3" }],
              },
            ],
          },
        ],
      },
      {
        type: "actions" as const,
        items: [
          {
            action: "send_message" as const,
            label: "Re-run checks",
            text: "Re-run homelab checks",
            confirm: true,
          },
          { action: "open_artifact" as const, label: "View log", artifact_id: "art_log_01" },
          { action: "open_url" as const, label: "Docs", url: "https://status.example.test/docs" },
        ],
      },
    ],
  };

  test("validates kind: 'card' artifact metadata and all card block types up to depth 3", () => {
    const meta = ArtifactMetadataSchema.safeParse({
      artifact_id: "art_card_01",
      kind: "card",
      title: "Homelab Snapshot",
      mime_type: CARD_ARTIFACT_MIME_TYPE,
      byte_size: 512,
    });
    expect(meta.success).toBe(true);

    const parsed = CardArtifactSchema.safeParse(VALID_CARD);
    expect(parsed.success).toBe(true);

    const fromJson = parseCardArtifact(JSON.stringify(VALID_CARD));
    expect(fromJson.ok).toBe(true);
  });

  test("rejects section nesting beyond max depth 3", () => {
    const tooDeep = {
      version: 1,
      blocks: [
        {
          type: "section",
          title: "L1",
          blocks: [
            {
              type: "section",
              title: "L2",
              blocks: [
                {
                  type: "section",
                  title: "L3",
                  blocks: [
                    {
                      type: "section",
                      title: "L4",
                      blocks: [{ type: "callout", tone: "neutral", text: "Too deep" }],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };
    expect(CardArtifactSchema.safeParse(tooDeep).success).toBe(false);
  });

  test("strictly enforces safe action types, http(s) URLs without credentials, and rejects unknown fields", () => {
    expect(parseSafeCardUrl("https://status.example.test/path?q=1")).toEqual({
      href: "https://status.example.test/path?q=1",
      host: "status.example.test",
    });
    expect(parseSafeCardUrl("http://127.0.0.1:4174/")).toEqual({
      href: "http://127.0.0.1:4174/",
      host: "127.0.0.1:4174",
    });

    for (const badUrl of [
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "file:///etc/passwd",
      "mailto:pat@example.test",
      "https://trusted.example.test@evil.example.test/login",
      "not a url",
    ]) {
      expect(parseSafeCardUrl(badUrl)).toBeNull();
      const res = CardArtifactSchema.safeParse({
        version: 1,
        blocks: [{ type: "actions", items: [{ action: "open_url", label: "Bad", url: badUrl }] }],
      });
      expect(res.success).toBe(false);
    }

    // Disallowed approval/script actions are rejected
    expect(
      CardArtifactSchema.safeParse({
        version: 1,
        blocks: [
          {
            type: "actions",
            items: [{ action: "resolve_approval", label: "Approve", approval_id: "appr_1" }],
          },
        ],
      }).success,
    ).toBe(false);

    // Optional placement accepts primary/overflow and rejects unknown values
    expect(
      CardArtifactSchema.safeParse({
        version: 1,
        blocks: [
          {
            type: "actions",
            items: [
              {
                action: "open_url",
                label: "Open",
                url: "https://example.test/1",
                placement: "primary",
              },
              {
                action: "send_message",
                label: "Mute similar",
                text: "Mute",
                placement: "overflow",
              },
            ],
          },
        ],
      }).success,
    ).toBe(true);
    expect(
      CardArtifactSchema.safeParse({
        version: 1,
        blocks: [
          {
            type: "actions",
            items: [{ action: "send_message", label: "Bad", text: "x", placement: "footer" }],
          },
        ],
      }).success,
    ).toBe(false);

    // Declarative resolve card actions (done / snoozed) enforce snooze_seconds invariants
    expect(
      CardArtifactSchema.safeParse({
        version: 1,
        blocks: [
          {
            type: "actions",
            items: [
              { action: "resolve", label: "Done", state: "done" },
              { action: "resolve", label: "Snooze 1d", state: "snoozed", snooze_seconds: 86_400 },
              {
                action: "resolve",
                label: "Snooze 3d",
                state: "snoozed",
                snooze_seconds: 259_200,
                placement: "overflow",
              },
            ],
          },
        ],
      }).success,
    ).toBe(true);
    for (const invalidResolve of [
      { action: "resolve", label: "Missing duration", state: "snoozed" },
      { action: "resolve", label: "Too short", state: "snoozed", snooze_seconds: 30 },
      { action: "resolve", label: "Too long", state: "snoozed", snooze_seconds: 31 * 86_400 },
      { action: "resolve", label: "Unexpected duration", state: "done", snooze_seconds: 3_600 },
    ]) {
      expect(
        CardArtifactSchema.safeParse({
          version: 1,
          blocks: [{ type: "actions", items: [invalidResolve] }],
        }).success,
      ).toBe(false);
    }

    // Unknown extra properties are rejected (strictObject)
    expect(
      CardArtifactSchema.safeParse({
        version: 1,
        html: "<script>alert(1)</script>",
        blocks: [],
      }).success,
    ).toBe(false);

    // Invalid JSON fails cleanly via parseCardArtifact
    expect(parseCardArtifact("{broken").ok).toBe(false);
  });
});

describe("multi-agent session model (additive, capability-gated)", () => {
  const SELECT_MODEL_OPTION = {
    id: "model",
    label: "Model",
    type: "select" as const,
    category: "model" as const,
    value: "claude-sonnet",
    choices: [
      { value: "claude-sonnet", label: "Sonnet" },
      { value: "claude-opus", label: "Opus", description: "Higher reasoning" },
    ],
    mutable_during_run: false,
  };

  const BOOLEAN_FAST_OPTION = {
    id: "fast",
    label: "Fast mode",
    type: "boolean" as const,
    category: "speed" as const,
    value: false,
    mutable_during_run: true,
  };

  test("validates structured create_session capability and multi-agent session metadata/overrides", () => {
    const info = InfoResponseSchema.parse({
      protocol: USP_PROTOCOL_VERSION,
      backend_id: "workstation-bridge",
      display_name: "Workstation Bridge",
      scopes: ["read", "send", "approve"],
      capabilities: {
        create_session: {
          agents: [
            { id: "claude", label: "Claude Code" },
            { id: "pi", label: "Pi" },
          ],
          contexts: [
            {
              id: "unharness",
              label: "unharness",
              entries: [
                { kind: "repo", value: "acme/unharness" },
                { kind: "branch", value: "main" },
                { kind: "host", value: "workstation.example.test" },
              ],
            },
          ],
          allow_title: true,
          allow_initial_message: true,
          options: [SELECT_MODEL_OPTION, BOOLEAN_FAST_OPTION],
        },
        rename_session: true,
        archive_session: true,
        session_options: true,
        plans: true,
        wait_status: true,
      },
    });
    expect(typeof info.capabilities.create_session).toBe("object");

    const session = SessionSummarySchema.parse({
      ...VALID_SESSION_SUMMARY,
      id: "sess_pi_1",
      title: "Fix protocol schemas",
      status: "idle",
      default: false,
      agent: { id: "pi", label: "Pi" },
      context: [
        { kind: "cwd", value: "/srv/repos/unharness" },
        { kind: "repo", value: "acme/unharness" },
        { kind: "branch", value: "feat/bridge" },
      ],
      capabilities: {
        steer: true,
        follow_up: true,
        approvals: false,
      },
      commands: [{ name: "compact", description: "Compact session context" }],
    });
    expect(session.agent?.id).toBe("pi");
    expect(session.capabilities?.approvals).toBe(false);
    expect(session.commands).toHaveLength(1);
  });

  test("validates lifecycle requests (create with options, rename, archive)", () => {
    const createReq = CreateSessionRequestSchema.parse({
      idempotency_key: VALID_UUID_V7,
      title: "Refactor adapter",
      agent_id: "claude",
      context_id: "unharness",
      initial_message: "Inspect packages/protocol",
      options: { model: "claude-opus", fast: true },
    });
    expect(createReq.agent_id).toBe("claude");

    expect(UpdateSessionRequestSchema.safeParse({ title: "New title" }).success).toBe(true);
    expect(UpdateSessionRequestSchema.safeParse({ title: "" }).success).toBe(false);
    expect(UpdateSessionRequestSchema.safeParse({ title: "x".repeat(201) }).success).toBe(false);

    const archived = ArchiveSessionResponseSchema.parse({
      session: {
        ...VALID_SESSION_SUMMARY,
        status: "idle",
        archived: true,
        archived_at: VALID_TS,
        pending_approvals: 0,
        open_questions: 0,
      },
    });
    expect(archived.session.archived).toBe(true);
  });

  test("validates session options, plans, waits, and actionable session errors as non-durable state", () => {
    expect(
      SessionOptionsResponseSchema.safeParse({
        options: [SELECT_MODEL_OPTION, BOOLEAN_FAST_OPTION],
      }).success,
    ).toBe(true);
    expect(SetSessionOptionRequestSchema.safeParse({ value: "claude-opus" }).success).toBe(true);
    expect(SetSessionOptionRequestSchema.safeParse({ value: true }).success).toBe(true);
    expect(SetSessionOptionRequestSchema.safeParse({ value: "" }).success).toBe(false);

    const optionsEv = parseSessionStreamEvent("session.options.updated", {
      options: [SELECT_MODEL_OPTION, BOOLEAN_FAST_OPTION],
      changed_by: "backend",
      reason: "Fell back to Sonnet due to capacity",
    });
    expect(optionsEv.ok).toBe(true);
    if (optionsEv.ok) {
      expect(optionsEv.value.known).toBe(true);
      expect(optionsEv.value.durable).toBe(false);
    }

    const plan = {
      plan_id: "plan_1",
      run_id: "run_1",
      title: "Bridge implementation",
      entries: [
        {
          id: "e1",
          content: "Write schemas",
          status: "completed" as const,
          priority: "high" as const,
        },
        { id: "e2", content: "Update docs", status: "in_progress" as const },
      ],
      updated_at: VALID_TS,
    };
    const planUpdated = parseSessionStreamEvent("plan.updated", plan);
    expect(planUpdated.ok).toBe(true);
    if (planUpdated.ok) {
      expect(planUpdated.value.known).toBe(true);
      expect(planUpdated.value.durable).toBe(false);
    }
    const planRemoved = parseSessionStreamEvent("plan.removed", { plan_id: "plan_1" });
    expect(planRemoved.ok).toBe(true);
    if (planRemoved.ok) {
      expect(planRemoved.value.known).toBe(true);
      expect(planRemoved.value.durable).toBe(false);
    }

    const wait = {
      kind: "quota_reset" as const,
      provider: "Anthropic",
      pool: "5-hour limit",
      reason: "5-hour subscription window exhausted",
      reset_at: VALID_TS,
      retry_now: true,
    };
    const waitEv = parseSessionStreamEvent("run.wait.updated", { run_id: "run_1", wait });
    expect(waitEv.ok).toBe(true);
    if (waitEv.ok) {
      expect(waitEv.value.known).toBe(true);
      expect(waitEv.value.durable).toBe(false);
    }
    expect(parseSessionStreamEvent("run.wait.updated", { run_id: "run_1", wait: null }).ok).toBe(
      true,
    );

    expect(
      RetryWaitRequestSchema.safeParse({ idempotency_key: VALID_UUID_V7, run_id: "run_1" }).success,
    ).toBe(true);
    expect(RetryWaitResponseSchema.safeParse({ retried: true }).success).toBe(true);

    // Snapshot restores options, plan, wait, and actionable session error without durable events
    const snapshot = SessionSnapshotEventSchema.parse({
      epoch: "e7f3a1",
      last_seq: 10,
      session: {
        ...VALID_SESSION_SUMMARY,
        status: "waiting",
        wait,
        error: {
          kind: "auth_required",
          message: "Claude Code is signed out on the bridge host.",
          hint: "Run `claude login` on the bridge host.",
          recoverable: true,
          updated_at: VALID_TS,
        },
      },
      events: [],
      pending_approvals: [],
      open_questions: [],
      active_runs: [{ run_id: "run_1", trigger: "user", started_at: VALID_TS, wait }],
      options: [SELECT_MODEL_OPTION, BOOLEAN_FAST_OPTION],
      plan,
    });
    expect(snapshot.options).toHaveLength(2);
    expect(snapshot.plan?.plan_id).toBe("plan_1");
    expect(snapshot.active_runs[0]?.wait?.kind).toBe("quota_reset");

    // Rejects unbounded reason/message strings (> 500 chars)
    expect(
      SessionSummarySchema.safeParse({
        ...VALID_SESSION_SUMMARY,
        status: "error",
        error: {
          kind: "unavailable",
          message: "x".repeat(501),
          updated_at: VALID_TS,
        },
      }).success,
    ).toBe(false);
  });
});

describe("Live Voice additive usp/1 contract schemas", () => {
  const VALID_TICKET = "A".repeat(43);

  test("validates GET /info live_voice capability negotiation alongside voice_stt", () => {
    expect(
      InfoResponseSchema.safeParse({
        protocol: USP_PROTOCOL_VERSION,
        backend_id: "acme-personal",
        display_name: "Personal Assistant",
        scopes: ["read", "send", "approve"],
        capabilities: {
          voice_stt: true,
          live_voice: {
            transports: ["websocket", "webrtc"],
            voices: [
              { id: "ash", label: "Ash" },
              { id: "coral", label: "Coral" },
            ],
            default_voice: "ash",
            context_staging: true,
          },
        },
      }).success,
    ).toBe(true);

    // live_voice: false and omitted live_voice remain valid for existing backends
    expect(
      InfoResponseSchema.safeParse({
        protocol: USP_PROTOCOL_VERSION,
        backend_id: "acme-personal",
        display_name: "Personal Assistant",
        scopes: ["read", "send"],
        capabilities: { voice_stt: true, live_voice: false },
      }).success,
    ).toBe(true);

    // voice_stt may advertise selectable models instead of `true`; an empty list is rejected.
    const sttInfo = (voice_stt: unknown) =>
      InfoResponseSchema.safeParse({
        protocol: USP_PROTOCOL_VERSION,
        backend_id: "acme-personal",
        display_name: "Personal Assistant",
        scopes: ["read", "send"],
        capabilities: { voice_stt },
      }).success;
    expect(
      sttInfo({
        models: [
          { id: "whisper/turbo", label: "Whisper Turbo" },
          { id: "whisper/large", label: "Whisper Large" },
        ],
        default_model: "whisper/turbo",
      }),
    ).toBe(true);
    expect(sttInfo({ models: [] })).toBe(false);

    // Empty transports array is rejected
    expect(
      InfoResponseSchema.safeParse({
        protocol: USP_PROTOCOL_VERSION,
        backend_id: "acme-personal",
        display_name: "Personal Assistant",
        scopes: ["read", "send"],
        capabilities: { live_voice: { transports: [] } },
      }).success,
    ).toBe(false);
  });

  test("validates call lifecycle requests/responses for webrtc and websocket transports", () => {
    // WebRTC create requires sdp_offer
    expect(
      CreateLiveCallRequestSchema.safeParse({
        idempotency_key: VALID_UUID_V7,
        transport: "webrtc",
        voice: "ash",
        sdp_offer: "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\n",
      }).success,
    ).toBe(true);
    expect(
      CreateLiveCallRequestSchema.safeParse({
        idempotency_key: VALID_UUID_V7,
        transport: "webrtc",
      }).success,
    ).toBe(false);

    expect(
      CreateLiveCallResponseSchema.safeParse({
        call_id: "call_01",
        transport: "webrtc",
        sdp_answer: "v=0\r\no=- 2 2 IN IP4 127.0.0.1\r\n",
        expires_at: VALID_TS,
      }).success,
    ).toBe(true);

    // WebSocket create returns single-use 256-bit audio_ticket and PCM16 framing
    expect(
      CreateLiveCallRequestSchema.safeParse({
        idempotency_key: VALID_UUID_V7,
        transport: "websocket",
      }).success,
    ).toBe(true);

    expect(
      CreateLiveCallResponseSchema.safeParse({
        call_id: "call_02",
        transport: "websocket",
        audio_path: "/usp/v1/sessions/main/live/calls/call_02/audio",
        audio_ticket: VALID_TICKET,
        sample_rate: 24000,
        encoding: "pcm16",
        expires_at: VALID_TS,
      }).success,
    ).toBe(true);

    // Rejects short audio_ticket (< 256 bits)
    expect(
      CreateLiveCallResponseSchema.safeParse({
        call_id: "call_02",
        transport: "websocket",
        audio_path: "/usp/v1/sessions/main/live/calls/call_02/audio",
        audio_ticket: "too-short",
        sample_rate: 24000,
        encoding: "pcm16",
      }).success,
    ).toBe(false);
  });

  test("validates silent context staging and rejects empty payloads", () => {
    expect(
      StageLiveCallContextRequestSchema.safeParse({
        idempotency_key: VALID_UUID_V7,
        text: "Reference invoice #42",
      }).success,
    ).toBe(true);

    expect(
      StageLiveCallContextRequestSchema.safeParse({
        idempotency_key: VALID_UUID_V7,
        attachments: [{ name: "photo.jpg", mime_type: "image/jpeg", data: "YWJj" }],
      }).success,
    ).toBe(true);

    expect(
      StageLiveCallContextRequestSchema.safeParse({
        idempotency_key: VALID_UUID_V7,
        text: "   ",
      }).success,
    ).toBe(false);

    expect(
      StageLiveCallContextRequestSchema.safeParse({
        idempotency_key: VALID_UUID_V7,
        pull_id: "pull_01",
        empty: true,
      }).success,
    ).toBe(true);

    expect(
      StageLiveCallContextRequestSchema.safeParse({
        idempotency_key: VALID_UUID_V7,
        empty: true,
      }).success,
    ).toBe(false);

    expect(
      StageLiveCallContextResponseSchema.safeParse({
        staged_id: "stg_01",
        call_id: "call_01",
      }).success,
    ).toBe(true);

    expect(
      StageLiveCallContextResponseSchema.safeParse({
        call_id: "call_01",
        empty: true,
      }).success,
    ).toBe(true);
  });

  test("validates WebSocket audio control frames for auth, mute, flush, ping, ready, pong, and error", () => {
    expect(
      LiveAudioClientFrameSchema.safeParse({ type: "auth", ticket: VALID_TICKET }).success,
    ).toBe(true);
    expect(LiveAudioClientFrameSchema.safeParse({ type: "auth", ticket: "short" }).success).toBe(
      false,
    );
    expect(LiveAudioClientFrameSchema.safeParse({ type: "mute", muted: true }).success).toBe(true);
    expect(LiveAudioClientFrameSchema.safeParse({ type: "flush" }).success).toBe(true);
    expect(LiveAudioClientFrameSchema.safeParse({ type: "ping", ts: VALID_TS }).success).toBe(true);

    expect(
      LiveAudioServerFrameSchema.safeParse({
        type: "ready",
        call_id: "call_02",
        sample_rate: 24000,
        encoding: "pcm16",
      }).success,
    ).toBe(true);
    expect(LiveAudioServerFrameSchema.safeParse({ type: "flush" }).success).toBe(true);
    expect(LiveAudioServerFrameSchema.safeParse({ type: "pong", ts: VALID_TS }).success).toBe(true);
    expect(
      LiveAudioServerFrameSchema.safeParse({
        type: "error",
        code: "unauthorized",
        message: "Ticket expired",
      }).success,
    ).toBe(true);
  });

  test("validates ephemeral live.* SSE events as non-durable and durable live_voice trace messages", () => {
    const liveEvents = [
      [
        "live.started",
        { call_id: "call_01", device_id: "dev_phone", transport: "websocket", voice: "ash" },
      ],
      [
        "live.transcript",
        {
          call_id: "call_01",
          role: "user",
          text: "Check my calendar for tomorrow",
          finalized: true,
          turn_id: "turn_01",
        },
      ],
      [
        "live.status",
        {
          call_id: "call_01",
          phase: "delegating",
          queued_delegations: 1,
          active_background_count: 1,
          muted: false,
          staged_count: 1,
        },
      ],
      [
        "live.composer_pull",
        {
          call_id: "call_01",
          pull_id: "pull_01",
          reason: "user referenced pasted list",
        },
      ],
      ["live.ended", { call_id: "call_01", reason: "transferred" }],
    ] as const;

    for (const [event, data] of liveEvents) {
      const parsed = parseSessionStreamEvent(event, data);
      expect(parsed.ok).toBe(true);
      if (parsed.ok) {
        expect(parsed.value.known).toBe(true);
        expect(parsed.value.durable).toBe(false);
      }
    }

    // Durable trace: delegated turn with channel: "live_voice" and call-end system transcript artifact
    const delegatedTurn = parseSessionStreamEvent("message.created", {
      seq: 50,
      ts: VALID_TS,
      message_id: "msg_lv_1",
      role: "user",
      origin: "user",
      channel: LIVE_VOICE_CHANNEL,
      disposition: "started",
      parts: [{ type: "text", text: "Check tomorrow's calendar for conflicts." }],
    });
    expect(delegatedTurn.ok).toBe(true);
    if (delegatedTurn.ok) {
      expect(delegatedTurn.value.durable).toBe(true);
    }

    const callEndTranscript = parseSessionStreamEvent("message.created", {
      seq: 51,
      ts: VALID_TS,
      message_id: "msg_lv_end",
      role: "system",
      origin: "user",
      channel: LIVE_VOICE_CHANNEL,
      parts: [{ type: "artifact", artifact_id: "art_transcript_01" }],
    });
    expect(callEndTranscript.ok).toBe(true);
    if (callEndTranscript.ok) {
      expect(callEndTranscript.value.durable).toBe(true);
    }
  });

  test("validates enriched RunUsage and RunTraceResponse with open span kind and max-spans bound", () => {
    const usage = RunUsageSchema.parse({
      input_tokens: 180,
      output_tokens: 95,
      cache_read_tokens: 120,
      cache_write_tokens: 16,
      cost_usd: 0.0032,
      duration_ms: 2800,
      model_id: "acme-sonnet-4",
      thinking_level: "high",
      tool_calls_count: 2,
      budget_remaining_usd: 4.9968,
    });
    expect(usage.duration_ms).toBe(2800);
    expect(usage.model_id).toBe("acme-sonnet-4");
    expect(usage.thinking_level).toBe("high");
    expect(usage.tool_calls_count).toBe(2);
    expect(usage.budget_remaining_usd).toBe(4.9968);

    // Rejects negative duration_ms or tool_calls_count
    expect(RunUsageSchema.safeParse({ duration_ms: -1 }).success).toBe(false);
    expect(RunUsageSchema.safeParse({ tool_calls_count: -1 }).success).toBe(false);

    expect(WELL_KNOWN_RUN_TRACE_SPAN_KINDS).toContain("chat");
    expect(WELL_KNOWN_RUN_TRACE_SPAN_KINDS).toContain("execute_tool");
    expect(WELL_KNOWN_RUN_TRACE_SPAN_KINDS).toContain("invoke_agent");

    const trace = RunTraceResponseSchema.parse({
      run_id: "run_01",
      trace_id: "trace_01",
      truncated: false,
      spans: [
        {
          span_id: "span_1",
          kind: "chat",
          name: "acme-sonnet-4",
          started_at: VALID_TS,
          duration_ms: 1200,
          usage,
          status: "ok",
        },
        {
          span_id: "span_2",
          parent_span_id: "span_1",
          kind: "vendor.custom_guardrail",
          name: "policy.check",
          started_at: VALID_TS,
          duration_ms: 15,
          status: "budget_exceeded",
          error_code: "budget_cap_reached",
        },
      ],
    });
    expect(trace.spans[1]?.kind).toBe("vendor.custom_guardrail");

    // Rejects empty span kind, invalid status, or spans exceeding RUN_TRACE_MAX_SPANS
    expect(
      RunTraceResponseSchema.safeParse({
        run_id: "run_01",
        trace_id: "trace_01",
        spans: [
          {
            span_id: "span_1",
            kind: "",
            name: "bad",
            started_at: VALID_TS,
            duration_ms: 1,
            status: "ok",
          },
        ],
      }).success,
    ).toBe(false);

    expect(
      RunTraceResponseSchema.safeParse({
        run_id: "run_01",
        trace_id: "trace_01",
        spans: Array.from({ length: RUN_TRACE_MAX_SPANS + 1 }, (_, i) => ({
          span_id: `span_${i}`,
          kind: "chat",
          name: "turn",
          started_at: VALID_TS,
          duration_ms: 1,
          status: "ok" as const,
        })),
      }).success,
    ).toBe(false);
  });
});

describe("usage summary (UNH-105)", () => {
  test("accepts open dimensions and units and rejects windows or groups over the bounds", () => {
    const day = (i: number) => ({
      date: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10),
    });
    const row = (i: number) => ({ key: `k${i}` });
    const summary = UsageSummaryResponseSchema.parse({
      from: "2026-01-01",
      to: "2026-01-02",
      totals: { input_tokens: 10, cost_usd: 0.01, runs: 1, requests: 2 },
      budgets: [{ key: "daily", unit: "vendor.credits", used: 1, limit: 5, resets_at: VALID_TS }],
      days: [day(0), day(1)],
      groups: [
        {
          dimension: "vendor.lane",
          rows: [{ key: "a", session_id: "s1", p95_ms: 9 }],
          truncated: false,
        },
      ],
    });
    expect(summary.groups?.[0]?.dimension).toBe("vendor.lane");

    const base = { from: "2026-01-01", to: "2026-01-01" };
    for (const bad of [
      { ...base, to: "2026-13-01" },
      { ...base, days: Array.from({ length: USAGE_SUMMARY_DAYS_MAX + 1 }, (_, i) => day(i)) },
      {
        ...base,
        groups: [
          {
            dimension: "model",
            rows: Array.from({ length: USAGE_SUMMARY_GROUP_ROWS_MAX + 1 }, (_, i) => row(i)),
            truncated: true,
          },
        ],
      },
      { ...base, groups: [{ dimension: "", rows: [], truncated: false }] },
      { ...base, groups: [{ dimension: "model", rows: [] }] },
    ]) {
      expect(UsageSummaryResponseSchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe("portable handoff artifact and create_session.handoff (UNH-96)", () => {
  const VALID_HANDOFF = {
    version: 1 as const,
    source_backend_id: "personal-agent",
    source_session_id: "sess_019",
    title: "Refactor relay config loader",
    goal: "Split the config loader into per-module schemas",
    summary: "Agreed on schema_version: 2 with fail-closed validation.",
    constraints: ["No legacy v1 runtime fallback", "Preserve secret prefixes"],
    files: [{ path: "src/config.ts", note: "Current monolithic schema" }],
    anchors: [
      { entry_id: 42, preview: "Decision on the config layout" },
      { entry_id: "msg_01", preview: "Follow-up confirmation" },
    ],
    git: { repo: "acme/watch", branch: "main", base_sha: "0a1b2c3" },
    open_questions: ["Should dev mode warn or fail closed?"],
  };

  test("validates kind: 'handoff' metadata, MIME mapping, payload parser, and create_session capability + request", () => {
    expect(attachmentMimeToArtifactKind(HANDOFF_ARTIFACT_MIME_TYPE)).toBe("handoff");

    const meta = ArtifactMetadataSchema.parse({
      artifact_id: "art_handoff_01",
      kind: "handoff",
      title: VALID_HANDOFF.title,
      mime_type: HANDOFF_ARTIFACT_MIME_TYPE,
      byte_size: 420,
    });
    expect(meta.kind).toBe("handoff");

    const parsed = parseHandoffArtifact(JSON.stringify(VALID_HANDOFF));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.handoff.title).toBe(VALID_HANDOFF.title);
      expect(parsed.handoff.git?.repo).toBe("acme/watch");
    }

    // Rejects invalid version or missing required fields
    expect(HandoffArtifactSchema.safeParse({ ...VALID_HANDOFF, version: 2 }).success).toBe(false);
    expect(HandoffArtifactSchema.safeParse({ ...VALID_HANDOFF, goal: "" }).success).toBe(false);
    expect(parseHandoffArtifact("{not-json").ok).toBe(false);

    // Capability-gated create_session.handoff in GET /info and POST /sessions
    const info = InfoResponseSchema.parse({
      protocol: USP_PROTOCOL_VERSION,
      backend_id: "dev-bridge",
      display_name: "Dev Bridge",
      scopes: ["read", "send"],
      capabilities: {
        create_session: {
          agents: [{ id: "pi", label: "Pi" }],
          allow_title: true,
          handoff: true,
        },
      },
    });
    expect(
      typeof info.capabilities.create_session === "object" &&
        info.capabilities.create_session.handoff === true,
    ).toBe(true);

    const createReq = CreateSessionRequestSchema.parse({
      idempotency_key: VALID_UUID_V7,
      agent_id: "pi",
      handoff: VALID_HANDOFF,
    });
    expect(createReq.handoff?.title).toBe("Refactor relay config loader");
  });
});
