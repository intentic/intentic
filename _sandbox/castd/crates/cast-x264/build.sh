#!/usr/bin/env bash
# Builds x264 with castd's patches (../../patches/x264) as a static library for each target named, from the pinned
# commit, into $BLOOD_X264/lib/<target>. Skips a target already built from this pin. x264 is GPL-2.0-or-later: a program
# that links it is distributed under the GPL.
#   _sandbox/castd/crates/cast-x264/build.sh linux-x64 [linux-arm64]
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
tools="$here/../../../../_tools/blood"
patches="$here/../../patches/x264"
[ $# -ge 1 ] || { sed -n '5p' "$0" >&2; exit 2; }
# shellcheck source=../../../../_tools/blood/pins.env
. "$tools/pins.env"
eval "$("$tools/setup.sh")"
# shellcheck source=../../../../_tools/blood/native.sh
. "$tools/native.sh"

native_source "$BLOOD_X264" "https://code.videolan.org/videolan/x264/-/archive/$X264_COMMIT/x264-$X264_COMMIT.tar.gz" \
  "$X264_SHA256"
# nasm: x264's assembly, without which it is several times slower.
command -v nasm >/dev/null || { echo "error: nasm is required: install nasm and re-run." >&2; exit 1; }

pin="$X264_SHA256 $(cat "$here/build.sh" "$patches"/*.patch "$tools/native.sh" | sha256sum | cut -d' ' -f1)"
for target in "$@"; do
  out="$BLOOD_X264/lib/$target"
  if [ "$(cat "$out/.pin" 2>/dev/null)" = "$pin" ]; then continue; fi
  case "$target" in
    linux-x64) host=x86_64-linux-gnu ;;
    linux-arm64) host=aarch64-linux-gnu ;;
    *) echo "error: nothing of ours encodes with x264 on '$target'" >&2; exit 2 ;;
  esac
  echo "==> x264 for $target" >&2
  mkdir -p "$out" "$BLOOD_X264/include"
  build="$(mktemp -d "$BLOOD_X264/build-$target.XXXXXX")"
  trap 'rm -rf "$build"' EXIT
  native_tools "$target" "$build/tools"
  cp -r "$BLOOD_X264/src" "$build/x264"
  cd "$build/x264"
  for patch in "$patches"/*.patch; do patch -p1 -s < "$patch"; done
  # x264 writes its version into every stream's first keyframe, and reads it off a git checkout. These are
  # the lines a git checkout with the patches in it gives.
  cat > version.sh <<VERSION
#!/bin/sh
echo '#define X264_REV 3108'
echo '#define X264_REV_DIFF 0'
echo '#define X264_VERSION " r3108M ${X264_COMMIT:0:7}"'
echo '#define X264_POINTVER "0.164.3108M ${X264_COMMIT:0:7}"'
VERSION
  assembler=()
  [ "$target" = linux-x64 ] || assembler=(AS="$NATIVE_TOOLS/cc")
  env CC="$NATIVE_TOOLS/cc" AR="$NATIVE_TOOLS/ar" RANLIB="$NATIVE_TOOLS/ranlib" STRIP=true "${assembler[@]}" \
    ./configure --host="$host" --enable-static --enable-pic --disable-cli --disable-opencl --bit-depth=8 \
    > "$build/configure.log" 2>&1 || { tail -20 "$build/configure.log" >&2; exit 1; }
  make -j"${BLOOD_JOBS:-$(nproc)}" libx264.a > "$build/make.log" 2>&1 || { grep -m5 'error' "$build/make.log" >&2; exit 1; }
  # A name no linker takes the system's x264 for.
  cp libx264.a "$out/libcast_x264.a"
  cp x264.h x264_config.h "$BLOOD_X264/include/"
  cd "$here"
  rm -rf "$build"
  echo "$pin" > "$out/.pin"
done
