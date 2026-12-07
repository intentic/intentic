#!/usr/bin/env bash
# The installer ISO's boot menu, rewritten in place: disk.sh runs this in a Fedora container on the ISO that
# bootc-image-builder made (bash boot-menu.sh ISO [SECONDS]).
#
# bootc-image-builder's menu counts down for 60 seconds before it boots its first entry, and names that entry after the
# image's os-release ("Install Fedora Linux 44"). The first entry is the unattended install that erases the first
# internal disk, so a person who walked away lost a minute for nothing, and one who stayed read a name that did not say
# what it does. Here the countdown is SECONDS (5 by default; any key stops it) and the entries say Intentic OS.
#
# The menu is in three places: /boot/grub2/grub.cfg (BIOS), /EFI/BOOT/grub.cfg in the ISO's tree, and the same file
# inside the EFI system partition, a FAT image appended to the ISO as its own partition, which is the one UEFI firmware
# actually boots (also kept as /images/efiboot.img). xorriso replays the ISO's boot setup with the new partition and
# files, and the checksum that "Test this media" checks is implanted again for the new bytes.
set -euo pipefail
ISO="$1"
SECONDS_TO_WAIT="${2:-5}"
case "$SECONDS_TO_WAIT" in '' | *[!0-9]*) echo "boot-menu.sh: SECONDS is a whole number" >&2; exit 2 ;; esac
[ -f "$ISO" ] || { echo "boot-menu.sh: no ISO at $ISO" >&2; exit 2; }

if ! { command -v xorriso && command -v mcopy && command -v implantisomd5; } >/dev/null; then
    dnf -y install xorriso mtools isomd5sum > /tmp/boot-menu-dnf.log 2>&1 \
        || { cat /tmp/boot-menu-dnf.log >&2; echo "boot-menu.sh: could not install xorriso, mtools and isomd5sum" >&2; exit 1; }
fi

work=$(mktemp -d "$(dirname "$ISO")/.boot-menu.XXXXXX")
trap 'rm -rf "$work"' EXIT
cd "$work"
xorriso -osirrox on -indev "$ISO" \
    -extract /EFI/BOOT/grub.cfg efi.cfg \
    -extract /boot/grub2/grub.cfg bios.cfg \
    -extract /images/efiboot.img efiboot.img 2>/dev/null
chmod u+w efi.cfg bios.cfg efiboot.img

for cfg in efi.cfg bios.cfg; do
    grep -q '^set timeout=' "$cfg" || { echo "boot-menu.sh: $cfg has no 'set timeout=' to change" >&2; exit 1; }
    sed -i -E \
        -e "s/^set timeout=.*/set timeout=$SECONDS_TO_WAIT/" \
        -e "s/'Install [^']*Linux [0-9]+'/'Install Intentic OS (erases the first internal disk)'/" \
        -e "s/'Test this media \& install [^']*Linux [0-9]+'/'Test this media, then install Intentic OS'/" \
        -e "s/'Install [^']*Linux [0-9]+ in basic graphics mode'/'Install Intentic OS in basic graphics mode'/" \
        -e "s/'Rescue a [^']*Linux( [0-9]+)? system'/'Rescue an Intentic OS system'/" \
        "$cfg"
    grep -q "^set timeout=$SECONDS_TO_WAIT\$" "$cfg" && grep -q "'Install Intentic OS (erases" "$cfg" \
        || { echo "boot-menu.sh: $cfg did not take the new menu" >&2; exit 1; }
done
mcopy -o -i efiboot.img efi.cfg ::/EFI/BOOT/grub.cfg

# The EFI system partition's type, as the ISO's own GPT has it (C12A7328-F81F-11D2-BA4B-00A0C93EC93B).
esp_type=$(xorriso -indev "$ISO" -report_el_torito as_mkisofs 2>/dev/null | sed -n "s/^-append_partition 2 \([0-9a-f]*\) .*/\1/p")
[ -n "$esp_type" ] || { echo "boot-menu.sh: the ISO has no appended EFI partition to replace" >&2; exit 1; }

xorriso -indev "$ISO" -outdev new.iso -boot_image any replay \
    -append_partition 2 "$esp_type" efiboot.img \
    -map efi.cfg /EFI/BOOT/grub.cfg \
    -map bios.cfg /boot/grub2/grub.cfg \
    -map efiboot.img /images/efiboot.img > xorriso.log 2>&1 \
    || { cat xorriso.log >&2; echo "boot-menu.sh: xorriso could not write the new ISO" >&2; exit 1; }
implantisomd5 --force new.iso >/dev/null
mv -f new.iso "$ISO"
echo "boot-menu.sh: $(basename "$ISO") boots its install after ${SECONDS_TO_WAIT}s"
