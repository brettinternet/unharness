import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type {
  AgentIdentity,
  ArtifactMetadata,
  CommandInfo,
  DurableEventEnvelope,
  DurableEventType,
  RunTraceResponse,
  RunUsage,
  Scope,
  SessionCapabilitiesOverride,
  SessionContextEntry,
  SessionOption,
  SessionStatus,
  UsageGroup,
  UsageGroupRow,
  UsageSummaryResponse,
  UsageTotals,
} from "@unharness/protocol";
import { USAGE_SUMMARY_DAYS_MAX, USAGE_SUMMARY_GROUP_ROWS_MAX } from "@unharness/protocol";
import {
  ALL_SCOPES,
  constantTimeEqual,
  type DeviceRecord,
  type DeviceStore,
  type PairingCodeRecord,
  type PairingCodeStore,
  type PushSubscriptionRecord,
  type PushSubscriptionStore,
} from "@unharness/protocol/server";

const DAY_MS = 86_400_000;
const UNKNOWN_MODEL = "unknown";

/** Summed rollup columns; NULL means the field was never observed. */
const USAGE_TOTAL_COLUMNS = `
  SUM(input_tokens) AS input_tokens,
  SUM(output_tokens) AS output_tokens,
  SUM(cache_read_tokens) AS cache_read_tokens,
  SUM(cache_write_tokens) AS cache_write_tokens,
  SUM(cost_usd) AS cost_usd,
  SUM(runs) AS runs`;

/** Rank by cost, then total tokens, then key for determinism. */
const USAGE_RANK_ORDER = `
  COALESCE(SUM(cost_usd), 0) DESC,
  COALESCE(SUM(input_tokens), 0) + COALESCE(SUM(output_tokens), 0)
    + COALESCE(SUM(cache_read_tokens), 0) + COALESCE(SUM(cache_write_tokens), 0) DESC,
  key ASC`;

type UsageTotalsRow = Record<keyof Omit<UsageTotals, "requests">, number | null>;

function usageTotals(row: UsageTotalsRow): UsageTotals {
  const totals: UsageTotals = {};
  for (const [field, value] of Object.entries(row) as Array<[keyof UsageTotalsRow, unknown]>) {
    if (typeof value === "number") {
      totals[field] = value;
    }
  }
  return totals;
}

function utcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

const VALID_SCOPES = new Set<string>(ALL_SCOPES);

export interface StoredBridgeSession {
  id: string;
  title: string;
  custom_title?: boolean;
  derived_title?: string | null;
  status: SessionStatus;
  archived: boolean;
  archived_at: string | null;
  agent: AgentIdentity;
  root_id: string;
  cwd: string;
  native_session_id: string | null;
  native_cursor_id: string | null;
  context: SessionContextEntry[];
  capabilities: SessionCapabilitiesOverride | null;
  commands: CommandInfo[];
  options: SessionOption[];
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

export interface QueuedFollowUp {
  id: number;
  session_id: string;
  message_id: string;
  idempotency_key: string;
  text: string;
  status: "queued" | "dispatched" | "canceled";
  created_at: string;
}

function parseScopes(raw: string): Scope[] {
  const parsed = JSON.parse(raw) as unknown;
  if (!Array.isArray(parsed)) {
    return [];
  }
  return parsed.filter((item): item is Scope => typeof item === "string" && VALID_SCOPES.has(item));
}

function parseJson<T>(raw: string | null, fallback: T): T {
  if (raw === null || raw.length === 0) {
    return fallback;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export class BridgeStore {
  readonly db: Database;

  constructor(dbPath: string) {
    if (dbPath !== ":memory:") {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new Database(dbPath, { create: true });
    this.db.run("PRAGMA journal_mode = WAL;");
    this.db.run("PRAGMA foreign_keys = ON;");
    this.migrate();
  }

  private migrate(): void {
    this.db.run(`
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        custom_title INTEGER NOT NULL DEFAULT 0,
        derived_title TEXT,
        status TEXT NOT NULL DEFAULT 'idle',
        archived INTEGER NOT NULL DEFAULT 0,
        archived_at TEXT,
        agent_id TEXT NOT NULL,
        agent_label TEXT NOT NULL,
        root_id TEXT NOT NULL,
        cwd TEXT NOT NULL,
        native_session_id TEXT,
        native_cursor_id TEXT,
        context_json TEXT NOT NULL DEFAULT '[]',
        capabilities_json TEXT,
        commands_json TEXT NOT NULL DEFAULT '[]',
        options_json TEXT NOT NULL DEFAULT '[]',
        epoch TEXT NOT NULL,
        last_seq INTEGER NOT NULL DEFAULT 0,
        read_seq INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_sessions_native
        ON sessions (agent_id, native_session_id);

      CREATE TABLE IF NOT EXISTS events (
        session_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        event_type TEXT NOT NULL,
        ts TEXT NOT NULL,
        data_json TEXT NOT NULL,
        native_event_key TEXT,
        PRIMARY KEY (session_id, seq),
        FOREIGN KEY (session_id) REFERENCES sessions (id) ON DELETE CASCADE
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_events_native_key
        ON events (session_id, native_event_key)
        WHERE native_event_key IS NOT NULL;

      CREATE TABLE IF NOT EXISTS artifacts (
        artifact_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        metadata_json TEXT NOT NULL,
        body BLOB NOT NULL,
        etag TEXT NOT NULL,
        FOREIGN KEY (session_id) REFERENCES sessions (id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS run_traces (
        session_id TEXT NOT NULL,
        run_id TEXT NOT NULL,
        trace_id TEXT NOT NULL,
        truncated INTEGER NOT NULL DEFAULT 0,
        spans_json TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (session_id, run_id),
        FOREIGN KEY (session_id) REFERENCES sessions (id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS follow_up_queue (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        message_id TEXT NOT NULL UNIQUE,
        idempotency_key TEXT NOT NULL,
        text TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued',
        created_at TEXT NOT NULL,
        FOREIGN KEY (session_id) REFERENCES sessions (id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_follow_up_session_status
        ON follow_up_queue (session_id, status, id);

      CREATE TABLE IF NOT EXISTS devices (
        device_id TEXT PRIMARY KEY,
        device_name TEXT NOT NULL,
        token_hash TEXT NOT NULL,
        scopes_json TEXT NOT NULL,
        credential TEXT NOT NULL,
        created_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        revoked_at TEXT
      );

      CREATE TABLE IF NOT EXISTS pairing_codes (
        code_hash TEXT PRIMARY KEY,
        scopes_json TEXT NOT NULL,
        expires_at_ms INTEGER NOT NULL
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
        UNIQUE (device_id, endpoint)
      );

      -- Per-UTC-day usage rollup. No foreign key: totals survive session deletion.
      CREATE TABLE IF NOT EXISTS usage_rollup (
        day TEXT NOT NULL,
        session_id TEXT NOT NULL,
        model TEXT NOT NULL,
        input_tokens INTEGER,
        output_tokens INTEGER,
        cache_read_tokens INTEGER,
        cache_write_tokens INTEGER,
        cost_usd REAL,
        runs INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (day, session_id, model)
      );
    `);

    const sessionCols = new Set(
      (this.db.query("PRAGMA table_info(sessions)").all() as Array<{ name: string }>).map(
        (c) => c.name,
      ),
    );
    if (!sessionCols.has("custom_title")) {
      this.db.run("ALTER TABLE sessions ADD COLUMN custom_title INTEGER NOT NULL DEFAULT 0;");
    }
    if (!sessionCols.has("derived_title")) {
      this.db.run("ALTER TABLE sessions ADD COLUMN derived_title TEXT;");
    }
  }

  close(): void {
    this.db.close();
  }

  // ---------------------------------------------------------------------------
  // Sessions
  // ---------------------------------------------------------------------------

  saveSession(session: StoredBridgeSession): void {
    this.db
      .query(
        `
      INSERT INTO sessions (
        id, title, custom_title, derived_title, status, archived, archived_at,
        agent_id, agent_label, root_id, cwd,
        native_session_id, native_cursor_id,
        context_json, capabilities_json, commands_json, options_json,
        epoch, last_seq, read_seq, updated_at
      ) VALUES (
        $id, $title, $custom_title, $derived_title, $status, $archived, $archived_at,
        $agent_id, $agent_label, $root_id, $cwd,
        $native_session_id, $native_cursor_id,
        $context_json, $capabilities_json, $commands_json, $options_json,
        $epoch, $last_seq, $read_seq, $updated_at
      )
      ON CONFLICT(id) DO UPDATE SET
        title = excluded.title,
        custom_title = excluded.custom_title,
        derived_title = COALESCE(excluded.derived_title, sessions.derived_title),
        status = excluded.status,
        archived = excluded.archived,
        archived_at = excluded.archived_at,
        agent_id = excluded.agent_id,
        agent_label = excluded.agent_label,
        root_id = excluded.root_id,
        cwd = excluded.cwd,
        native_session_id = excluded.native_session_id,
        native_cursor_id = excluded.native_cursor_id,
        context_json = excluded.context_json,
        capabilities_json = excluded.capabilities_json,
        commands_json = excluded.commands_json,
        options_json = excluded.options_json,
        epoch = excluded.epoch,
        last_seq = excluded.last_seq,
        read_seq = excluded.read_seq,
        updated_at = excluded.updated_at
    `,
      )
      .run({
        $id: session.id,
        $title: session.title,
        $custom_title: session.custom_title === true ? 1 : 0,
        $derived_title: session.derived_title ?? null,
        $status: session.status,
        $archived: session.archived ? 1 : 0,
        $archived_at: session.archived_at,
        $agent_id: session.agent.id,
        $agent_label: session.agent.label,
        $root_id: session.root_id,
        $cwd: session.cwd,
        $native_session_id: session.native_session_id,
        $native_cursor_id: session.native_cursor_id,
        $context_json: JSON.stringify(session.context),
        $capabilities_json:
          session.capabilities !== null ? JSON.stringify(session.capabilities) : null,
        $commands_json: JSON.stringify(session.commands),
        $options_json: JSON.stringify(session.options),
        $epoch: session.epoch,
        $last_seq: session.last_seq,
        $read_seq: session.read_seq,
        $updated_at: session.updated_at,
      });
  }

  private mapSessionRow(row: Record<string, unknown>): StoredBridgeSession {
    return {
      id: String(row.id),
      title: String(row.title),
      custom_title: Number(row.custom_title ?? 0) === 1,
      derived_title: row.derived_title == null ? null : String(row.derived_title),
      status: String(row.status) as SessionStatus,
      archived: Number(row.archived) === 1,
      archived_at: row.archived_at === null ? null : String(row.archived_at),
      agent: {
        id: String(row.agent_id),
        label: String(row.agent_label),
      },
      root_id: String(row.root_id),
      cwd: String(row.cwd),
      native_session_id: row.native_session_id === null ? null : String(row.native_session_id),
      native_cursor_id: row.native_cursor_id === null ? null : String(row.native_cursor_id),
      context: parseJson<SessionContextEntry[]>(String(row.context_json ?? "[]"), []),
      capabilities: parseJson<SessionCapabilitiesOverride | null>(
        row.capabilities_json === null ? null : String(row.capabilities_json),
        null,
      ),
      commands: parseJson<CommandInfo[]>(String(row.commands_json ?? "[]"), []),
      options: parseJson<SessionOption[]>(String(row.options_json ?? "[]"), []),
      epoch: String(row.epoch),
      last_seq: Number(row.last_seq),
      read_seq: Number(row.read_seq),
      updated_at: String(row.updated_at),
    };
  }

  getSession(sessionId: string): StoredBridgeSession | null {
    const row = this.db.query("SELECT * FROM sessions WHERE id = ?").get(sessionId) as Record<
      string,
      unknown
    > | null;
    return row === null ? null : this.mapSessionRow(row);
  }

  findSessionByNativeId(agentId: string, nativeSessionId: string): StoredBridgeSession | null {
    const row = this.db
      .query("SELECT * FROM sessions WHERE agent_id = ? AND native_session_id = ?")
      .get(agentId, nativeSessionId) as Record<string, unknown> | null;
    return row === null ? null : this.mapSessionRow(row);
  }

  listSessions(): StoredBridgeSession[] {
    const rows = this.db.query("SELECT * FROM sessions ORDER BY updated_at DESC").all() as Array<
      Record<string, unknown>
    >;
    return rows.map((row) => this.mapSessionRow(row));
  }

  updateSessionCursor(sessionId: string, nativeCursorId: string): void {
    this.db
      .query("UPDATE sessions SET native_cursor_id = ? WHERE id = ?")
      .run(nativeCursorId, sessionId);
  }

  updateReadSeq(sessionId: string, readSeq: number): void {
    this.db
      .query("UPDATE sessions SET read_seq = MAX(read_seq, ?) WHERE id = ?")
      .run(readSeq, sessionId);
  }

  // ---------------------------------------------------------------------------
  // Durable Events & Replay Deduplication
  // ---------------------------------------------------------------------------

  hasNativeEventKey(sessionId: string, nativeEventKey: string): boolean {
    const row = this.db
      .query("SELECT 1 FROM events WHERE session_id = ? AND native_event_key = ? LIMIT 1")
      .get(sessionId, nativeEventKey);
    return row !== null;
  }

  listNativeEventKeys(sessionId: string): Set<string> {
    const rows = this.db
      .query(
        "SELECT native_event_key FROM events WHERE session_id = ? AND native_event_key IS NOT NULL",
      )
      .all(sessionId) as Array<{ native_event_key: string }>;
    return new Set(rows.map((r) => r.native_event_key));
  }

  appendEvent(
    sessionId: string,
    seq: number,
    eventType: DurableEventType,
    ts: string,
    data: unknown,
    nativeEventKey?: string,
  ): void {
    this.db.transaction(() => {
      this.db
        .query(
          `
        INSERT INTO events (session_id, seq, event_type, ts, data_json, native_event_key)
        VALUES ($session_id, $seq, $event_type, $ts, $data_json, $native_event_key)
      `,
        )
        .run({
          $session_id: sessionId,
          $seq: seq,
          $event_type: eventType,
          $ts: ts,
          $data_json: JSON.stringify(data),
          $native_event_key: nativeEventKey ?? null,
        });

      this.db
        .query("UPDATE sessions SET last_seq = MAX(last_seq, ?), updated_at = ? WHERE id = ?")
        .run(seq, ts, sessionId);

      if (eventType === "run.finished") {
        this.recordRunUsage(sessionId, ts, (data as { usage?: RunUsage }).usage);
      }
    })();
  }

  // ---------------------------------------------------------------------------
  // Usage Rollup (per UTC day, session, and model)
  // ---------------------------------------------------------------------------

  /** Add one finished run to its day/session/model rollup row and prune past the 90-day window. */
  private recordRunUsage(sessionId: string, ts: string, usage: RunUsage | undefined): void {
    const day = ts.slice(0, 10);
    this.db
      .query(
        `
      INSERT INTO usage_rollup (
        day, session_id, model,
        input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd, runs
      ) VALUES (
        $day, $session_id, $model,
        $input_tokens, $output_tokens, $cache_read_tokens, $cache_write_tokens, $cost_usd, 1
      )
      ON CONFLICT(day, session_id, model) DO UPDATE SET
        input_tokens = COALESCE(input_tokens + excluded.input_tokens, input_tokens, excluded.input_tokens),
        output_tokens = COALESCE(output_tokens + excluded.output_tokens, output_tokens, excluded.output_tokens),
        cache_read_tokens = COALESCE(cache_read_tokens + excluded.cache_read_tokens, cache_read_tokens, excluded.cache_read_tokens),
        cache_write_tokens = COALESCE(cache_write_tokens + excluded.cache_write_tokens, cache_write_tokens, excluded.cache_write_tokens),
        cost_usd = COALESCE(cost_usd + excluded.cost_usd, cost_usd, excluded.cost_usd),
        runs = runs + 1
    `,
      )
      .run({
        $day: day,
        $session_id: sessionId,
        $model: usage?.model_id ?? UNKNOWN_MODEL,
        $input_tokens: usage?.input_tokens ?? null,
        $output_tokens: usage?.output_tokens ?? null,
        $cache_read_tokens: usage?.cache_read_tokens ?? null,
        $cache_write_tokens: usage?.cache_write_tokens ?? null,
        $cost_usd: usage?.cost_usd ?? null,
      });
    this.pruneUsageRollup(Date.parse(`${day}T00:00:00Z`));
  }

  /** Drop rollup rows older than the protocol's maximum window ending on the UTC day of `nowMs`. */
  pruneUsageRollup(nowMs: number): void {
    const todayMs = Date.parse(`${utcDay(nowMs)}T00:00:00Z`);
    this.db
      .query("DELETE FROM usage_rollup WHERE day < ?")
      .run(utcDay(todayMs - (USAGE_SUMMARY_DAYS_MAX - 1) * DAY_MS));
  }

  /**
   * Summarize the inclusive UTC day range `[from, to]` from the rollup table alone (joined to
   * `sessions` only for the `session` group). Totals include deleted sessions; the `session` group
   * lists only sessions that still exist.
   */
  getUsageSummary(from: string, to: string): UsageSummaryResponse {
    const totals = usageTotals(
      this.db
        .query(`SELECT ${USAGE_TOTAL_COLUMNS} FROM usage_rollup WHERE day BETWEEN ? AND ?`)
        .get(from, to) as UsageTotalsRow,
    );
    totals.runs ??= 0;

    const dayRows = this.db
      .query(
        `SELECT day, ${USAGE_TOTAL_COLUMNS} FROM usage_rollup
         WHERE day BETWEEN ? AND ? GROUP BY day`,
      )
      .all(from, to) as Array<UsageTotalsRow & { day: string }>;
    const byDay = new Map(dayRows.map(({ day, ...row }) => [day, usageTotals(row)]));
    const observed = Object.keys(totals) as Array<keyof UsageTotals>;
    const days: NonNullable<UsageSummaryResponse["days"]> = [];
    for (
      let ms = Date.parse(`${from}T00:00:00Z`);
      ms <= Date.parse(`${to}T00:00:00Z`);
      ms += DAY_MS
    ) {
      const date = utcDay(ms);
      const day = byDay.get(date) ?? {};
      const filled: UsageTotals = {};
      for (const field of observed) {
        filled[field] = day[field] ?? 0;
      }
      days.push({ date, ...filled });
    }

    type GroupSqlRow = UsageTotalsRow & { key: string; label?: string };
    const group = (
      dimension: string,
      sql: string,
      toRow: (row: GroupSqlRow) => UsageGroupRow,
    ): UsageGroup => {
      const rows = (
        this.db.query(sql).all(from, to, USAGE_SUMMARY_GROUP_ROWS_MAX + 1) as GroupSqlRow[]
      ).map(toRow);
      return {
        dimension,
        rows: rows.slice(0, USAGE_SUMMARY_GROUP_ROWS_MAX),
        truncated: rows.length > USAGE_SUMMARY_GROUP_ROWS_MAX,
      };
    };

    return {
      from,
      to,
      totals,
      days,
      groups: [
        group(
          "model",
          `SELECT model AS key, ${USAGE_TOTAL_COLUMNS} FROM usage_rollup
           WHERE day BETWEEN ? AND ? GROUP BY model ORDER BY ${USAGE_RANK_ORDER} LIMIT ?`,
          ({ key, ...row }) => ({ key, ...usageTotals(row) }),
        ),
        group(
          "session",
          `SELECT r.session_id AS key, s.title AS label, ${USAGE_TOTAL_COLUMNS}
           FROM usage_rollup r JOIN sessions s ON s.id = r.session_id
           WHERE r.day BETWEEN ? AND ? GROUP BY r.session_id ORDER BY ${USAGE_RANK_ORDER} LIMIT ?`,
          ({ key, label, ...row }) => ({
            key,
            ...(label !== undefined ? { label } : {}),
            session_id: key,
            ...usageTotals(row),
          }),
        ),
      ],
    };
  }

  listEvents(sessionId: string): DurableEventEnvelope[] {
    const rows = this.db
      .query("SELECT event_type, data_json FROM events WHERE session_id = ? ORDER BY seq ASC")
      .all(sessionId) as Array<{ event_type: string; data_json: string }>;
    return rows.map((row) => ({
      event: row.event_type,
      data: JSON.parse(row.data_json),
    })) as DurableEventEnvelope[];
  }

  // ---------------------------------------------------------------------------
  // Artifacts
  // ---------------------------------------------------------------------------

  saveArtifact(sessionId: string, artifact: StoredArtifact): void {
    this.db
      .query(
        `
      INSERT INTO artifacts (artifact_id, session_id, metadata_json, body, etag)
      VALUES ($artifact_id, $session_id, $metadata_json, $body, $etag)
      ON CONFLICT(artifact_id) DO UPDATE SET
        metadata_json = excluded.metadata_json,
        body = excluded.body,
        etag = excluded.etag
    `,
      )
      .run({
        $artifact_id: artifact.metadata.artifact_id,
        $session_id: sessionId,
        $metadata_json: JSON.stringify(artifact.metadata),
        $body: artifact.body,
        $etag: artifact.etag,
      });
  }

  getArtifact(artifactId: string): StoredArtifact | null {
    const row = this.db
      .query("SELECT metadata_json, body, etag FROM artifacts WHERE artifact_id = ?")
      .get(artifactId) as { metadata_json: string; body: Uint8Array; etag: string } | null;
    if (row === null) {
      return null;
    }
    return {
      metadata: JSON.parse(row.metadata_json) as ArtifactMetadata,
      body: new Uint8Array(row.body),
      etag: row.etag,
    };
  }

  // ---------------------------------------------------------------------------
  // Run Traces (metadata-only, bounded)
  // ---------------------------------------------------------------------------

  saveRunTrace(sessionId: string, trace: RunTraceResponse, updatedAt: string): void {
    this.db
      .query(
        `
      INSERT INTO run_traces (session_id, run_id, trace_id, truncated, spans_json, updated_at)
      VALUES ($session_id, $run_id, $trace_id, $truncated, $spans_json, $updated_at)
      ON CONFLICT(session_id, run_id) DO UPDATE SET
        trace_id = excluded.trace_id,
        truncated = excluded.truncated,
        spans_json = excluded.spans_json,
        updated_at = excluded.updated_at
    `,
      )
      .run({
        $session_id: sessionId,
        $run_id: trace.run_id,
        $trace_id: trace.trace_id,
        $truncated: trace.truncated === true ? 1 : 0,
        $spans_json: JSON.stringify(trace.spans),
        $updated_at: updatedAt,
      });
  }

  getRunTrace(sessionId: string, runId: string): RunTraceResponse | null {
    const row = this.db
      .query(
        "SELECT run_id, trace_id, truncated, spans_json FROM run_traces WHERE session_id = ? AND run_id = ?",
      )
      .get(sessionId, runId) as {
      run_id: string;
      trace_id: string;
      truncated: number;
      spans_json: string;
    } | null;
    if (row === null) {
      return null;
    }
    return {
      run_id: row.run_id,
      trace_id: row.trace_id,
      truncated: row.truncated === 1,
      spans: parseJson<RunTraceResponse["spans"]>(row.spans_json, []),
    };
  }

  // ---------------------------------------------------------------------------
  // Follow-Up Queue
  // ---------------------------------------------------------------------------

  enqueueFollowUp(item: {
    session_id: string;
    message_id: string;
    idempotency_key: string;
    text: string;
    created_at: string;
  }): QueuedFollowUp {
    const res = this.db
      .query(
        `
      INSERT INTO follow_up_queue (session_id, message_id, idempotency_key, text, status, created_at)
      VALUES ($session_id, $message_id, $idempotency_key, $text, 'queued', $created_at)
    `,
      )
      .run({
        $session_id: item.session_id,
        $message_id: item.message_id,
        $idempotency_key: item.idempotency_key,
        $text: item.text,
        $created_at: item.created_at,
      });
    return {
      id: Number(res.lastInsertRowid),
      session_id: item.session_id,
      message_id: item.message_id,
      idempotency_key: item.idempotency_key,
      text: item.text,
      status: "queued",
      created_at: item.created_at,
    };
  }

  dequeueNextFollowUp(sessionId: string): QueuedFollowUp | null {
    const row = this.db
      .query(
        "SELECT * FROM follow_up_queue WHERE session_id = ? AND status = 'queued' ORDER BY id ASC LIMIT 1",
      )
      .get(sessionId) as QueuedFollowUp | null;
    if (row === null) {
      return null;
    }
    this.db.query("UPDATE follow_up_queue SET status = 'dispatched' WHERE id = ?").run(row.id);
    return { ...row, status: "dispatched" };
  }

  cancelFollowUp(sessionId: string, messageId: string): boolean {
    const res = this.db
      .query(
        "UPDATE follow_up_queue SET status = 'canceled' WHERE session_id = ? AND message_id = ? AND status = 'queued'",
      )
      .run(sessionId, messageId);
    return res.changes > 0;
  }

  listQueuedFollowUps(sessionId: string): QueuedFollowUp[] {
    return this.db
      .query(
        "SELECT * FROM follow_up_queue WHERE session_id = ? AND status = 'queued' ORDER BY id ASC",
      )
      .all(sessionId) as QueuedFollowUp[];
  }

  // ---------------------------------------------------------------------------
  // Protocol Server Store Adapters (DeviceStore, PairingCodeStore, PushSubscriptionStore)
  // ---------------------------------------------------------------------------

  createDeviceStore(): DeviceStore {
    const db = this.db;
    return {
      save(record: DeviceRecord): void {
        db.query(
          `
          INSERT INTO devices (
            device_id, device_name, token_hash, scopes_json,
            credential, created_at, last_seen_at, revoked_at
          ) VALUES (
            $device_id, $device_name, $token_hash, $scopes_json,
            $credential, $created_at, $last_seen_at, $revoked_at
          )
          ON CONFLICT(device_id) DO UPDATE SET
            device_name = excluded.device_name,
            token_hash = excluded.token_hash,
            scopes_json = excluded.scopes_json,
            credential = excluded.credential,
            last_seen_at = excluded.last_seen_at,
            revoked_at = excluded.revoked_at
        `,
        ).run({
          $device_id: record.device_id,
          $device_name: record.device_name,
          $token_hash: record.token_hash,
          $scopes_json: JSON.stringify(record.scopes),
          $credential: record.credential,
          $created_at: record.created_at,
          $last_seen_at: record.last_seen_at ?? record.created_at,
          $revoked_at: record.revoked_at,
        });
      },
      get(deviceId: string): DeviceRecord | null {
        const row = db.query("SELECT * FROM devices WHERE device_id = ?").get(deviceId) as Record<
          string,
          unknown
        > | null;
        if (row === null) {
          return null;
        }
        return {
          device_id: String(row.device_id),
          device_name: String(row.device_name),
          token_hash: String(row.token_hash),
          scopes: parseScopes(String(row.scopes_json)),
          credential: String(row.credential) as DeviceRecord["credential"],
          created_at: String(row.created_at),
          last_seen_at: String(row.last_seen_at),
          revoked_at: row.revoked_at === null ? null : String(row.revoked_at),
        };
      },
      list(includeRevoked = false): DeviceRecord[] {
        const sql = includeRevoked
          ? "SELECT * FROM devices ORDER BY created_at ASC"
          : "SELECT * FROM devices WHERE revoked_at IS NULL ORDER BY created_at ASC";
        const rows = db.query(sql).all() as Array<Record<string, unknown>>;
        return rows.map((row) => ({
          device_id: String(row.device_id),
          device_name: String(row.device_name),
          token_hash: String(row.token_hash),
          scopes: parseScopes(String(row.scopes_json)),
          credential: String(row.credential) as DeviceRecord["credential"],
          created_at: String(row.created_at),
          last_seen_at: String(row.last_seen_at),
          revoked_at: row.revoked_at === null ? null : String(row.revoked_at),
        }));
      },
      revoke(deviceId: string, revokedAt: string): boolean {
        const res = db
          .query("UPDATE devices SET revoked_at = ? WHERE device_id = ? AND revoked_at IS NULL")
          .run(revokedAt, deviceId);
        return res.changes > 0;
      },
      touchLastSeen(deviceId: string, lastSeenAt: string): void {
        db.query("UPDATE devices SET last_seen_at = ? WHERE device_id = ?").run(
          lastSeenAt,
          deviceId,
        );
      },
    };
  }

  createPairingCodeStore(): PairingCodeStore {
    const db = this.db;
    return {
      save(record: PairingCodeRecord): void {
        db.query(
          `
          INSERT INTO pairing_codes (code_hash, scopes_json, expires_at_ms)
          VALUES ($code_hash, $scopes_json, $expires_at_ms)
          ON CONFLICT(code_hash) DO UPDATE SET
            scopes_json = excluded.scopes_json,
            expires_at_ms = excluded.expires_at_ms
        `,
        ).run({
          $code_hash: record.code_hash,
          $scopes_json: JSON.stringify(record.scopes),
          $expires_at_ms: record.expires_at_ms,
        });
      },
      consume(codeHash: string): PairingCodeRecord | null {
        const rows = db
          .query("SELECT code_hash, scopes_json, expires_at_ms FROM pairing_codes")
          .all() as Array<{ code_hash: string; scopes_json: string; expires_at_ms: number }>;
        let matched: { code_hash: string; scopes_json: string; expires_at_ms: number } | null =
          null;
        for (const row of rows) {
          if (constantTimeEqual(row.code_hash, codeHash)) {
            matched = row;
          }
        }
        if (matched === null) {
          return null;
        }
        const del = db
          .query("DELETE FROM pairing_codes WHERE code_hash = ?")
          .run(matched.code_hash);
        if (del.changes === 0) {
          return null;
        }
        return {
          code_hash: matched.code_hash,
          scopes: parseScopes(matched.scopes_json),
          expires_at_ms: matched.expires_at_ms,
        };
      },
      pruneExpired(nowMs: number): number {
        const res = db.query("DELETE FROM pairing_codes WHERE expires_at_ms <= ?").run(nowMs);
        return res.changes;
      },
    };
  }

  createPushSubscriptionStore(): PushSubscriptionStore {
    const db = this.db;
    const mapRow = (row: Record<string, unknown>): PushSubscriptionRecord => ({
      subscription_id: String(row.subscription_id),
      device_id: String(row.device_id),
      endpoint: String(row.endpoint),
      keys: {
        p256dh: String(row.p256dh),
        auth: String(row.auth),
      },
      expirationTime: row.expiration_time === null ? null : Number(row.expiration_time),
      preview_key: row.preview_key === null ? null : String(row.preview_key),
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
    });

    return {
      save(record: PushSubscriptionRecord): void {
        db.query(
          `
          INSERT INTO push_subscriptions (
            subscription_id, device_id, endpoint, p256dh, auth, expiration_time, preview_key, created_at, updated_at
          ) VALUES (
            $subscription_id, $device_id, $endpoint, $p256dh, $auth, $expiration_time, $preview_key, $created_at, $updated_at
          )
          ON CONFLICT(device_id, endpoint) DO UPDATE SET
            subscription_id = excluded.subscription_id,
            p256dh = excluded.p256dh,
            auth = excluded.auth,
            expiration_time = excluded.expiration_time,
            preview_key = excluded.preview_key,
            updated_at = excluded.updated_at
        `,
        ).run({
          $subscription_id: record.subscription_id,
          $device_id: record.device_id,
          $endpoint: record.endpoint,
          $p256dh: record.keys.p256dh,
          $auth: record.keys.auth,
          $expiration_time: record.expirationTime,
          $preview_key: record.preview_key,
          $created_at: record.created_at,
          $updated_at: record.updated_at,
        });
      },
      get(subscriptionId: string): PushSubscriptionRecord | null {
        const row = db
          .query("SELECT * FROM push_subscriptions WHERE subscription_id = ?")
          .get(subscriptionId) as Record<string, unknown> | null;
        return row === null ? null : mapRow(row);
      },
      getByDeviceAndEndpoint(deviceId: string, endpoint: string): PushSubscriptionRecord | null {
        const row = db
          .query("SELECT * FROM push_subscriptions WHERE device_id = ? AND endpoint = ?")
          .get(deviceId, endpoint) as Record<string, unknown> | null;
        return row === null ? null : mapRow(row);
      },
      list(deviceId?: string): PushSubscriptionRecord[] {
        const rows = (
          deviceId !== undefined
            ? db
                .query(
                  "SELECT * FROM push_subscriptions WHERE device_id = ? ORDER BY created_at ASC",
                )
                .all(deviceId)
            : db.query("SELECT * FROM push_subscriptions ORDER BY created_at ASC").all()
        ) as Array<Record<string, unknown>>;
        return rows.map(mapRow);
      },
      delete(subscriptionId: string): boolean {
        const res = db
          .query("DELETE FROM push_subscriptions WHERE subscription_id = ?")
          .run(subscriptionId);
        return res.changes > 0;
      },
      deleteByDevice(deviceId: string): number {
        const res = db.query("DELETE FROM push_subscriptions WHERE device_id = ?").run(deviceId);
        return res.changes;
      },
    };
  }
}
