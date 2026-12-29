#!/bin/sh
# Build NVIDIA's open kernel modules for the Intentic OS kernel.
#   build-nvidia.sh <driver's source> <kernel source> <kernel build dir> <file of cards> <work dir> <out dir>
#
# The kernel must be built: its modules' key signs these too. Leaves nvidia.ko, nvidia-modeset.ko, nvidia-drm.ko,
# nvidia-uvm.ko and `aliases` in <out dir>: which cards they are for, in the words of modules.alias. NVIDIA's own word is
# "any NVIDIA card", and an older one is nouveau's.
#
# The driver is two halves. The half that faces Linux is built by the kernel's own rules. The other, most of it, is
# NVIDIA's code for every system, built by NVIDIA's rules, which know nothing of this kernel's: a call through a pointer
# into it from a kernel that checks each of those would stop the machine. So it is compiled with the marks this kernel
# looks for. It does not check its own calls, whose types do not match by design, and that rules out the kernel's other way
# of checking, on the called side (CFI_AUTO_DEFAULT in base.config).
set -eu
source=$1 ksrc=$2 kout=$3 cards=$4 work=$5 out=$6
jobs=${OS_JOBS:-$(nproc)}
rm -rf "$work" "$out"; mkdir -p "$out"
cp -r "$source" "$work"; chmod -R u+w "$work"
for p in "$(dirname "$0")"/nvidia/*.patch; do patch -s -p1 -d "$work" < "$p"; done
export KBUILD_BUILD_TIMESTAMP='2026-01-01' KBUILD_BUILD_USER=intentic KBUILD_BUILD_HOST=intentic
export NV_BUILD_USER=intentic NV_BUILD_HOST=intentic SOURCE_DATE_EPOCH=1767225600
unchecked=$work/unchecked
printf '[kcfi]\nsrc:*\n' > "$unchecked"

# As in the kernel: how it returns and jumps, room before each function for its mark, and no guessing that a pointer
# which was read cannot be null, on which clang drops the way out of a failed assertion.
flags="-fpatchable-function-entry=11,11 -falign-functions=16 -mretpoline-external-thunk -mindirect-branch-cs-prefix"
flags="$flags -mfunction-return=thunk-extern -fno-delete-null-pointer-checks -fno-strict-overflow"
grep -q '^CONFIG_FUNCTION_PADDING_BYTES=11$' "$kout/.config" && grep -q '^# CONFIG_CFI_AUTO_DEFAULT is not set' "$kout/.config" ||
  { echo "the kernel's checks are not the ones these modules are built for" >&2; exit 1; }
for half in nvidia:nv-kernel nvidia-modeset:nv-modeset-kernel; do
  folder=${half%%:*} name=${half#*:}
  nice -n 10 make -s -C "$work/src/$folder" -j"$jobs" CC=clang CXX=clang++ LD=ld.lld OBJCOPY=llvm-objcopy TARGET_ARCH=x86_64 \
    EXTRA_CFLAGS="$flags" CC_ONLY_CFLAGS="-fsanitize=kcfi -fsanitize-kcfi-arity -fsanitize-ignorelist=$unchecked"
  ln -s "../../src/$folder/_out/Linux_x86_64/$name.o" "$work/kernel-open/$folder/$name.o_binary"
done

# Without the checks on arrays: they count the elements a type names, and NVIDIA's tables say 1 and hold more.
nice -n 10 make -C "$work/kernel-open" -j"$jobs" modules SYSSRC="$ksrc" SYSOUT="$kout" ARCH=x86_64 LLVM=1 LLVM_IAS=1 \
  CC=clang LD=ld.lld OBJDUMP=llvm-objdump UBSAN_SANITIZE=n NV_KERNEL_MODULES="nvidia nvidia-uvm nvidia-modeset nvidia-drm"
for module in nvidia nvidia-uvm nvidia-modeset nvidia-drm; do
  llvm-strip --strip-debug -o "$out/$module.ko" "$work/kernel-open/$module.ko"
  "$kout/scripts/sign-file" sha256 "$kout/certs/signing_key.pem" "$kout/certs/signing_key.x509" "$out/$module.ko"
done
# A card is a screen's or only computes. nvidia-drm brings nvidia-modeset and nvidia.
while read -r card; do
  for kind in 00 02; do
    for module in nvidia_drm nvidia_uvm; do echo "alias pci:v000010DEd0000${card}sv*sd*bc03sc${kind}i00* $module"; done
  done
done < "$cards" > "$out/aliases"
rm -rf "$work"
