#!/bin/bash
# What a published image is made of and where the source of each part is: sources.sh <image dir>
#
# The kernel and many of the programs are under licences (the GPL above all) that ask whoever hands them out to hand out
# their source too. Writes SOURCES.txt into <image dir> and puts the kernel's own source beside it. Takes KERNEL_SRC and
# DESKTOP_PATHS as ../build.sh leaves them in `inputs`.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
to=$1
commit=${GITHUB_SHA:-$(git -C "$here" rev-parse HEAD)}
linux=$(basename "$KERNEL_SRC")
nixpkgs=$(grep -o 'https://github.com/NixOS/nixpkgs/archive/[0-9a-f]*.tar.gz' "$here/../nix/default.nix")
version=$(sed -n 's/^{"release":{[^}]*"version":"\([^"]*\)".*/\1/p' "$to/release.json")
[ -n "$version" ] && [ -n "$nixpkgs" ]
config=base
if [ "${OS_ARCH:-amd64}" = arm64 ]; then config=arm64; fi
cp "$KERNEL_SRC.tar.xz" "$to/$linux.tar.xz"
{
  cat <<T
Intentic OS $version: what it is made of, and where its source is

Everything of ours, and every script that made this image: https://github.com/intentic/intentic at commit $commit,
in _hosts/os. _hosts/os/build.sh makes the image again.

The kernel: $linux.tar.xz in this release, with the patches in _hosts/os/kernel/patches and the options in
_hosts/os/kernel/$config.config.

The programs: from Nixpkgs, as _hosts/os/nix/default.nix and _hosts/os/nix/desktop.nix name and change them. The source of
one of them, "sway-unwrapped" say, comes with

    nix-build $nixpkgs -A sway-unwrapped.src

and its licence is what this says:

    nix-instantiate --eval --strict --json -E '(import (fetchTarball "$nixpkgs") {}).sway-unwrapped.meta.license'

What was taken as its makers released it, each address with its checksum: _hosts/os/nix/default.nix.

What starts the kernel where Secure Boot is on: Debian's shim, signed by Microsoft and Debian, as _hosts/os/nix/default.nix
names it. Its source is https://snapshot.debian.org/package/shim/, and its licences are in the image:
/usr/share/licenses/shim/copyright.

T
  if [ "${OS_ARCH:-amd64}" = amd64 ]; then
  cat <<T
NVIDIA's driver: its kernel modules are built from the source _hosts/os/nix/nvidia.nix names, by
_hosts/os/kernel/build-nvidia.sh, and are under the MIT licence and the GPL. Its libraries and firmware are NVIDIA's, have
no source, are not changed, and come under NVIDIA's licence, which is in the image: /usr/share/licenses/nvidia/LICENSE.

nvidia-580.img, which only a PC with an older NVIDIA card fetches: NVIDIA's release for those cards, as
_hosts/os/nix/nvidia.nix names it, under the licence in it: /usr/share/licenses/nvidia/LICENSE. Two of its kernel modules,
nvidia-drm and nvidia-uvm, and the kernel's side of the other two are built from the source in that release by
_hosts/os/kernel/build-nvidia-580.sh, and are under the MIT licence and the GPL. The rest of those two has no source and is
not changed. The PC links them itself.

The sandboxes' cameras: v4l2loopback, under the GPL, from the source of Nixpkgs' "linuxPackages.v4l2loopback.src" with the
patches in _hosts/os/kernel/camera, by _hosts/os/kernel/build-camera.sh.

The screens of USB docks: evdi, under the GPL and its library under the LGPL, from the source of Nixpkgs'
"linuxPackages.evdi.src", by _hosts/os/kernel/build-evdi.sh and _hosts/os/nix/displaylink.nix, and libusb, under the LGPL,
with the changes that file makes. Synaptics' program for those docks is not in the image: it has no source, and a PC fetches
it from Synaptics once its owner has accepted Synaptics' agreement.

The packages of the desktop, with their versions:

T
  sed 's|^/nix/store/[a-z0-9]*-||' "$DESKTOP_PATHS" | LC_ALL=C sort -u | sed 's/^/    /'
  fi
} > "$to/SOURCES.txt"
