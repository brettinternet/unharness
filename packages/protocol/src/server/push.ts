import { canonicalJson } from "../action-hash";
import {
  type DeclarativePushMessage,
  DeclarativePushMessageSchema,
  type DevicePresenceRequest,
  type DevicePresenceState,
  type PushDoorbell,
  type PushDoorbellKind,
  PushDoorbellSchema,
  type PushSubscriptionKeys,
  type PushSubscriptionRequest,
  type PushUrgency,
  type SealedPreview,
  type SealedPreviewPlaintext,
  SealedPreviewPlaintextSchema,
} from "../schemas/push";
import { base64UrlToBytes, bytesToBase64Url, randomBase64Url, randomBytes } from "./crypto";

export const SEALED_PREVIEW_KEY_BYTES = 32;
export const SEALED_PREVIEW_NONCE_BYTES = 12;
export const MAX_SEALED_PREVIEW_PLAINTEXT_BYTES = 1024;
export const DEFAULT_PUSH_TTL_SECONDS = 300;
export const DEFAULT_DEVICE_PRESENCE_TTL_MS = 60_000;
export const DEFAULT_MESSAGE_PUSH_GRACE_MS = 2_500;

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

function toArrayBufferBytes(input: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(input.byteLength);
  copy.set(input);
  return copy;
}

async function resolveAesGcmKey(
  key: Uint8Array | string | CryptoKey,
  usage: "encrypt" | "decrypt",
): Promise<CryptoKey> {
  if (typeof key !== "string" && !(key instanceof Uint8Array)) {
    return key;
  }
  const rawBytes = typeof key === "string" ? base64UrlToBytes(key) : key;
  if (rawBytes.byteLength !== SEALED_PREVIEW_KEY_BYTES) {
    throw new RangeError(
      `Sealed preview key must be ${SEALED_PREVIEW_KEY_BYTES} bytes, got ${rawBytes.byteLength}`,
    );
  }
  return crypto.subtle.importKey("raw", toArrayBufferBytes(rawBytes), { name: "AES-GCM" }, false, [
    usage,
  ]);
}

/**
 * Compute RFC 8785 JCS UTF-8 associated data for a push doorbell (without `sealed`).
 * Binds sealed preview ciphertext to the exact doorbell metadata so it cannot be spliced.
 */
export function buildDoorbellAad(doorbell: PushDoorbell): Uint8Array {
  const { sealed: _sealed, ...withoutSealed } = doorbell;
  return utf8Encoder.encode(canonicalJson(withoutSealed));
}

function truncateUtf8String(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  if (utf8Encoder.encode(text).byteLength <= maxBytes) {
    return text;
  }
  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (utf8Encoder.encode(text.slice(0, mid)).byteLength <= maxBytes) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  return text.slice(0, low);
}

/**
 * Strip common Markdown formatting characters for plain-text OS push notification previews.
 * Conservative by design: unwraps unambiguous Markdown constructs while leaving technical
 * identifiers (e.g. `snake_case`, `__init__`), math (`2 * 3`), and punctuation intact.
 */
export function stripMarkdownForPreview(text: string): string {
  const cleaned = text
    // Remove fenced code block delimiter lines (```lang / ~~~) while keeping inner lines.
    .replace(/^[ \t]*(?:`{3,}|~{3,})[^\n]*(?:\n|$)/gm, "")
    // Remove horizontal rule lines (---, ***, ___).
    .replace(/^[ \t]*(?:[-*_][ \t]*){3,}(?:\n|$)/gm, "")
    // Strip ATX heading prefixes (# Heading) and optional closing hashes.
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+([^\n]*?)[ \t]*#*[ \t]*$/gm, "$1")
    // Strip blockquote prefixes (> text, including nested > > text).
    .replace(/^[ \t]{0,3}(?:>[ \t]?)+/gm, "")
    // Images ![alt](url) -> alt, links [label](url) -> label.
    .replace(/!\[([^\]\n]*)\]\([^)\n]+\)/g, "$1")
    .replace(/\[([^\]\n]+)\]\([^)\n]+\)/g, "$1")
    // Inline code (``code`` and `code`) -> inner text.
    .replace(/``([^\n]+?)``/g, (_match, inner: string) => inner.trim())
    .replace(/`([^`\n]+)`/g, "$1")
    // Bold (**text**) -> inner text (supports nested single-* italic inside).
    .replace(/\*\*(?=\S)((?:[^*\n]|\*(?!\*))+?)(?<=\S)\*\*/g, "$1")
    // Strikethrough (~~text~~) -> inner text.
    .replace(/~~(?=\S)([^~\n]+?)(?<=\S)~~/g, "$1")
    // Italic (*text* and _text_) bounded away from word characters and spaces.
    .replace(/(?<!\w)\*(?=\S)([^*\n]+?)(?<=\S)\*(?!\w)/g, "$1")
    .replace(/(?<!\w)_(?=\S)([^_\n]+?)(?<=\S)_(?!\w)/g, "$1")
    // Collapse excess blank lines created by removed fences/rules.
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return cleaned.length > 0 ? cleaned : text.trim();
}

/**
 * Bound a sealed preview `{ title, body }` so its UTF-8 JSON encoding fits within 1 KiB.
 */
export function truncateSealedPreviewPlaintext(
  plaintext: SealedPreviewPlaintext,
  maxBytes = MAX_SEALED_PREVIEW_PLAINTEXT_BYTES,
): SealedPreviewPlaintext {
  const rawJson = JSON.stringify({ title: plaintext.title, body: plaintext.body });
  if (utf8Encoder.encode(rawJson).byteLength <= maxBytes) {
    return { title: plaintext.title, body: plaintext.body };
  }

  // Reserve space for JSON framing (`{"title":"","body":""}` = 22 bytes) + escaping overhead.
  const titleBudget = Math.min(200, Math.floor(maxBytes / 4));
  let title = truncateUtf8String(plaintext.title, titleBudget);
  let body = plaintext.body;

  // Iteratively shrink body (then title if needed) until JSON UTF-8 byte length <= maxBytes.
  let encodedLen = utf8Encoder.encode(JSON.stringify({ title, body })).byteLength;
  while (encodedLen > maxBytes && body.length > 0) {
    const excess = encodedLen - maxBytes;
    const nextLen = Math.max(0, body.length - Math.max(1, Math.ceil(excess / 2)));
    body = nextLen > 1 ? `${body.slice(0, nextLen - 1)}…` : body.slice(0, nextLen);
    encodedLen = utf8Encoder.encode(JSON.stringify({ title, body })).byteLength;
  }
  while (encodedLen > maxBytes && title.length > 0) {
    const excess = encodedLen - maxBytes;
    const nextLen = Math.max(0, title.length - Math.max(1, Math.ceil(excess / 2)));
    title = title.slice(0, nextLen);
    encodedLen = utf8Encoder.encode(JSON.stringify({ title, body })).byteLength;
  }
  return { title, body };
}

/**
 * Seal a notification preview `{ title, body }` (<= 1 KiB UTF-8 JSON) with AES-256-GCM
 * under a 32-byte per-device key, a fresh 12-byte random nonce, and `JCS(doorbell without sealed)`
 * as associated data (`docs/protocol.md` §9).
 */
export async function sealPreview(
  key: Uint8Array | string | CryptoKey,
  doorbell: PushDoorbell,
  plaintext: SealedPreviewPlaintext,
  options: { nonce?: Uint8Array } = {},
): Promise<SealedPreview> {
  const normalizedPlaintext = SealedPreviewPlaintextSchema.parse({
    title: plaintext.title,
    body: plaintext.body,
  });
  const encodedPlaintext = utf8Encoder.encode(
    JSON.stringify({
      title: normalizedPlaintext.title,
      body: normalizedPlaintext.body,
    }),
  );
  if (encodedPlaintext.byteLength > MAX_SEALED_PREVIEW_PLAINTEXT_BYTES) {
    throw new RangeError(
      `Sealed preview plaintext exceeds ${MAX_SEALED_PREVIEW_PLAINTEXT_BYTES} bytes (got ${encodedPlaintext.byteLength})`,
    );
  }

  const nonce = options.nonce ?? randomBytes(SEALED_PREVIEW_NONCE_BYTES);
  if (nonce.byteLength !== SEALED_PREVIEW_NONCE_BYTES) {
    throw new RangeError(
      `Sealed preview nonce must be ${SEALED_PREVIEW_NONCE_BYTES} bytes, got ${nonce.byteLength}`,
    );
  }

  const cryptoKey = await resolveAesGcmKey(key, "encrypt");
  const aad = buildDoorbellAad(doorbell);
  const encrypted = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv: toArrayBufferBytes(nonce),
      additionalData: toArrayBufferBytes(aad),
    },
    cryptoKey,
    toArrayBufferBytes(encodedPlaintext),
  );

  return {
    nonce: bytesToBase64Url(nonce),
    ciphertext: bytesToBase64Url(new Uint8Array(encrypted)),
  };
}

/**
 * Open and authenticate a sealed preview from a push doorbell.
 * Fails closed (returns `null`) on missing `sealed`, wrong key, tampered ciphertext,
 * AAD/doorbell mismatch, or invalid JSON payload.
 */
export async function openPreview(
  key: Uint8Array | string | CryptoKey,
  doorbell: PushDoorbell,
): Promise<SealedPreviewPlaintext | null> {
  if (doorbell.sealed === undefined) {
    return null;
  }

  try {
    const nonce = base64UrlToBytes(doorbell.sealed.nonce);
    const ciphertext = base64UrlToBytes(doorbell.sealed.ciphertext);
    if (nonce.byteLength !== SEALED_PREVIEW_NONCE_BYTES || ciphertext.byteLength < 16) {
      return null;
    }

    const cryptoKey = await resolveAesGcmKey(key, "decrypt");
    const aad = buildDoorbellAad(doorbell);
    const decrypted = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: toArrayBufferBytes(nonce),
        additionalData: toArrayBufferBytes(aad),
      },
      cryptoKey,
      toArrayBufferBytes(ciphertext),
    );

    const decoded = utf8Decoder.decode(new Uint8Array(decrypted));
    const parsedJson = JSON.parse(decoded) as unknown;
    const parsed = SealedPreviewPlaintextSchema.safeParse(parsedJson);
    return parsed.success ? { title: parsed.data.title, body: parsed.data.body } : null;
  } catch {
    return null;
  }
}

/**
 * Validate VAPID `sub` claim: must be a real `https://` origin or `mailto:` address,
 * and never a synthetic `.test` domain (rejected by Apple APNs).
 */
export function validateVapidSubject(subject: string): string {
  const trimmed = subject.trim();
  if (trimmed.length === 0) {
    throw new TypeError("VAPID subject must be a non-empty https:// origin or mailto: address");
  }

  if (trimmed.startsWith("mailto:")) {
    const address = trimmed.slice("mailto:".length);
    const atIndex = address.lastIndexOf("@");
    const domain = atIndex > 0 ? address.slice(atIndex + 1).toLowerCase() : "";
    if (!domain?.includes(".") || domain === "test" || domain.endsWith(".test")) {
      throw new TypeError(
        `VAPID subject "${subject}" must use a real domain (APNs rejects synthetic .test domains)`,
      );
    }
    return trimmed;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new TypeError(
      `VAPID subject "${subject}" must be a valid https:// origin or mailto: address`,
    );
  }

  if (parsed.protocol !== "https:") {
    throw new TypeError(`VAPID subject "${subject}" must use https:// (got ${parsed.protocol})`);
  }
  const hostname = parsed.hostname.toLowerCase();
  if (hostname === "test" || hostname.endsWith(".test") || hostname === "localhost") {
    throw new TypeError(
      `VAPID subject "${subject}" must use a real public/tailnet domain (APNs rejects synthetic .test domains)`,
    );
  }
  return parsed.origin;
}

/** Fixed content-free generic notification prompt by doorbell kind (`docs/protocol.md` §9). */
export function formatGenericNotification(
  kind: PushDoorbellKind,
  displayName: string,
): { title: string; body: string } {
  const label = displayName.trim() || "Unharness";
  switch (kind) {
    case "approval":
      return { title: `Approval waiting · ${label}`, body: "Open to review" };
    case "question":
      return { title: `Question waiting · ${label}`, body: "Open to reply" };
    case "message":
      return { title: `New message · ${label}`, body: "Open to read" };
  }
}

/**
 * Build a full absolute URL `<home origin>/s/<session_id>/<target_id>` (or
 * `<home origin>/b/<backend_id>/s/<session_id>/<target_id>` when `secondaryBackendId` is set).
 * WebKit's declarative push parser rejects origin-relative `/s/...` URLs.
 */
export function buildNavigateUrl(
  homeOrigin: string,
  sessionId: string,
  targetId: string,
  secondaryBackendId?: string,
): string {
  const parsed = new URL(homeOrigin);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new TypeError(`homeOrigin must be http:// or https://, got ${parsed.protocol}`);
  }
  const backendPrefix =
    secondaryBackendId !== undefined && secondaryBackendId.length > 0
      ? `/b/${encodeURIComponent(secondaryBackendId)}`
      : "";
  return `${parsed.origin}${backendPrefix}/s/${encodeURIComponent(sessionId)}/${encodeURIComponent(targetId)}`;
}

/**
 * Build a W3C Declarative Push message (`web_push: 8030`) matching iOS WebKit requirements:
 * - top-level `web_push: 8030`, `mutable: true`, and integer `app_badge` from `doorbell.badge`
 * - `notification` with `mutable: true`, generic content-free `title`/`body`, full absolute
 *   `navigate: "<home origin>/s/<session_id>/<target_id>"` (or `/b/<backend_id>/s/...` for
 *   relayed secondary backends), `tag: doorbell.tag ?? doorbell.session_id`,
 *   and `data` holding the doorbell (+ optional `sealed` preview).
 */
export function buildDeclarativePushMessage(input: {
  homeOrigin: string;
  displayName: string;
  doorbell: PushDoorbell;
  isSecondaryBackend?: boolean;
}): DeclarativePushMessage {
  const generic = formatGenericNotification(input.doorbell.kind, input.displayName);
  const secondaryBackendId = input.isSecondaryBackend ? input.doorbell.backend_id : undefined;
  const defaultTag =
    secondaryBackendId !== undefined
      ? `${secondaryBackendId}:${input.doorbell.session_id}`
      : input.doorbell.session_id;
  const message: DeclarativePushMessage = {
    web_push: 8030,
    mutable: true,
    app_badge: input.doorbell.badge,
    notification: {
      title: generic.title,
      body: generic.body,
      mutable: true,
      navigate: buildNavigateUrl(
        input.homeOrigin,
        input.doorbell.session_id,
        input.doorbell.target_id,
        secondaryBackendId,
      ),
      tag: input.doorbell.tag ?? defaultTag,
      data: input.doorbell,
    },
  };
  return DeclarativePushMessageSchema.parse(message);
}

// ---------------------------------------------------------------------------
// Push Subscription Registry
// ---------------------------------------------------------------------------

export interface PushSubscriptionRecord {
  subscription_id: string;
  device_id: string;
  endpoint: string;
  keys: PushSubscriptionKeys;
  expirationTime: number | null;
  preview_key: string | null;
  created_at: string;
  updated_at: string;
}

export interface PushSubscriptionStore {
  save(record: PushSubscriptionRecord): void;
  get(subscriptionId: string): PushSubscriptionRecord | null;
  getByDeviceAndEndpoint(deviceId: string, endpoint: string): PushSubscriptionRecord | null;
  list(deviceId?: string): PushSubscriptionRecord[];
  delete(subscriptionId: string): boolean;
  deleteByDevice(deviceId: string): number;
}

export class InMemoryPushSubscriptionStore implements PushSubscriptionStore {
  private readonly byId = new Map<string, PushSubscriptionRecord>();

  save(record: PushSubscriptionRecord): void {
    this.byId.set(record.subscription_id, {
      ...record,
      keys: { ...record.keys },
    });
  }

  get(subscriptionId: string): PushSubscriptionRecord | null {
    const rec = this.byId.get(subscriptionId);
    return rec ? { ...rec, keys: { ...rec.keys } } : null;
  }

  getByDeviceAndEndpoint(deviceId: string, endpoint: string): PushSubscriptionRecord | null {
    for (const rec of this.byId.values()) {
      if (rec.device_id === deviceId && rec.endpoint === endpoint) {
        return { ...rec, keys: { ...rec.keys } };
      }
    }
    return null;
  }

  list(deviceId?: string): PushSubscriptionRecord[] {
    const out: PushSubscriptionRecord[] = [];
    for (const rec of this.byId.values()) {
      if (deviceId === undefined || rec.device_id === deviceId) {
        out.push({ ...rec, keys: { ...rec.keys } });
      }
    }
    return out;
  }

  delete(subscriptionId: string): boolean {
    return this.byId.delete(subscriptionId);
  }

  deleteByDevice(deviceId: string): number {
    let count = 0;
    for (const [id, rec] of this.byId.entries()) {
      if (rec.device_id === deviceId) {
        this.byId.delete(id);
        count += 1;
      }
    }
    return count;
  }
}

export interface PushSubscriptionRegistryOptions {
  store?: PushSubscriptionStore;
  now?: () => number;
}

/**
 * Push subscription registry with `(device_id, endpoint)` idempotency and strict
 * `preview_key` lifecycle deletion (on `preview_key: null`/omitted, unsubscribe, or device revocation).
 */
export class PushSubscriptionRegistry {
  private readonly store: PushSubscriptionStore;
  private readonly now: () => number;

  constructor(options: PushSubscriptionRegistryOptions = {}) {
    this.store = options.store ?? new InMemoryPushSubscriptionStore();
    this.now = options.now ?? Date.now;
  }

  register(deviceId: string, request: PushSubscriptionRequest): PushSubscriptionRecord {
    const nowIso = new Date(this.now()).toISOString();
    const existing = this.store.getByDeviceAndEndpoint(deviceId, request.endpoint);
    const previewKey =
      typeof request.preview_key === "string" && request.preview_key.length > 0
        ? request.preview_key
        : null;

    const record: PushSubscriptionRecord = {
      subscription_id: existing?.subscription_id ?? `sub_${randomBase64Url(12)}`,
      device_id: deviceId,
      endpoint: request.endpoint,
      keys: {
        p256dh: request.keys.p256dh,
        auth: request.keys.auth,
      },
      expirationTime: request.expirationTime ?? null,
      preview_key: previewKey,
      created_at: existing?.created_at ?? nowIso,
      updated_at: nowIso,
    };

    this.store.save(record);
    return record;
  }

  get(subscriptionId: string): PushSubscriptionRecord | null {
    return this.store.get(subscriptionId);
  }

  unregister(deviceId: string, subscriptionId: string): boolean {
    const existing = this.store.get(subscriptionId);
    if (existing === null || existing.device_id !== deviceId) {
      return false;
    }
    return this.store.delete(subscriptionId);
  }

  deleteById(subscriptionId: string): boolean {
    return this.store.delete(subscriptionId);
  }

  deleteForDevice(deviceId: string): number {
    return this.store.deleteByDevice(deviceId);
  }

  listForDevice(deviceId: string): PushSubscriptionRecord[] {
    return this.store.list(deviceId);
  }

  listAll(): PushSubscriptionRecord[] {
    return this.store.list();
  }
}

// ---------------------------------------------------------------------------
// Push Dispatcher
// ---------------------------------------------------------------------------

export interface PushSendInput {
  subscription: PushSubscriptionRecord;
  message: DeclarativePushMessage;
  urgency: PushUrgency;
  ttlSeconds: number;
  vapidSubject: string;
  vapidPublicKey: string;
}

export type PushSendResult =
  | { ok: true; status?: number }
  | { ok: false; status?: number; gone?: boolean; error?: string };

export type PushTransport = (input: PushSendInput) => Promise<PushSendResult>;

// ---------------------------------------------------------------------------
// Device Presence Registry (Cross-Device Push Suppression)
// ---------------------------------------------------------------------------

export interface DevicePresenceRecord {
  device_id: string;
  state: DevicePresenceState;
  session_id: string | null;
  updated_at: number;
  expires_at: number;
}

export interface DevicePresenceRegistryOptions {
  ttlMs?: number;
  now?: () => number;
}

export interface PushSuppressionDecision {
  suppressAll: boolean;
  suppressedDeviceIds: Set<string>;
}

/**
 * Ephemeral per-device focus/visibility tracker used by `PushDispatcher` to
 * suppress redundant push notifications server-side (required on iOS WebKit,
 * where service workers cannot safely drop pushes).
 */
export class DevicePresenceRegistry {
  private readonly records = new Map<string, DevicePresenceRecord>();
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(options: DevicePresenceRegistryOptions = {}) {
    this.ttlMs = options.ttlMs ?? DEFAULT_DEVICE_PRESENCE_TTL_MS;
    this.now = options.now ?? Date.now;
  }

  update(deviceId: string, request: DevicePresenceRequest): DevicePresenceRecord {
    const nowMs = this.now();
    const record: DevicePresenceRecord = {
      device_id: deviceId,
      state: request.state,
      session_id: request.state === "hidden" ? null : (request.session_id ?? null),
      updated_at: nowMs,
      expires_at: nowMs + this.ttlMs,
    };
    this.records.set(deviceId, record);
    return { ...record };
  }

  get(deviceId: string): DevicePresenceRecord | null {
    const rec = this.records.get(deviceId);
    if (!rec) return null;
    if (this.now() >= rec.expires_at) {
      this.records.delete(deviceId);
      return null;
    }
    return { ...rec };
  }

  delete(deviceId: string): boolean {
    return this.records.delete(deviceId);
  }

  evaluatePushSuppression(sessionId: string): PushSuppressionDecision {
    const nowMs = this.now();
    const suppressedDeviceIds = new Set<string>();

    for (const [deviceId, rec] of this.records.entries()) {
      if (nowMs >= rec.expires_at) {
        this.records.delete(deviceId);
        continue;
      }
      if (rec.session_id !== sessionId) {
        continue;
      }
      if (rec.state === "focused") {
        return { suppressAll: true, suppressedDeviceIds };
      }
      if (rec.state === "visible") {
        suppressedDeviceIds.add(deviceId);
      }
    }

    return { suppressAll: false, suppressedDeviceIds };
  }
}

export interface PushDispatcherOptions {
  registry: PushSubscriptionRegistry;
  transport: PushTransport;
  backendId: string;
  displayName: string;
  homeOrigin: string;
  vapidPublicKey: string;
  vapidSubject: string;
  sealedPreviews?: boolean;
  defaultTtlSeconds?: number;
  presence?: DevicePresenceRegistry;
}

export interface DispatchDoorbellInput {
  kind: PushDoorbellKind;
  /** Optional originating backend ID when relaying a secondary backend doorbell through the home backend. */
  backend_id?: string;
  /** Optional display name override for the generic notification title (e.g. secondary backend label). */
  display_name?: string;
  session_id: string;
  target_id: string;
  urgency: PushUrgency;
  tag?: string;
  expires_at?: string;
  badge: number;
  preview?: SealedPreviewPlaintext;
  ttlSeconds?: number;
  /** Optional delay (ms) before dispatch so active readers advancing `read_seq` can cancel push. */
  graceMs?: number;
  /** Evaluated before dispatch (and after `graceMs` if set); returning `true` suppresses the doorbell. */
  isAlreadyRead?: () => boolean;
}

export interface PushDeliverySummary {
  attempted: number;
  delivered: number;
  failed: number;
  removedGone: number;
  suppressed?: number;
}

export class PushDispatcher {
  private readonly registry: PushSubscriptionRegistry;
  private readonly transport: PushTransport;
  private readonly backendId: string;
  private readonly displayName: string;
  private readonly homeOrigin: string;
  private readonly vapidPublicKey: string;
  private readonly vapidSubject: string;
  private readonly sealedPreviews: boolean;
  private readonly defaultTtlSeconds: number;
  private readonly presence: DevicePresenceRegistry | null;
  private readonly pendingGraceTimers = new Set<{
    timer: ReturnType<typeof setTimeout>;
    cancel: () => void;
  }>();
  private closed = false;

  constructor(options: PushDispatcherOptions) {
    this.registry = options.registry;
    this.transport = options.transport;
    this.backendId = options.backendId;
    this.displayName = options.displayName;
    this.homeOrigin = new URL(options.homeOrigin).origin;
    this.vapidPublicKey = options.vapidPublicKey;
    this.vapidSubject = validateVapidSubject(options.vapidSubject);
    this.sealedPreviews = options.sealedPreviews ?? true;
    this.defaultTtlSeconds = options.defaultTtlSeconds ?? DEFAULT_PUSH_TTL_SECONDS;
    this.presence = options.presence ?? null;
  }

  /** Cancel any pending grace-window timers (called on server shutdown). */
  shutdown(): void {
    this.closed = true;
    for (const entry of this.pendingGraceTimers) {
      clearTimeout(entry.timer);
      entry.cancel();
    }
    this.pendingGraceTimers.clear();
  }

  async sendDoorbell(input: DispatchDoorbellInput): Promise<PushDeliverySummary> {
    if (this.closed) {
      return { attempted: 0, delivered: 0, failed: 0, removedGone: 0 };
    }

    if (input.isAlreadyRead?.()) {
      const total = this.registry.listAll().length;
      return {
        attempted: 0,
        delivered: 0,
        failed: 0,
        removedGone: 0,
        ...(total > 0 ? { suppressed: total } : {}),
      };
    }

    const graceMs = input.graceMs ?? 0;
    if (graceMs > 0) {
      const completed = await new Promise<boolean>((resolve) => {
        const entry = {
          timer: setTimeout(() => {
            this.pendingGraceTimers.delete(entry);
            resolve(!this.closed);
          }, graceMs),
          cancel: () => resolve(false),
        };
        this.pendingGraceTimers.add(entry);
      });
      if (!completed || this.closed) {
        return { attempted: 0, delivered: 0, failed: 0, removedGone: 0 };
      }
      if (input.isAlreadyRead?.()) {
        const total = this.registry.listAll().length;
        return {
          attempted: 0,
          delivered: 0,
          failed: 0,
          removedGone: 0,
          ...(total > 0 ? { suppressed: total } : {}),
        };
      }
    }

    const allSubscriptions = this.registry.listAll();
    if (allSubscriptions.length === 0) {
      return { attempted: 0, delivered: 0, failed: 0, removedGone: 0 };
    }

    let subscriptions = allSubscriptions;
    let suppressedCount = 0;

    if (this.presence !== null) {
      const decision = this.presence.evaluatePushSuppression(input.session_id);
      if (decision.suppressAll) {
        return {
          attempted: 0,
          delivered: 0,
          failed: 0,
          removedGone: 0,
          suppressed: allSubscriptions.length,
        };
      }
      if (decision.suppressedDeviceIds.size > 0) {
        subscriptions = allSubscriptions.filter(
          (sub) => !decision.suppressedDeviceIds.has(sub.device_id),
        );
        suppressedCount = allSubscriptions.length - subscriptions.length;
      }
    }

    const summary: PushDeliverySummary = {
      attempted: subscriptions.length,
      delivered: 0,
      failed: 0,
      removedGone: 0,
      ...(suppressedCount > 0 ? { suppressed: suppressedCount } : {}),
    };

    if (subscriptions.length === 0) {
      return summary;
    }

    const effectiveBackendId = input.backend_id ?? this.backendId;
    const isSecondaryBackend = effectiveBackendId !== this.backendId;
    const effectiveDisplayName =
      input.display_name ?? (isSecondaryBackend ? effectiveBackendId : this.displayName);

    const baseDoorbell: PushDoorbell = PushDoorbellSchema.parse({
      kind: input.kind,
      backend_id: effectiveBackendId,
      session_id: input.session_id,
      target_id: input.target_id,
      urgency: input.urgency,
      badge: input.badge,
      ...(input.tag !== undefined ? { tag: input.tag } : {}),
      ...(input.expires_at !== undefined ? { expires_at: input.expires_at } : {}),
    });

    const boundedPreview =
      input.preview !== undefined
        ? truncateSealedPreviewPlaintext({
            title: stripMarkdownForPreview(input.preview.title),
            body: stripMarkdownForPreview(input.preview.body),
          })
        : undefined;

    await Promise.all(
      subscriptions.map(async (subscription) => {
        let doorbell: PushDoorbell = { ...baseDoorbell };
        if (
          this.sealedPreviews &&
          subscription.preview_key !== null &&
          boundedPreview !== undefined
        ) {
          const sealed = await sealPreview(subscription.preview_key, baseDoorbell, boundedPreview);
          doorbell = { ...baseDoorbell, sealed };
        }

        const message = buildDeclarativePushMessage({
          homeOrigin: this.homeOrigin,
          displayName: effectiveDisplayName,
          doorbell,
          isSecondaryBackend,
        });

        try {
          const result = await this.transport({
            subscription,
            message,
            urgency: input.urgency,
            ttlSeconds: input.ttlSeconds ?? this.defaultTtlSeconds,
            vapidSubject: this.vapidSubject,
            vapidPublicKey: this.vapidPublicKey,
          });

          if (result.ok) {
            summary.delivered += 1;
          } else {
            summary.failed += 1;
            if (result.gone) {
              if (this.registry.deleteById(subscription.subscription_id)) {
                summary.removedGone += 1;
              }
            }
          }
        } catch {
          summary.failed += 1;
        }
      }),
    );

    return summary;
  }
}
