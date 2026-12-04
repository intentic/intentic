#!/usr/bin/env bash
# Put the platform stack (app.intentic.dev, api.intentic.dev) on the images this job pushed, and then prove the roll
# landed: the api and the web each serve, at their PUBLIC addresses, the build baked into the image just pushed. Does
# nothing unless PLATFORM_DEPLOY_STACK names the stack.
#
# WHO ROLLS IT. The stack is a managed environment of the Intentic sandbox's Deployments extension, declared in
# radarsu/infra (`.intentic/stacks.json`, stack `intentic-platform`). Its `registry` trigger pulls every few minutes and
# recreates any service whose tag moved, so no deploy credential sits in CI: this job publishes, then WAITS for that.
# Komodo ran the stack before, and this script called its DeployStack. That call stays for the move, made only while
# KOMODO_API_KEY is set (masked CI secrets KOMODO_URL, KOMODO_API_KEY, KOMODO_API_SECRET). Deleting those secrets is
# the cutover.
set -euo pipefail

if [ -z "${PLATFORM_DEPLOY_STACK:-}" ]; then
    echo "No PLATFORM_DEPLOY_STACK set for this branch — skipping platform deploy."
    exit 0
fi

if [ -n "${KOMODO_API_KEY:-}" ]; then
    KOMODO_URL="${KOMODO_URL:-https://komodo.radarsu.com}"
    echo "deploying Komodo stack '$PLATFORM_DEPLOY_STACK' (version ${DEPLOY_VERSION:-unknown})"
    curl -fsS -X POST "$KOMODO_URL/execute" \
        -H "Content-Type: application/json" \
        -H "X-Api-Key: ${KOMODO_API_KEY}" \
        -H "X-Api-Secret: ${KOMODO_API_SECRET:?KOMODO_API_KEY is set without KOMODO_API_SECRET}" \
        -d "{ \"type\": \"DeployStack\", \"params\": { \"stack\": \"$PLATFORM_DEPLOY_STACK\" } }"
    echo
    WHO_ROLLS="Komodo's own log for '$PLATFORM_DEPLOY_STACK' says which."
else
    echo "'$PLATFORM_DEPLOY_STACK' (version ${DEPLOY_VERSION:-unknown}) is rolled by the Intentic sandbox's Deployments"
    echo "extension from radarsu/infra once its registry trigger sees the new images; waiting for that."
    WHO_ROLLS="The Deployments board's history for '$PLATFORM_DEPLOY_STACK' (or the agent's environment_history) says which.
  Nothing rolls it while the sandbox that deploys it is not running: it runs on the owner's computer."
fi

# AND THEN WAIT FOR IT, because neither roller's answer means the deploy worked. Komodo's DeployStack answers as soon
# as it has accepted the request; the sandbox's trigger answers to nobody here at all. Everything that can go wrong
# after that point would go unreported: an image that will not start, a migration that fails, and the schema check the
# api image runs before it serves anything (see _platform/api/Dockerfile), which is DESIGNED to stop the container. A
# guard whose failure nobody hears of is the same silence it was written to end, so the job that pushed the images is
# the one that has to fail.
if [ "${PLATFORM_DEPLOY_WAIT:-1}" != "1" ]; then
    echo "PLATFORM_DEPLOY_WAIT=0 — not waiting for the platform to serve this build"
    exit 0
fi

# ONE DEADLINE FOR BOTH WAITS, long enough for a poll interval and a deploy: the registry trigger looks every 5 minutes,
# then pulls, recreates and waits for health. It used to be 180 s each, for a roll that started the moment Komodo was
# asked.
TIMEOUT="${PLATFORM_DEPLOY_TIMEOUT:-900}"
deadline=$((SECONDS + TIMEOUT))

# Through image_pull, not a bare pull: the shared runner's containerd can lose a layer mid-unpack ("failed commit
# on ref ... rename .../ingest/...: no such file or directory"), which a fresh pull clears and a bare one reads as
# a failed deploy after the roll already landed (run 45278253477).
. "$(dirname "${BASH_SOURCE[0]}")/../lib/image-pull.sh"

# What an image says it is: one variable of its baked environment, empty when it bakes none.
image_env() {
    docker image inspect "$1" --format '{{range .Config.Env}}{{println .}}{{end}}' | sed -n "s/^$2=//p" | head -1
}

# THE API, BY BUILD. /health answers only after the boot chain completed, and it touches the database, so it cannot come
# back healthy over a container that failed the schema check. It also says which build answered (API_BUILD,
# docker-release.sh bakes it), so the outgoing container, still answering until the new one replaces it, is never
# taken as proof that the new one is fine.
HEALTH_URL="${PLATFORM_HEALTH_URL:-https://api.intentic.dev/health}"
API_IMAGE="${PLATFORM_API_IMAGE:-ghcr.io/intentic/api:latest}"
image_pull "$API_IMAGE"
API_EXPECTED="$(image_env "$API_IMAGE" API_BUILD)"

served_api_build() {
    curl -fsS --max-time 10 "$HEALTH_URL" 2>/dev/null | sed -n 's/.*"build":"\([^"]*\)".*/\1/p' | head -1
}

api_failed() {
    echo >&2
    echo >&2 "error: $1"
    echo "  The api container dumps the database when migrations are pending, runs 'migrate deploy' and then" >&2
    echo "  a schema-vs-datamodel check before it serves. '[migration-backup]' lines mean the dump failed and" >&2
    echo "  nothing was migrated: no volume at /backups, or pg_dump could not run (_platform/api/README.md)." >&2
    echo "  Read its logs for which one it stopped on — a schema difference means the DATABASE has drifted" >&2
    echo "  from the migrations (CI proves the migrations themselves replay into schema.prisma), and" >&2
    echo "  'Error: P3009' means a migration FAILED against this database once and is now blocking every" >&2
    echo "  migration behind it, which no redeploy clears: _platform/prisma/README.md has the runbook." >&2
    echo "  A stack still on the old build was not rolled at all. $WHO_ROLLS" >&2
    exit 1
}

if [ -z "$API_EXPECTED" ] || [ "$API_EXPECTED" = "unreleased" ]; then
    # An api image from before it baked its build: all that can be checked is that SOME api answers, after the first
    # seconds, which are given away because the old container still answers until compose replaces it.
    echo "$API_IMAGE carries no API_BUILD (built before the api reported its build): waiting for $HEALTH_URL only"
    sleep 15
    until curl -fsS --max-time 10 "$HEALTH_URL" >/dev/null 2>&1; do
        [ "$SECONDS" -lt "$deadline" ] || api_failed "$PLATFORM_DEPLOY_STACK did not come back healthy within ${TIMEOUT}s."
        printf '.'
        sleep 5
    done
else
    echo "waiting for $HEALTH_URL to serve build $API_EXPECTED (only once migrations applied and the schema matched)"
    until [ "$(served_api_build)" = "$API_EXPECTED" ]; do
        if [ "$SECONDS" -ge "$deadline" ]; then
            serving="$(served_api_build || true)"
            api_failed "$HEALTH_URL is still not serving build $API_EXPECTED ${TIMEOUT}s after the images were pushed. It says: ${serving:-(no build, or no healthy answer at all)}."
        fi
        printf '.'
        sleep 5
    done
fi
echo
echo "api is serving"

# AND THEN THE WEB, BY BUILD, because the check above is no evidence about it in either direction: the api and
# the web are separate containers that compose recreates one after another, behind a cloudflared recreated
# after both (docker-compose.yml depends_on). While the api answers, app.<zone> can still be the outgoing
# container or the tunnel between containers answering 502 — and the browser smoke that runs next reads either
# as a fault in the web image's own files.
#
# Same contract as deploy-ingress.sh: read the build back off the PUBLIC address, out of the image rather than
# recomputed here, so a deploy that did not land is a failed job.
WEB_URL="${PLATFORM_WEB_URL:-https://app.intentic.dev}"
WEB_IMAGE="${PLATFORM_WEB_IMAGE:-ghcr.io/intentic/web:latest}"
image_pull "$WEB_IMAGE"
EXPECTED="$(image_env "$WEB_IMAGE" WEB_BUILD)"
if [ -z "$EXPECTED" ] || [ "$EXPECTED" = "unreleased" ]; then
    echo >&2 "error: $WEB_IMAGE carries no WEB_BUILD, so a deploy of it could not be verified."
    echo >&2 "  docker-release.sh bakes it from the turbo hash; an image built by hand does not have it."
    exit 1
fi

# Case-insensitively, because the name arrives lowercased over HTTP/2 and capitalised over HTTP/1.1.
served_build() {
    curl -fsSI --max-time 10 "$WEB_URL" 2>/dev/null | tr -d '\r' | awk 'tolower($1) == "x-web-build:" { print $2 }' | head -1
}

echo "waiting for $WEB_URL to serve build $EXPECTED"
until [ "$(served_build)" = "$EXPECTED" ]; do
    if [ "$SECONDS" -ge "$deadline" ]; then
        serving="$(served_build || true)"
        echo >&2
        echo >&2 "error: $WEB_URL is still not serving build $EXPECTED ${TIMEOUT}s after the images were pushed."
        echo >&2 "  It says: ${serving:-(no X-Web-Build header at all)}"
        echo >&2 "  No header at all is the tunnel's own error page — the container is not up — or a web image"
        echo >&2 "  older than this check."
        echo >&2 "  The stack pulls ':latest' with pull_policy: always, so a stuck roll is the registry, the"
        echo >&2 "  pull, or a stack pinned to another tag via INTENTIC_IMAGE_TAG. $WHO_ROLLS"
        exit 1
    fi
    printf '.'
    sleep 5
done
echo
echo "$PLATFORM_DEPLOY_STACK is healthy and serving api build ${API_EXPECTED:-(unknown)} and web build $EXPECTED"
