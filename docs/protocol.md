# Unharness Session Protocol (USP v1)

USP v1 is a minimal, transport-clean HTTP + resumable SSE contract between the **Unharness Client**
and any **Agent Backend**.

Design lineage:

- **Session lifecycle, replay, permissions, and background tasks** mirror **ACP v2** and its
  Streamable HTTP RFD (`replay_complete`, `idempotency_key`, child subagents, permission gates).
- **Turn and UI event payloads** align with **AG-UI v1.0** concepts (streaming text/thinking deltas,
  tool call lifecycles, typed approval interrupts, artifacts).
- **Additive durable-assistant primitives:** first-class mid-run `steer` / `follow_up` / `stop`,
  unsolicited server-originated events on the session stream, cryptographic `action_hash` approval
  binding, and content-free push doorbells.

## 1. Conventions

- **Base path:** `/v1`
- **Content type:** `application/json; charset=utf-8` (except SSE `text/event-stream` and binary
  uploads/downloads).
- **Authentication:** `Authorization: Bearer <token>` on every request—**including SSE** via
  `fetch()` streaming—or same-origin `HttpOnly; SameSite=Strict; Secure` session cookies. **Bearer
  tokens MUST NEVER appear in URL query strings.**
- **Idempotency:** Mutating endpoints accept an `idempotency_key` (UUIDv7 or client-generated
  opaque token) so mobile reconnect retries never duplicate messages or approvals.
- **Errors:** RFC 9457 Problem Details (`application/problem+json`) with stable machine codes
  (`unauthorized`, `not_found`, `approval_expired`, `approval_already_resolved`, `action_hash_mismatch`,
  `capability_unsupported`, `rate_limited`).

## 2. Endpoint Surface

| Method & Path                          | Required | Purpose                                                                   |
| -------------------------------------- | -------- | ------------------------------------------------------------------------- |
| `GET /v1/info`                         | Yes      | Backend identity, protocol version (`usp/1`), and advertised capabilities |
| `GET /v1/sessions`                     | Yes      | List sessions (`id`, title, status, unread, pending approval count, meta) |
| `POST /v1/sessions`                    | Optional | Create/spawn a new session (if `capabilities.create_session: true`)       |
| `GET /v1/sessions/:id/events`          | Yes      | Resumable SSE event stream (`Last-Event-ID`, replay + live updates)       |
| `POST /v1/sessions/:id/messages`       | Yes      | Submit user message (`mode: prompt \| steer \| follow_up`)                |
| `POST /v1/sessions/:id/stop`           | Optional | Cancel active turn or specific background subagent/tool (`target_id`)     |
| `PATCH /v1/sessions/:id/messages/:mid` | Optional | Edit/fork a previous user message (if `capabilities.edit_message: true`)  |
| `POST /v1/approvals/:id/resolve`       | Yes      | Resolve a pending approval with `decision` + echoed `action_hash`         |
| `GET /v1/artifacts/:id`                | Optional | Lazy-fetch full artifact/image/diff blob (with ETag & size bounds)        |
| `POST /v1/sessions/:id/voice`          | Optional | Upload recorded audio (`audio/webm`, `audio/mp4`) for backend STT         |
| `POST /v1/push/subscribe`              | Optional | Register Web Push (VAPID) or native doorbell subscription                 |
| `DELETE /v1/push/subscribe/:subId`     | Optional | Unregister push subscription                                              |

### Capability Negotiation (`GET /v1/info`)

Backends declare exactly what they support so the client gracefully enables or hides controls:

```json
{
    "protocol": "usp/1",
    "backend_id": "acme-personal",
    "display_name": "Personal Assistant",
    "capabilities": {
        "create_session": false,
        "steer": true,
        "follow_up": true,
        "stop": true,
        "edit_message": false,
        "approvals": true,
        "batch_approvals": true,
        "artifacts": true,
        "voice_stt": true,
        "voice_tts": false,
        "push_vapid": true,
        "push_vapid_public_key": "BExamplePublicKey..."
    }
}
```

## 3. Resumable SSE Event Stream (`GET /v1/sessions/:id/events`)

Every session event has a strictly increasing integer `seq` per session, transmitted as SSE `id`:

```text
id: 42
event: text.delta
data: {"seq":42,"ts":"2026-12-14T15:04:05.123Z","run_id":"run_01","message_id":"msg_09","delta":"Here is "}
```

### Replay & Live Transition Contract

1. Client connects with `Last-Event-ID: <lastSeq>` (or omits it / passes `?tail=100` on cold start).
2. Server replays missed events in ascending `seq` order. If `lastSeq` is older than server
   retention, server emits `session.snapshot` (compacted recent messages + open approvals + active
   runs) before resuming live events.
3. Server emits `replay.complete` (`{"seq": N, "truncated": false}`) once caught up.
4. Connection stays open indefinitely for **both** client-initiated runs and **unsolicited
   server-originated events** (cron briefings, Watch alerts, finished background tasks, cross-device
   approval resolutions).
5. Server sends SSE comment keepalives (`: ping`) every 20 seconds so NATs/proxies keep the stream
   warm; client detects missed heartbeats (`>45s`) and reconnects cleanly.

### Canonical Event Catalog

| Event Type           | Origin   | Key Fields                                                                                                                                  |
| -------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `session.snapshot`   | Server   | `messages[]`, `pending_approvals[]`, `active_runs[]`, `session_meta`                                                                        |
| `replay.complete`    | Server   | `last_seq`, `truncated`                                                                                                                     |
| `session.updated`    | Server   | `title`, `status` (`idle\|working\|needs_you\|error`), `unread_count`                                                                       |
| `message.created`    | User/Srv | `message_id`, `role` (`user\|assistant\|system`), `origin` (`user\|proactive\|schedule`), `idempotency_key?`, `parts[]`                     |
| `run.started`        | Server   | `run_id`, `trigger` (`prompt\|steer\|schedule\|event`), `model?`, `tier?`                                                                   |
| `thinking.delta`     | Server   | `run_id`, `message_id`, `delta`                                                                                                             |
| `text.delta`         | Server   | `run_id`, `message_id`, `delta`                                                                                                             |
| `tool.started`       | Server   | `run_id`, `tool_call_id`, `name`, `label`, `args_preview`, `parent_subagent_id?`                                                            |
| `tool.updated`       | Server   | `run_id`, `tool_call_id`, `status`, `progress_text?`                                                                                        |
| `tool.completed`     | Server   | `run_id`, `tool_call_id`, `status` (`ok\|error\|denied\|canceled`), `summary`, `artifact_id?`                                               |
| `subagent.started`   | Server   | `run_id`, `subagent_id`, `label`, `tier?` (`fast\|deep`), `model?`                                                                          |
| `subagent.completed` | Server   | `run_id`, `subagent_id`, `status`, `summary`, `artifact_id?`                                                                                |
| `approval.requested` | Server   | `approval_id`, `tool_name`, `title`, `action_hash`, `risk_tier`, `host_badge?`, `warnings[]`, `preview`, `expires_at`, `options[]`          |
| `approval.resolved`  | Server   | `approval_id`, `decision`, `resolved_by`, `resolved_at`, `execution_status?`                                                                |
| `artifact.created`   | Server   | `artifact_id`, `message_id?`, `kind` (`markdown\|html\|svg\|diff\|image\|copy\|json`), `title`, `mime_type`, `byte_size`, `inline_preview?` |
| `run.finished`       | Server   | `run_id`, `status` (`completed\|steered\|stopped\|failed`), `usage?`, `error?`                                                              |

## 4. Mid-Run Controls

### Submitting & Steering (`POST /v1/sessions/:id/messages`)

```json
{
    "idempotency_key": "01945c90-7a10-7000-8000-000000000001",
    "mode": "steer",
    "text": "Skip the summary and only check today's afternoon conflicts.",
    "attachments": [{ "artifact_id": "art_01" }]
}
```

- `prompt`: Start a new run when idle (returns `409` or automatically degrades to `follow_up` if
  configured).
- `steer`: Inject into the currently executing run at the runtime's next safe boundary.
- `follow_up`: Queue strictly after the active run finishes.

### Cryptographically Bound Approvals (`POST /v1/approvals/:id/resolve`)

```json
{
    "idempotency_key": "01945c90-7a10-7000-8000-000000000002",
    "decision": "approve",
    "action_hash": "sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"
}
```

- The backend MUST reject with `409` (`action_hash_mismatch`) if `action_hash` does not match the
  exact `SHA-256(toolName + canonicalJson(args))` stored on the pending approval row.
- First valid resolution wins atomically; subsequent resolutions return `409`
  (`approval_already_resolved`) or `410` (`approval_expired`).

## 5. Content-Free Push Doorbell Envelope

When waking a backgrounded PWA (via VAPID Web Push) or future native client (via APNs), backends
emit a **content-free wake payload** by default:

```json
{
    "kind": "approval",
    "backend_id": "acme-personal",
    "session_id": "main",
    "event_id": "appr_01945c",
    "urgency": "high",
    "expires_at": "2026-12-14T15:19:00Z"
}
```

The Service Worker / Notification Service Extension wakes up, optionally fetches the minimal display
title directly from the user's private backend over HTTPS/Tailscale (or shows a generic privacy-safe
prompt like _"Approval waiting · Personal Assistant"_ when locked/offline), and deep-links straight
to the exact session/approval card on tap.
