import { resolve } from "node:path";
import {
  buildResumeInstructions,
  FakeLiveVoiceProvider,
  type LiveAudioRelay,
  LiveAudioRelay as LiveAudioRelayClass,
  type LiveAudioSink,
  LiveCallController,
  type LiveCallMemorySnapshot,
  type LiveProviderSession,
  type LiveVoiceProvider,
} from "@unharness/live-voice";
import {
  type BusyMode,
  CreateLiveCallRequestSchema,
  type CreateLiveCallResponse,
  CreatePairingCodeRequestSchema,
  type CreatePairingCodeResponse,
  type CreateSessionCapability,
  CreateSessionRequestSchema,
  DevicePresenceRequestSchema,
  type DurableEventType,
  generateUuidV7,
  type HandoffArtifact,
  HistoryQuerySchema,
  type InfoResponse,
  isAcceptedAttachmentType,
  LIVE_VOICE_CHANNEL,
  LiveComposerPresenceSchema,
  type LiveVoiceModel,
  type LiveVoiceTransport,
  type LiveVoiceVoice,
  MessageFeedbackRequestSchema,
  MessageResolutionRequestSchema,
  MessageSpeechRequestSchema,
  PairRequestSchema,
  type PairResponse,
  PushSubscriptionRequestSchema,
  ReadCursorRequestSchema,
  ResolveApprovalsRequestSchema,
  RetryWaitRequestSchema,
  SearchRequestSchema,
  SendMessageRequestSchema,
  type SessionCapabilitiesOverride,
  SetSessionOptionRequestSchema,
  StageLiveCallContextRequestSchema,
  StopRequestSchema,
  UpdateSessionRequestSchema,
  USAGE_SUMMARY_DAYS_DEFAULT,
  USAGE_SUMMARY_DAYS_MAX,
  USP_BASE_PATH,
  USP_PROTOCOL_VERSION,
  type VoiceSttCapability,
  type VoiceTtsCapability,
} from "@unharness/protocol";
import {
  ApprovalManager,
  applyCorsHeaders as applyExactCorsHeaders,
  buildClearCookieHeader,
  buildRefreshCookieHeader,
  buildSessionCookieHeader,
  bytesToBase64Url,
  type CookieOptions,
  createCorsOriginSet,
  createStaticBundleHandler,
  DEFAULT_MESSAGE_PUSH_GRACE_MS,
  DevicePresenceRegistry,
  DeviceRegistry,
  type DurableEventPayload,
  formatPairingUrl,
  handleCorsPreflight,
  IdempotencyStore,
  jsonResponse,
  LiveAudioTicketManager,
  LiveCallRegistry,
  type MintedPairingCode,
  type MintPairingCodeOptions,
  normalizeAllowedOrigin,
  PushDispatcher,
  type PushSendInput,
  PushSubscriptionRegistry,
  type PushTransport,
  problemResponse,
  randomBase64Url,
  sha256Hex,
  UspSessionHub,
  validateCookieOrigin,
  validateWebSocketOrigin,
} from "@unharness/protocol/server";
import {
  MULTI_AGENT_CREATE_CAPABILITY,
  MULTI_AGENT_PROFILES,
  type ScenarioName,
  seedScenario,
} from "./scenarios";
import {
  applySessionOptionUpdate,
  buildMultiAgentSessionOptions,
  extractSessionOptionValues,
} from "./session-options";
import { REFERENCE_COMMANDS, ReferenceSimulator } from "./simulator";
import { InvalidSearchCursorError, ReferenceStore } from "./store";

export const DEFAULT_MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const DEFAULT_BACKEND_ID = "unharness-reference";
export const DEFAULT_DISPLAY_NAME = "Unharness Reference Server";
export const DEFAULT_VAPID_SUBJECT = "https://unharness.dev";

async function generateEphemeralVapidPublicKey(): Promise<string> {
  const keyPair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ]);
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", keyPair.publicKey));
  return bytesToBase64Url(raw);
}

export interface ReferenceServerPushOptions {
  /** VAPID application server public key (uncompressed P-256 base64url). Generated ephemerally if omitted. */
  vapidPublicKey?: string;
  /** VAPID `sub` claim: real `https://` origin or `mailto:` address (never `.test`). */
  vapidSubject?: string;
  /** Advertise and apply AES-256-GCM sealed previews (default: `true`). */
  sealedPreviews?: boolean;
  /** Override home origin used in declarative `navigate` URLs (defaults to the server's bound URL). */
  homeOrigin?: string;
  /** Pluggable push transport (defaults to an in-memory recording transport exposed on `sentPushes`). */
  transport?: PushTransport;
  /** Grace window (ms) before dispatching `message` doorbells so active readers can cancel via `/read` (default: 2500). */
  messagePushGraceMs?: number;
  /** TTL (ms) for ephemeral device presence heartbeats (default: 60000). */
  presenceTtlMs?: number;
}

const SUPPORTED_AUDIO_PREFIXES = [
  "audio/webm",
  "audio/mp4",
  "audio/ogg",
  "audio/wav",
  "audio/mpeg",
  "audio/x-m4a",
];

const DEFAULT_REFERENCE_VOICE_STT: VoiceSttCapability = {
  models: [
    { id: "reference/stt-standard", label: "Reference Standard" },
    { id: "reference/stt-fast", label: "Reference Fast" },
  ],
  default_model: "reference/stt-standard",
};

const DEFAULT_REFERENCE_VOICE_TTS: VoiceTtsCapability = {
  models: [
    {
      id: "reference/tts-standard",
      label: "Reference Standard",
      default_voice: "george",
      voices: [
        { id: "george", label: "George" },
        { id: "sarah", label: "Sarah" },
      ],
    },
    {
      id: "reference/tts-fast",
      label: "Reference Fast",
      default_voice: "thalia",
      voices: [
        { id: "thalia", label: "Thalia" },
        { id: "apollo", label: "Apollo" },
      ],
    },
  ],
  default_model: "reference/tts-standard",
  default_voice: "george",
};

// One silent MPEG-1 Layer III frame (128 kbps, 44.1 kHz, mono): 417 bytes, 1152 samples (~26 ms).
const SILENT_MP3_FRAME_BYTES = 417;
const SILENT_MP3_FRAME_MS = (1152 / 44_100) * 1000;
const SILENT_MP3_FRAME = (() => {
  const frame = new Uint8Array(SILENT_MP3_FRAME_BYTES);
  frame.set([0xff, 0xfb, 0x90, 0xc4]);
  return frame;
})();
const SPEECH_FRAMES_PER_CHUNK = 10;
const SPEECH_CHUNK_INTERVAL_MS = 100;

/**
 * Stream deterministic silent MP3 audio sized to the message text, emitted in chunks faster than
 * real time so clients exercise progressive playback the way a streaming TTS provider would.
 */
function createSilentSpeechStream(text: string): ReadableStream<Uint8Array> {
  const durationMs = Math.min(8_000, Math.max(1_500, text.length * 50));
  let remainingFrames = Math.ceil(durationMs / SILENT_MP3_FRAME_MS);
  let timer: ReturnType<typeof setTimeout> | undefined;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      const frames = Math.min(SPEECH_FRAMES_PER_CHUNK, remainingFrames);
      const chunk = new Uint8Array(frames * SILENT_MP3_FRAME_BYTES);
      for (let i = 0; i < frames; i += 1) chunk.set(SILENT_MP3_FRAME, i * SILENT_MP3_FRAME_BYTES);
      controller.enqueue(chunk);
      remainingFrames -= frames;
      if (remainingFrames <= 0) {
        controller.close();
        return;
      }
      return new Promise<void>((resolveDelay) => {
        timer = setTimeout(resolveDelay, SPEECH_CHUNK_INTERVAL_MS);
      });
    },
    cancel() {
      clearTimeout(timer);
    },
  });
}

function extractSessionMessageText(
  session: NonNullable<ReturnType<UspSessionHub["getSession"]>>,
  messageId: string,
): string {
  let latestText = "";
  let beforeSeq: number | undefined;
  for (let page = 0; page < 50; page += 1) {
    const history = session.getHistory({
      ...(beforeSeq !== undefined ? { beforeSeq } : {}),
      limit: 200,
    });
    for (const ev of history.events) {
      if (
        (ev.event === "message.created" || ev.event === "message.updated") &&
        ev.data.message_id === messageId &&
        Array.isArray(ev.data.parts)
      ) {
        const parts: unknown[] = ev.data.parts;
        const text = parts
          .filter(
            (p): p is { type: "text"; text: string } =>
              typeof p === "object" &&
              p !== null &&
              (p as { type?: unknown }).type === "text" &&
              typeof (p as { text?: unknown }).text === "string",
          )
          .map((p) => p.text)
          .join("\n")
          .trim();
        if (text.length > 0) latestText = text;
      }
    }
    if (!history.has_more || history.events.length === 0) break;
    const firstSeq =
      typeof history.events[0]?.data.seq === "number" ? history.events[0].data.seq : undefined;
    if (firstSeq === undefined || firstSeq === beforeSeq) break;
    beforeSeq = firstSeq;
  }
  return latestText;
}

export interface ServerConfig {
  hostname: string;
  port: number;
}

export interface ReferenceServerCapabilitiesOverride {
  create_session?: boolean | CreateSessionCapability;
  rename_session?: boolean;
  archive_session?: boolean;
  delete_session?: boolean;
  session_options?: boolean;
  wait_status?: boolean;
  plans?: boolean;
  steer?: boolean;
  follow_up?: boolean;
  stop?: boolean;
  approvals?: boolean;
  batch_approvals?: boolean;
  questions?: boolean;
  dismiss_question?: boolean;
  artifacts?: boolean;
  voice_stt?: boolean | VoiceSttCapability;
  voice_tts?: boolean | VoiceTtsCapability;
  delete_message?: boolean;
  message_feedback?: boolean;
  message_resolution?: boolean;
  run_traces?: boolean;
  usage_summary?: boolean;
}

export interface ReferenceServerOptions {
  hostname?: string;
  port?: number;
  /** SQLite database path (default: `":memory:"` for scenarios, `".state/reference-server.sqlite"` otherwise). */
  dbPath?: string;
  /** Optional named deterministic scenario to seed on an empty/reset database. */
  scenario?: ScenarioName;
  /** Clear existing session/event state before seeding. */
  reset?: boolean;
  backendId?: string;
  displayName?: string;
  /** Optional opaque backend version string advertised in `GET /info`. */
  version?: string;
  defaultBusyMode?: BusyMode;
  maxAttachmentBytes?: number;
  /** Optional list of accepted attachment MIME patterns advertised in `GET /info`. Absent means any type. */
  acceptedAttachmentTypes?: readonly string[];
  /** Additional exact allowed origins for cookie-auth CSRF checks and CORS. */
  allowedOrigins?: readonly string[];
  /**
   * Exact operator-configured secondary backend origins (`https://...` or loopback `http://...`)
   * allowed in the PWA `connect-src` CSP header served by `createStaticBundleHandler`.
   */
  allowedConnectOrigins?: readonly string[];
  /** Cookie options (defaults to `HttpOnly; Secure; SameSite=Strict`). */
  cookie?: CookieOptions;
  /** SSE keepalive `: ping` interval in ms (default: 20_000). */
  keepaliveIntervalMs?: number;
  /** Simulated run step delay in ms (default: 20). */
  stepDelayMs?: number;
  /** Token delay for `fast-stream` runs in ms (default: 10 = 100 tokens/s). */
  fastStreamTokenDelayMs?: number;
  /** Snapshot event limit (default: 100). */
  snapshotEventLimit?: number;
  /** Optional retention cap per session log (for testing retention-eviction snapshot fallback). */
  maxRetainedEvents?: number;
  /**
   * Directory containing the built PWA bundle (`apps/web/dist`) to serve same-origin at `/`.
   * Defaults to the workspace's `apps/web/dist`; pass `false` to disable static serving.
   */
  webDistDir?: string | false;
  /** Push notification configuration. Enabled by default; pass `false` to disable push capability. */
  push?: ReferenceServerPushOptions | false;
  /** Optional capability overrides for testing backends with/without specific capabilities. */
  capabilities?: ReferenceServerCapabilitiesOverride;
  /** Advertise and enable `device_admin` routes (`GET /devices`, `DELETE /devices/:id`, `POST /devices/pairing-codes`). Default: `true`. */
  deviceAdmin?: boolean;
  /** Enable capability-gated SQLite FTS5 history search (default: `true`). */
  search?: boolean;
  /** Live Voice configuration. Enabled by default using `FakeLiveVoiceProvider`; pass `false` to disable. */
  liveVoice?: ReferenceServerLiveVoiceOptions | false;
}

export interface ReferenceServerLiveVoiceOptions {
  transports?: readonly LiveVoiceTransport[];
  models?: readonly LiveVoiceModel[];
  defaultModel?: string;
  voices?: readonly LiveVoiceVoice[];
  defaultVoice?: string;
  contextStaging?: boolean;
  provider?: LiveVoiceProvider;
  /** Unauthenticated WebSocket audio timeout in ms (default: 5,000 ms). */
  authTimeoutMs?: number;
}

export const DEFAULT_WEB_DIST_DIR = resolve(import.meta.dirname, "../../../apps/web/dist");

export interface MintedPairingLink extends MintedPairingCode {
  url: string;
}

export interface ReferenceServerHandle {
  readonly server: ReturnType<typeof Bun.serve>;
  readonly hostname: string;
  readonly port: number;
  readonly url: string;
  readonly dbPath: string;
  readonly webDistDir: string | null;
  readonly scenario?: ScenarioName;
  readonly store: ReferenceStore;
  readonly registry: DeviceRegistry;
  readonly pushRegistry: PushSubscriptionRegistry;
  readonly presenceRegistry: DevicePresenceRegistry;
  readonly pushDispatcher: PushDispatcher | null;
  readonly sentPushes: readonly PushSendInput[];
  readonly hub: UspSessionHub;
  readonly simulator: ReferenceSimulator;
  readonly liveCallRegistry: LiveCallRegistry;
  readonly liveAudioTickets: LiveAudioTicketManager;
  readonly liveVoiceProvider: LiveVoiceProvider | null;
  /**
   * Execute approvals a scenario resolved while seeding. The CLI server calls this; in-process
   * servers leave it alone so captures see only the seeded, fixed-clock events.
   */
  startSeededWork: () => void;
  mintPairingCode: (
    options?: MintPairingCodeOptions & { baseUrl?: string },
  ) => Promise<MintedPairingLink>;
  stop: () => void;
}

export function parsePort(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") {
    return fallback;
  }
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid port: ${raw}`);
  }
  return port;
}

export function readServerConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  return {
    hostname: env.APP_BIND_HOST || "127.0.0.1",
    port: parsePort(env.API_PORT, 4174),
  };
}

function normalizeOriginCandidate(value: string | undefined): string | null {
  if (value === undefined || value.trim() === "") {
    return null;
  }
  try {
    const parsed = new URL(value);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.origin;
    }
    return null;
  } catch {
    return null;
  }
}

function estimateDecodedBase64Bytes(data: string): number {
  const cleaned = data.replace(/\s+/g, "");
  let padding = 0;
  if (cleaned.endsWith("==")) {
    padding = 2;
  } else if (cleaned.endsWith("=")) {
    padding = 1;
  }
  return Math.max(0, Math.floor((cleaned.length * 3) / 4) - padding);
}

async function readBoundedJsonBody(
  request: Request,
  maxBytes: number,
): Promise<{ ok: true; data: unknown } | { ok: false; status: 400 | 413; response: Response }> {
  const contentLength = request.headers.get("content-length");
  if (contentLength !== null) {
    const declared = Number(contentLength);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return {
        ok: false,
        status: 413,
        response: problemResponse(413, "payload_too_large", {
          detail: `Request body exceeds maximum size of ${maxBytes} bytes`,
        }),
      };
    }
  }

  const buffer = new Uint8Array(await request.arrayBuffer());
  if (buffer.byteLength > maxBytes) {
    return {
      ok: false,
      status: 413,
      response: problemResponse(413, "payload_too_large", {
        detail: `Request body exceeds maximum size of ${maxBytes} bytes`,
      }),
    };
  }

  try {
    const text = new TextDecoder().decode(buffer);
    return { ok: true, data: JSON.parse(text) as unknown };
  } catch {
    return {
      ok: false,
      status: 400,
      response: problemResponse(400, "invalid_request", {
        detail: "Request body must be valid JSON",
      }),
    };
  }
}

function formatReferenceHandoffSeed(handoff: HandoffArtifact, initialMessage?: string): string {
  const lines: string[] = [
    `# Handoff: ${handoff.title}`,
    "",
    `- Source: ${handoff.source_backend_id} / ${handoff.source_session_id}`,
  ];
  if (handoff.git) {
    const gitParts: string[] = [];
    if (handoff.git.repo) gitParts.push(handoff.git.repo);
    if (handoff.git.branch) gitParts.push(`@${handoff.git.branch}`);
    if (handoff.git.base_sha) gitParts.push(`(${handoff.git.base_sha})`);
    if (gitParts.length > 0) {
      lines.push(`- Git: ${gitParts.join(" ")}`);
    }
  }
  lines.push("", "## Goal", handoff.goal);
  if (handoff.summary.trim().length > 0) {
    lines.push("", "## Summary", handoff.summary);
  }
  if (handoff.constraints.length > 0) {
    lines.push("", "## Constraints", ...handoff.constraints.map((c) => `- ${c}`));
  }
  if (handoff.files.length > 0) {
    lines.push(
      "",
      "## Files",
      ...handoff.files.map((f) => (f.note ? `- \`${f.path}\` — ${f.note}` : `- \`${f.path}\``)),
    );
  }
  if (handoff.anchors.length > 0) {
    lines.push(
      "",
      "## Anchors",
      ...handoff.anchors.map((a) =>
        a.preview ? `- #${String(a.entry_id)}: ${a.preview}` : `- #${String(a.entry_id)}`,
      ),
    );
  }
  if (handoff.open_questions.length > 0) {
    lines.push("", "## Open Questions", ...handoff.open_questions.map((q) => `- ${q}`));
  }
  const extra = initialMessage?.trim() ?? "";
  if (extra.length > 0) {
    lines.push("", "## Initial Message", extra);
  }
  return lines.join("\n");
}

function stripDurableFields(data: Record<string, unknown>): Record<string, unknown> {
  const { seq: _seq, ts: _ts, ...rest } = data;
  return rest;
}

/**
 * Create and start the Bun + SQLite USP reference server.
 *
 * Binds loopback (`127.0.0.1:4174`) by default, persists devices, sessions, durable events,
 * artifacts, approvals, and questions in SQLite with a stable `epoch`, and serves the full
 * USP v0 endpoint surface plus `/health`.
 */
export async function startReferenceServer(
  options: ReferenceServerOptions = {},
): Promise<ReferenceServerHandle> {
  const envDefaults = readServerConfig();
  const hostname = options.hostname ?? envDefaults.hostname;
  const port = options.port ?? envDefaults.port;
  const dbPath =
    options.dbPath ??
    (options.scenario !== undefined ? ":memory:" : ".state/reference-server.sqlite");
  const backendId = options.backendId ?? DEFAULT_BACKEND_ID;
  const displayName = options.displayName ?? DEFAULT_DISPLAY_NAME;
  const backendVersion = options.version?.trim() || undefined;
  const defaultBusyMode: BusyMode = options.defaultBusyMode ?? "steer";
  const maxAttachmentBytes = options.maxAttachmentBytes ?? DEFAULT_MAX_ATTACHMENT_BYTES;
  const acceptedAttachmentTypes =
    options.acceptedAttachmentTypes !== undefined
      ? [...options.acceptedAttachmentTypes]
      : undefined;
  const maxRequestBytes = Math.max(maxAttachmentBytes * 2, 1024 * 1024);
  const cookieOptions: CookieOptions = options.cookie ?? {};
  const webDistDir =
    options.webDistDir === false ? null : resolve(options.webDistDir ?? DEFAULT_WEB_DIST_DIR);
  const serveWebBundle =
    webDistDir !== null
      ? createStaticBundleHandler({
          rootDir: webDistDir,
          allowedConnectOrigins: options.allowedConnectOrigins,
        })
      : null;

  const createSessionCap: boolean | CreateSessionCapability =
    options.capabilities?.create_session !== undefined
      ? options.capabilities.create_session
      : options.scenario === "multi-agent"
        ? MULTI_AGENT_CREATE_CAPABILITY
        : options.scenario === "handoff"
          ? { allow_title: true, allow_initial_message: true, handoff: true }
          : true;
  const renameSessionCap = options.capabilities?.rename_session ?? true;
  const archiveSessionCap = options.capabilities?.archive_session ?? true;
  const deleteSessionCap = options.capabilities?.delete_session ?? true;
  const sessionOptionsCap =
    options.capabilities?.session_options ?? options.scenario === "multi-agent";
  const runTracesCap = options.capabilities?.run_traces ?? true;
  const usageSummaryCap = options.capabilities?.usage_summary ?? true;

  let scenarioClockMs: number | null = null;
  const now = (): number => scenarioClockMs ?? Date.now();

  const store = new ReferenceStore(dbPath);
  if (options.reset) {
    store.resetSessionState();
  }

  const deviceAdminEnabled = options.deviceAdmin ?? true;
  let hubRef: UspSessionHub | null = null;
  const registry = new DeviceRegistry({
    store: store.devices,
    pairingStore: store.pairingCodes,
    cookie: cookieOptions,
    onRevoke: (deviceId) => {
      pushRegistry.deleteForDevice(deviceId);
      presenceRegistry.delete(deviceId);
      hubRef?.closeStreamsForDevice(deviceId);
    },
    now,
  });

  const pushRegistry = new PushSubscriptionRegistry({
    store: store.pushSubscriptions,
    now,
  });
  const pushEnabled = options.push !== false;
  const searchEnabled = options.search !== false;
  const pushOpts = options.push === false ? undefined : options.push;
  const presenceRegistry = new DevicePresenceRegistry({
    ttlMs: pushOpts?.presenceTtlMs,
    now,
  });
  const messagePushGraceMs = pushOpts?.messagePushGraceMs ?? DEFAULT_MESSAGE_PUSH_GRACE_MS;
  const vapidPublicKey = pushEnabled
    ? (pushOpts?.vapidPublicKey ?? (await generateEphemeralVapidPublicKey()))
    : null;
  const vapidSubject = pushOpts?.vapidSubject ?? DEFAULT_VAPID_SUBJECT;
  const sealedPreviewsEnabled = pushOpts?.sealedPreviews ?? true;
  const sentPushes: PushSendInput[] = [];
  let pushDispatcher: PushDispatcher | null = null;

  const idempotency = new IdempotencyStore({ now });

  const liveVoiceEnabled = options.liveVoice !== false;
  const liveVoiceOpts = options.liveVoice === false ? undefined : options.liveVoice;
  const liveVoiceTransports: readonly LiveVoiceTransport[] = liveVoiceOpts?.transports ?? [
    "websocket",
    "webrtc",
  ];
  const liveVoiceVoices: readonly LiveVoiceVoice[] = liveVoiceOpts?.voices ?? [
    { id: "ash", label: "Ash" },
    { id: "coral", label: "Coral" },
  ];
  const liveVoiceDefaultVoice = liveVoiceOpts?.defaultVoice ?? liveVoiceVoices[0]?.id;
  const liveVoiceModels: readonly LiveVoiceModel[] | undefined = liveVoiceOpts?.models;
  const liveVoiceDefaultModel = liveVoiceOpts?.defaultModel ?? liveVoiceModels?.[0]?.id;
  const liveVoiceContextStaging = liveVoiceOpts?.contextStaging ?? true;
  const liveVoiceAuthTimeoutMs = liveVoiceOpts?.authTimeoutMs;
  const liveVoiceProvider: LiveVoiceProvider | null = liveVoiceEnabled
    ? (liveVoiceOpts?.provider ?? new FakeLiveVoiceProvider({ transports: liveVoiceTransports }))
    : null;
  const liveCallRegistry = new LiveCallRegistry({ now });
  const liveAudioTickets = new LiveAudioTicketManager({ now });

  interface ActiveLiveCallEntry {
    controller: LiveCallController;
    providerSession: LiveProviderSession;
    audioSink?: LiveAudioSink;
    audioStream?: AsyncIterable<Uint8Array>;
    sampleRate?: number;
    relays: Set<LiveAudioRelay>;
  }
  const activeLiveCalls = new Map<string, ActiveLiveCallEntry>();

  // Wire ApprovalManager -> Hub -> Simulator + SQLite
  let simulator!: ReferenceSimulator;
  const approvalManager = new ApprovalManager({
    now,
    onRequested: (approval) => {
      if (simulator.isRehydrating()) {
        return;
      }
      const session = hub.getSession(approval.session_id);
      if (session !== null) {
        simulator.appendDurable(session, "approval.requested", approval);
      }
    },
    onResolved: (resolvedEvent, approval) => {
      if (simulator.isRehydrating()) {
        return;
      }
      const session = hub.getSession(resolvedEvent.session_id);
      if (session !== null) {
        simulator.appendDurable(session, "approval.resolved", resolvedEvent);
      }
      simulator.onApprovalResolved(resolvedEvent, approval);
    },
  });

  const hub = new UspSessionHub({
    now,
    approvals: approvalManager,
    defaultSnapshotEventLimit: options.snapshotEventLimit,
    defaultMaxRetainedEvents: options.maxRetainedEvents,
  });
  hubRef = hub;

  simulator = new ReferenceSimulator({
    hub,
    store,
    defaultBusyMode,
    stepDelayMs: options.stepDelayMs,
    fastStreamTokenDelayMs: options.fastStreamTokenDelayMs,
    now,
    onDurableEvent: (session, eventType, data) => {
      if (pushDispatcher === null || session.isArchived()) {
        return;
      }
      const attention = hub.getAttention();
      const badge = attention.pending_approvals.length + attention.open_questions.length;

      if (eventType === "approval.requested") {
        const approval = data as {
          approval_id: string;
          tool_name: string;
          title: string;
          risk: "normal" | "high";
          expires_at: string;
        };
        void pushDispatcher.sendDoorbell({
          kind: "approval",
          session_id: session.id,
          target_id: approval.approval_id,
          urgency: approval.risk === "high" ? "high" : "normal",
          expires_at: approval.expires_at,
          badge,
          preview: {
            title: approval.title || approval.tool_name,
            body: approval.risk === "high" ? "High-risk approval waiting" : "Approval waiting",
          },
        });
      } else if (eventType === "question.requested") {
        const question = data as {
          question_id: string;
          prompt: string;
          expires_at?: string;
        };
        void pushDispatcher.sendDoorbell({
          kind: "question",
          session_id: session.id,
          target_id: question.question_id,
          urgency: "normal",
          ...(question.expires_at !== undefined ? { expires_at: question.expires_at } : {}),
          badge,
          preview: {
            title: session.getSummary().title,
            body: question.prompt,
          },
        });
      } else if (eventType === "message.created") {
        const msg = data as {
          seq: number;
          message_id: string;
          role: "user" | "assistant" | "system";
          parts: Array<{ type: string; text?: string }>;
        };
        if (msg.role === "assistant") {
          const textPart = msg.parts.find(
            (part) => part.type === "text" && typeof part.text === "string" && part.text.trim(),
          );
          const messageSeq = msg.seq;
          void pushDispatcher.sendDoorbell({
            kind: "message",
            session_id: session.id,
            target_id: msg.message_id,
            urgency: "normal",
            badge,
            graceMs: messagePushGraceMs,
            isAlreadyRead: () => session.getSummary().read_seq >= messageSeq,
            preview: {
              title: session.getSummary().title,
              body: textPart?.text?.trim() || "New message",
            },
          });
        }
      }
    },
  });

  // Rehydrate persisted SQLite state or seed the requested scenario.
  let startSeededWork = (): void => {};
  const existingSessions = store.listSessions();
  if (existingSessions.length > 0) {
    simulator.setRehydrating(true);
    try {
      for (const row of existingSessions) {
        const sessionOptions =
          sessionOptionsCap && row.capabilities?.session_options !== false
            ? buildMultiAgentSessionOptions(row.options)
            : undefined;
        const log = hub.createSession({
          id: row.id,
          title: row.title,
          customTitle: row.custom_title === true,
          default: row.is_default,
          durable: row.is_durable === true,
          archived: row.archived,
          archivedAt: row.archived_at ?? undefined,
          agent: row.agent,
          context: row.context,
          capabilities: row.capabilities,
          commands: row.commands,
          sessionOptions,
          epoch: row.epoch,
        });
        const storedEvents = store.listEvents(row.id);
        for (const envelope of storedEvents) {
          const eventType = envelope.event as DurableEventType;
          const payload = stripDurableFields(envelope.data as Record<string, unknown>);
          log.appendDurable(eventType, payload as DurableEventPayload<typeof eventType>, {
            seq: envelope.data.seq,
            ts: envelope.data.ts,
          });
        }
        if (row.read_seq > 0) {
          log.advanceReadCursor(row.read_seq);
        }
      }
      for (const pending of store.listPendingApprovals()) {
        await hub.approvals.createApproval(pending.request);
      }
    } finally {
      simulator.setRehydrating(false);
    }
  } else {
    startSeededWork = await seedScenario(options.scenario, {
      hub,
      store,
      simulator,
      setClock: (ms) => {
        scenarioClockMs = ms;
      },
    });
  }

  const allowedOriginsSet = createCorsOriginSet(options.allowedOrigins);
  const envAppOrigin = normalizeAllowedOrigin(process.env.APP_URL);
  if (envAppOrigin !== null) {
    allowedOriginsSet.add(envAppOrigin);
  }

  const getAllowedOrigins = (): string[] => Array.from(allowedOriginsSet);

  const applyCorsHeaders = (request: Request, response: Response): Response =>
    applyExactCorsHeaders(request, response, allowedOriginsSet);

  const handleRequest = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const method = request.method.toUpperCase();
    const pathname = url.pathname;

    // Health check (compatible with hum.yaml and existing scaffold)
    if (method === "GET" && pathname === "/health") {
      return jsonResponse({
        status: "ok",
        protocol: USP_PROTOCOL_VERSION,
        basePath: USP_BASE_PATH,
        ...(options.scenario !== undefined ? { scenario: options.scenario } : {}),
      });
    }

    // CORS preflight for explicitly allowlisted origins
    if (method === "OPTIONS" && pathname.startsWith(`${USP_BASE_PATH}/`)) {
      return handleCorsPreflight(request, allowedOriginsSet);
    }

    if (!pathname.startsWith(`${USP_BASE_PATH}/`) && pathname !== USP_BASE_PATH) {
      if (serveWebBundle !== null) {
        const staticResponse = await serveWebBundle(request);
        if (staticResponse !== null) {
          return staticResponse;
        }
      }
      return new Response("Not Found", { status: 404 });
    }

    const subPath = pathname.slice(USP_BASE_PATH.length);

    // Unauthenticated route: POST /usp/v1/pair
    if (method === "POST" && subPath === "/pair") {
      const bodyResult = await readBoundedJsonBody(request, 16 * 1024);
      if (!bodyResult.ok) {
        return bodyResult.response;
      }
      const parsed = PairRequestSchema.safeParse(bodyResult.data);
      if (!parsed.success) {
        return problemResponse(400, "invalid_request", {
          title: "Invalid Pairing Request",
          detail: "Request must include code, device_name, and credential ('cookie' or 'bearer')",
        });
      }
      const req = parsed.data;
      if (req.credential === "cookie") {
        const originCheck = validateCookieOrigin(request, getAllowedOrigins());
        if (!originCheck.ok) {
          return problemResponse(403, "forbidden", {
            title: originCheck.problem.title,
            detail: originCheck.problem.detail,
          });
        }
        const contentType = request.headers.get("content-type")?.trim().toLowerCase() ?? "";
        if (!contentType.startsWith("application/json")) {
          return problemResponse(400, "invalid_request", {
            title: "Invalid Content-Type",
            detail: "Cookie pairing requires Content-Type: application/json",
          });
        }
      }
      const nowMs = now();
      const consumed = await store.consumePairingCode(req.code, nowMs);
      if (consumed === null) {
        return problemResponse(401, "pairing_invalid", {
          title: "Invalid or Expired Pairing Code",
          detail: "The pairing code is unknown, expired, or has already been used",
        });
      }

      const token = randomBase64Url(32);
      const tokenHash = await sha256Hex(token);
      const deviceId = `dev_${randomBase64Url(12)}`;
      const createdAt = new Date(nowMs).toISOString();

      store.devices.save({
        device_id: deviceId,
        device_name: req.device_name,
        token_hash: tokenHash,
        scopes: [...consumed.scopes],
        credential: req.credential,
        created_at: createdAt,
        revoked_at: null,
      });

      if (req.credential === "cookie") {
        const body: PairResponse = {
          device_id: deviceId,
          scopes: [...consumed.scopes],
        };
        return jsonResponse(body, 200, {
          "Set-Cookie": buildSessionCookieHeader(token, cookieOptions),
        });
      }

      const body: PairResponse = {
        device_id: deviceId,
        token,
        scopes: [...consumed.scopes],
      };
      return jsonResponse(body, 200);
    }

    // All remaining /usp/v1/* routes require authentication.

    // GET /usp/v1/info (any valid credential)
    if (method === "GET" && subPath === "/info") {
      const auth = await registry.authenticateRequest(request, {
        requiredScope: null,
        allowedOrigins: getAllowedOrigins(),
      });
      if (!auth.ok) {
        return auth.response();
      }
      const info: InfoResponse = {
        protocol: USP_PROTOCOL_VERSION,
        backend_id: backendId,
        display_name: displayName,
        ...(backendVersion !== undefined ? { version: backendVersion } : {}),
        default_busy_mode: defaultBusyMode,
        max_attachment_bytes: maxAttachmentBytes,
        ...(acceptedAttachmentTypes !== undefined
          ? { accepted_attachment_types: [...acceptedAttachmentTypes] }
          : {}),
        scopes: [...auth.device.scopes],
        commands: [...REFERENCE_COMMANDS],
        capabilities: {
          create_session: createSessionCap,
          rename_session: renameSessionCap,
          archive_session: archiveSessionCap,
          delete_session: deleteSessionCap,
          session_options: sessionOptionsCap,
          wait_status: options.capabilities?.wait_status ?? true,
          plans: options.capabilities?.plans ?? true,
          steer: options.capabilities?.steer ?? true,
          follow_up: options.capabilities?.follow_up ?? true,
          stop: options.capabilities?.stop ?? true,
          approvals: options.capabilities?.approvals ?? true,
          batch_approvals: options.capabilities?.batch_approvals ?? true,
          questions: options.capabilities?.questions ?? true,
          dismiss_question: options.capabilities?.dismiss_question ?? true,
          artifacts: options.capabilities?.artifacts ?? true,
          voice_stt: options.capabilities?.voice_stt ?? DEFAULT_REFERENCE_VOICE_STT,
          voice_tts: options.capabilities?.voice_tts ?? DEFAULT_REFERENCE_VOICE_TTS,
          delete_message: options.capabilities?.delete_message ?? true,
          message_feedback: options.capabilities?.message_feedback ?? true,
          message_resolution: options.capabilities?.message_resolution ?? true,
          device_admin: deviceAdminEnabled,
          search: searchEnabled,
          run_traces: runTracesCap,
          usage_summary: usageSummaryCap,
          live_voice: liveVoiceEnabled
            ? {
                transports: [...liveVoiceTransports],
                ...(liveVoiceModels && liveVoiceModels.length > 0
                  ? {
                      models: liveVoiceModels.map((m) => ({
                        ...m,
                        voices: [...m.voices],
                        ...(m.transports ? { transports: [...m.transports] } : {}),
                      })),
                      ...(liveVoiceDefaultModel !== undefined
                        ? { default_model: liveVoiceDefaultModel }
                        : {}),
                    }
                  : {}),
                voices: [...liveVoiceVoices],
                ...(liveVoiceDefaultVoice !== undefined
                  ? { default_voice: liveVoiceDefaultVoice }
                  : {}),
                context_staging: liveVoiceContextStaging,
              }
            : false,
          push:
            pushEnabled && vapidPublicKey !== null
              ? {
                  vapid_public_key: vapidPublicKey,
                  sealed_previews: sealedPreviewsEnabled,
                }
              : false,
        },
      };
      const refreshCookie =
        auth.authMode === "cookie" ? buildRefreshCookieHeader(request, cookieOptions) : null;
      return jsonResponse(info, 200, refreshCookie ? { "Set-Cookie": refreshCookie } : undefined);
    }

    // DELETE /usp/v1/devices/current (any valid credential)
    if (method === "DELETE" && subPath === "/devices/current") {
      const auth = await registry.authenticateRequest(request, {
        requiredScope: null,
        allowedOrigins: getAllowedOrigins(),
      });
      if (!auth.ok) {
        return auth.response();
      }
      registry.revokeDevice(auth.device.device_id);
      const headers =
        auth.authMode === "cookie"
          ? { "Set-Cookie": buildClearCookieHeader(cookieOptions) }
          : undefined;
      return new Response(null, { status: 204, headers });
    }

    // GET /usp/v1/devices (capability: device_admin, scope: admin)
    if (method === "GET" && subPath === "/devices") {
      const auth = await registry.authenticateRequest(request, {
        requiredScope: "admin",
        allowedOrigins: getAllowedOrigins(),
      });
      if (!auth.ok) {
        return auth.response();
      }
      if (!deviceAdminEnabled) {
        return problemResponse(501, "capability_unsupported", {
          title: "Capability Unsupported",
          detail: "This backend does not support device_admin",
        });
      }
      return jsonResponse({ devices: registry.listDeviceSummaries(auth.device.device_id) }, 200);
    }

    // POST /usp/v1/devices/pairing-codes (capability: device_admin, scope: admin)
    if (method === "POST" && subPath === "/devices/pairing-codes") {
      const auth = await registry.authenticateRequest(request, {
        requiredScope: "admin",
        allowedOrigins: getAllowedOrigins(),
      });
      if (!auth.ok) {
        return auth.response();
      }
      if (!deviceAdminEnabled) {
        return problemResponse(501, "capability_unsupported", {
          title: "Capability Unsupported",
          detail: "This backend does not support device_admin",
        });
      }

      let rawBody: unknown = {};
      const contentLength = request.headers.get("content-length");
      if (contentLength !== "0") {
        const text = await request.text();
        if (text.trim().length > 0) {
          if (text.length > 16 * 1024) {
            return problemResponse(413, "payload_too_large", {
              detail: "Request body exceeds maximum size",
            });
          }
          try {
            rawBody = JSON.parse(text) as unknown;
          } catch {
            return problemResponse(400, "invalid_request", {
              detail: "Request body must be valid JSON",
            });
          }
        }
      }

      const parsed = CreatePairingCodeRequestSchema.safeParse(rawBody);
      if (!parsed.success) {
        return problemResponse(400, "invalid_request", {
          detail: parsed.error.message,
        });
      }

      const originHeader = request.headers.get("origin");
      const normalizedOrigin =
        originHeader !== null ? normalizeOriginCandidate(originHeader) : null;
      const baseUrl =
        normalizedOrigin !== null && allowedOriginsSet.has(normalizedOrigin)
          ? normalizedOrigin
          : serverUrl;

      const mintedResult = await registry.mintPairingCodeForDevice(auth.device, {
        scopes: parsed.data.scopes,
        baseUrl,
      });
      if (!mintedResult.ok) {
        return problemResponse(
          mintedResult.status,
          mintedResult.problem.code,
          {
            title: mintedResult.problem.title,
            detail: mintedResult.problem.detail,
          },
          mintedResult.retryAfterSeconds !== undefined
            ? { "Retry-After": String(mintedResult.retryAfterSeconds) }
            : undefined,
        );
      }

      const body: CreatePairingCodeResponse = {
        code: mintedResult.minted.code,
        pair_url: mintedResult.pair_url ?? formatPairingUrl(baseUrl, mintedResult.minted.code),
        scopes: [...mintedResult.minted.scopes],
        expires_at: mintedResult.minted.expires_at,
      };
      return jsonResponse(body, 201, { "Cache-Control": "no-store" });
    }

    // DELETE /usp/v1/devices/:device_id (capability: device_admin, scope: admin)
    const deviceMatch = /^\/devices\/([^/]+)$/.exec(subPath);
    if (method === "DELETE" && deviceMatch?.[1] !== undefined) {
      const auth = await registry.authenticateRequest(request, {
        requiredScope: "admin",
        allowedOrigins: getAllowedOrigins(),
      });
      if (!auth.ok) {
        return auth.response();
      }
      if (!deviceAdminEnabled) {
        return problemResponse(501, "capability_unsupported", {
          title: "Capability Unsupported",
          detail: "This backend does not support device_admin",
        });
      }
      const targetDeviceId = decodeURIComponent(deviceMatch[1]);
      const revoked = registry.revokeDevice(targetDeviceId);
      if (!revoked) {
        return problemResponse(404, "not_found", {
          detail: `Device "${targetDeviceId}" not found`,
        });
      }
      const headers =
        targetDeviceId === auth.device.device_id && auth.authMode === "cookie"
          ? { "Set-Cookie": buildClearCookieHeader(cookieOptions) }
          : undefined;
      return new Response(null, { status: 204, headers });
    }

    // GET /usp/v1/sessions (scope: read)
    if (method === "GET" && subPath === "/sessions") {
      const auth = await registry.authenticateRequest(request, {
        requiredScope: "read",
        allowedOrigins: getAllowedOrigins(),
      });
      if (!auth.ok) {
        return auth.response();
      }
      await hub.approvals.expirePendingApprovals();
      return jsonResponse({ sessions: hub.listSessions() }, 200);
    }

    // POST /usp/v1/sessions (scope: send)
    if (method === "POST" && subPath === "/sessions") {
      const auth = await registry.authenticateRequest(request, {
        requiredScope: "send",
        allowedOrigins: getAllowedOrigins(),
      });
      if (!auth.ok) {
        return auth.response();
      }
      if (createSessionCap === false) {
        return problemResponse(501, "capability_unsupported", {
          title: "Capability Unsupported",
          detail: "Session creation is not enabled on this backend",
        });
      }
      const bodyResult = await readBoundedJsonBody(request, 64 * 1024);
      if (!bodyResult.ok) {
        return bodyResult.response;
      }
      const parsed = CreateSessionRequestSchema.safeParse(bodyResult.data);
      if (!parsed.success) {
        return problemResponse(400, "invalid_request", {
          detail: parsed.error.message,
        });
      }
      const req = parsed.data;
      const capObj = typeof createSessionCap === "object" ? createSessionCap : null;

      // Validate backend-declared creation options (USP §4.1)
      let selectedAgent: { id: string; label: string } | undefined;
      if (req.agent_id !== undefined) {
        const declaredAgents = capObj?.agents ?? [];
        const matched = declaredAgents.find((a) => a.id === req.agent_id);
        if (matched === undefined) {
          return problemResponse(400, "invalid_request", {
            title: "Invalid Agent",
            detail: `Unknown agent_id "${req.agent_id}"`,
          });
        }
        selectedAgent = { id: matched.id, label: matched.label };
      } else if (capObj?.agents?.[0] !== undefined) {
        selectedAgent = { id: capObj.agents[0].id, label: capObj.agents[0].label };
      }

      let selectedContextLabel: string | undefined;
      let selectedContextEntries:
        | Array<{
            kind: "cwd" | "repo" | "branch" | "host" | "other";
            value: string;
            label?: string;
          }>
        | undefined;
      if (req.context_id !== undefined) {
        const declaredContexts = capObj?.contexts ?? [];
        const matched = declaredContexts.find((c) => c.id === req.context_id);
        if (matched === undefined) {
          return problemResponse(400, "invalid_request", {
            title: "Invalid Context",
            detail: `Unknown context_id "${req.context_id}"`,
          });
        }
        selectedContextLabel = matched.label;
        selectedContextEntries =
          matched.entries && matched.entries.length > 0
            ? matched.entries.map((entry) => ({ ...entry }))
            : [{ kind: "other", value: matched.label }];
      }

      const trimmedInitialMessage = req.initial_message?.trim() ?? "";
      if (req.initial_message !== undefined && capObj?.allow_initial_message !== true) {
        return problemResponse(400, "invalid_request", {
          title: "Initial Message Not Supported",
          detail: "This backend does not accept initial_message on session creation",
        });
      }
      if (req.handoff !== undefined && capObj?.handoff !== true) {
        return problemResponse(400, "invalid_request", {
          title: "Handoff Not Supported",
          detail: "This backend does not accept handoff payloads on session creation",
        });
      }

      if (req.options !== undefined) {
        const declaredOptions = capObj?.options ?? [];
        for (const [optId, optVal] of Object.entries(req.options)) {
          const schemaOpt = declaredOptions.find((o) => o.id === optId);
          if (schemaOpt === undefined) {
            return problemResponse(400, "invalid_request", {
              title: "Invalid Option",
              detail: `Unknown creation option "${optId}"`,
            });
          }
          if (schemaOpt.type === "boolean") {
            if (typeof optVal !== "boolean") {
              return problemResponse(400, "invalid_request", {
                title: "Invalid Option Value",
                detail: `Option "${optId}" requires a boolean value`,
              });
            }
          } else {
            if (
              typeof optVal !== "string" ||
              !schemaOpt.choices.some((choice) => choice.value === optVal)
            ) {
              return problemResponse(400, "invalid_request", {
                title: "Invalid Option Value",
                detail: `Option "${optId}" does not allow value ${JSON.stringify(optVal)}`,
              });
            }
          }
        }
      }

      const result = await idempotency.execute(
        {
          deviceId: auth.device.device_id,
          route: "POST /usp/v1/sessions",
          idempotencyKey: req.idempotency_key,
        },
        req,
        async () => {
          const sessionId = `sess_${randomBase64Url(9)}`;
          const defaultTitle = req.handoff
            ? req.handoff.title
            : selectedAgent && selectedContextLabel
              ? `${selectedAgent.label} · ${selectedContextLabel}`
              : selectedAgent
                ? selectedAgent.label
                : selectedContextLabel
                  ? selectedContextLabel
                  : "New Session";
          const customTitleInput = req.title?.trim() ?? "";
          const hasCustomTitle = customTitleInput.length > 0;
          const title = hasCustomTitle ? customTitleInput : defaultTitle;
          const profile =
            selectedAgent && selectedAgent.id in MULTI_AGENT_PROFILES
              ? MULTI_AGENT_PROFILES[selectedAgent.id as keyof typeof MULTI_AGENT_PROFILES]
              : undefined;
          const profileCaps: SessionCapabilitiesOverride | undefined = profile?.capabilities;
          const initialSessionOptions =
            sessionOptionsCap && profileCaps?.session_options !== false
              ? buildMultiAgentSessionOptions(req.options)
              : undefined;
          const log = hub.createSession({
            id: sessionId,
            title,
            customTitle: hasCustomTitle,
            agent: selectedAgent,
            context: selectedContextEntries,
            capabilities: profile?.capabilities,
            commands: profile?.commands,
            sessionOptions: initialSessionOptions,
          });
          const summary = log.getSummary();
          store.saveSession({
            id: summary.id,
            title: summary.title,
            custom_title: summary.custom_title === true,
            derived_title: defaultTitle,
            status: summary.status,
            is_default: summary.default === true,
            is_durable: summary.durable === true,
            archived: summary.archived === true,
            archived_at: summary.archived_at ?? null,
            agent: summary.agent,
            context: summary.context,
            capabilities: summary.capabilities,
            commands: summary.commands,
            options:
              initialSessionOptions !== undefined
                ? extractSessionOptionValues(initialSessionOptions)
                : req.options,
            epoch: summary.epoch,
            last_seq: summary.last_seq,
            read_seq: summary.read_seq,
            updated_at: summary.updated_at,
          });

          if (req.handoff !== undefined) {
            await simulator.handleSendMessage(
              log,
              {
                idempotency_key: generateUuidV7(),
                text: formatReferenceHandoffSeed(req.handoff, trimmedInitialMessage),
              },
              auth.device.device_id,
            );
          } else if (trimmedInitialMessage.length > 0) {
            await simulator.handleSendMessage(
              log,
              {
                idempotency_key: generateUuidV7(),
                text: trimmedInitialMessage,
              },
              auth.device.device_id,
            );
          }

          return { session: log.getSummary() };
        },
      );
      if (result.status === "conflict") {
        return problemResponse(409, "invalid_request", {
          title: result.problem.title,
          detail: result.problem.detail,
        });
      }
      return jsonResponse(result.value, 201);
    }

    // PATCH /usp/v1/sessions/:id (scope: send) — rename session
    const renameSessionMatch = /^\/sessions\/([^/]+)$/.exec(subPath);
    if (method === "PATCH" && renameSessionMatch?.[1] !== undefined) {
      const auth = await registry.authenticateRequest(request, {
        requiredScope: "send",
        allowedOrigins: getAllowedOrigins(),
      });
      if (!auth.ok) {
        return auth.response();
      }
      if (!renameSessionCap) {
        return problemResponse(501, "capability_unsupported", {
          title: "Capability Unsupported",
          detail: "Session renaming is not enabled on this backend",
        });
      }
      const sessionId = decodeURIComponent(renameSessionMatch[1]);
      const session = hub.getSession(sessionId);
      if (session === null) {
        return problemResponse(404, "not_found", {
          detail: `Session "${sessionId}" not found`,
        });
      }
      if (session.getCapabilities()?.rename_session === false) {
        return problemResponse(501, "capability_unsupported", {
          title: "Capability Unsupported",
          detail: `Session "${sessionId}" does not support renaming`,
        });
      }
      const bodyResult = await readBoundedJsonBody(request, 16 * 1024);
      if (!bodyResult.ok) {
        return bodyResult.response;
      }
      const parsed = UpdateSessionRequestSchema.safeParse(bodyResult.data);
      if (!parsed.success) {
        return problemResponse(400, "invalid_request", {
          detail: parsed.error.message,
        });
      }
      let nextTitle: string;
      let nextCustomTitle: boolean;
      if (parsed.data.title === null) {
        const current = session.getSummary();
        nextTitle =
          store.getSessionDerivedTitle(sessionId) ??
          (current.agent?.label ? current.agent.label : "New Session");
        nextCustomTitle = false;
      } else {
        const trimmedTitle = parsed.data.title.trim();
        if (trimmedTitle.length === 0 || trimmedTitle.length > 200) {
          return problemResponse(400, "invalid_request", {
            detail: "Session title must be 1–200 non-whitespace characters",
          });
        }
        nextTitle = trimmedTitle;
        nextCustomTitle = true;
      }
      const summary = session.updateMetadata({
        title: nextTitle,
        customTitle: nextCustomTitle,
      });
      store.saveSession({
        id: summary.id,
        title: summary.title,
        custom_title: summary.custom_title === true,
        status: summary.status,
        is_default: summary.default === true,
        is_durable: summary.durable === true,
        archived: summary.archived === true,
        archived_at: summary.archived_at ?? null,
        agent: summary.agent,
        context: summary.context,
        capabilities: summary.capabilities,
        commands: summary.commands,
        epoch: summary.epoch,
        last_seq: summary.last_seq,
        read_seq: summary.read_seq,
        updated_at: summary.updated_at,
      });
      return jsonResponse({ session: summary }, 200);
    }

    // DELETE /usp/v1/sessions/:id (scopes: read + send, capability: delete_session) — permanently delete session
    const deleteSessionMatch = /^\/sessions\/([^/]+)$/.exec(subPath);
    if (method === "DELETE" && deleteSessionMatch?.[1] !== undefined) {
      const auth = await registry.authenticateRequest(request, {
        requiredScopes: ["read", "send"],
        allowedOrigins: getAllowedOrigins(),
      });
      if (!auth.ok) {
        return auth.response();
      }
      if (!deleteSessionCap) {
        return problemResponse(501, "capability_unsupported", {
          title: "Capability Unsupported",
          detail: "Session deletion is not enabled on this backend",
        });
      }
      const sessionId = decodeURIComponent(deleteSessionMatch[1]);
      const session = hub.getSession(sessionId);
      if (session === null) {
        return problemResponse(404, "not_found", {
          detail: `Session "${sessionId}" not found`,
        });
      }
      if (session.getCapabilities()?.delete_session === false) {
        return problemResponse(501, "capability_unsupported", {
          title: "Capability Unsupported",
          detail: `Session "${sessionId}" does not support deletion`,
        });
      }
      if (session.isDurableSession()) {
        return problemResponse(409, "invalid_request", {
          title: "Cannot Delete Durable Session",
          detail: "Durable sessions cannot be deleted",
        });
      }
      await simulator.archiveSession(session);
      hub.deleteSession(sessionId);
      store.deleteSession(sessionId);
      return new Response(null, { status: 204 });
    }

    // GET /usp/v1/usage (scope: read, capability: usage_summary)
    if (method === "GET" && subPath === "/usage") {
      const auth = await registry.authenticateRequest(request, {
        requiredScope: "read",
        allowedOrigins: getAllowedOrigins(),
      });
      if (!auth.ok) {
        return auth.response();
      }
      if (!usageSummaryCap) {
        return problemResponse(501, "capability_unsupported", {
          title: "Capability Unsupported",
          detail: "Usage summaries are not enabled on this backend",
        });
      }
      const daysParams = url.searchParams.getAll("days");
      const daysParam = daysParams[0] ?? null;
      const days = daysParam === null ? USAGE_SUMMARY_DAYS_DEFAULT : Number(daysParam);
      if (
        daysParams.length > 1 ||
        (daysParam !== null && !/^[0-9]+$/.test(daysParam)) ||
        days < 1 ||
        days > USAGE_SUMMARY_DAYS_MAX
      ) {
        return problemResponse(400, "invalid_request", {
          detail: `days must be a single integer from 1 to ${USAGE_SUMMARY_DAYS_MAX}`,
        });
      }
      const todayMs = Date.parse(`${new Date(now()).toISOString().slice(0, 10)}T00:00:00Z`);
      const to = new Date(todayMs).toISOString().slice(0, 10);
      const from = new Date(todayMs - (days - 1) * 86_400_000).toISOString().slice(0, 10);
      return jsonResponse(store.getUsageSummary(from, to), 200);
    }

    // POST /usp/v1/search (scope: read, capability: search)
    if (method === "POST" && subPath === "/search") {
      const auth = await registry.authenticateRequest(request, {
        requiredScope: "read",
        allowedOrigins: getAllowedOrigins(),
      });
      if (!auth.ok) {
        return auth.response();
      }
      if (!searchEnabled) {
        return problemResponse(501, "capability_unsupported", {
          detail: "History search is not enabled on this backend",
        });
      }
      const bodyResult = await readBoundedJsonBody(request, 64 * 1024);
      if (!bodyResult.ok) {
        return bodyResult.response;
      }
      const parsed = SearchRequestSchema.safeParse(bodyResult.data);
      if (!parsed.success || parsed.data.query.trim().length === 0) {
        return problemResponse(400, "invalid_request", {
          detail: parsed.success ? "Search query must not be blank" : parsed.error.message,
        });
      }
      try {
        const response = store.searchHistory({
          query: parsed.data.query.trim(),
          limit: parsed.data.limit,
          cursor: parsed.data.cursor,
        });
        return jsonResponse(response, 200);
      } catch (err) {
        if (err instanceof InvalidSearchCursorError) {
          return problemResponse(400, "invalid_request", { detail: err.message });
        }
        throw err;
      }
    }

    // GET /usp/v1/attention (scope: read)
    if (method === "GET" && subPath === "/attention") {
      const auth = await registry.authenticateRequest(request, {
        requiredScope: "read",
        allowedOrigins: getAllowedOrigins(),
      });
      if (!auth.ok) {
        return auth.response();
      }
      await hub.approvals.expirePendingApprovals();
      return jsonResponse(hub.getAttention(), 200);
    }

    // GET /usp/v1/events (scope: read)
    if (method === "GET" && subPath === "/events") {
      const auth = await registry.authenticateRequest(request, {
        requiredScope: "read",
        allowedOrigins: getAllowedOrigins(),
      });
      if (!auth.ok) {
        return auth.response();
      }
      await hub.approvals.expirePendingApprovals();
      return hub.openBackendStream({
        keepaliveIntervalMs: options.keepaliveIntervalMs,
        signal: request.signal,
        deviceId: auth.device.device_id,
      });
    }

    // POST /usp/v1/approvals/resolve (scope: approve)
    if (method === "POST" && subPath === "/approvals/resolve") {
      const auth = await registry.authenticateRequest(request, {
        requiredScope: "approve",
        allowedOrigins: getAllowedOrigins(),
      });
      if (!auth.ok) {
        return auth.response();
      }
      const bodyResult = await readBoundedJsonBody(request, 256 * 1024);
      if (!bodyResult.ok) {
        return bodyResult.response;
      }
      const parsed = ResolveApprovalsRequestSchema.safeParse(bodyResult.data);
      if (!parsed.success) {
        return problemResponse(400, "invalid_request", {
          detail: parsed.error.message,
        });
      }
      const req = parsed.data;
      const execResult = await idempotency.execute(
        {
          deviceId: auth.device.device_id,
          route: "POST /usp/v1/approvals/resolve",
          idempotencyKey: req.idempotency_key,
        },
        req,
        async () => {
          const batch = await hub.approvals.resolveBatch(req, {
            allowBatch: true,
            resolvedBy: auth.device.device_id,
          });
          if (!batch.ok) {
            return { status: batch.status, body: batch.problem, isProblem: true as const };
          }
          return {
            status: 200 as const,
            body: { results: batch.results },
            isProblem: false as const,
          };
        },
      );
      if (execResult.status === "conflict") {
        return problemResponse(409, "invalid_request", {
          title: execResult.problem.title,
          detail: execResult.problem.detail,
        });
      }
      if (execResult.value.isProblem) {
        return problemResponse(execResult.value.status, execResult.value.body.code, {
          title: execResult.value.body.title,
          detail: execResult.value.body.detail,
        });
      }
      return jsonResponse(execResult.value.body, 200);
    }

    // GET /usp/v1/artifacts/:id (scope: read)
    const artifactMatch = /^\/artifacts\/([^/]+)$/.exec(subPath);
    if (method === "GET" && artifactMatch?.[1] !== undefined) {
      const auth = await registry.authenticateRequest(request, {
        requiredScope: "read",
        allowedOrigins: getAllowedOrigins(),
      });
      if (!auth.ok) {
        return auth.response();
      }
      const artifactId = decodeURIComponent(artifactMatch[1]);
      const stored = store.getArtifact(artifactId);
      if (stored === null) {
        return problemResponse(404, "not_found", {
          detail: `Artifact "${artifactId}" not found`,
        });
      }
      const headers = new Headers({
        "Content-Type": stored.metadata.mime_type,
        ETag: stored.etag,
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "sandbox; default-src 'none'",
        "Cache-Control": "private, max-age=31536000, immutable",
      });
      if (request.headers.get("if-none-match") === stored.etag) {
        return new Response(null, { status: 304, headers });
      }
      return new Response(Buffer.from(stored.body), { status: 200, headers });
    }

    // POST /usp/v1/transcribe (scope: send)
    if (method === "POST" && subPath === "/transcribe") {
      const auth = await registry.authenticateRequest(request, {
        requiredScope: "send",
        allowedOrigins: getAllowedOrigins(),
      });
      if (!auth.ok) {
        return auth.response();
      }
      const voiceSttCap = options.capabilities?.voice_stt ?? DEFAULT_REFERENCE_VOICE_STT;
      if (voiceSttCap === false) {
        return problemResponse(501, "capability_unsupported", {
          detail: "voice_stt capability is disabled",
        });
      }
      const requestedSttModel = new URL(request.url).searchParams.get("model");
      const sttModels = typeof voiceSttCap === "object" ? (voiceSttCap.models ?? []) : [];
      if (requestedSttModel !== null && !sttModels.some((m) => m.id === requestedSttModel)) {
        return problemResponse(400, "invalid_request", {
          detail: `Unsupported STT model "${requestedSttModel}"`,
        });
      }
      const sttModel =
        requestedSttModel ??
        (typeof voiceSttCap === "object" ? voiceSttCap.default_model : undefined) ??
        sttModels[0]?.id;
      const contentType = (request.headers.get("content-type") ?? "").toLowerCase();
      const isSupported = SUPPORTED_AUDIO_PREFIXES.some((prefix) => contentType.startsWith(prefix));
      if (!isSupported) {
        return problemResponse(400, "invalid_request", {
          detail: `Unsupported audio Content-Type "${contentType || "(missing)"}"`,
        });
      }
      const audioBytes = new Uint8Array(await request.arrayBuffer());
      if (audioBytes.byteLength === 0) {
        return problemResponse(400, "invalid_request", {
          detail: "Audio payload must not be empty",
        });
      }
      if (audioBytes.byteLength > maxAttachmentBytes) {
        return problemResponse(413, "payload_too_large", {
          detail: `Audio payload exceeds maximum size of ${maxAttachmentBytes} bytes`,
        });
      }
      const digest = await sha256Hex(audioBytes);
      return jsonResponse(
        {
          text: `Check this afternoon's calendar conflicts and draft a reply. [mock-stt:${sttModel ? `${sttModel}:` : ""}${audioBytes.byteLength}B:${digest.slice(0, 8)}]`,
        },
        200,
      );
    }

    // POST /usp/v1/push/subscriptions (scope: read)
    if (method === "POST" && subPath === "/push/subscriptions") {
      const auth = await registry.authenticateRequest(request, {
        requiredScope: "read",
        allowedOrigins: getAllowedOrigins(),
      });
      if (!auth.ok) {
        return auth.response();
      }
      if (!pushEnabled) {
        return problemResponse(501, "capability_unsupported", {
          detail: "Push notifications are not enabled on this backend",
        });
      }
      const bodyResult = await readBoundedJsonBody(request, 16 * 1024);
      if (!bodyResult.ok) {
        return bodyResult.response;
      }
      const parsed = PushSubscriptionRequestSchema.safeParse(bodyResult.data);
      if (!parsed.success) {
        return problemResponse(400, "invalid_request", {
          detail: parsed.error.message,
        });
      }
      const record = pushRegistry.register(auth.device.device_id, parsed.data);
      return jsonResponse({ subscription_id: record.subscription_id }, 200);
    }

    // DELETE /usp/v1/push/subscriptions/:id (scope: read)
    const pushSubMatch = /^\/push\/subscriptions\/([^/]+)$/.exec(subPath);
    if (method === "DELETE" && pushSubMatch?.[1] !== undefined) {
      const auth = await registry.authenticateRequest(request, {
        requiredScope: "read",
        allowedOrigins: getAllowedOrigins(),
      });
      if (!auth.ok) {
        return auth.response();
      }
      if (!pushEnabled) {
        return problemResponse(501, "capability_unsupported", {
          detail: "Push notifications are not enabled on this backend",
        });
      }
      const subscriptionId = decodeURIComponent(pushSubMatch[1]);
      const deleted = pushRegistry.unregister(auth.device.device_id, subscriptionId);
      if (!deleted) {
        return problemResponse(404, "not_found", {
          detail: `Push subscription "${subscriptionId}" not found`,
        });
      }
      return new Response(null, { status: 204 });
    }

    // POST /usp/v1/presence (scope: read)
    if (method === "POST" && subPath === "/presence") {
      const auth = await registry.authenticateRequest(request, {
        requiredScope: "read",
        allowedOrigins: getAllowedOrigins(),
      });
      if (!auth.ok) {
        return auth.response();
      }
      const bodyResult = await readBoundedJsonBody(request, 4 * 1024);
      if (!bodyResult.ok) {
        return bodyResult.response;
      }
      const parsed = DevicePresenceRequestSchema.safeParse(bodyResult.data);
      if (!parsed.success) {
        return problemResponse(400, "invalid_request", {
          detail: parsed.error.message,
        });
      }
      const record = presenceRegistry.update(auth.device.device_id, parsed.data);
      return jsonResponse(
        {
          state: record.state,
          session_id: record.session_id,
          expires_at: new Date(record.expires_at).toISOString(),
        },
        200,
      );
    }

    // Live Voice HTTP routes:
    // POST   /usp/v1/sessions/:id/live/calls
    // POST   /usp/v1/sessions/:id/live/calls/:call_id/context
    // DELETE /usp/v1/sessions/:id/live/calls/:call_id
    const liveCallsMatch = /^\/sessions\/([^/]+)\/live\/calls$/.exec(subPath);
    if (method === "POST" && liveCallsMatch?.[1] !== undefined) {
      const auth = await registry.authenticateRequest(request, {
        requiredScopes: ["read", "send"],
        allowedOrigins: getAllowedOrigins(),
      });
      if (!auth.ok) {
        return auth.response();
      }
      if (!liveVoiceEnabled || liveVoiceProvider === null) {
        return problemResponse(501, "capability_unsupported", {
          detail: "Live Voice is disabled on this backend",
        });
      }
      const sessionId = decodeURIComponent(liveCallsMatch[1]);
      const session = hub.getSession(sessionId);
      if (session === null) {
        return problemResponse(404, "not_found", {
          detail: `Session "${sessionId}" not found`,
        });
      }
      const bodyResult = await readBoundedJsonBody(request, 256 * 1024);
      if (!bodyResult.ok) {
        return bodyResult.response;
      }
      const parsed = CreateLiveCallRequestSchema.safeParse(bodyResult.data);
      if (!parsed.success) {
        return problemResponse(400, "invalid_request", {
          detail: parsed.error.message,
        });
      }
      const req = parsed.data;
      let selectedLiveModel: LiveVoiceModel | undefined;
      if (liveVoiceModels && liveVoiceModels.length > 0) {
        const targetModelId = req.model ?? liveVoiceDefaultModel ?? liveVoiceModels[0]?.id;
        selectedLiveModel = liveVoiceModels.find((m) => m.id === targetModelId);
        if (!selectedLiveModel) {
          return problemResponse(400, "invalid_request", {
            detail: `Unsupported Live Voice model "${String(targetModelId)}"`,
          });
        }
        const allowedTransports = selectedLiveModel.transports ?? liveVoiceTransports;
        if (!allowedTransports.includes(req.transport)) {
          return problemResponse(501, "capability_unsupported", {
            detail: `Live Voice transport "${req.transport}" is not supported for model "${selectedLiveModel.id}"`,
          });
        }
        if (
          req.voice !== undefined &&
          selectedLiveModel.voices.length > 0 &&
          !selectedLiveModel.voices.some((v) => v.id === req.voice)
        ) {
          return problemResponse(400, "invalid_request", {
            detail: `Unsupported voice "${req.voice}" for model "${selectedLiveModel.id}"`,
          });
        }
      } else if (!liveVoiceTransports.includes(req.transport)) {
        return problemResponse(501, "capability_unsupported", {
          detail: `Live Voice transport "${req.transport}" is not enabled on this backend`,
        });
      }

      const execResult = await idempotency.execute(
        {
          deviceId: auth.device.device_id,
          route: `POST /usp/v1/sessions/${sessionId}/live/calls`,
          idempotencyKey: req.idempotency_key,
        },
        req,
        async (): Promise<CreateLiveCallResponse> => {
          const callId = `call_${randomBase64Url(12)}`;
          const voice =
            req.voice ??
            selectedLiveModel?.default_voice ??
            selectedLiveModel?.voices[0]?.id ??
            liveVoiceDefaultVoice;

          // Single-call transfer if another call is currently active on this session
          let transferredMemory: LiveCallMemorySnapshot | undefined;
          const existingRecord = liveCallRegistry.getActive(sessionId);
          if (existingRecord !== null) {
            const existingEntry = activeLiveCalls.get(existingRecord.call_id);
            if (existingEntry !== undefined) {
              transferredMemory = existingEntry.controller.exportMemory();
              for (const relay of existingEntry.relays) {
                relay.close(1000, "transferred");
              }
              existingEntry.relays.clear();
              liveAudioTickets.revokeForCall(existingRecord.call_id);
              activeLiveCalls.delete(existingRecord.call_id);
              await existingEntry.controller.end("transferred");
            }
          }

          const baseInstructions =
            "You are the Live Voice front-end for the Unharness reference server.";
          const instructions = buildResumeInstructions(baseInstructions, transferredMemory);

          let providerSession: LiveProviderSession;
          let audioSink: LiveAudioSink | undefined;
          let audioStream: AsyncIterable<Uint8Array> | undefined;
          let sampleRate: number | undefined;
          let responseBody: CreateLiveCallResponse;

          if (req.transport === "webrtc") {
            if (!liveVoiceProvider.startWebRtcCall) {
              throw new Error("Configured Live Voice provider does not support webrtc");
            }
            const webrtc = await liveVoiceProvider.startWebRtcCall({
              sdpOffer: req.sdp_offer,
              instructions,
              voice,
              sessionId,
            });
            providerSession = webrtc.session;
            responseBody = {
              call_id: callId,
              transport: "webrtc",
              sdp_answer: webrtc.sdpAnswer,
            };
          } else {
            if (!liveVoiceProvider.startWebSocketCall) {
              throw new Error("Configured Live Voice provider does not support websocket");
            }
            const ws = await liveVoiceProvider.startWebSocketCall({
              instructions,
              voice,
              sessionId,
            });
            providerSession = ws.session;
            audioSink = ws.audioSink;
            audioStream = ws.audioStream;
            sampleRate = ws.sampleRate;
            const issued = await liveAudioTickets.issue({
              sessionId,
              callId,
              deviceId: auth.device.device_id,
            });
            responseBody = {
              call_id: callId,
              transport: "websocket",
              audio_path: `${USP_BASE_PATH}/sessions/${encodeURIComponent(sessionId)}/live/calls/${encodeURIComponent(callId)}/audio`,
              audio_ticket: issued.ticket,
              sample_rate: ws.sampleRate,
              encoding: ws.encoding,
              expires_at: issued.expires_at,
            };
          }

          liveCallRegistry.startOrTransfer({
            callId,
            sessionId,
            deviceId: auth.device.device_id,
            transport: req.transport,
            voice,
          });

          const controller = new LiveCallController({
            callId,
            sessionId,
            deviceId: auth.device.device_id,
            transport: req.transport,
            voice,
            providerSession,
            initialMemory: transferredMemory,
            idleTimeoutMs: null,
            maxDurationMs: null,
            disconnectTimeoutMs: null,
            meteringIntervalMs: null,
            now,
            backend: {
              delegate: async (input) => {
                const outcome = await simulator.handleSendMessage(
                  session,
                  {
                    idempotency_key: `lv_${callId}_${input.turnId}_${randomBase64Url(6)}`,
                    text: input.task,
                    mode: input.mode,
                  },
                  auth.device.device_id,
                );
                if (outcome.ok) {
                  return {
                    messageId: outcome.body.message_id,
                    disposition: outcome.body.disposition,
                  };
                }
                return {};
              },
              cancelCurrent: async () => {
                await simulator.handleStop(session);
              },
              cancelSubagent: async (subagentId) => {
                await simulator.handleStop(session, subagentId);
              },
            },
            events: {
              onStarted: (ev) => session.emitLiveStarted(ev),
              onStatus: (ev) => {
                liveCallRegistry.updateStatus(callId, ev);
                session.emitLiveStatus(ev);
              },
              onTranscript: (ev) => session.emitLiveTranscript(ev),
              onComposerPull: (ev) => session.emitLiveComposerPull(ev),
              onEnded: (ev) => {
                liveCallRegistry.end(callId);
                session.emitLiveEnded(ev);
              },
            },
            traceSink: {
              appendDelegatedTurn: (input) => {
                simulator.appendDurable(session, "message.created", {
                  message_id: `msg_lv_${randomBase64Url(8)}`,
                  role: "user",
                  origin: "user",
                  channel: LIVE_VOICE_CHANNEL,
                  parts: [{ type: "text", text: input.task }],
                });
              },
              appendCallSummary: async (input) => {
                const artifact = await simulator.createArtifact(session, {
                  artifact_id: `art_lv_${randomBase64Url(8)}`,
                  kind: "markdown",
                  title: input.title,
                  mime_type: "text/markdown",
                  body: input.markdown,
                });
                simulator.appendDurable(session, "message.created", {
                  message_id: `msg_lv_end_${randomBase64Url(8)}`,
                  role: "system",
                  origin: "user",
                  channel: LIVE_VOICE_CHANNEL,
                  parts: [{ type: "artifact", artifact_id: artifact.artifact_id }],
                });
              },
            },
          });

          activeLiveCalls.set(callId, {
            controller,
            providerSession,
            audioSink,
            audioStream,
            sampleRate,
            relays: new Set(),
          });

          controller.start();
          return responseBody;
        },
      );

      if (execResult.status === "conflict") {
        return problemResponse(409, "invalid_request", {
          title: execResult.problem.title,
          detail: execResult.problem.detail,
        });
      }
      return jsonResponse(execResult.value, 201);
    }

    const liveContextMatch = /^\/sessions\/([^/]+)\/live\/calls\/([^/]+)\/context$/.exec(subPath);
    if (
      method === "POST" &&
      liveContextMatch?.[1] !== undefined &&
      liveContextMatch[2] !== undefined
    ) {
      const auth = await registry.authenticateRequest(request, {
        requiredScopes: ["read", "send"],
        allowedOrigins: getAllowedOrigins(),
      });
      if (!auth.ok) {
        return auth.response();
      }
      if (!liveVoiceEnabled || !liveVoiceContextStaging) {
        return problemResponse(501, "capability_unsupported", {
          detail: "Live Voice context staging is disabled on this backend",
        });
      }
      const sessionId = decodeURIComponent(liveContextMatch[1]);
      const callId = decodeURIComponent(liveContextMatch[2]);
      const entry = activeLiveCalls.get(callId);
      const activeRecord = liveCallRegistry.getByCallId(callId);
      if (entry === undefined || activeRecord === null || activeRecord.session_id !== sessionId) {
        return problemResponse(404, "not_found", {
          detail: `Active Live Voice call "${callId}" not found on session "${sessionId}"`,
        });
      }
      const bodyResult = await readBoundedJsonBody(request, maxRequestBytes);
      if (!bodyResult.ok) {
        return bodyResult.response;
      }
      const parsed = StageLiveCallContextRequestSchema.safeParse(bodyResult.data);
      if (!parsed.success) {
        return problemResponse(400, "invalid_request", {
          detail: parsed.error.message,
        });
      }
      const req = parsed.data;
      if (req.attachments !== undefined) {
        for (const attachment of req.attachments) {
          const decodedSize = estimateDecodedBase64Bytes(attachment.data);
          if (decodedSize > maxAttachmentBytes) {
            return problemResponse(413, "payload_too_large", {
              detail: `Attachment "${attachment.name}" exceeds max_attachment_bytes (${maxAttachmentBytes})`,
            });
          }
        }
      }

      const execResult = await idempotency.execute(
        {
          deviceId: auth.device.device_id,
          route: `POST /usp/v1/sessions/${sessionId}/live/calls/${callId}/context`,
          idempotencyKey: req.idempotency_key,
        },
        req,
        async () => {
          if (req.empty === true && req.pull_id !== undefined) {
            entry.controller.resolveEmptyComposerPull(req.pull_id);
            return { call_id: callId, empty: true };
          }
          const staged = await entry.controller.stageContext({
            text: req.text,
            attachments: req.attachments,
            pullId: req.pull_id,
          });
          return { staged_id: staged.stagedId, call_id: callId };
        },
      );
      if (execResult.status === "conflict") {
        return problemResponse(409, "invalid_request", {
          title: execResult.problem.title,
          detail: execResult.problem.detail,
        });
      }
      return jsonResponse(execResult.value, 202);
    }

    const liveContextItemMatch =
      /^\/sessions\/([^/]+)\/live\/calls\/([^/]+)\/context\/([^/]+)$/.exec(subPath);
    if (
      method === "DELETE" &&
      liveContextItemMatch?.[1] !== undefined &&
      liveContextItemMatch[2] !== undefined &&
      liveContextItemMatch[3] !== undefined
    ) {
      const auth = await registry.authenticateRequest(request, {
        requiredScopes: ["read", "send"],
        allowedOrigins: getAllowedOrigins(),
      });
      if (!auth.ok) {
        return auth.response();
      }
      if (!liveVoiceEnabled || !liveVoiceContextStaging) {
        return problemResponse(501, "capability_unsupported", {
          detail: "Live Voice context staging is disabled on this backend",
        });
      }
      const sessionId = decodeURIComponent(liveContextItemMatch[1]);
      const callId = decodeURIComponent(liveContextItemMatch[2]);
      const stagedId = decodeURIComponent(liveContextItemMatch[3]);
      const entry = activeLiveCalls.get(callId);
      const activeRecord = liveCallRegistry.getByCallId(callId);
      if (entry === undefined || activeRecord === null || activeRecord.session_id !== sessionId) {
        return problemResponse(404, "not_found", {
          detail: `Active Live Voice call "${callId}" not found on session "${sessionId}"`,
        });
      }
      entry.controller.unstageContext(stagedId);
      return new Response(null, { status: 204 });
    }

    const liveComposerMatch = /^\/sessions\/([^/]+)\/live\/calls\/([^/]+)\/composer$/.exec(subPath);
    if (
      method === "PUT" &&
      liveComposerMatch?.[1] !== undefined &&
      liveComposerMatch[2] !== undefined
    ) {
      const auth = await registry.authenticateRequest(request, {
        requiredScopes: ["read", "send"],
        allowedOrigins: getAllowedOrigins(),
      });
      if (!auth.ok) {
        return auth.response();
      }
      if (!liveVoiceEnabled || !liveVoiceContextStaging) {
        return problemResponse(501, "capability_unsupported", {
          detail: "Live Voice context staging is disabled on this backend",
        });
      }
      const sessionId = decodeURIComponent(liveComposerMatch[1]);
      const callId = decodeURIComponent(liveComposerMatch[2]);
      const entry = activeLiveCalls.get(callId);
      const activeRecord = liveCallRegistry.getByCallId(callId);
      if (entry === undefined || activeRecord === null || activeRecord.session_id !== sessionId) {
        return problemResponse(404, "not_found", {
          detail: `Active Live Voice call "${callId}" not found on session "${sessionId}"`,
        });
      }
      const bodyResult = await readBoundedJsonBody(request, maxRequestBytes);
      if (!bodyResult.ok) {
        return bodyResult.response;
      }
      const parsed = LiveComposerPresenceSchema.safeParse(bodyResult.data);
      if (!parsed.success) {
        return problemResponse(400, "invalid_request", {
          detail: parsed.error.message,
        });
      }
      await entry.controller.updateComposerPresence(parsed.data);
      return new Response(null, { status: 204 });
    }

    const liveCallItemMatch = /^\/sessions\/([^/]+)\/live\/calls\/([^/]+)$/.exec(subPath);
    if (
      method === "DELETE" &&
      liveCallItemMatch?.[1] !== undefined &&
      liveCallItemMatch[2] !== undefined
    ) {
      const auth = await registry.authenticateRequest(request, {
        requiredScopes: ["read", "send"],
        allowedOrigins: getAllowedOrigins(),
      });
      if (!auth.ok) {
        return auth.response();
      }
      if (!liveVoiceEnabled) {
        return problemResponse(501, "capability_unsupported", {
          detail: "Live Voice is disabled on this backend",
        });
      }
      const sessionId = decodeURIComponent(liveCallItemMatch[1]);
      const callId = decodeURIComponent(liveCallItemMatch[2]);
      const session = hub.getSession(sessionId);
      if (session === null) {
        return problemResponse(404, "not_found", {
          detail: `Session "${sessionId}" not found`,
        });
      }
      const entry = activeLiveCalls.get(callId);
      if (entry !== undefined) {
        for (const relay of entry.relays) {
          relay.close(1000, "ended");
        }
        entry.relays.clear();
        liveAudioTickets.revokeForCall(callId);
        activeLiveCalls.delete(callId);
        await entry.controller.end("ended");
      }
      return new Response(null, { status: 204 });
    }

    // PUT /usp/v1/sessions/:id/messages/:message_id/feedback (scopes: read + send)
    const feedbackMatch = /^\/sessions\/([^/]+)\/messages\/([^/]+)\/feedback$/.exec(subPath);
    if (method === "PUT" && feedbackMatch?.[1] !== undefined && feedbackMatch[2] !== undefined) {
      const auth = await registry.authenticateRequest(request, {
        requiredScopes: ["read", "send"],
        allowedOrigins: getAllowedOrigins(),
      });
      if (!auth.ok) {
        return auth.response();
      }
      const bodyResult = await readBoundedJsonBody(request, 4 * 1024);
      if (!bodyResult.ok) {
        return bodyResult.response;
      }
      const parsed = MessageFeedbackRequestSchema.safeParse(bodyResult.data);
      if (!parsed.success) {
        return problemResponse(400, "invalid_request", { detail: parsed.error.message });
      }
      const sessionId = decodeURIComponent(feedbackMatch[1]);
      const messageId = decodeURIComponent(feedbackMatch[2]);
      const session = hub.getSession(sessionId);
      if (session === null) {
        return problemResponse(404, "not_found", { detail: `Session "${sessionId}" not found` });
      }
      if (!session.hasMessage(messageId) || session.isMessageDeleted(messageId)) {
        return problemResponse(404, "not_found", { detail: `Message "${messageId}" not found` });
      }
      if (session.getMessageRole(messageId) !== "assistant") {
        return problemResponse(409, "invalid_request", {
          title: "Not An Assistant Message",
          detail: `Message "${messageId}" is not an assistant message`,
        });
      }
      const { rating } = parsed.data;
      const note = rating === null ? "" : (parsed.data.note?.trim() ?? "");
      const result = simulator.appendDurable(session, "message.feedback", {
        message_id: messageId,
        rating,
        ...(note ? { note } : {}),
        updated_by: auth.device.device_id,
      });
      return jsonResponse(
        { message_id: messageId, rating, ...(note ? { note } : {}), updated_at: result.data.ts },
        200,
      );
    }

    // PUT /usp/v1/sessions/:id/messages/:message_id/resolution (scopes: read + send)
    const resolutionMatch = /^\/sessions\/([^/]+)\/messages\/([^/]+)\/resolution$/.exec(subPath);
    if (
      method === "PUT" &&
      resolutionMatch?.[1] !== undefined &&
      resolutionMatch[2] !== undefined
    ) {
      const auth = await registry.authenticateRequest(request, {
        requiredScopes: ["read", "send"],
        allowedOrigins: getAllowedOrigins(),
      });
      if (!auth.ok) {
        return auth.response();
      }
      if (options.capabilities?.message_resolution === false) {
        return problemResponse(501, "capability_unsupported", {
          detail: "message_resolution capability is disabled",
        });
      }
      const bodyResult = await readBoundedJsonBody(request, 4 * 1024);
      if (!bodyResult.ok) {
        return bodyResult.response;
      }
      const parsed = MessageResolutionRequestSchema.safeParse(bodyResult.data);
      if (!parsed.success) {
        return problemResponse(400, "invalid_request", { detail: parsed.error.message });
      }
      const sessionId = decodeURIComponent(resolutionMatch[1]);
      const messageId = decodeURIComponent(resolutionMatch[2]);
      const session = hub.getSession(sessionId);
      if (session === null) {
        return problemResponse(404, "not_found", { detail: `Session "${sessionId}" not found` });
      }
      if (!session.hasMessage(messageId) || session.isMessageDeleted(messageId)) {
        return problemResponse(404, "not_found", { detail: `Message "${messageId}" not found` });
      }
      if (session.getMessageRole(messageId) !== "assistant") {
        return problemResponse(409, "invalid_request", {
          title: "Not An Assistant Message",
          detail: `Message "${messageId}" is not an assistant message`,
        });
      }
      const { state, snooze_until } = parsed.data;
      if (state === "snoozed" && snooze_until !== undefined) {
        const untilMs = Date.parse(snooze_until);
        if (!Number.isFinite(untilMs) || untilMs <= Date.now()) {
          return problemResponse(400, "invalid_request", {
            detail: "snooze_until must be a valid ISO-8601 timestamp in the future",
          });
        }
      }
      const result = simulator.appendDurable(session, "message.resolution", {
        message_id: messageId,
        state,
        ...(state === "snoozed" && snooze_until !== undefined ? { snooze_until } : {}),
        updated_by: auth.device.device_id,
      });
      return jsonResponse(
        {
          message_id: messageId,
          state,
          ...(state === "snoozed" && snooze_until !== undefined ? { snooze_until } : {}),
          updated_at: result.data.ts,
        },
        200,
      );
    }

    // POST /usp/v1/sessions/:id/messages/:message_id/speech (scope: read)
    const speechMatch = /^\/sessions\/([^/]+)\/messages\/([^/]+)\/speech$/.exec(subPath);
    if (method === "POST" && speechMatch?.[1] !== undefined && speechMatch[2] !== undefined) {
      const auth = await registry.authenticateRequest(request, {
        requiredScope: "read",
        allowedOrigins: getAllowedOrigins(),
      });
      if (!auth.ok) {
        return auth.response();
      }
      const voiceTtsCap = options.capabilities?.voice_tts ?? DEFAULT_REFERENCE_VOICE_TTS;
      if (voiceTtsCap === false) {
        return problemResponse(501, "capability_unsupported", {
          detail: "voice_tts capability is disabled",
        });
      }
      const rawBody = await request.text();
      let requestedModel: string | undefined;
      let requestedVoice: string | undefined;
      if (rawBody.trim().length > 0) {
        if (Buffer.byteLength(rawBody, "utf8") > 4 * 1024) {
          return problemResponse(413, "payload_too_large", {
            detail: "Speech request body exceeds 4 KiB",
          });
        }
        let parsedJson: unknown;
        try {
          parsedJson = JSON.parse(rawBody);
        } catch {
          return problemResponse(400, "invalid_request", { detail: "Malformed JSON body" });
        }
        const parsed = MessageSpeechRequestSchema.safeParse(parsedJson);
        if (!parsed.success) {
          return problemResponse(400, "invalid_request", { detail: parsed.error.message });
        }
        requestedModel = parsed.data.model;
        requestedVoice = parsed.data.voice;
      }
      if (typeof voiceTtsCap === "object" && voiceTtsCap.models && voiceTtsCap.models.length > 0) {
        const targetModelId =
          requestedModel ?? voiceTtsCap.default_model ?? voiceTtsCap.models[0]?.id;
        const modelEntry = voiceTtsCap.models.find((m) => m.id === targetModelId);
        if (!modelEntry) {
          return problemResponse(400, "invalid_request", {
            detail: `Unsupported TTS model "${String(requestedModel)}"`,
          });
        }
        if (requestedVoice && !modelEntry.voices.some((v) => v.id === requestedVoice)) {
          return problemResponse(400, "invalid_request", {
            detail: `Unsupported voice "${requestedVoice}" for model "${modelEntry.id}"`,
          });
        }
      }
      const sessionId = decodeURIComponent(speechMatch[1]);
      const messageId = decodeURIComponent(speechMatch[2]);
      const session = hub.getSession(sessionId);
      if (session === null) {
        return problemResponse(404, "not_found", { detail: `Session "${sessionId}" not found` });
      }
      if (!session.hasMessage(messageId) || session.isMessageDeleted(messageId)) {
        return problemResponse(404, "not_found", { detail: `Message "${messageId}" not found` });
      }
      if (session.getMessageRole(messageId) !== "assistant") {
        return problemResponse(409, "invalid_request", {
          title: "Not An Assistant Message",
          detail: `Message "${messageId}" is not an assistant message`,
        });
      }
      const text = extractSessionMessageText(session, messageId);
      if (!text) {
        return problemResponse(409, "invalid_request", {
          title: "No Speakable Text",
          detail: `Message "${messageId}" has no speakable text`,
        });
      }
      return new Response(createSilentSpeechStream(text), {
        status: 200,
        headers: {
          "Content-Type": "audio/mpeg",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }

    // DELETE /usp/v1/sessions/:id/messages/:message_id (scopes: read + send)
    const deleteMessageMatch = /^\/sessions\/([^/]+)\/messages\/([^/]+)$/.exec(subPath);
    if (
      method === "DELETE" &&
      deleteMessageMatch?.[1] !== undefined &&
      deleteMessageMatch[2] !== undefined
    ) {
      const auth = await registry.authenticateRequest(request, {
        requiredScopes: ["read", "send"],
        allowedOrigins: getAllowedOrigins(),
      });
      if (!auth.ok) {
        return auth.response();
      }
      const sessionId = decodeURIComponent(deleteMessageMatch[1]);
      const messageId = decodeURIComponent(deleteMessageMatch[2]);
      const session = hub.getSession(sessionId);
      if (session === null) {
        return problemResponse(404, "not_found", {
          detail: `Session "${sessionId}" not found`,
        });
      }
      if (session.isMessageDeleted(messageId)) {
        return new Response(null, { status: 204 });
      }
      if (!session.hasMessage(messageId)) {
        return problemResponse(404, "not_found", {
          detail: `Message "${messageId}" not found`,
        });
      }
      if (session.isMessageActivelyQueued(messageId)) {
        return problemResponse(409, "run_active", {
          title: "Queued Message Active",
          detail: `Queued message "${messageId}" must be canceled before removing`,
        });
      }
      simulator.appendDurable(session, "message.deleted", {
        message_id: messageId,
      });
      return new Response(null, { status: 204 });
    }

    // DELETE /usp/v1/sessions/:id/questions/:question_id (scopes: read + send)
    const dismissQuestionMatch = /^\/sessions\/([^/]+)\/questions\/([^/]+)$/.exec(subPath);
    if (
      method === "DELETE" &&
      dismissQuestionMatch?.[1] !== undefined &&
      dismissQuestionMatch[2] !== undefined
    ) {
      const auth = await registry.authenticateRequest(request, {
        requiredScopes: ["read", "send"],
        allowedOrigins: getAllowedOrigins(),
      });
      if (!auth.ok) {
        return auth.response();
      }
      if ((options.capabilities?.dismiss_question ?? true) !== true) {
        return problemResponse(501, "capability_unsupported", {
          title: "Capability Unsupported",
          detail: "Dismissing questions is not enabled on this backend",
        });
      }
      const sessionId = decodeURIComponent(dismissQuestionMatch[1]);
      const questionId = decodeURIComponent(dismissQuestionMatch[2]);
      const session = hub.getSession(sessionId);
      if (session === null) {
        return problemResponse(404, "not_found", {
          detail: `Session "${sessionId}" not found`,
        });
      }
      if (session.getCapabilities()?.dismiss_question === false) {
        return problemResponse(501, "capability_unsupported", {
          title: "Capability Unsupported",
          detail: `Session "${sessionId}" does not support dismissing questions`,
        });
      }
      const result = simulator.dismissQuestion(session, questionId, auth.device.device_id);
      if (!result.ok) {
        return jsonResponse(result.problem, result.status, {
          "content-type": "application/problem+json; charset=utf-8",
        });
      }
      return new Response(null, { status: 204 });
    }

    // GET /usp/v1/sessions/:id/runs/:run_id/trace (capability: run_traces, scope: read)
    const runTraceMatch = /^\/sessions\/([^/]+)\/runs\/([^/]+)\/trace$/.exec(subPath);
    if (method === "GET" && runTraceMatch?.[1] !== undefined && runTraceMatch[2] !== undefined) {
      const auth = await registry.authenticateRequest(request, {
        requiredScope: "read",
        allowedOrigins: getAllowedOrigins(),
      });
      if (!auth.ok) {
        return auth.response();
      }
      if (!runTracesCap) {
        return problemResponse(501, "capability_unsupported", {
          title: "Capability Unsupported",
          detail: "Run traces are not enabled on this backend",
        });
      }
      const sessionId = decodeURIComponent(runTraceMatch[1]);
      const runId = decodeURIComponent(runTraceMatch[2]);
      const session = hub.getSession(sessionId);
      if (session === null) {
        return problemResponse(404, "not_found", {
          detail: `Session "${sessionId}" not found`,
        });
      }
      if (session.getCapabilities()?.run_traces === false) {
        return problemResponse(501, "capability_unsupported", {
          title: "Capability Unsupported",
          detail: `Session "${sessionId}" does not support run traces`,
        });
      }
      const trace = store.getRunTrace(sessionId, runId);
      if (trace === null) {
        return problemResponse(404, "not_found", {
          detail: `Run trace "${runId}" not found in session "${sessionId}"`,
        });
      }
      return jsonResponse(trace, 200);
    }

    // PUT /usp/v1/sessions/:id/options/:option_id (send scope)
    const setOptionMatch = /^\/sessions\/([^/]+)\/options\/([^/]+)$/.exec(subPath);
    if (method === "PUT" && setOptionMatch?.[1] !== undefined && setOptionMatch[2] !== undefined) {
      const auth = await registry.authenticateRequest(request, {
        requiredScope: "send",
        allowedOrigins: getAllowedOrigins(),
      });
      if (!auth.ok) {
        return auth.response();
      }
      if (!sessionOptionsCap) {
        return problemResponse(501, "capability_unsupported", {
          title: "Capability Unsupported",
          detail: "Session options are not enabled on this backend",
        });
      }
      const sessionId = decodeURIComponent(setOptionMatch[1]);
      const optionId = decodeURIComponent(setOptionMatch[2]);
      const session = hub.getSession(sessionId);
      if (session === null) {
        return problemResponse(404, "not_found", {
          detail: `Session "${sessionId}" not found`,
        });
      }
      if (session.getCapabilities()?.session_options === false) {
        return problemResponse(501, "capability_unsupported", {
          title: "Capability Unsupported",
          detail: `Session "${sessionId}" does not support session options`,
        });
      }
      const body = await readBoundedJsonBody(request, 16 * 1024);
      if (!body.ok) {
        return body.response;
      }
      const parsed = SetSessionOptionRequestSchema.safeParse(body.data);
      if (!parsed.success) {
        return problemResponse(400, "invalid_request", {
          title: "Invalid Option Request",
          detail: parsed.error.issues[0]?.message ?? "Request body failed schema validation",
        });
      }
      const currentOptions = session.getSessionOptions() ?? [];
      const updated = applySessionOptionUpdate(
        currentOptions,
        optionId,
        parsed.data.value,
        session.getActiveRuns().length > 0,
      );
      if (!updated.ok) {
        return problemResponse(updated.status, updated.code, {
          title: updated.title,
          detail: updated.detail,
        });
      }
      const nextOptions = session.setSessionOptions(updated.options, { changed_by: "user" });
      store.updateSessionOptions(session.id, updated.values);
      return jsonResponse({ options: nextOptions }, 200);
    }

    // Session-scoped routes: /sessions/:id/{events,history,search,messages,read,stop,retry,archive,restore,options}
    const sessionMatch =
      /^\/sessions\/([^/]+)\/(events|history|search|messages|read|stop|retry|archive|restore|options)$/.exec(
        subPath,
      );
    if (sessionMatch?.[1] !== undefined && sessionMatch[2] !== undefined) {
      const sessionId = decodeURIComponent(sessionMatch[1]);
      const action = sessionMatch[2];

      if (method === "GET" && action === "options") {
        const auth = await registry.authenticateRequest(request, {
          requiredScope: "read",
          allowedOrigins: getAllowedOrigins(),
        });
        if (!auth.ok) {
          return auth.response();
        }
        if (!sessionOptionsCap) {
          return problemResponse(501, "capability_unsupported", {
            title: "Capability Unsupported",
            detail: "Session options are not enabled on this backend",
          });
        }
        const session = hub.getSession(sessionId);
        if (session === null) {
          return problemResponse(404, "not_found", {
            detail: `Session "${sessionId}" not found`,
          });
        }
        if (session.getCapabilities()?.session_options === false) {
          return problemResponse(501, "capability_unsupported", {
            title: "Capability Unsupported",
            detail: `Session "${sessionId}" does not support session options`,
          });
        }
        return jsonResponse({ options: session.getSessionOptions() ?? [] }, 200);
      }

      if (method === "POST" && action === "archive") {
        const auth = await registry.authenticateRequest(request, {
          requiredScope: "send",
          allowedOrigins: getAllowedOrigins(),
        });
        if (!auth.ok) {
          return auth.response();
        }
        if (!archiveSessionCap) {
          return problemResponse(501, "capability_unsupported", {
            title: "Capability Unsupported",
            detail: "Session archiving is not enabled on this backend",
          });
        }
        const session = hub.getSession(sessionId);
        if (session === null) {
          return problemResponse(404, "not_found", {
            detail: `Session "${sessionId}" not found`,
          });
        }
        if (session.getCapabilities()?.archive_session === false) {
          return problemResponse(501, "capability_unsupported", {
            title: "Capability Unsupported",
            detail: `Session "${sessionId}" does not support archiving`,
          });
        }
        if (session.isDurableSession()) {
          return problemResponse(409, "invalid_request", {
            title: "Cannot Archive Durable Session",
            detail: "Durable sessions cannot be archived",
          });
        }
        if (session.isArchived()) {
          return jsonResponse({ session: session.getSummary() }, 200);
        }
        await simulator.archiveSession(session);
        const summary = session.updateMetadata({
          archived: true,
          archivedAt: new Date(now()).toISOString(),
        });
        store.saveSession({
          id: summary.id,
          title: summary.title,
          status: summary.status,
          is_default: summary.default === true,
          is_durable: summary.durable === true,
          archived: summary.archived === true,
          archived_at: summary.archived_at ?? null,
          agent: summary.agent,
          context: summary.context,
          capabilities: summary.capabilities,
          commands: summary.commands,
          epoch: summary.epoch,
          last_seq: summary.last_seq,
          read_seq: summary.read_seq,
          updated_at: summary.updated_at,
        });
        return jsonResponse({ session: summary }, 200);
      }

      if (method === "POST" && action === "restore") {
        const auth = await registry.authenticateRequest(request, {
          requiredScope: "send",
          allowedOrigins: getAllowedOrigins(),
        });
        if (!auth.ok) {
          return auth.response();
        }
        if (!archiveSessionCap) {
          return problemResponse(501, "capability_unsupported", {
            title: "Capability Unsupported",
            detail: "Session archiving is not enabled on this backend",
          });
        }
        const session = hub.getSession(sessionId);
        if (session === null) {
          return problemResponse(404, "not_found", {
            detail: `Session "${sessionId}" not found`,
          });
        }
        if (session.getCapabilities()?.archive_session === false) {
          return problemResponse(501, "capability_unsupported", {
            title: "Capability Unsupported",
            detail: `Session "${sessionId}" does not support restoring`,
          });
        }
        if (!session.isArchived()) {
          return jsonResponse({ session: session.getSummary() }, 200);
        }
        const summary = session.updateMetadata({
          archived: false,
          archivedAt: null,
        });
        store.saveSession({
          id: summary.id,
          title: summary.title,
          status: summary.status,
          is_default: summary.default === true,
          is_durable: summary.durable === true,
          archived: summary.archived === true,
          archived_at: summary.archived_at ?? null,
          agent: summary.agent,
          context: summary.context,
          capabilities: summary.capabilities,
          commands: summary.commands,
          epoch: summary.epoch,
          last_seq: summary.last_seq,
          read_seq: summary.read_seq,
          updated_at: summary.updated_at,
        });
        return jsonResponse({ session: summary }, 200);
      }

      if (method === "GET" && action === "events") {
        const auth = await registry.authenticateRequest(request, {
          requiredScope: "read",
          allowedOrigins: getAllowedOrigins(),
        });
        if (!auth.ok) {
          return auth.response();
        }
        await hub.approvals.expirePendingApprovals();
        const streamResponse = hub.openSessionStream(sessionId, request, {
          keepaliveIntervalMs: options.keepaliveIntervalMs,
          deviceId: auth.device.device_id,
        });
        if (streamResponse === null) {
          return problemResponse(404, "not_found", {
            detail: `Session "${sessionId}" not found`,
          });
        }
        return streamResponse;
      }

      if (method === "GET" && action === "history") {
        const auth = await registry.authenticateRequest(request, {
          requiredScope: "read",
          allowedOrigins: getAllowedOrigins(),
        });
        if (!auth.ok) {
          return auth.response();
        }
        const session = hub.getSession(sessionId);
        if (session === null) {
          return problemResponse(404, "not_found", {
            detail: `Session "${sessionId}" not found`,
          });
        }
        const rawQuery: Record<string, unknown> = {};
        const beforeSeqParam = url.searchParams.get("before_seq");
        const limitParam = url.searchParams.get("limit");
        if (beforeSeqParam !== null) {
          rawQuery.before_seq = Number(beforeSeqParam);
        }
        if (limitParam !== null) {
          rawQuery.limit = Number(limitParam);
        }
        const parsedQuery = HistoryQuerySchema.safeParse(rawQuery);
        if (!parsedQuery.success) {
          return problemResponse(400, "invalid_request", {
            detail: parsedQuery.error.message,
          });
        }
        return jsonResponse(session.getHistory(parsedQuery.data), 200);
      }

      if (method === "POST" && action === "search") {
        const auth = await registry.authenticateRequest(request, {
          requiredScope: "read",
          allowedOrigins: getAllowedOrigins(),
        });
        if (!auth.ok) {
          return auth.response();
        }
        if (!searchEnabled) {
          return problemResponse(501, "capability_unsupported", {
            detail: "History search is not enabled on this backend",
          });
        }
        const session = hub.getSession(sessionId);
        if (session === null) {
          return problemResponse(404, "not_found", {
            detail: `Session "${sessionId}" not found`,
          });
        }
        const bodyResult = await readBoundedJsonBody(request, 64 * 1024);
        if (!bodyResult.ok) {
          return bodyResult.response;
        }
        const parsed = SearchRequestSchema.safeParse(bodyResult.data);
        if (!parsed.success || parsed.data.query.trim().length === 0) {
          return problemResponse(400, "invalid_request", {
            detail: parsed.success ? "Search query must not be blank" : parsed.error.message,
          });
        }
        try {
          const response = store.searchHistory({
            query: parsed.data.query.trim(),
            sessionId,
            limit: parsed.data.limit,
            cursor: parsed.data.cursor,
          });
          return jsonResponse(response, 200);
        } catch (err) {
          if (err instanceof InvalidSearchCursorError) {
            return problemResponse(400, "invalid_request", { detail: err.message });
          }
          throw err;
        }
      }

      if (method === "POST" && action === "messages") {
        const auth = await registry.authenticateRequest(request, {
          requiredScope: "send",
          allowedOrigins: getAllowedOrigins(),
        });
        if (!auth.ok) {
          return auth.response();
        }
        const session = hub.getSession(sessionId);
        if (session === null) {
          return problemResponse(404, "not_found", {
            detail: `Session "${sessionId}" not found`,
          });
        }
        if (session.isArchived()) {
          return problemResponse(409, "invalid_request", {
            title: "Session Archived",
            detail: `Session "${sessionId}" is archived; restore it before sending messages`,
          });
        }
        const bodyResult = await readBoundedJsonBody(request, maxRequestBytes);
        if (!bodyResult.ok) {
          return bodyResult.response;
        }
        const parsed = SendMessageRequestSchema.safeParse(bodyResult.data);
        if (!parsed.success) {
          return problemResponse(400, "invalid_request", {
            detail: parsed.error.message,
          });
        }
        const req = parsed.data;
        if (req.attachments !== undefined) {
          for (const attachment of req.attachments) {
            const decodedSize = estimateDecodedBase64Bytes(attachment.data);
            if (decodedSize > maxAttachmentBytes) {
              return problemResponse(413, "payload_too_large", {
                detail: `Attachment "${attachment.name}" exceeds max_attachment_bytes (${maxAttachmentBytes})`,
              });
            }
            if (!isAcceptedAttachmentType(attachment.mime_type, acceptedAttachmentTypes)) {
              return problemResponse(415, "unsupported_media_type", {
                detail: `Attachment "${attachment.name}" (${attachment.mime_type}) is not an accepted attachment type`,
              });
            }
          }
        }

        const execResult = await idempotency.execute(
          {
            deviceId: auth.device.device_id,
            route: `POST /usp/v1/sessions/${sessionId}/messages`,
            idempotencyKey: req.idempotency_key,
          },
          req,
          () => simulator.handleSendMessage(session, req, auth.device.device_id),
        );
        if (execResult.status === "conflict") {
          return problemResponse(409, "invalid_request", {
            title: execResult.problem.title,
            detail: execResult.problem.detail,
          });
        }
        const outcome = execResult.value;
        if (!outcome.ok) {
          return problemResponse(outcome.status, outcome.problem.code, {
            title: outcome.problem.title,
            detail: outcome.problem.detail,
          });
        }
        return jsonResponse(outcome.body, outcome.status);
      }

      if (method === "POST" && action === "read") {
        const auth = await registry.authenticateRequest(request, {
          requiredScope: "read",
          allowedOrigins: getAllowedOrigins(),
        });
        if (!auth.ok) {
          return auth.response();
        }
        const session = hub.getSession(sessionId);
        if (session === null) {
          return problemResponse(404, "not_found", {
            detail: `Session "${sessionId}" not found`,
          });
        }
        const bodyResult = await readBoundedJsonBody(request, 16 * 1024);
        if (!bodyResult.ok) {
          return bodyResult.response;
        }
        const parsed = ReadCursorRequestSchema.safeParse(bodyResult.data);
        if (!parsed.success) {
          return problemResponse(400, "invalid_request", {
            detail: parsed.error.message,
          });
        }
        const readSeq = session.advanceReadCursor(parsed.data.seq);
        store.updateSessionReadSeq(session.id, readSeq);
        return jsonResponse({ read_seq: readSeq }, 200);
      }

      if (method === "POST" && action === "stop") {
        const auth = await registry.authenticateRequest(request, {
          requiredScope: "send",
          allowedOrigins: getAllowedOrigins(),
        });
        if (!auth.ok) {
          return auth.response();
        }
        const session = hub.getSession(sessionId);
        if (session === null) {
          return problemResponse(404, "not_found", {
            detail: `Session "${sessionId}" not found`,
          });
        }
        const bodyResult = await readBoundedJsonBody(request, 16 * 1024);
        if (!bodyResult.ok) {
          return bodyResult.response;
        }
        const parsed = StopRequestSchema.safeParse(bodyResult.data);
        if (!parsed.success) {
          return problemResponse(400, "invalid_request", {
            detail: parsed.error.message,
          });
        }
        const req = parsed.data;
        const execResult = await idempotency.execute(
          {
            deviceId: auth.device.device_id,
            route: `POST /usp/v1/sessions/${sessionId}/stop`,
            idempotencyKey: req.idempotency_key,
          },
          req,
          () => simulator.handleStop(session, req.target_id),
        );
        if (execResult.status === "conflict") {
          return problemResponse(409, "invalid_request", {
            title: execResult.problem.title,
            detail: execResult.problem.detail,
          });
        }
        return jsonResponse(execResult.value, 200);
      }

      if (method === "POST" && action === "retry") {
        const auth = await registry.authenticateRequest(request, {
          requiredScope: "send",
          allowedOrigins: getAllowedOrigins(),
        });
        if (!auth.ok) {
          return auth.response();
        }
        const session = hub.getSession(sessionId);
        if (session === null) {
          return problemResponse(404, "not_found", {
            detail: `Session "${sessionId}" not found`,
          });
        }
        const bodyResult = await readBoundedJsonBody(request, 16 * 1024);
        if (!bodyResult.ok) {
          return bodyResult.response;
        }
        const parsed = RetryWaitRequestSchema.safeParse(bodyResult.data);
        if (!parsed.success) {
          return problemResponse(400, "invalid_request", {
            detail: parsed.error.message,
          });
        }
        const req = parsed.data;
        const execResult = await idempotency.execute(
          {
            deviceId: auth.device.device_id,
            route: `POST /usp/v1/sessions/${sessionId}/retry`,
            idempotencyKey: req.idempotency_key,
          },
          req,
          () => simulator.handleRetryWait(session, req.run_id),
        );
        if (execResult.status === "conflict") {
          return problemResponse(409, "invalid_request", {
            title: execResult.problem.title,
            detail: execResult.problem.detail,
          });
        }
        return jsonResponse(execResult.value, 200);
      }
    }

    return problemResponse(404, "not_found", {
      detail: `Unknown USP endpoint: ${method} ${pathname}`,
    });
  };

  interface LiveAudioWsData {
    sessionId: string;
    callId: string;
    relay?: LiveAudioRelay;
  }

  const server = Bun.serve<LiveAudioWsData>({
    hostname,
    port,
    async fetch(request, srv) {
      const url = new URL(request.url);
      if (
        request.method === "GET" &&
        url.pathname.startsWith(USP_BASE_PATH) &&
        request.headers.get("upgrade")?.toLowerCase() === "websocket"
      ) {
        const subPath = url.pathname.slice(USP_BASE_PATH.length) || "/";
        const wsMatch = /^\/sessions\/([^/]+)\/live\/calls\/([^/]+)\/audio$/.exec(subPath);
        if (wsMatch?.[1] !== undefined && wsMatch[2] !== undefined) {
          if (!liveVoiceEnabled || !liveVoiceTransports.includes("websocket")) {
            return problemResponse(501, "capability_unsupported", {
              detail: "Live Voice WebSocket audio is disabled on this backend",
            });
          }
          const originCheck = validateWebSocketOrigin(request, getAllowedOrigins());
          if (!originCheck.ok) {
            return problemResponse(403, "forbidden", {
              title: originCheck.problem.title,
              detail: originCheck.problem.detail,
            });
          }
          const sessionId = decodeURIComponent(wsMatch[1]);
          const callId = decodeURIComponent(wsMatch[2]);
          const entry = activeLiveCalls.get(callId);
          const record = liveCallRegistry.getByCallId(callId);
          if (
            entry === undefined ||
            record === null ||
            record.session_id !== sessionId ||
            entry.audioSink === undefined ||
            entry.audioStream === undefined
          ) {
            return problemResponse(404, "not_found", {
              detail: `Active WebSocket Live Voice call "${callId}" not found`,
            });
          }
          const upgraded = srv.upgrade(request, {
            data: { sessionId, callId },
          });
          if (upgraded) {
            return undefined;
          }
          return problemResponse(400, "invalid_request", {
            detail: "WebSocket upgrade failed",
          });
        }
      }

      const response = await handleRequest(request);
      return applyCorsHeaders(request, response);
    },
    websocket: {
      open(ws) {
        const entry = activeLiveCalls.get(ws.data.callId);
        if (
          entry === undefined ||
          entry.audioSink === undefined ||
          entry.audioStream === undefined
        ) {
          ws.close(4401, "call_not_found");
          return;
        }
        const sampleRate = entry.sampleRate ?? 24_000;
        const relay = new LiveAudioRelayClass({
          socket: {
            sendText: (text) => {
              ws.sendText(text);
            },
            sendBinary: (bytes) => {
              ws.sendBinary(bytes);
            },
            close: (code, reason) => {
              ws.close(code, reason);
            },
          },
          ticketManager: liveAudioTickets,
          sessionId: ws.data.sessionId,
          callId: ws.data.callId,
          clientSampleRate: sampleRate,
          providerSampleRate: sampleRate,
          providerSession: entry.providerSession,
          audioSink: entry.audioSink,
          audioStream: entry.audioStream,
          authTimeoutMs: liveVoiceAuthTimeoutMs,
          onMuteChange: (muted) => {
            void entry.controller.setMuted(muted);
          },
          onClose: () => {
            entry.relays.delete(relay);
          },
        });
        ws.data.relay = relay;
        entry.relays.add(relay);
        relay.start();
      },
      message(ws, message) {
        const relay = ws.data.relay;
        if (relay === undefined) {
          return;
        }
        if (typeof message === "string") {
          void relay.handleMessage(message);
        } else {
          void relay.handleMessage(new Uint8Array(message));
        }
      },
      close(ws, code, reason) {
        ws.data.relay?.handleSocketClosed(code, reason);
      },
    },
  });

  const boundHost = server.hostname ?? hostname;
  const boundPort = server.port ?? port;
  const serverUrl = `http://${boundHost}:${boundPort}`;
  allowedOriginsSet.add(serverUrl);
  if (boundHost === "127.0.0.1") {
    allowedOriginsSet.add(`http://localhost:${boundPort}`);
  }

  if (pushEnabled && vapidPublicKey !== null) {
    const transport: PushTransport =
      pushOpts?.transport ??
      (async (input) => {
        sentPushes.push(input);
        return { ok: true, status: 201 };
      });
    pushDispatcher = new PushDispatcher({
      registry: pushRegistry,
      presence: presenceRegistry,
      transport,
      backendId,
      displayName,
      homeOrigin: pushOpts?.homeOrigin ?? serverUrl,
      vapidPublicKey,
      vapidSubject,
      sealedPreviews: sealedPreviewsEnabled,
    });
  }

  let stopped = false;

  return {
    server,
    hostname: boundHost,
    port: boundPort,
    url: serverUrl,
    dbPath,
    webDistDir,
    scenario: options.scenario,
    store,
    registry,
    pushRegistry,
    presenceRegistry,
    pushDispatcher,
    sentPushes,
    hub,
    simulator,
    liveCallRegistry,
    liveAudioTickets,
    liveVoiceProvider,
    startSeededWork,
    async mintPairingCode(mintOptions = {}): Promise<MintedPairingLink> {
      const minted = await store.mintPairingCode(mintOptions);
      const baseUrl = mintOptions.baseUrl ?? serverUrl;
      return {
        ...minted,
        url: formatPairingUrl(baseUrl, minted.code),
      };
    },
    stop(): void {
      if (stopped) {
        return;
      }
      stopped = true;
      for (const entry of activeLiveCalls.values()) {
        for (const relay of entry.relays) {
          relay.close(1000, "shutdown");
        }
        entry.relays.clear();
        void entry.controller.end("disconnected", "server_shutdown");
      }
      activeLiveCalls.clear();
      pushDispatcher?.shutdown();
      simulator.shutdown();
      hub.closeAllStreams();
      void server.stop(true);
      store.close();
    },
  };
}
