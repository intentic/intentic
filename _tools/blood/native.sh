# What the scripts that build a pinned C or C++ library for a Blood package share. Sourced, never run, after setup.sh's
# environment and with `set -euo pipefail`.
#
# A library has a directory of its own beside the compiler, outside the checkout, so every worktree on a machine shares
# one build: src/ is its source as released, include/ the headers its shim reads, lib/<target>/ the archive with the pin
# it was built from.

# native_source <directory> <url> <sha256> [tar options...]: unpacks a pinned archive into <directory>/src, once. A hash
# written `tar:<sha256>` is that of the tar inside, for a server that compresses on request and not always the same way.
native_source() {
  local root="$1" url="$2" sha="$3" tmp
  shift 3
  if [ "$(cat "$root/src/.pin" 2>/dev/null)" = "$sha" ]; then return; fi
  mkdir -p "$root"
  tmp="$(mktemp -d "$root/.stage.XXXXXX")"
  echo "==> $url" >&2
  curl -fsSL --retry 5 --retry-all-errors -o "$tmp/archive" "$url"
  case "$sha" in
    tar:*) gzip -dc "$tmp/archive" > "$tmp/tar" && mv "$tmp/tar" "$tmp/archive" ;;
  esac
  echo "${sha#tar:}  $tmp/archive" | sha256sum -c --quiet - >&2 || { rm -rf "$tmp"; return 1; }
  mkdir "$tmp/src"
  tar -xf "$tmp/archive" -C "$tmp/src" --strip-components=1 "$@"
  echo "$sha" > "$tmp/src/.pin"
  rm -rf "$root/src"
  mv -T "$tmp/src" "$root/src"
  rm -rf "$tmp"
}

# native_tools <target> <directory>: writes cc, c++, ar and ranlib for a target there, and names it in $NATIVE_TOOLS.
native_tools() {
  local target="$1" dir="$2" zig='' driver sdk
  case "$target" in
    linux-x64) zig=x86_64-linux-gnu.2.28 ;;
    linux-arm64) zig=aarch64-linux-gnu.2.28 ;;
    windows-x64) ;;
    *) echo "error: no native library is built for '$target'" >&2; return 2 ;;
  esac
  mkdir -p "$dir"
  for driver in cc c++; do
    if [ -n "$zig" ]; then
      # zig checks unoptimized C for undefined behaviour with a runtime nothing links.
      printf '#!/bin/sh\nexec "%s" %s -target %s -fno-sanitize=undefined "$@"\n' "$BLOOD_CC_ZIG" "$driver" "$zig" > "$dir/$driver"
    else
      sdk="${XWIN_CACHE_DIR:-$HOME/.cache/cargo-xwin}/xwin"
      [ -d "$sdk/crt" ] || { echo "error: no Windows SDK at $sdk: run any cargo xwin build once to fetch it" >&2; return 1; }
      # The C runtime is the one linked in, as cc.sh has it with INTENTIC_CRT=static. clang's own headers come first:
      # Microsoft's emmintrin.h only declares what its compiler knows by itself, and clang would call it as functions.
      cat > "$dir/$driver" <<SH
#!/bin/sh
exec clang$([ "$driver" = cc ] || echo ++) --target=x86_64-pc-windows-msvc -fms-runtime-lib=static \
  -isystem "$(clang -print-resource-dir)/include" -isystem "$sdk/crt/include" -isystem "$sdk/sdk/include/ucrt" -isystem "$sdk/sdk/include/um" -isystem "$sdk/sdk/include/shared" "\$@"
SH
    fi
  done
  printf '#!/bin/sh\nexec "%s" ar "$@"\n' "$BLOOD_CC_ZIG" > "$dir/ar"
  printf '#!/bin/sh\nexec "%s" ranlib "$@"\n' "$BLOOD_CC_ZIG" > "$dir/ranlib"
  chmod +x "$dir"/{cc,c++,ar,ranlib}
  export NATIVE_TOOLS="$dir"
}

# native_compile <directory> <flags...> -- <sources...>: compiles each source to an object there, several at once.
native_compile() {
  local out="$1" flags=()
  shift
  while [ "$1" != -- ]; do flags+=("$1"); shift; done
  shift
  mkdir -p "$out"
  # An object is named after its whole path: two folders of one library have files of the same name.
  printf '%s\0' "$@" | xargs -0 -P "${BLOOD_JOBS:-$(nproc)}" -I{} sh -c '
    source=$1 object=$2/$(echo "$1" | tr / _).o
    shift 2
    case "$source" in
      *.asm) exec nasm "$@" -o "$object" "$source" ;;
      *.c | *.S) exec "$NATIVE_TOOLS/cc" "$@" -c "$source" -o "$object" ;;
      *) exec "$NATIVE_TOOLS/c++" "$@" -c "$source" -o "$object" ;;
    esac' sh {} "$out" "${flags[@]}"
}

# native_archive <target> <name> <file> <objects...>: one static library, named as the target's linker looks for it.
native_archive() {
  local target="$1" name="$2" out="$3"
  shift 3
  case "$target" in
    windows-*) out="$out/$name.lib" ;;
    *) out="$out/lib$name.a" ;;
  esac
  rm -f "$out"
  "$NATIVE_TOOLS/ar" rcs "$out" "$@"
}
