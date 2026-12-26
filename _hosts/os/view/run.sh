#!/bin/bash
# Intentic OS from a checkout, in a virtual machine on this computer: what the Run target `os` starts (.intentic/run.json).
#
#   run.sh                         builds the image, starts a machine with it, and follows it until it is turned off
#   run.sh shot                    a picture of its screen; says where it is
#   run.sh type TEXT               types it, \n being Enter
#   run.sh key super-1 ret ...     presses keys, one combination after the other
#   run.sh click X Y [right]       clicks on a pixel of the screen
#   run.sh sh COMMAND              runs a command in the machine, as root
#
# Beside this folder it wants the rest of _hosts/os, and `ic`, `app.deb` and `web` (the editor's build), which the target
# makes in the sandbox. This computer needs Docker and /dev/kvm. Everything else is Nix's, pinned in ../nix, in one container,
# so the kernel, the image and the machine are built and run by what the system's own tests use. The first run fetches and
# compiles for about an hour; the next ones take a few minutes.
#
# Every run is a new machine, with nothing of an earlier one: no pairing, sign-in or sandbox. OS_VIEW_KEEP=1 goes on with the
# last one instead (view.py). What is kept between runs is in OS_VIEW_OUT and the volume.
set -euo pipefail
os=$(cd "$(dirname "$0")/.." && pwd)
name=${OS_VIEW_NAME:-intentic-os}
out=${OS_VIEW_OUT:-${XDG_STATE_HOME:-$HOME/.local/state}/intentic-os}
nix=2.36.1
image=nixos/nix:$nix@sha256:c6d705b3a31501522d4492c4c136d785618a593ea0f30a6be1cbf3e5d8e0fc90

if [ $# -gt 0 ]; then
    exec docker exec "$name" sh -c 'exec bash "$VIEW/inside.sh" "$@"' sh "$@"
fi
[ -e /dev/kvm ] || { echo "this computer has no /dev/kvm" >&2; exit 1; }
mkdir -p "$out" /tmp/.X11-unix
# One whose stop never came.
docker stop --time 60 "$name" > /dev/null 2>&1 || true
docker rm -f "$name" > /dev/null 2>&1 || true
# Paths are the same inside, since remoted opens what QEMU's environment names, and it takes the picture through memory both
# share (--ipc). The volume starts as the store that is in the image, so each version of Nix has its own.
exec docker run --rm --init --name "$name" --device /dev/kvm --ipc host \
    -v "intentic-os-nix-$nix:/nix" -v "$out:$out" -v "$os:$os:ro" -v /tmp/.X11-unix:/tmp/.X11-unix \
    -e NIX_CONFIG=$'keep-outputs = true\nkeep-derivations = true' \
    -e OUT="$out" -e VIEW="$os/view" -e OS_VIEW_KEEP -e OS_VIEW_SIZE -e OS_VIEW_MEMORY \
    "$image" bash "$os/view/inside.sh"
