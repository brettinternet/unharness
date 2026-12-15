---
id: UNH-11
title: Add cross-browser Voice Recording and a send-scoped iOS Shortcut
status: done
priority: medium
labels: [pwa, voice, ux]
milestone: m4-cutover
blocked_by: [UNH-8]
created: 2026-12-14T21:36:42Z
updated: 2026-12-15T01:38:28Z
---

Add a thumb-zone voice recorder with live audio level meter and cancel gesture that probes `MediaRecorder.isTypeSupported` (`audio/webm;codecs=opus`, then `audio/mp4`), uploads to `POST /usp/v0/transcribe`, and places the transcript in the composer for review. iOS has no Web Share Target, so document and test an iOS Shortcut for the share sheet and Action Button that posts a message with a `send`-scoped device token and `client_context.input: "share"`.

## Acceptance criteria

- [x] Voice recorder selects a supported codec, uploads to `/usp/v0/transcribe`, puts the transcript in the composer for review, and cleanly handles permission denial or cancellation
  Evidence: bun test apps/web/src/__tests__/voice.test.ts (7 pass) and e2e/voice-and-shortcut.test.ts (3 pass): verified MediaRecorder.isTypeSupported probing (audio/webm;codecs=opus then audio/mp4), POST /usp/v0/transcribe upload, composer transcript review with client_context.input=voice, cancel track cleanup, and NotAllowedError handling
- [x] Docs include a tested Shortcut recipe that shares text, URLs, and images from the iOS share sheet and triggers a prompt from the Action Button over Tailscale HTTPS
  Evidence: Added docs/ios-shortcut.md (linked from README.md) documenting Tailscale HTTPS iOS Share Sheet (text, URLs, base64 JPEG images) and Action Button shortcuts; payloads tested in packages/reference-server/src/__tests__/send-scope-shortcut.test.ts and e2e/voice-and-shortcut.test.ts
- [x] The Shortcut's token is minted with `send` scope only: it posts messages, and reading a session or resolving an approval with it returns `403 forbidden`
  Evidence: packages/reference-server/src/__tests__/send-scope-shortcut.test.ts and e2e/voice-and-shortcut.test.ts pass: send-only bearer token returns 202 on POST /usp/v0/sessions/main/messages (text, URL, image, Action Button) and 403 forbidden on GET /sessions, /attention, /events, /sessions/main/events, /sessions/main/history, POST /sessions/main/read, and POST /approvals/resolve

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed on final commit b4faf97 (security, biome, shellcheck, prettier, typecheck, contract, web-bundle 132.26 KB gzip < 150 KB, backlog, 60 protocol + 43 web + 14 reference-server + 4 worktree + 7 e2e tests pass)
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 3 acceptance criteria checked with --evidence naming exact test commands and results
- [x] No test was deleted, skipped, or weakened
  Evidence: git diff b3ff637..b4faf97 added 11 new tests across 3 new test files; zero existing tests deleted, skipped, or weakened
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: Documented iOS Share Sheet and Action Button Shortcut recipe in docs/ios-shortcut.md and linked it plus e2e/voice-and-shortcut.test.ts in README.md
