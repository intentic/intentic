#!/usr/bin/env bash
# What metal.py has the rescue do, on the PC itself: box.sh <verb> ... The stick is mounted on /stick (rescue-start.sh).
set -euo pipefail
stick=/stick metal=/stick/metal run=/run/rescue
die() { echo "$*" >&2; exit 1; }
part() { case $1 in *[0-9]) echo "${1}p$2" ;; *) echo "$1$2" ;; esac; }
stick_disk() { echo "/dev/$(lsblk -dnro PKNAME "$(cat $run/stick)")"; }
# The disk under test by its serial number: names move, and the wrong one would be erased.
disk() {
  local found
  found=$(lsblk -dbnrpo NAME,SERIAL,TYPE | awk -v s="$1" '$2 == s && $3 == "disk" { print $1 }')
  [ "$(echo "$found" | grep -c .)" = 1 ] || die "there is no one disk with the serial number $1"
  [ "$found" != "$(stick_disk)" ] || die "$1 is the rescue's own stick"
  echo "$found"
}
entries() { efibootmgr | sed -n 's/^Boot\([0-9A-F]\{4\}\)\*\{0,1\} \(.*\)/\1 \2/p'; }
entry_of() { entries | grep -i -m1 "$1" | cut -d' ' -f1 || true; }
settle() { sync; udevadm settle; }
# A table that was changed, for the kernel and for everything that asks udev, which only looks when told to.
reread() { sync; partx -u "$1" || true; udevadm trigger --settle --subsystem-match=block; }

case $1 in
facts)
  echo "== machine"; cat /sys/class/dmi/id/{sys_vendor,product_name,bios_version,bios_date} 2> /dev/null; grep -m1 'model name' /proc/cpuinfo; free -h | sed -n 2p
  echo "== firmware"; efibootmgr
  od -An -tu1 -j4 /sys/firmware/efi/efivars/SecureBoot-* 2> /dev/null | awk '{ print "Secure Boot: " ($1 ? "on" : "off") }'
  echo "chip: $(cat /sys/class/tpm/tpm0/tpm_version_major 2> /dev/null || echo none)"
  echo "watchdog: $(cat /sys/class/watchdog/watchdog0/identity 2> /dev/null || echo none)"
  echo "== disks"; lsblk -o NAME,SIZE,TRAN,MODEL,SERIAL,FSTYPE,PARTLABEL,LABEL
  echo "== network"; ip -br address; iw dev 2> /dev/null | grep -E 'Interface|ssid' || true
  echo "== devices"; lspci -nnk
  ;;
# What is on the disk that is not this system's: nothing, or a line for each.
strangers)
  d=$(disk "$2")
  lsblk -nro PARTLABEL,FSTYPE,SIZE,LABEL "$d" | tail -n +2 | grep -v '^intentic-\(boot\|root-a\|root-b\|data\) ' | sed 's/\\x20/ /g' || true
  [ -n "$(lsblk -nro PARTLABEL "$d" | tail -n +2)" ] || { [ -z "$(wipefs -n "$d")" ] || echo "something without partitions"; }
  ;;
# The stick as anybody can make it is one FAT partition. The system under test needs places on it, like its own stick has.
# All of this system is in memory, and so is what was on the stick while it is written anew.
settle-stick)
  s=$(stick_disk)
  if [ "$(lsblk -nro PARTLABEL "$(cat $run/stick)")" = intentic-rescue ]; then echo "already"; exit 0; fi
  [ "$(lsblk -dnro TRAN "$s")" = usb ] || die "the rescue is on $s, which is not a stick"
  [ "$(blockdev --getsize64 "$s")" -ge 7000000000 ] || die "the stick is smaller than 8 GB"
  keep=/run/rescue-keep; mkdir -p $keep; mount -t tmpfs -o size=2G tmpfs $keep
  cp -r $stick/. $keep/; (cd $keep && find . -type f -exec sha256sum {} +) > /run/rescue-sums
  umount $stick
  wipefs -qa "$(cat $run/stick)" "$s"; sgdisk -Z "$s" > /dev/null 2>&1 || true
  sgdisk -n 1:2048:+2G -t 1:ef00 -c 1:intentic-rescue -n 2:0:+128M -t 2:ef00 -c 2:intentic-boot \
    -n 3:0:+4G -t 3:8b6f5a1e-4d4b-4f3f-9f0a-1d1f1c0e0a01 -c 3:intentic-root-a "$s" > /dev/null
  reread "$s"
  mkfs.vfat -F 32 -n RESCUE "$(part "$s" 1)" > /dev/null
  part "$s" 1 > $run/stick
  mount -t vfat -o umask=077,flush "$(part "$s" 1)" $stick
  cp -r $keep/. $stick/; settle; echo 3 > /proc/sys/vm/drop_caches
  (cd $stick && sha256sum -c --quiet /run/rescue-sums) || die "the stick does not hold what was written to it: use another one, now, while this still runs"
  umount $keep
  # The firmware's own entry for a stick may be gone with the partition it named.
  before=$(entries | cut -d' ' -f1 | sort)
  efibootmgr -q -c -d "$s" -p 1 -L "Intentic rescue" -l '\EFI\BOOT\BOOTX64.EFI'
  mine=$(comm -13 <(echo "$before") <(entries | cut -d' ' -f1 | sort) | head -n 1)
  echo "$mine" > $metal/entry
  settle; echo "laid out anew; entry $mine"
  ;;
# The rescue itself, a newer one, from standard input with its sum. It lies beside the old one and is started once (go new);
# only from inside it does keep-rescue put it in the old one's place.
put-rescue)
  cat > $stick/EFI/BOOT/NEW.EFI; settle; echo 3 > /proc/sys/vm/drop_caches
  [ "$(sha256sum < $stick/EFI/BOOT/NEW.EFI | cut -d' ' -f1)" = "$2" ] || { rm -f $stick/EFI/BOOT/NEW.EFI; die "the copy is damaged"; }
  ;;
keep-rescue)
  new=$(entry_of '[\]NEW[.]EFI'); [ "$new" = "$(cat $metal/entry)" ] || die "this is not the new rescue"
  mv -f $stick/EFI/BOOT/NEW.EFI $stick/EFI/BOOT/BOOTX64.EFI; settle
  efibootmgr -q -b "$new" -B
  old=$(entry_of 'Intentic rescue'); [ -n "$old" ] || die "the firmware has no entry for the rescue any more"
  efibootmgr -q -o "$old,$(efibootmgr | sed -n 's/^BootOrder: //p' | tr , '\n' | grep -vix "$old" | paste -sd,)"
  echo "$old" > $metal/entry; settle
  ;;
# The two parts of an image's own stick, each from standard input, with its sum: put-kernel <sum>, put-root <sum> <partition uuid>
put-kernel)
  p=$(part "$(stick_disk)" 2)
  mkfs.vfat -F 32 -n INTENTIC "$p" > /dev/null; mkdir -p /run/boot; mount -t vfat "$p" /run/boot
  mkdir -p /run/boot/EFI/BOOT; cat > /run/boot/EFI/BOOT/BOOTX64.EFI; umount /run/boot
  settle; echo 3 > /proc/sys/vm/drop_caches; mount -t vfat -o ro "$p" /run/boot
  got=$(sha256sum < /run/boot/EFI/BOOT/BOOTX64.EFI | cut -d' ' -f1); umount /run/boot
  [ "$got" = "$2" ] || die "the kernel on the stick is damaged"
  ;;
# What connects the machine to its owner's sandbox (../image/root/usr/lib/os/enroll), beside the kernel and from standard
# input. It is there for the length of an install: the stick is not encrypted, and it stays in the PC.
put-enroll|drop-enroll)
  p=$(part "$(stick_disk)" 2); mkdir -p /run/boot; mount -t vfat -o umask=077 "$p" /run/boot
  if [ "$1" = put-enroll ]; then cat > /run/boot/intentic-enroll.json; else rm -f /run/boot/intentic-enroll.json; fi
  umount /run/boot; settle
  ;;
put-root)
  s=$(stick_disk); p=$(part "$s" 3)
  zstd -dc | dd of="$p" bs=4M iflag=fullblock oflag=direct conv=notrunc status=none 2> /dev/null || die "the root does not fit on the stick, or the stick broke"
  settle; echo 3 > /proc/sys/vm/drop_caches
  [ "$(head -c "$4" "$p" | sha256sum | cut -d' ' -f1)" = "$2" ] || die "the root on the stick is damaged"
  sgdisk -u "3:$3" "$s" > /dev/null; reread "$s"
  ;;
# The kernel looks its root up by the partition's id. The same image on the stick and on the disk would be one too many.
hide-root) s=$(stick_disk); sgdisk -u 3:R "$s" > /dev/null; reread "$s" ;;
hide-disk)
  d=$(disk "$2")
  for n in $(sgdisk -p "$d" 2> /dev/null | awk '$NF ~ /^intentic-root-/ { print $1 }'); do sgdisk -u "$n:R" "$d" > /dev/null; done
  reread "$d"
  ;;
# A job for the next start of the system under test, from standard input: job <seconds>
job) echo "$2" > $metal/limit; cat > $metal/job; settle ;;
no-job) rm -f $metal/job; echo "$2" > $metal/limit; settle ;;
# Starts something once and leaves: go stick|disk|again|new <what for>
go)
  case $2 in
    stick)
      s=$(stick_disk); id=$(blkid -s PARTUUID -o value "$(part "$s" 2)")
      to=$(entry_of "$id")
      if [ -z "$to" ]; then
        order=$(efibootmgr | sed -n 's/^BootOrder: //p')
        efibootmgr -q -c -d "$s" -p 2 -L "Intentic OS under test" -l '\EFI\BOOT\BOOTX64.EFI'
        efibootmgr -q -o "$order"
        to=$(entry_of "$id")
      fi ;;
    disk)
      d=$(disk "$4"); to=
      ids=$(lsblk -nro PARTUUID "$d" | grep . || echo none)
      mine=$(entries | grep -i '[\]EFI[\]intentic[\]' | grep -iF "$ids" | cut -d' ' -f1 || true)
      # The first in the order of those on this disk: the one the system there wants started. Or the only one, in the order or not.
      for e in $(efibootmgr | sed -n 's/^BootOrder: //p' | tr , ' '); do
        if echo "$mine" | grep -qx "$e"; then to=$e; break; fi
      done
      [ -n "$to" ] || [ "$(echo "$mine" | grep -c .)" != 1 ] || to=$mine ;;
    again) to=$(cat $metal/entry) ;;
    new)
      order=$(efibootmgr | sed -n 's/^BootOrder: //p')
      efibootmgr -q -c -d "$(stick_disk)" -p 1 -L "Rescue on trial" -l '\EFI\BOOT\NEW.EFI'
      efibootmgr -q -o "$order"
      to=$(entry_of '[\]NEW[.]EFI') ;;
  esac
  [ -n "$to" ] || die "the firmware has no entry that starts the $2"
  printf 'what=%s\nfor=%s\nat=%s\n' "$2" "$3" "$(date +%s)" > $metal/away
  efibootmgr -q -n "$to"
  settle; umount $stick
  echo "starting $(entries | grep "^$to" | cut -c1-90)"
  systemd-run -q --on-active=1 systemctl reboot
  ;;
use) echo "use 0" > $metal/boot; settle ;;
no-use) rm -f $metal/boot; settle ;;
# Everything the stick tells about what happened, as an archive; and then, once it was received, not any more.
evidence) cd $metal; { find runs crashes history last -maxdepth 0 -print0 2> /dev/null || true; } | tar -c --null -T - ;;
forget) rm -rf $metal/runs $metal/crashes; settle ;;
# Entries of systems that are not there any more: each reinstall gives the disk's partitions new ids, and firmwares have
# room for only so many.
tidy)
  all=$(lsblk -nro PARTUUID)
  entries | grep '^[0-9A-F]* Intentic OS' | while read -r e line; do
    # Some firmwares leave no more than the name of one whose partition is gone.
    id=$(echo "$line" | grep -oiE 'GPT,[0-9a-f-]{36}' | cut -d, -f2 || true)
    { [ -z "$id" ] || ! echo "$all" | grep -qi "$id"; } && efibootmgr -q -b "$e" -B && echo "forgot $e"
  done || true
  ;;
# The Windows that was here, from the drive its backup is on (restore.sh there asks before it writes).
windows)
  mkdir -p /run/backup
  for p in $(lsblk -nrpo NAME,FSTYPE | awk '$2 ~ /^(ntfs|exfat)$/ { print $1 }'); do
    mount -t ntfs3 -o ro "$p" /run/backup 2> /dev/null || mount -t exfat -o ro "$p" /run/backup 2> /dev/null || continue
    for f in /run/backup/*/restore.sh; do [ ! -f "$f" ] || { cd "$(dirname "$f")"; bash ./restore.sh "$(disk "$2")"; exit; }; done
    umount /run/backup
  done
  die "no connected drive holds the backup (a folder with restore.sh in it)" ;;
*) die "no such verb: $1" ;;
esac
