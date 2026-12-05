#!/usr/bin/env bash
# Install the built desktop artifacts on a clean machine and prove they run.
#
#   verify-desktop-install.sh [<dist-bin dir>]      # default: _editor/desktop-app/dist-bin
#
# The tier above verify-desktop-bundle.sh: that one reads the archives, this one actually installs them, starts
# the app on a virtual display and fires a real `intentic://` link at it through xdg-open. See
# _tools/desktop-smoke/smoke.sh for what each run asserts and why.
#
# It needs a Docker daemon and nothing else — no display, no privileges, no secrets. Every artifact present is
# checked; the Windows installer is not among them, because running it needs Windows (the NSIS package's
# contents are covered by verify-desktop-bundle.sh, and its install by @intentic/desktop-smoke-windows on the
# Windows runner).
set -euo pipefail
. "$(dirname "$0")/../lib/repo-root.sh"
. "$(dirname "$0")/../lib/buildkit-retry.sh"
. "$(dirname "$0")/../lib/desktop-artifacts.sh"

ROOT="$(repo_root)"
CONTEXT="$ROOT/_tools/desktop-smoke"
IMAGE="${DESKTOP_SMOKE_IMAGE:-intentic-desktop-smoke:local}"

if [ ! -d "${1:-$ROOT/_editor/desktop-app/dist-bin}" ]; then
    echo "error: no artifact directory at ${1:-$ROOT/_editor/desktop-app/dist-bin} — build first (build-desktop.sh or stage-local-downloads.sh)" >&2
    exit 1
fi
DIST="$(cd "${1:-$ROOT/_editor/desktop-app/dist-bin}" && pwd)"

failures=0
checked=0

# Container names are global to the DAEMON, and every job on the runner host shares one. A name fixed at the
# kind is therefore a name two concurrent jobs both claim, and the second one's `docker rm -f` force-removes the
# first one's RUNNING container — a spurious failure, and inside release-prepare.sh a spurious aborted release.
#
# The suffix is read from /dev/urandom rather than being $$: each job runs in its own container, so PIDs come
# from separate namespaces and two jobs are perfectly capable of both being PID 42 — a suffix that looks unique
# and collides exactly when it matters.
#
# A unique name has no next run reusing it to sweep up after a cancelled one, which is what the trap is for.
containers=()
RUN_TAG="$(od -An -N6 -tx1 /dev/urandom | tr -d ' \n')"
WORK="$(mktemp -d)"
cleanup() {
    for c in "${containers[@]}"; do docker rm -f "$c" >/dev/null 2>&1 || true; done
    rm -rf "$WORK"
}
trap cleanup EXIT

build_smoke_image() {
    echo "==> building the smoke image"
    rm -f "$WORK/image-id"
    buildkit_retry docker build -q --iidfile "$WORK/image-id" -t "$IMAGE" "$CONTEXT" >/dev/null
    image_id="$(cat "$WORK/image-id")"
}

# Use the ID from our build because another smoke job can reuse the tag. A disk-pressure prune can still remove
# the image from the shared daemon between tests, so rebuild once if create reports the local image missing.
create_smoke_container() {
    local container="$1" kind="$2" output status
    shift 2
    if output=$(docker create --pull=never --name "$container" --shm-size=1g "$@" "$image_id" "$kind" 2>&1); then
        return 0
    else
        status=$?
    fi
    if [[ "$output" != *"No such image:"* ]]; then
        printf '%s\n' "$output" >&2
        return "$status"
    fi
    printf '==> smoke image disappeared from the daemon: %s\n' "$output" >&2
    build_smoke_image
    docker create --pull=never --name "$container" --shm-size=1g "$@" "$image_id" "$kind" >/dev/null
}

build_smoke_image

smoke() {
    local kind="$1" container="intentic-desktop-smoke-${1}-${RUN_TAG}"
    containers+=("$container")
    echo
    echo "==> running the ${kind} smoke"
    # create + cp + start rather than `run -v "$DIST":/artifacts`: a bind mount is resolved on the DAEMON's
    # filesystem, and in CI the daemon is a separate dind service container that has never seen this job's
    # checkout — the mount would silently be an empty directory. Copying puts the artifacts across the socket,
    # which works against a local and a remote daemon alike.
    #
    # --shm-size: WebKit's web process maps shared memory for its renderer and the 64 MB default is not enough
    # for a real page. Unprivileged otherwise — the sandbox/DMA-BUF accommodations WebKitGTK needs in a
    # container are environment variables inside smoke.sh, not a loosened security profile.
    create_smoke_container "$container" "$kind"
    docker cp "$DIST/." "$container:/artifacts"
    # The naming rules travel WITH the artifacts, rather than being restated inside the image: smoke.sh has to
    # find a file whose version it does not know, and the image's build context is its own directory, so it
    # cannot reach _tools/scripts at build time. Copied here instead, where both are already in hand.
    docker cp "$ROOT/_tools/scripts/lib/desktop-artifacts.sh" "$container:/usr/local/lib/desktop-artifacts.sh"
    checked=$((checked + 1))
    if ! docker start -a "$container"; then
        failures=$((failures + 1))
    fi
}

# What the installed app does when intentic is down (_tools/desktop-smoke/outage.sh): the same image, reached by its
# own entrypoint, on the deb only, since the fallback is the app's and the same in both kinds, and their installs are
# what the runs above prove. Opt-in with DESKTOP_SMOKE_OUTAGE=1 (2026-10-26): nightly.yml turns it on, and it stays out of
# ci.yml's and release.yml's runs until it has passed there, since it had never run against a real build when it landed.
outage_failed=0
outage() {
    local container="intentic-desktop-smoke-outage-${RUN_TAG}"
    containers+=("$container")
    echo
    echo "==> running the outage smoke"
    create_smoke_container "$container" deb --entrypoint /usr/local/bin/outage.sh
    docker cp "$DIST/." "$container:/artifacts"
    docker cp "$ROOT/_tools/scripts/lib/desktop-artifacts.sh" "$container:/usr/local/lib/desktop-artifacts.sh"
    if ! docker start -a "$container"; then
        outage_failed=1
    fi
}

# By kind, not by name — the whole directory is copied into the container either way, and smoke.sh finds the
# one it was asked for the same way. What is decided here is only whether there is anything to run.
if [ -n "$(desktop_artifact "$DIST" deb)" ]; then smoke deb; fi
if [ -n "$(desktop_artifact "$DIST" appimage)" ]; then smoke appimage; fi
if [ -n "$(desktop_artifact "$DIST" deb)" ] && [ "${DESKTOP_SMOKE_OUTAGE:-0}" = "1" ]; then outage; fi

if [ "$checked" -eq 0 ]; then
    echo "error: no installable artifacts in $DIST (expected $(desktop_artifact_glob deb) and/or $(desktop_artifact_glob appimage))" >&2
    exit 1
fi

echo
if [ "$failures" -gt 0 ]; then
    echo "==> $failures of $checked artifact(s) failed to install and run" >&2
    exit 1
fi
if [ "$outage_failed" -ne 0 ]; then
    echo "==> the installed app did not fall back when intentic was down (the outage smoke above)" >&2
    exit 1
fi
echo "==> $checked artifact(s) install and run"
