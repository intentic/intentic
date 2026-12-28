#!/usr/bin/env bash
# Builds libaom, AV1's own encoder, as a static library for each target named, from the pinned release, into
# $BLOOD_AOM/lib/<target>. Skips a target already built from this pin.
#   _sandbox/castd/crates/cast-aom/build.sh linux-x64 [linux-arm64 windows-x64]
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
tools="$here/../../../../_tools/blood"
[ $# -ge 1 ] || { sed -n '4p' "$0" >&2; exit 2; }
# shellcheck source=../../../../_tools/blood/pins.env
. "$tools/pins.env"
eval "$("$tools/setup.sh")"
# shellcheck source=../../../../_tools/blood/native.sh
. "$tools/native.sh"

native_source "$BLOOD_AOM" "https://storage.googleapis.com/aom-releases/libaom-$AOM_VERSION.tar.gz" "$AOM_SHA256"
# cmake makes its build files, perl the tables it picks a processor's kernels from; without nasm it is several times slower.
for tool in cmake perl nasm; do
  command -v "$tool" >/dev/null || { echo "error: $tool is required: install $tool and re-run." >&2; exit 1; }
done
mkdir -p "$BLOOD_AOM/include/aom"
cp "$BLOOD_AOM"/src/aom/*.h "$BLOOD_AOM/include/aom/"

pin="$AOM_SHA256 $(cat "$here/build.sh" "$here/shim/shim.h" "$here/shim/decoder.c" "$tools/native.sh" | sha256sum | cut -d' ' -f1)"
for target in "$@"; do
  out="$BLOOD_AOM/lib/$target"
  if [ "$(cat "$out/.pin" 2>/dev/null)" = "$pin" ]; then continue; fi
  case "$target" in
    linux-x64) cpu=x86_64 system=(-DCMAKE_SYSTEM_NAME=Linux) ;;
    linux-arm64) cpu=arm64 system=(-DCMAKE_SYSTEM_NAME=Linux) ;;
    # cmake asks its compiler with a library: a program would need the linker's paths too, which cc.sh alone has. Nothing is
    # linked then, so that Windows has no pthreads is said here. The C runtime is the one linked in, as native_tools has it.
    windows-x64)
      cpu=x86_64 system=(-DCMAKE_SYSTEM_NAME=Windows -DCMAKE_TRY_COMPILE_TARGET_TYPE=STATIC_LIBRARY
        -DCMAKE_HAVE_PTHREADS_CREATE=0 -DCMAKE_HAVE_PTHREAD_CREATE=0 -DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded) ;;
    *) echo "error: nothing of ours encodes with libaom on '$target'" >&2; exit 2 ;;
  esac
  echo "==> libaom for $target" >&2
  mkdir -p "$out"
  build="$(mktemp -d "$BLOOD_AOM/build-$target.XXXXXX")"
  trap 'rm -rf "$build"' EXIT
  native_tools "$target" "$build/tools"
  # Realtime encoding of 8-bit pictures and nothing else. The decoder is for the tests: a program that does not call it does
  # not carry it.
  cmake -S "$BLOOD_AOM/src" -B "$build/aom" -G "Unix Makefiles" \
    "${system[@]}" -DCMAKE_SYSTEM_PROCESSOR="$cpu" -DAOM_TARGET_CPU="$cpu" -DCMAKE_BUILD_TYPE=Release \
    -DCMAKE_C_COMPILER="$NATIVE_TOOLS/cc" -DCMAKE_CXX_COMPILER="$NATIVE_TOOLS/c++" \
    -DCMAKE_AR="$NATIVE_TOOLS/ar" -DCMAKE_RANLIB="$NATIVE_TOOLS/ranlib" \
    -DCMAKE_C_FLAGS="-g0 -fstack-protector-strong -fvisibility=hidden -w" -DCMAKE_POSITION_INDEPENDENT_CODE=ON \
    -DBUILD_SHARED_LIBS=0 -DENABLE_NASM=1 -DENABLE_DOCS=0 -DENABLE_TESTS=0 -DENABLE_TOOLS=0 -DENABLE_EXAMPLES=0 -DENABLE_APPS=0 \
    -DCONFIG_REALTIME_ONLY=1 -DCONFIG_AV1_HIGHBITDEPTH=0 -DCONFIG_AV1_DECODER=1 -DCONFIG_WEBM_IO=0 -DCONFIG_LIBYUV=0 \
    -DCONFIG_RUNTIME_CPU_DETECT=1 > "$build/cmake.log" 2>&1 || { tail -20 "$build/cmake.log" >&2; exit 1; }
  make -C "$build/aom" -j"${BLOOD_JOBS:-$(nproc)}" aom > "$build/make.log" 2>&1 || { grep -m5 'error' "$build/make.log" >&2; exit 1; }
  # Each named so that no linker takes the system's libaom for it.
  case "$target" in
    windows-*) made=aom.lib archive=cast_aom.lib pic=() ;;
    *) made=libaom.a archive=libcast_aom.a pic=(-fPIC) ;;
  esac
  "$NATIVE_TOOLS/cc" -std=c11 -O2 "${pic[@]}" -I"$BLOOD_AOM/include" -c "$here/shim/decoder.c" -o "$build/decoder.o"
  cp "$build/aom/$made" "$out/$archive"
  "$NATIVE_TOOLS/ar" rs "$out/$archive" "$build/decoder.o" 2> /dev/null
  rm -rf "$build"
  echo "$pin" > "$out/.pin"
done
