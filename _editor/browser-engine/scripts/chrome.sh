#!/usr/bin/env bash
# BUILD THE BROWSER A SANDBOX HAS: the program `chrome`, of the very Chromium the engine is on, for x64 and for ARM. It
# cannot come out of the engine's own build: with CEF in it, Chrome's code calls into CEF's library. So it is a build of its
# own, without CEF, in the same parts (build.sh, whose `machine`, `save` and `restore` it shares, and `take` and `keep`).
#
#   chrome.sh fetch      the Chromium named CHROMIUM, configured
#   chrome.sh compile    compile until UNTIL_MINUTE after JOB_START; says status=running or status=finished
#   chrome.sh package    the browser as it goes out, one archive in ENGINE_OUT and its hash beside it
#
# ARCH is linux64 or linux-arm64, Google's names for them, which Playwright's folders have too. Both are compiled on x64.
# This file is all that decides what the build is: scripts/target.ts names a build after it.
set -euo pipefail

package="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
work="${ENGINE_WORK:?the folder to build in}"
src="$work/chromium/src"
out="$src/out/chrome"
export PATH="$work/depot_tools:$PATH" CCACHE_CONFIGPATH="$package/ccache.conf"

case "${ARCH:?linux64 or linux-arm64}" in
  linux64) cpu=x64 strip=strip ;;
  linux-arm64) cpu=arm64 strip=aarch64-linux-gnu-strip ;;
  *) echo "::error::no such ARCH: $ARCH" >&2 && exit 1 ;;
esac

say() {
  echo "$1"
  if [[ -n "${GITHUB_OUTPUT:-}" ]]; then echo "$1" >> "$GITHUB_OUTPUT"; fi
}

fail() {
  echo "::error::$*" >&2
  exit 1
}

# "For testing" is the browser Playwright drives: it never updates itself, takes an extension from the command line, and
# lets --disable-infobars take its notices away. Without Google's branding it is Chromium by name and icon. H.264 and AAC
# are the engine's own choice (target.ts), and so is a media library that can be replaced. Widevine is not in the
# archive: the browser fetches it from Google. Unbranded, Chromium also turns on every experiment its developers are
# testing, and a profile keeps their traces: off, as in Chrome. The last two are how it is compiled and not what: through
# ccache, which is told every header a file read (ccache.conf).
arguments() {
  cat << EOF
is_official_build = true
is_chrome_for_testing = true
disable_fieldtrial_testing_config = true
proprietary_codecs = true
ffmpeg_branding = "Chrome"
is_component_ffmpeg = true
enable_widevine = true
is_cfi = false
use_siso = false
symbol_level = 0
target_cpu = "$cpu"
cc_wrapper = "ccache"
system_headers_in_deps = true
EOF
}

fetch() {
  git clone --quiet https://chromium.googlesource.com/chromium/tools/depot_tools.git "$work/depot_tools"
  mkdir -p "$work/chromium"
  cat > "$work/chromium/.gclient" << EOF
solutions = [{
    'name': 'src',
    'url': 'https://chromium.googlesource.com/chromium/src.git@refs/tags/${CHROMIUM:?}',
    'managed': False,
    'custom_deps': {},
    'custom_vars': {'checkout_pgo_profiles': True},
}]
target_cpu = ['$cpu']
EOF
  (cd "$work/chromium" && gclient sync --nohooks --no-history)
  sudo "$src/build/install-build-deps.sh" --no-prompt --no-chromeos-fonts --no-arm --no-nacl
  (cd "$work/chromium" && gclient runhooks)
  mkdir -p "$out"
  arguments > "$out/args.gn"
  (cd "$src" && gn gen "$out" --fail-on-unused-args)
  decoders
}

# Whether H.264 and AAC would be decoded, asked before the hours it takes to find out by playing one.
decoders() {
  local codec
  for codec in h264dec 'aac/aacdec[a-z_]*'; do
    grep -rqE --include='*.ninja' "libavcodec/$codec\\.c" "$out/obj/third_party/ffmpeg" || fail "no decoder would be built from $codec"
  done
}

compile() {
  local minutes=$((${UNTIL_MINUTE:-285} - ($(date +%s) - ${JOB_START:?}) / 60)) code=0
  export DEPOT_TOOLS_UPDATE=0
  if ((minutes < 5)); then
    say status=running
    return
  fi
  # Ninja stops its own compilers on an interrupt and keeps what is finished.
  timeout --signal=INT --kill-after=10m "${minutes}m" "$src/third_party/ninja/ninja" -C "$out" chrome || code=$?
  case "$code" in
    0) say status=finished ;;
    124 | 137) say status=running ;;
    *) fail "the compile failed ($code)" ;;
  esac
}

# What Chromium's own archive of this program holds, by the list in its source, and the media library.
package() {
  local name="${NAME:?}-$ARCH" part library
  local made="$work/$name"
  sudo apt-get update -q
  sudo apt-get install -y -q binutils-aarch64-linux-gnu jq patchelf
  rm -rf "$made"
  mkdir -p "$made" "${ENGINE_OUT:?}"
  while read -r part; do
    # It works only as root's own, and the kernel's user namespaces do the same without it.
    [[ "$part" != chrome_sandbox ]] || continue
    (cd "$out" && cp -rL --parents "$part" "$made/") || fail "$part was not built"
  done < <(jq -r '.archive_datas[] | select(.files | index("chrome")) | (.files + .dirs)[]' "$src/infra/archive_config/linux-archive-rel.json")
  [[ -x "$made/chrome" ]] || fail "Chromium's list of what its archive holds names no chrome"
  cp "$out/libffmpeg.so" "$src/LICENSE" "$made/"
  rm -f "$made"/locales/*.info
  for library in "$made"/{chrome,chrome_crashpad_handler} "$made"/*.so "$made"/*.so.*; do
    "$strip" "$library"
  done
  # Chromium expects the media library in the system's folders. After `strip`, which can break a program patched so.
  patchelf --set-rpath '$ORIGIN' "$made/chrome"
  patchelf --print-needed "$made/chrome" | grep -x libffmpeg.so > /dev/null || fail "chrome has a media library of its own inside"
  chmod -R u=rwX,go=rX "$made"
  tar -C "$work" --sort=name --owner=0 --group=0 --numeric-owner -cf - "$name" | zstd -q -T0 --ultra -20 --long=26 -o "$ENGINE_OUT/$name.tar.zst"
  (cd "$ENGINE_OUT" && sha256sum "$name.tar.zst" > "$name.sha256")
  du -sh "$made" "$ENGINE_OUT/$name.tar.zst"
}

case "${1:-}" in
  fetch | compile | package) "$1" ;;
  *) fail "chrome.sh fetch|compile|package" ;;
esac
