#!/bin/sh
# The C driver Blood runs (BLOOD_CC): the machine's clang compiles for every target, and each target is linked by
# whatever has its C library: zig for the Linux ones and macOS (LLVM's linker for Intel Macs), the Windows SDK cargo-xwin
# keeps, the Android NDK.
#   INTENTIC_GLIBC=2.28   link a glibc build against that version, as build-remoted.sh does
#   INTENTIC_CRT=static   link Windows' C runtime in, as build-ic.sh does
set -u
clang="${BLOOD_CC_CLANG:-$(command -v clang)}"
link=1 target= source=
for arg in "$@"; do
  case "$arg" in
    *.c) source=c ;;
    -c | -S | -E | --version | -dumpversion | -print-* | -fsyntax-only | '-###') link=0 ;;
    --target=*) target="${arg#--target=}" ;;
  esac
done
# Blood names no target while it links for the machine it runs on.
[ -n "$target" ] || [ "$(uname -m)" != aarch64 ] || target=aarch64-linux-gnu

# AWS-LC's and ngtcp2's static libraries for this target, where _shared/awslc/build.sh and _shared/quic/build.sh made them.
case "$target" in
  x86_64*windows*) libs=windows-x64 ;;
  *android*) libs=android-arm64 ;;
  x86_64*musl*) libs=linux-x64-musl ;;
  aarch64*musl*) libs=linux-arm64-musl ;;
  x86_64*apple* | x86_64*macos*) libs=darwin-x64 ;;
  *apple* | *macos*) libs=darwin-arm64 ;;
  aarch64*) libs=linux-arm64 ;;
  *) libs=linux-x64 ;;
esac
# The same of the Android app's core (_editor/mobile-core/native.sh).
[ "$link" = 1 ] || [ -z "${BLOOD_MOBILE:-}" ] || set -- -isystem "$BLOOD_MOBILE/include" "$@"
[ "$link" = 0 ] || [ ! -d "${BLOOD_MOBILE:-}/lib/$libs" ] || set -- "-L$BLOOD_MOBILE/lib/$libs" "$@"
[ "$link" = 1 ] || [ -z "${BLOOD_AWSLC:-}" ] || set -- -isystem "$BLOOD_AWSLC/src/include" "$@"
[ "$link" = 1 ] || [ -z "${BLOOD_NGTCP2:-}" ] || set -- -isystem "$BLOOD_NGTCP2/src/lib/includes" -isystem "$BLOOD_NGTCP2/src/crypto/includes" "$@"
# castd's codecs, where _sandbox/castd/crates/cast-*/build.sh made them for this target.
for codec in "${BLOOD_X264:-}" "${BLOOD_OPENH264:-}" "${BLOOD_OPUS:-}" "${BLOOD_AOM:-}" "${BLOOD_YUV:-}"; do
  [ -n "$codec" ] || continue
  if [ "$link" = 0 ]; then set -- -isystem "$codec/include" "$@"
  elif [ -d "$codec/lib/$libs" ]; then
    case "$target" in
      *windows*) set -- "$@" -Wl,"/libpath:$codec/lib/$libs" ;;
      *) set -- "-L$codec/lib/$libs" "$@" ;;
    esac
  fi
done
quic="${BLOOD_NGTCP2:-/nonexistent}/lib/$libs"
libs="${BLOOD_AWSLC:-/nonexistent}/lib/$libs"

case "$target" in
  *windows*)
    sdk="${XWIN_CACHE_DIR:-$HOME/.cache/cargo-xwin}/xwin"
    [ -d "$sdk/crt" ] || { echo "cc.sh: no Windows SDK at $sdk: run any cargo xwin build once to fetch it" >&2; exit 1; }
    arch="${target%%-*}"
    if [ "${INTENTIC_CRT:-}" = static ]; then
      # A fresh Windows has no VCRUNTIME140.dll (build-ic.sh, 2026-10-08). Blood asks for the DLL runtime by name.
      count=$#
      while [ "$count" -gt 0 ]; do
        arg="$1"; shift; count=$((count - 1))
        case "$arg" in
          -fms-runtime-lib=dll) arg=-fms-runtime-lib=static ;;
          -lmsvcrt) arg=-llibcmt ;;
          -lucrt) arg=-llibucrt ;;
          -lvcruntime) arg=-llibvcruntime ;;
        esac
        set -- "$@" "$arg"
      done
    fi
    if [ "$link" = 0 ]; then
      exec "$clang" -Wno-unused-command-line-argument -isystem "$sdk/crt/include" -isystem "$sdk/sdk/include/ucrt" \
        -isystem "$sdk/sdk/include/um" -isystem "$sdk/sdk/include/shared" -isystem "$sdk/sdk/include/winrt" "$@"
    fi
    exec "$clang" "$@" -Wl,"/libpath:$libs" -Wl,"/libpath:$sdk/crt/lib/$arch" -Wl,"/libpath:$sdk/sdk/lib/ucrt/$arch" \
      -Wl,"/libpath:$sdk/sdk/lib/um/$arch"
    ;;
esac
# Blood's own output names no C header; a package's C does, and has to read its target's rather than this machine's.
[ "$link$source" != 0 ] || exec "$clang" "$@"
[ "$link" = 0 ] || [ ! -d "$libs" ] || set -- "-L$libs" "$@"
[ "$link" = 0 ] || [ ! -d "$quic" ] || set -- "-L$quic" "$@"

case "$link$target" in
  1x86_64*apple* | 1x86_64*macos*)
    # zig leaves no room for a signature in an Intel Mac's program, and Blood then asks for Apple's codesign. LLVM's own
    # linker does, with zig's list of what the system's library has.
    exec "$clang" "$@" -fuse-ld=lld "-L$("$BLOOD_CC_ZIG" env | sed -n 's/^ *\.lib_dir = "\(.*\)",$/\1/p')/libc/darwin" -Wl,-adhoc_codesign
    ;;
esac
case "$target" in
  *android*) exec "$ANDROID_NDK_HOME/toolchains/llvm/prebuilt/linux-x86_64/bin/clang" "$@" ;;
  x86_64*musl*) zig=x86_64-linux-musl ;;
  aarch64*musl*) zig=aarch64-linux-musl ;;
  x86_64*apple* | x86_64*macos*) zig=x86_64-macos ;;
  *apple* | *macos*) zig=aarch64-macos ;;
  aarch64*) zig="aarch64-linux-gnu.${INTENTIC_GLIBC:-2.28}" ;;
  *)
    if [ -z "${INTENTIC_GLIBC:-}" ]; then
      # A clang from Nix names Nix's own loader while linking the system's C library, and the program dies before main.
      # lld by name: Blood asks for it only when the C driver is called clang, and GNU ld refuses the library a `blood test`
      # or `--dev` build links ("TLS definition in ... mismatches non-TLS reference", 0.0.19).
      [ "$link" = 1 ] || exec "$clang" "$@"
      exec "$clang" "$@" -fuse-ld=lld -Wl,--dynamic-linker=/lib64/ld-linux-x86-64.so.2
    fi
    zig="x86_64-linux-gnu.$INTENTIC_GLIBC"
    ;;
esac
# zig picks the linker and the libc from its own target name, and refuses these spellings of what it does anyway.
count=$#
while [ "$count" -gt 0 ]; do
  arg="$1"; shift; count=$((count - 1))
  case "$arg" in
    -- | --target=* | -march=* | -mcpu=* | -mtune=* | -fuse-ld=* | --sysroot=* | --gcc-toolchain=* | -[BL]*/musl-names/* | -Wl,--no-dependent-libraries | -Wl,--exclude-libs,* | -Wl,--push-state | -Wl,--pop-state | -Wl,-z,*pack-relative-relocs) ;;
    *) set -- "$@" "$arg" ;;
  esac
done
# What zig's own runtime is slow at, compiled once for each C library and each version of the file (linux_rt.c says what).
case "$link$zig" in
  1*linux*)
    here="$(dirname "$0")"
    rt="${BLOOD_HOME:-$HOME/.blood}/linux_rt/$(cksum < "$here/linux_rt.c" | cut -d' ' -f1)-$zig.o"
    if [ ! -f "$rt" ]; then
      memory=
      case "$zig" in *musl*) memory=-DINTENTIC_RT_MEMORY ;; esac
      mkdir -p "$(dirname "$rt")"
      # Without builtins, or the loop inside memset would itself become a call to memset.
      "$BLOOD_CC_ZIG" cc -target "$zig" -O2 -fno-builtin -fno-sanitize=undefined -fvisibility=hidden -ffunction-sections $memory -c "$here/linux_rt.c" -o "$rt.$$" && mv "$rt.$$" "$rt" || exit 1
    fi
    set -- "$rt" "$@"
    ;;
esac
# zig checks unoptimized C for undefined behaviour, with a runtime nothing links.
exec "$BLOOD_CC_ZIG" cc -target "$zig" -fno-sanitize=undefined "$@"
