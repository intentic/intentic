#!/usr/bin/env bash
# Builds libyuv as a static library for each target named, from the pinned source, into $BLOOD_YUV/lib/<target>. Skips a
# target already built from this pin.
#   _sandbox/castd/crates/cast-yuv/build.sh linux-x64 [linux-arm64]
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
tools="$here/../../../../_tools/blood"
[ $# -ge 1 ] || { sed -n '4p' "$0" >&2; exit 2; }
# shellcheck source=../../../../_tools/blood/pins.env
. "$tools/pins.env"
eval "$("$tools/setup.sh")"
# shellcheck source=../../../../_tools/blood/native.sh
. "$tools/native.sh"

# libyuv makes no releases; this is the archive Debian made of the commit it ships, kept under its SHA-1 for good.
native_source "$BLOOD_YUV" "https://snapshot.debian.org/file/$YUV_SHA1" "$YUV_SHA256" --exclude='*/unit_test'
mkdir -p "$BLOOD_YUV/include"
cp -r "$BLOOD_YUV"/src/include/* "$BLOOD_YUV/include/"

pin="$YUV_SHA256 $(cat "$here/build.sh" "$tools/native.sh" | sha256sum | cut -d' ' -f1)"
for target in "$@"; do
  out="$BLOOD_YUV/lib/$target"
  if [ "$(cat "$out/.pin" 2>/dev/null)" = "$pin" ]; then continue; fi
  case "$target" in
    linux-x64 | linux-arm64) ;;
    *) echo "error: nothing of ours converts with libyuv on '$target'" >&2; exit 2 ;;
  esac
  echo "==> libyuv for $target" >&2
  mkdir -p "$out"
  build="$(mktemp -d "$BLOOD_YUV/build-$target.XXXXXX")"
  trap 'rm -rf "$build"' EXIT
  native_tools "$target" "$build/tools"
  cd "$BLOOD_YUV/src"
  # Without JPEG, which nothing here reads. SME's kernels ask the compiler's runtime for functions zig's has not.
  flags=(-O2 -g0 -DNDEBUG -fPIC -fstack-protector-strong -fvisibility=hidden -fno-exceptions -fno-rtti -w -DLIBYUV_DISABLE_SME -Iinclude)
  # The files its CMakeLists.txt compiles for every processor, then those that need a newer one than the build's: which of
  # the faster kernels run is picked at run time. The processors are named as zig names them.
  mapfile -t sources < <(sed -n '/^set ( ly_common_source_files/,/)$/p' CMakeLists.txt | grep -o '[a-z0-9_]*\.cc' | sed 's|^|source/|')
  native_compile "$build/objects" "${flags[@]}" -- "${sources[@]}"
  if [ "$target" = linux-arm64 ]; then
    native_compile "$build/objects" "${flags[@]}" -mcpu=generic+dotprod+i8mm -- source/{compare,rotate,row,scale}_neon64.cc
    native_compile "$build/objects" "${flags[@]}" -mcpu=generic+v9a+sve2 -- source/row_sve.cc
  fi
  native_archive "$target" cast_yuv "$out" "$build"/objects/*.o
  cd "$here"
  rm -rf "$build"
  echo "$pin" > "$out/.pin"
done
