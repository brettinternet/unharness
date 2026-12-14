---
id: UNH-24
title: Choose a license and add LICENSE
status: todo
priority: medium
labels: [setup]
milestone: m4-cutover
created: 2026-12-14T22:50:07Z
updated: 2026-12-14T22:50:14Z
---

The repository has no LICENSE file, so nothing here is open in the legal sense yet. Choose a license for the client and for the protocol specification (the README criticizes non-MIT dependencies, which suggests MIT or Apache-2.0) and add it before the project is announced or the protocol package is published. This needs the owner's decision.

## Acceptance criteria

- [ ] `LICENSE` exists at the repository root and every `package.json` names the same license
- [ ] `README.md` states the license

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
