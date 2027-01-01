#!/bin/sh
# Build v4l2loopback for the Intentic OS kernel: cameras that are not there, one for each sandbox that may look through the
# PC's (../capture/capture.c, ../../ic/src/os/devices/cameras.blood). The kernel has no such driver of its own.
#   build-camera.sh <its source> <kernel source> <kernel build dir> <work dir> <out dir>
#
# The kernel must be built: its modules' key signs this one too. Leaves v4l2loopback.ko in <out dir>.
set -eu
source=$1 ksrc=$2 kout=$3 work=$4 out=$5
rm -rf "$work" "$out"; mkdir -p "$out"
cp -r "$source" "$work"; chmod -R u+w "$work"
for p in "$(dirname "$0")"/camera/*.patch; do patch -s -p1 -d "$work" < "$p"; done
export KBUILD_BUILD_TIMESTAMP='2026-01-01' KBUILD_BUILD_USER=intentic KBUILD_BUILD_HOST=intentic
make -s -C "$ksrc" O="$kout" M="$work" LLVM=1 LLVM_IAS=1 modules
llvm-strip --strip-debug -o "$out/v4l2loopback.ko" "$work/v4l2loopback.ko"
"$kout/scripts/sign-file" sha256 "$kout/certs/signing_key.pem" "$kout/certs/signing_key.x509" "$out/v4l2loopback.ko"
rm -rf "$work"
