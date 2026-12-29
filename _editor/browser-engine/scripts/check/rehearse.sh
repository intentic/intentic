#!/usr/bin/env bash
# A BUILD WITHOUT THE HOURS: build.sh and chrome.sh do all they do around compiling, on a Chromium of one source file. The
# last of their steps come after ten hours otherwise, and a mistake in one was found no sooner.
#
#   scripts/check/rehearse.sh
#
# For a machine `build.sh machine` has made ready, with a C compiler and python3. Not in it: `fetch`, and what CEF's own
# packaging does. ARM's program goes through the steps of x64's, with another `strip`.
set -euo pipefail

scripts="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
folder="$(mktemp -d)"
trap 'rm -rf "$folder"' EXIT

export ENGINE_WORK="$folder/work" ENGINE_STATE="$folder/state" ENGINE_OUT="$folder/out" ENGINE_COMPILED="$folder/compiled"
export GITHUB_OUTPUT="$folder/said" GITHUB_STEP_SUMMARY="$folder/summary"
export CCACHE_CONFIGPATH="$scripts/../ccache.conf" ARCH=linux64 JOB_START
src="$ENGINE_WORK/chromium/src"

fail() {
  echo "::error::$*" >&2
  exit 1
}

# One step of the build, which is to say this about itself where it says something.
step() {
  echo "== $1 $2"
  : > "$GITHUB_OUTPUT"
  "$scripts/$1" "$2"
  [[ "$(< "$GITHUB_OUTPUT")" == "${3:-}" ]] || fail "$1 $2 said '$(< "$GITHUB_OUTPUT")' and not '${3:-}'"
}

# The checkout as `fetch` leaves it, as far as the steps after it look, with a Ninja that compiles its one file.
checkout() {
  rm -rf "$ENGINE_WORK"
  mkdir -p "$src/third_party/ninja" "$1"
  echo 'int one(void) { return 1; }' > "$1/one.c"
  echo 'is_official_build = true' > "$1/args.gn"
  printf '%s\n' '#!/usr/bin/env bash' 'cd "$2" && ccache cc -MD -MF one.d -c one.c -o one.o' > "$src/third_party/ninja/ninja"
  chmod +x "$src/third_party/ninja/ninja"
}

library() {
  echo "const char *rehearsed(void) { return \"${2:-a library}\"; }" | cc -shared -fPIC -x c - -o "$1"
}

# What CEF's packaging makes, with these words in its library, and a stand-in for it that hands it over. Of thousands of
# files, as the real one is: the names of a few fit into a pipe whole, and a step that stops reading early gets away with it.
cef_package() {
  local cef="$folder/cef_binary_1_linux64"
  rm -rf "$cef"
  mkdir -p "$cef"/{Release,Resources,include,libcef_dll,cmake} "$src/cef/tools"
  library "$cef/Release/libcef.so" "$1"
  library "$cef/Release/libffmpeg.so"
  library "$cef/Release/libvulkan.so.1"
  echo '#define CEF_VERSION "1.2.3+chromium-1.2.3.4"' > "$cef/include/cef_version.h"
  touch "$cef"/{Resources/icudtl.dat,cmake/cef_macros.cmake,CMakeLists.txt,LICENSE.txt,CREDITS.html} "$cef"/libcef_dll/{1..5000}_wrapper.cc
  tar -C "$folder" -cjf "$folder/cef.tar.bz2" cef_binary_1_linux64/{Release,Resources,include,libcef_dll,cmake,CMakeLists.txt,LICENSE.txt,CREDITS.html}
  cat > "$src/cef/tools/make_distrib.py" << EOF
import shutil, sys
folder = next(word.split("=", 1)[1] for word in sys.argv if word.startswith("--output-dir="))
shutil.copy("$folder/cef.tar.bz2", folder + "/cef_binary_1_linux64_minimal.tar.bz2")
EOF
}

# What Chromium builds for `chrome`, which says a word its media library gives it, and its list of what goes out.
chrome_program() {
  local program='int puts(const char *); const char *rehearsed(void); int main(void) { return puts(rehearsed()) < 0; }' name
  mkdir -p "$src/infra/archive_config" "$out/locales"
  echo '{"archive_datas": [{"files": ["chrome", "chrome_crashpad_handler", "chrome_sandbox", "libvulkan.so.1"], "dirs": ["locales"]}]}' > "$src/infra/archive_config/linux-archive-rel.json"
  touch "$src/LICENSE" "$out"/locales/en-US.pak{,.info} "$out/chrome_sandbox"
  library "$out/libffmpeg.so" "the media library beside it"
  library "$out/libvulkan.so.1"
  for name in chrome chrome_crashpad_handler; do
    echo "$program" | cc -x c - -L"$out" -lffmpeg -o "$out/$name"
  done
}

# How many files the build took from an earlier one, of its one.
took() {
  local hits
  hits="$(ccache --print-stats | awk '$1 == "direct_cache_hit" { print $2 }')"
  [[ "$hits" == "$1" ]] || fail "it took $hits files from an earlier build, and not $1: $2"
}

unpack() {
  mkdir "$folder/$NAME"
  zstd -q -d --long=26 -c "$ENGINE_OUT/$1.tar.zst" | tar -xf - -C "$folder/$NAME" --strip-components=1
}

export NAME=browser-engine-rehearsed
out="$src/out/Release_GN_x64"
checkout "$out"
step build.sh take
JOB_START=0 step build.sh compile status=running
made="$(stat -c %y "$out/one.c")"
step build.sh save
[[ ! -e "$ENGINE_WORK/chromium" ]] || fail "save left the folder it packed"
step build.sh restore
[[ "$(stat -c %y "$out/one.c")" == "$made" ]] || fail "restore dated a file anew, and Ninja would compile it again"
JOB_START="$(date +%s)" step build.sh compile status=finished
took 0 "there was none"
step build.sh keep
cef_package "the engine"
step build.sh package
unpack "$NAME"
[[ -f "$folder/$NAME/libcef.so" && -f "$folder/$NAME/libffmpeg.so" && -f "$ENGINE_OUT/args.gn" ]] || fail "the engine's archive lacks a part"
cef_package "[OpenH264]"
[[ "$("$scripts/build.sh" package 2>&1 || true)" == *"OpenH264 is in the engine"* ]] || fail "an engine with a decoder that takes a licence was not stopped"

# The next version's build, with what this one left, and with that cut short on its way.
cp -r "$ENGINE_COMPILED" "$folder/cut"
truncate --size=20K "$folder/cut/compiled.tar"
checkout "$out"
step build.sh take
JOB_START="$(date +%s)" step build.sh compile status=finished
took 1 "an unchanged file was compiled again"
checkout "$out"
ENGINE_COMPILED="$folder/cut" step build.sh take
JOB_START="$(date +%s)" step build.sh compile status=finished

export NAME=chrome-rehearsed
out="$src/out/chrome"
checkout "$out"
JOB_START=0 step chrome.sh compile status=running
JOB_START="$(date +%s)" step chrome.sh compile status=finished
chrome_program
step chrome.sh package
unpack "$NAME-$ARCH"
[[ "$("$folder/$NAME/chrome")" == "the media library beside it" ]] || fail "chrome does not run where it is unpacked"
(cd "$ENGINE_OUT" && sha256sum --check --quiet "$NAME-$ARCH.sha256")

echo "Every step passes."
