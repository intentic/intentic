#!/bin/bash
# The base and `ic` of the oldest version that can still be updated to this one (../base/release.blood), built from its own
# source: oldest.sh <out dir>. make-images.sh puts them on today's kernel and programs as the image `oldest`, and system.py
# updates that.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../../.." && pwd)
mkdir -p "$1"; out=$(cd "$1" && pwd)
version=$(sed -n 's/^pub const OLDEST_UPDATED_FROM: str = "\(.*\)"$/\1/p' "$here/../base/release.blood")
[ -n "$version" ] || { echo "release.blood says no OLDEST_UPDATED_FROM" >&2; exit 1; }
if [ "$(cat "$out/version" 2> /dev/null)" = "$version" ]; then exit 0; fi
cd "$repo"
eval "$(_tools/blood/setup.sh)"
git rev-parse -q --verify "os-$version^{commit}" > /dev/null || git fetch -q --depth 1 https://github.com/intentic/intentic "refs/tags/os-$version:refs/tags/os-$version"
rm -rf "$out/source"; mkdir "$out/source"
git archive "os-$version" | tar x -C "$out/source"
bash "$out/source/_tools/scripts/build/build-ic.sh" linux-x64
cp "$out/source/_hosts/ic/dist-bin/ic-linux-amd64" "$out/ic"
cp -r "$out/source/_hosts/os/base" "$out/base-src"
echo 'Workspace { members: [".", "program"] }' > "$out/base-src/workspace.blood"
(cd "$out/base-src" && blood --db "$out/blood-store" build base.main --target x86_64-unknown-linux-musl -o "$out/base")
rm -rf "$out/source" "$out/base-src" "$out/blood-store"
echo "$version" > "$out/version"
