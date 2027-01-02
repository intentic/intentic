#!/bin/sh
# Build evdi for the Intentic OS kernel: the screens of DisplayLink's docks and adapters, which are no graphics card. The
# kernel gets their pictures, and Synaptics' own program fetches them there and sends them over USB (../base/displaylink.blood).
#   build-evdi.sh <its source> <kernel build dir> <work dir> <out dir>
#
# The kernel must be built: its modules' key signs this one too. Leaves evdi.ko in <out dir>. The library to it is another
# build of the same source (../nix/displaylink.nix), and the two have to be of one version.
set -eu
source=$1 kout=$2 work=$3 out=$4
rm -rf "$work" "$out"; mkdir -p "$out"
cp -r "$source" "$work"; chmod -R u+w "$work"
export KBUILD_BUILD_TIMESTAMP='2026-01-01' KBUILD_BUILD_USER=intentic KBUILD_BUILD_HOST=intentic
# It finds out what this kernel has by compiling small pieces against it (conftest.sh). Kbuild gives every file of a module
# the module's name and conftest.sh gives its pieces none, so in a kernel that counts its memory (trace.config) whatever
# allocates failed there and passed for missing.
sed -i 's/^\tcat > "$SRC"$/\t{ echo "#define KBUILD_MODNAME \\"evdi\\""; cat; } > "$SRC"/' "$work/module/conftest.sh"
grep -q KBUILD_MODNAME "$work/module/conftest.sh"
make -s -C "$work/module" KVER="$(cat "$kout/include/config/kernel.release")" KDIR="$kout" LLVM=1 LLVM_IAS=1 CC=clang LD=ld.lld module
llvm-strip --strip-debug -o "$out/evdi.ko" "$work/module/evdi.ko"
"$kout/scripts/sign-file" sha256 "$kout/certs/signing_key.pem" "$kout/certs/signing_key.x509" "$out/evdi.ko"
rm -rf "$work"
