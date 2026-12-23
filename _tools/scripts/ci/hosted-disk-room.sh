#!/usr/bin/env bash
# Make room on a GitHub-hosted runner before a job that needs more disk than one is promised (14 GB):
#   bash _tools/scripts/ci/hosted-disk-room.sh <GB>
#
# How much a hosted runner has free differs between its architectures and changes with every image GitHub ships, so this
# asks first and removes only when there is too little: the Android SDK, .NET, Haskell and CodeQL that come
# preinstalled, some 30 GB no job of this repository's image builds uses. It deletes nothing anywhere else.
set -euo pipefail
want="${1:?usage: hosted-disk-room.sh <GB>}"
if [ "${RUNNER_ENVIRONMENT:-}" != github-hosted ]; then
    echo "hosted-disk-room: not a GitHub-hosted runner, so nothing here is this script's to delete" >&2
    exit 1
fi
free() { df --output=avail -BG / | tail -1 | tr -dc '0-9'; }
before="$(free)"
if [ "$before" -ge "$want" ]; then
    echo "$before GB free, $want wanted: nothing to remove"
    exit 0
fi
sudo rm -rf /usr/local/lib/android /usr/share/dotnet /opt/ghc /usr/local/.ghcup /opt/hostedtoolcache/CodeQL
echo "$before GB free, $want wanted: removed preinstalled toolchains, $(free) GB free now"
