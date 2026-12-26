#!/usr/bin/env bash
# WHAT THE LINUX DESKTOP APP CARRIES OF THE BROWSER: the program its windows are in, made from this checkout, and
# engine.json, which names the engine it was made on, the newest published one. The folder of the two is what
# _tools/scripts/desktop/build-desktop.sh takes as INTENTIC_BROWSER_PROGRAM.
#
#   scripts/program.sh <folder to make>
#
# The folder is one in this checkout. With no engine published it makes none and says so (newest.sh). Where the compiler
# is Nix's, whose programs start on nobody else's computer, it is made in the desktop jobs' image (in-desktop-image.sh).
set -euo pipefail

package="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
repository="$(cd "$package/../.." && pwd)"
folder="${1:?usage: scripts/program.sh <folder to make>}"
mkdir -p "$(dirname "$folder")"
folder="$(cd "$(dirname "$folder")" && pwd)/$(basename "$folder")"
engine="$package/dist/engine"

"$package/scripts/newest.sh" "$engine"
[ -d "$engine" ] || exit 0

rm -rf "$folder"
bash "$repository/_tools/scripts/desktop/in-desktop-image.sh" "$package/scripts/browser.sh" "$engine" "$folder/intentic-browser"
cp "$engine.json" "$folder/engine.json"
