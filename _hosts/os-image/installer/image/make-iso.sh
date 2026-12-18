#!/bin/bash
# The image installer ISO, from a raw disk bootc-image-builder made of the OS image (disk.sh --type iso runs this in a
# privileged container of that same image, whose kernel, dracut and tools the installer's boot environment is made of):
#
#   make-iso.sh DISK.raw OUT.iso [MENU_SECONDS]
#
# 1. The payload: the raw disk taken apart into what `install` writes. Its BIOS boot code and partition, its EFI system
#    partition's files, and its /boot and root filesystems, each re-made as an XFS image with 4 KiB sectors (so it
#    mounts on a 4K-sector disk or LUKS volume, which bootc-image-builder's 512-byte one would not) and, for the root,
#    16 GiB allocation groups in a 32 GiB filesystem (grown on a 4 TB disk that is 250 of them, where the 8 GiB ones
#    of a filesystem made to fit would be 500), copied over with xfsdump | xfsrestore and checked file by file. Same
#    UUIDs and labels as the originals, which the boot entries and fstab name. Each with a map of the blocks it uses,
#    all install writes of it, checked by writing it through the map. Packed into a squashfs with zstd.
# 2. The boot environment: the image's own kernel, and an initramfs dracut makes from the image with the installer and
#    the tools it calls (intentic-install.target instead of a root to switch to).
# 3. The ISO: an EFI system partition image (Fedora's signed shim and GRUB from the image, and the menu) appended as
#    the ISO's second partition and its El Torito EFI boot image, so the same file boots as a CD and written to a USB
#    stick, under Secure Boot. UEFI only. The menu again, the kernel, the initramfs, the payload and its verity tree in the
#    ISO's tree.
set -euo pipefail
# So a failure inside $(...) (remake's) stops the build too.
shopt -s inherit_errexit
RAW="$1"
ISO="$2"
WAIT="${3:-5}"
HERE="$(cd "$(dirname "$0")" && pwd)"
LABEL=INTENTIC-OS
ROOT_SIZE=32G
ROOT_AGCOUNT=2

work=$(mktemp -d "$(dirname "$ISO")/.image-build.XXXXXX")
loops=()
cleanup() {
    umount -q "$work"/mnt/* 2>/dev/null || true
    cryptsetup close intentic-mapcheck 2>/dev/null || true
    for loop in "${loops[@]}"; do losetup -d "$loop" 2>/dev/null || true; done
    rm -rf "$work"
}
trap cleanup EXIT
say() { echo "make-iso.sh: $*"; }

say "tools"
dnf -y install veritysetup squashfs-tools xorriso mtools xfsdump > "$work/dnf.log" 2>&1 || { cat "$work/dnf.log" >&2; exit 1; }

# --- 1. The payload --------------------------------------------------------------------------------------------------
payload=$work/payload
mkdir -p "$payload/esp" "$work/mnt/src" "$work/mnt/dst" "$work/iso" "$work/espimg"
# start size type of partition N, in 512-byte sectors.
partition() { sfdisk -d "$RAW" | sed -n "s|^$RAW$1 : start= *\([0-9]*\), size= *\([0-9]*\), type=\([0-9A-F-]*\).*|\1 \2 \3|p"; }
loop() { local start size; read -r start size _ < <(partition "$1"); losetup --show -f -r -o $((start * 512)) --sizelimit $((size * 512)) "$RAW"; }
read -r bios_start bios_size bios_type < <(partition 1)
read -r esp_start esp_size esp_type < <(partition 2)
read -r boot_start boot_size boot_type < <(partition 3)
read -r root_start _ root_type < <(partition 4)
# The layout install reproduces; another one from bootc-image-builder is a loud stop here, not a broken install.
[ "$bios_type" = 21686148-6449-6E6F-744E-656564454649 ] && [ "$esp_type" = C12A7328-F81F-11D2-BA4B-00A0C93EC93B ] \
    && [ "$boot_type" = BC13C2FF-59E6-4262-A352-B275FD6F7172 ] && [ "$root_type" = 0FC63DAF-8483-4772-8E79-3D69D8477DE4 ] \
    || { echo "make-iso.sh: $RAW is not BIOS boot, ESP, /boot, root:" >&2; sfdisk -d "$RAW" >&2; exit 1; }

dd if="$RAW" of="$payload/mbr.bin" bs=440 count=1 status=none
dd if="$RAW" of="$payload/biosboot.img" bs=512 skip="$bios_start" count="$bios_size" status=none

esp=$(loop 2); loops+=("$esp")
# -p, here and below: blkid's cache answers for a loop device from what it held before, another partition's
# filesystem when the device is reused within its two seconds.
esp_label=$(blkid -p -s LABEL -o value "$esp")
esp_uuid=$(blkid -p -s UUID -o value "$esp")
mount -o ro "$esp" "$work/mnt/src"
cp -R "$work/mnt/src/." "$payload/esp/"
umount "$work/mnt/src"

# An XFS image in a sparse file re-made from partition $1: $2 the file, $3 the size, then mkfs.xfs's own options.
remake() {
    local source uuid label part="$1" image="$2" size="$3"
    shift 3
    source=$(loop "$part")
    uuid=$(blkid -p -s UUID -o value "$source")
    label=$(blkid -p -s LABEL -o value "$source")
    truncate -s "$size" "$image"
    mkfs.xfs -q -f -s size=4096 -m uuid="$uuid" -L "$label" "$@" "$image"
    mount -o ro "$source" "$work/mnt/src"
    # nouuid: the copy has the original's UUID, which XFS will not mount twice at once.
    mount -o loop,nouuid "$image" "$work/mnt/dst"
    xfsdump -J -l 0 -L payload -M payload - "$work/mnt/src" 2> "$work/xfsdump.log" \
        | xfsrestore -J - "$work/mnt/dst" > "$work/xfsrestore.log" 2>&1 \
        || { tail "$work/xfsdump.log" "$work/xfsrestore.log" >&2; exit 1; }
    # The copy must hold what the original did: every path with its type, mode, owner, link count, size (a file's: a
    # directory's is its on-disk format's), extended attributes (SELinux labels) and inode flags (ostree's immutable
    # deployment).
    local side
    for side in src dst; do
        (cd "$work/mnt/$side" && find . \( -type d -printf '%p d %m %U %G %n\n' \) -o -printf '%p %y %m %U %G %n %s %l\n' \
            | LC_ALL=C sort > "$work/$side.files"
         # One line a file, sorted: the two filesystems list a directory in different orders.
         getfattr -R -h -d -m - --absolute-names . 2>/dev/null | awk 'BEGIN { RS = ""; FS = "\n" } { $1 = $1; print }' \
            | LC_ALL=C sort > "$work/$side.xattrs" || true
         find . -xdev \( -type d -o -type f \) -exec lsattr -d {} + 2>/dev/null | LC_ALL=C sort > "$work/$side.flags" || true)
    done
    for what in files xattrs flags; do
        cmp -s "$work/src.$what" "$work/dst.$what" || { echo "make-iso.sh: the re-made $label differs in $what:" >&2; diff "$work/src.$what" "$work/dst.$what" | head -20 >&2; exit 1; }
    done
    umount "$work/mnt/dst" "$work/mnt/src"
    losetup -d "$source"
    xfs_repair -n "$image" > /dev/null 2>&1 || { echo "make-iso.sh: the re-made $label does not check clean" >&2; exit 1; }
    echo "$uuid"
}
say "payload: /boot"
boot_uuid=$(remake 3 "$payload/boot.img" $((boot_size * 512)))
say "payload: root"
root_uuid=$(remake 4 "$payload/root.img" "$ROOT_SIZE" -d agcount="$ROOT_AGCOUNT")

# The boot entry names the two by these UUIDs, which install points at the new disk's.
mount -o ro,loop,nouuid "$payload/boot.img" "$work/mnt/src"
grep -q "root=UUID=$root_uuid .*boot=UUID=$boot_uuid" "$work"/mnt/src/loader/entries/*.conf \
    || { echo "make-iso.sh: the boot entry does not name root $root_uuid and /boot $boot_uuid:" >&2; cat "$work"/mnt/src/loader/entries/*.conf >&2; exit 1; }
umount "$work/mnt/src"

# What install writes of each: every block but the filesystem's free space (its own free-space btree, which is what
# xfs_copy reads), as "offset length" lines in bytes, a run cut at 32 MiB so parallel writers share it out, a free gap
# under 1 MiB written over rather than skipped.
usedmap() {
    local bs agblocks dblocks
    read -r bs agblocks dblocks < <(xfs_db -r -c "sb 0" -c "p blocksize agblocks dblocks" "$1" | awk '{ printf "%s ", $3 } END { print "" }')
    xfs_db -r -c "freesp -d" "$1" \
        | awk -v agb="$agblocks" 'NF == 3 && $1 ~ /^[0-9]+$/ && $2 ~ /^[0-9]+$/ && $3 ~ /^[0-9]+$/ { printf "%.0f %.0f\n", $1 * agb + $2, $3 }' \
        | sort -n | awk -v bs="$bs" -v total="$dblocks" -v gap=$((1048576 / bs)) -v chunk=$((33554432 / bs)) '
            function emit(s, e,    n) { for (; s < e; s += n) { n = e - s; if (n > chunk) n = chunk; printf "%.0f %.0f\n", s * bs, n * bs } }
            $2 >= gap { if ($1 > pos) emit(pos, $1); pos = $1 + $2 }
            END { if (pos < total) emit(pos, total) }'
}
# The map must hold the whole filesystem: written through it onto a device that reads back noise wherever it was not
# written (dm-crypt with a throwaway key, as the installed disk's LUKS volume does), the copy must check clean.
mapcheck() {
    local image="$1" map="$2" file=$work/mapcheck.img device offset length used mapped
    used=$(xfs_db -r -c "sb 0" -c "p blocksize dblocks fdblocks" "$image" | awk '{ v[NR] = $3 } END { printf "%.0f", v[1] * (v[2] - v[3]) }')
    mapped=$(awk '{ s += $2 } END { printf "%.0f", s }' "$map")
    [ "$mapped" -ge "$used" ] || { echo "make-iso.sh: $(basename "$map") holds $mapped bytes of $used in use" >&2; exit 1; }
    truncate -s "$(stat -c %s "$image")" "$file"
    device=$(losetup --show -f "$file")
    loops+=("$device")
    cryptsetup open --type plain --cipher aes-xts-plain64 --key-size 256 --key-file /dev/urandom "$device" intentic-mapcheck
    while read -r offset length; do
        dd if="$image" of=/dev/mapper/intentic-mapcheck bs=4M iflag=skip_bytes,count_bytes oflag=seek_bytes conv=notrunc \
            status=none skip="$offset" seek="$offset" count="$length"
    done < "$map"
    sync
    xfs_repair -n /dev/mapper/intentic-mapcheck > "$work/mapcheck.log" 2>&1 \
        || { echo "make-iso.sh: $(basename "$image") written through its map does not check clean:" >&2; tail "$work/mapcheck.log" >&2; exit 1; }
    cryptsetup close intentic-mapcheck
    losetup -d "$device"
    rm -f "$file"
    say "payload: $(basename "$map"), $(wc -l < "$map") runs, $((mapped / 1048576)) MiB"
}
for name in boot root; do
    usedmap "$payload/$name.img" > "$payload/$name.map"
    mapcheck "$payload/$name.img" "$payload/$name.map"
done

cat > "$payload/layout.env" <<EOF
# Written by make-iso.sh: the disk install lays down (sfdisk offsets) and the UUIDs the payload's files name.
BIOSBOOT_START=$((bios_start / 2))KiB BIOSBOOT_SIZE=$((bios_size / 2))KiB BIOSBOOT_TYPE=$bios_type
ESP_START=$((esp_start / 2))KiB ESP_SIZE=$((esp_size / 2))KiB ESP_TYPE=$esp_type ESP_LABEL=$esp_label
BOOT_START=$((boot_start / 2))KiB BOOT_SIZE=$((boot_size / 2))KiB BOOT_TYPE=$boot_type
ROOT_START=$((root_start / 2))KiB ROOT_TYPE=$root_type
ROOT_START_BYTES=$((root_start * 512)) ROOT_BYTES=$(stat -c %s "$payload/root.img")
SRC_BOOT_UUID=$boot_uuid SRC_ROOT_UUID=$root_uuid SRC_ESP_UUID=$esp_uuid
EOF
say "payload: squashfs"
mksquashfs "$payload" "$work/iso/payload.squashfs" -comp zstd -Xcompression-level 15 -b 1M -noappend -no-xattrs \
    -all-root -quiet -no-progress
# Bind the hash tree to the installer, independently of the files on the removable medium.
veritysetup format --root-hash-file="$work/payload.root" "$work/iso/payload.squashfs" "$work/iso/payload.verity"
veritysetup verify --root-hash-file="$work/payload.root" "$work/iso/payload.squashfs" "$work/iso/payload.verity"

# --- 2. The boot environment -----------------------------------------------------------------------------------------
kver=$(ls /usr/lib/modules)
[ "$(echo "$kver" | wc -w)" -eq 1 ] || { echo "make-iso.sh: expected one kernel, found: $kver" >&2; exit 1; }
say "initramfs for $kver"
mkdir -p "$work/iso/images" "$work/iso/EFI/BOOT" "$work/espimg/EFI/BOOT"
# /root is the image's link to /var/roothome, which a container of it lacks: dracut copies the link and fails on it.
mkdir -p "$(readlink -f /root)"
# Nor is there a syslog here for Fedora's sysloglvl=5 to log to (an error line per build, otherwise).
echo 'sysloglvl=0' > /etc/dracut.conf.d/99-intentic-build.conf
dracut --quiet --force --no-hostonly --reproducible --kver "$kver" \
    --omit "ostree bootc plymouth drm simpledrm network network-manager nfs iscsi multipath lvm mdraid dmraid fcoe nvmf virtiofs biosdevname" \
    --add "systemd systemd-initrd crypt dm tpm2-tss" \
    --add-drivers "isofs squashfs loop sr_mod cdrom usb_storage uas nvme ahci virtio_blk virtio_scsi sd_mod mmc_block sdhci_pci xfs vfat nls_cp437 nls_iso8859-1 dm_crypt dm-verity" \
    --install "xfs_db xfs_growfs nproc sfdisk wipefs blockdev veritysetup cryptsetup systemd-cryptenroll efibootmgr mkfs.vfat blkid lsblk partx udevadm getfattr setfattr rm od tr awk sed grep seq timeout cut tail head wc basename dd cp mkdir chmod sync" \
    --include "$work/payload.root" /usr/lib/intentic-payload.root \
    --include /usr/lib/intentic-os/release.json /usr/lib/intentic-os/release.json \
    --include "$HERE/install" /usr/libexec/intentic-install \
    --include "$HERE/intentic-install.service" /usr/lib/systemd/system/intentic-install.service \
    --include "$HERE/intentic-install.target" /usr/lib/systemd/system/intentic-install.target \
    "$work/iso/images/initrd.img"
cp "/usr/lib/modules/$kver/vmlinuz" "$work/iso/images/vmlinuz"

# --- 3. The ISO ------------------------------------------------------------------------------------------------------
shim=$(ls -d /usr/lib/efi/shim/*/EFI)
grub=$(ls -d /usr/lib/efi/grub2/*/EFI)
cp "$shim/BOOT/BOOTX64.EFI" "$shim/fedora/mmx64.efi" "$grub/fedora/grubx64.efi" "$work/espimg/EFI/BOOT/"
# GRUB reads its menu beside itself: on the EFI system partition from a USB stick, in the ISO9660 tree from a CD (the
# firmware loads the partition's image, GRUB then sees the disc). The menu finds the kernel in the ISO's tree.
sed "s/@WAIT@/$WAIT/" "$HERE/grub.cfg" > "$work/iso/EFI/BOOT/grub.cfg"
cp "$work/iso/EFI/BOOT/grub.cfg" "$work/espimg/EFI/BOOT/grub.cfg"
esp_mib=$(( $(du -sm "$work/espimg" | cut -f1) + 2 ))
truncate -s "${esp_mib}M" "$work/esp.img"
mkfs.vfat -n INTENTIC "$work/esp.img" > /dev/null
mcopy -s -i "$work/esp.img" "$work/espimg/EFI" ::/
say "ISO"
rm -f "$ISO"
xorriso -as mkisofs -o "$ISO" -iso-level 3 -R -J -V "$LABEL" \
    -partition_offset 16 -appended_part_as_gpt \
    -append_partition 2 C12A7328-F81F-11D2-BA4B-00A0C93EC93B "$work/esp.img" \
    -iso_mbr_part_type EBD0A0A2-B9E5-4433-87C0-68B6B72699C7 \
    -e --interval:appended_partition_2:all:: -no-emul-boot \
    "$work/iso" > "$work/xorriso.log" 2>&1 || { cat "$work/xorriso.log" >&2; exit 1; }
say "$(basename "$ISO"): $(( $(stat -c %s "$ISO") / 1048576 )) MiB, payload $(( $(stat -c %s "$work/iso/payload.squashfs") / 1048576 )) MiB"
