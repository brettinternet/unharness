---
id: UNH-1
title: Scaffold Bun workspace and TypeScript toolchain
status: todo
priority: high
labels: [setup]
milestone: m1-protocol
created: 2026-12-14T21:35:35Z
updated: 2026-12-14T22:50:07Z
---

Initialize the Bun monorepo workspace (`packages/protocol`, `packages/reference-server`, `apps/web`), shared strict `tsconfig.json`, Biome includes, `hum.yaml` dev process supervision, and `task typecheck`/`task test` targets so all packages build and verify in `task ci`.

## Acceptance criteria

- [ ] Root `package.json` configures Bun workspaces for `packages/*` and `apps/*` with shared strict TypeScript config
- [ ] `task typecheck`, `task test`, and `task ci` pass cleanly across all workspace packages
- [ ] `hum.yaml` supervises `packages/reference-server` and `apps/web` using checkout-scoped `APP_PORT` and `API_PORT` from Varlock

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
