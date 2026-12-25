import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type {
  AgentIdentity,
  ApprovalRequest,
  ArtifactMetadata,
  CommandInfo,
  DurableEventEnvelope,
  DurableEventType,
  MessageRole,
  QuestionRequest,
  RunTraceResponse,
  RunUsage,
  Scope,
  SearchMatch,
  SearchMatchKind,
  SearchResponse,
  SessionCapabilitiesOverride,
  SessionContextEntry,
  SessionOptionValue,
  SessionStatus,
  UsageGroup,
  UsageGroupRow,
  UsageSummaryResponse,
  UsageTotals,
} from "@unharness/protocol";
import {
  SEARCH_LIMIT_DEFAULT,
  SEARCH_LIMIT_MAX,
  SEARCH_SNIPPET_MAX_LENGTH,
  USAGE_SUMMARY_GROUP_ROWS_MAX,
} from "@unharness/protocol";
import {
  ALL_SCOPES,
  constantTimeEqual,
  DEFAULT_PAIRING_CODE_TTL_MS,
  DEFAULT_PAIRING_SCOPES,
  type DeviceRecord,
  type DeviceStore,
  type MintedPairingCode,
  type MintPairingCodeOptions,
  type PairingCodeRecord,
  type PairingCodeStore,
  type PushSubscriptionRecord,
  type PushSubscriptionStore,
  randomBase64Url,
  sha256Hex,
} from "@unharness/protocol/server";

export type ApprovalExecutionModel = "direct_host" | "single_use_grant" | "resume_paused_run";

export interface StoredSessionRow {
  id: string;
  title: string;
  custom_title?: boolean;
  derived_title?: string;
  status: SessionStatus;
  is_default: boolean;
  is_durable?: boolean;
  archived?: boolean;
  archived_at?: string | null;
  agent?: AgentIdentity;
  context?: SessionContextEntry[];
  capabilities?: SessionCapabilitiesOverride;
  commands?: CommandInfo[];
  options?: Record<string, SessionOptionValue>;
  epoch: string;
  last_seq: number;
  read_seq: number;
  updated_at: string;
}

export interface StoredArtifact {
  metadata: ArtifactMetadata;
  body: Uint8Array;
  etag: string;
}

export interface StoredApproval {
  request: ApprovalRequest;
  expires_at_ms: number;
  state: "pending" | "resolved" | "expired" | "withdrawn";
  execution_model: ApprovalExecutionModel;
  resolved_option_id: string | null;
  resolved_by: string | null;
  resolved_at: string | null;
}

export interface StoredQuestion {
  request: QuestionRequest;
  state: "open" | "answered" | "expired" | "withdrawn";
  answer_message_id: string | null;
  resolved_by: string | null;
  resolved_at: string | null;
}

export interface SingleUseGrant {
  approval_id: string;
  session_id: string;
  tool_name: string;
  action_hash: string;
  consumed: boolean;
  consumed_at: string | null;
}

export interface ConsumedPairingCode {
  scopes: readonly Scope[];
  expires_at_ms: number;
}

const VALID_SCOPES = new Set<string>(ALL_SCOPES);
const SEARCH_SNIPPET_DISPLAY_MAX = Math.min(240, SEARCH_SNIPPET_MAX_LENGTH);

interface SearchCursorPayload {
  ts: string;
  session_id: string;
  seq: number;
  doc_id: number;
}

export class InvalidSearchCursorError extends Error {
  constructor(message = "Invalid search cursor") {
    super(message);
    this.name = "InvalidSearchCursorError";
  }
}

function encodeSearchCursor(cursor: SearchCursorPayload): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

function decodeSearchCursor(raw: string): SearchCursorPayload | null {
  try {
    const json = Buffer.from(raw, "base64url").toString("utf8");
    const parsed = JSON.parse(json) as unknown;
    if (typeof parsed !== "object" || parsed === null) {
      return null;
    }
    const candidate = parsed as Record<string, unknown>;
    if (
      typeof candidate.ts !== "string" ||
      candidate.ts.length === 0 ||
      typeof candidate.session_id !== "string" ||
      candidate.session_id.length === 0 ||
      typeof candidate.seq !== "number" ||
      !Number.isInteger(candidate.seq) ||
      candidate.seq < 1 ||
      typeof candidate.doc_id !== "number" ||
      !Number.isInteger(candidate.doc_id) ||
      candidate.doc_id < 1
    ) {
      return null;
    }
    return {
      ts: candidate.ts,
      session_id: candidate.session_id,
      seq: candidate.seq,
      doc_id: candidate.doc_id,
    };
  } catch {
    return null;
  }
}

function buildFts5Query(rawQuery: string): string | null {
  const tokens = rawQuery.match(/[\p{L}\p{N}_]+/gu);
  if (tokens === null || tokens.length === 0) {
    return null;
  }
  return tokens.map((token) => `"${token.replaceAll('"', '""')}"`).join(" ");
}

function boundPlainSnippet(raw: string): string {
  const collapsed = raw.replace(/\s+/g, " ").trim();
  if (collapsed.length <= SEARCH_SNIPPET_DISPLAY_MAX) {
    return collapsed;
  }
  return `${collapsed.slice(0, SEARCH_SNIPPET_DISPLAY_MAX - 1).trimEnd()}…`;
}

interface ExtractedSearchDoc {
  kind: SearchMatchKind;
  message_id: string | null;
  role: MessageRole | null;
  artifact_id: string | null;
  body: string;
}

function extractSearchDoc(eventType: DurableEventType, data: unknown): ExtractedSearchDoc | null {
  if (typeof data !== "object" || data === null) {
    return null;
  }
  const record = data as Record<string, unknown>;

  if (eventType === "message.created") {
    const parts = Array.isArray(record.parts) ? record.parts : [];
    const texts: string[] = [];
    for (const part of parts) {
      if (
        typeof part === "object" &&
        part !== null &&
        (part as Record<string, unknown>).type === "text" &&
        typeof (part as Record<string, unknown>).text === "string"
      ) {
        const text = ((part as Record<string, unknown>).text as string).trim();
        if (text.length > 0) {
          texts.push(text);
        }
      }
    }
    if (texts.length === 0) {
      return null;
    }
    const role =
      record.role === "user" || record.role === "assistant" || record.role === "system"
        ? record.role
        : null;
    return {
      kind: "message",
      message_id: typeof record.message_id === "string" ? record.message_id : null,
      role,
      artifact_id: null,
      body: texts.join("\n"),
    };
  }

  if (eventType === "artifact.created") {
    const title = typeof record.title === "string" ? record.title.trim() : "";
    if (title.length === 0) {
      return null;
    }
    return {
      kind: "artifact",
      message_id: typeof record.message_id === "string" ? record.message_id : null,
      role: null,
      artifact_id: typeof record.artifact_id === "string" ? record.artifact_id : null,
      body: title,
    };
  }

  if (eventType === "tool.started") {
    const fields = [record.label, record.name, record.args_preview]
      .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
      .map((v) => v.trim());
    if (fields.length === 0) {
      return null;
    }
    return {
      kind: "activity",
      message_id: null,
      role: null,
      artifact_id: null,
      body: fields.join(" — "),
    };
  }

  if (eventType === "tool.completed" || eventType === "subagent.completed") {
    const summary = typeof record.summary === "string" ? record.summary.trim() : "";
    if (summary.length === 0) {
      return null;
    }
    return {
      kind: "activity",
      message_id: null,
      role: null,
      artifact_id: null,
      body: summary,
    };
  }

  if (eventType === "subagent.started") {
    const label = typeof record.label === "string" ? record.label.trim() : "";
    if (label.length === 0) {
      return null;
    }
    return {
      kind: "activity",
      message_id: null,
      role: null,
      artifact_id: null,
      body: label,
    };
  }

  return null;
}

function parseScopesJson(raw: string): Scope[] {
  const parsed = JSON.parse(raw) as unknown;
  if (!Array.isArray(parsed)) {
    return [];
  }
  return parsed.filter((item): item is Scope => typeof item === "string" && VALID_SCOPES.has(item));
}

function ensureParentDir(dbPath: string): void {
  if (dbPath === ":memory:" || dbPath.startsWith("file:")) {
    return;
  }
  const dir = dirname(dbPath);
  if (dir !== "" && dir !== ".") {
    mkdirSync(dir, { recursive: true });
  }
}

/**
 * SQLite-backed `DeviceStore` for `@unharness/protocol/server` `DeviceRegistry`.
 */
export class SqliteDeviceStore implements DeviceStore {
  private readonly db: Database;

  constructor(db: Database) {
    this.db = db;
  }

  save(record: DeviceRecord): void {
    this.db
      .query(
        `INSERT INTO devices (
           device_id, device_name, token_hash, scopes_json, credential,
           created_at, last_seen_at, revoked_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(device_id) DO UPDATE SET
           device_name = excluded.device_name,
           token_hash = excluded.token_hash,
           scopes_json = excluded.scopes_json,
           credential = excluded.credential,
           last_seen_at = excluded.last_seen_at,
           revoked_at = excluded.revoked_at`,
      )
      .run(
        record.device_id,
        record.device_name,
        record.token_hash,
        JSON.stringify([...record.scopes]),
        record.credential,
        record.created_at,
        record.last_seen_at ?? null,
        record.revoked_at,
      );
  }

  get(deviceId: string): DeviceRecord | null {
    const row = this.db
      .query(
        `SELECT device_id, device_name, token_hash, scopes_json, credential,
                created_at, last_seen_at, revoked_at
         FROM devices
         WHERE device_id = ?`,
      )
      .get(deviceId) as {
      device_id: string;
      device_name: string;
      token_hash: string;
      scopes_json: string;
      credential: "cookie" | "bearer";
      created_at: string;
      last_seen_at: string | null;
      revoked_at: string | null;
    } | null;

    if (row === null) {
      return null;
    }
    return this.toRecord(row);
  }

  list(includeRevoked = false): DeviceRecord[] {
    const sql = includeRevoked
      ? `SELECT device_id, device_name, token_hash, scopes_json, credential,
                created_at, last_seen_at, revoked_at
         FROM devices
         ORDER BY created_at ASC, device_id ASC`
      : `SELECT device_id, device_name, token_hash, scopes_json, credential,
                created_at, last_seen_at, revoked_at
         FROM devices
         WHERE revoked_at IS NULL
         ORDER BY created_at ASC, device_id ASC`;

    const rows = this.db.query(sql).all() as Array<{
      device_id: string;
      device_name: string;
      token_hash: string;
      scopes_json: string;
      credential: "cookie" | "bearer";
      created_at: string;
      last_seen_at: string | null;
      revoked_at: string | null;
    }>;

    return rows.map((row) => this.toRecord(row));
  }

  revoke(deviceId: string, revokedAt: string): boolean {
    const result = this.db
      .query(
        `UPDATE devices
         SET revoked_at = ?
         WHERE device_id = ? AND revoked_at IS NULL`,
      )
      .run(revokedAt, deviceId);
    if (result.changes > 0) {
      this.db.query("DELETE FROM push_subscriptions WHERE device_id = ?").run(deviceId);
    }
    return result.changes > 0;
  }

  touchLastSeen(deviceId: string, lastSeenAt: string): void {
    this.db
      .query(
        `UPDATE devices
         SET last_seen_at = ?
         WHERE device_id = ? AND revoked_at IS NULL`,
      )
      .run(lastSeenAt, deviceId);
  }

  private toRecord(row: {
    device_id: string;
    device_name: string;
    token_hash: string;
    scopes_json: string;
    credential: "cookie" | "bearer";
    created_at: string;
    last_seen_at: string | null;
    revoked_at: string | null;
  }): DeviceRecord {
    const record: DeviceRecord = {
      device_id: row.device_id,
      device_name: row.device_name,
      token_hash: row.token_hash,
      scopes: parseScopesJson(row.scopes_json),
      credential: row.credential,
      created_at: row.created_at,
      revoked_at: row.revoked_at,
    };
    if (row.last_seen_at !== null) {
      record.last_seen_at = row.last_seen_at;
    }
    return record;
  }
}

/**
 * SQLite-backed `PushSubscriptionStore` for `@unharness/protocol/server` `PushSubscriptionRegistry`.
 */
export class SqlitePushSubscriptionStore implements PushSubscriptionStore {
  private readonly db: Database;

  constructor(db: Database) {
    this.db = db;
  }

  save(record: PushSubscriptionRecord): void {
    this.db
      .query(
        `INSERT INTO push_subscriptions (
           subscription_id, device_id, endpoint, p256dh, auth,
           expiration_time, preview_key, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(subscription_id) DO UPDATE SET
           p256dh = excluded.p256dh,
           auth = excluded.auth,
           expiration_time = excluded.expiration_time,
           preview_key = excluded.preview_key,
           updated_at = excluded.updated_at`,
      )
      .run(
        record.subscription_id,
        record.device_id,
        record.endpoint,
        record.keys.p256dh,
        record.keys.auth,
        record.expirationTime,
        record.preview_key,
        record.created_at,
        record.updated_at,
      );
  }

  get(subscriptionId: string): PushSubscriptionRecord | null {
    const row = this.db
      .query(
        `SELECT subscription_id, device_id, endpoint, p256dh, auth,
                expiration_time, preview_key, created_at, updated_at
         FROM push_subscriptions
         WHERE subscription_id = ?`,
      )
      .get(subscriptionId) as PushSubscriptionRow | null;
    return row ? this.toRecord(row) : null;
  }

  getByDeviceAndEndpoint(deviceId: string, endpoint: string): PushSubscriptionRecord | null {
    const row = this.db
      .query(
        `SELECT subscription_id, device_id, endpoint, p256dh, auth,
                expiration_time, preview_key, created_at, updated_at
         FROM push_subscriptions
         WHERE device_id = ? AND endpoint = ?`,
      )
      .get(deviceId, endpoint) as PushSubscriptionRow | null;
    return row ? this.toRecord(row) : null;
  }

  list(deviceId?: string): PushSubscriptionRecord[] {
    const rows = (
      deviceId !== undefined
        ? this.db
            .query(
              `SELECT subscription_id, device_id, endpoint, p256dh, auth,
                      expiration_time, preview_key, created_at, updated_at
               FROM push_subscriptions
               WHERE device_id = ?
               ORDER BY created_at ASC, subscription_id ASC`,
            )
            .all(deviceId)
        : this.db
            .query(
              `SELECT subscription_id, device_id, endpoint, p256dh, auth,
                      expiration_time, preview_key, created_at, updated_at
               FROM push_subscriptions
               ORDER BY created_at ASC, subscription_id ASC`,
            )
            .all()
    ) as PushSubscriptionRow[];
    return rows.map((row) => this.toRecord(row));
  }

  delete(subscriptionId: string): boolean {
    const result = this.db
      .query("DELETE FROM push_subscriptions WHERE subscription_id = ?")
      .run(subscriptionId);
    return result.changes > 0;
  }

  deleteByDevice(deviceId: string): number {
    const result = this.db
      .query("DELETE FROM push_subscriptions WHERE device_id = ?")
      .run(deviceId);
    return result.changes;
  }

  private toRecord(row: PushSubscriptionRow): PushSubscriptionRecord {
    return {
      subscription_id: row.subscription_id,
      device_id: row.device_id,
      endpoint: row.endpoint,
      keys: {
        p256dh: row.p256dh,
        auth: row.auth,
      },
      expirationTime: row.expiration_time,
      preview_key: row.preview_key,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  }
}

interface PushSubscriptionRow {
  subscription_id: string;
  device_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  expiration_time: number | null;
  preview_key: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * Durable SQLite state store for the reference server.
 *
 * Persists devices, single-use pairing codes, sessions (with stable `epoch` and `read_seq`),
 * durable session events, lazy artifact bodies, approvals (with execution model),
 * questions, single-use approval grants, and Web Push subscriptions.
 */
/**
 * SQLite-backed `PairingCodeStore` for `@unharness/protocol/server` `DeviceRegistry`.
 */
export class SqlitePairingCodeStore implements PairingCodeStore {
  private readonly db: Database;

  constructor(db: Database) {
    this.db = db;
  }

  save(record: PairingCodeRecord): void {
    this.db
      .query(
        `INSERT INTO pairing_codes (code_hash, scopes_json, expires_at_ms, created_at_ms)
         VALUES (?, ?, ?, ?)`,
      )
      .run(record.code_hash, JSON.stringify([...record.scopes]), record.expires_at_ms, Date.now());
  }

  consume(codeHash: string): PairingCodeRecord | null {
    const txn = this.db.transaction((): PairingCodeRecord | null => {
      const rows = this.db
        .query("SELECT code_hash, scopes_json, expires_at_ms FROM pairing_codes")
        .all() as Array<{
        code_hash: string;
        scopes_json: string;
        expires_at_ms: number;
      }>;

      let matched: { code_hash: string; scopes_json: string; expires_at_ms: number } | null = null;
      for (const row of rows) {
        if (constantTimeEqual(row.code_hash, codeHash)) {
          matched = row;
        }
      }
      if (matched === null) {
        return null;
      }
      this.db.query("DELETE FROM pairing_codes WHERE code_hash = ?").run(matched.code_hash);
      return {
        code_hash: matched.code_hash,
        scopes: parseScopesJson(matched.scopes_json),
        expires_at_ms: matched.expires_at_ms,
      };
    });
    return txn.immediate();
  }

  pruneExpired(nowMs: number): number {
    const result = this.db.query("DELETE FROM pairing_codes WHERE expires_at_ms <= ?").run(nowMs);
    return result.changes;
  }
}

export class ReferenceStore {
  readonly db: Database;
  readonly devices: SqliteDeviceStore;
  readonly pairingCodes: SqlitePairingCodeStore;
  readonly pushSubscriptions: SqlitePushSubscriptionStore;
  readonly dbPath: string;

  constructor(dbPath = ":memory:") {
    this.dbPath = dbPath;
    ensureParentDir(dbPath);
    this.db = new Database(dbPath, { create: true });
    if (dbPath !== ":memory:") {
      this.db.exec("PRAGMA journal_mode = WAL;");
      this.db.exec("PRAGMA busy_timeout = 5000;");
    }
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.initSchema();
    this.devices = new SqliteDeviceStore(this.db);
    this.pairingCodes = new SqlitePairingCodeStore(this.db);
    this.pushSubscriptions = new SqlitePushSubscriptionStore(this.db);
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS devices (
        device_id TEXT PRIMARY KEY,
        device_name TEXT NOT NULL,
        token_hash TEXT NOT NULL,
        scopes_json TEXT NOT NULL,
        credential TEXT NOT NULL,
        created_at TEXT NOT NULL,
        last_seen_at TEXT,
        revoked_at TEXT
      );

      CREATE TABLE IF NOT EXISTS pairing_codes (
        code_hash TEXT PRIMARY KEY,
        scopes_json TEXT NOT NULL,
        expires_at_ms INTEGER NOT NULL,
        created_at_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        custom_title INTEGER NOT NULL DEFAULT 0,
        derived_title TEXT,
        status TEXT NOT NULL,
        is_default INTEGER NOT NULL DEFAULT 0,
        is_durable INTEGER NOT NULL DEFAULT 0,
        archived INTEGER NOT NULL DEFAULT 0,
        archived_at TEXT,
        agent_json TEXT,
        context_json TEXT,
        capabilities_json TEXT,
        commands_json TEXT,
        options_json TEXT,
        epoch TEXT NOT NULL,
        last_seq INTEGER NOT NULL DEFAULT 0,
        read_seq INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL,
        created_order INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS events (
        session_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        event_type TEXT NOT NULL,
        ts TEXT NOT NULL,
        data_json TEXT NOT NULL,
        PRIMARY KEY (session_id, seq),
        FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS artifacts (
        artifact_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        metadata_json TEXT NOT NULL,
        body BLOB NOT NULL,
        etag TEXT NOT NULL,
        FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS approvals (
        approval_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        request_json TEXT NOT NULL,
        expires_at_ms INTEGER NOT NULL,
        state TEXT NOT NULL,
        execution_model TEXT NOT NULL,
        resolved_option_id TEXT,
        resolved_by TEXT,
        resolved_at TEXT,
        FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS questions (
        question_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        request_json TEXT NOT NULL,
        state TEXT NOT NULL,
        answer_message_id TEXT,
        resolved_by TEXT,
        resolved_at TEXT,
        FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS single_use_grants (
        approval_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        tool_name TEXT NOT NULL,
        action_hash TEXT NOT NULL,
        consumed INTEGER NOT NULL DEFAULT 0,
        consumed_at TEXT,
        FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS push_subscriptions (
        subscription_id TEXT PRIMARY KEY,
        device_id TEXT NOT NULL,
        endpoint TEXT NOT NULL,
        p256dh TEXT NOT NULL,
        auth TEXT NOT NULL,
        expiration_time INTEGER,
        preview_key TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(device_id, endpoint),
        FOREIGN KEY (device_id) REFERENCES devices(device_id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS search_docs (
        doc_id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        ts TEXT NOT NULL,
        kind TEXT NOT NULL,
        message_id TEXT,
        role TEXT,
        artifact_id TEXT,
        body TEXT NOT NULL,
        UNIQUE(session_id, seq, kind),
        FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS run_traces (
        session_id TEXT NOT NULL,
        run_id TEXT NOT NULL,
        trace_json TEXT NOT NULL,
        PRIMARY KEY (session_id, run_id),
        FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_search_docs_session_msg
        ON search_docs(session_id, message_id);

      CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(
        body,
        content='search_docs',
        content_rowid='doc_id',
        tokenize='unicode61'
      );

      CREATE TRIGGER IF NOT EXISTS search_docs_ai AFTER INSERT ON search_docs BEGIN
        INSERT INTO search_fts(rowid, body) VALUES (new.doc_id, new.body);
      END;

      CREATE TRIGGER IF NOT EXISTS search_docs_ad AFTER DELETE ON search_docs BEGIN
        INSERT INTO search_fts(search_fts, rowid, body) VALUES ('delete', old.doc_id, old.body);
      END;

      CREATE TRIGGER IF NOT EXISTS search_docs_au AFTER UPDATE ON search_docs BEGIN
        INSERT INTO search_fts(search_fts, rowid, body) VALUES ('delete', old.doc_id, old.body);
        INSERT INTO search_fts(rowid, body) VALUES (new.doc_id, new.body);
      END;
    `);
    const existingCols = new Set(
      (this.db.query("PRAGMA table_info(sessions)").all() as Array<{ name: string }>).map(
        (c) => c.name,
      ),
    );
    const migrations: ReadonlyArray<[string, string]> = [
      ["archived", "ALTER TABLE sessions ADD COLUMN archived INTEGER NOT NULL DEFAULT 0"],
      ["archived_at", "ALTER TABLE sessions ADD COLUMN archived_at TEXT"],
      ["agent_json", "ALTER TABLE sessions ADD COLUMN agent_json TEXT"],
      ["context_json", "ALTER TABLE sessions ADD COLUMN context_json TEXT"],
      ["capabilities_json", "ALTER TABLE sessions ADD COLUMN capabilities_json TEXT"],
      ["commands_json", "ALTER TABLE sessions ADD COLUMN commands_json TEXT"],
      ["options_json", "ALTER TABLE sessions ADD COLUMN options_json TEXT"],
      ["custom_title", "ALTER TABLE sessions ADD COLUMN custom_title INTEGER NOT NULL DEFAULT 0"],
      ["derived_title", "ALTER TABLE sessions ADD COLUMN derived_title TEXT"],
      ["is_durable", "ALTER TABLE sessions ADD COLUMN is_durable INTEGER NOT NULL DEFAULT 0"],
    ];
    for (const [col, sql] of migrations) {
      if (!existingCols.has(col)) {
        this.db.exec(sql);
      }
    }
    this.backfillSearchIndexIfEmpty();
  }

  private backfillSearchIndexIfEmpty(): void {
    const docCount = (
      this.db.query("SELECT COUNT(*) AS count FROM search_docs").get() as { count: number }
    ).count;
    if (docCount > 0) {
      return;
    }
    const eventCount = (
      this.db.query("SELECT COUNT(*) AS count FROM events").get() as { count: number }
    ).count;
    if (eventCount === 0) {
      return;
    }

    const deletedRows = this.db
      .query("SELECT session_id, data_json FROM events WHERE event_type = 'message.deleted'")
      .all() as Array<{ session_id: string; data_json: string }>;
    const deletedKeys = new Set<string>();
    for (const row of deletedRows) {
      const parsed = JSON.parse(row.data_json) as Record<string, unknown>;
      if (typeof parsed.message_id === "string") {
        deletedKeys.add(`${row.session_id}:${parsed.message_id}`);
      }
    }

    const rows = this.db
      .query("SELECT session_id, seq, event_type, ts, data_json FROM events ORDER BY seq ASC")
      .all() as Array<{
      session_id: string;
      seq: number;
      event_type: DurableEventType;
      ts: string;
      data_json: string;
    }>;

    const insertDoc = this.db.query(
      `INSERT OR IGNORE INTO search_docs (
         session_id, seq, ts, kind, message_id, role, artifact_id, body
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    const txn = this.db.transaction(() => {
      for (const row of rows) {
        const data = JSON.parse(row.data_json) as unknown;
        const doc = extractSearchDoc(row.event_type, data);
        if (doc === null) continue;
        if (doc.message_id !== null && deletedKeys.has(`${row.session_id}:${doc.message_id}`)) {
          continue;
        }
        insertDoc.run(
          row.session_id,
          row.seq,
          row.ts,
          doc.kind,
          doc.message_id,
          doc.role,
          doc.artifact_id,
          doc.body,
        );
      }
    });
    txn();
  }

  close(): void {
    this.db.close();
  }

  /** Clear all session/event/artifact/approval/question state (used by `--reset` or scenario re-seed). */
  resetSessionState(): void {
    this.db.exec(`
      DELETE FROM run_traces;
      DELETE FROM search_docs;
      DELETE FROM single_use_grants;
      DELETE FROM questions;
      DELETE FROM approvals;
      DELETE FROM artifacts;
      DELETE FROM events;
      DELETE FROM sessions;
    `);
  }

  // -------------------------------------------------------------------------
  // Pairing codes (shared between CLI and running server via SQLite)
  // -------------------------------------------------------------------------

  async mintPairingCode(options: MintPairingCodeOptions = {}): Promise<MintedPairingCode> {
    const rawScopes = options.scopes ?? DEFAULT_PAIRING_SCOPES;
    if (rawScopes.length === 0) {
      throw new TypeError("Pairing code must carry at least one scope");
    }
    const uniqueScopes: Scope[] = [];
    for (const scope of rawScopes) {
      if (!VALID_SCOPES.has(scope)) {
        throw new TypeError(`Invalid USP scope: ${String(scope)}`);
      }
      if (!uniqueScopes.includes(scope)) {
        uniqueScopes.push(scope);
      }
    }

    const ttlMs = options.ttlMs ?? DEFAULT_PAIRING_CODE_TTL_MS;
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
      throw new RangeError(`ttlMs must be > 0, got ${String(ttlMs)}`);
    }

    const nowMs = options.now ?? Date.now();
    this.pruneExpiredPairingCodes(nowMs);

    const code = randomBase64Url(32);
    const codeHash = await sha256Hex(code);
    const expiresAtMs = nowMs + ttlMs;

    this.db
      .query(
        `INSERT INTO pairing_codes (code_hash, scopes_json, expires_at_ms, created_at_ms)
         VALUES (?, ?, ?, ?)`,
      )
      .run(codeHash, JSON.stringify(uniqueScopes), expiresAtMs, nowMs);

    return {
      code,
      scopes: uniqueScopes,
      expires_at: new Date(expiresAtMs).toISOString(),
      expires_at_ms: expiresAtMs,
      pair_fragment: `#pair=${code}`,
    };
  }

  /**
   * Atomically verify and consume a SQLite-persisted pairing code in constant time.
   * Uses `BEGIN IMMEDIATE` so concurrent exchanges cannot both consume the same code.
   */
  async consumePairingCode(code: string, nowMs = Date.now()): Promise<ConsumedPairingCode | null> {
    const candidateHash = await sha256Hex(code);

    const txn = this.db.transaction((): ConsumedPairingCode | null => {
      const rows = this.db
        .query("SELECT code_hash, scopes_json, expires_at_ms FROM pairing_codes")
        .all() as Array<{
        code_hash: string;
        scopes_json: string;
        expires_at_ms: number;
      }>;

      let matched: { code_hash: string; scopes_json: string; expires_at_ms: number } | null = null;
      for (const row of rows) {
        if (constantTimeEqual(row.code_hash, candidateHash)) {
          matched = row;
        }
      }

      if (matched === null) {
        return null;
      }

      this.db.query("DELETE FROM pairing_codes WHERE code_hash = ?").run(matched.code_hash);
      if (nowMs >= matched.expires_at_ms) {
        return null;
      }

      return {
        scopes: parseScopesJson(matched.scopes_json),
        expires_at_ms: matched.expires_at_ms,
      };
    });

    return txn.immediate();
  }

  pruneExpiredPairingCodes(nowMs = Date.now()): number {
    const result = this.db.query("DELETE FROM pairing_codes WHERE expires_at_ms <= ?").run(nowMs);
    return result.changes;
  }

  // -------------------------------------------------------------------------
  // Sessions & durable events
  // -------------------------------------------------------------------------

  saveSession(session: StoredSessionRow): void {
    const existing = this.db
      .query("SELECT created_order FROM sessions WHERE id = ?")
      .get(session.id) as { created_order: number } | null;

    const archived = session.archived === true ? 1 : 0;
    const isDurable = session.is_durable === true ? 1 : 0;
    const archivedAt = session.archived === true ? (session.archived_at ?? null) : null;
    const agentJson = session.agent !== undefined ? JSON.stringify(session.agent) : null;
    const contextJson = session.context !== undefined ? JSON.stringify(session.context) : null;
    const capabilitiesJson =
      session.capabilities !== undefined ? JSON.stringify(session.capabilities) : null;
    const commandsJson = session.commands !== undefined ? JSON.stringify(session.commands) : null;
    const optionsJson = session.options !== undefined ? JSON.stringify(session.options) : null;
    const customTitleParam =
      session.custom_title === undefined ? null : session.custom_title ? 1 : 0;
    const derivedTitleParam = session.derived_title ?? null;

    if (existing !== null) {
      this.db
        .query(
          `UPDATE sessions
           SET title = ?, custom_title = COALESCE(?, custom_title),
               derived_title = COALESCE(?, derived_title),
               status = ?, is_default = ?, is_durable = ?, archived = ?, archived_at = ?,
               agent_json = ?, context_json = ?, capabilities_json = ?, commands_json = ?,
               options_json = COALESCE(?, options_json), epoch = ?,
               last_seq = ?, read_seq = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          session.title,
          customTitleParam,
          derivedTitleParam,
          session.status,
          session.is_default ? 1 : 0,
          isDurable,
          archived,
          archivedAt,
          agentJson,
          contextJson,
          capabilitiesJson,
          commandsJson,
          optionsJson,
          session.epoch,
          session.last_seq,
          session.read_seq,
          session.updated_at,
          session.id,
        );
      return;
    }

    const orderRow = this.db
      .query("SELECT COALESCE(MAX(created_order), 0) + 1 AS next_order FROM sessions")
      .get() as { next_order: number };

    this.db
      .query(
        `INSERT INTO sessions (
           id, title, custom_title, derived_title, status, is_default, is_durable, archived, archived_at,
           agent_json, context_json, capabilities_json, commands_json, options_json,
           epoch, last_seq, read_seq, updated_at, created_order
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        session.id,
        session.title,
        session.custom_title === true ? 1 : 0,
        session.derived_title ?? session.title,
        session.status,
        session.is_default ? 1 : 0,
        isDurable,
        archived,
        archivedAt,
        agentJson,
        contextJson,
        capabilitiesJson,
        commandsJson,
        optionsJson,
        session.epoch,
        session.last_seq,
        session.read_seq,
        session.updated_at,
        orderRow.next_order,
      );
  }

  getSessionDerivedTitle(sessionId: string): string | null {
    const row = this.db.query("SELECT derived_title FROM sessions WHERE id = ?").get(sessionId) as {
      derived_title: string | null;
    } | null;
    const trimmed = row?.derived_title?.trim();
    return trimmed && trimmed.length > 0 ? trimmed : null;
  }

  deleteSession(sessionId: string): boolean {
    const result = this.db.query("DELETE FROM sessions WHERE id = ?").run(sessionId);
    return result.changes > 0;
  }

  listSessions(): StoredSessionRow[] {
    const rows = this.db
      .query(
        `SELECT id, title, custom_title, derived_title, status, is_default, is_durable, archived, archived_at,
                agent_json, context_json, capabilities_json, commands_json, options_json,
                epoch, last_seq, read_seq, updated_at
         FROM sessions
         ORDER BY created_order ASC`,
      )
      .all() as Array<{
      id: string;
      title: string;
      custom_title: number;
      derived_title: string | null;
      status: SessionStatus;
      is_default: number;
      is_durable: number;
      archived: number;
      archived_at: string | null;
      agent_json: string | null;
      context_json: string | null;
      capabilities_json: string | null;
      commands_json: string | null;
      options_json: string | null;
      epoch: string;
      last_seq: number;
      read_seq: number;
      updated_at: string;
    }>;

    return rows.map((row) => ({
      id: row.id,
      title: row.title,
      custom_title: row.custom_title === 1,
      derived_title: row.derived_title ?? undefined,
      status: row.status,
      is_default: row.is_default === 1,
      is_durable: row.is_durable === 1,
      archived: row.archived === 1,
      archived_at: row.archived_at,
      agent: row.agent_json !== null ? (JSON.parse(row.agent_json) as AgentIdentity) : undefined,
      context:
        row.context_json !== null
          ? (JSON.parse(row.context_json) as SessionContextEntry[])
          : undefined,
      capabilities:
        row.capabilities_json !== null
          ? (JSON.parse(row.capabilities_json) as SessionCapabilitiesOverride)
          : undefined,
      commands:
        row.commands_json !== null ? (JSON.parse(row.commands_json) as CommandInfo[]) : undefined,
      options:
        row.options_json !== null
          ? (JSON.parse(row.options_json) as Record<string, SessionOptionValue>)
          : undefined,
      epoch: row.epoch,
      last_seq: row.last_seq,
      read_seq: row.read_seq,
      updated_at: row.updated_at,
    }));
  }

  updateSessionReadSeq(sessionId: string, readSeq: number): void {
    this.db.query("UPDATE sessions SET read_seq = ? WHERE id = ?").run(readSeq, sessionId);
  }

  updateSessionOptions(sessionId: string, options: Record<string, SessionOptionValue>): void {
    this.db
      .query("UPDATE sessions SET options_json = ? WHERE id = ?")
      .run(JSON.stringify(options), sessionId);
  }

  appendEvent(
    sessionId: string,
    seq: number,
    eventType: DurableEventType,
    ts: string,
    data: unknown,
    status: SessionStatus,
  ): void {
    const txn = this.db.transaction(() => {
      this.db
        .query(
          `INSERT INTO events (session_id, seq, event_type, ts, data_json)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run(sessionId, seq, eventType, ts, JSON.stringify(data));
      this.db
        .query("UPDATE sessions SET last_seq = ?, updated_at = ?, status = ? WHERE id = ?")
        .run(seq, ts, status, sessionId);

      if (eventType === "message.deleted") {
        const messageId =
          typeof data === "object" &&
          data !== null &&
          typeof (data as Record<string, unknown>).message_id === "string"
            ? ((data as Record<string, unknown>).message_id as string)
            : null;
        if (messageId !== null) {
          this.db
            .query("DELETE FROM search_docs WHERE session_id = ? AND message_id = ?")
            .run(sessionId, messageId);
        }
      } else {
        const doc = extractSearchDoc(eventType, data);
        if (doc !== null) {
          this.db
            .query(
              `INSERT OR REPLACE INTO search_docs (
                 session_id, seq, ts, kind, message_id, role, artifact_id, body
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(sessionId, seq, ts, doc.kind, doc.message_id, doc.role, doc.artifact_id, doc.body);
        }
      }
    });
    txn();
  }

  /**
   * Search indexed durable message text, artifact titles, and activity summaries via SQLite FTS5.
   * Deleted messages (and their exclusive artifacts) are removed from `search_docs` on delete and
   * never match. Results page deterministically newest-first with an opaque cursor.
   */
  searchHistory(options: {
    query: string;
    sessionId?: string;
    limit?: number;
    cursor?: string;
  }): SearchResponse {
    const limit = Math.max(1, Math.min(SEARCH_LIMIT_MAX, options.limit ?? SEARCH_LIMIT_DEFAULT));
    const decodedCursor =
      options.cursor !== undefined ? decodeSearchCursor(options.cursor) : undefined;
    if (options.cursor !== undefined && decodedCursor === null) {
      throw new InvalidSearchCursorError();
    }

    const ftsQuery = buildFts5Query(options.query);
    if (ftsQuery === null) {
      return { matches: [], has_more: false };
    }

    const sessionId = options.sessionId ?? null;
    const cursorTs = decodedCursor?.ts ?? null;
    const cursorSessionId = decodedCursor?.session_id ?? null;
    const cursorSeq = decodedCursor?.seq ?? null;
    const cursorDocId = decodedCursor?.doc_id ?? null;

    const rows = this.db
      .query(
        `SELECT
           d.doc_id,
           d.session_id,
           s.title AS session_title,
           d.seq,
           d.ts,
           d.kind,
           d.message_id,
           d.role,
           d.artifact_id,
           snippet(search_fts, 0, '', '', '…', 28) AS raw_snippet
         FROM search_fts
         JOIN search_docs d ON d.doc_id = search_fts.rowid
         JOIN sessions s ON s.id = d.session_id
         WHERE search_fts MATCH ?
           AND (? IS NULL OR d.session_id = ?)
           AND (
             ? IS NULL OR (
               d.ts < ?
               OR (d.ts = ? AND d.session_id > ?)
               OR (d.ts = ? AND d.session_id = ? AND d.seq < ?)
               OR (d.ts = ? AND d.session_id = ? AND d.seq = ? AND d.doc_id < ?)
             )
           )
         ORDER BY d.ts DESC, d.session_id ASC, d.seq DESC, d.doc_id DESC
         LIMIT ?`,
      )
      .all(
        ftsQuery,
        sessionId,
        sessionId,
        cursorTs,
        cursorTs,
        cursorTs,
        cursorSessionId,
        cursorTs,
        cursorSessionId,
        cursorSeq,
        cursorTs,
        cursorSessionId,
        cursorSeq,
        cursorDocId,
        limit + 1,
      ) as Array<{
      doc_id: number;
      session_id: string;
      session_title: string;
      seq: number;
      ts: string;
      kind: SearchMatchKind;
      message_id: string | null;
      role: MessageRole | null;
      artifact_id: string | null;
      raw_snippet: string;
    }>;

    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;

    const matches: SearchMatch[] = pageRows.map((row) => ({
      session_id: row.session_id,
      session_title: row.session_title,
      seq: row.seq,
      ts: row.ts,
      kind: row.kind,
      ...(row.message_id !== null ? { message_id: row.message_id } : {}),
      ...(row.role !== null ? { role: row.role } : {}),
      ...(row.artifact_id !== null ? { artifact_id: row.artifact_id } : {}),
      snippet: boundPlainSnippet(row.raw_snippet),
    }));

    const lastRow = pageRows.at(-1);
    return {
      matches,
      has_more: hasMore,
      ...(hasMore && lastRow !== undefined
        ? {
            next_cursor: encodeSearchCursor({
              ts: lastRow.ts,
              session_id: lastRow.session_id,
              seq: lastRow.seq,
              doc_id: lastRow.doc_id,
            }),
          }
        : {}),
    };
  }

  listEvents(sessionId: string): DurableEventEnvelope[] {
    const rows = this.db
      .query(
        `SELECT event_type, data_json
         FROM events
         WHERE session_id = ?
         ORDER BY seq ASC`,
      )
      .all(sessionId) as Array<{ event_type: string; data_json: string }>;

    return rows.map((row) => ({
      event: row.event_type,
      data: JSON.parse(row.data_json),
    })) as DurableEventEnvelope[];
  }

  // -------------------------------------------------------------------------
  // Artifacts
  // -------------------------------------------------------------------------

  async saveArtifact(
    sessionId: string,
    metadata: ArtifactMetadata,
    body: Uint8Array,
  ): Promise<StoredArtifact> {
    const hash = await sha256Hex(body);
    const etag = `"sha256-${hash.slice(0, 32)}"`;
    this.db
      .query(
        `INSERT INTO artifacts (artifact_id, session_id, metadata_json, body, etag)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(artifact_id) DO UPDATE SET
           metadata_json = excluded.metadata_json,
           body = excluded.body,
           etag = excluded.etag`,
      )
      .run(metadata.artifact_id, sessionId, JSON.stringify(metadata), body, etag);
    return { metadata, body, etag };
  }

  getArtifact(artifactId: string): StoredArtifact | null {
    const row = this.db
      .query(
        `SELECT metadata_json, body, etag
         FROM artifacts
         WHERE artifact_id = ?`,
      )
      .get(artifactId) as {
      metadata_json: string;
      body: Uint8Array;
      etag: string;
    } | null;

    if (row === null) {
      return null;
    }
    return {
      metadata: JSON.parse(row.metadata_json) as ArtifactMetadata,
      body: row.body instanceof Uint8Array ? row.body : new Uint8Array(row.body),
      etag: row.etag,
    };
  }

  // -------------------------------------------------------------------------
  // Approvals & single-use grants
  // -------------------------------------------------------------------------

  saveApproval(approval: StoredApproval): void {
    this.db
      .query(
        `INSERT INTO approvals (
           approval_id, session_id, request_json, expires_at_ms, state,
           execution_model, resolved_option_id, resolved_by, resolved_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(approval_id) DO UPDATE SET
           state = excluded.state,
           resolved_option_id = excluded.resolved_option_id,
           resolved_by = excluded.resolved_by,
           resolved_at = excluded.resolved_at`,
      )
      .run(
        approval.request.approval_id,
        approval.request.session_id,
        JSON.stringify(approval.request),
        approval.expires_at_ms,
        approval.state,
        approval.execution_model,
        approval.resolved_option_id,
        approval.resolved_by,
        approval.resolved_at,
      );
  }

  getApproval(approvalId: string): StoredApproval | null {
    const row = this.db
      .query(
        `SELECT request_json, expires_at_ms, state, execution_model,
                resolved_option_id, resolved_by, resolved_at
         FROM approvals
         WHERE approval_id = ?`,
      )
      .get(approvalId) as {
      request_json: string;
      expires_at_ms: number;
      state: StoredApproval["state"];
      execution_model: ApprovalExecutionModel;
      resolved_option_id: string | null;
      resolved_by: string | null;
      resolved_at: string | null;
    } | null;

    if (row === null) {
      return null;
    }
    return {
      request: JSON.parse(row.request_json) as ApprovalRequest,
      expires_at_ms: row.expires_at_ms,
      state: row.state,
      execution_model: row.execution_model,
      resolved_option_id: row.resolved_option_id,
      resolved_by: row.resolved_by,
      resolved_at: row.resolved_at,
    };
  }

  listPendingApprovals(): StoredApproval[] {
    const rows = this.db
      .query(
        `SELECT request_json, expires_at_ms, state, execution_model,
                resolved_option_id, resolved_by, resolved_at
         FROM approvals
         WHERE state = 'pending'`,
      )
      .all() as Array<{
      request_json: string;
      expires_at_ms: number;
      state: StoredApproval["state"];
      execution_model: ApprovalExecutionModel;
      resolved_option_id: string | null;
      resolved_by: string | null;
      resolved_at: string | null;
    }>;

    return rows.map((row) => ({
      request: JSON.parse(row.request_json) as ApprovalRequest,
      expires_at_ms: row.expires_at_ms,
      state: row.state,
      execution_model: row.execution_model,
      resolved_option_id: row.resolved_option_id,
      resolved_by: row.resolved_by,
      resolved_at: row.resolved_at,
    }));
  }

  recordSingleUseGrant(grant: Omit<SingleUseGrant, "consumed" | "consumed_at">): void {
    this.db
      .query(
        `INSERT INTO single_use_grants (
           approval_id, session_id, tool_name, action_hash, consumed, consumed_at
         ) VALUES (?, ?, ?, ?, 0, NULL)
         ON CONFLICT(approval_id) DO NOTHING`,
      )
      .run(grant.approval_id, grant.session_id, grant.tool_name, grant.action_hash);
  }

  /** Atomically consume a single-use grant if and only if it matches `action_hash` and is unused. */
  consumeSingleUseGrant(
    approvalId: string,
    actionHash: string,
    consumedAt: string,
  ): SingleUseGrant | null {
    const txn = this.db.transaction((): SingleUseGrant | null => {
      const row = this.db
        .query(
          `SELECT approval_id, session_id, tool_name, action_hash, consumed, consumed_at
           FROM single_use_grants
           WHERE approval_id = ?`,
        )
        .get(approvalId) as {
        approval_id: string;
        session_id: string;
        tool_name: string;
        action_hash: string;
        consumed: number;
        consumed_at: string | null;
      } | null;

      if (row === null || row.consumed !== 0) {
        return null;
      }
      if (!constantTimeEqual(row.action_hash, actionHash)) {
        return null;
      }

      this.db
        .query("UPDATE single_use_grants SET consumed = 1, consumed_at = ? WHERE approval_id = ?")
        .run(consumedAt, approvalId);

      return {
        approval_id: row.approval_id,
        session_id: row.session_id,
        tool_name: row.tool_name,
        action_hash: row.action_hash,
        consumed: true,
        consumed_at: consumedAt,
      };
    });
    return txn.immediate();
  }

  getSingleUseGrant(approvalId: string): SingleUseGrant | null {
    const row = this.db
      .query(
        `SELECT approval_id, session_id, tool_name, action_hash, consumed, consumed_at
         FROM single_use_grants
         WHERE approval_id = ?`,
      )
      .get(approvalId) as {
      approval_id: string;
      session_id: string;
      tool_name: string;
      action_hash: string;
      consumed: number;
      consumed_at: string | null;
    } | null;

    if (row === null) {
      return null;
    }
    return {
      approval_id: row.approval_id,
      session_id: row.session_id,
      tool_name: row.tool_name,
      action_hash: row.action_hash,
      consumed: row.consumed === 1,
      consumed_at: row.consumed_at,
    };
  }

  // -------------------------------------------------------------------------
  // Questions
  // -------------------------------------------------------------------------

  saveQuestion(question: StoredQuestion): void {
    this.db
      .query(
        `INSERT INTO questions (
           question_id, session_id, request_json, state,
           answer_message_id, resolved_by, resolved_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(question_id) DO UPDATE SET
           state = excluded.state,
           answer_message_id = excluded.answer_message_id,
           resolved_by = excluded.resolved_by,
           resolved_at = excluded.resolved_at`,
      )
      .run(
        question.request.question_id,
        question.request.session_id,
        JSON.stringify(question.request),
        question.state,
        question.answer_message_id,
        question.resolved_by,
        question.resolved_at,
      );
  }

  getQuestion(questionId: string): StoredQuestion | null {
    const row = this.db
      .query(
        `SELECT request_json, state, answer_message_id, resolved_by, resolved_at
         FROM questions
         WHERE question_id = ?`,
      )
      .get(questionId) as {
      request_json: string;
      state: StoredQuestion["state"];
      answer_message_id: string | null;
      resolved_by: string | null;
      resolved_at: string | null;
    } | null;

    if (row === null) {
      return null;
    }
    return {
      request: JSON.parse(row.request_json) as QuestionRequest,
      state: row.state,
      answer_message_id: row.answer_message_id,
      resolved_by: row.resolved_by,
      resolved_at: row.resolved_at,
    };
  }

  // -------------------------------------------------------------------------
  // Run traces
  // -------------------------------------------------------------------------

  saveRunTrace(sessionId: string, trace: RunTraceResponse): void {
    this.db
      .query(
        `INSERT INTO run_traces (session_id, run_id, trace_json)
         VALUES (?, ?, ?)
         ON CONFLICT(session_id, run_id) DO UPDATE SET
           trace_json = excluded.trace_json`,
      )
      .run(sessionId, trace.run_id, JSON.stringify(trace));
  }

  getRunTrace(sessionId: string, runId: string): RunTraceResponse | null {
    const row = this.db
      .query(
        `SELECT trace_json
         FROM run_traces
         WHERE session_id = ? AND run_id = ?`,
      )
      .get(sessionId, runId) as { trace_json: string } | null;

    if (row === null) {
      return null;
    }
    return JSON.parse(row.trace_json) as RunTraceResponse;
  }

  // -------------------------------------------------------------------------
  // Usage summary
  // -------------------------------------------------------------------------

  /**
   * Aggregate the `run.finished.usage` of every retained session over the inclusive UTC day
   * range `[from, to]` (`YYYY-MM-DD`). Each run counts as one model request. Metadata only.
   */
  getUsageSummary(from: string, to: string): UsageSummaryResponse {
    const rows = this.db
      .query(
        `SELECT e.session_id, substr(e.ts, 1, 10) AS day, e.data_json, s.title
         FROM events e
         JOIN sessions s ON s.id = e.session_id
         WHERE e.event_type = 'run.finished' AND substr(e.ts, 1, 10) BETWEEN ? AND ?
         ORDER BY e.ts ASC, e.session_id ASC, e.seq ASC`,
      )
      .all(from, to) as Array<{
      session_id: string;
      day: string;
      data_json: string;
      title: string;
    }>;

    const totals: UsageTotals = {};
    const days = new Map<string, UsageTotals>();
    const models = new Map<string, UsageGroupRow>();
    const sessions = new Map<string, UsageGroupRow>();
    for (const row of rows) {
      const usage = (JSON.parse(row.data_json) as { usage?: RunUsage }).usage ?? {};
      const modelId = usage.model_id ?? "unknown";
      let model = models.get(modelId);
      if (model === undefined) {
        model = { key: modelId };
        models.set(modelId, model);
      }
      let session = sessions.get(row.session_id);
      if (session === undefined) {
        session = { key: row.session_id, label: row.title, session_id: row.session_id };
        sessions.set(row.session_id, session);
      }
      let day = days.get(row.day);
      if (day === undefined) {
        day = {};
        days.set(row.day, day);
      }
      for (const target of [totals, day, model, session]) {
        addRunUsage(target, usage);
      }
    }

    const observed = Object.keys(totals) as Array<keyof UsageTotals>;
    const dayRows: UsageSummaryResponse["days"] = [];
    for (
      let ms = Date.parse(`${from}T00:00:00Z`);
      ms <= Date.parse(`${to}T00:00:00Z`);
      ms += DAY_MS
    ) {
      const date = new Date(ms).toISOString().slice(0, 10);
      const day = days.get(date) ?? {};
      const filled: UsageTotals = {};
      for (const key of observed) {
        filled[key] = day[key] ?? 0;
      }
      dayRows.push({ date, ...filled, runs: day.runs ?? 0, requests: day.requests ?? 0 });
    }

    return {
      from,
      to,
      totals: { ...totals, runs: totals.runs ?? 0, requests: totals.requests ?? 0 },
      days: dayRows,
      groups: [rankedUsageGroup("model", models), rankedUsageGroup("session", sessions)],
    };
  }
}

const DAY_MS = 86_400_000;

const SUMMED_USAGE_FIELDS = [
  "input_tokens",
  "output_tokens",
  "cache_read_tokens",
  "cache_write_tokens",
  "cost_usd",
] as const;

function addRunUsage(target: UsageTotals, usage: RunUsage): void {
  for (const field of SUMMED_USAGE_FIELDS) {
    const value = usage[field];
    if (value !== undefined) {
      target[field] = (target[field] ?? 0) + value;
    }
  }
  target.runs = (target.runs ?? 0) + 1;
  target.requests = (target.requests ?? 0) + 1;
}

function usageTokens(row: UsageTotals): number {
  return (
    (row.input_tokens ?? 0) +
    (row.output_tokens ?? 0) +
    (row.cache_read_tokens ?? 0) +
    (row.cache_write_tokens ?? 0)
  );
}

/** Rank rows by cost, then tokens (then key for determinism) and cut at the protocol row cap. */
function rankedUsageGroup(dimension: string, rows: Map<string, UsageGroupRow>): UsageGroup {
  const ranked = [...rows.values()].sort(
    (a, b) =>
      (b.cost_usd ?? 0) - (a.cost_usd ?? 0) ||
      usageTokens(b) - usageTokens(a) ||
      a.key.localeCompare(b.key),
  );
  return {
    dimension,
    rows: ranked.slice(0, USAGE_SUMMARY_GROUP_ROWS_MAX),
    truncated: ranked.length > USAGE_SUMMARY_GROUP_ROWS_MAX,
  };
}
