---
id: UNH-11
title: Add cross-browser Voice Recording (Opus and AAC) and PWA OS Hooks
status: todo
priority: medium
labels: [pwa, voice, ux]
milestone: m2-pwa
blocked_by: [UNH-8]
created: 2026-12-14T21:36:42Z
updated: 2026-12-14T22:01:28Z
---

Add a thumb-zone voice recorder with live audio level meter and cancel gesture that probes `MediaRecorder.isTypeSupported` (`audio/webm;codecs=opus`, then `audio/mp4`), uploads to `POST /v1/transcribe`, and places the transcript in the composer for review. Ship the PWA manifest, Web Share Target for sharing URLs/text/images (inline attachments with `client_context.input: "share"`) into a session, and a documented iOS Shortcuts/Action Button REST trigger.

## Acceptance criteria

- [ ] Voice recorder selects a supported codec, uploads to `/v1/transcribe`, puts the transcript in the composer for review, and cleanly handles permission denial or cancellation
- [ ] PWA manifest configures standalone display, local icons, and Web Share Target routing shared content into the active/favorite session composer
- [ ] Docs include tested curl/Shortcuts recipe for triggering a prompt from iOS Action Button or Siri over Tailscale HTTPS

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
