#!/bin/bash
# Run in a disposable container of the exact server image being sealed.
set -euo pipefail
kernels=(/usr/lib/modules/*/vmlinuz)
[[ ${#kernels[@]} == 1 && -f ${kernels[0]} ]]
kver=$(basename "$(dirname "${kernels[0]}")")
grep -E 'CONFIG_(EROFS|IMA|SECURITY_LOCKDOWN|MODULE_SIG|INTEL_IOMMU)' "/usr/lib/modules/$kver/config"
mkdir -p "$(readlink -f /root)"
echo sysloglvl=0 > /etc/dracut.conf.d/99-intentic-build.conf
dracut --quiet --force --no-hostonly --reproducible --kver "$kver" \
    --omit "ostree bootc plymouth drm simpledrm network network-manager nfs iscsi multipath lvm mdraid dmraid fcoe nvmf virtiofs biosdevname" \
    --add "systemd systemd-initrd systemd-veritysetup dm tpm2-tss" \
    --add-drivers "erofs nvme ahci virtio_blk virtio_pci sd_mod dm-verity" \
    /out/initrd
cp "${kernels[0]}" /out/vmlinuz
