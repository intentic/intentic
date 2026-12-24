#!/usr/bin/env bash
# Build one of the images CI's own jobs run in (_tools/ci-base, _tools/ci-desktop) and, with PUSH=true, publish it as
# the `latest` every job names:
#   PUSH=true bash _tools/scripts/image/build-ci-image.sh ci-base
#
# On a hosted runner, which has no layers of the last build, so the published image is the cache: its inline metadata
# says which step each layer came from, and a step that did not change is taken from the registry instead of run. A
# bumped tool then costs its own step and what follows it. Needs a `docker login ghcr.io` (both packages are private).
set -euo pipefail
. "$(dirname "$0")/../lib/repo-root.sh"
. "$(dirname "$0")/../lib/registry-retry.sh"
. "$(dirname "$0")/../lib/buildkit-retry.sh"

name="${1:-}"
case "$name" in
    ci-base | ci-desktop) ;;
    *) echo "usage: [PUSH=true] build-ci-image.sh ci-base|ci-desktop" >&2; exit 2 ;;
esac
ref="ghcr.io/intentic/$name:latest"

# Docker's own builder can neither push from a build nor write inline cache, so the build runs on a BuildKit container.
builder=intentic-ci-images
docker buildx inspect "$builder" >/dev/null 2>&1 || docker buildx create --name "$builder" --driver docker-container >/dev/null

# Without a push (a pull request) nothing is kept: the build proves the Dockerfile and that is all it is for.
output=(--output type=cacheonly)
if [ "${PUSH:-false}" = true ]; then
    output=(--push --cache-to type=inline)
fi

# One plain manifest, no attestations: `docker manifest inspect` (checks.yml's `changes`) and every runner's pull read it as is.
# ci-desktop starts FROM ci-base:latest, and a BuildKit container always asks the registry which image that is now.
buildkit_retry registry_retry docker buildx build --builder "$builder" --provenance=false --sbom=false \
    --cache-from "type=registry,ref=$ref" -t "$ref" "${output[@]}" "$(repo_root)/_tools/$name"
