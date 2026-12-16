---
id: UNH-37
title: Upgrade accessibility, modal focus management, keyboard navigation, and shortcut copy
status: todo
priority: medium
labels: [pwa, a11y, ux]
milestone: m5-expansion
created: 2026-12-16T02:28:14Z
updated: 2026-12-16T02:28:14Z
---

Close accessibility and keyboard-ergonomics gaps across overlays, thread actions, and high-risk approvals while fixing the stale Opt+Enter shortcut label in SettingsView. Ensure every interactive control meets the 44pt touch-target standard, trap and restore focus cleanly in modal overlays, provide a motor-accessible two-step deliberate confirm alternative for high-risk approvals, and add direct keyboard navigation to the Needs You dock and composer.

## Acceptance criteria

- [ ] SettingsView desktop shortcuts list accurately labels Opt+Enter as Queue follow-up (matching Composer.tsx and docs/design.md), and MessageActions controls meet the 44pt (touch-target) minimum size
- [ ] Modal overlays (SettingsView, ArtifactViewer lightbox/sheet, and Unpair confirm dialog) trap Tab focus while open and restore focus to the triggering element on Esc or close
- [ ] High-risk approval cards offer a motor-accessible two-step deliberate confirm (Arm -> Confirm) alternative when prefers-reduced-motion is active or via keyboard/switch access, preserving full payload review and anti-accidental-tap protection
- [ ] Keyboard users have a direct shortcut to focus the Needs You dock (for Up/Down traversal) and a visually hidden Skip to composer landmark link, verified by unit/E2E tests and documented in docs/design.md

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
