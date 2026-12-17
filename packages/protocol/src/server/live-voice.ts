import {
  LIVE_AUDIO_TICKET_TTL_SECONDS,
  type LiveStatusEvent,
  type LiveVoiceTransport,
} from "../schemas/live-voice";
import { constantTimeEqual, randomBase64Url, sha256Hex } from "./crypto";
import type { OriginCheckResult } from "./pairing";
import { problemDetails } from "./problem";

/** Default single-use `audio_ticket` lifetime (30 seconds per USP §11). */
export const DEFAULT_LIVE_AUDIO_TICKET_TTL_MS = LIVE_AUDIO_TICKET_TTL_SECONDS * 1000;

/** Persisted single-use `audio_ticket` record. Never contains the plaintext ticket. */
export interface AudioTicketRecord {
  /** `SHA-256(ticket)` encoded as 64 lowercase hex characters. */
  ticket_hash: string;
  session_id: string;
  call_id: string;
  device_id: string;
  expires_at_ms: number;
}

/** Pluggable store for single-use `audio_ticket` hashes. */
export interface AudioTicketStore {
  save(record: AudioTicketRecord): void;
  /**
   * Atomically locate and consume the ticket matching `ticketHash` in constant time.
   * Returns the consumed record (even if expired; the manager rejects expired records) or `null`.
   */
  consume(ticketHash: string): AudioTicketRecord | null;
  revokeForCall(callId: string): number;
  pruneExpired?(nowMs: number): number;
}

/** Simple in-memory `AudioTicketStore` implementation. */
export class InMemoryAudioTicketStore implements AudioTicketStore {
  private readonly tickets = new Map<string, AudioTicketRecord>();

  save(record: AudioTicketRecord): void {
    this.tickets.set(record.ticket_hash, { ...record });
  }

  consume(ticketHash: string): AudioTicketRecord | null {
    let matchedKey: string | null = null;
    let matchedRecord: AudioTicketRecord | null = null;
    for (const [key, entry] of this.tickets) {
      if (constantTimeEqual(entry.ticket_hash, ticketHash)) {
        matchedKey = key;
        matchedRecord = entry;
      }
    }
    if (matchedKey !== null) {
      this.tickets.delete(matchedKey);
    }
    return matchedRecord === null ? null : { ...matchedRecord };
  }

  revokeForCall(callId: string): number {
    let removed = 0;
    for (const [key, entry] of this.tickets) {
      if (entry.call_id === callId) {
        this.tickets.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  pruneExpired(nowMs: number): number {
    let removed = 0;
    for (const [key, entry] of this.tickets) {
      if (nowMs >= entry.expires_at_ms) {
        this.tickets.delete(key);
        removed += 1;
      }
    }
    return removed;
  }
}

export interface LiveAudioTicketManagerOptions {
  store?: AudioTicketStore;
  /** Default TTL in milliseconds (capped at 30_000 ms per USP §11). */
  defaultTtlMs?: number;
  now?: () => number;
}

export interface IssueAudioTicketInput {
  sessionId: string;
  callId: string;
  deviceId: string;
  ttlMs?: number;
  now?: number;
}

export interface IssuedAudioTicket {
  /** Plaintext 256-bit random base64url ticket (returned once; never stored in plaintext). */
  ticket: string;
  expires_at: string;
  expires_at_ms: number;
}

export type AudioTicketVerifyResult =
  | { ok: true; record: AudioTicketRecord }
  | { ok: false; reason: "invalid" | "expired" | "mismatch" };

/**
 * Vendor-neutral single-use `audio_ticket` issuer and verifier for `transport: "websocket"`.
 *
 * Enforces USP §11 and `docs/security.md` §9:
 * - 256-bit CSPRNG tickets (43-char unpadded base64url)
 * - stored at rest only as `SHA-256(ticket)`
 * - constant-time comparison and atomic single-use consumption
 * - bounded <= 30-second expiry and strict `(session_id, call_id)` binding
 */
export class LiveAudioTicketManager {
  private readonly store: AudioTicketStore;
  private readonly defaultTtlMs: number;
  private readonly now: () => number;

  constructor(options: LiveAudioTicketManagerOptions = {}) {
    this.store = options.store ?? new InMemoryAudioTicketStore();
    const rawDefault = options.defaultTtlMs ?? DEFAULT_LIVE_AUDIO_TICKET_TTL_MS;
    if (!Number.isFinite(rawDefault) || rawDefault <= 0) {
      throw new RangeError(`defaultTtlMs must be a positive number, got ${String(rawDefault)}`);
    }
    this.defaultTtlMs = Math.min(rawDefault, DEFAULT_LIVE_AUDIO_TICKET_TTL_MS);
    this.now = options.now ?? Date.now;
  }

  async issue(input: IssueAudioTicketInput): Promise<IssuedAudioTicket> {
    const nowMs = input.now ?? this.now();
    this.store.pruneExpired?.(nowMs);
    const requestedTtl = input.ttlMs ?? this.defaultTtlMs;
    if (!Number.isFinite(requestedTtl) || requestedTtl <= 0) {
      throw new RangeError(`ttlMs must be a positive number, got ${String(requestedTtl)}`);
    }
    const clampedTtl = Math.min(requestedTtl, DEFAULT_LIVE_AUDIO_TICKET_TTL_MS);
    const ticket = randomBase64Url(32);
    const ticketHash = await sha256Hex(ticket);
    const expiresAtMs = nowMs + clampedTtl;

    this.store.save({
      ticket_hash: ticketHash,
      session_id: input.sessionId,
      call_id: input.callId,
      device_id: input.deviceId,
      expires_at_ms: expiresAtMs,
    });

    return {
      ticket,
      expires_at: new Date(expiresAtMs).toISOString(),
      expires_at_ms: expiresAtMs,
    };
  }

  async verifyAndConsume(input: {
    ticket: string;
    sessionId: string;
    callId: string;
    now?: number;
  }): Promise<AudioTicketVerifyResult> {
    if (typeof input.ticket !== "string" || input.ticket.trim().length === 0) {
      return { ok: false, reason: "invalid" };
    }
    const nowMs = input.now ?? this.now();
    const candidateHash = await sha256Hex(input.ticket);
    const record = this.store.consume(candidateHash);
    if (record === null) {
      return { ok: false, reason: "invalid" };
    }
    if (nowMs >= record.expires_at_ms) {
      return { ok: false, reason: "expired" };
    }
    if (record.session_id !== input.sessionId || record.call_id !== input.callId) {
      return { ok: false, reason: "mismatch" };
    }
    return { ok: true, record };
  }

  revokeForCall(callId: string): number {
    return this.store.revokeForCall(callId);
  }

  pruneExpired(nowMs?: number): number {
    return this.store.pruneExpired?.(nowMs ?? this.now()) ?? 0;
  }
}

function normalizeOrigin(origin: string, strict = false): string | null {
  const trimmed = origin.trim();
  if (trimmed === "" || trimmed === "*" || trimmed.toLowerCase() === "null") {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    if (strict && parsed.origin !== trimmed) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * Validate `Origin` (and `Sec-Fetch-Site` when present) on a Live Voice WebSocket HTTP Upgrade.
 *
 * Fails closed with `403 forbidden` when `Origin` is omitted, malformed, or not in
 * `allowedOrigins`, or when `Sec-Fetch-Site` is present and not `"same-origin"`.
 */
export function validateWebSocketOrigin(
  request: Request,
  allowedOrigins: readonly string[],
): OriginCheckResult {
  const normalizedAllowed = new Set<string>();
  for (const candidate of allowedOrigins) {
    const normalized = normalizeOrigin(candidate);
    if (normalized !== null) {
      normalizedAllowed.add(normalized);
    }
  }

  if (normalizedAllowed.size === 0) {
    return {
      ok: false,
      reason: "no_allowed_origins",
      problem: problemDetails(403, "forbidden", {
        title: "Origin Rejected",
        detail: "WebSocket upgrades require at least one configured allowed origin",
      }),
    };
  }

  const secFetchSite = request.headers.get("sec-fetch-site");
  if (secFetchSite !== null && secFetchSite.trim().toLowerCase() !== "same-origin") {
    return {
      ok: false,
      reason: "sec_fetch_site_mismatch",
      problem: problemDetails(403, "forbidden", {
        title: "Cross-Origin WebSocket Rejected",
        detail: `Sec-Fetch-Site "${secFetchSite}" is not same-origin`,
      }),
    };
  }

  const originHeader = request.headers.get("origin");
  if (originHeader === null) {
    return {
      ok: false,
      reason: "missing_origin",
      problem: problemDetails(403, "forbidden", {
        title: "Origin Header Required",
        detail: "Live Voice WebSocket upgrades require an exact Origin header",
      }),
    };
  }

  const normalizedOrigin = normalizeOrigin(originHeader, true);
  if (normalizedOrigin === null || !normalizedAllowed.has(normalizedOrigin)) {
    return {
      ok: false,
      reason: "origin_mismatch",
      problem: problemDetails(403, "forbidden", {
        title: "Origin Rejected",
        detail: `Origin "${originHeader}" is not in the allowed origin list`,
      }),
    };
  }

  return { ok: true, origin: normalizedOrigin };
}

// ---------------------------------------------------------------------------
// Single-call per session registry with atomic transfer
// ---------------------------------------------------------------------------

export interface ActiveLiveCallRecord {
  call_id: string;
  session_id: string;
  device_id: string;
  transport: LiveVoiceTransport;
  voice?: string;
  started_at: string;
  started_at_ms: number;
  status: LiveStatusEvent;
}

export interface StartOrTransferLiveCallInput {
  callId: string;
  sessionId: string;
  deviceId: string;
  transport: LiveVoiceTransport;
  voice?: string;
  now?: number;
}

export interface StartOrTransferLiveCallResult {
  active: ActiveLiveCallRecord;
  /** Non-null when this call displaced an existing active call on the same session. */
  previous: ActiveLiveCallRecord | null;
}

export interface LiveCallRegistryOptions {
  now?: () => number;
}

function cloneCallRecord(record: ActiveLiveCallRecord): ActiveLiveCallRecord {
  return {
    ...record,
    status: { ...record.status },
  };
}

/**
 * Vendor-neutral single-active-call registry per session supporting atomic cross-device transfer.
 */
export class LiveCallRegistry {
  private readonly now: () => number;
  private readonly bySession = new Map<string, ActiveLiveCallRecord>();
  private readonly byCallId = new Map<string, ActiveLiveCallRecord>();

  constructor(options: LiveCallRegistryOptions = {}) {
    this.now = options.now ?? Date.now;
  }

  startOrTransfer(input: StartOrTransferLiveCallInput): StartOrTransferLiveCallResult {
    const startedAtMs = input.now ?? this.now();
    const existing = this.bySession.get(input.sessionId) ?? null;
    if (existing !== null) {
      this.byCallId.delete(existing.call_id);
    }

    const record: ActiveLiveCallRecord = {
      call_id: input.callId,
      session_id: input.sessionId,
      device_id: input.deviceId,
      transport: input.transport,
      ...(input.voice !== undefined ? { voice: input.voice } : {}),
      started_at: new Date(startedAtMs).toISOString(),
      started_at_ms: startedAtMs,
      status: {
        call_id: input.callId,
        phase: "connecting",
        queued_delegations: 0,
        active_background_count: 0,
      },
    };

    this.bySession.set(input.sessionId, record);
    this.byCallId.set(input.callId, record);

    return {
      active: cloneCallRecord(record),
      previous: existing === null ? null : cloneCallRecord(existing),
    };
  }

  getActive(sessionId: string): ActiveLiveCallRecord | null {
    const record = this.bySession.get(sessionId);
    return record === undefined ? null : cloneCallRecord(record);
  }

  getByCallId(callId: string): ActiveLiveCallRecord | null {
    const record = this.byCallId.get(callId);
    return record === undefined ? null : cloneCallRecord(record);
  }

  updateStatus(callId: string, status: LiveStatusEvent): boolean {
    const record = this.byCallId.get(callId);
    if (record === undefined) {
      return false;
    }
    record.status = { ...status, call_id: callId };
    return true;
  }

  /**
   * Release the active call lock for `callId`. Safe against stale/transferred call IDs:
   * returns `null` without disturbing a newer call on the same session.
   */
  end(callId: string): ActiveLiveCallRecord | null {
    const record = this.byCallId.get(callId);
    if (record === undefined) {
      return null;
    }
    this.byCallId.delete(callId);
    const currentForSession = this.bySession.get(record.session_id);
    if (currentForSession?.call_id === callId) {
      this.bySession.delete(record.session_id);
    }
    return cloneCallRecord(record);
  }

  listActive(): ActiveLiveCallRecord[] {
    return Array.from(this.bySession.values(), cloneCallRecord);
  }
}
