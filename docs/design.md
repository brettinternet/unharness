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
│ [≡] Personal Assistant  │          │Sessions│ [◧] Personal Asst    │ Draft [×]   │
├─────────────────────────┤          │● main  ├──────────────────────┤             │
│                         │          │  work  │ Assistant prose…     │ To: Alex    │
│  Thread (prose +        │          │        │ ▸ Calendar · 4s      │ Running 10m │
│  inline media/previews  │          │        │          Reply  ◄─── │ late today. │
│  + collapsed activity)  │          │        ├──────────────────────┤             │
│           [↓]           │          │        │ NEEDS YOU (Dock)     │ [Share][Cp] │
├─────────────────────────┤          │        ├──────────────────────┤             │
│ NEEDS YOU (Dock)        │          │        │ Message…             │             │
├─────────────────────────┤          │ [⚙] Lv │ [+]         [🎤] [↑] │             │
│ [+]  Message…      [🎤] │          └────────┴──────────────────────┴─────────────┘
└─────────────────────────┘
```

- **The thread is the app.** Launch opens straight into the session marked `default` (or the last
  one viewed). There is no home screen to get past.
- **Three fixed regions:** the thread, the dock (§4), and the composer (§5). On a phone the thread
  fills the screen above them. On desktop it is a centered reading column, with artifacts opening in
  a drawer beside it (or full-screen on expand).
- **Minimal header & unified left navigation:** The top bar holds only the navigation toggle on the
  left (with an unread/attention dot when collapsed), the active session title, and quiet search
  and session Artifacts & Links index triggers on the right (the `LayersIcon` index button appears
  only when the active session has user-facing artifacts, drafts, or shared links, showing their
  combined count). On mobile the toggle opens a slide-over left drawer; on desktop it expands the
  left sidebar (persisted locally across refreshes), and while the sidebar is open the desktop
  collapse button sits inside the sidebar header beside the `Unharness` brand mark rather than
  repeating in the main header. Sessions appear in the drawer/sidebar when the backend lists
  more than one session or advertises `create_session` (so the default thread stays visible beside
  `+`), ordered **Durable** (`durable: true`, home backend's `default` first, separated from
  ephemeral threads by a quiet hairline divider with no pill or badge chrome) → client-local
  **Pinned** → **Recent** → folded **Archived**, with a compact colorblind-safe
  shape-coded state mark (stepping 4-quadrant square for working, clock ring for waiting, pause
  bars for Needs You, cross for error, solid for unread, hollow for idle; still under
  `prefers-reduced-motion`) without reordering rows. Each session row shows its agent and working
  context only when the listed sessions differ in them, so a single-assistant backend looks
  unchanged. When secondary cross-origin backends are connected (added or removed in Settings →
  Connection via `#pair=` links, authenticated with bearer tokens stored only in IndexedDB and never
  registering push), their sessions and Needs You items merge into the switcher, `Cmd+K`, and the
  dock: a backend label appears on session rows and Needs You items only when more than one backend
  is connected, and a compact backend filter bar sits at the top of the session list. When any
  connected backend with `send` scope advertises `create_session`, a **New Session** control
  appears in the drawer/sidebar header and in `Cmd+K` (disabled while every creatable backend is
  unreachable): activating it opens a client-local draft session immediately and focuses the
  composer (inheriting agent, context, and valid session options from the active session on the same
  backend, falling back to backend defaults). There is no pre-creation modal: the title stays
  editable inline in the header or session menu, session options stay editable in the composer
  control, and when more than one creatable backend, agent, or context is available, compact inline
  selectors appear directly above the composer until the first message creates the server session.
  New sessions stay client-local until the first message is sent: navigating away, closing, or
  archiving an empty new session discards it cleanly, while a new session with a composer draft
  persists locally until sent or discarded. Session rows expose an action menu (context menu on
  desktop, long-press on touch, or the row's keyboard-focusable `⋯` trigger, which stays collapsed
  until hover or focus on desktop so titles use the full row width) for client-local Pin/Unpin, plus
  in-place rename, archive with an Undo notice, and destructive delete (immediate for empty
  sessions, confirmed for non-empty sessions) when `rename_session`, `archive_session`, or
  `delete_session` is advertised (`durable: true` rows omit Pin, Archive, and Delete), and tapping the active session title in the header also renames it
  in place (clearing a custom title or choosing **Reset title** in the session menu restores the
  backend's derived title); archived sessions move into a folded `Archived` group at the end of the
  list, stay reachable via `Cmd+K` and deep links as read-only threads with a one-tap Restore (and
  optional Delete) bar, and never count toward unread or Needs You badges. `Cmd+K` opens the command palette in both single-session and multi-session modes
  (switching sessions—including archived ones, fanning out `POST /search` across all connected
  backends advertising `search` with `read` scope—starting a New Session when supported, and jumping
  to Session artifacts & links, Search thread, or Settings); on touch devices it opens without
  auto-focusing the search input so recent sessions and quick actions remain visible above the fold
  until Search is tapped, while desktop keyboards autofocus immediately.
  A compact session Artifacts & Links index (accessible from the header, drawer/sidebar, or
  `Cmd+K`) lists user-facing artifacts/drafts and deduplicated safe `http:`/`https:` links from
  settled messages behind segmented `Artifacts` / `Links` tabs when both exist (or directly when
  only one has items), with per-tab filtering, direct open, and jump-to-row navigation. On mobile it
  animates via compositor-only `transform`/`opacity` to a fixed default bottom-sheet detent (`58%`
  of the visual viewport) with a top drag handle to expand to `90%` (clamped below the top safe
  area) or pull down to dismiss so switching tabs, filtering, or opening the soft keyboard never
  causes vertical jump or pushes the header and filter off-screen (desktop uses a fixed modal height
  for the same stability). Links default to the last 30 days with an explicit
  `Show N older` control (filtering always searches all loaded links), and Artifacts group by
  recency (`Today`, `Last 7 days`, `Last 30 days`, `Older`) when spanning multiple periods. Raw
  tool-output overflow artifacts referenced only by activity/tool steps stay out of the default
  Artifacts list and remain openable from their expanded activity step. Settings lives in the
  drawer/sidebar footer and opens a dedicated grouped Settings view (Appearance, Notifications with
  Message previews, Usage when advertised, Connection, Shortcuts on desktop, About with client build version, and confirmed
  device unpairing).
- **Empty and loading states carry no copy.** An empty thread is the composer. A cached thread
  renders at once and reconciles underneath; there are no skeletons or full-screen spinners.
- **Path-based deep linking:** `/` opens the `default` (or last-opened) session, `/s/<session_id>`
  opens a home-backend session (preserving per-tab session selection across reloads and browser
  Back/Forward), `/s/<session_id>/<target_id>` jumps to and briefly highlights a message (paging
  older history when needed) or focuses a pending approval/question (normalizing ephemeral
  approval/question targets to `/s/<session_id>`), `/s/<session_id>/artifacts/<artifact_id>` opens a specific artifact when
  explicitly navigated to, `/b/<backend_id>/s/<session_id>` (with optional `/<target_id>` or
  `/artifacts/<artifact_id>`) deep-links directly to a named secondary backend while keeping
  existing home-backend links unchanged, and `/settings` opens Settings directly. Single-use
  `#pair=<code>` credentials and `#share=<id>` handoffs remain stripped URL fragments;
  unauthenticated visits render the pairing screen in place and resume the requested route after
  pairing. If pairing itself fails to load, a lasting error appears with the link or code still
  there to retry.

## 3. Thread

- **Prose first:** Assistant responses take visual priority and run full-width without a bubble,
  with a lean action row underneath: quiet clean-copy (plain + rich text), an anchored `⋯` overflow
  menu (`Quote in reply`, `Copy as Markdown`, `Copy link`, native `Share` when supported, `Inspect
run` when run telemetry is present, and destructive-tinted `Remove from thread` when the backend
  advertises `delete_message`), and a permalink timestamp (plain click copies the full message deep
  link while modifier clicks and context menus preserve native link navigation; artifact-only
  assistant messages omit Copy and still expose `⋯` and timestamp). When the backend advertises
  `message_feedback` (and the credential holds `read` + `send`), settled `proactive` and `schedule`
  assistant messages, including artifact-only cards, also show quiet thumbs-up / thumbs-down buttons
  (`aria-pressed` for the active rating; tapping the active one clears it). Thumbs-down submits in
  one tap and opens a compact inline note field (`Enter` saves, `Esc` or Cancel dismisses without
  clearing the rating); a saved note shows quietly beneath the row with an `Edit` affordance. User
  bubbles, system rows, live drafts, and replies to the user never show feedback controls. Selecting assistant prose
  also surfaces a quiet Quote pill that inserts a Markdown blockquote into the composer and focuses
  it for fast follow-up steering. Markdown supports nested ordered/unordered lists, GFM task lists
  (`- [ ]` / `- [x]`), GitHub-style callouts (`> [!NOTE]`, `> [!TIP]`, `> [!WARNING]`), and
  column-aligned tables with Copy CSV/TSV actions and a horizontal-scroll affordance on narrow
  screens, while strictly enforcing zero raw HTML and zero remote requests. On wide desktop
  viewports, wide fenced code blocks and Markdown tables break out cleanly past the centered
  `46rem` prose column (centered on it, bounded to the thread container so no horizontal overflow
  occurs), while mobile layout stays unchanged. Fenced code blocks (and
  `json` artifacts) syntax-highlight via a lazy-loaded chunk using light/dark CSS tokens, with a
  language + word-wrap + copy header bar and automatic collapse (with an explicit expand control) on
  snippets longer than 40 lines so long outputs do not bury mobile threads. Inline (`$...$`) and
  block (`$$...$$`) LaTeX math renders via a lazy-loaded native MathML generator (zero bundled or
  remote font files, zero raw HTML) only when math delimiters appear, falling back to source text on
  syntax error. Fenced `mermaid` blocks lazy-load Mermaid offscreen, convert the sanitized SVG to a
  Blob URL, and display strictly through `<img src="blob:...">` (never inline `<svg>`) with
  tap-to-lightbox zoom and download, and graceful source fallback on syntax error. User messages are
  compact, right-aligned bubbles with no permanent toolbar that render a chat-safe Markdown subset
  (fenced code blocks, inline code, `> ` blockquotes, and code-aware bare links while keeping single
  line breaks and leaving headings, emphasis, tables, and math as literal text); sent image
  attachments render as
  right-aligned rounded thumbnails that open in the full-screen lightbox (with gallery stepping on
  multi-image messages) and other files render as compact chips that open in `ArtifactViewer`
  (using the binary metadata + download card for PDFs, archives, and other non-text MIME types), on
  every device and after reload. Optimistic user bubbles show local image thumbnails and file chips
  immediately and reconcile with echoed attachment artifacts without flicker or refetching local
  bytes. Desktop reveals a quiet `⋯` trigger on hover/`focus-within` (`Copy`, `Copy link`, `Remove
from thread`) and mobile toggles a compact action bar (`Copy`, `Remove from thread`, and permalink
  timestamp) on tap without interfering with native text selection. System and handled slash-command rows expose the
  same quiet hover/`focus-within` and tap-to-reveal actions. Removing a message removes it live and
  across reload on every connected device, drops it from in-thread search, and removes artifacts and
  links referenced exclusively by that message from the session Artifacts & Links index.
- **Day dividers & full timestamps:** Quiet centered day dividers (`Today`, `Yesterday`, or a
  formatted local date) separate multi-day history, and messages expose full local date-and-time
  timestamps on hover and to assistive tech.
- **One activity line per stretch of work:** Consecutive thinking, tool calls, and subagent steps
  collapse into a single quiet line that names what it touched and how long it took
  (`Calendar, Mail · 42s · 6 steps`, or simply `Thinking` / `web_search · 5s` for a single step).
  Expanding a single-step line reveals its detail directly inline (or stays non-expandable when the
  step has no detail); expanding a multi-step line lists each step, and each step expands to its
  detail. Tool steps carrying a `subagent_id` nest under their parent subagent step's expanded
  detail when that subagent appears in the same stretch. Expanded tool arguments and outputs
  auto-format and syntax-highlight valid JSON and unified diffs (including single-line bracketed
  metadata headers like `[host=... server=...]` above payloads), collapsing long JSON, diff, and
  plain-text payloads behind an explicit expand toggle and showing byte size on lazy-loaded overflow
  artifact buttons; ANSI escape codes are stripped from `tool.progress` and summaries, multi-line
  progress renders in a compact scrollable monospace log box, and `error`, `denied`, and `canceled`
  steps show distinct status badges with a one-tap Copy action on expanded output. Tool steps also surface
  compact parsed outcome chips (diff `+N -M` line deltas, match/result/file counts, and non-zero
  exit codes) alongside duration when structured or recognizable summary data is present, leaving
  plain steps uncluttered. A per-browser Thinking visibility preference in Settings → Appearance
  (`Off` / `Folded` / `Open`, defaulting to calm `Folded`) hides thinking steps (`Off`), keeps them
  tucked behind the collapsed activity disclosure (`Folded`), or streams live thinking above the
  active line and opens settled thinking disclosures by default (`Open`). While a run is active
  the line shows the current step, and before the first activity step or token delta arrives a calm
  pulsing waiting indicator shows elapsed seconds. A thread of ten tool calls reads as prose with
  one line between paragraphs, not ten pills.
- **Quiet per-turn telemetry & Run Inspector Sheet:** Completed runs with `run.finished` usage or
  run-linked `diff` artifacts show a single quiet metadata trigger beside the assistant message
  timestamp (`3.8s · $0.012 · 2 diffs`, matching the timestamp's sans-serif `tabular-nums` style,
  with full `% cache` detail in the hover tooltip and toggleable via Settings → Appearance → Run
  telemetry while remaining reachable via `⋯` → `Inspect run`). Tapping it opens a lazy-loaded
  **Run Inspector Sheet** (bottom sheet on mobile, top-anchored fixed-height modal on desktop
  matching the Artifacts & Links index) with three tabs: **Trace** (on-demand
  `GET /usp/v1/sessions/:id/runs/:run_id/trace` nested parent/child span waterfall with run and
  per-span cache hit ratios, latency, status badges, and generic rendering for unknown span kinds),
  **Usage** (prompt-cache hit ratio bar, USD cost, model, thinking level, remaining budget, and
  token breakdown), and **Diffs** (multi-file switcher reusing `DiffView` across all `diff`
  artifacts linked to the run).
- **Usage view:** For backends advertising `usage_summary` (with `read` scope), Settings → Usage
  and an `All usage` link under the Run Inspector Usage tab open a lazy-loaded Usage sheet (same
  sheet shell, its own async chunk, no new chrome in the thread or session list). It answers, without
  sending a message, what was spent and against which budget, where it went, and whether the prompt
  cache is healthy: a `Today` / `7 days` / `30 days` range switch, headline cost, CSS budget bars
  from `budgets[]` (danger color once used reaches the limit), a CSS per-day bar strip from
  `days[]` (by cost, else tokens; hidden for a single day), the prompt-cache hit ratio, then one
  table per non-empty `groups[]` entry in the backend's ranking with only the columns its rows
  report. Rows with a `session_id` open that session; other rows are plain. Unknown dimensions and
  budget units render generically, and omitted sections leave no placeholder. With several such
  backends, a backend switcher shows one at a time. Each backend and range is fetched once per open
  (`GET /usp/v1/usage?days=N`) with no polling; the last response for that backend and range,
  kept in memory only, renders at once while the refetch runs.
- **Provider waits & actionable session errors:** When an active run pauses for a provider rate
  limit, subscription quota reset, or automatic retry backoff (`run.wait.updated`), the thread live
  line renders a calm status row (`Waiting for <provider> limit · resets HH:MM` with live countdown
  and bounded plain-text reason, optional `Retry now` when advertised, and `Stop`) without locking
  the composer so follow-ups queue normally behind the wait; short retry backoffs reuse the same
  line and never notify. When a session carries an actionable error state (`SessionSummary.error`,
  such as a signed-out or crashed agent), the thread renders a calm inline error notice in bounded
  plain text (never raw HTML or linkified URLs) alongside the session-list error mark while keeping
  the composer unlocked.
- **Lands on the first unread:** Opening a thread with unread events positions it at the first one,
  under an inline `Unread` divider, with a floating circular `↓` button above the composer whenever
  scrolled away from the latest message. A morning briefing is read from its top, not found by
  scrolling up from its end. The inline `Unread` divider stays visible as a reading bookmark while
  scrolling through unread messages (never clearing immediately as `read_seq` advances or on a
  timer); it clears on explicit boundaries—switching sessions, sending a message in the active
  thread, pressing `Esc` in the active thread (which also advances `read_seq` to `last_seq` when
  behind, without touching Needs You items or active runs), or returning focus/visibility to the
  active thread when already caught up (`read_seq >= last_seq`)—and updates to the new `read_seq`
  boundary when new unread events arrive while the window is hidden or unfocused on the active
  session.
- **Read state follows the eye:** The read cursor advances to the last event actually scrolled into
  view. The badge clears on every device, and an escalation for something not yet seen stays armed.
- **Origin labels:** Proactive and scheduled messages carry a quiet label (`Scheduled · Morning
briefing`) so unsolicited content is never mistaken for a reply. Messages that arrived through
  another channel name it.
- **Context markers:** A `marker.created` event draws a thin divider (`New context`), so it is
  visible why the assistant no longer has earlier turns in view.
- **Inline media & safe previews:** `image` and `svg` artifacts lazy-load inline in the thread
  strictly through `<img src="blob:...">` (never inline `<svg>`) and open into a full-screen
  lightbox on tap with touch pinch-to-zoom, drag pan, download, and previous/next stepping across
  multi-media messages. The media itself is the only tap target, so nothing overlays its content.
  An `svg` fills the preview width in its own aspect ratio (up to 85% of the viewport height) so
  charts and timelines read inline, and an SVG that styles itself under `prefers-color-scheme`
  follows the app theme, because the root sets `color-scheme`. Textual artifacts (`diff`, `markdown`, `json`, `text`) with a bounded
  `inline_preview` render compact preview cards with Open and full-screen expand controls; opening
  in `ArtifactViewer` provides a collapsible JSON tree (with node counts, copy path/value, and raw
  toggle), sortable CSV/TSV table rendering for `text/csv` and TSV artifacts, and enhanced diffs
  with line numbers, intra-line word highlights, multi-file jump navigation, per-file `Viewed`
  folding persisted locally by diff hash with an `X/Y viewed` summary, `Auto` / `Unified` / `Split`
  layout switching on wide screens, and `j`/`k`/`v` keyboard navigation. Binary and non-text
  artifacts (`application/pdf`, `application/octet-stream`, `application/zip`, `audio/*`, `video/*`,
  etc.) never fall through to UTF-8 text decoding and instead render a safe metadata and Blob
  Download card. Declarative `card` artifacts (`application/vnd.unharness.card+json`) render
  natively inline when `inline_preview` parses as a valid card (or as a tap-to-open chip when
  absent/truncated) and open in `ArtifactViewer` with a **Card / Raw JSON** toggle, falling back
  cleanly to `JsonArtifactView` on invalid payloads; card actions prefill the composer for review
  (`send_message`), open only session-referenced artifacts (`open_artifact`), link to validated
  `http:`/`https:` URLs with visible destination hosts (`open_url`), or directly mark/snooze the
  owning proactive card via `PUT .../resolution` (`resolve`, collapsing the card into a quiet
  1-line strip with undo in the overflow menu). Portable `handoff` artifacts
  (`application/vnd.unharness.handoff+json`) render a lazy-loaded handoff card displaying the full
  payload (including untruncated `source_backend_id` and `source_session_id`, `title`, `goal`,
  `summary`, `git`, `constraints`, `files`, `anchors`, and `open_questions`) with a **Continue
  in…** action listing paired backends and adapters that advertise
  `capabilities.create_session.handoff: true`, posting only the exact rendered fields (stripping any
  unknown fields before sending) and creating and navigating to the seeded session in one tap.
  `html` artifacts never auto-render inline and remain tap-to-open chips into a
  scriptless opaque-origin sandboxed iframe. Nothing ever auto-opens a drawer or modal on session
  reopen.
- **Draft cards:** Outbound drafts (messages, emails, PR replies) render as cards with a single
  **Preview / Edit** toggle in the card header: Preview renders Markdown, fenced code, math, and
  Mermaid diagrams live via `<MarkdownContent>` (while preserving plain line breaks for simple
  email/SMS drafts), and Edit swaps the same surface in-place to a textarea persisted locally in
  IndexedDB across reloads with Reset to original. Hand-off first (system share sheet or prefilled
  `mailto:` / `sms:` link), Copy (raw text), and Ask agent to revise (pre-filling the composer with
  a reference to the draft, inline and in `ArtifactViewer`) sit in the footer.
- **Older history pages in on scroll** with no jump in position.
- **In-thread & cross-session search:** `Cmd+F` on desktop or the header search button on desktop
  and mobile opens a compact search bar directly under the header. Queries match loaded user and
  assistant messages, artifact titles, and activity summaries case-insensitively with a match count
  and previous/next stepping (`Shift+Enter` / `Enter`), highlighting matched substrings via the CSS
  Custom Highlight API without mutating memoized Markdown DOM. When the backend advertises the
  `search` capability, the search bar also lists paginated server matches beyond loaded history
  (sending the query strictly in a JSON `POST` body, never in a URL) and jumps to older matches via
  a single bounded around-`seq` history window fetch without unbounded history loads—falling back to
  an in-place plain-text snippet card when a match lies outside USP log retention—while `Cmd+K`
  searches across all sessions on the backend and opens the selected match in its session. Server
  snippets are untrusted text and render strictly as plain text (no Markdown, no links, no HTML).
  When the `search` capability is absent, search remains privacy-local and pages older history on
  demand as before. `Esc` closes search without stopping an active run. On mobile, opening search
  hides the composer to maximize match space above the soft keyboard and restores it when closed; on
  desktop, focusing the composer closes open search.

## 4. Dock

The dock sits directly above the composer and exists only while it has something in it. Inline cards
in the thread are history; the dock is the present. Anything that blocks the agent or is still
running stays one thumb-reach away however far the thread has scrolled.

It holds, in this order:

1. **Needs You:** Pending approvals and open questions from every session of the backend. Each
   item is one compact line (approvals: title, risk, time left; questions: single-line summary and
   choice count) that opens its card (§6). On a phone that is a bottom sheet. On desktop the line
   scrolls to and focuses the card already in the thread, so the conversation and composer stay
   usable, and it is hidden while that card is in view; an item from another session, or not loaded
   in the thread, opens in a centered dialog instead. Closing a sheet or dialog minimizes it back to
   its line without resolving it, and a new item never opens its card on its own. Question cards
   render safe Markdown (with collapsible code blocks and subtle option hierarchy) and quick-reply
   buttons; pure free-text questions auto-bind a dismissible "Answering: …" bar above the composer,
   while single-select option cards with `allow_text` bind only when the user taps `Reply` so the
   composer stays uncluttered. A single-select option answers in one tap. Multi-select options are
   checkboxes with one `Submit`, plus a note field when `allow_text`. Option descriptions sit under
   their label as plain text, a card with a deadline shows the time left, and dismissing the bar sends an unrelated message without closing the question.
   A grouped question is one item and one card: a button per question header (marked once
   answered) moves between them, `Next` steps forward, and one `Submit` sends everything once
   every question is answered. Choosing a selected radio again clears it,
   the card keeps one height across questions, and unsent answers
   survive minimizing it. Once any reply is queued its card locks, marks the queued answer, says
   `Waiting to send` while offline, and the composer stops answering it; only a failed reply reopens it.
   Items from another session show that session's title and resolve without switching threads.
2. **Background work:** The active session's current agent plan and any subagents or deep workers
   still running after their turn ended (each with its own stop control). The plan is one collapsed
   line (`Plan · 3 of 7`, with the current step when there is room) that expands to a labeled list
   of entries with status—in place on desktop, a bottom sheet on a phone—counts toward the dock's
   one-third viewport limit, and collapses like any other group. Plan updates are replaceable
   present state rather than thread history: they update the line in place without layout or scroll
   movement, add no rows to the thread, disappear on `plan.removed` or when a run-scoped plan's run
   ends, announce politely only when the plan completes, and stay still under
   `prefers-reduced-motion`.
3. **Queued:** Follow-ups waiting for the current run; tap a queued row (or `Edit`) to pull it back
   into the composer, promote it to `Steer`, or cancel it until it starts. Stopping an active run
   that has queued follow-ups surfaces a compact dismissible recovery bar (`Send` / `Dismiss`) above
   the composer so queued messages are not silently lost.

Resolving a card in the dock or in the thread collapses it in both, on every device; resolved
approval and question history rows stay collapsed in the thread by default and expand on tap to
inspect the full prompt or bound payload, resolution metadata, and any linked tool outcome. The dock
never takes more than a third of the viewport: beyond three lines, a group collapses to a count that
opens a sheet. A notification tap opens the app with its target's card already open. The app badge
shows the Needs You count, and while a desktop tab is hidden, `document.title` and the favicon
reflect pending Needs You and unread attention counts, clearing automatically once seen.

## 5. Composer & Mid-Run Control

- **Generous pill-to-card composer:** On mobile, the idle empty composer is a spacious rounded pill
  (`+`, full-width textarea, voice button) that expands smoothly into a bordered two-row card on
  focus, input, attachments, or desktop so the text area always spans the full width without
  competing with utility icons. It collapses only once the tap or click that took focus has landed,
  so the control under the finger never moves out from under it. Secondary actions (`Take photo`, `Attach file or photo`, `Commands`)
  tuck cleanly into the `+` popover menu. Sending a message preserves composer focus so follow-ups
  stay fluid; swiping down on the composer or thread dismisses the virtual keyboard. When the soft
  keyboard opens on mobile, the viewport resizes via `visualViewport`, drops redundant bottom
  safe-area padding, and preserves thread scroll pinning.
- **Touch gestures & press feedback (mobile & hybrid):** Interactive controls show immediate touch
  press feedback on `pointerdown` (canceling cleanly on scroll, `>= 8 px` drag, or cancel) and
  suppress synthetic sticky hover on hybrid `(hover: hover)` touchscreen laptops until a mouse or
  pen pointer moves again. Swipe right across the shell (including from the left edge in standalone
  PWA mode, or clear of the 16 px browser-tab edge guard so iOS Safari back-swipe stays unaffected)
  tracks the left drawer 1:1 with the finger and opens it; swipe left tracks and closes it; swipe
  right in Settings tracks and goes back; swipe down dismisses the keyboard, full-screen lightbox
  (when not zoomed), and mobile bottom sheets with live drag feedback—and grabbing an animating
  drawer, Settings view, or bottom sheet mid-transition picks up from its live visual transform
  offset with no jump.
- **Always unlocked:** Typing while a run is active never locks the input.
- **Keys:** `Enter` sends, and steers while a run is active. `Shift+Enter` inserts a newline.
  `Opt+Enter` queues a follow-up instead. `↑` / `↓` at the first/last line recalls prior prompts
  sent in the active session while preserving the active draft, and `Ctrl+R` opens an incremental
  client-local search over recent sent prompts (bounded per-session storage, cleared on unpair).
  `Cmd+.` stops the run. `Esc` only closes overlays, so dismissing `Cmd+K` can never kill a long
  deep-worker run. Stop and cancel code is part of the first download, so pressing never fetches it.
  A request that fails says "Couldn't send Stop" and the control works again; nothing retries.
- **Long-paste folding:** Pasting more than 20 lines collapses into an inline placeholder
  (`[Pasted text #1 · 240 lines]`) persisted per session across reloads, expands in full on send,
  and recovers on native undo if deleted. A compact chip above the textarea (`Pasted #1 · 240 lines`)
  supports one-tap/click in-place `Expand` (undoable via `Cmd/Ctrl+Z`) and `×` removal, and desktop
  double-click on the inline placeholder unfolds in place.
- **Layered quote blocks:** Markdown blockquotes inserted from the selection Quote pill or message
  Quote action render behind the transparent `<textarea>` as distinct tinted blocks with per-quote
  `×` remove controls, stack cleanly in a single reply, and support two-step `Backspace` directly
  below a quote (arm on first press, remove the whole quote on second press) without breaking native
  undo, IME, or voice dictation.
- **One action button:** A circular Send `↑` button sits at the far right (to the right of the mic)
  when the composer has text or attachments, swapping to a circular Stop `■` button when the
  composer is empty during an active run. Stop never sits next to Send, so a mis-tap cannot kill a
  run. On mobile, long-press Send queues a follow-up.
- **Visible disposition:** Sent bubbles show `steered` or `queued` from the server's response. A
  queued follow-up also appears in the dock, where it can be canceled until it runs.
- **Commands:** Typing `/` lists the backend's `commands[]` plus the client-local `/clear` command.
  Server commands and their replies render as compact system rows, not as conversation. `/clear`
  folds visible history locally for privacy (keeping LLM context and server history intact) with a
  quiet `Show earlier messages` control at the top to restore it anytime and an edge notice toast
  offering `Undo` (whose dismiss timer pauses on pointer hover or keyboard focus, protects labeled
  Undo actions from eviction by routine notices, and also confirms `Remove from thread` feedback).
- **Session options:** When a backend or session advertises `session_options` with declared options,
  one quiet control in the composer card summarizes the active values (for example model and effort)
  and opens a lazy-loaded popover on desktop or bottom sheet on a phone; the same list is reachable
  from the `+` menu and searchable by option and value in `Cmd+K`. Options group by category hint in
  the backend's order (`boolean` options render as switches), apply optimistically with rollback and
  a quiet notice on failure, and update in place with a quiet notice when changed by the backend or
  another device. Options with `mutable_during_run !== false` remain editable during an active run;
  when no options are declared, no control renders at all.
- **Same-frame optimistic feedback:** User messages appear immediately with a client-generated
  `idempotency_key` and reconcile when echoed on the SSE stream. If a send fails with a client
  error, the bubble offers Retry (reusing the same `idempotency_key`), Edit in composer (restoring
  text and attachments), and Dismiss. The failed bubble survives reloads until one of those is used,
  or its session is deleted. A rejected answer to a question in a session that is not on screen also
  raises an edge notice with the reason and `View`, which stays until dismissed or the message is
  dealt with.
- **Nothing typed is lost:** Unsent text persists per session across reloads. A new session not yet created keeps its draft too: a reload reopens it, and `Enter` while offline leaves the text in the composer to send after reconnecting. Messages that cannot
  be sent, offline or because the backend did not respond, wait in an IndexedDB outbox and retry
  with the same `idempotency_key`: when the network returns, and while online with a backoff from
  2 s to 60 s. Open tabs share one outbox: messages waiting or rejected show in all of them, and
  retrying or dismissing in one applies to all. A message still being sent shows only in the tab
  sending it, though an answer locks its card everywhere. Deleting a session or removing a backend drops its messages and notices.
- **Opens offline:** One online visit, or an update that has activated, is enough to start the app
  and read the cached thread with no network. The syntax highlighter, MathML, Mermaid, and the
  Settings, Usage, Run Inspector, and artifact sheets are fetched when first used. Out of reach of
  the backend, a screen that was never fetched says it needs a connection and leaves the thread up,
  and a diagram says the same in place of its header; diagrams, math, and highlighting render once
  the backend answers again, without a reload.
- **Attachments:** Images and files attach from the system picker, mobile camera, clipboard paste,
  full-window drag-and-drop anywhere over the app shell or thread (with a clear drop-target
  overlay), or the PWA Web Share Target, render as removable chips (with local thumbnails for
  images) above the input, and travel through the offline outbox as inline `attachments`. Files over
  `max_attachment_bytes` or outside `accepted_attachment_types` (when advertised in `GET /info`) are
  refused before sending across all five intake paths with a single notice, and a `413
payload_too_large` or `415 unsupported_media_type` response restores the message and its
  attachments to the composer.

## 6. Approval Cards

- A card shows the **action title**, the **host/trust badge** (with prominent `CROSS-HOST WARNING`
  or `RESTRICTED` indicators when the backend supplies them), the **bound payload** rendered
  on-device from the hashed `args` (recipient, message body, calendar time, worktree/command), an
  **expiry countdown**, and thumb-sized option buttons.
- Approve controls stay disabled until the client has recomputed `action_hash` from the `args` it is
  showing.
- **High risk needs the whole payload and a deliberate gesture:** On `risk: "high"` cards, every
  field of `args` renders expanded in full by default so nothing bound by `action_hash` is hidden.
  Pointer users hold to approve; under `prefers-reduced-motion` or keyboard/switch access, a
  motor-accessible two-step deliberate confirm (`Arm` → `Confirm`) replaces timed hold while
  preserving anti-accidental-tap protection.
- **Plan approvals (`propose_plan`):** Multi-step plan approvals render `args.steps` as an ordered
  list with every step's tool badge and exact arguments (plus any step-level or top-level extra
  fields) expanded by default as exact, wrapping JSON preserving keys, types, and nesting. Hiding
  any step disarms approval; unopened plans are never eligible for batch "Approve all"; and a
  malformed plan or hash mismatch disables approval.
- **Untrusted provenance:** Approvals carrying `provenance.integrity: "untrusted"` show a
  non-dismissible provenance banner and require high-risk deliberate confirmation (never single-tap
  or batch approval). Direct/turn sources render inline as compact wrapping chips (with overflow
  beyond 3 sources or earlier-session taint expandable in place); session-only carryover taint
  (`provenance.scope: "session"`) renders as a single-line collapsible summary so the bound payload
  stays immediately visible.
- **Batch approval** covers `allow_once` options only, never unreviewed `risk: "high"`,
  `provenance.integrity: "untrusted"`, or `propose_plan` cards, and only when backend policy allows.
- **Resolved history rows:** Resolved approvals collapse into a quiet single-line disclosure in the
  thread that expands on tap to show the full title, `tool_name`, host/risk/warning badges,
  formatted bound `args`, resolution metadata (`status`, chosen option, `resolved_by`,
  `resolved_at`), and the linked `tool.completed` outcome (with artifact open trigger when present).
  Resolved questions likewise expand on tap to show the full prompt, offered options, and resolution
  status.

## 7. Connection States

The client is used on a phone whose private-network VPN is often off. Losing a backend is an
ordinary state, not an error screen. Each connected backend maintains its own `GET /events` stream
and connection state independently, so an unreachable secondary backend never degrades the home
backend's sessions, dock, or sends while its own cached sessions stay readable.

- **Live:** No indicator.
- **Reconnecting:** A quiet dot by the session title (and on the backend's filter pill when
  multiple backends are connected). Nothing blocks.
- **Unreachable:** A compact floating pill anchored beneath the header (`Can't reach <backend>`,
  with in-place `Retry` / `Retrying…`) positioned over the thread so connection transitions never
  shift layout or scroll position, promoted only after brief disconnect hysteresis so transient
  wake/VPN blips stay quiet. The cached thread stays readable, the composer stays usable, and sends
  wait in the outbox marked as waiting.
- **Provider waits & session errors:** Backend-reported provider waits (`status: "waiting"`) and
  actionable session/agent-health errors (`status: "error"` with `SessionSummary.error`) are
  rendered inline in the thread and reflected in the session list's state mark rather than as
  connection banners, following the same calm, non-modal, unlocked-composer rule.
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
  to the backend's STT endpoint (e.g., local `mlx_whisper`). The recorder waits for `MediaRecorder`
  to start before showing the live indicator (avoiding clipped first words during Bluetooth HFP mic
  handoff), acquires a Screen Wake Lock for long uninterrupted rambles, and stops all media tracks
  immediately on stop/cancel so Bluetooth audio snaps back to stereo A2DP.
- **Zero-loss review-first flow:** Transcripts always land in the composer for review (never blind
  auto-send into tool-calling agents), supporting multiple sequential takes merged into the draft
  alongside edits and attachments while preserving `client_context.input: "voice"`. If
  `POST /transcribe` fails or returns empty speech, the recorded audio blob is retained locally in
  IndexedDB with one-tap Retry, transient local Play/Save fallback, and Discard, then discarded once
  transcribed or dismissed. Sent messages stay text-only in the timeline. When `voice_stt`
  advertises more than one model, Settings shows a Dictation model picker remembered per backend.
- **Read Aloud (`voice_tts`):** A speaker button on settled assistant text starts playback, which
  begins as soon as the first streamed audio chunk arrives (buffered fallback where Media Source
  Extensions can't play the type). While active the button becomes pause/resume inside a small
  pill with a speed chip that cycles 1× → 1.25× → 1.5× → 2× (remembered across sessions and
  applied immediately) and a stop button. OS media keys and interruptions keep the control in sync.
- **Live Voice (coexisting with `voice_stt`):** When `capabilities.live_voice` is advertised (with
  `read` + `send` scopes), the existing `🎤` review-first dictation control stays untouched and Live
  Voice enters through the empty-idle composer's rightmost circular action slot (swapping cleanly
  with `↑` Send when typing/attaching and `■` Stop during an active run), plus `Cmd+K` and
  `Cmd+Shift+L` anytime. Active calls dock a calm `LiveVoiceBar` between the Needs You dock and
  composer so the thread and Needs You approvals remain visible and operable without hanging up,
  showing phase (`Connecting`, `Listening`, `Thinking`, `Speaking`, `Delegating`, `Muted`,
  `Paused`), a reduced-motion-safe idle-halting audio meter, 1–2 line live captions (on by default),
  active work count, Mute (`Space` when input is empty), Pause/Resume, Expand, and End. While a call
  is active and `context_staging` is enabled, the composer switches to
  `Stage note for Live Voice...` so typing/pasting or attaching files stages silent reference
  context without interrupting the call (Needs You question replies and `/` commands keep their
  normal send path); unsubmitted drafts advertise only metadata-only presence (never content) until
  the user references them aloud and the voice model pulls the draft on demand (`live.composer_pull`
  with an `Undo` notice), and staged items remain visible as removable chips in `LiveVoiceBar` until
  consumed by delegation. Expanding opens a hands-free `LiveVoiceSheet` with large
  controls, scrolling live transcript, Needs You banner, swipe-down collapse, and a Screen Wake Lock
  held for the active call; visibility loss or VPN drops transition cleanly to a one-tap Resume bar,
  and hang-up tears down all `MediaStreamTrack`s and resets `audioSession` immediately so Bluetooth
  headsets return to stereo A2DP. When another device holds a call, a quiet `On a call · <device>`
  bar offers one-tap `Take over`; transferred or ended calls collapse the bar. Delegated user turns
  (`channel: "live_voice"`) carry a quiet `Live Voice` origin label, the call-end system row opens
  its transcript artifact in `ArtifactViewer`, live captions never enter the timeline, a polite live
  region announces only phase changes and call end, and Settings exposes a voice picker when
  multiple `voices[]` are advertised.
- **Hardware buttons & PWA (Phase 1):** Installable Home Screen app. `manifest.webmanifest`
  declares a `share_target` for Android and desktop PWAs so shared text, URLs, and files route
  directly into the active session composer for review (never auto-sending). Browsers do not expose
  phone volume buttons and hijacking Bluetooth play/pause via `mediaSession` breaks system Now
  Playing, so the iOS share sheet and Action Button reach the assistant through Shortcuts over
  Tailscale HTTPS with a `send`-scoped device token (including a **Record Audio →
  `POST /transcribe`** Action Button variant for AirPods/Bluetooth long takes; see
  `docs/ios-shortcut.md`).
- **Native SwiftUI (Phase 2):** iOS Share Extension, Siri / App Intents, Lock Screen / Dynamic
  Island Live Activities, hardware post-quantum Face ID confirmation on high-risk approvals
  (iOS 26+ CryptoKit `SecureEnclave.MLDSA65`), on-device Speech dictation.

## 10. Visual Direction

- **System type:** `system-ui` and `ui-monospace` stacks give native feel on every platform with
  zero font bytes to bundle. Sizes are `rem`-based so the user's text size setting applies. Every
  text-entry `<input>`, `<textarea>`, and `<select>` uses `text-base` (never `text-sm` or
  `text-xs`) and is backed by an unlayered `@media (pointer: coarse)` `font-size: max(1rem, 16px)`
  floor in `tokens.css` so iOS Safari never auto-zooms on focus (even under the `Small` text size).
- **Color means attention:** Neutral surfaces and one accent for interactive elements. A single
  attention hue is reserved for Needs You items and approval cards, so color always means "act".
- **Shape follows role:** Assistant prose has no bubble; user messages are compact bubbles; activity
  lines and dock rows are single quiet lines.
- **Motion only for state change** (drawer/sidebar/sheet/modal/popover/Settings transitions,
  jump-to-latest pill, activity line expand, card collapse on resolve), at most 150 ms
  (compositor-only `transform`/`opacity` on overlays and sheets, with docked desktop sidebar and
  artifact drawer sliding smoothly in place), and none under `prefers-reduced-motion`. Light and dark follow the system by default, with
  an optional explicit Light or Dark override (using a reduced-motion-safe circular
  `document.startViewTransition` reveal from the tap point), an optional Warm dark reading surface
  variant, rem/token-backed Text size (`Small` / `Default` / `Large`) and Density (`Comfortable`
  / `Compact`) controls, and Thinking visibility (`Off` / `Folded` / `Open`) in Settings → Appearance.
- **App icon:** Layered Glass Panes icon rendered locally across vector favicon, 180 px
  `apple-touch-icon`, standard 192/512 px, and maskable 512 px PWA assets.
- **Accessible by default:** 44 pt minimum touch targets, a visually hidden `Skip to composer`
  landmark link, trapped Tab focus with trigger restoration across modal overlays, a `role="log"`
  timeline with labeled activity lines and cards for VoiceOver, and a polite live region that
  announces new approvals and questions—never individual tokens.

## 11. Keyboard

| Key                      | Action                                                                                |
| ------------------------ | ------------------------------------------------------------------------------------- |
| `Enter`                  | Send; steer while a run is active                                                     |
| `Shift+Enter`            | Newline                                                                               |
| `Opt+Enter`              | Queue a follow-up                                                                     |
| `↑` / `↓`                | Recall sent prompts in composer; move through Needs You when focused                  |
| `Ctrl+R`                 | Incremental search over recent sent prompts                                           |
| `Cmd+.`                  | Stop the run                                                                          |
| `/`                      | Focus composer and list commands                                                      |
| `Cmd+F`                  | Search in thread                                                                      |
| `Cmd+K`                  | Command palette (sessions, New Session, session options & quick actions)              |
| `Cmd+Shift+,` / `Ctrl+,` | Open Settings (`Ctrl+Shift+,` also works on Windows/Linux)                            |
| `Cmd+Shift+L`            | Start or focus Live Voice (when advertised)                                           |
| `Space`                  | Mute or unmute microphone during an active Live Voice call (empty input)              |
| `Cmd+Shift+Y`            | Focus the Needs You dock                                                              |
| `j` / `k` / `v`          | Next/previous diff file and toggle Viewed in ArtifactViewer                           |
| `Esc`                    | Close an overlay, cancel inline rename, or mark active thread read; never stops a run |
