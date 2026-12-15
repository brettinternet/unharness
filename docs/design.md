# Design Direction

How Unharness looks and behaves. Read this before changing anything in `apps/web`. The wire contract
behind each element is in [protocol.md](./protocol.md).

## 1. Three Jobs

People open Unharness for one of three reasons. Layout decisions favor them in this order:

1. **Glance:** See what happened and what is running, in a few seconds, with one hand.
2. **Decide:** Approve, deny, or answer with one thumb.
3. **Steer:** Say something, by typing or by voice.

Reading long output and moving between sessions come after these. A change that slows one of the
three to serve anything else is wrong.

Two rules follow. The interface is calm: nothing moves, opens, or asks for attention unless the user
must act. And a screen never needs explaining: no taglines, helper text, or secondary labels. If a
screen needs them to make sense, the layout is wrong.

## 2. Layout

```text
Mobile                               Desktop (>1 session + artifact open)
┌─────────────────────────┐          ┌────────┬──────────────────────┬─────────────┐
│ Personal Assistant  [⚙] │          │Sessions│ Personal Assistant   │ Draft [×]   │
├─────────────────────────┤          │● main  ├──────────────────────┤             │
│                         │          │  work  │ Assistant prose…     │ To: Alex    │
│  Thread (prose +        │          │        │ ▸ Calendar · 4s      │ Running 10m │
│  collapsed activity)    │          │        │          Reply  ◄─── │ late today. │
│                         │          │        ├──────────────────────┤             │
├─────────────────────────┤          │        │ NEEDS YOU (Dock)     │ [Share][Cp] │
│ NEEDS YOU (Dock)        │          │        ├──────────────────────┤             │
├─────────────────────────┤          │        │ Composer      [Send] │             │
│ Composer     [🎤] [Send]│          └────────┴──────────────────────┴─────────────┘
└─────────────────────────┘
```

- **The thread is the app.** Launch opens straight into the session marked `default` (or the last
  one viewed). There is no home screen to get past.
- **Three fixed regions:** the thread, the dock (§4), and the composer (§5). On a phone the thread
  fills the screen above them. On desktop it is a centered reading column, with artifacts opening in
  a drawer beside it.
- **Session switcher only when there is something to switch to.** With one session there is no
  sidebar, drawer, or list. When the backend lists more than one, a mobile drawer and a desktop
  sidebar appear, with `Cmd+K`. Pinned sessions come first (pins are client-local), then recency. A
  small inline dot shows work in progress; rows never reorder when a run starts or stops.
- **Empty and loading states carry no copy.** An empty thread is the composer. A cached thread
  renders at once and reconciles underneath; there are no skeletons or full-screen spinners.

## 3. Thread

- **Prose first:** Assistant responses take visual priority and run full-width without a bubble.
  User messages are compact, right-aligned bubbles.
- **One activity line per stretch of work:** Consecutive thinking, tool calls, and subagent steps
  collapse into a single quiet line that names what it touched and how long it took
  (`Calendar, Mail · 42s · 6 steps`). Expanding it lists the steps; each step expands to its detail.
  While a run is active the line shows the current step. A thread of ten tool calls reads as prose
  with one line between paragraphs, not ten pills.
- **Lands on the first unread:** Opening a thread with unread events positions it at the first one,
  under a divider, with a control to jump to the latest. A morning briefing is read from its top,
  not found by scrolling up from its end.
- **Read state follows the eye:** The read cursor advances to the last event actually scrolled into
  view. The badge clears on every device, and an escalation for something not yet seen stays armed.
- **Origin labels:** Proactive and scheduled messages carry a quiet label (`Scheduled · Morning
briefing`) so unsolicited content is never mistaken for a reply. Messages that arrived through
  another channel name it.
- **Context markers:** A `marker.created` event draws a thin divider (`New context`), so it is
  visible why the assistant no longer has earlier turns in view.
- **No unwanted auto-popups:** Artifacts and rich previews open on explicit tap into the desktop
  drawer or a mobile bottom sheet—never hijacking viewport focus on session reopen.
- **Draft cards:** Outbound drafts (messages, emails, PR replies) render as cards with a hand-off
  first: the system share sheet, or a prefilled `mailto:` / `sms:` link when the draft names a
  channel. Copy and inline edit sit beside it.
- **Older history pages in on scroll** with no jump in position.

## 4. Dock

The dock sits directly above the composer and exists only while it has something in it. Inline cards
in the thread are history; the dock is the present. Anything that blocks the agent or is still
running stays one thumb-reach away however far the thread has scrolled.

It holds, in this order:

1. **Needs You:** Pending approvals and open questions from every session of the backend. An
   approval is one line (title, risk, time left) that opens its card (§6): a bottom sheet on a
   phone, in place on desktop. A question shows its options as quick-reply buttons in place; when it
   allows free text, a dismissible "Answering: …" bar binds the composer to it, and dismissing the
   bar sends an unrelated message without closing the question. Items from another session show
   that session's title and resolve without switching threads.
2. **Background work:** Subagents and deep workers still running after their turn ended, each with
   its own stop control.
3. **Queued:** Follow-ups waiting for the current run, each cancelable until it starts.

Resolving a card in the dock or in the thread collapses it in both, on every device. The dock never
takes more than a third of the viewport: beyond three lines, a group collapses to a count that opens
a sheet. A notification tap opens the app with its target's card already open. The app badge shows
the Needs You count.

## 5. Composer & Mid-Run Control

- **Always unlocked:** Typing while a run is active never locks the input.
- **Keys:** `Enter` sends, and steers while a run is active. `Shift+Enter` inserts a newline.
  `Opt+Enter` queues a follow-up instead. `Cmd+.` stops the run. `Esc` only closes overlays, so
  dismissing `Cmd+K` can never kill a long deep-worker run.
- **One action button:** It is Send when the composer has text and Stop when the composer is empty
  during a run. Stop never sits next to Send, so a mis-tap cannot kill a run. On mobile, long-press
  Send queues a follow-up.
- **Visible disposition:** Sent bubbles show `steered` or `queued` from the server's response. A
  queued follow-up also appears in the dock, where it can be canceled until it runs.
- **Commands:** Typing `/` lists the backend's `commands[]`. A command and its reply render as
  compact system rows, not as conversation.
- **Same-frame optimistic feedback:** User messages appear immediately with a client-generated
  `idempotency_key` and reconcile when echoed on the SSE stream.
- **Nothing typed is lost:** Unsent text persists per session across reloads, and messages sent
  offline wait in an IndexedDB outbox and retry with the same `idempotency_key` when the network
  returns.
- **Attachments:** Images and files attach from the system picker, mobile camera, clipboard paste,
  or drag-and-drop, render as removable chips (with local thumbnails for images) above the input,
  and travel through the offline outbox as inline `attachments`. Files over `max_attachment_bytes`
  are refused before sending, and a `413 payload_too_large` response restores the message and its
  attachments to the composer.

## 6. Approval Cards

- A card shows the **action title**, the **host/trust badge** (with prominent `CROSS-HOST WARNING`
  or `RESTRICTED` indicators when the backend supplies them), the **bound payload** rendered
  on-device from the hashed `args` (recipient, message body, calendar time, worktree/command), an
  **expiry countdown**, and thumb-sized option buttons.
- Approve controls stay disabled until the client has recomputed `action_hash` from the `args` it is
  showing.
- **High risk needs the whole payload and a deliberate gesture:** On `risk: "high"` cards, long
  values start collapsed, and hold-to-approve arms only after every field has been shown in full.
- **Batch approval** covers `allow_once` options only, never unreviewed `risk: "high"` cards, and
  only when backend policy allows.

## 7. Connection States

The client is used on a phone whose private-network VPN is often off. Losing the backend is an
ordinary state, not an error screen.

- **Live:** No indicator.
- **Reconnecting:** A quiet dot by the session title. Nothing blocks.
- **Unreachable:** One line above the dock, `Can't reach <backend>`, with Retry. The cached thread
  stays readable, the composer stays usable, and sends wait in the outbox marked as waiting.
- Never a modal, a full-screen spinner, or a disabled composer.

## 8. Notifications

- Permission is requested only from an explicit setup flow, never on launch. On iOS the flow starts
  with Add to Home Screen.
- Preview text is a per-device setting. On, notifications show the sealed preview; off, they show a
  generic prompt (`Approval waiting · Personal Assistant`).
- A tap opens the target's dock card or message. Notifications never carry approve buttons.
- Repeated notifications for one session collapse into one.

## 9. Voice & OS Hooks

- **Thumb-zone voice button:** Tap-to-record or press-and-hold with a live audio level meter, swipe
  or tap to cancel, automatic codec selection by probing `MediaRecorder.isTypeSupported`, and upload
  to the backend's STT endpoint (e.g., local `mlx_whisper`). The transcript lands in the composer
  for review before sending.
- **PWA (Phase 1):** Installable Home Screen app. The iOS share sheet and Action Button reach the
  assistant through a Shortcut that posts a message over Tailscale HTTPS with a `send`-scoped
  device token minted for it (iOS has no Web Share Target).
- **Native SwiftUI (Phase 2):** iOS Share Extension, Siri / App Intents, Lock Screen / Dynamic
  Island Live Activities, hardware post-quantum Face ID confirmation on high-risk approvals
  (iOS 26+ CryptoKit `SecureEnclave.MLDSA65`), on-device Speech dictation.

## 10. Visual Direction

- **System type:** `system-ui` and `ui-monospace` stacks give native feel on every platform with
  zero font bytes to bundle. Sizes are `rem`-based so the user's text size setting applies.
- **Color means attention:** Neutral surfaces and one accent for interactive elements. A single
  attention hue is reserved for Needs You items and approval cards, so color always means "act".
- **Shape follows role:** Assistant prose has no bubble; user messages are compact bubbles; activity
  lines and dock rows are single quiet lines.
- **Motion only for state change** (activity line expand, card collapse on resolve), at most 150 ms,
  and none under `prefers-reduced-motion`. Light and dark follow the system.
- **Accessible by default:** 44 pt minimum touch targets, a `role="log"` timeline with labeled
  activity lines and cards for VoiceOver, and a polite live region that announces new approvals and
  questions—never individual tokens.

## 11. Keyboard

| Key           | Action                                               |
| ------------- | ---------------------------------------------------- |
| `Enter`       | Send; steer while a run is active                    |
| `Shift+Enter` | Newline                                              |
| `Opt+Enter`   | Queue a follow-up                                    |
| `Cmd+.`       | Stop the run                                         |
| `/`           | List commands (at the start of the composer)         |
| `Cmd+K`       | Switch session (when there is more than one)         |
| `↑` / `↓`     | Move through Needs You items when the dock has focus |
| `Esc`         | Close an overlay; never stops a run                  |
