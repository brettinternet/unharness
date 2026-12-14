---
id: UNH-11
title: Add cross-browser Voice Recording and a send-scoped iOS Shortcut
status: todo
priority: medium
labels: [pwa, voice, ux]
milestone: m4-cutover
blocked_by: [UNH-8]
created: 2026-12-14T21:36:42Z
updated: 2026-12-14T22:50:13Z
---

Add a thumb-zone voice recorder with live audio level meter and cancel gesture that probes `MediaRecorder.isTypeSupported` (`audio/webm;codecs=opus`, then `audio/mp4`), uploads to `POST /usp/v0/transcribe`, and places the transcript in the composer for review. iOS has no Web Share Target, so document and test an iOS Shortcut for the share sheet and Action Button that posts a message with a `send`-scoped device token and `client_context.input: "share"`.

## Acceptance criteria

- [ ] Voice recorder selects a supported codec, uploads to `/usp/v0/transcribe`, puts the transcript in the composer for review, and cleanly handles permission denial or cancellation
- [ ] Docs include a tested Shortcut recipe that shares text, URLs, and images from the iOS share sheet and triggers a prompt from the Action Button over Tailscale HTTPS
- [ ] The Shortcut's token is minted with `send` scope only: it posts messages, and reading a session or resolving an approval with it returns `403 forbidden`

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
