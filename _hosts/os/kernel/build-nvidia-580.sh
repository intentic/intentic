#!/bin/sh
# Build what an older NVIDIA card's driver needs to become modules of the Intentic OS kernel.
#   build-nvidia-580.sh <driver's files> <kernel source> <kernel build dir> <ld> <work dir> <out dir>
#
# These cards have no GSP, so NVIDIA's open modules (build-nvidia.sh) do not drive them. What does is half NVIDIA's own
# program code, two files it hands out without their source. Its licence lets those be handed on exactly as they are and not
# as a part of anything else, so they are not linked here: the PC does that (../base/older_card.blood), as NVIDIA's own
# installer does. What makes the result a module this kernel takes is made here, by linking the same once more to sign it:
#
#   <module>.args        what the linker is told, a line each, for every module the PC links
#   <module>/            the files it links, NVIDIA's own untouched among them
#   <module>.sig         the signature that goes behind what it linked: one byte different and the kernel refuses it
#   nvidia-drm.ko, nvidia-uvm.ko   whole, for they are free software from end to end
#   needs                the kernel's own modules that have to be there first
#   ld, module.lds       the linker and the kernel's rules for it
#
# The linker is the same static program here and there, and is given the same names, so it writes the same bytes.
#
# NVIDIA's half knows nothing of this kernel's check on calls through pointers. What calls into it therefore does not check,
# which is the whole half that faces Linux; what the kernel calls in there carries its marks. Nor is a function in there
# closed to such calls because nothing in this half makes one (objtool's --ibt): NVIDIA's may. What NVIDIA's own half does
# have is the mark the processor looks for, and its jumps go through the kernel's guarded ones.
set -eu
driver=$1 ksrc=$2 kout=$3 ld=$4 work=$5 out=$6
here=$(cd "$(dirname "$0")" && pwd)
jobs=${OS_JOBS:-$(nproc)}
rm -rf "$work" "$out"; mkdir -p "$work" "$out"
cp -r "$driver/kernel" "$work/kernel"; chmod -R u+w "$work"
for p in "$here"/nvidia-580/*.patch; do patch -s -p1 -d "$work" < "$p"; done
export KBUILD_BUILD_TIMESTAMP='2026-01-01' KBUILD_BUILD_USER=intentic KBUILD_BUILD_HOST=intentic
export NV_BUILD_USER=intentic NV_BUILD_HOST=intentic SOURCE_DATE_EPOCH=1767225600
unchecked=$work/unchecked
printf '[kcfi]\nsrc:*\n' > "$unchecked"

# Without the checks on arrays, as in build-nvidia.sh.
nice -n 10 make -C "$work/kernel" -j"$jobs" modules SYSSRC="$ksrc" SYSOUT="$kout" ARCH=x86_64 LLVM=1 LLVM_IAS=1 \
  CC=clang LD=ld.lld OBJDUMP=llvm-objdump UBSAN_SANITIZE=n KCFLAGS="-fsanitize-ignorelist=$unchecked" \
  NV_KERNEL_MODULES="nvidia nvidia-uvm nvidia-modeset nvidia-drm"

# What objtool is asked to do for a module of this kernel, but for the one thing it cannot know here.
checks=$(sed -n 's/.*objtool\/objtool \(.*\) --link .*/\1/p' "$work/kernel/.nvidia.o.cmd" | head -1)
case $checks in *--cfi*) ;; *) echo "objtool was not told what this kernel wants" >&2; exit 1 ;; esac
checks=$(echo " $checks " | sed 's/ --ibt / /')
sign() { "$kout/scripts/sign-file" sha256 "$kout/certs/signing_key.pem" "$kout/certs/signing_key.x509" "$1"; }

install -m 755 "$ld" "$out/ld"
install -m 644 "$kout/scripts/module.lds" "$out/module.lds"
for half in nvidia:nv-interface:nv-kernel nvidia-modeset:nv-modeset-interface:nv-modeset-kernel; do
  module=${half%%:*} names=${half#*:}
  ours=${names%:*} theirs=${names#*:}
  mkdir "$out/$module"
  llvm-strip --strip-debug -o "$out/$module/$ours.o" "$work/kernel/$module/$ours.o"
  # shellcheck disable=SC2086
  "$kout/tools/objtool/objtool" $checks --link --module "$out/$module/$ours.o"
  install -m 644 "$driver/kernel/$module/$theirs.o_binary" "$out/$module/$theirs.o"
  for made in "$module.mod.o" .module-common.o; do
    llvm-strip --strip-debug -o "$out/$module/${made#.}" "$work/kernel/$made"
  done
  printf '%s\n' -r -m elf_x86_64 -z noexecstack --build-id=sha1 --force-group-allocation -T module.lds \
    "$module/$ours.o" "$module/$theirs.o" "$module/$module.mod.o" "$module/module-common.o" > "$out/$module.args"
  # Where the PC links it, by the same names.
  (cd "$out" && xargs -d '\n' ./ld -o "$work/$module.ko" < "$module.args")
  bytes=$(stat -c %s "$work/$module.ko")
  cp "$work/$module.ko" "$work/$module.signed.ko"
  sign "$work/$module.signed.ko"
  tail -c +$((bytes + 1)) "$work/$module.signed.ko" > "$out/$module.sig"
done
for module in nvidia-drm nvidia-uvm; do
  llvm-strip --strip-debug -o "$out/$module.ko" "$work/kernel/$module.ko"
  sign "$out/$module.ko"
done
for module in nvidia nvidia-modeset nvidia-drm nvidia-uvm; do modinfo -F depends "$work/kernel/$module.ko" | tr ',' '\n'; done |
  grep -v '^nvidia' | sed '/^$/d' | sort -u > "$out/needs"
# For image/older-card.sh alone: what the PC will have made.
mkdir "$out/made"
for module in nvidia nvidia-modeset; do mv "$work/$module.signed.ko" "$out/made/$module.ko"; done
rm -rf "$work"
