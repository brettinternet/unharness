# Unharness Session Protocol (USP v1)

USP v1 is a minimal HTTP + resumable SSE contract between the **Unharness Client** and any **Agent
Backend**.

## Why Another Protocol

ACP connects one editor to one agent over JSON-RPC. AG-UI streams one request-scoped run into one
frontend. Neither defines what an assistant you carry across devices needs: several devices
mirroring one session, replay after a phone sleeps, runs the server starts on its own (schedules,
alerts), cross-session attention and read state, content-bound approvals, and push doorbells. USP
is only that layer. Bridges map ACP and AG-UI onto it (§10); USP does not replace them.

Design lineage:

- **Session lifecycle, replay, permission options, and child tasks** follow **ACP** (stable
  protocol v1; protocol v2 and the Streamable HTTP transport are drafts as of 2026-12).
- **Turn events** follow the **AG-UI** event model (start/content/end deltas plus snapshots, tool
  call lifecycles, interrupts). USP aligns with its concepts, not its wire names, while the AG-UI
  1.0 spec is still marked draft.
- **Additive durable-assistant primitives:** mid-run `steer` / `follow_up` / `stop`,
  server-originated runs, questions, read cursors, content-bound approvals, and content-free push
  doorbells.

## 1. Conventions

- **Base path:** `/v1`
- **Content type:** `application/json; charset=utf-8`, except SSE (`text/event-stream`) and audio
  uploads.
- **Authentication:** `Authorization: Bearer <device token>` on every request, **including SSE**
  (read with `fetch()` streaming), or the same-origin `HttpOnly; Secure; SameSite=Strict` cookie
  issued at pairing (§2.1). **Credentials MUST NEVER appear in URL query strings.**
- **Idempotency:** Requests that create effects (`messages`, `stop`, `approvals/resolve`, session
  creation) carry an `idempotency_key` (UUIDv7). A retry with the same key returns the original
  result, so mobile reconnects never duplicate messages or approvals.
- **Errors:** RFC 9457 Problem Details (`application/problem+json`) with a stable `code`:
  `unauthorized`, `not_found`, `pairing_invalid`, `run_active`, `question_closed`,
  `capability_unsupported`, `payload_too_large`, `rate_limited`.
- **Time and IDs:** Timestamps are RFC 3339 UTC. IDs are opaque strings.

## 2. Endpoint Surface

| Method & Path                       | Required         | Purpose                                                          |
| ----------------------------------- | ---------------- | ---------------------------------------------------------------- |
| `GET /v1/info`                      | Yes              | Backend identity, protocol version (`usp/1`), capabilities       |
| `POST /v1/pair`                     | Yes              | Exchange a one-time pairing code for a device credential         |
| `DELETE /v1/devices/current`        | Yes              | Revoke the calling device's credential                           |
| `GET /v1/sessions`                  | Yes              | Session index with attention and unread counts                   |
| `GET /v1/events`                    | Yes              | Backend stream: session index changes across all sessions        |
| `GET /v1/sessions/:id/events`       | Yes              | Session stream: resumable replay + live events                   |
| `GET /v1/sessions/:id/history`      | Yes              | Page older durable events (`before_seq`, `limit`)                |
| `POST /v1/sessions/:id/messages`    | Yes              | Send; steer or queue while a run is active; answer a question    |
| `POST /v1/sessions/:id/read`        | Yes              | Advance the read cursor (syncs badges, acknowledges escalations) |
| `POST /v1/sessions`                 | `create_session` | Create a session                                                 |
| `POST /v1/sessions/:id/stop`        | `stop`           | Stop the active run, a subagent or tool, or a queued message     |
| `POST /v1/approvals/resolve`        | `approvals`      | Resolve one or more approvals with echoed `action_hash`          |
| `GET /v1/artifacts/:id`             | `artifacts`      | Fetch a full artifact body (ETag, size bounds)                   |
| `POST /v1/transcribe`               | `voice_stt`      | Upload recorded audio, receive a transcript                      |
| `POST /v1/push/subscriptions`       | `push`           | Register a Web Push subscription for this device                 |
| `DELETE /v1/push/subscriptions/:id` | `push`           | Unregister a push subscription                                   |

### Capability Negotiation (`GET /v1/info`)

Backends declare what they support; the client hides controls for anything absent or `false`.

```json
{
    "protocol": "usp/1",
    "backend_id": "acme-personal",
    "display_name": "Personal Assistant",
    "default_busy_mode": "steer",
    "max_attachment_bytes": 10485760,
    "capabilities": {
        "create_session": false,
        "steer": true,
        "follow_up": true,
        "stop": true,
        "approvals": true,
        "batch_approvals": true,
        "questions": true,
        "artifacts": true,
        "voice_stt": true,
        "push": { "vapid_public_key": "BExamplePublicKey..." }
    }
}
```

### 2.1 Pairing & Devices

The backend mints a pairing link out of band (its CLI, its logs, or an existing channel):
`https://agent.example.ts.net/#pair=<code>`. The code is 256-bit random, single-use, and expires
within 90 seconds. Because it travels in the URL fragment, it never reaches a request line or proxy
log; the client reads it, strips it with `history.replaceState`, and exchanges it:

```json
{ "code": "...", "device_name": "Phone", "credential": "cookie" }
```

`POST /v1/pair` returns `{ "device_id": "dev_01", "token": "..." }`. With `credential: "cookie"`
(the home backend that served the client) the token arrives only as an `HttpOnly` cookie and is
omitted from the body. Cross-origin backends use `credential: "bearer"`; the client's "Add backend"
flow accepts the same pairing link and posts to that link's origin.

`DELETE /v1/devices/current` revokes the calling credential. Revoking other devices is a backend
admin action outside the protocol.

### 2.2 Session Index

`GET /v1/sessions`:

```json
{
    "sessions": [
        {
            "id": "main",
            "title": "Personal Assistant",
            "status": "working",
            "default": true,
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

- `status`: `idle | working | error`. Attention is derived, never stored: a session needs you when
  `pending_approvals + open_questions > 0`.
- `default: true` marks the session the client opens on launch. Favorites and pins are client-local.

`GET /v1/events` is the backend stream that keeps the index live with one connection per backend. It
begins with `sessions.snapshot` (same body as `GET /v1/sessions`), then sends `session.updated`
(one full session summary) whenever a summary changes. It has no replay: a reconnect receives a
fresh snapshot.

## 3. Session Stream (`GET /v1/sessions/:id/events`)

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
   so far.
4. The server sends `replay.complete` (`{"last_seq": N}`); everything after is live. The stream
   stays open for client-initiated runs **and** server-originated events (schedules, alerts,
   finished background work, resolutions from other devices).
5. The server sends `: ping` comments every 20 seconds. The client reconnects with jittered backoff
   after 45 seconds of silence and on `visibilitychange` (visible) or `online`.

Timeline order is `seq` order. A live draft occupies the slot where its first delta arrived and is
replaced in place by its `message.created`. Older history loads with
`GET /v1/sessions/:id/history?before_seq=N&limit=50`, which returns
`{"events": [...], "has_more": true}`; backends may omit events superseded within that range.

### Event Catalog

Durable events (all carry `seq` and `ts`):

| Event Type           | Key Fields                                                                                                                                                  |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `session.snapshot`   | `epoch`, `session`, `events[]` (recent durable events), `pending_approvals[]`, `open_questions[]`, `active_runs[]`                                          |
| `session.updated`    | `title`, `status`, `unread_count`, `read_seq`                                                                                                               |
| `message.created`    | `message_id`, `role` (`user\|assistant\|system`), `origin` (`user\|schedule\|proactive`), `channel?`, `idempotency_key?`, `reply_to?`, `queued?`, `parts[]` |
| `run.started`        | `run_id`, `trigger` (`user\|schedule\|event`), `model?`                                                                                                     |
| `tool.started`       | `run_id`, `tool_call_id`, `name`, `label`, `args_preview`, `subagent_id?`                                                                                   |
| `tool.completed`     | `run_id`, `tool_call_id`, `status` (`ok\|error\|denied\|canceled`), `summary`, `artifact_id?`                                                               |
| `subagent.started`   | `run_id`, `subagent_id`, `label`, `tier?` (`fast\|deep`), `model?`                                                                                          |
| `subagent.completed` | `run_id`, `subagent_id`, `status`, `summary`, `artifact_id?`                                                                                                |
| `approval.requested` | `approval_id`, `tool_name`, `args`, `action_hash`, `title`, `risk` (`normal\|high`), `host_badge?`, `warnings[]`, `expires_at`, `options[]`                 |
| `approval.resolved`  | `approval_id`, `option_id?`, `status` (`resolved\|expired\|withdrawn`), `resolved_by?`, `resolved_at`                                                       |
| `question.requested` | `question_id`, `prompt`, `options[]` (`id`, `label`), `allow_text`, `expires_at?`                                                                           |
| `question.resolved`  | `question_id`, `status` (`answered\|expired\|withdrawn`), `answer_message_id?`, `resolved_by?`                                                              |
| `artifact.created`   | `artifact_id`, `message_id?`, `kind`, `title`, `mime_type`, `byte_size`, `inline_preview?`, `draft?`                                                        |
| `run.finished`       | `run_id`, `status` (`completed\|stopped\|failed`), `usage?`, `error?`                                                                                       |

Live events and markers (no `seq`):

| Event Type        | Key Fields                                         |
| ----------------- | -------------------------------------------------- |
| `message.partial` | `run_id`, `message_id`, `parts[]` (content so far) |
| `text.delta`      | `run_id`, `message_id`, `delta`                    |
| `thinking.delta`  | `run_id`, `message_id`, `delta`                    |
| `tool.progress`   | `run_id`, `tool_call_id`, `text`                   |
| `replay.complete` | `last_seq`                                         |

Message `parts[]` are `{"type": "text", "text": "..."}` (Markdown), `{"type": "thinking", "text":
"..."}`, and `{"type": "artifact", "artifact_id": "..."}`. Backends emit an assistant
`message.created` when the model finishes that message, before executing its tool calls, so
timeline order matches what happened. `channel` names the ingress for user messages that arrived
another way (for example `telegram` during a cutover).

## 4. Sending, Steering, and Stopping

### `POST /v1/sessions/:id/messages`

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
"queued"}`. Clients never need to know the run state in advance, so a scheduled run that starts a
  moment before the user sends cannot cause an error.
- `reply_to` (plus `option_id` for a quick reply) answers an open question (§6).
- `attachments` are inline base64, bounded by `max_attachment_bytes`.
- `client_context` is advisory so agents can adapt: shorter answers on mobile or after voice input,
  the user's local time, and whether content arrived through a share sheet (`input: "share"`).

### `POST /v1/sessions/:id/stop`

`{"idempotency_key": "...", "target_id": "..."}`. Without `target_id` it stops the active run. A
`subagent_id` or `tool_call_id` stops only that work; a queued message's `message_id` cancels it
before it runs. Backends return `capability_unsupported` for targets they cannot stop.

### `POST /v1/sessions/:id/read`

`{"seq": 4211}` advances the device-independent read cursor. Lower values are ignored. The backend
broadcasts the new `read_seq` and `unread_count` on both streams so every device clears its badge,
and SHOULD treat the cursor as acknowledgement that cancels pending out-of-band escalations (such
as a Pushover siren) for events at or before `seq`.

## 5. Content-Bound Approvals

```json
{
    "approval_id": "appr_01",
    "tool_name": "mail_send",
    "args": { "to": ["pat@example.com"], "subject": "Thursday", "body": "..." },
    "action_hash": "sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
    "title": "Send email to pat@example.com",
    "risk": "high",
    "host_badge": "work",
    "warnings": ["CROSS-HOST WARNING"],
    "expires_at": "2026-12-14T15:19:00Z",
    "options": [
        { "id": "send", "label": "Send", "kind": "allow_once" },
        { "id": "deny", "label": "Don't send", "kind": "reject_once" }
    ]
}
```

- `action_hash` is `"sha256:" + hex(SHA-256(UTF8(tool_name) || 0x00 || UTF8(JCS(args))))`, where
  JCS is RFC 8785 JSON canonicalization. `args` is the complete bound payload (at most 256 KiB).
- The client MUST recompute the hash from the `tool_name` and `args` it renders, show the preview
  from those same `args`, and keep approve controls disabled on mismatch. Echoing the hash then
  proves the approving device displayed exactly what will run. This is integrity binding, not a
  signature: the backend remains trusted.
- Option `kind` uses ACP's values: `allow_once | allow_always | reject_once | reject_always`.

### `POST /v1/approvals/resolve`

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

- More than one resolution requires `batch_approvals`. Each is verified and consumed atomically and
  independently. The response is `200` with one result per item: `status` is `resolved`,
  `action_hash_mismatch`, `already_resolved`, or `expired`.
- First valid resolution wins and is broadcast as `approval.resolved` so every device collapses the
  card.
- What happens after approval is backend-defined: resume a paused run, or record a single-use grant
  that the agent's retried call consumes. Clients follow the subsequent run events either way.

## 6. Questions

`question.requested` lets an agent ask instead of guessing. `options[]` render as quick-reply
buttons; `allow_text` permits a free-form answer. Answers are ordinary messages with `reply_to` set
to the `question_id` (and `option_id` for a quick reply), so they stay visible in the thread and
work from any client. The first answer wins and is broadcast as `question.resolved`; later answers
return `409 question_closed`.

## 7. Artifacts

`kind` is `markdown | html | svg | diff | image | json | text | draft`. A `draft` is text the user
will send elsewhere; its optional `draft` field (`{"channel": "email" | "sms" | "other", "to"?:
"...", "subject"?: "..."}`) lets the client offer a prefilled hand-off. `inline_preview` is at most
4 KiB.

`GET /v1/artifacts/:id` serves the full body with `ETag`, `X-Content-Type-Options: nosniff`, and
`Content-Security-Policy: sandbox; default-src 'none'` so direct navigation can never execute it.

## 8. Transcription

`POST /v1/transcribe` takes raw audio (`Content-Type: audio/webm;codecs=opus` or `audio/mp4`) and
returns `{"text": "..."}`. The client places the transcript in the composer for review; sending is
an ordinary message with `client_context.input: "voice"`.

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
    "expires_at": "2026-12-14T15:19:00Z"
}
```

- `kind` is `approval | question | message`; `target_id` deep-links to the card or message.
- Every doorbell MUST produce a visible notification. iOS revokes subscriptions that receive silent
  pushes, so push is never used for background sync.
- The Service Worker may fetch a display title from the home backend; when that fails it shows a
  generic prompt (_"Approval waiting · Personal Assistant"_) using cached backend metadata.
  Notifications use `session_id` as their `tag` so repeated doorbells collapse.

## 10. Bridging ACP

A bridge exposes ACP agents as USP sessions. The mapping must stay lossless for these:

| ACP                                           | USP                                                               |
| --------------------------------------------- | ----------------------------------------------------------------- |
| `session/prompt`                              | `POST /messages` (no steer: the bridge advertises `steer: false`) |
| `session/cancel`                              | `POST /stop`                                                      |
| `agent_message_chunk` / `agent_thought_chunk` | `text.delta` / `thinking.delta`, then `message.created`           |
| `tool_call` / `tool_call_update`              | `tool.started` / `tool.progress` / `tool.completed`               |
| `session/request_permission`                  | `approval.requested`; the bridge hashes the tool call's raw input |
| `session/load` replay                         | Bridge-owned durable log served via snapshot and `history`        |
| `plan`                                        | Unmapped; add a `plan.updated` event only when a bridge needs it  |
