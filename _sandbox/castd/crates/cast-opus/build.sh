#!/usr/bin/env bash
# Builds libopus as a static library for each target named, from the pinned release, into $BLOOD_OPUS/lib/<target>. Skips
# a target already built from this pin.
#   _sandbox/castd/crates/cast-opus/build.sh linux-x64 [linux-arm64 windows-x64]
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
tools="$here/../../../../_tools/blood"
[ $# -ge 1 ] || { sed -n '4p' "$0" >&2; exit 2; }
# shellcheck source=../../../../_tools/blood/pins.env
. "$tools/pins.env"
eval "$("$tools/setup.sh")"
# shellcheck source=../../../../_tools/blood/native.sh
. "$tools/native.sh"

# dnn/ is the neural decoder features' weights, most of the archive, and none of them is built.
native_source "$BLOOD_OPUS" "https://downloads.xiph.org/releases/opus/opus-$OPUS_VERSION.tar.gz" "$OPUS_SHA256" \
  --exclude='*/dnn' --exclude='*/doc'
mkdir -p "$BLOOD_OPUS/include"
cp "$BLOOD_OPUS"/src/include/*.h "$BLOOD_OPUS/include/"

# The sources of a list in one of opus's own makefile fragments.
listed() {
  local list
  for list in "$@"; do
    sed -n "/^$list *=/,/[^\\\\]\$/p" ./*_sources.mk | grep -o '[A-Za-z0-9_/]*\.c'
  done
}

pin="$OPUS_SHA256 $(cat "$here/build.sh" "$here/shim/shim.h" "$here/shim/decoder.c" "$tools/native.sh" | sha256sum | cut -d' ' -f1)"
for target in "$@"; do
  out="$BLOOD_OPUS/lib/$target"
  if [ "$(cat "$out/.pin" 2>/dev/null)" = "$pin" ]; then continue; fi
  echo "==> opus for $target" >&2
  mkdir -p "$out"
  build="$(mktemp -d "$BLOOD_OPUS/build-$target.XXXXXX")"
  trap 'rm -rf "$build"' EXIT
  native_tools "$target" "$build/tools"
  cd "$BLOOD_OPUS/src"
  # What its own CMake build defines and compiles for these processors: floating point, with the faster kernels picked at
  # run time on x64, where they need more than every processor has, and always on arm64.
  flags=(-std=gnu11 -O2 -g0 -DNDEBUG -fstack-protector-strong -fvisibility=hidden -w -DOPUS_BUILD -DVAR_ARRAYS -DHAVE_LRINT -DHAVE_LRINTF
    -DENABLE_HARDENING -DDISABLE_DEBUG_FLOAT -DPACKAGE_VERSION="\"$OPUS_VERSION\"" -I. -Iinclude -Icelt -Isilk -Isilk/float -Isilk/fixed)
  [[ "$target" != linux-* ]] || flags+=(-fPIC)
  case "$target" in
    *-x64)
      flags+=(-DOPUS_HAVE_RTCD -DOPUS_X86_MAY_HAVE_SSE -DOPUS_X86_PRESUME_SSE -DOPUS_X86_MAY_HAVE_SSE2 -DOPUS_X86_PRESUME_SSE2
        -DOPUS_X86_MAY_HAVE_SSE4_1 -DOPUS_X86_MAY_HAVE_AVX2)
      [[ "$target" == windows-* ]] || flags+=(-DCPU_INFO_BY_C)
      mapfile -t more < <(listed CELT_SOURCES_X86_RTCD SILK_SOURCES_X86_RTCD CELT_SOURCES_SSE CELT_SOURCES_SSE2)
      mapfile -t sse4 < <(listed CELT_SOURCES_SSE4_1 SILK_SOURCES_SSE4_1)
      mapfile -t avx2 < <(listed CELT_SOURCES_AVX2 SILK_SOURCES_AVX2 SILK_SOURCES_FLOAT_AVX2)
      native_compile "$build/objects" "${flags[@]}" -msse4.1 -- "${sse4[@]}"
      native_compile "$build/objects" "${flags[@]}" -mavx -mavx2 -mfma -- "${avx2[@]}"
      ;;
    *-arm64)
      flags+=(-DOPUS_HAVE_RTCD -DOPUS_ARM_MAY_HAVE_NEON -DOPUS_ARM_MAY_HAVE_NEON_INTR -DOPUS_ARM_PRESUME_NEON -DOPUS_ARM_PRESUME_NEON_INTR)
      mapfile -t more < <(listed CELT_SOURCES_ARM_RTCD SILK_SOURCES_ARM_RTCD CELT_SOURCES_ARM_NEON_INTR SILK_SOURCES_ARM_NEON_INTR)
      ;;
  esac
  mapfile -t sources < <(listed OPUS_SOURCES OPUS_SOURCES_FLOAT CELT_SOURCES SILK_SOURCES SILK_SOURCES_FLOAT)
  native_compile "$build/objects" "${flags[@]}" -- "${sources[@]}" "${more[@]}" "$here/shim/decoder.c"
  native_archive "$target" cast_opus "$out" "$build"/objects/*.o
  cd "$here"
  rm -rf "$build"
  echo "$pin" > "$out/.pin"
done
