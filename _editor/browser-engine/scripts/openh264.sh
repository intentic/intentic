#!/usr/bin/env bash
# CISCO'S DECODER OF H.264, fetched from Cisco as each computer does it (the app's engine/openh264.rs), for whoever checks an
# engine. Cisco pays the licence of a copy only where it goes from Cisco to the computer it is used on, so no copy of it is in
# this repository, in an engine or in an image.
#
#   scripts/openh264.sh <file to make>
set -euo pipefail

file="${1:?usage: scripts/openh264.sh <file to make>}"
named="$(dirname "${BASH_SOURCE[0]}")/../openh264.json"
read -r url sha256 < <(node -e 'const { url, sha256 } = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")); console.log(url, sha256)' "$named")

mkdir -p "$(dirname "$file")"
curl -fsSL --retry 5 --retry-all-errors "$url" -o "$file.bz2"
echo "$sha256  $file.bz2" | sha256sum --check --quiet
bunzip2 --force "$file.bz2"
chmod 644 "$file"
echo "$(basename "$url" .bz2) is $file"
