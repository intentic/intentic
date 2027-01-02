#!/bin/sh
# Build the Intentic OS kernel and its modules.
#   build-kernel.sh <source tree> <build dir> [config|modules|image]
# config   writes .config and names every option of ours the kernel did not take
# modules  compiles everything and installs the modules into <build dir>/mods
#
# The source tree must already hold the patches in patches/. OS_MICROCODE names a folder with processor updates
# (../image/microcode.py): they go into the kernel, which then has them from its first moment with nothing to load.
# OS_TRACE=1 adds trace.config: a kernel for PCs of our own, never for a release.
#
# image    puts the command line in $OS_CMDLINE into the built kernel and leaves <build dir>/kernel.efi (unsigned)
#
# The command line holds the root hash, so each image needs a kernel of its own. The kernel keeps its built-in command
# line in a 2048-byte array, so `image` writes over the array in the linked file and only the last step, compressing it,
# runs again: seconds, where setting the option would compile and link anew.
set -eu
src=$1 out=$2 step=${3:-config}
here=$(cd "$(dirname "$0")" && pwd)
jobs=${OS_JOBS:-$(nproc)}
mkdir -p "$out"
case ${OS_ARCH:-amd64} in
  amd64) arch=x86_64 config=base ;;
  arm64) arch=arm64 config=arm64 ;;
  *) echo "unknown OS_ARCH: $OS_ARCH" >&2; exit 2 ;;
esac
ours="$here/$config.config${OS_TRACE:+ $here/trace.config}"
placeholder="quiet intentic.cmdline=not-set-yet"
export KBUILD_BUILD_TIMESTAMP='2026-01-01' KBUILD_BUILD_USER=intentic KBUILD_BUILD_HOST=intentic
mk() { nice -n 10 make -C "$src" O="$out" LLVM=1 LLVM_IAS=1 ARCH="$arch" -j"$jobs" \
  HOSTCC="${HOSTCC:-clang}" HOSTCFLAGS="${OS_HOSTCFLAGS:-}" HOSTLDFLAGS="${OS_HOSTLDFLAGS:-}" "$@"; }

# The linked kernel with this image's command line in it, and what starts from it.
with_command_line() {
  cp "$out/vmlinux.linked" "$out/vmlinux"
  perl -e '
    my ($file, $old, $new) = @ARGV;
    length($new) < 2048 or die "the command line is too long\n";
    open(my $f, "+<:raw", $file) or die "$file: $!\n";
    local $/; my $all = <$f>;
    my $at = index($all, $old . ("\0" x (2048 - length $old)));
    $at >= 0 or die "the built-in command line is not where it was\n";
    index($all, $old . ("\0" x (2048 - length $old)), $at + 1) < 0 or die "two built-in command lines\n";
    seek($f, $at, 0); print $f $new . ("\0" x (2048 - length $new)); close($f) or die;
  ' "$out/vmlinux" "$placeholder" "$OS_CMDLINE"
  mk -s bzImage
}

case $step in
config)
  if [ "$arch" = arm64 ]; then
    # The arm64 defconfig is for hundreds of boards booted with device trees.
    : > "$out/.config"
  else
    mk -s x86_64_defconfig
  fi
  # shellcheck disable=SC2086
  (cd "$out" && "$src/scripts/kconfig/merge_config.sh" -m -O "$out" "$out/.config" \
    "$src/kernel/configs/hardening.config" $ours >/dev/null)
  # The number after `linux.intentic` goes up when every kernel of ours before it must not start any more. There is no plain
  # `linux` line: nobody keeps numbers for the kernel itself, and one that others set could end ours.
  printf '%s\n' "sbat,1,SBAT Version,sbat,1,https://github.com/rhboot/shim/blob/main/SBAT.md" \
    "linux.intentic,1,Intentic,linux,${src##*linux-},https://intentic.dev" > "$out/sbat.csv"
  "$src/scripts/config" --file "$out/.config" --set-str CMDLINE "$placeholder"
  if [ -n "${OS_MICROCODE:-}" ]; then
    "$src/scripts/config" --file "$out/.config" --set-str EXTRA_FIRMWARE_DIR "$OS_MICROCODE" \
      --set-str EXTRA_FIRMWARE "$(cd "$OS_MICROCODE" && find . -type f | sed 's|^\./||' | sort | tr '\n' ' ')"
  fi
  mk -s olddefconfig
  # The last word on each option of ours, against what the kernel made of it.
  missed=0
  # shellcheck disable=SC2086
  awk '/^CONFIG_[A-Z0-9a-z_]+=/ { k=$0; sub(/=.*/,"",k); v[k]=$0 }
       /^# CONFIG_[A-Za-z0-9_]+ is not set/ { v[$2]=$2"=n" } END { for (k in v) print v[k] }' $ours | sort |
  while IFS= read -r want; do
    k=${want%%=*} val=${want#*=}
    got=$(sed -n "s/^$k=//p" "$out/.config"); got=${got:-n}
    [ "$got" = "$val" ] || echo "$k: wanted $val, got $got"
  done > "$out/config.missed"
  cat "$out/config.missed"
  ;;
modules)
  rm -f "$out/vmlinux.linked"
  if [ "$arch" = arm64 ]; then mk vmlinuz.efi modules; else mk; fi
  rm -rf "$out/mods"
  mk -s INSTALL_MOD_PATH="$out/mods" INSTALL_MOD_STRIP=1 modules_install
  ;;
image)
  if [ "$arch" = arm64 ]; then
    # Unlike x86 there is no single array to replace. Both the EFI stub and the kernel read CONFIG_CMDLINE.
    "$src/scripts/config" --file "$out/.config" --set-str CMDLINE "$OS_CMDLINE"
    mk -s olddefconfig
    mk -s vmlinuz.efi
    LC_ALL=C grep -aqF "$OS_CMDLINE" "$out/arch/arm64/boot/Image" || { echo "missing built-in command line" >&2; exit 1; }
    cp "$out/arch/arm64/boot/vmlinuz.efi" "$out/kernel.efi"
    exit 0
  fi
  [ -s "$out/vmlinux.linked" ] || cp "$out/vmlinux" "$out/vmlinux.linked"
  with_command_line
  if LC_ALL=C grep -aqF "$placeholder" "$out/vmlinux"; then
    # Something that goes into the kernel was newer than it, so make linked it again, over the line just written. That is
    # the kernel to write into from now on.
    cp "$out/vmlinux" "$out/vmlinux.linked"
    with_command_line
    ! LC_ALL=C grep -aqF "$placeholder" "$out/vmlinux" || { echo "the kernel was built without its command line" >&2; exit 1; }
  fi
  cp "$out/arch/x86/boot/bzImage" "$out/kernel.efi"
  ;;
*) echo "unknown step $step" >&2; exit 2 ;;
esac
