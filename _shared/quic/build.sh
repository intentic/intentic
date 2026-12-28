#!/usr/bin/env bash
# Builds ngtcp2 and its AWS-LC backend as static libraries for each target named, from the pinned release, into
# $BLOOD_NGTCP2/lib/<target> (outside the checkout, so every worktree on a machine shares one build). Skips a target
# already built from this pin.
#   _shared/quic/build.sh linux-x64 [linux-arm64 linux-x64-musl linux-arm64-musl]
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
[ $# -ge 1 ] || { sed -n '5p' "$0" >&2; exit 2; }
# shellcheck source=../../_tools/blood/pins.env
. "$here/../../_tools/blood/pins.env"
eval "$("$here/../../_tools/blood/setup.sh")"
"$here/../awslc/build.sh" "$@"

cache="$BLOOD_NGTCP2"
if [ ! -f "$cache/src/lib/ngtcp2_conn.c" ]; then
  mkdir -p "$cache"
  tmp="$(mktemp -d "$cache/.stage.XXXXXX")"
  trap 'rm -rf "$tmp"' EXIT
  echo "==> ngtcp2 $NGTCP2_VERSION" >&2
  curl -fsSL --retry 5 --retry-all-errors -o "$tmp/src.tar.xz" \
    "https://github.com/ngtcp2/ngtcp2/releases/download/v$NGTCP2_VERSION/ngtcp2-$NGTCP2_VERSION.tar.xz"
  echo "$NGTCP2_SHA256  $tmp/src.tar.xz" | sha256sum -c --quiet -
  mkdir "$tmp/src"
  tar -xJf "$tmp/src.tar.xz" -C "$tmp/src" --strip-components=1 --exclude='*/third-party' --exclude='*/examples' \
    --exclude='*/doc' --exclude='*/tests'
  mv -T "$tmp/src" "$cache/src" 2>/dev/null || [ -f "$cache/src/lib/ngtcp2_conn.c" ]
fi

# The pin covers how it is built as well: a change to this file, or to the one of ours in the archive, rebuilds.
pin="$NGTCP2_SHA256 $AWSLC_SHA256 $(cat "$here/build.sh" "$here/shim/delivered.c" | sha256sum | cut -d' ' -f1)"
for target in "$@"; do
  out="$cache/lib/$target"
  if [ "$(cat "$out/.pin" 2>/dev/null)" = "$pin" ]; then continue; fi
  case "$target" in
    linux-x64) zig=x86_64-linux-gnu.2.28 ;;
    linux-arm64) zig=aarch64-linux-gnu.2.28 ;;
    linux-x64-musl) zig=x86_64-linux-musl ;;
    linux-arm64-musl) zig=aarch64-linux-musl ;;
    *) echo "error: nothing of ours speaks QUIC on '$target'" >&2; exit 2 ;;
  esac
  echo "==> ngtcp2 for $target" >&2
  mkdir -p "$out"
  build="$(mktemp -d "$cache/build-$target.XXXXXX")"
  # What its configure script finds on Linux with either C library. Its asserts stay in: a broken invariant ends the
  # process rather than going on with a connection's state in pieces. zig checks unoptimized C for undefined behaviour
  # with a runtime nothing links, hence the last flag.
  flags=(-std=gnu11 -O2 -g0 -fPIC -fvisibility=hidden -fno-sanitize=undefined -DNGTCP2_STATICLIB
    -DHAVE_ARPA_INET_H=1 -DHAVE_NETINET_IN_H=1 -DHAVE_NETINET_IP_H=1 -DHAVE_UNISTD_H=1 -DHAVE_ENDIAN_H=1
    -DHAVE_BYTESWAP_H=1 -DHAVE_DECL_BE64TOH=1 -DHAVE_DECL_BSWAP_64=1 -DHAVE_EXPLICIT_BZERO=1
    -I"$cache/src/lib/includes" -I"$cache/src/crypto/includes" -I"$cache/src/lib" -I"$cache/src/crypto"
    -isystem "$BLOOD_AWSLC/src/include")
  for source in "$cache"/src/lib/*.c "$cache"/src/crypto/shared.c "$cache"/src/crypto/boringssl/boringssl.c \
    "$here/shim/delivered.c"; do
    printf '%s\0' "$source"
  done | xargs -0 -P "${NGTCP2_JOBS:-$(nproc)}" -I{} sh -c \
    'source=$1; build=$2; shift 2; exec "$@" -c "$source" -o "$build/$(basename "$source" .c).o"' \
    sh {} "$build" "$BLOOD_CC_ZIG" cc -target "$zig" "${flags[@]}"
  rm -f "$build/lib.a"
  # One archive for the transport and its cryptography: nothing links one without the other.
  "$BLOOD_CC_ZIG" ar rcs "$build/lib.a" "$build"/*.o
  mv "$build/lib.a" "$out/libngtcp2_awslc.a"
  rm -rf "$build"
  echo "$pin" > "$out/.pin"
done
