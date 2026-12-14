---
id: UNH-11
title: Add cross-browser Voice Recording (Opus and AAC) and PWA OS Hooks
status: todo
priority: medium
labels: [pwa, voice, ux]
milestone: m2-pwa
blocked_by: [UNH-8]
created: 2026-12-14T21:36:42Z
updated: 2026-12-14T21:36:42Z
---

Add a thumb-zone voice recorder with live audio level meter and cancel gesture that negotiates MIME codecs cleanly across browsers (`audio/webm;codecs=opus` on Chromium/Firefox, `audio/mp4` AAC on iOS Safari) and uploads to `POST /v1/sessions/:id/voice`. Ship PWA manifest, Web Share Target for sharing URLs/text/images into a session, and documented iOS Shortcuts/Action Button REST trigger.

## Acceptance criteria

- [ ] Voice recorder selects supported codec automatically (`opus` or `mp4`), uploads to `/v1/sessions/:id/voice`, and cleanly handles permission denial or cancellation
- [ ] PWA manifest configures standalone display, local icons, and Web Share Target routing shared content into the active/favorite session composer
- [ ] Docs include tested curl/Shortcuts recipe for triggering a prompt from iOS Action Button or Siri over Tailscale HTTPS

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
