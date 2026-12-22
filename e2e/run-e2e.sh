#!/usr/bin/env bash
# Host-side driver: build the Ubuntu 24.04 e2e image from this source tree
# and run the whole scenario suite inside one container (the container's
# isolated DSH_HOME keeps the host config untouched).
#
# Usage:  ./e2e/run-e2e.sh          (from anywhere; resolves the repo root)
#
# Requirements: podman or docker with a working daemon.
#
# The base image / node dist default to the DaoCloud / npmmirror mirrors
# because docker.io and nodejs.org are not reachable from this machine's
# podman VM; pass CLEAN_NETWORK=1 on a CI-like network to use the official
# endpoints.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
IMAGE="${IMAGE:-localhost/dsh-cron-e2e:latest}"
ENGINE="$(command -v podman || command -v docker)"

if [ -z "${ENGINE}" ]; then
  printf 'run-e2e: need podman or docker on PATH\n' >&2
  exit 1
fi

# The supported dsh host is an explicit constant, NOT floated across
# dist-tags (policy 2026-12-12: rolling is retired). BUMP RULE: raising
# this version must land in the SAME PR that adapts the source to the new
# host closure.
DSH_VERSION='0.3.0-rc.4'
printf '==> dsh closure: %s\n' "$DSH_VERSION"

# Builds the image for one dsh version. The args array is never empty at
# expansion (bash 3.2 `set -u` safety, same rule as above).
build_image() {
  local args=(--build-arg DSH_VERSION="$1")
  if [ "${CLEAN_NETWORK:-0}" != "1" ]; then
    args+=(--build-arg BASE_IMAGE=docker.m.daocloud.io/library/ubuntu:24.04 \
           --build-arg NODE_DIST_BASE=https://npmmirror.com/mirrors/node)
  fi
  "$ENGINE" build -f "$REPO_ROOT/e2e/Containerfile" -t "$IMAGE" "${args[@]}" "$REPO_ROOT"
}

printf '==> building image %s (context: %s, engine: %s)\n' "$IMAGE" "$REPO_ROOT" "$ENGINE"
build_image "$DSH_VERSION" || { printf 'run-e2e: dsh@%s image build failed\n' "$DSH_VERSION" >&2; exit 1; }

printf '==> running scenario suite (all state stays inside the container)\n'
"$ENGINE" run --rm --name dsh-cron-e2e \
  -v "$REPO_ROOT/e2e:/e2e:ro" \
  "$IMAGE" \
  bash /e2e/scenarios/run-all.sh

printf '==> e2e finished OK\n'
