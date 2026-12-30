#!/usr/bin/env bash
# Builds one Blood entry point for one release target, with the C library, CPU level and AWS-LC that target ships with.
#   _tools/blood/build.sh <target> <entry> <output> [blood build's own flags...]
#   targets: linux-x64 linux-arm64 (glibc 2.28), linux-x64-musl linux-arm64-musl, darwin-x64 darwin-arm64, windows-x64, android-arm64
# Run from the workspace root. android-x64 is not here, and ships from Rust (README.md, "What still exists in Rust too").
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
[ $# -ge 3 ] || { sed -n '3,4p' "$0" >&2; exit 2; }
target="$1" entry="$2" out="$3"
shift 3
case "$target" in
  linux-x64) triple=x86_64-unknown-linux-gnu; export INTENTIC_GLIBC="${INTENTIC_GLIBC:-2.28}" ;;
  linux-arm64) triple=aarch64-unknown-linux-gnu ;;
  linux-x64-musl) triple=x86_64-unknown-linux-musl ;;
  linux-arm64-musl) triple=aarch64-unknown-linux-musl ;;
  darwin-x64) triple=x86_64-apple-darwin ;;
  darwin-arm64) triple=aarch64-apple-darwin ;;
  windows-x64) triple=x86_64-pc-windows-msvc; export INTENTIC_CRT="${INTENTIC_CRT:-static}" ;;
  android-arm64) triple=aarch64-linux-android ;;
  *) echo "error: unknown target '$target'" >&2; exit 2 ;;
esac
eval "$("$here/setup.sh")"
# The package an entry's namespace is written in, or the package folder itself.
package="$entry"
if [ ! -f "$package/package.blood" ]; then
  main="$(grep -rlx --include='*.blood' --exclude-dir={node_modules,target,.git,.blood,refs} "namespace ${entry%.*}" . | head -1)"
  package="$(dirname "$main")"
  while [ ! -f "$package/package.blood" ]; do package="$(dirname "$package")"; done
fi
"$here/libs.sh" "$target" "$package"
mkdir -p "$(dirname "$out")"
# The packages of Blood's own that ours use, as package.lock names them (an image, a TOML reader).
blood pkg fetch >&2
# A store of its own per target: before Blood 0.0.28 a second build against one store ended the first.
db="${BLOOD_STORES:-.blood}/build-$target"
# Blood builds for x86-64-v3 unless told otherwise, and owners run these on computers older than that.
BLOOD_CPU="${BLOOD_CPU:-generic}" exec blood --db "$db" build "$entry" --target "$triple" -o "$out" "$@"
