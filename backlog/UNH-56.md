---
id: UNH-56
title: Remove orphaned verification scripts, fix example typecheck, and deduplicate shared helpers
status: todo
priority: high
labels: [housekeeping, protocol, dx]
created: 2026-12-16T21:03:47Z
updated: 2026-12-16T21:03:47Z
---

Close small maintenance drifts accumulated across early milestones before they compound:

### Scope
1. **Remove orphaned files:** Delete macOS-only raw CDP verification scripts `apps/web/scripts/verify-thread-browser.ts` (1,041 lines) and `apps/web/scripts/verify-composer-browser.ts` (680 lines), which hardcode `/Applications/Google Chrome.app` and have been fully superseded by cross-platform Playwright suites in `e2e/`. Remove unused scaffold file `apps/web/src/index.ts`.
2. **Fix and gate `examples/minimal-usp-server/server.ts`:** Fix the strict TypeScript error at line 331 (`parsed.data.text` is `string | undefined` for attachment-only messages, which also throws at runtime in `runAgentTurn`), include `examples/` in `task typecheck`, and add a lightweight test confirming the minimal example boots and serves `/usp/v1/info` after pairing.
3. **Deduplicate shared utilities & lint hygiene:**
   - Consolidate duplicate `formatByteSize` implementations in `apps/web/src/lib/artifacts.ts` and `apps/web/src/lib/attachments.ts`.
   - Export `generateUuidV7` once from `@unharness/protocol` and remove the duplicate implementations in `apps/web/src/lib/uuidv7.ts` and `packages/protocol/src/conformance/runner.ts`.
   - Remove the stray ESLint comment (`// eslint-disable-next-line react-hooks/exhaustive-deps`) in `apps/web/src/components/ActivityLine.tsx:605`.

## Acceptance criteria

- [ ] Orphaned apps/web/scripts/verify-thread-browser.ts, apps/web/scripts/verify-composer-browser.ts, and unused apps/web/src/index.ts are removed with zero broken references
- [ ] examples/minimal-usp-server/server.ts handles optional text cleanly, is typechecked by task typecheck, and is verified by an automated boot/pair smoke test
- [ ] formatByteSize and generateUuidV7 each have a single canonical implementation and the stray eslint-disable comment in ActivityLine.tsx is removed

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
