#!/usr/bin/env bash
# Builds what the app's core links beside its own code, once per machine and target, into $BLOOD_MOBILE: SQLite and
# Oniguruma as static libraries, and the grammars that colour code. Each comes from the crate archive the Rust core pins
# in its Cargo.lock, so both cores run the same C and read the same grammars. Skips a target already built from these pins.
#   _editor/mobile-core/native.sh linux-x64 [linux-arm64 android-arm64]
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
[ $# -ge 1 ] || { sed -n '5p' "$0" >&2; exit 2; }
# shellcheck source=../../_tools/blood/pins.env
. "$here/../../_tools/blood/pins.env"
eval "$("$here/../../_tools/blood/setup.sh")"
root="$BLOOD_MOBILE"
pin="$SQLITE_CRATE_SHA256 $ONIG_CRATE_SHA256 $SYNTECT_CRATE_SHA256 $(sha256sum < "${BASH_SOURCE[0]}")"

if [ ! -s "$root/include/sqlite3.h" ]; then
  mkdir -p "$(dirname "$root")"
  tmp="$(mktemp -d "$(dirname "$root")/.stage.XXXXXX")"
  trap 'rm -rf "$tmp"' EXIT
  crate() { # name version sha256
    echo "==> $1 $2" >&2
    curl -fsSL --retry 3 -o "$tmp/$1.crate" "https://static.crates.io/crates/$1/$1-$2.crate"
    echo "$3  $tmp/$1.crate" | sha256sum -c --quiet -
    mkdir -p "$tmp/$1" && tar -xzf "$tmp/$1.crate" -C "$tmp/$1" --strip-components=1
  }
  crate libsqlite3-sys "$SQLITE_CRATE_VERSION" "$SQLITE_CRATE_SHA256"
  crate onig_sys "$ONIG_CRATE_VERSION" "$ONIG_CRATE_SHA256"
  crate syntect "$SYNTECT_CRATE_VERSION" "$SYNTECT_CRATE_SHA256"
  mkdir -p "$tmp/out/include" "$tmp/out/src"
  cp "$tmp/libsqlite3-sys/sqlite3/sqlite3.h" "$tmp/onig_sys/oniguruma/src/oniguruma.h" "$tmp/out/include/"
  cp "$tmp/libsqlite3-sys/sqlite3/sqlite3.c" "$tmp/syntect/assets/default_newlines.packdump" "$tmp/out/src/"
  cp -r "$tmp/onig_sys/oniguruma/src" "$tmp/out/src/onig"
  # What the crate's build script writes for a 64-bit Unix, which is every target here.
  cat > "$tmp/out/src/onig/config.h" <<'H'
#define STDC_HEADERS 1
#define HAVE_ALLOCA_H 1
#define HAVE_INTTYPES_H 1
#define HAVE_LIMITS_H 1
#define HAVE_STDARG_H 1
#define HAVE_STDLIB_H 1
#define HAVE_STRING_H 1
#define HAVE_SYS_TIME_H 1
#define HAVE_SYS_TYPES_H 1
#define HAVE_UNISTD_H 1
#define SIZEOF_INT 4
#define SIZEOF_LONG 8
#define SIZEOF_LONG_LONG 8
#define SIZEOF_SHORT 2
#define SIZEOF_VOIDP 8
H
  # Two setups at once both unpack; the first rename wins and the other's copy is dropped.
  mv -T "$tmp/out" "$root" 2>/dev/null || [ -s "$root/include/sqlite3.h" ]
fi

# The core keeps one connection behind one lock and stores small text; what it never calls is left out.
SQLITE=(-DSQLITE_THREADSAFE=1 -DSQLITE_DEFAULT_FOREIGN_KEYS=1 -DSQLITE_DEFAULT_MEMSTATUS=0 -DSQLITE_DQS=0
  -DSQLITE_LIKE_DOESNT_MATCH_BLOBS -DSQLITE_OMIT_AUTOINIT -DSQLITE_OMIT_DEPRECATED -DSQLITE_OMIT_LOAD_EXTENSION
  -DSQLITE_OMIT_SHARED_CACHE -DSQLITE_OMIT_TRACE -DSQLITE_ENABLE_API_ARMOR -DHAVE_USLEEP=1 -DHAVE_ISNAN)
ONIG="regexec regerror regparse regext regcomp reggnu regenc regsyntax regtrav regversion st onig_init unicode ascii utf8
  utf16_be utf16_le utf32_be utf32_le euc_jp sjis iso8859_1 iso8859_2 iso8859_3 iso8859_4 iso8859_5 iso8859_6 iso8859_7
  iso8859_8 iso8859_9 iso8859_10 iso8859_11 iso8859_13 iso8859_14 iso8859_15 iso8859_16 euc_tw euc_kr big5 gb18030 koi8_r
  cp1251 euc_jp_prop sjis_prop unicode_unfold_key unicode_fold1_key unicode_fold2_key unicode_fold3_key"

for target in "$@"; do
  out="$root/lib/$target"
  if [ "$(cat "$out/.pin" 2>/dev/null)" = "$pin" ]; then continue; fi
  echo "==> sqlite and oniguruma for $target" >&2
  case "$target" in
    linux-x64) cc=("$BLOOD_CC_ZIG" cc -target x86_64-linux-gnu.2.28) ar=("$BLOOD_CC_ZIG" ar) ;;
    linux-arm64) cc=("$BLOOD_CC_ZIG" cc -target aarch64-linux-gnu.2.28) ar=("$BLOOD_CC_ZIG" ar) ;;
    # The app's own floor (minSdk 26).
    android-arm64)
      ndk="$ANDROID_NDK_HOME/toolchains/llvm/prebuilt/linux-x86_64/bin"
      cc=("$ndk/clang" --target=aarch64-linux-android26) ar=("$ndk/llvm-ar") ;;
    *) echo "error: unknown target '$target'" >&2; exit 2 ;;
  esac
  mkdir -p "$out"
  build="$(mktemp -d "$out/.build.XXXXXX")"
  c() { "${cc[@]}" -c -O2 -fPIC -fvisibility=hidden -fno-sanitize=undefined -w "$@"; }
  jobs=()
  c "${SQLITE[@]}" -o "$build/sqlite3.o" "$root/src/sqlite3.c" & jobs+=($!)
  # shellcheck disable=SC2086 # one word per file
  printf '%s\n' $ONIG | xargs -P 6 -I{} "${cc[@]}" -c -O2 -fPIC -fvisibility=hidden -fno-sanitize=undefined -w \
    -I "$root/src/onig" -o "$build/onig_{}.o" "$root/src/onig/{}.c"
  cat > "$build/grammars.S" <<S
.section .rodata
.global itm_grammars_start
.hidden itm_grammars_start
.balign 16
itm_grammars_start:
.incbin "$root/src/default_newlines.packdump"
.global itm_grammars_end
.hidden itm_grammars_end
itm_grammars_end:
.section .note.GNU-stack,"",%progbits
S
  c -o "$build/grammars.o" "$build/grammars.S"
  wait "${jobs[@]}"
  rm -f "$build/libmobile_native.a"
  "${ar[@]}" rcs "$build/libmobile_native.a" "$build"/*.o
  mv "$build/libmobile_native.a" "$out/libmobile_native.a"
  rm -rf "$build"
  echo "$pin" > "$out/.pin"
done
