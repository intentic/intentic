#!/usr/bin/env bash
# Installs the pinned Blood compiler and the linkers its cross-builds need, once per machine, and prints the
# environment to build with:  eval "$(_tools/blood/setup.sh)"
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=pins.env
. "$here/pins.env"
say() { echo "$*" >&2; }

root="${BLOOD_HOME:-$HOME/.blood}"
case "$(uname -sm)" in
  "Linux x86_64") host=linux-x86_64 sha=$BLOOD_SHA256_LINUX_X86_64 ;;
  "Linux aarch64") host=linux-arm64 sha=$BLOOD_SHA256_LINUX_ARM64 ;;
  *) say "error: this repository builds Blood on Linux x86-64 and arm64"; exit 1 ;;
esac
dir="$root/toolchains/v$BLOOD_VERSION"
if [ ! -s "$dir/std-store/sysroot.k2" ]; then
  mkdir -p "$root/toolchains"
  tmp="$(mktemp -d "$root/toolchains/.stage.XXXXXX")"
  trap 'chmod -R u+w "$tmp" 2>/dev/null || true; rm -rf "$tmp"' EXIT
  say "==> blood $BLOOD_VERSION ($host)"
  curl -fsSL --retry 5 --retry-all-errors -o "$tmp/blood.tar.gz" \
    "https://github.com/anomalyco/blood/releases/download/v$BLOOD_VERSION/blood-$BLOOD_VERSION-$host.tar.gz"
  # The pin, not the release's own checksum file: whoever can replace the archive can replace that file too.
  echo "$sha  $tmp/blood.tar.gz" | sha256sum -c --quiet - >&2
  mkdir "$tmp/out" && tar -xzf "$tmp/blood.tar.gz" -C "$tmp/out"
  # Two setups at once both unpack; the first rename wins and the other's copy is dropped.
  mv -T "$tmp/out" "$dir" 2>/dev/null || [ -s "$dir/std-store/sysroot.k2" ]
fi

# zig, which links for every Linux libc and for macOS from any host: the machine's own, else the pinned wheel.
zig="$(command -v zig || true)"
if [ -z "$zig" ]; then
  venv="$root/zig-venv"
  if [ ! -x "$venv/bin/python" ] || ! "$venv/bin/python" -c 'import ziglang' 2>/dev/null; then
    say "==> zig (the pinned wheel)"
    python3 -m venv "$venv"
    "$venv/bin/python" -m pip install --quiet --require-hashes -r "$here/../scripts/build/ziglang-requirements.txt" >&2
  fi
  zig="$("$venv/bin/python" -c 'import os, ziglang; print(os.path.join(os.path.dirname(ziglang.__file__), "zig"))')"
fi

# Blood refuses a musl build unless a sysroot holds these files, looks into each (since 0.0.22), hands the headers to every
# package's C and leaves the libc to the C driver. zig brings its own, so the headers are zig's, the libraries have
# nothing in them, and cc.sh takes their directory back out of the link.
musl="$root/musl-names"
for arch in x86_64 aarch64; do
  libs="$musl/usr/lib/$arch-linux-musl" headers="$musl/usr/include/$arch-linux-musl"
  [ ! -s "$libs/libm.a" ] || [ ! -f "$headers/stdlib.h" ] || continue
  from="$("$zig" env | sed -n 's/^.*lib_dir"\{0,1\} *[=:] *"\([^"]*\)".*$/\1/p' | head -1)/libc/include"
  [ -f "$from/generic-musl/stdlib.h" ] || { say "error: zig ($zig) has no musl headers in $from"; exit 1; }
  # Beside their place first: of two setups at once either's will do. libm.a, which is asked for above, goes last.
  mkdir -p "$libs" "$musl/usr/include"
  staged="$(mktemp -d "$musl/.stage.XXXXXX")"
  "$zig" cc -target "$arch-linux-musl" -x c -c /dev/null -o "$staged/crt1.o" >&2
  "$zig" ar rcs "$staged/libc.a" "$staged/crt1.o" >&2
  cp "$staged/crt1.o" "$staged/crti.o"
  cp "$staged/crt1.o" "$staged/crtn.o"
  printf '!<arch>\n' > "$staged/libm.a"
  mkdir "$staged/include"
  cp -r "$from/generic-musl/." "$from/$arch-linux-musl/." "$staged/include"
  chmod -R u+w,a+rX "$staged"
  mv -T "$staged/include" "$headers" 2>/dev/null || true
  for name in crt1.o crti.o crtn.o libc.a libm.a; do mv "$staged/$name" "$libs/$name"; done
  rm -rf "$staged"
done

# What Blood compiles is kept in the workspace's .blood. All of it can be made again, and this file says so to whatever
# keeps or copies a checkout (https://bford.info/cachedir).
cache="$(cd "$here/../.." && pwd)/.blood"
if [ ! -e "$cache/CACHEDIR.TAG" ]; then
  { mkdir -p "$cache" && echo "Signature: 8a477f597d28d172789f06886806bc55" > "$cache/CACHEDIR.TAG"; } \
    || say "note: $cache cannot be marked as a cache"
fi

# `blood` is a function because Blood left to itself keeps its store in the home (since 0.0.23), where it outlives its
# checkout. It takes one inside a checkout by `--db` alone (it refuses one BLOOD_DB names), and `--db` only from the verbs
# that open a store. CI names a folder in BLOOD_STORES: a checkout there is emptied by the next job.
# A test may take two minutes, not Blood's 30 s: the slowest here waits 15 s on a machine that does nothing else, and
# more on one that builds beside it.
cat <<ENV
export PATH="$dir:\$PATH"
export BLOOD_CC="$here/cc.sh"
export BLOOD_CC_ZIG="$zig"
export BLOOD_MOBILE="$root/mobile-$SQLITE_CRATE_VERSION-$ONIG_CRATE_VERSION-$SYNTECT_CRATE_VERSION"
export BLOOD_MUSL_SYSROOT="$musl"
export BLOOD_AWSLC="$root/awslc-$AWSLC_VERSION"
export BLOOD_NGTCP2="$root/ngtcp2-$NGTCP2_VERSION"
export BLOOD_X264="$root/x264-${X264_COMMIT:0:12}"
export BLOOD_OPENH264="$root/openh264-$OPENH264_VERSION"
export BLOOD_OPUS="$root/opus-$OPUS_VERSION"
export BLOOD_AOM="$root/aom-$AOM_VERSION"
export BLOOD_YUV="$root/libyuv-$YUV_VERSION"
export BLOOD_TEST_TIMEOUT_MS="\${BLOOD_TEST_TIMEOUT_MS:-120000}"
blood() {
  case "\${1:-}" in
    check | lint | test | build | run | bench | show | map | profile | load | rewrite)
      command blood --db "\${BLOOD_DB:-\${BLOOD_STORES:-$cache}/main}" "\$@" ;;
    *) command blood "\$@" ;;
  esac
}
ENV
