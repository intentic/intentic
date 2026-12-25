#!/usr/bin/env bash
# Builds the C libraries that the named packages, and everything they depend on, link for one target: once per machine,
# into $BLOOD_HOME, by the script of the package that owns each. Every package of the workspace when none is named.
#   _tools/blood/libs.sh <target> [package folder...]
# `blood test` needs them for the machine it runs on: _tools/blood/libs.sh linux-x64
set -euo pipefail
shopt -s extglob
here="$(cd "$(dirname "$0")" && pwd)"
[ $# -ge 1 ] || { sed -n '4p' "$0" >&2; exit 2; }
target="$1"
shift
cd "$here/../.."
eval "$("$here/setup.sh")"

# The Windows SDK that cc.sh and native.sh compile and link against.
if [ "$target" = windows-x64 ] && [ ! -d "${XWIN_CACHE_DIR:-$HOME/.cache/cargo-xwin}/xwin/crt" ]; then
  command -v cargo-xwin >/dev/null || { echo "error: the Windows SDK comes with cargo-xwin: cargo install --locked cargo-xwin" >&2; exit 1; }
  cargo-xwin xwin cache xwin >&2
fi

todo=("$@")
if [ $# = 0 ]; then
  for folder in $(grep -o '^ *"[^"]*"' workspace.blood | tr -d ' "'); do
    [ ! -f "$folder/package.blood" ] || todo+=("$folder")
  done
fi
seen=" "
while [ ${#todo[@]} -gt 0 ]; do
  package="$(realpath --relative-to=. "${todo[0]}")" todo=("${todo[@]:1}")
  [[ "$seen" != *" $package "* ]] || continue
  seen+="$package "
  # Which of its own libraries each target has: x264, libaom and libyuv where castd runs, QUIC where netd and the ingress do.
  case "$package/$target" in
    _shared/awslc/* | _shared/quic/linux-* | _sandbox/castd/crates/cast-@(x264|aom|yuv)/linux-@(x64|arm64) | \
      _sandbox/castd/crates/cast-@(openh264|opus)/@(linux-x64|linux-arm64|windows-x64)) "$package/build.sh" "$target" ;;
    _editor/mobile-core/@(linux-x64|linux-arm64|android-arm64)) "$package/native.sh" "$target" ;;
  esac
  while read -r path; do todo+=("$package/$path"); done \
    < <(grep -v '^ *//' "$package/package.blood" | grep -o '\.Path { path: "[^"]*"' | cut -d'"' -f2)
done
