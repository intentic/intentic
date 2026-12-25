# What the rescue does at every start, before anybody can reach it (../nix/rescue.nix). It finds its stick, makes sure the
# firmware comes back here, saves what the last start left behind, and then either starts the disk or waits.
#
# On the stick, in metal/:
#   authorized_keys, host_key   who may come in, and how they know it is this PC
#   wifi                        the network's name and its password, a line each
#   entry                       this rescue's number in the firmware's menu, for the system under test
#   boot                        `use N`: start the disk by itself, N starts so far without one that worked
#   away                        what the PC was sent to do; `last` once it is back
#   crashes/                    what kernels said as they died
#   history                     a line for every start
run=/run/rescue
stick=/stick
mkdir -p "$run" "$stick"
echo rescue > "$run/role"
say() { echo "  $*" >> "$run/said"; echo "$*"; }

find_stick() {
  local part
  for part in $(blkid -c /dev/null -o device -t TYPE=vfat); do
    mount -t vfat -o umask=077,flush "$part" "$stick" 2> /dev/null || continue
    if [ -e "$stick/metal/authorized_keys" ]; then
      # The power goes while it is written to, again and again.
      umount "$stick" && timeout 60 fsck.vfat -a "$part" > "$run/fsck" 2>&1
      mount -t vfat -o umask=077,flush "$part" "$stick" || return 1
      rm -f "$stick"/FSCK*.REC
      echo "$part" > "$run/stick"
      return 0
    fi
    umount "$stick"
  done
  return 1
}
found=
for _ in $(seq 60); do
  if find_stick; then found=1; break; fi
  sleep 1
done
[ -n "$found" ] || { say "The rescue stick cannot be read, so nobody can sign in. Make it again."; exit 0; }
metal=$stick/metal

# ---- the way back: whatever the firmware just started this from comes first from now on
now=$(efibootmgr | sed -n 's/^BootCurrent: //p')
order=$(efibootmgr | sed -n 's/^BootOrder: //p')
if [ -n "$now" ]; then
  echo "$now" > "$metal/entry"
  rest=$(echo "$order" | tr , '\n' | grep -vix "$now" | paste -sd, || true)
  [ "${order%%,*}" = "$now" ] || efibootmgr -q -o "$now${rest:+,$rest}" || say "The firmware did not take the boot order."
fi
# A firmware that keeps it would go round in circles.
[ -z "$(efibootmgr | sed -n 's/^BootNext: //p')" ] || efibootmgr -q -N || true

# ---- who may come in, and over what
install -m 600 "$metal/host_key" "$run/host_key" || true
install -m 600 "$metal/authorized_keys" "$run/authorized_keys"
if [ -s "$metal/wifi" ]; then
  { IFS= read -r ssid; IFS= read -r password; } < <(tr -d '\r' < "$metal/wifi"; echo) || true
  mkdir -p /var/lib/iwd
  # A laptop may come with its radio switched off, and remember that for whoever starts next.
  rfkill unblock wifi || true
  # A name of plain letters is the file's own. Any other has to be in hexadecimal, and only any other.
  case $ssid in
    *[!A-Za-z0-9\ _-]*) file="=$(printf %s "$ssid" | od -An -v -tx1 | tr -d ' \n')" ;;
    *) file=$ssid ;;
  esac
  # A backslash and a space in front mean something in its files.
  password=$(printf %s "$password" | sed 's/\\/\\\\/g; s/^ /\\s/')
  printf '[Security]\nPassphrase=%s\n' "$password" > "/var/lib/iwd/$file.psk"
  chmod 600 /var/lib/iwd/*
fi

# ---- what the last start left behind
modprobe efi_pstore 2> /dev/null || true
crashed=
if [ -n "$(ls -A /sys/fs/pstore 2> /dev/null)" ]; then
  crashed=$(date -u +%Y%m%dT%H%M%S)
  mkdir -p "$metal/crashes/$crashed"
  # Each one is removed from the firmware's memory only once it is on the stick: that memory is small, and full it starts nothing.
  for f in /sys/fs/pstore/*; do cp "$f" "$metal/crashes/$crashed/" && sync -f "$metal/crashes" && rm -f "$f"; done
  echo "$crashed" > "$run/crashed"
fi
away=$(cat "$metal/away" 2> /dev/null || true)
rm -f "$metal/last"
if [ -n "$away" ]; then
  mv "$metal/away" "$metal/last"
  [ -z "$crashed" ] || echo "crashed=$crashed" >> "$metal/last"
fi
echo "$(date -u +%FT%TZ) rescue entry=${now:-?} back-from=[${away//$'\n'/ }]${crashed:+ crashed=$crashed}" >> "$metal/history"
sync -f "$metal"

# ---- a PC in use goes on to its disk, unless that has not worked three times
read -r word tries < "$metal/boot" 2> /dev/null || word=
if [ "$word" = use ]; then
  # The first of its own that the system under test left in the order is the one it wants started.
  target=
  for id in $(efibootmgr | sed -n 's/^BootOrder: //p' | tr , ' '); do
    if efibootmgr | grep -i "^Boot$id" | grep -qi '[\]EFI[\]intentic[\]'; then target=$id; break; fi
  done
  if [ -z "$target" ]; then say "The disk has no system to start."
  elif [ "${tries:-0}" -ge 3 ]; then say "The system on the disk did not work $tries times, so it is not started again."
  else
    echo "use $((${tries:-0} + 1))" > "$metal/boot"
    printf 'what=use\n' > "$metal/away"
    if efibootmgr -q -n "$target" && umount "$stick"; then systemctl --no-block reboot; exit 0; fi
    say "The disk could not be started."
  fi
fi
say "Ready."
