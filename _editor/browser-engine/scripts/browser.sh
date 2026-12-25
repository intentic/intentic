#!/usr/bin/env bash
# THE PROGRAM INTENTIC BROWSER'S WINDOWS ARE IN (window/), built on an engine. It goes out with the desktop app, which
# starts it on whatever engine of the same major version, or a later one, the computer has.
#
#   scripts/browser.sh <engine folder> <program to make>
#
# The engine folder is one of engine.sh, of no higher a major version than the `cef` crate in window/Cargo.toml. Needs
# cargo, cmake, ninja and a C++ compiler of the system's own, not Nix's.
set -euo pipefail

package="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
engine="$(cd "${1:?usage: scripts/browser.sh <engine folder> <program to make>}" && pwd)"
made="${2:?usage: scripts/browser.sh <engine folder> <program to make>}"

fail() {
  echo "::error::$*" >&2
  exit 1
}

# An engine the crate does not take it leaves alone, and fetches a stock one instead. From nowhere, it says so.
CEF_PATH="$engine" CEF_DOWNLOAD_URL=http://127.0.0.1:1 \
  cargo build --manifest-path "$package/Cargo.toml" --package intentic-browser-window --release --locked ||
  fail "the windows' program could not be made on $(cat "$engine/archive.json"). If its major version is higher than the cef crate's in window/Cargo.toml, raise the crate."

target="$(cargo metadata --manifest-path "$package/Cargo.toml" --format-version 1 --no-deps --locked | sed 's/.*"target_directory":"\([^"]*\)".*/\1/')"
program="$target/release/intentic-browser"
readelf --program-headers "$program" | grep 'interpreter: /lib64/ld-linux' > /dev/null ||
  fail "the program was linked for this machine alone: use the system's own compiler"

mkdir -p "$(dirname "$made")"
install -m 755 "$program" "$made"
echo "$made: $(du -h "$made" | cut -f1)"
