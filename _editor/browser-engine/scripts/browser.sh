#!/usr/bin/env bash
# INTENTIC BROWSER'S WINDOWS ON AN ENGINE: the program they are in (window/), and beside it all of the engine that runs.
# One folder, used wherever it is put. The app finds it at /usr/lib/intentic-browser, or where
# INTENTIC_BROWSER_ENGINE names its program.
#
#   scripts/browser.sh <engine folder> <folder to make>
#
# The engine folder is an unpacked package of build.sh, or any CEF "minimal" distribution of no higher a major version than
# the `cef` crate in window/Cargo.toml. Needs cargo, cmake, ninja and a C++ compiler of the system's own, not Nix's.
set -euo pipefail

package="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
engine="$(cd "${1:?usage: scripts/browser.sh <engine folder> <folder to make>}" && pwd)"
made="${2:?usage: scripts/browser.sh <engine folder> <folder to make>}"
program=intentic-browser

fail() {
  echo "::error::$*" >&2
  exit 1
}

# What the crate is made on: everything in one folder, and which engine it is. The crate takes none that is newer by its
# last number either, and CEF's interface is the same all through a major version, so that number is left out.
flat="$(mktemp -d)"
trap 'rm -rf "$flat"' EXIT
for part in "$engine"/{Release,Resources}/* "$engine"/{include,libcef_dll,cmake,CMakeLists.txt}; do
  ln -s "$part" "$flat/$(basename "$part")"
done
version="$(sed -n 's/^#define CEF_VERSION "\(.*\)"$/\1/p' "$engine/include/cef_version.h")"
[[ -n "$version" ]] || fail "$engine is no engine: it does not say which version it is"
printf '{"type":"minimal","name":"cef_binary_%s.0.0+engine_linux64_minimal.tar.bz2","sha1":""}\n' "${version%%.*}" > "$flat/archive.json"

# One it does not take it leaves alone, and fetches a stock engine instead. From nowhere, it says so.
CEF_PATH="$flat" CEF_DOWNLOAD_URL=http://127.0.0.1:1 \
  cargo build --manifest-path "$package/Cargo.toml" --package intentic-browser-window --release --locked ||
  fail "the windows' program could not be made on CEF $version. If its major version is higher than the cef crate's in window/Cargo.toml, raise the crate."

target="$(cargo metadata --manifest-path "$package/Cargo.toml" --format-version 1 --no-deps --locked | sed 's/.*"target_directory":"\([^"]*\)".*/\1/')"
readelf --program-headers "$target/release/$program" | grep 'interpreter: /lib64/ld-linux' > /dev/null ||
  fail "$program was linked for this machine alone: use the system's own compiler"

rm -rf "$made"
mkdir -p "$made"
# Not chrome-sandbox: it works only as root's own, and the kernel's user namespaces do the same without it.
for part in "$engine"/{Release,Resources}/*; do
  [[ "$(basename "$part")" == chrome-sandbox ]] || cp -rL "$part" "$made/"
done
cp "$engine/LICENSE.txt" "$engine/CREDITS.html" "$made/"
cp "$target/release/$program" "$made/"
strip "$made"/*.so "$made"/*.so.*
chmod -R u=rwX,go=rX "$made"
echo "$program on CEF $version: $(du -sh "$made" | cut -f1) in $made"
