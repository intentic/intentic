#!/usr/bin/env bash
# Nightly update drill: on a clean dind host, verify /work and /history sentinels survive update and explicit rollback.
# Inject boot failure and post-ready crashes to assert parked-container restore and probation rollback, including recorded outcomes.
# Use distinct image IDs even when stable/latest coincide; the target's daemon bytes stay unchanged except for explicit fault settings.
# Every one of them asks for a new container: a release that leaves the container running has a drill of its own (verify-program-switch.sh).
# Direct-token setup is hermetic; connect.sh comes from the site tree and IC_BIN from this checkout. Installer bytes have a separate drill.
set -euo pipefail
. "$(dirname "$0")/../lib/repo-root.sh"
. "$(dirname "$0")/../lib/dind-host.sh"
# The two pulls below are this drill's only conversation with ghcr.io; registry-retry.sh decides which
# failures are the wire's rather than a verdict, and only those are asked again.
. "$(dirname "$0")/../lib/registry-retry.sh"
ROOT="$(repo_root)"

START_IMAGE="${START_IMAGE:-ghcr.io/intentic/sandbox:stable}"
UPDATE_IMAGE="${UPDATE_IMAGE:-ghcr.io/intentic/sandbox:latest}"
# The images step 0 derives inside the host. The first two are the published ones, told to be swapped for as a whole; the other two
# are the shape of a genuinely bad release, made from the daemon :latest ships so it is that daemon's hook they turn
# on: one dies at boot before it converges the stored files, one comes up, passes the health check, and exits 20
# seconds later, every time.
OWNERS_IMAGE="intentic-sandbox:update-drill-from"
DRILL_IMAGE="intentic-sandbox:update-drill"
CRASH_AT_BOOT_IMAGE="intentic-sandbox:update-drill-crash-at-boot"
CRASH_AFTER_READY_IMAGE="intentic-sandbox:update-drill-crash-after-ready"
# Step 6's probation, cut from a day, and how long a new version may go unready or unreachable before `ic sandbox
# watch` gives up on it (ic reads both; production never sets them). The probation has to outlast the first crash
# (20s after ready) and the grace after it by a wide margin, or the watch would call the probation over and KEEP the
# crashing build: the drill would be judging a race rather than the rollback.
PROBATION_ENV=(IC_PROBATION_SECONDS=240 IC_WATCH_GRACE_SECONDS=20)
# How long step 6 keeps asking `ic sandbox watch` for its verdict: a hang bound, far above the minute it takes, and
# past the end of the probation above in case the verdict is only given there.
WATCH_BOUND_SECONDS=420
HOSTNAME_UNDER_TEST="drill.e2e.test"
SLUG="${HOSTNAME_UNDER_TEST%%.*}"
CONTAINER="intentic-sandbox-${SLUG}"
SENTINEL="update-drill-sentinel"

WORK="$(mktemp -d)"
HOST_CONTAINER="intentic-update-drill"
cleanup() {
    # The derived images live only inside the host, and go with it; removed by name first all the same, so a host
    # whose storage outlives it keeps nothing of this run's. `docker exec`, not in_host: this also runs when the
    # host never started. Bounded, because it asks the host's own daemon, and one wedged mid-drill must not keep
    # the host below from being removed.
    timeout 60 docker exec "$HOST_CONTAINER" docker rmi -f "$CRASH_AT_BOOT_IMAGE" "$CRASH_AFTER_READY_IMAGE" "$DRILL_IMAGE" "$OWNERS_IMAGE" >/dev/null 2>&1 || true
    # -v takes the host's anonymous /var/lib/docker volume with it (lib/dind-host.sh).
    docker rm -fv "$HOST_CONTAINER" >/dev/null 2>&1 || true
    rm -rf "$WORK"
}
trap cleanup EXIT

# a clean Docker host (lib/dind-host.sh, shared with verify-desktop-setup.sh)
start_dind_host "$HOST_CONTAINER"

echo "==> building ic from this checkout"
bash "$ROOT/_tools/scripts/build/build-ic.sh" linux-x64
docker cp "$ROOT/_hosts/ic/dist-bin/ic-linux-amd64" "$HOST_CONTAINER:/root/ic"
in_host chmod +x /root/ic
docker cp "$ROOT/_site/site/public/scripts/connect.sh" "$HOST_CONTAINER:/root/connect.sh"

# Use docker commit because this dind host has no buildx; preserve the target's entrypoint and CMD in every derivative.
# Do not pass a command to docker create: even `true` would be committed as CMD and prevent the daemon from starting.
derive_image() { # <from> <tag> <instruction>
    local created
    created="$(in_host docker create "$1")"
    in_host docker commit --change "$3" "$created" "$2" >/dev/null
    in_host docker rm -v "$created" >/dev/null
}
echo "==> resolving $START_IMAGE and $UPDATE_IMAGE"
for image in "$START_IMAGE" "$UPDATE_IMAGE"; do
    # An image built here is loaded into the host as it is. A published one is pulled there: the copy here may be an older release's.
    if [ "${image#*/}" = "$image" ] && docker image inspect "$image" >/dev/null 2>&1; then
        docker save "$image" | docker exec -i "$HOST_CONTAINER" docker load -q
        continue
    fi
    # registry_retry, not image_pull: the dind host is created fresh above, so its image store cannot be
    # holding the half-unpacked layer that helper exists to drop.
    if ! registry_retry in_host docker pull -q "$image"; then
        echo "error: could not pull $image — the drill has no pair of images to move between, and nothing below" >&2
        echo "       would be a statement about the update engine. The registry kept refusing or dropping the" >&2
        echo "       pull, so this is the registry or this host's login." >&2
        exit 1
    fi
done
image_id_of() { in_host docker image inspect -f '{{.Id}}' "$1"; }
# One image each even where stable is latest, so the drill always exercises a real move rather than a correct no-op.
SWAPPED='ENV INTENTIC_REBUILT_PARTS=-switch-in-place'
derive_image "$START_IMAGE" "$OWNERS_IMAGE" "$SWAPPED"
derive_image "$UPDATE_IMAGE" "$DRILL_IMAGE" "$SWAPPED"
START_IMAGE="$OWNERS_IMAGE"
UPDATE_IMAGE="$DRILL_IMAGE"

# THE BUILDS THAT FAIL ON PURPOSE. A bad release has to get as far as the cutover for the restore and the probation
# to be exercised at all. Step 5 used to update onto alpine, which cannot even print a run command, so ic refused it
# before anything was parked and the restore it claimed to prove never ran. These are the target itself with the
# daemon's fault hook on, so the swap parks the old container, starts the new one, and meets a failure a real
# release could have. A daemon from before the hook ignores it, which steps 5 and 6 then report as a failed drill.
echo "==> deriving the builds that fail on purpose from $UPDATE_IMAGE"
derive_image "$UPDATE_IMAGE" "$CRASH_AT_BOOT_IMAGE" 'ENV INTENTIC_FAULT=crash-at-boot'
derive_image "$UPDATE_IMAGE" "$CRASH_AFTER_READY_IMAGE" 'ENV INTENTIC_FAULT=crash-after-ready'

# 1. a user's sandbox: the published stable image
echo "==> connecting a sandbox on $START_IMAGE"
in_host env \
    CONNECT_TOKEN="update-drill-token" \
    SANDBOX_GRANT="dummy-reachability-grant" \
    INGRESS_URL="https://ingress.e2e.test" \
    SANDBOX_HOSTNAME="$HOSTNAME_UNDER_TEST" \
    SANDBOX_IMAGE="$START_IMAGE" \
    PLATFORM_URL="https://platform.e2e.test" \
    WEB_ORIGIN="http://localhost:47145" \
    IC_BIN=/root/ic \
    sh /root/connect.sh -y

failures=0
check() { # <label> <command...>
    local label="$1"
    shift
    if "$@" >/dev/null 2>&1; then
        echo "  ✓ $label"
    else
        echo "  ✗ $label" >&2
        failures=$((failures + 1))
    fi
}
# `check` runs a predicate; `step` runs the thing the predicates are ABOUT. Counted rather than fatal, because
# under `set -e` a bare `ic` call that exits non-zero takes every assertion after it down too — and the ones
# after it are the point. A rollback with nothing to roll back to once cost this tier steps 4 AND 5, so the run
# reported a single unexplained exit where it had three assertions' worth of evidence to hand over.
step() { # <label> <command...>
    local label="$1"
    shift
    "$@" || {
        echo "  ✗ $label" >&2
        failures=$((failures + 1))
    }
}
healthy() { in_host docker exec "$CONTAINER" curl -fsS --max-time 10 localhost:8787/health; }
# A container ic has just put back boots before it answers: the restore renames the parked container and starts it,
# and ic returns without waiting on it. `healthy` alone would race that boot. A deadline rather than a count, since
# one probe may itself take ten seconds.
healthy_soon() {
    local deadline=$((SECONDS + 180))
    until healthy >/dev/null 2>&1; do
        [ "$SECONDS" -lt "$deadline" ] || return 1
        sleep 3
    done
}
sentinels_intact() {
    [ "$(in_host docker exec "$CONTAINER" cat "/work/$SENTINEL" 2>/dev/null)" = "drill" ] &&
        [ "$(in_host docker exec "$CONTAINER" cat "/history/$SENTINEL" 2>/dev/null)" = "drill" ]
}
image_of() { in_host docker inspect -f '{{.Image}}' "$CONTAINER"; }
# What ic last told the sandbox it did about its version (/history/update-outcome.json, on the volume every version
# of it shares): the `result`, or nothing while no running container can be asked. Never fails, so an assignment
# under `set -e` can read it mid-swap. ic writes the file compact; the pattern allows spaces all the same.
OUTCOME="/history/update-outcome.json"
outcome_result() {
    in_host docker exec "$CONTAINER" cat "$OUTCOME" 2>/dev/null | sed -n 's/.*"result" *: *"\([^"]*\)".*/\1/p' || true
}

# 2. the user's data
in_host docker exec "$CONTAINER" sh -c "printf drill > /work/$SENTINEL && printf drill > /history/$SENTINEL"
before="$(image_of)"

# 3. update
echo "==> ic sandbox update → $UPDATE_IMAGE"
step "ic sandbox update refused to run at all" in_host env SANDBOX_IMAGE="$UPDATE_IMAGE" /root/ic sandbox update "$SLUG"
check "the daemon answers /health on the new image" healthy
check "the sentinels survived the update (/work and /history)" sentinels_intact
updated="$(image_of)"
check "the container actually moved to a different image" test "$before" != "$updated"

# 4. rollback
echo "==> ic sandbox rollback"
step "ic sandbox rollback refused to run at all" in_host /root/ic sandbox rollback "$SLUG"
check "the daemon answers /health after rollback" healthy
check "the sentinels survived the rollback" sentinels_intact
check "rollback returned to the pre-update image" test "$(image_of)" = "$before"

# 5. an update that fails must leave the sandbox it found
echo "==> ic sandbox update → a build whose daemon dies at boot (must fail AND restore)"
if in_host env SANDBOX_IMAGE="$CRASH_AT_BOOT_IMAGE" /root/ic sandbox update "$SLUG"; then
    echo "  ✗ ic reported success moving onto a build whose daemon never comes up" >&2
    failures=$((failures + 1))
else
    echo "  ✓ ic gave the failed update up"
fi
check "the previous sandbox is back and answers /health" healthy_soon
check "its sentinels are intact" sentinels_intact
check "it runs the image it ran before the failed update" test "$(image_of)" = "$before"
# The proof the cutover happened at all: only the restore of a parked container says `restored`. A refusal before
# anything was parked (what this step used to exercise) leaves the file as step 4 wrote it.
check "update-outcome.json says the swap was undone (restored)" test "$(outcome_result)" = restored

# 6. a version that passes the health check and then keeps crashing must be rolled back by the probation
echo "==> ic sandbox update → a build that crashes 20s after it is ready (probation cut to minutes)"
step "ic sandbox update refused a build that passes its health check" \
    in_host env "${PROBATION_ENV[@]}" SANDBOX_IMAGE="$CRASH_AFTER_READY_IMAGE" /root/ic sandbox update "$SLUG"
check "the build was taken: it passed the first health check, and only the probation can catch it" \
    test "$(image_of)" = "$(image_id_of "$CRASH_AFTER_READY_IMAGE")"
echo "==> ic sandbox watch, until it acts (at most ${WATCH_BOUND_SECONDS}s)"
# What the machine agent does every minute, done every few seconds. Watch's own exit status is not read: acting and
# finding nothing to do are both ordinary answers, and what it did is what the sandbox is told, which is the verdict.
watch_deadline=$((SECONDS + WATCH_BOUND_SECONDS))
verdict=""
while [ "$SECONDS" -lt "$watch_deadline" ]; do
    in_host env "${PROBATION_ENV[@]}" /root/ic sandbox watch "$SLUG" 2>&1 | sed 's/^/    watch: /' || true
    verdict="$(outcome_result)"
    # `updated` is step 6's own swap, and nothing is a container mid-crash; anything else is the watch's verdict.
    case "$verdict" in rolled-back | kept | restored) break ;; esac
    sleep 5
done
echo "    $OUTCOME: $(in_host docker exec "$CONTAINER" cat "$OUTCOME" 2>/dev/null || echo "(unreadable)")"
check "ic sandbox watch rolled the crashing build back by itself (update-outcome.json: rolled-back)" \
    test "$verdict" = rolled-back
check "the previous sandbox is back and answers /health" healthy_soon
check "its sentinels are intact" sentinels_intact
check "it runs the image it ran before the bad update" test "$(image_of)" = "$before"

echo
if [ "$failures" -gt 0 ]; then
    echo "==> the update promises DID NOT hold ($failures failed assertion(s))" >&2
    exit 1
fi
echo "==> update, rollback, a failed update and a bad version on probation all kept the user's files and a working sandbox"
