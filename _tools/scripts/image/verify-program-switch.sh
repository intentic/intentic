#!/usr/bin/env bash
# Nightly drill of a release that leaves the container running (_hosts/ic/src/sandbox/switching.blood): on a clean dind
# host, `ic` puts a second release's program beside the running one and netd switches to it. Asserts that what the owner
# has running goes on, that a restarted and a recreated container run the program that was switched to, and that a
# program which does not start, or crashes once up, is gone back from; and that a release with another system part makes a
# new container. The releases are the published image under other labels, with `switch-in-place` on.
set -euo pipefail
. "$(dirname "$0")/../lib/repo-root.sh"
. "$(dirname "$0")/../lib/dind-host.sh"
. "$(dirname "$0")/../lib/registry-retry.sh"
ROOT="$(repo_root)"

# A local image is loaded into the host as it is; any other is pulled there.
IMAGE="${UPDATE_IMAGE:-ghcr.io/intentic/sandbox:latest}"
# The channel's tag, moved from release to release as a published one is.
CHANNEL="intentic-sandbox:switch-drill"
SLUG="switch-drill"
CONTAINER="intentic-sandbox-$SLUG"
PROGRAMS="/opt/intentic/programs"
HOST_CONTAINER="intentic-switch-drill"
trap 'docker rm -fv "$HOST_CONTAINER" >/dev/null 2>&1 || true' EXIT

start_dind_host "$HOST_CONTAINER"
echo "==> building ic from this checkout"
bash "$ROOT/_tools/scripts/build/build-ic.sh" linux-x64
docker cp "$ROOT/_hosts/ic/dist-bin/ic-linux-amd64" "$HOST_CONTAINER:/root/ic"
in_host chmod +x /root/ic

if docker image inspect "$IMAGE" >/dev/null 2>&1; then
    docker save "$IMAGE" | docker exec -i "$HOST_CONTAINER" docker load -q
else
    registry_retry in_host docker pull -q "$IMAGE"
fi
label() { in_host docker image inspect -f "{{index .Config.Labels \"$1\"}}" "$2"; }
program="$(label dev.intentic.program "$IMAGE")"
[ -n "$program" ] || { echo "error: $IMAGE does not say what its two parts are (release-parts.mjs)" >&2; exit 1; }

# release <name> <the program part's fields that change> <a line put before the daemon's module, or `-`> [another change]
release() {
    local created work
    created="$(in_host docker create "$IMAGE")"
    work="$(in_host mktemp -d)"
    in_host docker cp "$created:/opt/sandbox/dist/main.js" "$work/main.js"
    if [ "$3" != - ]; then in_host sh -c "{ echo '$3'; cat $work/main.js; } > $work/next && mv $work/next $work/main.js"; fi
    in_host sh -c "echo $1 > $work/drill-release"
    in_host docker cp "$work/main.js" "$created:/opt/sandbox/dist/main.js"
    in_host docker cp "$work/drill-release" "$created:/opt/sandbox/dist/drill-release"
    local parts hash
    hash="$(printf '%s' "$1" | sha256sum | cut -d ' ' -f 1)"
    parts="$(printf '%s' "$program" | jq -c --arg program "$hash" ". + {program: \$program} + $2")"
    in_host docker commit --change "LABEL dev.intentic.program='$parts'" --change "ENV INTENTIC_REBUILT_PARTS=switch-in-place" \
        ${4:+--change "$4"} "$created" "drill:$1" >/dev/null
    in_host docker rm -v "$created" >/dev/null
}
echo "==> deriving the releases"
system="$(printf '%s' "$program" | jq .system)"
release one '{}' -
release two '{}' -
release dead '{}' 'throw new Error("this release does not start");'
release crashing '{}' 'process.env.INTENTIC_FAULT = "crash-after-ready";'
release system "{system: $((system + 1)), needs: $((system + 1))}" - \
    'LABEL dev.intentic.tools=drill:tools@sha256:0000000000000000000000000000000000000000000000000000000000000000'

failures=0
check() { # <label> <command...>
    local label="$1"
    shift
    if "$@" >/dev/null 2>&1; then echo "  ✓ $label"; else
        echo "  ✗ $label" >&2
        failures=$((failures + 1))
    fi
}
inside() { in_host docker exec "$CONTAINER" sh -c "$1"; }
ready_soon() {
    local deadline=$((SECONDS + ${1:-180}))
    until inside 'curl -fsS --max-time 5 localhost:8787/health' 2>/dev/null | grep -q '"ready":true'; do
        [ "$SECONDS" -lt "$deadline" ] || return 1
        sleep 2
    done
}
update() { # <release> [ic's arguments...]
    in_host docker tag "drill:$1" "$CHANNEL"
    shift
    in_host env SANDBOX_IMAGE="$CHANNEL" /root/ic sandbox update "$SLUG" "$@"
}
container_id() { in_host docker inspect -f '{{.Id}}' "$CONTAINER"; }
# The release whose program runs, by where the daemon's module lies.
runs() { inside "main=\$(pgrep -af 'dist/main.js' | grep -v intentic-netd | grep -o '[^ ]*/dist/main.js' | head -1); cat \"\$(dirname \"\$main\")/drill-release\""; }
runs_soon() { local _; for _ in $(seq 1 90); do [ "$(runs 2>/dev/null)" = "$1" ] && return 0; sleep 2; done; return 1; }
switch_state() { inside "jq -r .state $PROGRAMS/switch.json"; }

echo "==> connecting a sandbox on the first release"
in_host docker tag drill:one "$CHANNEL"
in_host env CONNECT_TOKEN=switch-drill-token SANDBOX_GRANT=dummy INGRESS_URL=https://ingress.e2e.test SANDBOX_HOSTNAME="$SLUG.e2e.test" \
    SANDBOX_IMAGE="$CHANNEL" PLATFORM_URL=https://platform.e2e.test WEB_ORIGIN=http://localhost:47145 INTENTIC_NO_PROMPT=1 \
    /root/ic sandbox connect -y
ready_soon
# What the owner has running: a terminal's own server, which only the container's end would end.
inside 'printf %s "require(\"http\").createServer((q, a) => a.end(String(process.pid))).listen(4173)" > /work/server.cjs
    tmux new-session -d -s owners "node /work/server.cjs"'
server() { inside 'curl -fsS --max-time 5 localhost:4173'; }
sleep 3
served="$(server)"
first="$(container_id)"
goes_on() { [ -n "$served" ] && [ "$(server)" = "$served" ] && [ "$(container_id)" = "$first" ]; }

echo "==> a release that changes only the program"
update two || failures=$((failures + 1))
check "the second release's program runs" runs_soon two
check "the owner's server and the container are the same ones" goes_on

echo "==> a release that does not start"
if update dead; then
    echo "  ✗ ic said that it took" >&2
    failures=$((failures + 1))
fi
check "the program before it runs again" runs_soon two
check "the owner's server and the container are the same ones" goes_on

echo "==> a release that crashes once it is up"
update crashing || failures=$((failures + 1))
back_soon() { local _; for _ in $(seq 1 120); do [ "$(switch_state)" = back ] && return 0; sleep 2; done; return 1; }
check "netd goes back from it by itself" back_soon
check "the program before it runs again" runs_soon two
check "the owner's server and the container are the same ones" goes_on
in_host /root/ic sandbox watch "$SLUG" || true
check "the sandbox is told that it was rolled back" sh -c "[ \"\$(docker exec $HOST_CONTAINER docker exec $CONTAINER jq -r .result /history/update-outcome.json)\" = rolled-back ]"

echo "==> the container is restarted, then made anew"
in_host docker restart -t 20 "$CONTAINER" >/dev/null
ready_soon
check "the restarted container runs the program that was switched to" runs_soon two
# A reshape makes the container from the tag it was run from, as it always has, so the release that failed is withdrawn first.
in_host docker tag drill:two "$CHANNEL"
in_host /root/ic sandbox reshape "$SLUG" --privileged on
check "the recreated container runs it too" runs_soon two

echo "==> a release that needs another system part"
second="$(container_id)"
update system || failures=$((failures + 1))
check "it runs" runs_soon system
check "in a new container" test "$(container_id)" != "$second"

echo
if [ "$failures" -gt 0 ]; then
    echo "==> a release that leaves the container running DID NOT hold ($failures failed assertion(s))" >&2
    exit 1
fi
echo "==> the program was switched, gone back from and kept through a restart and a new container, and nothing the owner ran was ended"
