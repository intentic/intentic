#!/usr/bin/env bash
# Runs the pinned Gradle for this project, downloading it once into a cache and checking its digest first.
#
#   bash _editor/android-app/scripts/gradle.sh :app:testPlayDebugUnitTest :app:assemblePlayRelease
#
# Same pin as _devices/android/scripts/gradle.sh, so one cached Gradle serves both. There is no Gradle wrapper in the
# repository: its jar is a binary nobody reviews. The version and digest below are the wrapper's whole job, written
# where a diff shows them. Change both together, from
# https://services.gradle.org/distributions/gradle-<version>-bin.zip.sha256.
set -euo pipefail

VERSION="9.6.0"
SHA256="bbaeb2fef8710818cf0e261201dab964c572f92b942812df0c3620d62a529a01"

PROJECT="$(cd "$(dirname "$0")/.." && pwd)"
CACHE="${GRADLE_DIST_CACHE:-${XDG_CACHE_HOME:-$HOME/.cache}/intentic-gradle}"
HOME_DIR="$CACHE/gradle-$VERSION"

if [ ! -x "$HOME_DIR/bin/gradle" ]; then
    mkdir -p "$CACHE"
    zip="$CACHE/gradle-$VERSION-bin.zip"
    curl --fail --location --silent --show-error --retry 3 --output "$zip.part" "https://services.gradle.org/distributions/gradle-$VERSION-bin.zip"
    echo "$SHA256  $zip.part" | sha256sum --check --quiet
    mv "$zip.part" "$zip"
    unzip -q -o "$zip" -d "$CACHE"
fi

# ONE DAEMON PER CHECKOUT. In an Intentic sandbox every conversation sees its own worktree at the same path (/work is
# mounted per conversation). A Gradle or Kotlin daemon that another conversation started resolves that path in its own
# mount, so it compiles that conversation's files while this build reports green. To prevent that, the Gradle daemon
# registry is keyed on this checkout's git directory, and Kotlin compiles inside that daemon rather than in its shared
# daemon.
key="$(git -C "$PROJECT" rev-parse --absolute-git-dir 2>/dev/null || stat -c '%d:%i' "$PROJECT")"
key="$(printf '%s' "$key" | sha256sum | cut -c1-16)"
set -- "-Dorg.gradle.daemon.registry.base=$CACHE/daemons/$key" -Pkotlin.compiler.execution.strategy=in-process "$@"

# The workspace's own debug key, where it keeps one (outside the repository), so a build from any checkout updates the
# one a phone has (app/build.gradle.kts).
keystore="$PROJECT/../../../.intentic/local/android/debug.keystore"
if [ -f "$keystore" ]; then
    set -- "-Pintentic.debugKeystore=$(realpath "$keystore")" "$@"
fi

# ONE RETRY, FOR A REPOSITORY THAT DID NOT ANSWER. A fresh hosted runner resolves every plugin and dependency from Google,
# Maven Central and the plugin portal, and on 2026-12-04 the serialization plugin at 2.4.21 "was not found in any of the
# following sources" though both hosts served it (run 47367879509; the same files built the night before). Only a failure
# to resolve an artifact is tried again, with --refresh-dependencies so a miss Gradle cached is asked again; a compile
# error or a failing test fails at once. The retry waits first: on 2026-12-23 one made at once met the same outage (run
# 51452343068).
RETRY_AFTER="${GRADLE_RETRY_AFTER:-45}"
log="$(mktemp)"
trap 'rm -f "$log"' EXIT
status=0
"$HOME_DIR/bin/gradle" --project-dir "$PROJECT" "$@" 2>&1 | tee "$log" || status=$?
if [ "$status" -ne 0 ] && grep -Eq "could not resolve plugin artifact|Could not resolve [^ ]+:[^ ]+:|Could not GET '|Could not HEAD '" "$log"; then
    echo "gradle.sh: a repository did not answer for an artifact; trying once more with --refresh-dependencies in ${RETRY_AFTER}s" >&2
    sleep "$RETRY_AFTER"
    status=0
    "$HOME_DIR/bin/gradle" --project-dir "$PROJECT" --refresh-dependencies "$@" || status=$?
fi
exit "$status"
