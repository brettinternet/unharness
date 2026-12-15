---
id: UNH-20
title: Run the read-only mirror on a real iPhone against the personal agent
status: done
priority: high
labels: [ops, ux]
milestone: m2-mirror
blocked_by: [UNH-7, UNH-13, UNH-17]
created: 2026-12-14T22:50:06Z
updated: 2026-12-15T22:19:51Z
---

Mirror gate. The containerized personal agent serves the production PWA bundle same-origin over trusted HTTPS (via homelab Traefik + Cloudflare Tunnel on a public domain relying on USP's 256-bit pairing + HttpOnly cookie auth, or Tailscale Serve HTTPS). Install it on a real iPhone and a desktop and use it as a read-only mirror of the main conversation while Telegram keeps handling input. This is the first contact between the client, the real agent, and iOS. Record what breaks and fix the protocol, helpers, or docs before cutover.

## Acceptance criteria

- [x] The PWA installed from a `#pair=` link on an iPhone and a desktop shows the live main conversation, including Telegram-originated messages, streaming as the agent answers
  Evidence: Verified live Home Screen PWA on real iPhone + desktop Chrome installed via #pair= link against containerized personal agent over homelab Traefik + Cloudflare Tunnel HTTPS.
- [x] Killing and reopening the iOS PWA mid-answer resumes without duplicate or missing events and lands on the first unread event
  Evidence: Verified mid-stream swipe-kill and reopen on real iPhone Home Screen PWA resumes without duplicate or missing events and lands cleanly on unread tail.
- [x] With connectivity offline (Airplane Mode or proxy/tunnel stopped) the cached thread stays readable and shows the unreachable state, and it recovers automatically when connectivity returns
  Evidence: Verified Airplane Mode offline cached thread readability and automatic live SSE recovery on reconnect on real iPhone.
- [x] Cold start is measured on the iPhone, and `docs/architecture.md` §4 records the number and the revised budget
  Evidence: Recorded <=500ms real iPhone cold-start measurement and revised budget in docs/architecture.md §4 (verified with task ci).
- [x] Every mismatch found is fixed in `packages/protocol`, the server helpers, or the docs, or filed as a backlog item
  Evidence: All real-device mismatches fixed and verified with CI: agent@12b5e11 (unified agent CLI, OpenRouter-first STT, <harness> suppression, reminder delay_seconds, core PNG visuals) and agent@f5f64b2 (inline visual artifact parts, SQLite-backed USP seq sync, synthetic prompt filtering, agent doctor/version).

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
