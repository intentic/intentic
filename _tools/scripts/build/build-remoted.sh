#!/usr/bin/env bash
# Cross-build intentic-remoted (_devices/remoted, Blood): the daemon that serves people's terminals and screens on one
# of the owner's computers, downloaded beside intentic-machine by the agent the first time a sandbox turns remote access
# on, and checked against the release's signed SHA256SUMS like the launcher and the keyring.
#
#   bash _tools/scripts/build/build-remoted.sh [--version <v>] linux-x64 linux-arm64 windows-x64
#
# The targets are the platforms the machine agent ships for that remoted serves: Windows (ConPTY) and Linux (openpty).
# macOS is left out until remoted has a screen there to serve. Linux is glibc 2.28 and later (Debian 10, Ubuntu 18.10,
# RHEL 8), linking only libc: a static musl binary cannot dlopen, and remoted opens the GPU's and the desktop's libraries
# at run time (NVENC's libcuda, VA-API's libva, PipeWire's libpipewire) so the one binary runs with or without them. The
# machine agent that downloads it is a glibc program already (bun's linux target), so no musl-only system loses a remoted
# it could run.
#
# Artifacts land in _devices/remoted/dist-bin/ as intentic-remoted-<os>-<arch>[.exe], from where publish-github.sh
# attaches them to the GitHub Release.
set -euo pipefail
. "$(dirname "$0")/../lib/repo-root.sh"
. "$(dirname "$0")/../lib/blood-version.sh"
cd "$(repo_root)"

# THE VERSION THE BINARY REPORTS (`intentic-remoted version`): the agent replaces a remoted whose version is not its
# own, so an unstamped release binary would be downloaded again forever.
VERSION="0.0.0"
if [ "${1:-}" = "--version" ]; then
  VERSION="${2:?usage: build-remoted.sh [--version <v>] <target>...}"
  shift 2
fi
[ $# -ge 1 ] || { echo "usage: build-remoted.sh [--version <v>] <target>... (linux-x64 linux-arm64 windows-x64)" >&2; exit 2; }
stamp_version _devices/remoted/src/version.blood "$VERSION"

OUT="_devices/remoted/dist-bin"
mkdir -p "$OUT"
for target in "$@"; do
  case "$target" in
    linux-x64) name="intentic-remoted-linux-amd64" ;;
    linux-arm64) name="intentic-remoted-linux-arm64" ;;
    windows-x64) name="intentic-remoted-windows-amd64.exe" ;;
    *) echo "error: unknown target '$target' (remoted ships for linux-x64, linux-arm64 and windows-x64)" >&2; exit 2 ;;
  esac
  echo "==> intentic-remoted for $target"
  _tools/blood/build.sh "$target" remoted.main "$OUT/$name"
  case "$target" in
    windows-*) bash "$(dirname "$0")/sign-windows.sh" "$OUT/$name" ;;
  esac
done

# …and prove the stamp landed by asking the binary this runner can execute: a remoted that reports 0.0.0 is one the agent
# would replace on every start.
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) native="$OUT/intentic-remoted-linux-amd64" ;;
  Linux-aarch64) native="$OUT/intentic-remoted-linux-arm64" ;;
  *) native="" ;;
esac
if [ ! -x "$native" ]; then
  echo "note: no intentic-remoted for $(uname -s) $(uname -m) in this build: version stamp not verified on this runner." >&2
elif [ "$("$native" version)" != "$VERSION" ]; then
  echo "error: intentic-remoted was stamped $VERSION but reports '$("$native" version)'." >&2
  exit 1
else
  echo "intentic-remoted: version stamp verified ($VERSION)"
fi

echo "==> intentic-remoted binaries in $OUT:"
ls -l "$OUT"
