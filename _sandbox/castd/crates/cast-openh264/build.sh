#!/usr/bin/env bash
# Builds Cisco's openh264 as a static library for each target named, from the pinned release, into
# $BLOOD_OPENH264/lib/<target>. Skips a target already built from this pin.
#   _sandbox/castd/crates/cast-openh264/build.sh linux-x64 [linux-arm64 windows-x64]
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
tools="$here/../../../../_tools/blood"
[ $# -ge 1 ] || { sed -n '4p' "$0" >&2; exit 2; }
# shellcheck source=../../../../_tools/blood/pins.env
. "$tools/pins.env"
eval "$("$tools/setup.sh")"
# shellcheck source=../../../../_tools/blood/native.sh
. "$tools/native.sh"

# The archive's test videos are nearly all of its size and build nothing.
native_source "$BLOOD_OPENH264" "https://github.com/cisco/openh264/archive/refs/tags/v$OPENH264_VERSION.tar.gz" \
  "$OPENH264_SHA256" --exclude='*/res' --exclude='*/test' --exclude='*/autotest' --exclude='*/testbin'
mkdir -p "$BLOOD_OPENH264/include"
cp "$BLOOD_OPENH264"/src/codec/api/wels/*.h "$BLOOD_OPENH264/include/"

pin="$OPENH264_SHA256 $(cat "$here/build.sh" "$here/shim/shim.h" "$here/shim/decoder.c" "$here/shim/runtime.cpp" "$tools/native.sh" | sha256sum | cut -d' ' -f1)"
for target in "$@"; do
  out="$BLOOD_OPENH264/lib/$target"
  if [ "$(cat "$out/.pin" 2>/dev/null)" = "$pin" ]; then continue; fi
  echo "==> openh264 for $target" >&2
  mkdir -p "$out"
  build="$(mktemp -d "$BLOOD_OPENH264/build-$target.XXXXXX")"
  trap 'rm -rf "$build"' EXIT
  native_tools "$target" "$build/tools"
  cd "$BLOOD_OPENH264/src"
  # As upstream builds it, but for C++'s own runtime, which nothing here may need: openh264 throws nothing, asks for no
  # type at run time and uses no container.
  flags=(-O3 -g0 -DNDEBUG -fno-strict-aliasing -fno-common -fstack-protector-strong -fvisibility=hidden -fno-exceptions -fno-rtti -w
    -Icodec/api/wels -Icodec/common/inc -Icodec/processing/interface)
  ours=("$here/shim/decoder.c")
  case "$target" in
    linux-x64) assembler=x86 nasm=(-f elf64 -DUNIX64) ;;
    windows-x64) assembler=x86 nasm=(-f win64 -DWIN64) ;;
    linux-arm64) assembler=arm64 ;;
  esac
  [[ "$target" != linux-* ]] || { flags+=(-fPIC); ours+=("$here/shim/runtime.cpp"); }
  if [ "$assembler" = x86 ]; then
    # Without it openh264 would be built in C++ alone, several times slower.
    command -v nasm >/dev/null || { echo "error: nasm is required for $target: install nasm and re-run." >&2; exit 1; }
    flags+=(-DX86_ASM -DHAVE_AVX2)
    mapfile -t assembly < <(find codec -path '*/x86/*.asm' ! -name asm_inc.asm | sort)
    native_compile "$build/asm" "${nasm[@]}" -DHAVE_AVX2 -Icodec/common/x86/ -- "${assembly[@]}"
  else
    flags+=(-DHAVE_NEON_AARCH64 -Icodec/common/arm64)
    mapfile -t assembly < <(find codec -path '*/arm64/*.S' ! -name arm_arch64_common_macro.S | sort)
    native_compile "$build/asm" "${flags[@]}" -- "${assembly[@]}"
  fi
  # The encoder and the decoder have headers of the same names.
  for part in common processing encoder decoder; do
    case "$part" in
      common) includes=() ;;
      processing) includes=(-Icodec/processing/src/common) ;;
      *) includes=("-Icodec/$part/core/inc" "-Icodec/$part/plus/inc") ;;
    esac
    mapfile -t sources < <(find "codec/$part" -name '*.cpp' ! -name DllEntry.cpp | sort)
    native_compile "$build/objects" "${flags[@]}" "${includes[@]}" -- "${sources[@]}"
  done
  native_compile "$build/objects" "${flags[@]}" -- "${ours[@]}"
  native_archive "$target" cast_openh264 "$out" "$build"/asm/*.o "$build"/objects/*.o
  cd "$here"
  rm -rf "$build"
  echo "$pin" > "$out/.pin"
done
