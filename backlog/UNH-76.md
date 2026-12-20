---
id: UNH-76
title: "Gate: run Live Voice on a real iPhone against the personal agent"
status: todo
priority: high
labels: [ops, voice, needs-human]
milestone: m6-live-voice
blocked_by: [UNH-73, UNH-74, UNH-75]
related: [UNH-16, UNH-68]
rank: "3"
created: 2026-12-17T19:47:44Z
updated: 2026-12-20T18:27:58Z
---

Live Voice gate (`docs/architecture.md` §8, stage 6). With the contract (UNH-73), server (UNH-74), and client (UNH-75) in place, and the personal agent wired to a real provider (`../agent` BL-50, deployed), run Live Voice on a real iPhone Home Screen PWA and a desktop against the containerized personal agent. This is the first contact between the feature, a real voice provider, and iOS audio. Record what breaks and fix the protocol, helpers, client, or docs before the stage closes.

This needs a person with the phone. An agent working this item prepares the checklist, the deployment, and any instrumentation, then prompts the user for each device step.

Run every step once per transport the agent enables.

## Acceptance criteria

- [ ] On an iPhone Home Screen PWA against the containerized personal agent, a call over each enabled transport delegates a task, hears the result summarized, and resolves a content-bound approval on screen mid-call without ending the call
- [ ] Mid-call, a typed note and a photo are staged and discussed; AirPods return to stereo on hang-up; locking the phone or dropping the VPN pauses the call and Resume restores it; Take over moves the call to a desktop
- [ ] The thread shows the durable trace for each call (spoken-labeled delegated messages and a call-end row with its transcript), and an abandoned call is ended by the watchdog within the configured limit
- [ ] Every mismatch found is fixed in the protocol, helpers, client, or docs, or filed as a backlog item
- [ ] The measured PWA limits are recorded as a decision on UNH-16 (promote or keep deferred) and on UNH-68 (remaining scope), and priorities are re-ranked for the general-client stage per AGENTS.md

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
