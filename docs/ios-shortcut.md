# iOS Shortcut Recipe (Share Sheet & Action Button)

iOS Safari PWAs do not support the Web Share Target API. Instead, pair an Apple Shortcut with a
**`send`-only** device token to share text, URLs, and images from the iOS Share Sheet and trigger
quick prompts from the Action Button over Tailscale HTTPS.

Because the Shortcut holds only the `send` scope (`docs/protocol.md` §2.1, `docs/security.md` §3),
a leaked automation token can submit messages (`POST /usp/v1/sessions/:id/messages`) and transcribe
audio (`POST /usp/v1/transcribe`), but **cannot** read sessions or history (`403 forbidden`),
advance read cursors / silence escalations (`403 forbidden`), or resolve approvals (`403 forbidden`).

## 1. Mint a `send`-Scoped Device Token

On your backend host (using `packages/reference-server` or any USP-compatible agent CLI), mint a
single-use pairing code restricted strictly to `send`:

```sh
bun run --cwd packages/reference-server pair \
  --scopes send \
  --url https://agent.example.ts.net
```

Exchange the one-time code from the printed `#pair=<code>` fragment for a bearer token within 90
seconds:

```sh
curl -sS -X POST https://agent.example.ts.net/usp/v1/pair \
  -H 'Content-Type: application/json' \
  -d '{
    "code": "<pairing-code>",
    "device_name": "iPhone Shortcut",
    "credential": "bearer"
  }'
```

The response includes `device_id`, `token`, and `"scopes": ["send"]`. Copy `token` into the
Shortcut below. If you ever lose the phone or replace the Shortcut, revoke only that device without
affecting your interactive PWA:

```sh
bun run --cwd packages/reference-server devices revoke <device_id>
```

## 2. Verify Scope Isolation Before Installing

Every USP request uses `Authorization: Bearer <token>` over HTTPS—never pass tokens in URL query
strings. Confirm that your `send`-scoped token posts messages and is rejected everywhere else:

```sh
# 1) Succeeds (202 Accepted): post a shared URL with client_context.input = "share"
curl -i -sS -X POST https://agent.example.ts.net/usp/v1/sessions/main/messages \
  -H "Authorization: Bearer $UNHARNESS_SEND_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "idempotency_key": "01945c90-7a10-7000-8000-000000000001",
    "text": "Summarize this: https://example.com/article",
    "client_context": {
      "device": "mobile",
      "input": "share",
      "timezone": "UTC"
    }
  }'

# 2) Fails closed (403 forbidden): reading sessions is not permitted
curl -i -sS https://agent.example.ts.net/usp/v1/sessions \
  -H "Authorization: Bearer $UNHARNESS_SEND_TOKEN"

# 3) Fails closed (403 forbidden): resolving approvals is not permitted
curl -i -sS -X POST https://agent.example.ts.net/usp/v1/approvals/resolve \
  -H "Authorization: Bearer $UNHARNESS_SEND_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "idempotency_key": "01945c90-7a10-7000-8000-000000000002",
    "resolutions": [
      {
        "approval_id": "appr_01",
        "option_id": "allow",
        "action_hash": "sha256:0000000000000000000000000000000000000000000000000000000000000000"
      }
    ]
  }'
```

## 3. Share Sheet Shortcut: "Send to Unharness"

Accepts **Text**, **URLs**, and **Images** from the iOS Share Sheet and posts them to
`POST /usp/v1/sessions/main/messages` with `client_context.input: "share"`.

### Shortcut Settings

1. Create a new Shortcut named **Send to Unharness**.
2. Tap the **i** (Details) button and enable **Show in Share Sheet**.
3. Set **Receive** to **Text, URLs, Safari web pages, Rich Text, Images** from **Share Sheet**.
4. Set **If there's no input** to **Ask For** -> **Text** (so tapping the Shortcut directly also
   works).

### Generating a UUIDv7 `idempotency_key`

USP requires RFC 9562 UUIDv7 idempotency keys (`xxxxxxxx-xxxx-7xxx-[89ab]xxx-xxxxxxxxxxxx`). Build
one cleanly in Shortcuts without third-party apps:

1. **Date**: Current Date.
2. **Format Date**: Custom format `yyyyMMddHHmm` -> or use **Number** / **Calculate** on Unix
   timestamp milliseconds converted to 12 lowercase hex chars (`t1..t12`), then assemble:
   `<t1..t8>-<t9..t12>-7<3 random hex>-8<3 random hex>-<12 random hex>`.
   _(Alternatively, on iOS with the built-in **Run JavaScript on Webpage** or **Scriptable** /
   **a-Shell**, generate a standard UUIDv7 directly from `Date.now()` and `crypto.getRandomValues`.)_

### Actions

1. **Text** (`BaseURL`): `https://agent.example.ts.net`
2. **Text** (`Token`): `<your send-scoped bearer token>`
3. **Text** (`IdempotencyKey`): `<generated UUIDv7>`
4. **If** `Shortcut Input` **has any value** and its type is **Image**:
    1. **Convert Image** `Shortcut Input` to **JPEG** (Quality ~80%, staying under
       `max_attachment_bytes`, default 10 MiB).
    2. **Base64 Encode** the converted image with **Line Breaks** set to **None**.
    3. **Ask for Input** (Text, Prompt: `Note (optional)`, Default Answer: `Shared image`).
    4. **Text** (`Body`):
        ```json
        {
            "idempotency_key": "<IdempotencyKey>",
            "text": "<Provided Input>",
            "attachments": [
                {
                    "name": "shared.jpg",
                    "mime_type": "image/jpeg",
                    "data": "<Base64 Encoded>"
                }
            ],
            "client_context": {
                "device": "mobile",
                "input": "share",
                "timezone": "UTC"
            }
        }
        ```
5. **Otherwise** (Text or URL):
    1. **Combine Text** (`Shortcut Input`, separated by New Lines) -> `SharedText`.
    2. **Text** (`Body`):
        ```json
        {
            "idempotency_key": "<IdempotencyKey>",
            "text": "<SharedText>",
            "client_context": {
                "device": "mobile",
                "input": "share",
                "timezone": "UTC"
            }
        }
        ```
    _(Tip: Use Shortcuts' **Dictionary** action if the shared text may contain quotes or newlines, so
    Shortcuts JSON-encodes the `text` string automatically.)_
6. **End If**
7. **Get Contents of URL**:
    - **URL**: `<BaseURL>/usp/v1/sessions/main/messages`
    - **Method**: `POST`
    - **Headers**:
        - `Authorization`: `Bearer <Token>`
        - `Content-Type`: `application/json`
    - **Request Body**: **File** -> `Body` (or **JSON** dictionary from step 4/5)
8. **Show Notification**: `Sent to Unharness` (optional).

## 4. Action Button Shortcut: "Ask Unharness"

Trigger a hands-free or typed prompt directly from the iPhone Action Button over Tailscale HTTPS:

1. Create a new Shortcut named **Ask Unharness**.
2. Add **Dictate Text** (for voice-to-text from the Action Button) or **Ask for Input** (Text,
   Prompt: `Ask Unharness`).
3. Generate a fresh UUIDv7 `idempotency_key` as in §3.
4. Add **Get Contents of URL**:
    - **URL**: `https://agent.example.ts.net/usp/v1/sessions/main/messages`
    - **Method**: `POST`
    - **Headers**:
        - `Authorization`: `Bearer <your send-scoped bearer token>`
        - `Content-Type`: `application/json`
    - **Request Body** (JSON):
        ```json
        {
            "idempotency_key": "<IdempotencyKey>",
            "text": "<Dictated or Provided Text>",
            "client_context": {
                "device": "mobile",
                "input": "shortcut",
                "timezone": "UTC"
            }
        }
        ```
5. Open iOS **Settings -> Action Button -> Shortcut** and choose **Ask Unharness**.

### 4.2 Voice Ramble Variant (Action Button + AirPods → Backend STT)

Apple's **Dictate Text** action stops on thinking pauses and struggles with technical vocabulary. To
use your own backend STT (`POST /usp/v1/transcribe`) from the iPhone Action Button—including over
AirPods or a Bluetooth speakerphone—use the same `send`-scoped token:

1. Create a Shortcut named **Voice Note to Unharness**.
2. Add **Record Audio** (Audio Quality: **Normal**, Start Recording: **Immediately**, Finish
   Recording: **On Tap**).
3. Add **Get Contents of URL** to transcribe the M4A clip on your backend:
    - **URL**: `https://agent.example.ts.net/usp/v1/transcribe`
    - **Method**: `POST`
    - **Headers**:
        - `Authorization`: `Bearer <your send-scoped bearer token>`
        - `Content-Type`: `audio/mp4`
    - **Request Body**: **File** -> `Recorded Audio`
4. Add **Get Dictionary Value** for key `text` from `Contents of URL` -> `Transcript`.
5. _(Recommended)_ Add **Ask for Input** (Text, Prompt: `Review transcript`, Default Answer:
   `Transcript`) so you can fix any mangled proper noun before starting an agent run.
6. Generate a fresh UUIDv7 `idempotency_key` as in §3 and **POST** to
   `https://agent.example.ts.net/usp/v1/sessions/main/messages` with `text: <Provided Input>` and
   `client_context: { "device": "mobile", "input": "voice", "timezone": "UTC" }`.
7. Assign **Voice Note to Unharness** in **Settings -> Action Button -> Shortcut**.

## 5. Automated Contract Verification

The exact payloads above (plain text share, URL share, base64 JPEG image share, Action Button
prompt, and `403 forbidden` isolation on session reads and approval resolution) are verified
continuously against `packages/reference-server` in
`packages/reference-server/src/__tests__/send-scope-shortcut.test.ts` and
`e2e/voice-and-shortcut.test.ts`.
