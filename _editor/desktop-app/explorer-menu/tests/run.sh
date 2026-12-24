#!/usr/bin/env bash
# Runs the DLL under Wine: surrogate.c asks its menu entry what Explorer asks, install.c has it register and unregister on a
# Windows whose packaging and deployment are stood in for. What they print has to be surrogate.txt and install.txt.
#   tests/run.sh <intentic_explorer_menu.dll>            compare
#   tests/run.sh <intentic_explorer_menu.dll> <folder>   write what they print to that folder instead
# Needs wine, and what a Blood build for Windows needs (_tools/blood/setup.sh). Its files stay in $WORK for the next run.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
[ $# -ge 1 ] || { sed -n '4,5p' "$0" >&2; exit 2; }
dll="$(realpath "$1")" into="${2:-}"
WORK="${WORK:-${TMPDIR:-/tmp}/intentic-explorer-menu}"
target=x86_64-pc-windows-msvc
eval "$("$here/../../../../_tools/blood/setup.sh")"
export INTENTIC_CRT=static WINEPREFIX="$WORK/prefix" WINEDEBUG=-all WINEDLLOVERRIDES="winedbg.exe=d;mscoree,mshtml="
mkdir -p "$WORK"

for name in app surrogate install stand_ins; do
  "$BLOOD_CC" -c --target=$target -std=c11 -Wall -Wextra -Werror -O2 -fms-runtime-lib=static "$here/$name.c" -o "$WORK/$name.o" &
done
for _ in 1 2 3 4; do wait -n; done
link() { "$BLOOD_CC" --target=$target -fuse-ld=lld -fms-runtime-lib=static -o "$WORK/$1.exe" "$WORK/$1.o" "${@:2}"; }
link app -lshell32 -Wl,/subsystem:windows -Wl,/entry:wmainCRTStartup
link surrogate -lole32 -lshell32 -lshlwapi -luser32 -luuid
link install "$WORK/stand_ins.o" -ladvapi32 -lcrypt32 -lole32 -loleaut32 -lruntimeobject -lshell32 -lshlwapi -luuid

[ -d "$WINEPREFIX" ] || wineboot -i >/dev/null 2>&1
# The same folder every time: how many files fit one command line depends on how long the app's own path is.
folder="$WINEPREFIX/drive_c/Program Files/Intentic test"
rm -rf "$folder"
mkdir -p "$folder"
cp "$dll" "$folder/intentic_explorer_menu.dll"
cp "$WORK/app.exe" "$folder/intentic-desktop.exe"

failed=0
for name in surrogate install; do
  code=0
  timeout 90 wine "$WORK/$name.exe" 'C:\Program Files\Intentic test\intentic_explorer_menu.dll' > "$WORK/$name.raw" 2>/dev/null </dev/null || code=$?
  { tr -d '\r' < "$WORK/$name.raw"; echo "exit $code"; } > "$WORK/$name.txt"
  if [ -n "$into" ]; then
    mkdir -p "$into" && cp "$WORK/$name.txt" "$into/$name.txt"
  elif ! diff -u "$here/$name.txt" "$WORK/$name.txt"; then
    failed=1
  fi
done
[ "$failed" = 0 ] || { echo "FAILED: the DLL answers otherwise than tests/*.txt say" >&2; exit 1; }
[ -n "$into" ] || echo "ok: surrogate.txt and install.txt, line for line"
