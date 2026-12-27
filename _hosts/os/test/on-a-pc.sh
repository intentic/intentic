#!/usr/bin/bash
# What an image made with OS_HARNESS=1 does on a real PC, where there is no virtio port to talk through: it looks for the
# rescue's stick (../metal), does the job that is on it, and goes back to the rescue. The stick carries both ways, so an
# image whose network does not work can still be told something and still says how it went.
#
# In metal/ on the stick, beside what ../metal/rescue-start.sh names:
#   job       a script for this shell, run once; `limit` seconds it may take
#   runs/N/   one start of this system: what its job said, and everything it can tell about itself
# Whoever signs in and writes /run/metal/hold keeps the system running past its time, and /run/metal/leave ends it.
set -u
me=/run/metal
mkdir -p $me/stick
echo target > $me/role
vars=/sys/firmware/efi/efivars
global=8be4df61-93ca-11d2-aa0d-00e098032b8c
up() { cut -d. -f1 /proc/uptime; }

find_stick() {
    local u
    for u in /sys/class/block/*/uevent; do
        grep -qx 'PARTNAME=intentic-rescue' "$u" 2> /dev/null || continue
        u=${u%/uevent}
        mount -t vfat -o umask=077,flush "/dev/${u##*/}" $me/stick && return 0
    done
    return 1
}
until find_stick; do
    # No stick: a virtual machine, or a PC somebody took it out of.
    [ "$(up)" -lt 60 ] || exit 0
    sleep 0.5
done
metal=$me/stick/metal
mkdir -p "$metal/runs"
n=$(ls "$metal/runs" | sort -n | tail -n 1); out=$metal/runs/$((${n:-0} + 1))
mkdir "$out"
cp /usr/lib/intentic-os/release.json "$out/release.json"
echo "$(date -u +%FT%TZ) target $(cat /usr/lib/intentic-os/release.json)" >> "$metal/history"

# Every word of the kernel's log, and this system's own are in it, as it is said: one that gives itself up is gone in seconds.
setsid bash -c 'while :; do cat /dev/kmsg; sleep 1; done' > "$out/kernel.log" 2> /dev/null &
log=$!
(while sleep 1; do sync -f "$metal" 2> /dev/null || sync; done) &

# ---- the way back: installing and keeping an update both put the disk first in the firmware's order
# Four bytes of flags come first. Nothing can be skipped in these files, only read.
words() { tail -c +5 "$vars/$1-$global" 2> /dev/null | od -An -v -tx1 | tr -d ' \n' | sed 's/\(..\)\(..\)/\2\1 /g'; }
rescue_first() {
    local want order rest w bytes
    want=$(tr 'A-F' 'a-f' < "$metal/entry" 2> /dev/null) || return 1
    while :; do
        order=$(words BootOrder)
        [ "${order%% *}" != "$want" ] || return 0
        rest=''; for w in $order; do [ "$w" = "$want" ] || rest="$rest $w"; done
        bytes='\x07\x00\x00\x00'; for w in $want $rest; do bytes="$bytes\\x${w:2:2}\\x${w:0:2}"; done
        printf "$bytes" > $me/order
        chattr -i "$vars/BootOrder-$global" 2> /dev/null
        # The installer may have added its own meanwhile, and would be written over.
        [ "$(words BootOrder)" != "$order" ] || break
    done
    # One write is one update.
    dd if=$me/order of="$vars/BootOrder-$global" bs=4096 2> /dev/null
}

# ---- signing in
serve() {
    local d=/usr/lib/os/harness
    [ -x $d/dropbear ] || return 0
    mkdir -p $me/keys && chmod 700 $me/keys
    install -m 600 "$metal/authorized_keys" $me/keys/authorized_keys
    $d/dropbearconvert openssh dropbear "$metal/host_key" $me/keys/host_key 2> /dev/null
    # Root has no shell in this system. Here it does.
    sed 's|^root:.*|root:x:0:0:root:/tmp:/bin/sh|' /etc/passwd > $me/passwd && mount --bind $me/passwd /etc/passwd
    while :; do
        # Whenever the firewall was loaded again, the door is gone.
        nft list chain inet os input 2> /dev/null | grep -q 'dport 22 accept' || nft insert rule inet os input tcp dport 22 accept 2> /dev/null
        pidof dropbear > /dev/null || $d/dropbear -E -s -r $me/keys/host_key -D $me/keys 2>> $me/dropbear.log
        sleep 2
    done
}
online() { grep -q '"online":true' /run/os/network.json 2> /dev/null; }
join() {
    [ -s "$metal/wifi" ] || return 0
    local ssid password
    { IFS= read -r ssid; IFS= read -r password; } < <(tr -d '\r' < "$metal/wifi"; echo)
    # What the stick names is for a PC that knows no network, or whose own does not get it online. One that knows some is
    # on the one picked last in seconds, and joining another would be picking that.
    until online; do
        sleep 5
        ! grep -q '^network=' /var/lib/os/wifi.conf 2> /dev/null || [ "$(up)" -ge 90 ] || continue
        online || printf '%s\n' "$password" | os wifi join "$ssid" >> $me/wifi.log 2>&1
    done
}
serve &
join &

# ---- what this system says of itself, now and then, so that one that dies leaves its last words
tell() {
    for w in status services network disks; do os $w > "$out/$w.json" 2>&1; done
    cat /var/log/os/*.log /run/os/*.log 2> /dev/null | tail -c 400000 > "$out/services.log"
    cat $me/wifi.log $me/dropbear.log > "$out/harness.log" 2> /dev/null
    up > "$out/up"
    sync -f "$metal" 2> /dev/null || sync
}
leave() {
    echo "$1" > "$out/ended"
    tell
    rescue_first || echo "could not put the rescue first" >> "$out/ended"
    kill -- "-$log"
    cd / && umount $me/stick || sync
    os restart
    # A stop that gets stuck.
    sleep 90
    reboot -f
}
service() { sed 's/},{/}\n{/g' /run/os/services.json 2> /dev/null | grep "\"name\":\"$1\"" | grep -q "\"state\":\"$2\""; }
# The engine runs, the verdict is in, no update is still on trial, and somebody outside can be reached.
works() { service engine up && service verdict "done" && [ ! -e /run/os/trial ] && online; }

if [ -s "$metal/job" ]; then
    limit=$(cat "$metal/limit" 2> /dev/null); limit=${limit:-900}
    mv "$metal/job" "$out/job.sh"; sync
    cp "$out/job.sh" $me/job.sh
    # Installing puts the disk first: nothing is started from there before the rescue says so.
    (while sleep 1; do rescue_first; done) &
    (cd "$out" && OUT=$out setsid bash $me/job.sh > log.txt 2>&1; echo $? > $me/code) &
    until [ -e $me/code ] || [ "$(up)" -gt "$limit" ]; do sleep 1; [ $(($(up) % 15)) -ne 0 ] || tell; done
    if [ -e $me/code ]; then cp $me/code "$out/code"; leave job
    else leave "job took longer than $limit s"; fi
fi

read -r word _ < "$metal/boot" 2> /dev/null || word=
limit=$(cat "$metal/limit" 2> /dev/null); limit=${limit:-600}
rescue_first
worked=
while :; do
    [ ! -e $me/leave ] || leave "told to"
    if [ -z "$worked" ] && works; then
        worked=1
        up > "$out/worked"; up > $me/worked
        [ "$word" != use ] || echo "use 0" > "$metal/boot"
        tell
    fi
    [ -z "$worked" ] || [ "$word" != use ] || { rescue_first; sleep 30; continue; }
    [ ! -e $me/hold ] || { rescue_first; sleep 5; continue; }
    [ "$(up)" -lt "$limit" ] || { if [ -n "$worked" ]; then leave "nobody came for it within $limit s"; else leave "it did not work within $limit s"; fi; }
    [ $(($(up) % 15)) -ne 0 ] || tell
    sleep 1
done
