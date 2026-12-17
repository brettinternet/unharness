---
id: UNH-47
title: Host unharness.dev landing page and interactive fake-client demo on GitHub Pages
status: todo
priority: medium
labels: [pwa, demo]
milestone: m8-public-release
blocked_by: [UNH-84]
rank: l
created: 2026-12-16T06:55:55Z
updated: 2026-12-17T19:47:47Z
---

Build and deploy a static site for `unharness.dev` on GitHub Pages (GitHub Actions workflow + custom domain setup) that pairs a lightweight landing page with a live, interactive demo of the Unharness client.

The demo runs the real `apps/web` client in the browser against an in-browser simulated USP backend (no live server required), letting visitors try streaming replies, tool activity lines, content-bound approvals and questions in the Needs You dock, sandboxed artifacts, drafts, and session switching using synthetic placeholder data.

The landing page introduces Unharness and USP, leads directly into the interactive demo, and uses an extensible showcase layout with room to feature additional tools and adapters as we build them (e.g., coding-agent bridge, native clients, future companion tools). Keep all fonts and assets bundled locally with zero third-party CDNs or telemetry.

## Acceptance criteria

- [ ] Static site builds cleanly in the workspace and deploys to GitHub Pages for unharness.dev via a GitHub Actions workflow (with custom-domain setup documented)
- [ ] Interactive client demo runs the real apps/web UI in-browser against a simulated USP backend with no external server, exercising streaming turns, activity lines, content-bound approvals/questions, artifacts, and session switching
- [ ] Landing page introduces Unharness and USP, links prominently to the live demo, and has an extensible structure for showcasing additional tools added to the ecosystem
- [ ] All fonts and assets are bundled locally with zero third-party CDNs or telemetry, and all demo fixtures use synthetic public-safe placeholders

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
