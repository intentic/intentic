#!/usr/bin/env bash
# Builds AWS-LC's static libraries for each target named, from the pinned source, into $BLOOD_AWSLC/<target> (outside the
# checkout, so every worktree on a machine shares one build). Skips a target already built from this pin. The names carry
# `awslc` so no linker takes the system's OpenSSL for them.
#   _shared/awslc/build.sh linux-x64 [linux-arm64 linux-x64-musl linux-arm64-musl darwin-arm64 windows-x64 android-arm64]
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
[ $# -ge 1 ] || { sed -n '5p' "$0" >&2; exit 2; }
# shellcheck source=../../_tools/blood/pins.env
. "$here/../../_tools/blood/pins.env"
VERSION=$AWSLC_VERSION SHA256=$AWSLC_SHA256
eval "$("$here/../../_tools/blood/setup.sh")"

cache="$BLOOD_AWSLC"
if [ ! -f "$cache/src/CMakeLists.txt" ]; then
  mkdir -p "$cache"
  tmp="$(mktemp -d "$cache/.stage.XXXXXX")"
  trap 'rm -rf "$tmp"' EXIT
  echo "==> aws-lc $VERSION" >&2
  curl -fsSL --retry 5 --retry-all-errors -o "$tmp/src.tar.gz" "https://github.com/aws/aws-lc/archive/refs/tags/v$VERSION.tar.gz"
  echo "$SHA256  $tmp/src.tar.gz" | sha256sum -c --quiet -
  mkdir "$tmp/src"
  # The test vectors are most of the archive and build nothing here.
  tar -xzf "$tmp/src.tar.gz" -C "$tmp/src" --strip-components=1 --exclude='*/third_party/wycheproof_testvectors' \
    --exclude='*/third_party/vectors' --exclude='*/fuzz' --exclude='*/docs'
  mv -T "$tmp/src" "$cache/src" 2>/dev/null || [ -f "$cache/src/CMakeLists.txt" ]
fi
if ! command -v cmake >/dev/null || ! command -v ninja >/dev/null; then
  venv="$cache/cmake"
  [ -x "$venv/bin/ninja" ] || { python3 -m venv "$venv" && "$venv/bin/pip" install --quiet --require-hashes --only-binary :all: -r "$here/cmake-requirements.txt"; }
  PATH="$venv/bin:$PATH"
fi

for target in "$@"; do
  out="$cache/lib/$target"
  if [ "$(cat "$out/.pin" 2>/dev/null)" = "$SHA256" ]; then continue; fi
  echo "==> aws-lc for $target" >&2
  build="$cache/build-$target"
  mkdir -p "$build" "$out"
  zig=''
  flags=(-DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DBUILD_TESTING=OFF -DBUILD_TOOL=OFF -DDISABLE_GO=ON -DDISABLE_PERL=ON)
  case "$target" in
    linux-x64) zig=x86_64-linux-gnu.2.28 system=Linux cpu=x86_64 ;;
    linux-arm64) zig=aarch64-linux-gnu.2.28 system=Linux cpu=aarch64 ;;
    linux-x64-musl) zig=x86_64-linux-musl system=Linux cpu=x86_64 ;;
    linux-arm64-musl) zig=aarch64-linux-musl system=Linux cpu=aarch64 ;;
    darwin-x64) zig=x86_64-macos system=Darwin cpu=x86_64 ;;
    darwin-arm64) zig=aarch64-macos system=Darwin cpu=arm64 ;;
    windows-x64)
      # Without it AWS-LC would have to be built in C alone, slower and not fully constant-time (build-remoted.sh's rule).
      command -v nasm >/dev/null || { echo "error: nasm is required for windows-x64: install nasm and re-run." >&2; exit 1; }
      # Debian's clang leaves out clang-cl, which is clang by another name.
      if ! command -v clang-cl >/dev/null; then
        mkdir -p "$build/bin" && ln -sf "$(readlink -f "$(command -v clang)")" "$build/bin/clang-cl"
        PATH="$build/bin:$PATH"
      fi
      sdk="${XWIN_CACHE_DIR:-$HOME/.cache/cargo-xwin}/xwin"
      includes="/imsvc $sdk/crt/include /imsvc $sdk/sdk/include/ucrt /imsvc $sdk/sdk/include/um /imsvc $sdk/sdk/include/shared"
      flags+=(-DCMAKE_SYSTEM_NAME=Windows -DCMAKE_SYSTEM_PROCESSOR=AMD64 -DCMAKE_C_COMPILER=clang-cl -DCMAKE_CXX_COMPILER=clang-cl
        -DCMAKE_C_COMPILER_TARGET=x86_64-pc-windows-msvc -DCMAKE_CXX_COMPILER_TARGET=x86_64-pc-windows-msvc
        -DCMAKE_AR="$(command -v llvm-lib)" -DCMAKE_LINKER="$(command -v lld-link)" -DCMAKE_MT=true -DOPENSSL_NO_ASM=OFF
        -DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded
        -DCMAKE_C_FLAGS="$includes" -DCMAKE_CXX_FLAGS="$includes"
        -DCMAKE_EXE_LINKER_FLAGS="/libpath:$sdk/crt/lib/x86_64 /libpath:$sdk/sdk/lib/ucrt/x86_64 /libpath:$sdk/sdk/lib/um/x86_64") ;;
    android-arm64)
      flags+=(-DCMAKE_TOOLCHAIN_FILE="$ANDROID_NDK_HOME/build/cmake/android.toolchain.cmake" -DANDROID_ABI=arm64-v8a -DANDROID_PLATFORM=android-28) ;;
    *) echo "error: unknown target '$target'" >&2; exit 2 ;;
  esac
  if [[ "$target" == darwin-* ]]; then
    # CMake wants the first only to install, which nothing here does. jitterentropy includes the second without using it
    # (its clock is mach_time.h's), and zig carries macOS' C headers but no framework.
    flags+=(-DCMAKE_INSTALL_NAME_TOOL=/bin/true)
    mkdir -p "$build/frameworks/CoreServices" && : > "$build/frameworks/CoreServices/CoreServices.h"
  fi
  if [ -n "$zig" ]; then
    # zig builds unoptimized C with its undefined-behaviour checks, whose runtime nothing links (jitterentropy is -O0 on
    # purpose). It also refuses the one flag jitterentropy passes to the preprocessor by hand, and takes it spelled plainly.
    for driver in cc c++; do
      cat > "$build/$driver" <<SH
#!/bin/sh
for arg in "\$@"; do shift; [ "\$arg" = -Wp,-U_FORTIFY_SOURCE ] && arg=-U_FORTIFY_SOURCE; set -- "\$@" "\$arg"; done
exec "$BLOOD_CC_ZIG" $driver -target $zig -fno-sanitize=undefined -idirafter "$build/frameworks" "\$@"
SH
    done
    printf '#!/bin/sh\nexec "%s" ar "$@"\n' "$BLOOD_CC_ZIG" > "$build/ar"
    printf '#!/bin/sh\nexec "%s" ranlib "$@"\n' "$BLOOD_CC_ZIG" > "$build/ranlib"
    chmod +x "$build"/{cc,c++,ar,ranlib}
    flags+=(-DCMAKE_SYSTEM_NAME=$system -DCMAKE_SYSTEM_PROCESSOR=$cpu -DCMAKE_C_COMPILER="$build/cc" -DCMAKE_CXX_COMPILER="$build/c++"
      -DCMAKE_ASM_COMPILER="$build/cc" -DCMAKE_AR="$build/ar" -DCMAKE_RANLIB="$build/ranlib")
  fi
  cmake -G Ninja -S "$cache/src" -B "$build" "${flags[@]}" > "$build/cmake.log" 2>&1 || { tail -20 "$build/cmake.log" >&2; exit 1; }
  ninja -C "$build" -j "${AWSLC_JOBS:-$(nproc)}" crypto ssl > "$build/ninja.log" 2>&1 || { grep 'error:' "$build/ninja.log" | head -5 >&2; echo "error: aws-lc for $target; $build/ninja.log" >&2; exit 1; }
  if [ "$target" = windows-x64 ]; then
    cp "$build/crypto/crypto.lib" "$out/awslc_crypto.lib"; cp "$build/ssl/ssl.lib" "$out/awslc_ssl.lib"
  else
    cp "$build/crypto/libcrypto.a" "$out/libawslc_crypto.a"; cp "$build/ssl/libssl.a" "$out/libawslc_ssl.a"
  fi
  echo "$SHA256" > "$out/.pin"
  rm -rf "$build"
done
