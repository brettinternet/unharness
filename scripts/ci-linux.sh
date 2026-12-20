#!/usr/bin/env bash
set -euo pipefail

if ! command -v docker >/dev/null 2>&1; then
  echo "error: docker CLI not found. Install Docker/Colima to run Linux CI locally." >&2
  exit 1
fi

if ! docker info >/dev/null 2>&1; then
  echo "error: cannot connect to a Docker daemon. Start Colima (\`colima start\`) or another Docker runtime first." >&2
  exit 1
fi

REPO_ROOT="$(git rev-parse --show-toplevel)"
GIT_DIR="$(cd "$(git rev-parse --git-dir)" && pwd)"
GIT_COMMON_DIR="$(cd "$(git rev-parse --git-common-dir)" && pwd)"
IMAGE_TAG="${UNHARNESS_CI_LINUX_IMAGE:-unharness-ci-linux:local}"

cd "$REPO_ROOT"

# Stream only the minimal build inputs so node_modules, .git, and local env files
# are never sent to the Docker daemon. Strip macOS extended attributes on Darwin
# so Linux Docker daemons do not fail on com.apple.provenance xattrs.
TAR_ARGS=()
if [ "$(uname -s)" = "Darwin" ]; then
  TAR_ARGS+=(--no-xattrs --no-mac-metadata)
fi

COPYFILE_DISABLE=1 tar "${TAR_ARGS[@]}" -cf - \
  scripts/ci-linux.Dockerfile \
  mise.toml \
  package.json \
  bun.lock \
  apps/*/package.json \
  packages/*/package.json \
  | docker build -t "$IMAGE_TAG" -f scripts/ci-linux.Dockerfile -

CI_CMD="${*:-task ci}"

# Copy the checkout into a native Linux filesystem (/workspace) inside the
# container so Linux readdir order, case sensitivity, and permissions match
# ubuntu-latest and host macOS node_modules are never modified.
docker run --rm --init \
  -v "${REPO_ROOT}:/src:ro" \
  -v "${GIT_COMMON_DIR}:/src-git-common:ro" \
  -v "${GIT_DIR}:/src-git-dir:ro" \
  -e "CI_CMD=${CI_CMD}" \
  "$IMAGE_TAG" \
  bash -euo pipefail -c '
    mkdir -p /workspace /workspace/.git
    for entry in /src/* /src/.[!.]* /src/..?*; do
      [ -e "$entry" ] || continue
      base="${entry##*/}"
      case "$base" in
        .git|.worktrees|node_modules|.env.local|.env.worktree.local) continue ;;
      esac
      cp -a "$entry" /workspace/
    done
    rm -rf /workspace/apps/web/dist /workspace/apps/*/node_modules /workspace/packages/*/node_modules

    for entry in /src-git-common/* /src-git-common/.[!.]* /src-git-common/..?*; do
      [ -e "$entry" ] || continue
      base="${entry##*/}"
      case "$base" in
        worktrees|hooks) continue ;;
      esac
      cp -a "$entry" /workspace/.git/
    done

    if [ -f /src-git-dir/HEAD ]; then
      cp /src-git-dir/HEAD /workspace/.git/HEAD
    fi
    if [ -f /src-git-dir/index ]; then
      cp /src-git-dir/index /workspace/.git/index
    fi

    cd /workspace
    git config --global --add safe.directory /workspace
    mise trust -q
    task setup:deps
    task setup:env:init
    eval "$CI_CMD"
  '
