#!/usr/bin/env bash
# Gives the job's later steps a place for what Blood compiles that outlives the checkout: BLOOD_STORES, which
# _tools/blood/blood.sh and build.sh read. images-platform empties the checkout, and 39 of 51 blood-check runs on omen
# started from nothing for it (598 s of median job, 339 s with the store, 2026-12-24..26).
# One folder per runner, since before Blood 0.0.28 two builds against one store end each other, and per version of Blood:
# what 0.0.28 wrote, 0.0.25 refuses to check or test with, and a runner takes branches on both. A release mounts another
# /ci-cache and never reads it. Past 5 GB it starts again; the janitor's rule for `*-target` folders holds all of them.
#   blood-stores.sh [<cache root>]
set -euo pipefail
. "$(dirname "$0")/../../blood/pins.env"
stores="${1:-/ci-cache}/blood-$BLOOD_VERSION-${RUNNER_NAME:?the runner this job is on}-target"
if [ -d "$stores" ] && [ "$(du -sm "$stores" | cut -f1)" -gt "${BLOOD_STORES_CAP_MB:-5120}" ]; then
    echo "$stores is over its cap: starting again"
    rm -rf "$stores"
fi
mkdir -p "$stores"
echo "BLOOD_STORES=$stores" >> "${GITHUB_ENV:?}"
