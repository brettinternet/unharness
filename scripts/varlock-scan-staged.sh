#!/usr/bin/env bash
set -euo pipefail

args=(-p .env.schema)
if [[ -f .env.local ]]; then
  args+=(-p .env.local)
fi
if [[ -f .env.worktree.local ]]; then
  args+=(-p .env.worktree.local)
fi

exec mise exec varlock -- varlock scan "${args[@]}" --staged
