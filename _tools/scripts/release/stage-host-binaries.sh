#!/usr/bin/env bash
# Put the agents' binaries where the Release is assembled from, sign the Windows ones, and count that every platform's
# program is there before anything is tagged:
#   bash _tools/scripts/release/stage-host-binaries.sh <dir of agent binaries>
#
# <dir> is release.yml's agent-binaries artifacts, one flat folder; ic's and engined's are already in _hosts/ic/dist-bin.
set -euo pipefail
from="${1:?usage: stage-host-binaries.sh <dir of agent binaries>}"
. "$(dirname "$0")/../lib/repo-root.sh"
from="$(cd "$from" && pwd)"
cd "$(repo_root)"

missing=()
need() { [ -f "$1" ] || missing+=("$1"); }

for agent in machine keyring; do
    out="_devices/$agent/dist-bin"
    mkdir -p "$out"
    for platform in linux-amd64 linux-arm64 darwin-amd64 darwin-arm64 windows-amd64.exe; do
        name="intentic-$agent-$platform"
        if [ -f "$from/$name" ]; then
            cp "$from/$name" "$out/$name"
            # Artifacts do not keep a file's mode, and the checks that follow run the Linux ones.
            chmod +x "$out/$name"
        fi
        need "$out/$name"
    done
done
for platform in linux-amd64 linux-arm64 darwin-amd64 darwin-arm64 windows-amd64.exe; do
    need "_hosts/ic/dist-bin/ic-$platform"
done
need "_hosts/ic/dist-bin/$(bash _hosts/ic/engine/daemon/build.sh name)"
if [ "${#missing[@]}" -gt 0 ]; then
    printf '::error::%s is missing\n' "${missing[@]}"
    exit 1
fi

for agent in machine keyring; do
    bash _tools/scripts/build/sign-windows.sh "_devices/$agent/dist-bin/intentic-$agent-windows-amd64.exe"
done
echo "every platform's ic, machine and keyring are staged, and engined"
