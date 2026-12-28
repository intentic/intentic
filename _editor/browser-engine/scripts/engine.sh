#!/usr/bin/env bash
# THE ENGINE AS IT GOES OUT, made of a CEF package: one folder with all that runs, and beside it the little that the
# windows' program (window/) is built on. What a computer fetches is what that program was built and checked against.
#
#   scripts/engine.sh <unpacked CEF "minimal" distribution> <folder to make>
set -euo pipefail

package="$(cd "${1:?usage: scripts/engine.sh <CEF package> <folder to make>}" && pwd)"
engine="${2:?usage: scripts/engine.sh <CEF package> <folder to make>}"

version="$(sed -n 's/^#define CEF_VERSION "\(.*\)"$/\1/p' "$package/include/cef_version.h")"
[[ -n "$version" ]] || {
  echo "::error::$package is no CEF package: it does not say which version it is" >&2
  exit 1
}

rm -rf "$engine"
mkdir -p "$engine"
for part in "$package"/{Release,Resources}/* "$package"/{include,libcef_dll,cmake,CMakeLists.txt,LICENSE.txt,CREDITS.html}; do
  # Not chrome-sandbox: it works only as root's own, and the kernel's user namespaces do the same without it.
  [[ "$(basename "$part")" == chrome-sandbox ]] || cp -rL "$part" "$engine/"
done
strip "$engine"/*.so "$engine"/*.so.*
# Cisco's decoder that this engine was checked with, for the app to fetch, and the words Cisco wants shown with it.
cp "$(dirname "${BASH_SOURCE[0]}")"/../openh264.{json,txt} "$engine/"
# By this the `cef` crate knows a folder of this shape. It takes none that is newer than itself by the last number either,
# and CEF's interface is the same all through a major version, so that number is left out.
printf '{"type":"minimal","name":"cef_binary_%s.0.0+engine_linux64_minimal.tar.bz2","sha1":""}\n' "${version%%.*}" > "$engine/archive.json"
chmod -R u=rwX,go=rX "$engine"
echo "CEF $version: $(du -sh "$engine" | cut -f1) in $engine"
