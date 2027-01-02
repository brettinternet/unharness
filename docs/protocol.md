# Unharness Session Protocol (USP)

USP is a minimal HTTP + resumable SSE contract between the **Unharness Client** and any **Agent
Backend**.

## Status

**Pre-release `usp/1`** under `/usp/v1`. Declared after live real-device cutover against the
personal agent container on iPhone Home Screen PWA and desktop Chrome, and still in single-user
development: the contract changes in place, with no version bump or compatibility shims, until the
first public release freezes it. From that freeze on, changes within `usp/1` are strictly additive
(unknown event types and unknown fields are tolerated by clients). The normative
machine-readable contract is generated from `packages/protocol` and committed under
`packages/protocol/schemas/` (per-event JSON Schema Draft 2020-12 in `events/*.schema.json` and
OpenAPI 3.2 in `openapi.json`).

## Why Another Protocol

ACP connects one editor to one agent over JSON-RPC. AG-UI streams one request-scoped run into one
frontend. Neither defines what an assistant you carry across devices needs: several devices
mirroring one session, replay after a phone sleeps, runs the server starts on its own (schedules,
alerts), cross-session attention and read state, content-bound approvals, and push doorbells. USP
is only that layer. Bridges map ACP and AG-UI onto it (§10); USP does not replace them.

Design lineage:

- **Session lifecycle, replay, permission options, and child tasks** follow **ACP** (stable
  protocol v1; as of 2026-12 protocol v2 is in preview and its Streamable HTTP transport is a
  draft).
- **Turn events** follow the **AG-UI** event model (start/content/end deltas plus snapshots, tool
  call lifecycles, interrupts). USP aligns with its concepts, not its wire names: AG-UI 1.0 (stable
  since 2026-09) scopes each run to one client request, while USP turns live on a resumable
  multi-device session log.
- **Additive durable-assistant primitives:** mid-run `steer` / `follow_up` / `stop`,
  server-originated runs, questions, read cursors, content-bound approvals, scoped device
  credentials, and content-free push doorbells.

## 1. Conventions

- **Base path:** `/usp/v1`, namespaced so a backend can mount USP beside its own API on one origin.
  Paths in this document are relative to it.
- **Content type:** `application/json; charset=utf-8`, except SSE (`text/event-stream`), audio
  uploads (`POST /transcribe`), and artifact bodies (`GET /artifacts/:id`, served with the
  artifact's MIME type).
- **Authentication:** `POST /pair` is the only unauthenticated `/usp/v1/*` route (gated by its
  one-time pairing code). Every other `/usp/v1/*` endpoint (including `GET /info`) fails closed with
  `401 unauthorized` unless authenticated via `Authorization: Bearer <device token>` (including SSE,
  read with `fetch()` streaming) or the same-origin `HttpOnly; Secure; SameSite=Strict` cookie
  issued at pairing (§2.1). **Credentials MUST NEVER appear in URL query strings.** Cookie-auth
  requests MUST also pass exact-origin `Origin` (and `Sec-Fetch-Site: same-origin` when present)
  validation on the server to prevent same-site CSRF across sibling hosts (such as `*.ts.net`). A
  credential acts only within its scopes (§2.1); anything else returns `403 forbidden`.
- **Idempotency:** Requests that create effects (`messages`, `stop`, `approvals/resolve`, session
  creation, live call creation, live context staging) carry an `idempotency_key` (UUIDv7), scoped
  per `(device_id, route)`. A retry with the same key and payload returns the original result
  (reusing a key with a different payload returns `409 invalid_request`), so mobile reconnects never
  duplicate messages or approvals. A backend keeps results for up to 24 hours, in memory if it likes,
  so a restart may forget them; it does not keep a `5xx`. `POST /push/subscriptions` is idempotent
  by `(device_id, endpoint)`.
- **Errors:** RFC 9457 Problem Details (`application/problem+json`) with a stable `code`:
  `unauthorized`, `forbidden`, `not_found`, `invalid_request`, `pairing_invalid`, `run_active`,
  `question_closed`, `capability_unsupported`, `payload_too_large`, `unsupported_media_type`,
  `rate_limited`, `agent_rejected`, `agent_unavailable`, `delivery_unconfirmed`.
- **Time and IDs:** Timestamps are RFC 3339 UTC. IDs are opaque strings.
- **Forward compatibility:** Clients MUST ignore event types and fields they do not recognize, and
  servers MUST ignore unrecognized request fields. Anything a client must understand to stay correct
  is gated by a capability in `info`.

## 2. Endpoint Surface

| Method & Path                                                 | Required             | Purpose                                                                |
| ------------------------------------------------------------- | -------------------- | ---------------------------------------------------------------------- |
| `GET /info`                                                   | Yes                  | Backend identity, protocol version (`usp/1`), capabilities             |
| `POST /pair`                                                  | Yes                  | Exchange a one-time pairing code for a device credential               |
| `DELETE /devices/current`                                     | Yes                  | Revoke the calling device's credential                                 |
| `GET /devices`                                                | `device_admin`       | List active paired devices without token material (`admin` scope)      |
| `DELETE /devices/:device_id`                                  | `device_admin`       | Revoke a paired device, close streams, delete push state (`admin`)     |
| `POST /devices/pairing-codes`                                 | `device_admin`       | Mint a single-use pairing code bounded by caller's scopes (`admin`)    |
| `GET /sessions`                                               | Yes                  | Session index with attention and unread counts                         |
| `GET /attention`                                              | Yes                  | All pending approvals and open questions (one-shot fetch)              |
| `GET /events`                                                 | Yes                  | Backend stream: session summaries + attention events                   |
| `GET /sessions/:id/events`                                    | Yes                  | Session stream: resumable replay + live events                         |
| `GET /sessions/:id/history`                                   | Yes                  | Page older durable events (`before_seq`, `limit`)                      |
| `GET /sessions/:id/runs/:run_id/trace`                        | `run_traces`         | Fetch bounded metadata-only execution spans for a run (`read` scope)   |
| `GET /usage`                                                  | `usage_summary`      | Fetch a bounded backend-wide metadata-only usage summary (`read`)      |
| `POST /sessions/:id/search`                                   | `search`             | Search durable history within one session (query in JSON body)         |
| `POST /search`                                                | `search`             | Search durable history across all sessions (query in JSON body)        |
| `POST /sessions/:id/messages`                                 | Yes                  | Send; steer or queue while a run is active; answer a question          |
| `DELETE /sessions/:id/messages/:message_id`                   | `delete_message`     | Permanently remove a settled message from the session timeline         |
| `PUT /sessions/:id/messages/:message_id/feedback`             | `message_feedback`   | Rate (or clear the rating of) a proactive assistant message with +1/-1 |
| `PUT /sessions/:id/messages/:message_id/resolution`           | `message_resolution` | Mark an assistant message done/snoozed (or clear its resolution state) |
| `POST /sessions/:id/messages/:message_id/speech`              | `voice_tts`          | Synthesize spoken audio for a settled assistant message (`read` scope) |
| `DELETE /sessions/:id/questions/:question_id`                 | `dismiss_question`   | Dismiss an open question without answering or starting a turn          |
| `POST /sessions/:id/read`                                     | Yes                  | Advance the read cursor (syncs badges, acknowledges escalations)       |
| `POST /sessions`                                              | `create_session`     | Create a session (with optional backend-declared options)              |
| `PATCH /sessions/:id`                                         | `rename_session`     | Rename a session                                                       |
| `POST /sessions/:id/archive`                                  | `archive_session`    | Archive a non-durable session (stops active work, withdraws attention) |
| `POST /sessions/:id/restore`                                  | `archive_session`    | Restore an archived session                                            |
| `DELETE /sessions/:id`                                        | `delete_session`     | Permanently delete a non-durable session and its history               |
| `GET /sessions/:id/options`                                   | `session_options`    | Fetch backend-declared options and current values for a session        |
| `PUT /sessions/:id/options/:option_id`                        | `session_options`    | Set a session option and receive the full updated options list         |
| `POST /sessions/:id/retry`                                    | `wait_status`        | Retry an active retryable provider wait immediately                    |
| `POST /sessions/:id/stop`                                     | `stop`               | Stop the active run, a subagent or tool, or a queued message           |
| `POST /sessions/:id/live/calls`                               | `live_voice`         | Start or transfer a full-duplex Live Voice call (`webrtc`/`websocket`) |
| `POST /sessions/:id/live/calls/:call_id/context`              | `live_voice`         | Stage silent notes or attachments (or reply to a composer pull)        |
| `DELETE /sessions/:id/live/calls/:call_id/context/:staged_id` | `live_voice`         | Remove a staged context item before delegation consumes it             |
| `PUT /sessions/:id/live/calls/:call_id/composer`              | `live_voice`         | Report metadata-only composer draft presence (never draft content)     |
| `DELETE /sessions/:id/live/calls/:call_id`                    | `live_voice`         | End an active Live Voice call and append its transcript artifact       |
| `WS /sessions/:id/live/calls/:call_id/audio`                  | `live_voice`         | Full-duplex WebSocket PCM16 audio + JSON control (`websocket` mode)    |
| `POST /approvals/resolve`                                     | `approvals`          | Resolve one or more approvals with echoed `action_hash`                |
| `GET /artifacts/:id`                                          | `artifacts`          | Fetch a full artifact body (ETag, size bounds)                         |
| `POST /transcribe`                                            | `voice_stt`          | Upload recorded audio, receive a transcript                            |
| `POST /push/subscriptions`                                    | `push`               | Register a Web Push subscription for this device                       |
| `DELETE /push/subscriptions/:id`                              | `push`               | Unregister a push subscription                                         |
| `POST /presence`                                              | Optional             | Report ephemeral device focus/visibility for push suppression          |

### Capability Negotiation (`GET /info`)

Backends declare what they support; the client hides controls for anything absent or `false`.

```json
{
    "protocol": "usp/1",
    "backend_id": "acme-personal",
    "display_name": "Personal Assistant",
    "version": "a1b2c3d",
    "default_busy_mode": "steer",
    "max_attachment_bytes": 10485760,
    "accepted_attachment_types": ["image/*", "application/pdf", "text/*"],
    "scopes": ["read", "send", "approve"],
    "commands": [
        { "name": "status", "description": "Show agent status" },
        { "name": "new", "description": "Start a fresh context", "args_hint": "[handoff note]" }
    ],
    "capabilities": {
        "create_session": false,
        "rename_session": false,
        "archive_session": false,
        "delete_session": false,
        "session_options": false,
        "plans": false,
        "wait_status": false,
        "steer": true,
        "follow_up": true,
        "stop": true,
        "approvals": true,
        "batch_approvals": true,
        "questions": true,
        "dismiss_question": true,
        "artifacts": true,
        "voice_stt": {
            "models": [
                { "id": "whisper/large-v3-turbo", "label": "Whisper Turbo" },
                { "id": "whisper/large-v3", "label": "Whisper Large" }
            ],
            "default_model": "whisper/large-v3-turbo"
        },
        "voice_tts": {
            "models": [
                {
                    "id": "elevenlabs/eleven-v4-turbo",
                    "label": "ElevenLabs v4 Turbo",
                    "default_voice": "george",
                    "voices": [{ "id": "george", "label": "George" }]
                }
            ],
            "default_model": "elevenlabs/eleven-v4-turbo",
            "default_voice": "george"
        },
        "delete_message": true,
        "message_feedback": true,
        "message_resolution": true,
        "device_admin": true,
        "search": true,
        "run_traces": true,
        "usage_summary": true,
        "live_voice": {
            "transports": ["websocket", "webrtc"],
            "voices": [{ "id": "ash", "label": "Ash" }],
            "default_voice": "ash",
            "context_staging": true
        },
        "push": { "vapid_public_key": "BExamplePublicKey...", "sealed_previews": true }
    }
}
```

`scopes` are those of the calling credential (§2.1). `commands` are optional (§4).
`version` is optional: an opaque human-readable backend version string (for example, a semver tag
or short Git SHA) displayed in client settings; clients omit it when absent.
`accepted_attachment_types` is optional: when present, it lists the MIME types or wildcard patterns
(such as `image/*`, `application/pdf`, `text/*`, or `*/*`) that the backend accepts on message
attachments; when absent, the backend accepts any type. An empty array `[]` indicates no
attachments are accepted.

All multi-agent session capabilities (`create_session` options object, `rename_session`,
`archive_session`, `session_options`, `plans`, `wait_status`) are additive and optional: a backend
advertising none of them behaves identically to a single-assistant backend. `create_session` accepts
either a boolean (`false` = unsupported, `true` = immediate creation with no form fields) or a
structured object declaring only the creation fields the backend offers:

```json
{
    "agents": [
        { "id": "claude", "label": "Claude Code" },
        { "id": "pi", "label": "Pi" }
    ],
    "contexts": [
        {
            "id": "unharness",
            "label": "unharness",
            "entries": [
                { "kind": "repo", "value": "acme/unharness" },
                { "kind": "branch", "value": "main" },
                { "kind": "host", "value": "workstation.example.test" }
            ]
        }
    ],
    "allow_title": true,
    "allow_initial_message": true,
    "handoff": true,
    "options": []
}
```

The client renders only the fields declared in `create_session` and selects contexts solely by
backend-declared `context_id`—never sending a free-form command or an unvalidated filesystem path.

### 2.1 Pairing & Devices

The backend mints a pairing link out of band (its CLI, its logs, or an existing channel):
`https://agent.example.ts.net/#pair=<code>`. The code is 256-bit random, single-use, and expires
within 90 seconds. Because it travels in the URL fragment, it never reaches a request line or proxy
log; the client reads it, strips it with `history.replaceState`, and exchanges it:

```json
{ "code": "...", "device_name": "Phone", "credential": "cookie" }
```

`POST /pair` returns `{ "device_id": "dev_01", "token": "...", "scopes": [...] }`. With
`credential: "cookie"` (the home backend that served the client), backends MUST validate exact
`Origin`, `Sec-Fetch-Site: same-origin` (when present), and `Content-Type: application/json`
**before** consuming the pairing code so cross-site requests cannot trigger login CSRF or burn a
live code. The token arrives only as a persistent `HttpOnly; Secure; SameSite=Strict` cookie scoped
to `Path=/usp` (default 365-day `Max-Age`, refreshed on `GET /info` so active devices survive
browser/PWA restarts and future `/usp/*` path migrations while revocation remains immediate
server-side) and is omitted from the body. Cross-origin backends, CLI tools, conformance tests,
and iOS Shortcuts use `credential: "bearer"` (supported on home backends too); adding a secondary
backend uses the same pairing link and posts to that link's origin. If the client is already paired
with its home origin and opened with a `#pair=` fragment, it strips the fragment and asks for
confirmation before replacing the active credential.

`DELETE /devices/current` revokes the calling credential (closing its open streams and deleting its
push subscriptions and preview keys).

**In-App Device Management (`device_admin`).** When a backend advertises
`capabilities.device_admin: true`, credentials holding the `admin` scope can manage other devices
over USP:

- `GET /devices` returns `{ "devices": [...] }` listing active paired devices (`device_id`,
  `device_name`, `scopes`, `credential`, `created_at`, optional `last_seen_at`, and `current: true`
  on the calling device). Token material (`token`, `token_hash`) is never returned.
- `DELETE /devices/:device_id` immediately revokes the target device (`204 No Content`, or
  `404 not_found` if unknown or already revoked), closes its open backend and session SSE streams,
  and deletes its push subscriptions, sealed preview keys, and presence record.
- `POST /devices/pairing-codes` accepts an optional `{ "scopes": [...] }` body and returns
  `201 Created` (`Cache-Control: no-store`) with
  `{ "code", "pair_url", "scopes", "expires_at" }`. The minted code keeps the same properties as
  out-of-band pairing codes (256-bit random, single-use, 90-second expiry, stored hashed as
  `SHA-256(code)`, rate-limited per device with `429 rate_limited`, and delivered in `pair_url` as
  a `#pair=<code>` URL fragment). Requested scopes MUST NOT exceed the minter's own scopes
  (`403 forbidden` on escalation), and `admin` is omitted by default unless explicitly requested.

**Scopes.** A pairing code carries the scopes it was minted with, and the credential keeps them for
life. Pairing codes do **not** carry `admin` unless minted with it explicitly. Ordinary interactive
devices get `read`, `send`, and `approve`. A Shortcut or script gets `send` alone (never `admin`),
so a leaked automation token can submit a prompt but cannot read a thread, silence an escalation,
approve an action, or manage devices.

| Scope     | Grants                                                                                                                      |
| --------- | --------------------------------------------------------------------------------------------------------------------------- |
| `read`    | Sessions, session options (`GET`), attention, both streams, history, search, artifacts, read cursor, presence, push subs    |
| `send`    | Messages (including question answers and commands), stop, retry, transcription, session create/rename/archive/restore, opts |
| `approve` | `POST /approvals/resolve`                                                                                                   |
| `admin`   | `GET /devices`, `DELETE /devices/:device_id`, and `POST /devices/pairing-codes` (when `device_admin` is advertised)         |

`DELETE /sessions/:id/messages/:message_id` and all Live Voice HTTP endpoints
(`POST /sessions/:id/live/calls`, `POST /sessions/:id/live/calls/:call_id/context`,
`DELETE /sessions/:id/live/calls/:call_id`) require **both** `read` and `send` scopes so an
interactive user credential can manage threads and calls while a `send`-only Shortcut token cannot
wipe thread history or hijack a call. `GET /info` and `DELETE /devices/current` accept any valid
credential.

### 2.2 Session Index

`GET /sessions`:

```json
{
    "sessions": [
        {
            "id": "main",
            "title": "Personal Assistant",
            "status": "working",
            "default": true,
            "durable": true,
            "unread_count": 2,
            "pending_approvals": 1,
            "open_questions": 0,
            "updated_at": "2026-12-14T15:04:05Z",
            "epoch": "e7f3a1",
            "last_seq": 4211,
            "read_seq": 4209
        }
    ]
}
```

- `status`: `idle | working | waiting | error`. Attention is derived, never stored: a session needs
  you when `pending_approvals + open_questions > 0`.
- `unread_count`: number of unread visible non-user messages (`assistant` or `system`
  `message.created` events containing non-empty text or artifact parts with `seq > read_seq`,
  excluding deleted messages, `user` messages, thinking-only messages, and tool/run/marker
  lifecycle events; always `0` when `archived: true`). `read_seq` and `last_seq` remain the
  authoritative durable sequence cursor for replay and the inline unread divider.
- `default: true` marks the session the client opens on launch (at most one per backend). Pins are
  client-local.
- `durable: true` marks a long-lived session (for example, a personal assistant or proactive
  specialist) that cannot be archived or deleted by the client (`POST /sessions/:id/archive` and
  `DELETE /sessions/:id` MUST return `409 invalid_request`). Durable sessions are decoupled from
  `default`: a backend may expose multiple `durable: true` sessions (or a coding-agent bridge may
  mark a `default: true` session without `durable: true`).
- **Optional multi-agent metadata and per-session overrides** (omitted by single-assistant backends):
    - `agent`: `{"id": "...", "label": "..."}` identifying the agent backing the session.
    - `context[]`: short context entries `{"kind": "cwd" | "repo" | "branch" | "host" | "other", "value": "...", "label"?: "..."}`.
    - `archived` / `archived_at`: lifecycle state when `archive_session` is supported.
    - `capabilities`: partial per-session capability override (`default_busy_mode`, `steer`,
      `follow_up`, `stop`, `approvals`, `questions`, `artifacts`, `delete_message`,
      `message_feedback`, `message_resolution`, `search`, `session_options`, `plans`, `rename_session`, `archive_session`) that wins
      over `GET /info` for this session. For example, an ACP v1 session sets `steer: false` while a
      Pi RPC session sets `steer: true, follow_up: true, approvals: false`.
    - `commands[]`: per-session command list that replaces `GET /info`'s `commands[]` when present
      (an empty array means no commands for this session; omitted inherits `info.commands`). Mid-run
      updates (such as ACP `available_commands_update`) broadcast a live `session.updated`.
    - `wait`: current provider wait metadata (`RunWait` or `null`) when `status` is `waiting` (§4.3).
    - `error`: actionable session/agent-health error (`SessionError` or `null`, bounded plain text)
      when the session's agent is signed out, crashed, or unhealthy (§4.3).

`GET /attention` returns `{"pending_approvals": [...], "open_questions": [...]}` across all
sessions, with `session_id` on every item. A service worker without a sealed preview (§9) uses it
to fetch a display title on push wake without opening an SSE stream; backends without `approvals` or
`questions` return empty arrays.

`GET /events` is the backend stream that keeps both the session index and the **Needs You** dock
live with one connection per backend. It begins with `sessions.snapshot` (`{"sessions": [...],
"pending_approvals": [...], "open_questions": [...]}`), then streams `session.updated` (one full
session summary matching the `GET /sessions` item shape) and `approval.requested`,
`approval.resolved`, `question.requested`, `question.resolved` (each carrying `session_id`) whenever
state changes. It has no replay: a reconnect receives a fresh snapshot.

## 3. Session Stream (`GET /sessions/:id/events`)

### Durable and Live Events

- **Durable events** change session state. Each carries a strictly increasing per-session `seq`,
  sent as the SSE `id` in the form `<epoch>:<seq>`, and is replayable.
- **Live events** report progress (`message.partial`, `text.delta`, `thinking.delta`,
  `tool.progress`). They carry no SSE `id`, are never replayed, and may be dropped. The client
  renders them into a draft that the corresponding durable event replaces.

Because live events have no `id`, the last event ID is always the last durable event: resuming
never needs a delta log, and a long answer never replays token by token.

```text
id: e7f3a1:42
event: run.started
data: {"seq":42,"ts":"2026-12-14T15:04:05.123Z","run_id":"run_01","trigger":"user"}

event: text.delta
data: {"run_id":"run_01","message_id":"msg_09","delta":"Here is "}
```

`epoch` is a random value the backend generates whenever a session's event log is created or reset
(including restores from backup). It prevents a client from silently resuming against a log that
reused sequence numbers.

### Connect & Resume

1. The client connects with `Last-Event-ID: <epoch>:<seq>`, or without it on cold start.
2. The server replays durable events after `seq`. If the header is absent, from another epoch, ahead
   of the log, or older than retention, the server sends `session.snapshot` instead.
3. For every assistant message still streaming, the server sends `message.partial` with the content
   so far, and for every running tool its latest `tool.progress`. If a Live Voice call is currently
   active on the session, the server also sends `live.started` and the latest `live.status`.
4. The server sends `replay.complete` (`{"last_seq": N}`); everything after is live. The stream
   stays open for client-initiated runs **and** server-originated events (schedules, alerts,
   finished background work, resolutions from other devices).
5. The server sends `: ping` comments every 20 seconds. The client reconnects with jittered backoff
   after 45 seconds of silence and on `visibilitychange` (visible) or `online`.

Timeline order is `seq` order. A live draft occupies the slot where its first delta arrived and is
replaced in place by its `message.created`. Older history loads with
`GET /sessions/:id/history?before_seq=N&limit=50`, which returns
`{"events": [...], "has_more": true}`; backends may omit events superseded within that range. Each
entry in `events[]` (both here and in `session.snapshot`) is an envelope
`{"event": "<event_type>", "data": { ... }}` whose `data` matches the corresponding SSE event
payload.

### History Search (`POST /search`, `POST /sessions/:id/search`)

When a backend advertises `capabilities.search: true`, callers with the `read` scope can search
durable message text, artifact titles, and activity summaries within one session
(`POST /sessions/:id/search`) or across all sessions on the backend (`POST /search`).

- **Query in body only:** Both endpoints accept `{"query": "...", "limit"?: 20, "cursor"?: "..."}`
  in a JSON request body—private search queries MUST NEVER appear in a URL query string. Blank
  queries, queries longer than 500 characters, `limit` outside `1..50`, and invalid cursors return
  `400 invalid_request`; unknown sessions return `404 not_found`; backends without the capability
  return `501 capability_unsupported`.
- **Matches & paging:** Responses return
  `{"matches": [...], "has_more": false, "next_cursor"?: "..."}`. Each match carries `session_id`,
  optional `session_title`, `seq`, `ts`, `kind` (`message | artifact | activity`), optional
  `message_id`, `role`, `artifact_id`, and a bounded plain-text `snippet` (<= 300 characters; no
  HTML or Markdown). Clients render snippets strictly as plain untrusted text.
- **Deleted-message exclusion:** Deleted messages (and artifacts attached exclusively to them) MUST
  NEVER match search queries.

### Event Catalog

Durable events (persisted in the session log; all carry `seq`, `ts`, and SSE `id: <epoch>:<seq>`):

| Event Type           | Key Fields                                                                                                                                                                                                                          |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `message.created`    | `message_id`, `role` (`user\|assistant\|system`), `origin` (`user\|schedule\|proactive`), `channel?`, `idempotency_key?`, `disposition?` (`started\|steered\|queued\|handled`), `reply_to?`, `option_ids?`, `answers?[]`, `parts[]` |
| `message.updated`    | `message_id`, `status` (`started\|canceled`)                                                                                                                                                                                        |
| `message.feedback`   | `message_id`, `rating` (`up\|down\|null`), `note?`, `updated_by?`                                                                                                                                                                   |
| `message.resolution` | `message_id`, `state` (`done\|snoozed\|null`), `snooze_until?`, `updated_by?`                                                                                                                                                       |
| `message.deleted`    | `message_id`                                                                                                                                                                                                                        |
| `run.started`        | `run_id`, `trigger` (`user\|schedule\|event`), `model?`                                                                                                                                                                             |
| `tool.started`       | `tool_call_id`, `name`, `label`, `args_preview`, `run_id?`, `approval_id?`, `subagent_id?`                                                                                                                                          |
| `tool.completed`     | `tool_call_id`, `status` (`ok\|error\|denied\|canceled`), `summary`, `run_id?`, `approval_id?`, `artifact_id?`                                                                                                                      |
| `subagent.started`   | `subagent_id`, `label`, `run_id?`, `tier?` (`fast\|deep`), `model?`                                                                                                                                                                 |
| `subagent.completed` | `subagent_id`, `status` (`ok\|error\|canceled`), `summary`, `run_id?`, `artifact_id?`                                                                                                                                               |
| `approval.requested` | `session_id`, `approval_id`, `tool_name`, `args`, `action_hash`, `title`, `risk` (`normal\|high`), `host_badge?`, `warnings[]`, `provenance?`, `expires_at`, `options[]`, `run_id?`                                                 |
| `approval.resolved`  | `session_id`, `approval_id`, `option_id?`, `status` (`resolved\|expired\|withdrawn`), `resolved_by?`, `resolved_at`                                                                                                                 |
| `question.requested` | `session_id`, `question_id`, `prompt`, `options[]` (`id`, `label`, `description?`), `multi_select?`, `allow_text`, `questions?[]` (§6), `expires_at?`, `run_id?`                                                                    |
| `question.resolved`  | `session_id`, `question_id`, `status` (`answered\|expired\|withdrawn`), `answer_message_id?`, `resolved_by?`                                                                                                                        |
| `artifact.created`   | `artifact_id`, `message_id?`, `run_id?`, `kind`, `title`, `mime_type`, `byte_size`, `inline_preview?`, `draft?`                                                                                                                     |
| `run.finished`       | `run_id`, `status` (`completed\|stopped\|failed`), `usage?` (§4.5), `error?`                                                                                                                                                        |
| `marker.created`     | `marker_id`, `kind` (`context_reset\|context_compacted`), `label?`                                                                                                                                                                  |

Live & control events (never persisted in the durable log, never allocate a new `seq`, never
replayed):

| Event Type                | Key Fields                                                                                                                                                                                                                                                                      |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `session.snapshot`        | `epoch`, `last_seq`, `session`, `events[]` (recent durable event envelopes up to `last_seq`), `pending_approvals[]`, `open_questions[]`, `active_runs[]` (`run_id`, `trigger`, `model?`, `started_at`, `wait?`), `options[]?`, `plan?` (sent with SSE `id: <epoch>:<last_seq>`) |
| `session.updated`         | Full session summary matching `GET /sessions` (`id`, `title`, `status`, `unread_count`, `pending_approvals`, `open_questions`, `read_seq`, `last_seq`, …)                                                                                                                       |
| `session.options.updated` | `options[]`, `changed_by?` (`user\|backend`), `reason?` (replaces session options in place without allocating a `seq`)                                                                                                                                                          |
| `plan.updated`            | `plan_id`, `run_id?`, `title?`, `entries[]` (`id?`, `content`, `status`, `priority?`), `updated_at` (replaceable plan state, never persisted in durable log)                                                                                                                    |
| `plan.removed`            | `plan_id?`, `run_id?` (clears current plan state)                                                                                                                                                                                                                               |
| `run.wait.updated`        | `run_id`, `wait` (`RunWait` or `null`; live provider wait state, never persisted in durable log)                                                                                                                                                                                |
| `message.partial`         | `run_id`, `message_id`, `parts[]` (content so far)                                                                                                                                                                                                                              |
| `text.delta`              | `run_id`, `message_id`, `delta`                                                                                                                                                                                                                                                 |
| `thinking.delta`          | `run_id`, `message_id`, `delta`                                                                                                                                                                                                                                                 |
| `tool.progress`           | `tool_call_id`, `text`, `run_id?`                                                                                                                                                                                                                                               |
| `live.started`            | `call_id`, `device_id`, `transport` (`webrtc\|websocket`), `voice?`                                                                                                                                                                                                             |
| `live.transcript`         | `call_id`, `role` (`user\|assistant`), `text`, `finalized`, `turn_id`                                                                                                                                                                                                           |
| `live.status`             | `call_id`, `phase` (`connecting\|listening\|thinking\|speaking\|delegating\|paused`), `queued_delegations`, `active_background_count`, `muted?`                                                                                                                                 |
| `live.ended`              | `call_id`, `reason` (`ended\|transferred\|idle_timeout\|max_duration\|disconnected\|error`), `error?`                                                                                                                                                                           |
| `replay.complete`         | `last_seq`                                                                                                                                                                                                                                                                      |

Because `session.snapshot` is synthesized on connect as of `last_seq` and `session.updated` carries
no `seq`, reconnecting or advancing `read_seq` never mutates the durable log or increments
`last_seq`. `run_id` is optional on `tool.*` so host-executed tools approved out of band can emit
normal tool steps linked via `approval_id` without inventing a synthetic run. `message.updated`
tracks queued follow-ups transitioning to `started` or `canceled` across all connected devices. Where
the agent holds the queue itself (Pi RPC, §10.3), a queued or steered message that it had not started
when its process crashed is `canceled` too.
`marker.created` records a point where the agent's working context changed (a reset, an idle
rollover, a compaction), so the thread shows why earlier turns are no longer in the model's view.

Message `parts[]` are `{"type": "text", "text": "..."}` (Markdown), `{"type": "thinking", "text":
"..."}`, and `{"type": "artifact", "artifact_id": "..."}`. Backends emit an assistant
`message.created` when the model finishes that message, before executing its tool calls, so
timeline order matches what happened. `channel` names the ingress for user messages that arrived
another way (for example `telegram` during a cutover).

### Client State Equivalence & Shared Fixtures

Replaying a session stream from `Last-Event-ID: <epoch>:0` through `replay.complete` and applying
`session.snapshot` as of `last_seq` MUST converge to the same client state:

- **Attention sets:** `pending_approvals[]` and `open_questions[]` hold `ApprovalRequest` and
  `QuestionRequest` objects **without** durable envelope fields (`seq`, `ts`). Clients stripping
  `seq` and `ts` on `approval.requested` / `question.requested` and removing entries on
  `approval.resolved` / `question.resolved` reach the exact same sets as `session.snapshot`.
- **Active runs:** `active_runs[]` is populated on `run.started` (`started_at` from the event's
  `ts`; `model` omitted when absent), updated in place on `run.wait.updated`, and removed on
  `run.finished`.
- **Plans and options:** `plan` is replaced by `plan.updated`, cleared by a matching `plan.removed`,
  and auto-cleared on `run.finished` when `plan.run_id` matches. `options` is replaced by
  `session.options.updated` and restored from `session.snapshot.options`.
- **Bounded snapshot events and live resume frames:** `session.snapshot.events[]` carries a bounded
  recent tail of durable events (omitting payloads superseded by `message.deleted`); when
  `events[0].data.seq > 1`, older events page via `GET /sessions/:id/history`. Ephemeral progress
  (`message.partial`, `tool.progress`, active `live.started` / `live.status`) is not embedded in
  `session.snapshot`; the server emits those frames after `session.snapshot` (or durable replay) and
  before `replay.complete`.
- **Event-derived vs. server-owned `SessionSummary` fields:**
    - _Event-derived:_ `epoch` (from SSE `id`), `last_seq` (latest durable `seq`), `pending_approvals`
      and `open_questions` (per-session counts), `wait` (active run wait), `updated_at` (latest
      durable `ts`, unless superseded by a metadata update), `status` with precedence `"waiting"`
      (any active run has a non-null `wait`) > `"working"` (any active run exists) > `"error"`
      (`session.error` is set or the last run finished `"failed"` with no active runs remaining) >
      `"idle"`, and `unread_count` (count of non-user, non-deleted `message.created` events with
      `seq > read_seq` and at least one visible part—non-whitespace `text` or `artifact`, excluding
      thinking-only messages—forced to `0` when `archived: true`).
    - _Server-owned metadata:_ `id`, `title`, `custom_title`, `default`, `durable`, `archived`,
      `archived_at`, `agent`, `context`, `capabilities`, `commands`, `read_seq`, and `error` arrive
      from `GET /sessions`, `sessions.snapshot`, `session.snapshot.session`, and `session.updated`.

Language-neutral client fixtures live in `packages/protocol/golden/` (`<scenario>.jsonl` paired with
its expected `<scenario>.snapshot.json`) and `packages/protocol/vectors/` (`jcs.json` and
`action-hash.json`), verified against their generators by `task check:contract`. Every first-party
client replays all golden streams against their expected snapshots and verifies all hash vectors.

## 4. Sending, Steering, and Stopping

### `POST /sessions/:id/messages`

```json
{
    "idempotency_key": "01945c90-7a10-7000-8000-000000000001",
    "text": "Skip the summary and only check this afternoon's conflicts.",
    "mode": "steer",
    "attachments": [{ "name": "photo.jpg", "mime_type": "image/jpeg", "data": "<base64>" }],
    "client_context": { "device": "mobile", "input": "voice", "timezone": "UTC" }
}
```

- When the session is idle, the message starts a run whatever `mode` says.
- While a run is active, `mode` chooses `steer` (inject at the runtime's next safe boundary; the run
  continues) or `follow_up` (queue; a new run starts when the current one finishes). Omitted means
  `default_busy_mode`. If the backend supports neither, it returns `409 run_active`.
- The response is `202` with `{"message_id": "...", "disposition": "started" | "steered" |
"queued" | "handled"}`. Clients never need to know the run state in advance, so a scheduled run
  that starts a moment before the user sends cannot cause an error.
- When the agent behind the backend does not take a message, the code says what became of it:

    | Response                   | Meaning                                                    | Recorded | Same key again |
    | -------------------------- | ---------------------------------------------------------- | -------- | -------------- |
    | `422 agent_rejected`       | The agent refused it; `detail` is its reason               | Yes      | Same `422`     |
    | `503 agent_unavailable`    | The agent could not be started or reached; it never saw it | No       | May run it     |
    | `409 delivery_unconfirmed` | The agent did not confirm it in time; it may still run     | Yes      | Same `409`     |

    A recorded message is the user `message.created` without `disposition` or `run_id`, then
    `message.updated` (`status: "canceled"`) unless it may still run, then a `message.created` of
    `role: "system"` that says why. An active run goes on. A queued message that fails when its turn
    comes is recorded the same way. So is the `initial_message` of a new session, whatever the
    reason: the session exists, so the response stays `201`, without `run_id`.

- `reply_to` (plus `option_ids[]` for a quick reply, or `answers[]` for a grouped question)
  answers an open question (§6). Question answers
  bypass busy `mode` checks and MUST NOT fail with `409 run_active` even when `steer: false` and
  `follow_up: false`.
- `attachments` are inline base64, bounded by `max_attachment_bytes` (decoded binary size per
  attachment; servers enforce a bounded total request size and return `413 payload_too_large`). If
  a backend cannot use an attachment's MIME type (for example when it does not match
  `accepted_attachment_types`), it MUST reject the message with `415 unsupported_media_type`
  instead of silently dropping the file.
- For each accepted attachment, the backend stores the decoded bytes as a session artifact (with
  `title` set to the original file `name`, `message_id` set to the echoed user `message_id`, and
  `kind` mapped from `mime_type` per §7), emits a durable `artifact.created` event before the user
  `message.created`, and includes `{"type": "artifact", "artifact_id": "..."}` in the echoed user
  `message.created` `parts[]` so every connected device and reload sees the sent attachments.
- `client_context` is advisory so agents can adapt: shorter answers on mobile or after voice input,
  the user's local time, and whether content arrived through a share sheet (`input: "share"`).

### Commands

A backend may list `commands[]` in `info` (`name`, `description`, `args_hint?`, `args?`) for operations it
handles itself without a model turn, such as status, usage, or starting a fresh context. Each
command may optionally declare structured `args[]` entries (`value`, `label?`, `description?`,
`args_hint?`, and optional nested `args[]` for subcommand arguments) so clients can offer
argument and subcommand autocomplete after `/name `. The client offers commands and argument
completions when the composer text starts with `/`. Invoking one is an ordinary message whose text
is `/name args`: the backend intercepts it whatever the run state, answers with
`disposition: "handled"`, and replies with a `message.created` of `role: "system"`. Text that
matches no listed command is a normal message. Commands MUST NOT resolve approvals; that always goes
through `POST /approvals/resolve` with the echoed hash.

### `DELETE /sessions/:id/messages/:message_id`

Permanently removes a settled durable message (`assistant`, `user`, or `system`, including canceled
queued messages and handled slash commands) from the session timeline across all connected clients.

- Capability-gated by `delete_message` in `GET /info` and user-initiated only; requires an
  authenticated credential holding both `read` and `send` scopes.
- Appends a durable `message.deleted` (`{"message_id": "..."}`) tombstone event without mutating
  historical `seq` rows, and returns `204 No Content` (idempotent if already removed).
- Returns `404 not_found` for unknown sessions or messages, and `409 run_active` if the target is
  an active queued message that has not been canceled or started yet.
- Backends omit superseded `message.created` (and `message.updated`) payloads for deleted messages
  from `session.snapshot`, `GET /sessions/:id/history`, and SSE replay while keeping `message.deleted`
  tombstones and strictly monotonic `seq` numbers.
- Removes the message from the UI timeline without rewriting immutable backend transcripts or LLM
  memory unless a backend explicitly supports it.

### `PUT /sessions/:id/messages/:message_id/feedback`

`{"rating": "up" | "down" | null, "note": "..."}`. Records the user's +1/-1 on an assistant message
(clients offer it only on `origin: "proactive" | "schedule"` messages) and replaces any previous
rating. `rating: null` clears it. Responds `200` with
`{"message_id": "...", "rating": "up" | "down" | null, "note?": "...", "updated_at": "..."}`.

- Capability-gated by `message_feedback` in `GET /info` (`501 capability_unsupported` otherwise);
  requires an authenticated credential holding both `read` and `send` scopes.
- `note` is optional, trimmed, at most 500 characters, and omitted when empty or when
  `rating` is `null`. Malformed payloads return `400 invalid_request`.
- Returns `404 not_found` for unknown sessions, unknown messages, or deleted messages, and
  `409 invalid_request` when the target is not an assistant message.
- Appends a durable `message.feedback` event
  (`{"message_id": "...", "rating": ..., "note?": "...", "updated_by?": "<device_id>"}`) so ratings
  sync live across devices and replay in `session.snapshot`, history, and SSE resume. The latest
  event per `message_id` wins. Backends omit `message.feedback` events for deleted messages.
- Feedback is a signal for the backend and agent to consume; USP does not prescribe how it is used.

### `PUT /sessions/:id/messages/:message_id/resolution`

`{"state": "done" | "snoozed" | null, "snooze_until"?: "<ISO-8601>"}`. Marks a settled assistant
message done, snoozed until a future ISO-8601 timestamp (`snooze_until` is required when
`state: "snoozed"` and forbidden otherwise), or clears its resolution state (`state: null` to
re-open/undo). Responds `200` with
`{"message_id": "...", "state": "done" | "snoozed" | null, "snooze_until"?: "...", "updated_at": "..."}`.

- Capability-gated by `message_resolution` in `GET /info` (`501 capability_unsupported` otherwise);
  requires an authenticated credential holding both `read` and `send` scopes.
- Returns `400 invalid_request` for invalid payloads or non-future `snooze_until`, `404 not_found`
  for unknown sessions, unknown messages, or deleted messages, and `409 invalid_request` when the
  target is not an assistant message.
- Appends a durable `message.resolution` event
  (`{"message_id": "...", "state": "done" | "snoozed" | null, "snooze_until"?: "...", "updated_by?": "<device_id>"}`)
  so completion and snooze state sync live across devices and replay in `session.snapshot`, history,
  and SSE resume. The latest event per `message_id` wins. Backends omit `message.resolution` events
  for deleted messages.

### `DELETE /sessions/:id/questions/:question_id`

Dismisses an open question without answering it or starting an assistant turn (for example when the
user handles a relayed prompt directly on another machine).

- Capability-gated by `dismiss_question` in `GET /info` (`501 capability_unsupported` otherwise);
  requires an authenticated credential holding both `read` and `send` scopes.
- Atomically withdraws the open question, appends a durable `question.resolved` event
  (`{"session_id": "...", "question_id": "...", "status": "withdrawn", "resolved_by": "<device_id>"}`),
  and returns `204 No Content` (idempotent if already withdrawn).
- Returns `404 not_found` for unknown sessions or questions, and `409 question_closed` if the
  question was already answered or has expired.

### `POST /sessions/:id/stop`

`{"idempotency_key": "...", "target_id": "..."}`. Without `target_id` it stops the active run. A
`subagent_id` or `tool_call_id` stops only that work; a queued message's `message_id` cancels it
before it runs and emits durable `message.updated` (`status: "canceled"`). Backends return
`capability_unsupported` for targets they cannot stop. A repeated key returns the first answer and
stops nothing else, even when another run has started since; a repeat that arrives while the first is
still being handled waits for the same answer.

### `POST /sessions/:id/read`

`{"seq": 4211}` advances the device-independent read cursor. Lower values are ignored. The backend
broadcasts a live `session.updated` (without advancing `last_seq`) on both streams so every device
clears its badge, and SHOULD treat the cursor as acknowledgement that cancels pending out-of-band
escalations (such as a Pushover siren) for events at or before `seq`.

### 4.1 Session Lifecycle (`create_session`, `rename_session`, `archive_session`, `delete_session`)

All lifecycle routes return `501 capability_unsupported` when the corresponding capability is absent
or `false`. Create, rename, archive, and restore require `send` scope; delete requires both `read`
and `send` scopes.

- **Create (`POST /sessions`):** Idempotent via `idempotency_key` (UUIDv7). Accepts optional
  `title`, `agent_id` (must match an entry in `create_session.agents`), `context_id` (must match an
  entry in `create_session.contexts`; clients never send raw paths or commands), `initial_message`
  (when `allow_initial_message: true`, immediately starts the first run), `handoff` (when
  `create_session.handoff: true`, seeds the new session from a portable `HandoffArtifact` payload
  and starts its first context), and `options` (initial option values when declared in
  `create_session.options`). Returns `201` with `{"session": ...}` and broadcasts
  `session.updated` on `GET /events`. Invalid `agent_id`, `context_id`, `options`, or disallowed
  `initial_message` / `handoff` return `400 invalid_request`.
- **Rename (`PATCH /sessions/:id`):** Accepts `{"title": "..."}` (1–200 non-whitespace characters)
  to set a custom title, or `{"title": null}` to clear a custom title and restore the backend's
  derived or default title. Returns `200` with `{"session": ...}` (with optional
  `custom_title: true` when a user-set custom title is active) and broadcasts non-durable
  `session.updated` on both `GET /events` and `GET /sessions/:id/events`. Never allocates a durable
  `seq`.
- **Archive (`POST /sessions/:id/archive`):** Idempotent. Stops any active run (closing the agent
  process in a bridge), withdraws all pending approvals (`approval.resolved` with
  `status: "withdrawn"`) and open questions (`question.resolved` with `status: "withdrawn"`), sets
  `archived: true` and `archived_at`, and broadcasts `session.updated` on both streams. Archived
  sessions:
    - remain readable via `GET /sessions` (marked `archived: true`), `GET /sessions/:id/events`, and
      `GET /sessions/:id/history`, so history stays auditable and restores work cleanly;
    - do not contribute to active unread badges or push doorbells;
    - reject `POST /sessions/:id/messages` with `409 invalid_request` until restored.
    - Backends MUST reject archiving any `durable: true` session with `409 invalid_request`.
- **Restore (`POST /sessions/:id/restore`):** Idempotent. Clears `archived` and `archived_at`,
  returns `200` with `{"session": ...}`, and broadcasts `session.updated`.
- **Delete (`DELETE /sessions/:id`):** Capability-gated by `delete_session` and requires both
  `read` and `send` scopes (never invocable with a `send`-only token). Stops any active run,
  withdraws pending approvals and open questions, permanently removes the session and its durable
  history/search entries, broadcasts non-durable `session.deleted` (`{"session_id": "..."}`) on
  both `GET /events` and `GET /sessions/:id/events` before closing session streams, and returns
  `204 No Content`. Backends MUST reject deleting any `durable: true` session with
  `409 invalid_request` and return `404 not_found` for unknown sessions.

### 4.2 Session Options (`session_options`)

Backends declare per-session options (`select` or `boolean`) with an optional `category` hint
(`model | mode | effort | speed | other`), current `value`, and optional `mutable_during_run`
(default `true`).

- **Read:** Returned on `session.snapshot.options` on connect/reconnect and via
  `GET /sessions/:id/options` (`read` scope), returning `{"options": [...]}`.
- **Set:** `PUT /sessions/:id/options/:option_id` (`send` scope) with `{"value": "<string>" | boolean}`
  returns `200` with the **full** updated `{"options": [...]}` list because options can depend on
  each other (for example, changing `model` updates the available `effort` choices). Unknown
  sessions or option IDs return `404 not_found`; invalid types or unlisted select values return
  `400 invalid_request`; changing an option with `mutable_during_run: false` during an active run
  returns `409 run_active`.
- **Live updates:** When the backend or another device changes an option (such as an automatic model
  fallback), the backend emits non-durable `session.options.updated` (`options[]`, optional
  `changed_by: "user" | "backend"`, optional bounded `reason`) on `GET /sessions/:id/events`. Never
  allocates a durable `seq`.

### 4.3 Plans (`plans`)

Plans represent the agent's current step list as replaceable non-durable state (never persisted as
history rows in the durable event log):

- `plan.updated` carries `plan_id`, optional `run_id` and `title`, `entries[]` (`id?`, `content`,
  `status: "pending" | "in_progress" | "completed" | "canceled"`, `priority?: "low" | "medium" | "high"`),
  and `updated_at`. Each emission replaces the current plan whole.
- `plan.removed` (`plan_id?`, `run_id?`) clears the current plan.
- Reconnecting clients restore the active plan from `session.snapshot.plan`.
- When a run ends (`run.finished`), any plan scoped to that `run_id` clears automatically if
  `plan.removed` was not already sent; a session-level plan without `run_id` remains until replaced
  or explicitly removed.

### 4.4 Provider Waits & Actionable Session Errors (`wait_status`)

- **Provider waits (`RunWait`):** When an active run pauses for a provider rate limit
  (`rate_limit`), subscription quota reset (`quota_reset`), or automatic retry backoff
  (`retry_backoff`), the backend updates `run.wait.updated` (`{"run_id": "...", "wait": ...}`) and
  broadcasts `session.updated` with `status: "waiting"` and `wait` populated (`kind`, optional
  `provider` and `pool`, bounded plain-text `reason` <= 500 chars, optional `reset_at`, optional
  `attempt`/`max_attempts`, optional `retry_now`). Clearing the wait sends `wait: null` and restores
  `status: "working"` (or `"idle"` on completion). Wait state survives reconnect via
  `session.snapshot.active_runs[].wait` and `session.snapshot.session.wait` without writing to the
  durable log. Short retry backoffs never trigger push doorbells.
- **Retry now (`POST /sessions/:id/retry`):** Scope `send`, idempotent via `idempotency_key`,
  optional `run_id`. Triggers an immediate retry when the active wait advertises `retry_now: true`
  and returns `200 {"retried": true}`. Stopping a wait uses `POST /sessions/:id/stop`; the composer
  stays unlocked so follow-ups queue normally behind the wait.
- **Actionable session errors (`SessionError`):** When a session's agent is signed out
  (`auth_required`), crashed (`agent_crashed`), exhausted (`quota_exceeded`), or unhealthy
  (`unavailable`), the backend sets `SessionSummary.error` (`kind`, bounded plain-text `message`
  <= 500 chars, optional bounded plain-text `hint` <= 500 chars, optional `recoverable`,
  `updated_at`) and `status: "error"` on `session.updated` and `session.snapshot.session`. Clients
  render `message` and `hint` as plain text (never raw HTML or linkified URLs). Clearing the error
  sets `error: null`.

### 4.5 Run Usage & Optional Run Traces (`run_traces`)

- **Enriched `RunUsage`:** `run.finished.usage` and `RunTraceSpan.usage` carry optional run
  telemetry fields: `input_tokens`, `output_tokens`, `cache_read_tokens`, `cache_write_tokens`,
  `cost_usd`, `duration_ms` (non-negative integer milliseconds), `model_id`, `thinking_level`,
  `tool_calls_count` (non-negative integer), and `budget_remaining_usd`. All fields are optional so
  backends report only what they observe.
- **Run traces (`GET /sessions/:id/runs/:run_id/trace`):** When a backend advertises
  `capabilities.run_traces: true` (and the session does not override `run_traces: false`), callers
  holding the `read` scope can fetch a bounded flat list of execution spans for a run. Backends
  without the capability return `501 capability_unsupported`; unknown sessions or unknown/untraced
  runs return `404 not_found`.

```json
{
    "run_id": "run_pb_01",
    "trace_id": "trace_pb_01",
    "truncated": false,
    "spans": [
        {
            "span_id": "span_pb_01_root",
            "kind": "chat",
            "name": "reference-sim-v0",
            "started_at": "2026-12-14T15:00:01.000Z",
            "duration_ms": 2800,
            "usage": {
                "input_tokens": 180,
                "output_tokens": 95,
                "cache_read_tokens": 120,
                "cost_usd": 0.0032,
                "duration_ms": 2800,
                "model_id": "reference-sim-v0",
                "thinking_level": "high",
                "tool_calls_count": 2,
                "budget_remaining_usd": 4.9968
            },
            "status": "ok"
        },
        {
            "span_id": "span_pb_01_tool_1",
            "parent_span_id": "span_pb_01_root",
            "kind": "execute_tool",
            "name": "calendar.list_events",
            "started_at": "2026-12-14T15:00:01.300Z",
            "duration_ms": 420,
            "status": "ok"
        }
    ]
}
```

- **Metadata only & bounded:** `spans[]` contains at most `500` `RunTraceSpan` records; when a run
  exceeds the backend's cap, it truncates the list and sets `truncated: true`. Each span carries
  `span_id`, optional `parent_span_id`, `kind`, `name`, `started_at` (RFC 3339 UTC), `duration_ms`,
  optional `usage` (`RunUsage`), `status` (`ok | error | budget_exceeded | denied | canceled`), and
  optional `error_code`. Spans MUST carry metadata only—never raw tool arguments, tool outputs,
  prompts, or secrets.
- **Open span `kind`:** `RunTraceSpan.kind` is an open non-empty string, **not** a closed enum.
  Well-known values are borrowed from the OpenTelemetry GenAI `gen_ai.operation.name` vocabulary:
  `chat`, `execute_tool`, `invoke_agent`, `generate_content`, `text_completion`, `embeddings`, and
  `create_agent`. Because upstream OpenTelemetry GenAI conventions remain in development, USP names
  these well-known values directly and does not track upstream renames. Backends MAY emit custom
  kinds (for example `memory.recall` or `vendor.guardrail`), and clients MUST tolerate unknown
  values and render them generically.

#### Usage Summary (`GET /usage?days=N`, `usage_summary`)

`run.finished.usage` and the run trace answer what one turn cost. A backend advertising
`capabilities.usage_summary: true` also serves one backend-wide aggregate across runs to callers
holding the `read` scope. Backends without the capability return `501 capability_unsupported`.

- **Window:** `days` is a window of UTC days ending today (integer `1`–`90`, default `7`). Any other
  value, or a repeated `days` parameter, returns `400 invalid_request`. The backend clamps the window to what it retains and reports
  the covered UTC dates in `from` and `to` (`YYYY-MM-DD`, inclusive).
- **Backend-wide:** the summary is not per session, so it fits a backend with one long-lived chat
  (lean on `days` and the `caller` group) as well as one with many short sessions (the `session`
  group). There is no per-session filter, query language, or streaming; per-run detail stays in the
  run trace.
- **Optional sections:** a backend reports only what it observes, as with `RunUsage`.
    - `totals`: `input_tokens`, `output_tokens`, `cache_read_tokens`, `cache_write_tokens`,
      `cost_usd`, `requests`, and `runs`.
    - `budgets[]`: `key`, `unit`, `used`, `limit`, optional `resets_at`.
    - `days[]`: one totals row (plus `date`) per UTC day from `from` to `to`, oldest first, zero
      days included so clients draw without filling gaps.
    - `groups[]`: `dimension`, `rows[]`, `truncated`, and optional `from` when the group covers fewer
      days than the response. A row has `key`, optional `label` and `session_id`, the totals fields,
      and optional `calls`, `errors`, `p50_ms`, and `p95_ms`.
- **Open vocabularies:** `dimension` and `unit` are open non-empty strings, like `RunTraceSpan.kind`.
  Well-known dimensions are `caller`, `model`, `session`, and `tool`; well-known units are `usd` and
  `seconds`. Clients render unknown values generically.
- **Attribution:** totals and `session` rows count everything the backend attributes, including work
  that never produced a `run.finished` in a thread (schedules, compaction, triage), so they can
  exceed the sum of visible runs. A row without `session_id` holds what belongs to no listable
  session.
- **Bounded:** at most `90` day rows and `50` rows per group. Rows are ranked by `cost_usd`, then
  total tokens; when rows are cut, the group sets `truncated: true`.
- **Metadata only:** never prompts, tool arguments, tool outputs, or secrets. A `session` row
  carries only an id and title the caller could already list.

```json
{
    "from": "2026-12-18",
    "to": "2026-12-24",
    "totals": {
        "input_tokens": 48200,
        "output_tokens": 9100,
        "cache_read_tokens": 31000,
        "cost_usd": 1.84,
        "requests": 212,
        "runs": 64
    },
    "budgets": [
        {
            "key": "daily",
            "unit": "usd",
            "used": 0.42,
            "limit": 5,
            "resets_at": "2026-12-25T00:00:00Z"
        }
    ],
    "days": [
        { "date": "2026-12-18", "cost_usd": 0, "requests": 0, "runs": 0 },
        { "date": "2026-12-19", "cost_usd": 0.31, "requests": 40, "runs": 12 }
    ],
    "groups": [
        {
            "dimension": "caller",
            "truncated": false,
            "rows": [
                { "key": "chat", "label": "Chat", "cost_usd": 1.21, "runs": 41 },
                { "key": "schedule", "label": "Schedules", "cost_usd": 0.63, "runs": 23 }
            ]
        },
        {
            "dimension": "tool",
            "from": "2026-12-22",
            "truncated": false,
            "rows": [
                { "key": "web.fetch", "calls": 18, "errors": 1, "p50_ms": 420, "p95_ms": 1900 }
            ]
        }
    ]
}
```

The example abbreviates `days[]`; a real response lists every day from `from` to `to`.

## 5. Content-Bound Approvals

```json
{
    "session_id": "main",
    "approval_id": "appr_01",
    "tool_name": "mail_send",
    "args": { "to": ["pat@example.com"], "subject": "Thursday", "body": "..." },
    "action_hash": "sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
    "title": "Send email to pat@example.com",
    "risk": "high",
    "host_badge": "work",
    "warnings": ["CROSS-HOST WARNING"],
    "provenance": {
        "integrity": "untrusted",
        "confidentiality": "restricted",
        "sources": ["mail:vendor@external.example.com"]
    },
    "expires_at": "2026-12-14T15:19:00Z",
    "options": [
        { "id": "send", "label": "Send", "kind": "allow_once" },
        { "id": "deny", "label": "Don't send", "kind": "reject_once" }
    ]
}
```

- `action_hash` is `"sha256:" + hex(SHA-256(UTF8(tool_name) || 0x00 || UTF8(JCS(args))))`, where
  JCS is RFC 8785 JSON canonicalization. `args` is the complete bound payload (at most 256 KiB).
  Shared language-neutral test vectors live in `packages/protocol/vectors/jcs.json` and
  `packages/protocol/vectors/action-hash.json`.
- The client MUST recompute the hash from the `tool_name` and `args` it renders, show the preview
  from those same `args`, and keep approve controls disabled on mismatch. Echoing the hash then
  proves the approving device displayed exactly what will run. This is integrity binding, not a
  signature: the backend remains trusted.
- On `risk: "high"` the client MUST show every field of `args` in full, with long values expanded,
  before its approve control arms. A hash over text the user never saw binds nothing.
- Option `kind` uses ACP's values: `allow_once | allow_always | reject_once | reject_always`. Batch
  approval ("Approve all") selects only options with `kind: "allow_once"` (never `allow_always`) and
  MUST NOT sweep unreviewed `risk: "high"`, `provenance.integrity: "untrusted"`, or `propose_plan`
  approvals.
- **Optional `provenance` metadata:** An approval request may include
  `provenance: { "integrity": "trusted" | "untrusted", "confidentiality"?: "public" | "private" | "restricted", "scope"?: "turn" | "session", "sources"?: string[], "turn_sources"?: string[] }`.
  Like `warnings`, `provenance` is display metadata outside `action_hash`. `scope: "turn"` (the
  default when omitted) indicates untrusted content was read in the current turn or directly
  triggered the approval (with `turn_sources` optionally isolating current-turn sources from older
  session taint); `scope: "session"` indicates the current turn had no untrusted reads and taint is
  carried over from earlier turns in the conversation. When `provenance.integrity` is
  `"untrusted"`, clients MUST render a non-dismissible provenance banner surfacing `sources` (with
  overflow or session-only sources expandable in place) and enforce high-risk deliberate
  confirmation (hold-to-approve or accessible two-step confirm, never single-tap or batch sweep).
- **Multi-step plan approvals (`propose_plan` convention):** A multi-step plan is an ordinary
  approval with `tool_name: "propose_plan"` and
  `args: { "steps": [{ "tool_name": "<tool>", "args": { ... } }] }`. Because `action_hash` is
  computed over `"propose_plan"` and the full `args` object with the existing
  `SHA-256(tool_name || 0x00 || JCS(args))` rule, one hash binds every step and its exact arguments
  without a second hash rule or schema change. Clients MUST render `args.steps` as an ordered list
  with every step's tool badge and exact arguments (plus any step-level or top-level extra fields)
  expanded by default as exact, wrapping JSON preserving keys, types, and nesting (never flattened,
  never replaced by a server summary). Clients MUST disarm approval whenever any step is hidden,
  exclude `propose_plan` approvals from batch "Approve all", and disable approval on malformed plan
  payloads or hash mismatch. A plan is an ordered batch, not a transaction: backends execute steps
  in order, stop at the first failure, and report what completed.

### `POST /approvals/resolve`

```json
{
    "idempotency_key": "01945c90-7a10-7000-8000-000000000002",
    "resolutions": [
        {
            "approval_id": "appr_01",
            "option_id": "send",
            "action_hash": "sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"
        }
    ]
}
```

- More than one resolution requires `batch_approvals`. Multi-item batches containing any pending
  approval with `provenance.integrity: "untrusted"` are rejected unconditionally with
  `400 invalid_request` before any item is consumed. Otherwise, each item is verified and consumed
  atomically and independently. The response is `200` with one result per item: `status` is
  `resolved`, `action_hash_mismatch`, `already_resolved`, `expired`, `not_found`, or
  `invalid_option`.
- First valid resolution wins and is broadcast as `approval.resolved` on both the session stream and
  `GET /events` so every device collapses the card.
- `POST /approvals/resolve` returns `200` promptly after atomic state transition and broadcast;
  post-approval execution runs asynchronously so tool calls or LLM turns never block the HTTP
  response. Three backend execution models are supported, all observed through subsequent stream
  events:
    1. **Direct host execution** (backend executes the approved tool directly without an LLM turn,
       emitting `tool.started`/`tool.completed` with `approval_id` and no `run_id`, plus any result
       message or artifact).
    2. **Single-use grant + retry run** (backend records a consumed-once grant and starts a turn
       where the agent retries the exact tool call).
    3. **Resume a paused run** (backend unblocks an in-flight run, as in ACP).

## 6. Questions

`question.requested` lets an agent ask instead of guessing. `options[]` (`id`, `label`,
`description?`) render as quick replies; `description` is untrusted plain text. `multi_select: true`
lets one reply pick several options; omitted or `false` means single-select. `allow_text` permits a
free-form answer.

Answers are ordinary messages with `reply_to` set to the `question_id`, so they stay visible in the
thread and work from any client:

```json
{
    "idempotency_key": "01945c90-7a10-7000-8000-000000000002",
    "reply_to": "q_01",
    "option_ids": ["lint", "tests"],
    "text": "Skip the slow ones."
}
```

- `option_ids[]` names the selected options: non-empty when present, each id once, and at most one
  unless `multi_select` is `true`. An unknown id, a repeated id, or a second id on a single-select
  question returns `400 invalid_request`.
- `text` is the user's own free-form addition, not a copy of the labels. It may be omitted when
  options are selected, and combined with them when `allow_text` is `true`. When
  `allow_text: false`, a reply without `option_ids[]` returns `400 invalid_request` and the backend
  ignores `text`.
- The echoed `message.created` carries `option_ids[]` and a text part with the selected labels
  joined by `", "`, followed by `text` on a new line when present.

The first answer wins and is broadcast as `question.resolved` on both the session stream and
`GET /events`; later answers return `409 question_closed`.

### Grouped questions

An agent that has several related questions MAY ask them together. A grouped question is one
question: one `question_id`, one `expires_at`, one entry in `open_questions`, one doorbell, and one
`question.resolved`. It is answered, dismissed, or expired as a whole, and never partly.

`questions[]` holds 2 to 4 members, each with an `id` unique within the group, a short plain-text
`header`, and its own `prompt`, `options[]`, `multi_select?`, and `allow_text`, which mean what
they mean on a plain question. The top-level `prompt` summarizes the group for compact lines and
previews, `options` is empty, `allow_text` is `false`, and `multi_select` is omitted. A single
question MUST be sent without `questions`.

```json
{
    "session_id": "s_01",
    "question_id": "q_02",
    "prompt": "How should I ship this?",
    "options": [],
    "allow_text": false,
    "questions": [
        {
            "id": "target",
            "header": "Target",
            "prompt": "Where should it go?",
            "options": [
                { "id": "staging", "label": "Staging" },
                { "id": "prod", "label": "Production" }
            ],
            "allow_text": false
        },
        {
            "id": "notes",
            "header": "Notes",
            "prompt": "Anything to watch?",
            "options": [],
            "allow_text": true
        }
    ]
}
```

One message answers the whole group with `answers[]`, one entry per member:

```json
{
    "idempotency_key": "01945c90-7a10-7000-8000-000000000003",
    "reply_to": "q_02",
    "answers": [
        { "id": "target", "option_ids": ["staging"] },
        { "id": "notes", "text": "The migration is slow." }
    ]
}
```

- Each entry follows the `option_ids[]` and `text` rules above for its member, and MUST carry a
  selected option or, where `allow_text` is `true`, non-empty `text`.
- A missing, repeated, or unknown member, an entry that breaks its member's rules, a top-level
  `option_ids[]` or `text`, or `answers[]` sent to a plain question returns `400 invalid_request`.
  A rejected reply records nothing and the question stays open.
- The echoed `message.created` carries `answers[]` in member order (without ignored `text`) and no
  `option_ids`. Its text part has one block per member: `header: ` followed by the labels and text
  as for a plain question.

A channel that can only ask one thing at a time MAY present the members in turn, collecting answers
on the backend and resolving the group once all are in.

## 7. Artifacts

`kind` is `markdown | html | svg | diff | image | json | text | draft | card`. A `draft` is text
the user will send elsewhere; its optional `draft` field (`{"channel": "email" | "sms" | "other",
"to"?: "...", "subject"?: "..."}`) lets the client offer a prefilled hand-off. `inline_preview` is
at most 4 KiB.

When storing user message attachments as artifacts, backends map the normalized `mime_type` (lower-
cased, without parameters) to `ArtifactKind` as follows:

- `image/svg+xml` → `svg`
- other `image/*` → `image`
- `text/markdown`, `text/x-markdown` → `markdown`
- `text/html`, `application/xhtml+xml` → `html`
- `text/x-diff`, `text/x-patch` → `diff`
- `application/json`, `*/*+json` → `json`
- all other types (including `text/plain`, `text/csv`, `application/pdf`, archives, audio/video,
  and `application/octet-stream`) → `text` (non-text/binary MIME types omit `inline_preview` and
  render in clients via a safe binary metadata and Blob download card rather than UTF-8 decoding).

A `card` artifact carries structured, declarative UI JSON (`mime_type:
"application/vnd.unharness.card+json"`, validated by `CardArtifactSchema` with `version: 1`,
optional top-level `title` / `subtitle` / `badge` / `tone`, and `blocks[]`). Clients render cards
natively without executing untrusted tool HTML or JavaScript, and fall back to the JSON viewer when
a payload fails schema validation. Supported block types are:

- `header`: `title`, optional `subtitle`, `badge`, `tone` (`neutral | accent | ok | warn | error`).
- `fields`: `items[]` of `{ label, value, mono?, copyable? }`.
- `table`: `columns[]` (`{ key, label, align? }`), `rows[]` (primitive string/number/boolean cells
  or `{ text, badge?, tone?, mono? }`), optional `sortable`.
- `list`: `items[]` of `{ title, subtitle?, badge?, tone?, mono? }`.
- `callout`: `tone`, `text`.
- `code`: `code`, optional `language`, `label`.
- `section`: collapsible disclosure with `title`, optional `default_open`, and nested `blocks[]`
  (bounded to max nesting depth 3).
- `actions`: `items[]` restricted strictly to `send_message` (`label`, `text`, optional `confirm?`;
  clients MUST prefill the composer for user review and never silently auto-send), `open_artifact`
  (`label`, `artifact_id`; clients MUST open only artifacts referenced in the session), `open_url`
  (`label`, `url` restricted to `http:` / `https:` without embedded credentials, displaying the
  destination host), and `resolve` (`label`, `state`: `"done" | "snoozed"`, `snooze_seconds`
  required for `"snoozed"` between `60` and `2592000` seconds; invokes
  `PUT /sessions/:id/messages/:message_id/resolution` directly on the owning assistant message with
  zero LLM turns). Each action accepts an optional `placement?: "primary" | "overflow"` (default
  `"primary"`) so backends can move secondary meta-actions into the card's header overflow menu.
  Card actions MUST NEVER resolve approvals or execute scripts.

A `handoff` artifact carries a portable thread-handoff JSON payload (`mime_type:
"application/vnd.unharness.handoff+json"`, validated by `HandoffArtifactSchema` with `version: 1`,
`source_backend_id`, `source_session_id`, `title`, `goal`, `summary`, `constraints[]`, `files[]`
of `{ path, note? }`, transcript `anchors[]` of `{ entry_id, preview? }`, optional `git`
(`{ repo?, branch?, base_sha? }`), and `open_questions[]`). Because the client is the only party
that can reach multiple paired backends, the client displays the full handoff payload (including
untruncated source identifiers) before sending and forwards only the exact rendered fields—stripping
any unknown fields—to the chosen receiving backend via `POST /sessions` (`handoff`) when that
backend advertises `capabilities.create_session.handoff: true`.

`GET /artifacts/:id` serves the full body with `ETag`, `X-Content-Type-Options: nosniff`, and
`Content-Security-Policy: sandbox; default-src 'none'` so direct navigation can never execute it.

## 8. Transcription & Read Aloud

`POST /transcribe` takes raw audio (`Content-Type: audio/webm;codecs=opus` or `audio/mp4`) and
returns `{"text": "..."}`. The client places the transcript in the composer for review; sending is
an ordinary message with `client_context.input: "voice"`. `capabilities.voice_stt` is either `true`
or an object `{ "models"?: [{ "id", "label" }], "default_model"?: string }`; the object form also
means supported. When models are advertised, the client may pick one with the optional
`?model=<id>` query parameter (a non-secret model id, never a credential); unlisted models fail
closed with `400 invalid_request`, and omitting it uses `default_model`.

`POST /sessions/:id/messages/:message_id/speech` (capability-gated by `voice_tts`, `read` scope)
synthesizes spoken audio for a settled assistant message with non-empty text and returns binary
audio (`audio/mpeg`, `audio/wav`, or `audio/ogg`) with `Cache-Control: no-store`. An optional JSON
body `{ "model"?: string, "voice"?: string }` overrides the backend's configured defaults when the
requested model and voice are listed in `capabilities.voice_tts.models`; unknown or unavailable
selections fail closed with `400 invalid_request`. Unknown or deleted messages return `404
not_found`, and non-assistant or textless messages return `409 invalid_request`. Backends should
stream the audio body as it is synthesized (chunked `audio/mpeg` is the most widely streamable
type) rather than buffering the whole clip; clients play it progressively through Media Source
Extensions where the browser supports the response type and fall back to buffered playback
otherwise.

## 9. Content-Free Push Doorbell

A client install has one push backend: its **home backend**, the one that served the client bundle.
Web Push binds each service worker registration to a single VAPID key, so secondary backends cannot
wake the client directly; their attention reaches the user through the home backend's agent or on
next open.

```json
{
    "kind": "approval",
    "backend_id": "acme-personal",
    "session_id": "main",
    "target_id": "appr_01945c",
    "urgency": "high",
    "expires_at": "2026-12-14T15:19:00Z",
    "badge": 2
}
```

- `kind` is `approval | question | message`; `target_id` names the card or message to open.
- `urgency` is `low | normal | high` and maps to the RFC 8030 `Urgency` header on Web Push
  delivery. `low` requests quiet presentation (`silent: true` in `showNotification(...)`) for
  scheduled digests and batched summaries while still displaying a visible notification.
- `tag` (optional, 1–128 characters matching `^[A-Za-z0-9._:/-]+$`) overrides the notification
  coalescing tag so distinct proactive alerts in the same session do not clobber each other in the
  OS tray. When omitted, notifications default to `session_id` as their `tag` so repeated doorbells
  collapse on engines that coalesce tags (note: iOS 18.4+ currently stacks matching tags in
  Notification Center per WebKit bug 319860, so clients should not depend on tag replacement to hide
  stale prompts). Both `tag` and `urgency` are part of the doorbell object and are therefore
  authenticated in the sealed preview AAD.
- `badge` is the backend's current count of pending approvals plus open questions. On declarative
  engines the top-level `app_badge` integer sets the icon badge directly; on non-declarative
  engines the worker sets it from `badge` via `navigator.setAppBadge()`.
- Every doorbell MUST produce a visible notification. iOS revokes subscriptions that receive silent
  pushes, so push is never used for background sync.
- Backends MUST set the VAPID `sub` claim to a real `https://` origin (such as the home backend's
  HTTPS URL) or a real `mailto:` domain; Apple APNs (`web.push.apple.com`) rejects synthetic
  `.test` domains.
- `POST /push/subscriptions` takes the browser's `PushSubscription` JSON plus an optional
  `preview_key`, and is idempotent by `(device_id, endpoint)`: re-registering updates and returns
  the existing subscription ID. Re-registering with `preview_key: null` (or omitted) deletes any
  stored `preview_key` for that subscription while keeping push active, so turning previews off
  clears the server copy immediately.

### Notification Text

What a notification says is the device's choice, made in client settings:

1. **Sealed preview** (`push.sealed_previews`). The device registers a `preview_key`: 32 random
   bytes it generated, base64url-encoded, stored in device IndexedDB and imported on demand as a
   non-extractable AES-GCM key in the service worker (avoiding structured-cloned `CryptoKey`
   records, which iOS WebKit wraps with a `WhenUnlocked` Keychain item that fails during
   locked-screen push wakes). The backend stores it with the subscription, deletes both together,
   and adds `sealed` to that device's doorbells:
   `{"nonce": "<base64url, 12 random bytes>", "ciphertext": "<base64url>"}`. The ciphertext is
   AES-256-GCM over UTF-8 JSON `{"title": "...", "body": "..."}` of at most 1 KiB, with the JCS
   encoding of the doorbell without `sealed` as associated data. The worker decrypts and shows it
   with the backend unreachable, and no relay ever holds the plaintext.
2. **Fetched title.** Against a backend without sealed previews, the worker may fetch a title from
   `GET /attention` (for `approval` or `question`) or `GET /sessions` (for `message`), bounded by a
   3-second timeout and never by opening an SSE stream.
3. **Generic prompt.** With previews off, or when a path above fails (no key, failed authentication
   tag, expired doorbell, unreachable backend), the worker shows a fixed prompt built from cached
   backend metadata (_"Approval waiting · Personal Assistant"_).

### Delivery Format

The push message body is a declarative push message (W3C Push API):

- Top-level `web_push: 8030`, `mutable: true`, and integer `app_badge` set from `badge` (putting
  `app_badge` only inside `notification` leaves `event.appBadge === null` on iOS WebKit).
- A `notification` object with `mutable: true` (retained alongside top-level `mutable: true` for
  Safari 18.4+ compatibility), fixed generic `title` and `body` strings chosen by `kind`, a **full
  absolute HTTPS** `navigate: "<home origin>/s/<session_id>/<target_id>"` (origin-relative `/s/...`
  is rejected by WebKit's declarative parser and falls back to classic push),
  `tag: "<doorbell.tag ?? session_id>"`, and `data` holding the doorbell.

Engines with declarative support show the generic notification and update the Home Screen badge
even when the service worker fails or is absent, which removes the silent-push revocation risk.
When the worker runs on a mutable declarative push, Safari hands the proposed notification on
`event.notification` (with `event.data === null` and `event.appBadge` populated from top-level
`app_badge`) and the worker replaces it via `registration.showNotification(title, options)` as
described under Notification Text. **Always pass a valid top-level absolute `navigate` URL in
`options` to `registration.showNotification(...)`:** on iOS WebKit, omitting `options.navigate`
during a declarative push rejects with a `TypeError` and silently falls back to the generic
notification. **Do not await `navigator.setAppBadge()` inside a declarative push SW handler
(`event.notification !== null`):** on iOS WebKit it hangs inside `event.waitUntil()`, causing a
timeout back to the generic fallback; rely on top-level `app_badge` instead, and call
`navigator.setAppBadge()` only on the classic non-declarative path (`event.data !== null`). Engines
without declarative support hand the same JSON to the worker on `event.data`. Tapping the
notification opens or focuses the installed PWA at `/s/<session_id>/<target_id>`, and the client
normalizes ephemeral approval/question targets back to `/s/<session_id>` with `history.replaceState`
once focused (legacy `#open=<session_id>/<target_id>` fragments are also stripped and normalized).

### Presence & Cross-Device Push Suppression

Because iOS WebKit displays the generic fallback whenever a mutable declarative push worker omits
`showNotification(...)` (and revokes classic subscriptions after repeated silent pushes),
notification suppression MUST happen server-side before dispatching a doorbell—never inside the
service worker.

`POST /presence` (scope `read`) accepts `{"state": "focused" | "visible" | "hidden", "session_id"?: "<id>" | null}`
and returns `{"state": "...", "session_id": "..." | null, "expires_at": "<RFC 3339>"}`. Records are
ephemeral, keyed by `device_id`, and expire automatically (default 60s TTL; clients send transitions
immediately and heartbeat every ~30s while visible/focused, and clear on device revocation):

- **`focused`** (`document.visibilityState === "visible" && document.hasFocus()`): if any device is
  actively `focused` on `session_id` with a fresh TTL, the backend suppresses doorbells for
  `session_id` across **all** devices.
- **`visible`** (`visibilityState === "visible" && !document.hasFocus()`, e.g. a tab open on a
  second monitor or behind another window): the backend suppresses doorbells for **that device
  only** (its live SSE stream already renders the update) while **still delivering to other
  devices** (such as a phone). Clients gate automatic `POST /sessions/:id/read` advancement on
  window focus so unattended open tabs do not silently mark messages read.
- **`hidden` / expired / other session**: doorbells deliver normally.

For `kind: "message"` doorbells, backends MAY also apply a short read-cursor grace window (default
2.5s): if `read_seq` advances past the message's `seq` before the window expires, the backend
cancels push dispatch.

## 10. Bridging Coding Agents

`packages/bridge` exposes coding agents over USP behind three adapter tiers (`docs/architecture.md`
§1, §9): **ACP** (v2 negotiated with v1 fallback), **native** (Pi RPC first), and text-only
**`exec`**.

### Spike Findings (Real-Agent Baseline)

Before finalizing the additive session model in §2–§4, a throwaway spike drove live agents into
`SessionEventLog`: `@agentclientprotocol/claude-agent-acp` over stdio under both ACP v1
(`protocolVersion: 1`) and ACP v2 (`protocolVersion: 2`), and `pi --mode rpc --no-session` (v1.10.0)
over strict LF-only JSONL.

- **What maps losslessly:**
    - _ACP v1 & v2:_ streaming `agent_message_chunk` / `agent_thought_chunk` -> `text.delta` /
      `thinking.delta` + durable `message.created`; `session/cancel` -> `POST /stop`;
      `session/request_permission` -> content-bound `approval.requested` hashed over raw tool input;
      `configOptions` (`select` + `boolean` options such as `model`, `effort`/`thought_level`,
      `fast`/`speed`, `mode`, `agent`) -> `SessionOption`; `available_commands_update` ->
      per-session `commands[]`; `session_info_update` -> `session.updated` title; `auth/status_update`
      -> `SessionError` (`auth_required`); ACP v2 `session/prompt` (`idempotencyKey` + immediate
      acceptance) + `state_update` (`running` / `idle` with `stopReason` and `usage`) ->
      `run.started` / `run.finished`; ACP v2 `session/list` / `session/resume` / `session/close` ->
      session continuity and archive.
    - _Pi RPC:_ `prompt` (`disposition: "started" | "queued" | "handled"`), `abort`, `clear_queue` map
      onto USP `POST /messages` and `POST /stop`. Every new message is a `prompt` with
      `streamingBehavior: "steer" | "followUp"`, which Pi queues into a running turn or starts a run
      with. Its `steer` and `follow_up` commands only queue, so they serve only to put back waiting
      messages after a stop, which must not start a run. `message_update`
      deltas -> `text.delta` / `thinking.delta`; `message_end` -> `message.created`;
      `tool_execution_start` / `update` / `end` -> `tool.*`; `agent_start` / `agent_settled` ->
      `run.started` / `run.finished`; `get_commands` (67 commands observed live) -> per-session
      `commands[]`; `set_model` / `set_thinking_level` + `get_available_*` -> `SessionOption`;
      `auto_retry_start` / `auto_retry_end` -> `RunWait` (`retry_backoff`); `compaction_end` ->
      `marker.created` (`context_compacted`).
- **What is lossy:**
    - _ACP v1:_ `session/prompt` blocks until turn end with no mid-run steer (`steer: false`);
      `tool_call` / `tool_call_update` patch semantics collapse into USP `tool.started` /
      `tool.progress` / `tool.completed`; `session/load` replays raw history that the bridge must
      deduplicate against its own SQLite log; `modes` are legacy compared to `configOptions`; quota
      data only appears in vendor `_meta.quota` until `quota/status` lands.
    - _ACP v2:_ `tool_call_update` arrives as incremental upserts (e.g., an initial `pending` stub
      with `rawInput: {}` followed by a patch with the real `rawInput` and `title`), so the bridge
      must merge patches by `toolCallId` before computing `args_preview` or hashing approval inputs;
      default agent modes may auto-approve tools unless the bridge explicitly enforces the
      operator's permission policy; `cursor_update` (fork/rewind) has no USP counterpart.
    - _Pi RPC:_ Pi executes tools without per-call permission prompts (`approvals: false`);
      `extension_ui_request` emits non-interactive widgets/status updates (5 observed on startup)
      alongside interactive dialogs, so only interactive prompts map to `question.requested` and
      status/widget requests are dropped; `entry_appended` custom entries are unmapped.
- **What USP previously lacked (now closed by §2–§4 above):** structured session creation options
  (`agents`, `contexts`, `options`), rename/archive lifecycle, session metadata (`agent`,
  `context[]`), per-session capability and command overrides, `select`/`boolean` session options
  with dependent updates, non-durable `plan.updated` / `plan.removed`, and `RunWait` / `SessionError`.

### 10.1 ACP v1 Mapping

| ACP v1 Primitive                                     | USP Equivalent                                                                             | Fidelity |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------ | -------- |
| `initialize` (`protocolVersion: 1`)                  | Adapter handshake; sets per-session `capabilities` (`steer: false`)                        | Lossless |
| `session/new` (`cwd`, `mcpServers`)                  | `POST /sessions` (`context_id` -> operator-confined `cwd`)                                 | Lossless |
| `session/load`                                       | Bridge lazy-resume; replayed updates deduplicated against SQLite log                       | Lossy    |
| `session/prompt` (blocks until `stopReason`)         | `POST /messages` (`202` async) -> `run.started` ... `run.finished` (`usage`)               | Lossy    |
| `session/cancel`                                     | `POST /sessions/:id/stop`                                                                  | Lossless |
| `agent_message_chunk` / `agent_thought_chunk`        | `text.delta` / `thinking.delta`, finalized as durable `message.created`                    | Lossless |
| `tool_call` / `tool_call_update`                     | `tool.started` / `tool.progress` / `tool.completed`; diffs -> `diff` artifact              | Lossy    |
| `session/request_permission`                         | `approval.requested` (`action_hash` over raw `toolCall.rawInput`, option `kind` kept)      | Lossless |
| `plan` / `plan_update` / `plan_removed`              | `plan.updated` / `plan.removed` (non-durable, snapshot-restored)                           | Lossless |
| `configOptions` / `session/set_config_option`        | `GET /options`, `PUT /options/:id`, `session.options.updated`                              | Lossless |
| `modes` / `session/set_mode` / `current_mode_update` | Synthesized into a `category: "mode"` `select` `SessionOption` when `configOptions` absent | Lossy    |
| `available_commands_update`                          | Per-session `SessionSummary.commands[]` via `session.updated`                              | Lossless |
| `session_info_update` / `session/set_title`          | `SessionSummary.title` via `session.updated` / `PATCH /sessions/:id`                       | Lossless |
| `subagent_update`                                    | `subagent.started` / `subagent.completed`                                                  | Lossy    |
| `auth/status` / `auth/status_update`                 | `SessionSummary.error` (`kind: "auth_required"`) via `session.updated`                     | Lossless |
| `quota/status` / `Quota exceeded` (Draft RFD)        | `RunWait` (`kind: "quota_reset"`, `reset_at`, `pool`, `reason`) / `SessionError`           | Lossy    |
| `fs/*`, `terminal/*` client tools                    | Not advertised by bridge (violates no-file-browser / no-terminal non-goals)                | Unmapped |

### 10.2 ACP v2 Mapping

| ACP v2 Primitive                                                | USP Equivalent                                                                                  | Fidelity |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | -------- |
| `initialize` (`protocolVersion: 2`, `info`, `capabilities`)     | Adapter handshake (preferred over v1); per-session `capabilities` (`steer: false`)              | Lossless |
| `session/new` / `session/list` / `session/close`                | `POST /sessions`, `GET /sessions` discovery, `POST /sessions/:id/archive`                       | Lossless |
| `session/resume` (`replayFrom`) + `replay_complete`             | Bridge resume; `replayFrom` avoids redundant replay, deduplicated against SQLite log            | Lossless |
| `session/prompt` (`idempotencyKey`, immediate ack)              | `POST /messages` (`idempotency_key`, `202` async)                                               | Lossless |
| `state_update` (`running` / `idle` / `requires_action`)         | `run.started`, `run.finished` (`stopReason`, `usage`), `SessionSummary.status`                  | Lossless |
| `session/cancel` / `tool_call/cancel`                           | `POST /sessions/:id/stop` (run-level or `target_id: tool_call_id`)                              | Lossless |
| `agent_message_chunk` / `agent_thought_chunk` + whole upserts   | `text.delta` / `thinking.delta`, finalized as durable `message.created`                         | Lossless |
| `tool_call_update` (upsert patches) + `tool_call_content_chunk` | Merged by `toolCallId` -> `tool.started` / `tool.progress` / `tool.completed` + `diff` artifact | Lossy    |
| `terminal_update` / `terminal_output_chunk`                     | Display-only output streamed into `tool.progress` (bounded, ANSI-stripped)                      | Lossy    |
| `session/request_permission` (`title`, `subject`)               | `approval.requested` (`action_hash` over merged raw tool input, option `kind` kept)             | Lossless |
| `elicitation/create` / `elicitation/complete`                   | `question.requested` / `question.resolved` (simple choices/text; complex forms degraded)        | Lossy    |
| `plan_update` / `plan_removed`                                  | `plan.updated` / `plan.removed` (non-durable, snapshot-restored)                                | Lossless |
| `config_option_update` / `session/set_config_option`            | `GET /options`, `PUT /options/:id`, `session.options.updated` (`select` + `boolean`)            | Lossless |
| `available_commands_update` / `session/options`                 | Per-session `SessionSummary.commands[]` via `session.updated`                                   | Lossless |
| `session_info_update` / `session/set_title`                     | `SessionSummary.title` / `PATCH /sessions/:id`                                                  | Lossless |
| `compaction_update`                                             | `marker.created` (`kind: "context_compacted"`)                                                  | Lossless |
| `subagent_update` / `session_message`                           | `subagent.started` / `subagent.completed`                                                       | Lossy    |
| `auth/status` / `auth/status_update`                            | `SessionSummary.error` (`kind: "auth_required"`)                                                | Lossless |
| `quota/status` / `Quota exceeded` (Draft RFD)                   | `RunWait` (`kind: "quota_reset"`, `reset_at`, `pool`) / `SessionError`                          | Lossy    |
| `cursor_update` / `session/fork` / prompt suggestions           | Not mapped (USP append-only non-goal; ignored per forward-compatibility rules)                  | Unmapped |

### 10.3 Pi RPC Mapping (`pi --mode rpc`)

| Pi RPC Command / Event                                    | USP Equivalent                                                                               | Fidelity |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------- | -------- |
| `prompt` (`disposition: started\|queued\|handled`)        | `POST /messages` (`202` with matching `disposition`)                                         | Lossless |
| `steer` / `follow_up` (`streamingBehavior`)               | `POST /messages` (`mode: "steer" \| "follow_up"`); advertises `steer: true, follow_up: true` | Lossless |
| `abort`                                                   | `POST /sessions/:id/stop` (active run)                                                       | Lossless |
| `clear_queue`                                             | `POST /sessions/:id/stop` (`target_id: message_id` -> `message.updated` `canceled`)          | Lossy    |
| `agent_start` / `agent_settled`                           | `run.started` / `run.finished` (`aborted` -> `stopped`, else `completed`)                    | Lossless |
| `message_update` (`text_delta`, `thinking_delta`)         | `text.delta` / `thinking.delta`                                                              | Lossless |
| `message_end`                                             | Durable `message.created` (`parts[]` with `text` and `thinking`)                             | Lossless |
| `tool_execution_start` / `update` / `end`                 | `tool.started` / `tool.progress` / `tool.completed`                                          | Lossless |
| `get_commands`                                            | Per-session `SessionSummary.commands[]`                                                      | Lossless |
| `set_model` / `set_thinking_level` + `get_available_*`    | `SessionOption` (`category: "model"` and `category: "effort"`), `session.options.updated`    | Lossless |
| `set_session_name` / `session_info_changed`               | `PATCH /sessions/:id` / `session.updated` (`title`)                                          | Lossless |
| `compaction_end`                                          | `marker.created` (`kind: "context_compacted"`)                                               | Lossless |
| `auto_retry_start` / `auto_retry_end` / `abort_retry`     | `RunWait` (`kind: "retry_backoff"`, `attempt`, `max_attempts`, `reset_at`) / `stop`          | Lossless |
| `extension_ui_request` (confirm / select / input)         | `question.requested` / `question.resolved` (interactive dialogs only; widgets dropped)       | Lossy    |
| Session JSONL files (`--session`, `get_state`)            | `GET /sessions` list and resume by native session ID (terminal continuity)                   | Lossless |
| Tool permission prompts                                   | None — Pi executes tools without prompts; advertises `approvals: false` (operator opt-in)    | Unmapped |
| `fork` / `clone` / `get_tree` / `entry_appended` / `bash` | Not mapped (USP non-goals: no fork, no raw shell endpoint)                                   | Unmapped |

### 10.4 `exec` Adapter Mapping (Text-Only Fallback)

| `exec` Primitive                                   | USP Equivalent                                                                                   | Fidelity |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------ | -------- |
| Operator-configured `argv` + prompt on `stdin`     | `POST /messages` -> `run.started`; client never supplies command or arguments                    | Lossless |
| `stdout` byte stream (ANSI-stripped, size-bounded) | `text.delta`, finalized as durable `message.created` on exit                                     | Lossy    |
| Process exit code (`0` vs non-zero)                | `run.finished` (`completed` vs `failed` with bounded `stderr` excerpt)                           | Lossy    |
| `SIGINT` -> grace period -> `SIGKILL`              | `POST /sessions/:id/stop` -> `run.finished` (`stopped`)                                          | Lossless |
| Bridge-side follow-up queue                        | `follow_up: true`, `steer: false` (queued messages start next process after exit)                | Lossless |
| Tool calls, approvals, questions, options, plans   | Not supported (`approvals: false`, `questions: false`, `session_options: false`, `plans: false`) | Unmapped |
| Conversation memory                                | Whatever the configured command maintains itself (e.g. a resume flag in operator config)         | Lossy    |

## 11. Live Voice

Live Voice lets a fast, full-duplex realtime voice model front the durable agent while keeping
provider credentials, prompts, sideband control, and agent orchestration strictly on the backend.
It is additive and coexists with review-first `voice_stt` dictation (§8): backends that omit
`capabilities.live_voice` or set it to `false` are unaffected.

### Capability Negotiation

`GET /info` advertises `capabilities.live_voice` when enabled:

```json
{
    "transports": ["websocket", "webrtc"],
    "voices": [
        { "id": "ash", "label": "Ash" },
        { "id": "coral", "label": "Coral" }
    ],
    "default_voice": "ash",
    "context_staging": true
}
```

- `transports` lists only the transports the operator enabled (`"websocket"` and/or `"webrtc"`, at
  least one). A backend MUST advertise `"webrtc"` only when its operator explicitly opted into
  classical DTLS-SRTP/ICE media (`docs/security.md` §9).
- `voices` and `default_voice` are optional operator-configured voice choices.
- `context_staging: true` enables `POST /sessions/:id/live/calls/:call_id/context`.

### Call Lifecycle & Single-Call Transfer

All Live Voice HTTP routes require both `read` and `send` scopes plus exact `Origin` /
`Sec-Fetch-Site: same-origin` validation on cookie auth, and return `501 capability_unsupported`
when `live_voice` or the requested transport is disabled.

- **`POST /sessions/:id/live/calls`** (requires `idempotency_key`): starts or transfers a call on
  session `:id` and returns `201 Created`.
    - For `transport: "webrtc"`, the request carries `{ idempotency_key, transport: "webrtc",
voice?, sdp_offer }` and returns `{ call_id, transport: "webrtc", sdp_answer, expires_at? }`.
      Media flows directly between the browser and the provider while the backend brokers SDP and
      holds the provider sideband.
    - For `transport: "websocket"`, the request carries `{ idempotency_key, transport: "websocket",
voice? }` and returns `{ call_id, transport: "websocket", audio_path, audio_ticket,
sample_rate, encoding, expires_at? }`. The backend relays audio between the same-origin
      WebSocket and the provider (or a self-hosted model).
- **Single call per session with transfer:** A session holds at most one active call. Starting a
  new call while another device holds one ends the previous call with ephemeral `live.ended`
  (`reason: "transferred"`), closes its provider connection, and moves the controller's bounded
  conversational memory to the new call.
- **`DELETE /sessions/:id/live/calls/:call_id`** closes the provider session, releases the
  single-call lock, emits `live.ended` (`reason: "ended"`), appends the call-end transcript
  artifact, and returns `204 No Content` (idempotent if already ended).

### WebSocket Authentication & Audio Framing (`transport: "websocket"`)

Browsers cannot attach an `Authorization` header to `new WebSocket(...)`, and credentials MUST
NEVER appear in URLs:

1. `POST /sessions/:id/live/calls` mints a single-use 256-bit random `audio_ticket` (43-character
   unpadded base64url), stored on the server only as `SHA-256(audio_ticket)` and expiring within
   30 seconds.
2. The client opens `WS /usp/v1/sessions/:id/live/calls/:call_id/audio` (same-origin `wss:`). The
   server validates exact `Origin` on the HTTP Upgrade request and fails closed with `403` on
   mismatch or omission.
3. Immediately after open, the client sends the ticket as the first JSON text frame:
   `{"type": "auth", "ticket": "<audio_ticket>"}`. The server verifies the ticket in constant time,
   consumes it atomically once, and replies with
   `{"type": "ready", "call_id": "...", "sample_rate": 24000, "encoding": "pcm16"}`. If no valid
   `auth` frame arrives within 5 seconds (or the ticket is invalid, expired, or reused), the server
   closes the socket with code `4401`. This flow is identical for cookie and bearer credentials, so
   secondary backends reuse it unchanged.

Once authenticated, the WebSocket carries:

- **Binary frames:** mono little-endian signed 16-bit PCM (`pcm16`) at the negotiated `sample_rate`
  in both directions.
- **JSON text frames (control):**
    - Client -> server: `{"type": "auth", "ticket": "..."}`, `{"type": "mute", "muted": true|false}`,
      `{"type": "flush"}` (barge-in: interrupts assistant audio), `{"type": "ping", "ts"?: "..."}`.
    - Server -> client: `{"type": "ready", "call_id": "...", "sample_rate": 24000, "encoding": "pcm16"}`,
      `{"type": "flush"}` (drop queued client playback buffers immediately),
      `{"type": "pong", "ts"?: "..."}`, `{"type": "error", "code": "...", "message": "..."}`.

### Silent Context Staging & On-Demand Composer Pull

All three endpoints below are gated by `context_staging: true`:

- **`POST /sessions/:id/live/calls/:call_id/context`** (requires `idempotency_key`, `text` and/or
  `attachments` bounded by `max_attachment_bytes`, or `empty: true` paired with `pull_id`): stages
  reference notes or images for the next spoken delegation without starting an agent turn or
  interrupting the call. When `pull_id` is supplied, it correlates the response to a pending
  `live.composer_pull` request from the voice model. Returns `202 Accepted` with
  `{"staged_id": "...", "call_id": "..."}` (or `{"call_id": "...", "empty": true}` for an empty
  pull reply).
- **`DELETE /sessions/:id/live/calls/:call_id/context/:staged_id`**: removes a previously staged
  item before it is consumed by a delegation and returns `204 No Content` (idempotent if already
  removed or consumed).
- **`PUT /sessions/:id/live/calls/:call_id/composer`**: reports privacy-preserving composer draft
  presence metadata (`has_text`, `char_count`, `line_count`, `has_urls`, `attachment_count` —
  never draft text or URLs) and returns `204 No Content`. The voice model sees only presence
  metadata until the user explicitly references the draft on a finalized speech turn and the model
  invokes `take_composer_draft`, which emits an ephemeral `live.composer_pull` SSE event to the
  active client.

### Ephemeral `live.*` Events & Durable Trace

- **Ephemeral session SSE events (`GET /sessions/:id/events`):** `live.started`, `live.transcript`,
  `live.status` (including optional `staged_count`), `live.composer_pull`, and `live.ended` carry no
  `seq` or SSE `id` and are never persisted or replayed.
  Rapid conversational chatter stays out of the durable timeline. On connect or resume, if a call
  is active, the server re-sends `live.started` and the latest `live.status` before
  `replay.complete` so every device mirrors who holds the call.
- **Required durable trace:**
    - Every delegated or steering turn submitted by the voice model appends an ordinary durable
      `message.created` with `role: "user"`, `origin: "user"`, `channel: "live_voice"`, and the
      delegated task as its text part, so the thread records why the agent acted and clients label
      the bubble as spoken. (The controller also passes the user's verbatim finalized transcript to
      the backend for provenance.)
    - Ending a call creates a Markdown transcript artifact (`kind: "markdown"`,
      `mime_type: "text/markdown"`, titled with the call's duration, emitting `artifact.created`)
      and appends one durable `message.created` (`role: "system"`, `origin: "user"`,
      `channel: "live_voice"`) with an `artifact` part referencing it.
