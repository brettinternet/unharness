---
id: UNH-20
title: Run the read-only mirror on a real iPhone against the personal agent
status: todo
priority: high
labels: [ops, ux]
milestone: m2-mirror
blocked_by: [UNH-7, UNH-13, UNH-17]
created: 2026-12-14T22:50:06Z
updated: 2026-12-14T22:50:10Z
---

Mirror gate. The personal agent serves the production bundle same-origin over Tailscale HTTPS; install it on a real iPhone and a desktop and use it as a read-only mirror of the main conversation while Telegram keeps handling input. This is the first contact between the client, the real agent, and iOS. Record what breaks and fix the protocol, helpers, or docs before reply, approvals, and push are built on top.

## Acceptance criteria

- [ ] The PWA installed from a `#pair=` link on an iPhone and a desktop shows the live main conversation, including Telegram-originated messages, streaming as the agent answers
- [ ] Killing and reopening the iOS PWA mid-answer resumes without duplicate or missing events and lands on the first unread event
- [ ] With Tailscale off the cached thread stays readable and shows the unreachable state, and it recovers when Tailscale returns
- [ ] Cold start is measured on the iPhone, and `docs/architecture.md` §4 records the number and the revised budget
- [ ] Every mismatch found is fixed in `packages/protocol`, the server helpers, or the docs, or filed as a backlog item

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
