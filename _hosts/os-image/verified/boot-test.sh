#!/bin/bash
# A private OVMF variable store and swtpm state. No host firmware changes, networking or disk writes.
set -euo pipefail
ovmf=/usr/share/edk2/ovmf
cert=$1 disk=$2
case ${PILOT_STORAGE:-virtio} in
    virtio) storage=virtio-blk-pci,drive=os,iommu_platform=on,disable-legacy=on ;;
    nvme) storage=nvme,drive=os,serial=intentic-test ;;
    *) echo "Use virtio or nvme" >&2; exit 2 ;;
esac
iommu=(-device intel-iommu)
if [[ ${3:-} == --without-iommu ]]; then iommu=(); fi
mkdir -p tpm
qemu-img convert -f qcow2 -O raw "$ovmf/OVMF_VARS_4M.qcow2" blank.fd
virt-fw-vars -i blank.fd -o test-vars.fd --enroll-cert "$cert" --no-microsoft \
    --add-db 2ee2271e-ada4-47a8-89a6-d97960b5ee3a "$cert" --secure-boot
swtpm socket --tpm2 --tpmstate dir=tpm --ctrl type=unixio,path=tpm/sock --pid file=tpm/pid --daemon
trap 'if [[ -s tpm/pid ]]; then kill "$(cat tpm/pid)" 2>/dev/null || true; fi' EXIT
qemu-system-x86_64 -enable-kvm -cpu host -m 4096 -smp 2 -machine q35,smm=on \
    -global driver=cfi.pflash01,property=secure,value=on \
    -drive "if=pflash,format=qcow2,unit=0,file=$ovmf/OVMF_CODE_4M.secboot.qcow2,readonly=on" \
    -drive if=pflash,format=raw,unit=1,file=test-vars.fd \
    -chardev socket,id=tpm,path=tpm/sock -tpmdev emulator,id=tpm0,chardev=tpm -device tpm-crb,tpmdev=tpm0 \
    "${iommu[@]}" -drive "file=$disk,if=none,id=os,format=raw,readonly=on" -device "$storage" -nic none -display none -serial stdio -monitor none -no-reboot
