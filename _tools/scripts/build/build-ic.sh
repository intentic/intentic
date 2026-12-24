#!/usr/bin/env bash
# Cross-build explicitly requested ic targets into _hosts/ic/dist-bin/ic-<os>-<arch>[.exe]; --version stamps release builds.
# Linux is static musl and Windows carries its C runtime. All of them are Blood (_tools/blood/build.sh) but darwin-x64:
# Blood cannot build for Intel Macs yet (https://github.com/anomalyco/blood/issues/179), so that one is the Rust ic of
# _hosts/ic/Cargo.toml, through cargo-zigbuild.
# Unstamped builds report the source sentinel 0.0.0. Do not publish targets the setup cards cannot support.
set -euo pipefail
. "$(dirname "$0")/../lib/repo-root.sh"
. "$(dirname "$0")/../lib/blood-version.sh"
cd "$(repo_root)"

# THE VERSION THE BINARY WILL REPORT. Compiled in, because the artifact is one binary with no package.json beside it.
# Absent leaves the 0.0.0 sentinel, which is what a working-tree build should say it is.
VERSION="0.0.0"
if [ "${1:-}" = "--version" ]; then
  VERSION="${2:?usage: build-ic.sh [--version <v>] <target>...}"
  shift 2
fi
[ $# -ge 1 ] || { echo "usage: build-ic.sh [--version <v>] <target>... (linux-x64 linux-arm64 windows-x64 darwin-x64 darwin-arm64)" >&2; exit 2; }
stamp_version _hosts/ic/src/version.blood "$VERSION"

OUT="_hosts/ic/dist-bin"
mkdir -p "$OUT"

# The Rust ic for Intel Macs. main.rs reads its version from IC_VERSION with `option_env!`.
rust_ic() {
  local triple="$1" out="$2" manifest="_hosts/ic/Cargo.toml"
  command -v cargo >/dev/null 2>&1 || { echo "error: cargo (rustup) is required — https://rustup.rs" >&2; return 1; }
  command -v cargo-zigbuild >/dev/null 2>&1 || cargo install --locked cargo-zigbuild
  rustup target add "$triple" >/dev/null
  # Drop this crate's cached units first: Cargo's mtime freshness can reuse another checkout's binary from a
  # CARGO_TARGET_DIR they share, and ship stale ic commands. Dependency units stay cached.
  cargo clean --manifest-path "$manifest" --release --target "$triple" -p ic
  # zig as setup.sh found or installed it: the xcrun SDK warning is expected, since zig brings its own libSystem stub.
  PATH="$(dirname "$BLOOD_CC_ZIG"):$PATH" IC_VERSION="$VERSION" \
    cargo zigbuild --manifest-path "$manifest" --release --target "$triple"
  cp "${CARGO_TARGET_DIR:-_hosts/ic/target}/$triple/release/ic" "$out"
}

built=" "
for target in "$@"; do
  case "$target" in
    linux-x64) name="ic-linux-amd64" ;;
    linux-arm64) name="ic-linux-arm64" ;;
    darwin-x64) name="ic-darwin-amd64" ;;
    darwin-arm64) name="ic-darwin-arm64" ;;
    windows-x64) name="ic-windows-amd64.exe" ;;
    *) echo "error: unknown target '$target'" >&2; exit 2 ;;
  esac
  echo "==> ic for $target"
  case "$target" in
    darwin-x64)
      eval "$(_tools/blood/setup.sh)"
      rust_ic x86_64-apple-darwin "$OUT/$name"
      ;;
    linux-*) _tools/blood/build.sh "$target-musl" ic.main "$OUT/$name" ;;
    *) _tools/blood/build.sh "$target" ic.main "$OUT/$name" ;;
  esac
  built+="$name "
  # SIGNED LIKE THE INSTALLER, because it is downloaded like one. Every shim fetches this binary from a
  # GitHub release and runs it, so it arrives on a user's PC carrying the mark-of-the-web and gets the same
  # SmartScreen and Defender scrutiny the .exe installer does — and it runs at the most fragile moment of the
  # whole flow, before anything else has worked. Does nothing when signing is not configured.
  case "$target" in
    windows-*) bash "$(dirname "$0")/sign-windows.sh" "$OUT/$name" ;;
  esac
done

# …and prove the stamp landed, by ASKING one of the binaries just built. A stamp that silently stops landing produces a
# binary that builds, ships, is downloaded by every connect one-liner and reports 0.0.0 forever, which is invisible
# everywhere except a user being asked which build they have. Only the runner's own os/arch can be executed here.
native_os="$(uname -s | tr '[:upper:]' '[:lower:]')"
native_arch="$(uname -m)"
case "$native_arch" in
  x86_64 | amd64) native_arch=amd64 ;;
  arm64 | aarch64) native_arch=arm64 ;;
esac
native="$OUT/ic-${native_os}-${native_arch}"
if [[ "$built" != *" ${native##*/} "* ]]; then
  echo "note: no ic-${native_os}-${native_arch} in this build — version stamp not verified on this runner." >&2
elif [ "$("$native" --version)" != "ic $VERSION" ]; then
  echo "error: ic was stamped $VERSION but reports '$("$native" --version)'." >&2
  exit 1
else
  echo "ic: version stamp verified ($VERSION)"
fi

echo "==> ic binaries in $OUT:"
ls -l "$OUT"
