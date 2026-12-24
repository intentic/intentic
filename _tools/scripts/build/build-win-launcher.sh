#!/usr/bin/env bash
# Build the Windows launcher (_devices/win-launcher, Blood): the small GUI-subsystem program that starts a machine-side
# agent at logon without putting a console window on the desktop. Downloaded beside the agent it launches by
# computer.ps1 / sync.ps1, and named in the HKCU\…\Run value those agents register.
#
#   bash _tools/scripts/build/build-win-launcher.sh windows-x64
#
# The launcher ships for exactly the platforms the agents ship for, because it is useless without one beside it.
#
# Artifacts land in _devices/win-launcher/dist-bin/ as intentic-launch-windows-<arch>.exe, from where
# publish-github.sh attaches them to the GitHub Release.
set -euo pipefail
. "$(dirname "$0")/../lib/repo-root.sh"
cd "$(repo_root)"

[ $# -ge 1 ] || { echo "usage: build-win-launcher.sh <target>... (windows-x64)" >&2; exit 2; }

OUT="_devices/win-launcher/dist-bin"
mkdir -p "$OUT"

for target in "$@"; do
  case "$target" in
    windows-x64) name="intentic-launch-windows-amd64.exe" ;;
    *) echo "error: unknown target '$target': the launcher ships for windows-x64" >&2; exit 2 ;;
  esac
  echo "==> intentic-launch for $target"
  _tools/blood/build.sh "$target" _devices/win-launcher "$OUT/$name"
  # …AND PROVE THE ONE PROPERTY THE WHOLE BINARY IS FOR, by asking the bytes rather than trusting the source.
  #
  # This program is useful only because its PE subsystem is WINDOWS (2) rather than CONSOLE (3): the loader
  # gives a console — and on Windows 11 a Terminal window — to every process of the second kind, which is the
  # bug it exists to remove. That property comes from one linker flag (win/start.c), and it is invisible everywhere a
  # regression would be caught: a flag deleted in a refactor, or silently ignored after a compiler change,
  # still builds, still installs, still starts the agent, and puts the window back on every user's desktop at
  # every boot with nothing failing anywhere. Two bytes of the header answer it for certain.
  node -e '
    const fs = require("fs");
    const image = fs.readFileSync(process.argv[1]);
    const header = image.readUInt32LE(0x3c);
    const subsystem = image.readUInt16LE(header + 24 + 68);
    if (subsystem !== 2) {
      console.error(`error: ${process.argv[1]} has PE subsystem ${subsystem}, not 2 (WINDOWS). A console-subsystem launcher maps a window at every logon, which is the whole thing it exists to prevent: check /SUBSYSTEM:WINDOWS in _devices/win-launcher/win/start.c.`);
      process.exit(1);
    }
    console.log(`intentic-launch: PE subsystem verified (2 = WINDOWS, no console is ever allocated)`);
  ' "$OUT/$name"
  # SIGNED LIKE EVERYTHING ELSE A USER'S PC DOWNLOADS FROM US. This one carries an extra reason: a small
  # unsigned executable whose whole behaviour is "start a hidden process" is the exact shape heuristic AV
  # scoring is tuned against. No-op unless signing is configured.
  bash "$(dirname "$0")/sign-windows.sh" "$OUT/$name"
done

echo "==> launcher binaries in $OUT:"
ls -l "$OUT"
