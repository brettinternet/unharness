---
id: UNH-1
title: Scaffold Bun workspace and TypeScript toolchain
status: done
priority: high
labels: [setup]
milestone: m1-protocol
created: 2026-12-14T21:35:35Z
updated: 2026-12-14T23:34:40Z
---

Initialize the Bun monorepo workspace (`packages/protocol`, `packages/reference-server`, `apps/web`), shared strict `tsconfig.json`, Biome includes, `hum.yaml` dev process supervision, and `task typecheck`/`task test` targets so all packages build and verify in `task ci`.

## Acceptance criteria

- [x] Root `package.json` configures Bun workspaces for `packages/*` and `apps/*` with shared strict TypeScript config
  Evidence: package.json defines workspaces [packages/*, apps/*] with shared strict tsconfig.json extended by @unharness/protocol, @unharness/reference-server, and @unharness/web; verified by task setup:deps (bun install --frozen-lockfile, 0 changes) and task typecheck (exit 0)
- [x] `task typecheck`, `task test`, and `task ci` pass cleanly across all workspace packages
  Evidence: mise exec -- task typecheck, task test, and task ci all exited 0 across scripts and all 3 workspace packages (@unharness/protocol, @unharness/reference-server, @unharness/web)
- [x] `hum.yaml` supervises `packages/reference-server` and `apps/web` using checkout-scoped `APP_PORT` and `API_PORT` from Varlock
  Evidence: mise exec hum -- hum up --detach --timeout 30s started reference-server and web to ready via task setup:env:run; curl -fsS http://127.0.0.1:26797/health and http://127.0.0.1:26796/health returned 200 OK with protocol usp/0; hum down stopped both cleanly

## Definition of done

- [x] task ci passes on the final commit
  Evidence: mise exec -- task ci passes cleanly (betterleaks, biome, shellcheck, prettier, typecheck, bl check, bun test scripts + workspaces)
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 3 acceptance criteria checked with concrete verification commands and results
- [x] No test was deleted, skipped, or weakened
  Evidence: All 4 existing tests in scripts/worktree.test.ts pass unchanged (4 pass, 0 fail, 31 expect calls)
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: README.md updated with workspace scaffold status, task typecheck, and workspace test scope
