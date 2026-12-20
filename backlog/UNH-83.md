---
id: UNH-83
title: "Gate: run a coding agent beside the personal assistant in one client for a week"
status: todo
priority: medium
labels: [ops, bridge, needs-human]
milestone: m7-general-client
blocked_by: [UNH-25, UNH-82, UNH-80]
related: [UNH-66]
rank: i
created: 2026-12-17T19:47:46Z
updated: 2026-12-20T18:27:59Z
---

General-client gate (`docs/architecture.md` §8, stage 7). With the session model (UNH-77, UNH-78, UNH-79), the bridge (UNH-81, UNH-82), and secondary backends (UNH-25) in place, run a coding agent beside the personal assistant in one client for a week: the bridge on a workstation as a secondary backend, the personal agent as the home backend, used daily from a phone. This is the proof that Unharness is a general agent client and not only the personal assistant's front end.

This needs a person with the phone and a week of real use. An agent working this item prepares the deployment and the checklist, then prompts the user and collects the findings.

Anything that sends you back to a terminal for something the client should have handled becomes a backlog item, and the week restarts once it is fixed.

## Acceptance criteria

- [ ] The bridge runs on a workstation as a secondary backend beside the personal agent as home backend, and for one week sessions for at least one ACP agent and Pi are created, steered, approved with content-bound cards, and stopped from a phone
- [ ] A session started in a terminal is continued from the phone and a session started from the phone is resumed in a terminal, with no duplicated or missing history
- [ ] A needs-you event on the bridge rings the locked phone through the home backend, and an unreachable bridge never degrades the personal assistant
- [ ] Every mismatch found is fixed or filed, and the week restarts after any fix for something that forced a return to the terminal
- [ ] The week of multi-session use is recorded as a decision on UNH-66 (which parts to build), and priorities are re-ranked for the public-release stage per AGENTS.md

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
