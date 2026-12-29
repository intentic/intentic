#!/usr/bin/env bash
# BUILD THE ENGINE, IN PARTS. A build takes longer than the six hours a GitHub job may run, so a part compiles until its
# time is up, packs everything it has into one archive, and the next part unpacks it and goes on
# (.github/workflows/browser-engine.yml). The idea is vetra-browser/cef-builds' (MIT, Copyright (c) 2026 Vetra).
#
#   build.sh machine     free the disk and install what a build needs (a throwaway machine only)
#   build.sh patches     CEF's branch with our patches on it, and nothing else: do they still fit?
#   build.sh fetch       that, with the Chromium named by scripts/target.ts under it, configured
#   build.sh take        what the builds before compiled, out of ENGINE_COMPILED, for ccache to look in (ccache.conf)
#   build.sh compile     compile until UNTIL_MINUTE after JOB_START; says status=running or status=finished
#   build.sh save        pack the work folder into ENGINE_STATE, emptying it as it goes
#   build.sh restore     the other way round
#   build.sh keep        what this build compiled or took, into ENGINE_COMPILED for the next one
#   build.sh package     the engine as it goes out (engine.sh), one archive in ENGINE_OUT
#
# The names scripts/target.ts prints come in as the environment: CHROMIUM, CEF_BRANCH, CEF_COMMIT, GN_DEFINES, NAME.
set -euo pipefail

package="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
work="${ENGINE_WORK:?the folder to build in}"
ours="$work/cef-ours"
src="$work/chromium/src"
config=Release_GN_x64
out="$src/out/$config"
export PATH="$work/depot_tools:$PATH" CCACHE_CONFIGPATH="$package/ccache.conf"

say() {
  echo "$1"
  if [[ -n "${GITHUB_OUTPUT:-}" ]]; then echo "$1" >> "$GITHUB_OUTPUT"; fi
}

fail() {
  echo "::error::$*" >&2
  exit 1
}

machine() {
  sudo rm -rf /usr/local/lib/android /usr/share/dotnet /usr/share/swift /opt/ghc /usr/local/.ghcup /opt/hostedtoolcache/CodeQL
  sudo mkdir -p "$work"
  sudo chown "$(id -u):$(id -g)" "$work"
  compiler_cache
  df -h "$work"
}

# Not Ubuntu's, which knows nothing of the module Chromium reads its headers as and would hand back what was compiled with
# another. Not the static one of its own either: it reads the compiler and the profile, half a gigabyte, anew for every file.
compiler_cache() {
  local name=ccache-4.14.4-linux-x86_64-glibc sha256=dbc51b98cf6813a9c46b410d1859a010043a20e161f762e483079f87af6f34ba archive
  archive="$(mktemp)"
  curl -sSfL --retry 5 --retry-all-errors -o "$archive" "https://github.com/ccache/ccache/releases/download/v4.14.4/$name.tar.xz"
  echo "$sha256  $archive" | sha256sum --check --quiet
  sudo tar -xJf "$archive" -C /usr/local/bin --strip-components=1 "$name/ccache"
  rm -f "$archive"
}

# Chromium's own list of system packages. It comes with the sources, so it runs after them.
packages() {
  sudo "$src/build/install-build-deps.sh" --no-prompt --no-chromeos-fonts --no-arm --no-nacl
}

# Our CEF is CEF's branch with our patches as commits on it, in a repository of its own that CEF's updater clones like
# any other. A patch that no longer fits stops the build here, before anything large is downloaded.
patches() {
  local patch
  git clone --quiet --branch "${CEF_BRANCH:?}" https://github.com/chromiumembedded/cef.git "$ours"
  git -C "$ours" checkout --quiet -B "$CEF_BRANCH" "${CEF_COMMIT:?}"
  for patch in "$package"/patches/*.patch; do
    git -C "$ours" -c user.name=intentic -c user.email=agent@intentic.dev am --quiet --committer-date-is-author-date "$patch" ||
      fail "$(basename "$patch") no longer fits CEF $CEF_COMMIT: redo it, or delete it if CEF has the change."
  done
}

fetch() {
  patches
  python3 "$ours/tools/automate/automate-git.py" \
    --download-dir="$work" --depot-tools-dir="$work/depot_tools" \
    --url="$ours" --branch="$CEF_BRANCH" --checkout="$(git -C "$ours" rev-parse HEAD)" \
    --chromium-checkout="refs/tags/${CHROMIUM:?}" --no-chromium-history --with-pgo-profiles \
    --x64-build --no-debug-build --no-build --no-distrib
  packages
  configure
}

configure() {
  (cd "$src/cef" && CEF_ENABLE_AMD64=1 CEF_INSTALL_SYSROOT=amd64 GN_DEFINES="${GN_DEFINES:?}" GN_OUT_CONFIGS="$config" python3 tools/gclient_hook.py)
  licences
}

# Whether anything that takes a licence would be in it, asked before the hours it takes to build. One that is always built
# shows that the look finds what is there.
licences() {
  local ffmpeg="$out/obj/third_party/ffmpeg" found
  grep -rqE --include='*.ninja' 'libavcodec/(opus/dec|libopusdec|vorbisdec)[a-z_]*\.c' "$ffmpeg" || fail "ffmpeg's files are not where they were: $ffmpeg"
  # AAC-LC is what is left of ffmpeg's decoder without these, and of H.264 there is the parser and the way to Cisco's file.
  found="$(grep -rhoE --include='*.ninja' 'libavcodec/(h264dec|h264_(cabac|cavlc|mb|slice)|hevc/[a-z_]+|hevcdec|aacsbr[a-z_]*|aacps[a-z_]*|aac/aacdec_usac[a-z0-9_]*)\.c' "$ffmpeg" | sort -u | paste -sd' ' || true)"
  [[ -z "$found" ]] || fail "each copy would take a licence for $found"
  grep -rqF --include='*.ninja' 'libavcodec/libopenh264dec.c' "$ffmpeg" || fail "nothing would load Cisco's decoder"
}

# None, or one that does not unpack, and this build compiles everything: hours, and nothing else. An entry that is damaged
# inside ccache finds by its checksum.
take() {
  local archive="${ENGINE_COMPILED:?}/compiled.tar"
  if [[ ! -f "$archive" ]]; then
    echo "Nothing from an earlier build: this one compiles everything."
  elif ! tar -C "$work" -xf "$archive" || ! ccache --zero-stats; then
    echo "::warning::What earlier builds compiled does not unpack: this one compiles everything."
    rm -rf "$work/ccache"
  fi
  rm -rf "$ENGINE_COMPILED"
}

compile() {
  local minutes=$((${UNTIL_MINUTE:-285} - ($(date +%s) - ${JOB_START:?}) / 60)) code=0
  export DEPOT_TOOLS_UPDATE=0
  if ((minutes < 5)); then
    say status=running
    return
  fi
  # Ninja stops its own compilers on an interrupt and keeps what is finished.
  timeout --signal=INT --kill-after=10m "${minutes}m" "$src/third_party/ninja/ninja" -C "$out" cefsimple chrome_sandbox || code=$?
  case "$code" in
    0) say status=finished ;;
    124 | 137) say status=running ;;
    *) fail "the compile failed ($code)" ;;
  esac
}

# File times to the nanosecond (posix), or Ninja would compile everything again. Pieces of 1 GB, each deleted once it is
# read, so the disk never holds the archive and the folder in full together. What is in the folder is named, not the folder
# itself: tar removes what it is named, and the folder's parent is not ours to change.
save() {
  mkdir -p "${ENGINE_STATE:?}"
  (cd "$work" && shopt -s dotglob && tar --format=posix --remove-files -cf - -- *) | zstd -q -T0 -3 --long=27 | split -b 1024m - "$ENGINE_STATE/part-"
  du -sh "$ENGINE_STATE"
}

restore() {
  local part
  mkdir -p "$work"
  for part in "${ENGINE_STATE:?}"/part-*; do
    cat "$part"
    rm -f "$part"
  done | zstd -q -d --long=27 | tar -C "$work" -xf -
  [[ ! -f "$src/build/install-build-deps.sh" ]] || packages
}

# Without what no build has used for three days, which is a version gone by: a build that failed and went on the next night
# is younger. The folder empties as the archive grows, as in save.
keep() {
  mkdir -p "${ENGINE_COMPILED:?}"
  ccache --evict-older-than 3d
  # How much was taken, where the run's page shows it.
  printf '%s\n' '```' "$(ccache --show-stats)" '```' | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"
  tar -C "$work" --remove-files -cf "$ENGINE_COMPILED/compiled.tar" ccache
  du -sh "$ENGINE_COMPILED"
}

package() {
  local made
  mkdir -p "${ENGINE_OUT:?}" "$work/distrib"
  (cd "$src/cef/tools" && CEF_ARCHIVE_FORMAT=tar.bz2 python3 make_distrib.py --output-dir="$work/distrib" --ninja-build --x64-build --minimal --no-symbols --no-docs)
  made="$(find "$work/distrib" -maxdepth 1 -name '*_minimal.tar.bz2')"
  [[ -f "$made" ]] || fail "CEF packaged nothing"
  # Not grep -q: it stops reading at the first match, tar fails on the closed pipe, and pipefail calls that not found.
  tar -tjf "$made" | grep '/Release/libffmpeg.so$' > /dev/null || fail "libffmpeg.so is not in the engine"
  mkdir -p "$work/packed"
  tar -xjf "$made" -C "$work/packed" --strip-components=1
  # Cisco's own words in it, which would be a build of it that is not Cisco's.
  ! LC_ALL=C grep -aqF '[OpenH264]' "$work/packed/Release/libcef.so" || fail "OpenH264 is in the engine, and each copy would take a licence"
  "$package/scripts/engine.sh" "$work/packed" "$work/$NAME"
  # A window of 64 MB, which is as far back as the app that unpacks it looks.
  tar -C "$work" --sort=name --owner=0 --group=0 --numeric-owner -cf - "$NAME" | zstd -q -T0 --ultra -20 --long=26 -o "$ENGINE_OUT/$NAME.tar.zst"
  cp "$out/args.gn" "$ENGINE_OUT/args.gn"
}

case "${1:-}" in
  machine | patches | fetch | take | compile | save | restore | keep | package) "$1" ;;
  *) fail "build.sh machine|patches|fetch|take|compile|save|restore|keep|package" ;;
esac
