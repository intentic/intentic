#!/bin/bash
# Build Intentic OS from this folder and pinned downloads: build.sh <out dir>
#
# Needs Nix, which brings every other tool (nix/default.nix), and about 30 GB in $OS_WORK. The first run compiles the
# kernel; later ones take a minute.
#
# OS_ARCH        amd64 (default) or arm64 (server only). Use a separate OS_WORK for each.
# OS_WORK        where the kernel is unpacked and built, kept between runs (default: ~/.cache/intentic-os)
# IC             the static `ic` program (_tools/scripts/build/build-ic.sh linux-x64); without it the image is a machine
#                that runs containers, knows nothing of sandboxes and takes no newer release
# OS_APP         the desktop app's .deb for the desktop edition (default: the newest release, fetched at every build)
# OS_KEYRING     the program that keeps the owner's passwords, for the desktop edition (_tools/scripts/build/compile-agent.sh
#                _devices/keyring native <file>; default: the newest release's)
# OS_NO_FIRMWARE=1  leave the firmware out: a small image for virtual machines
# OS_NO_NVIDIA=1    leave NVIDIA's driver out, half a gigabyte to fetch: for virtual machines too
# OS_TRACE=1        a kernel that can be traced (kernel/trace.config), for PCs of our own: publish-os.sh takes no such image
# and what image/assemble.sh takes: OS_EDITION (server or desktop), OS_VERSION, OS_CHANNEL, OS_REPOSITORY, OS_SIGN_KEY, OS_SIGN_CERT,
# OS_RELEASE_CERT, OS_RELEASE_SLH_KEY, OS_HARNESS, OS_EXTRA_CMDLINE
#
# OS_ONLY=inputs stops when the kernel and the base are built and leaves their places in $OS_WORK/inputs, a file to
# source, for test/make-images.sh.
set -euo pipefail
# Read whole before any of it runs: it takes minutes, and an edit meanwhile would otherwise be run from the middle.
{
here=$(cd "$(dirname "$0")" && pwd)
export OS_ARCH=${OS_ARCH:-amd64}
case $OS_ARCH in
  amd64) cpu=x86_64 config=base suffix= ;;
  arm64)
    [ "${OS_EDITION:-server}" = server ] || { echo "arm64 is for the server build only" >&2; exit 2; }
    cpu=aarch64 config=arm64 suffix=-arm64
    export OS_NO_NVIDIA=1
    ;;
  *) echo "OS_ARCH must be amd64 or arm64" >&2; exit 2 ;;
esac
work=${OS_WORK:-$HOME/.cache/intentic-os$suffix}
mkdir -p "$work"
work=$(cd "$work" && pwd)
if [ -e "$work/kernel.source" ] && [ "$(cat "$work/processor" 2>/dev/null || echo amd64)" != "$OS_ARCH" ]; then
  echo "use another OS_WORK: $work holds a kernel for another processor" >&2; exit 2
fi
echo "$OS_ARCH" > "$work/processor"
linux=7.3.11
linux_sha256=8113b22d40f3b971283e134e5c666b3ad7f3874d9c1e9bbc0356ca3ff6cfc65e
# What Arch Linux chose for the same kernel, which kernel/compare.py holds ours against: the commit of its linux package.
arch=08dc1469c6a85b57985a67d29f992e839497ffd3
arch_sha256=8e739a0709bb257d9b6fc5311d314417c80ffb54b493ea9986f27865cfe15a23

if [ "$OS_ARCH" = arm64 ]; then
  # The last 7.3 configuration in Arch Linux ARM, for comparison with our 7.3.11.
  arch=8040dbb4eb28f80326b39d1511297ecf08341e51
  arch_sha256=d20f97a41b535085f9d4e3e408f67c38e4b8cc2d1e3e47111df07cba9208c2ce
  arch_url=https://raw.githubusercontent.com/archlinuxarm/PKGBUILDs/$arch/core/linux-aarch64/config
  arch_title="Linux/arm64 7.3.10 "
  exclusions=arm64-left-out.txt
else
  arch_url=https://gitlab.archlinux.org/archlinux/packaging/packages/linux/-/raw/$arch/config.x86_64
  arch_title="Linux/x86 $linux"
  exclusions=left-out.txt
fi

# ---- the desktop app, which is what the desktop edition shows, and what keeps its passwords: OS_APP and OS_KEYRING, or the
# newest release. It is not named in this folder like the other downloads: that is the app of the day somebody last edited
# it, and a PC built from this folder on 2026-12-26 came up with the screen of four days before, which was gone everywhere
# else.
if [ "${OS_EDITION:-}" = desktop ] && { [ -z "${OS_APP:-}" ] || [ -z "${OS_KEYRING:-}" ]; }; then
  releases=https://github.com/intentic/intentic/releases version= sums=
  while read -r sha256 name; do
    name=${name#./}
    if [[ $name =~ ^Intentic-([0-9.]+)-amd64\.deb$ ]]; then version=${BASH_REMATCH[1]} app=$name; sums+="$sha256  $name"$'\n'; fi
    if [ "$name" = intentic-keyring-linux-amd64 ]; then sums+="$sha256  $name"$'\n'; fi
  done <<< "$(curl -fsSL --retry 3 "$releases/latest/download/SHA256SUMS")"
  [ -n "$version" ] || { echo "the newest release at $releases has no app for this system" >&2; exit 1; }
  released() { # file
    mkdir -p "$work/app"
    grep -F "  $1" <<< "$sums" > "$work/app/sum"
    if ! (cd "$work/app" && sha256sum --check --status sum 2> /dev/null); then
      curl -fsSL --retry 3 -o "$work/app/$1" "$releases/download/v$version/$1"
      (cd "$work/app" && sha256sum --check --quiet sum)
    fi
  }
  # Of an older app nothing stays.
  if [ -d "$work/app" ]; then find "$work/app" -name 'Intentic-*.deb' ! -name "$app" -delete; fi
  if [ -z "${OS_APP:-}" ]; then released "$app"; OS_APP=$work/app/$app; echo "the app: $version, the newest release"; fi
  if [ -z "${OS_KEYRING:-}" ]; then released intentic-keyring-linux-amd64; OS_KEYRING=$work/app/intentic-keyring-linux-amd64; echo "what keeps passwords: $version, the newest release"; fi
fi
[ -z "${OS_KEYRING:-}" ] || { OS_KEYRING=$(realpath "$OS_KEYRING"); export OS_KEYRING; }

# Both before either is read: the first brings a PATH of its own, without Nix on it.
nix-build -Q "$here/nix" --argstr arch "$OS_ARCH" -A env -o "$work/env" > /dev/null
[ -n "${OS_NO_NVIDIA:-}" ] || nix-build -Q "$here/nix" -A nvidiaEnv -o "$work/nvidia-env" > /dev/null
[ "${OS_EDITION:-}" != desktop ] || nix-build -Q "$here/nix" -A desktopEnv --argstr app "${OS_APP:-}" -o "$work/desktop-env" > /dev/null
# shellcheck source=/dev/null
. "$work/env"
# shellcheck source=/dev/null
[ -n "${OS_NO_NVIDIA:-}" ] || . "$work/nvidia-env"
# shellcheck source=/dev/null
[ "${OS_EDITION:-}" != desktop ] || . "$work/desktop-env"

# ---- the kernel: unpacked once for each version, patch and compiler, and built again when an option changes
sum() { cat "$@" | sha256sum | cut -c1-32; }
source=$linux-$(sum "$here"/kernel/patches/* <(grep -o 'nixpkgs/archive/[0-9a-f]*' "$here/nix/default.nix"))
trace=${OS_TRACE:+-trace}
want=$source-$(sum "$here/kernel/$config.config" ${trace:+"$here/kernel/trace.config"} "$here/kernel/build-kernel.sh" "$here/image/microcode.py")
# One beside the other, so that a build of one does not undo the other's.
export KERNEL_SRC=$work/linux-$linux KERNEL_OUT=$work/kernel$trace
if [ "$(cat "$work/kernel.source" 2> /dev/null)" != "$source" ]; then
  tar=$work/linux-$linux.tar.xz
  [ -f "$tar" ] || curl -fsSL --retry 3 -o "$tar" "https://cdn.kernel.org/pub/linux/kernel/v7.x/linux-$linux.tar.xz"
  echo "$linux_sha256  $tar" | sha256sum -c - > /dev/null
  rm -rf "$KERNEL_SRC" "$work"/kernel{,-trace} "$work/kernel.source" "$work"/kernel{,-trace}.built
  tar -xf "$tar" -C "$work"
  for p in "$here"/kernel/patches/*.patch; do patch -s -p1 -d "$KERNEL_SRC" < "$p"; done
  echo "$source" > "$work/kernel.source"
fi
if [ "$(cat "$work/kernel$trace.built" 2> /dev/null)" != "$want" ]; then
  if [ "$OS_ARCH" = amd64 ]; then
    python3 "$here/image/microcode.py" "$OS_MICROCODE_FROM/GenuineIntel.bin" "$OS_MICROCODE_FROM/amd-ucode" "$work/microcode$trace"
    # Each kernel's own: files newer than a kernel have make link it again.
    export OS_MICROCODE=$work/microcode$trace
  else
    unset OS_MICROCODE
  fi
  "$here/kernel/build-kernel.sh" "$KERNEL_SRC" "$KERNEL_OUT" config
  # An option the kernel did not take is one we think we have.
  [ ! -s "$KERNEL_OUT/config.missed" ] || exit 1
  # And a driver a big distribution has is one we have, or one we can say why not.
  theirs=$work/arch-$arch.config
  [ -f "$theirs" ] || curl -fsSL --retry 3 -o "$theirs" "$arch_url"
  echo "$arch_sha256  $theirs" | sha256sum -c - > /dev/null
  grep -qF "$arch_title" "$theirs" || { echo "the Arch package at $arch is not of Linux $linux: take the commit that is (build.sh)" >&2; exit 1; }
  python3 "$here/kernel/compare.py" "$KERNEL_OUT/.config" "$theirs" "$KERNEL_SRC" "$here/kernel/$exclusions"
  "$here/kernel/build-kernel.sh" "$KERNEL_SRC" "$KERNEL_OUT" modules > "$work/kernel$trace.log" 2>&1 || { tail -30 "$work/kernel$trace.log"; exit 1; }
  echo "$want" > "$work/kernel$trace.built"
  rm -f "$work"/nvidia{,-580}"$trace.built"
fi

# ---- NVIDIA's modules, for this kernel and signed with its key
export NVIDIA_MODULES=$work/nvidia$trace
kernel_is=$want
if [ -z "${OS_NO_NVIDIA:-}" ]; then
  want=$want-$(sum "$here/kernel/build-nvidia.sh" "$here"/kernel/nvidia/*.patch <(echo "$NVIDIA_SOURCE $NVIDIA_CARDS"))
  if [ "$(cat "$work/nvidia$trace.built" 2> /dev/null)" != "$want" ]; then
    rm -f "$work/nvidia$trace.built"
    "$here/kernel/build-nvidia.sh" "$NVIDIA_SOURCE" "$KERNEL_SRC" "$KERNEL_OUT" "$NVIDIA_CARDS" "$work/nvidia-src" "$NVIDIA_MODULES" \
      > "$work/nvidia.log" 2>&1 || { tail -30 "$work/nvidia.log"; exit 1; }
    echo "$want" > "$work/nvidia$trace.built"
  fi
fi
# And what a PC with an older card makes its modules from (image/older-card.sh).
export OLDER_NVIDIA_MODULES=$work/nvidia-580$trace
if [ -n "${OS_NO_NVIDIA:-}" ]; then
  unset OLDER_NVIDIA_MODULES
else
  want=$kernel_is-$(sum "$here/kernel/build-nvidia-580.sh" "$here"/kernel/nvidia-580/*.patch <(echo "$OLDER_NVIDIA_DRIVER $OLDER_NVIDIA_LD"))
  if [ "$(cat "$work/nvidia-580$trace.built" 2> /dev/null)" != "$want" ]; then
    rm -f "$work/nvidia-580$trace.built"
    "$here/kernel/build-nvidia-580.sh" "$OLDER_NVIDIA_DRIVER" "$KERNEL_SRC" "$KERNEL_OUT" "$OLDER_NVIDIA_LD" "$work/nvidia-580-src" "$OLDER_NVIDIA_MODULES" \
      > "$work/nvidia-580.log" 2>&1 || { tail -30 "$work/nvidia-580.log"; exit 1; }
    echo "$want" > "$work/nvidia-580$trace.built"
  fi
fi

# ---- the sandboxes' cameras, for this kernel and signed with its key
export CAMERA_MODULES=$work/camera$trace
if [ "${OS_EDITION:-}" = desktop ]; then
  want=$(cat "$work/kernel$trace.built")-$(sum "$here/kernel/build-camera.sh" "$here"/kernel/camera/*.patch <(echo "$CAMERA_SOURCE"))
  if [ "$(cat "$work/camera$trace.built" 2> /dev/null)" != "$want" ]; then
    rm -f "$work/camera$trace.built"
    "$here/kernel/build-camera.sh" "$CAMERA_SOURCE" "$KERNEL_SRC" "$KERNEL_OUT" "$work/camera-src" "$CAMERA_MODULES" \
      > "$work/camera.log" 2>&1 || { tail -30 "$work/camera.log"; exit 1; }
    echo "$want" > "$work/camera$trace.built"
  fi
fi

# ---- the screens of USB docks, the same way
export EVDI_MODULES=$work/evdi$trace
if [ "${OS_EDITION:-}" = desktop ]; then
  want=$(cat "$work/kernel$trace.built")-$(sum "$here/kernel/build-evdi.sh" <(echo "$EVDI_SOURCE"))
  if [ "$(cat "$work/evdi$trace.built" 2> /dev/null)" != "$want" ]; then
    rm -f "$work/evdi$trace.built"
    bash "$here/kernel/build-evdi.sh" "$EVDI_SOURCE" "$KERNEL_OUT" "$work/evdi-src" "$EVDI_MODULES" \
      > "$work/evdi.log" 2>&1 || { tail -30 "$work/evdi.log"; exit 1; }
    echo "$want" > "$work/evdi$trace.built"
  fi
fi

# ---- the base
export BASE=$work/base
# Blood keeps what it built in the home of whoever builds; that belongs in the work folder. Said by --db, because it takes
# no folder inside a checkout from BLOOD_DB, and the Run button's (metal/run.py) is in one.
rm -rf "$work/base-src" && cp -r "$here/base" "$work/base-src" && rm -rf "$work/base-src/.blood"
# Its program is a package of its own (base/program), and Blood finds one package from another only in a workspace.
echo 'Workspace { members: [".", "program"] }' > "$work/base-src/workspace.blood"
(cd "$work/base-src" && blood --db "$work/blood-store" test && blood --db "$work/blood-store" build base.main --target "$cpu-unknown-linux-musl" -o "$BASE")

[ -z "${OS_NO_FIRMWARE:-}" ] || OS_FIRMWARE=""
if [ "${OS_ONLY:-}" = inputs ]; then
  { cat "$work/env"; [ -n "${OS_NO_NVIDIA:-}" ] || { cat "$work/nvidia-env"; echo "export NVIDIA_MODULES=$NVIDIA_MODULES OLDER_NVIDIA_MODULES=$OLDER_NVIDIA_MODULES"; }
    [ "${OS_EDITION:-}" != desktop ] || { cat "$work/desktop-env"; echo "export OS_KEYRING=$OS_KEYRING CAMERA_MODULES=$CAMERA_MODULES EVDI_MODULES=$EVDI_MODULES"; }; echo "export OS_TRACE=${OS_TRACE:-}"; printf 'export KERNEL_SRC=%s KERNEL_OUT=%s BASE=%s OS_FIRMWARE=%s\n' "$KERNEL_SRC" "$KERNEL_OUT" "$BASE" "$OS_FIRMWARE"; } > "$work/inputs"
  exit 0
fi
"$here/image/assemble.sh" "$1"
exit
}
