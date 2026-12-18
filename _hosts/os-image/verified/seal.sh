#!/bin/bash
# Run in a clean, private build directory with root/, vmlinuz and initrd from the same trusted image.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
key=$1 cert=$2
test -f root/usr/lib/intentic-os/release.json
rm -f root/.dockerenv root/run/.containerenv
ln -sfn /usr/lib/systemd/system/intentic-verified.target root/etc/systemd/system/default.target
test -f "$key" && test -f "$cert"
for path in root/usr/libexec root/usr/lib/systemd/system; do test -d "$path"; done
install -m 0755 "$here/intentic-attest" root/usr/libexec/
install -m 0644 "$here"/intentic-*.* root/usr/lib/systemd/system/
# No cloud credentials, host volumes, writable OS state or machine agent on this target.
mkfs.erofs --quiet --exclude-path=sysroot/ostree -zlz4 --file-contexts=root/etc/selinux/targeted/contexts/files/file_contexts system.erofs root
veritysetup format --root-hash-file=root.hash system.erofs system.verity
veritysetup verify --root-hash-file=root.hash system.erofs system.verity
data_id=$(cat /proc/sys/kernel/random/uuid)
hash_id=$(cat /proc/sys/kernel/random/uuid)
args="root=/dev/mapper/root rootfstype=erofs ro roothash=$(cat root.hash) systemd.verity_root_data=PARTUUID=$data_id systemd.verity_root_hash=PARTUUID=$hash_id systemd.verity_root_options=panic-on-corruption"
args+=" systemd.unit=intentic-verified.target systemd.show_status=false systemd.gpt_auto=0 fstab=no systemd.getty_auto=no rd.shell=0 rd.emergency=halt"
args+=" lockdown=integrity module.sig_enforce=1 loglevel=3 enforcing=1 intel_iommu=on iommu.passthrough=0 console=tty0 console=ttyS0,115200n8"
ukify build --linux=vmlinuz --initrd=initrd --cmdline="$args" --os-release=@root/usr/lib/os-release \
    --secureboot-private-key="$key" --secureboot-certificate="$cert" --output=BOOTX64.EFI \
    --measure --pcr-banks=sha256 --json=short > measurements.json
sbverify --cert "$cert" BOOTX64.EFI
# Only create a new regular file, never accept a disk path.
mkdir disk
cd disk
truncate -s 256M esp.raw
mkfs.vfat -F 32 esp.raw
mmd -i esp.raw ::EFI ::EFI/BOOT
mcopy -i esp.raw ../BOOTX64.EFI ::EFI/BOOT/
mib() { echo $(( ($(stat -c%s "$1") + 1048575) / 1048576 )); }
data=$(mib ../system.erofs)
hash=$(mib ../system.verity)
truncate -s "$((259 + data + hash))M" verified.raw
sgdisk -n 1:2048:+256M -t 1:ef00 -n "2:0:+${data}M" -u "2:$data_id" -n "3:0:+${hash}M" -u "3:$hash_id" verified.raw
dd if=esp.raw of=verified.raw bs=1M seek=1 conv=notrunc status=none
dd if=../system.erofs of=verified.raw bs=1M seek=257 conv=notrunc status=none
dd if=../system.verity of=verified.raw bs=1M seek=$((257 + data)) conv=notrunc status=none
