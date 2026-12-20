#!/usr/bin/env bash
# SSH commands below must expand on the guest.
# shellcheck disable=SC2016
# The checks a booted Intentic OS must pass, run over SSH as root: smoke.sh runs them against its VM, metal.sh against
# a test machine on the local network. One line per check (PASS, FAIL or SKIP); exits 1 when any failed.
#
#   checks.sh --host HOST [--port 22] --key FILE [--out DIR] [--image REF] [--digest SHA] [--kata]
#             [--idle DIR]
#
# --out keeps what the checks read: the system state, `ic os status`, a journal excerpt.
# --image and --digest also check that the machine booted that image. --kata runs a container in a Kata microVM and
# checks it got a kernel of its own; it needs /dev/kvm on the machine, so it is for bare metal, not a nested VM.
# A machine that is paired already skips the pairing checks: its pairing unit stops for good once it has paired.
# --idle DIR, holding exec-log.so (_hosts/ic/tests/idle/exec-log.c, built) and idle-spawn.sh, runs the machine's own
# `ic os watch` as the intentic user with every exec it makes logged, and fails if it starts anything in 30 s of the
# machine sitting idle (docs/architecture/os.md, "Nothing polls"): the real NetworkManager and gdbus, not fakes.
# Needs ssh here and jq on the machine.
set -uo pipefail
HOST=""
PORT=22
KEY=""
OUT=""
IMAGE=""
DIGEST=""
KATA=0
IDLE=""
while [ $# -gt 0 ]; do
    case "$1" in
        --host) HOST="$2"; shift 2 ;;
        --port) PORT="$2"; shift 2 ;;
        --key) KEY="$2"; shift 2 ;;
        --out) OUT="$2"; shift 2 ;;
        --image) IMAGE="$2"; shift 2 ;;
        --digest) DIGEST="$2"; shift 2 ;;
        --kata) KATA=1; shift ;;
        --idle) IDLE="$2"; shift 2 ;;
        -h | --help) sed -n '2,15p' "$0"; exit 0 ;;
        *) echo "checks.sh: unknown argument $1 (see --help)" >&2; exit 2 ;;
    esac
done
[ -n "$HOST" ] && [ -n "$KEY" ] || { echo "checks.sh: --host and --key are required" >&2; exit 2; }
OUT="${OUT:-$(mktemp -d)}"
mkdir -p "$OUT"

# A test machine's host key changes with every install, so it is not pinned.
on_box() {
    ssh -q -i "$KEY" -p "$PORT" -o BatchMode=yes -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null \
        -o ConnectTimeout=10 -o ServerAliveInterval=10 -o ServerAliveCountMax=3 "root@$HOST" "$@"
}
fail=0
check() {
    local name="$1"; shift
    if "$@"; then echo "PASS  $name"; else echo "FAIL  $name"; fail=1; fi
}
skip() { echo "SKIP  $1 ($2)"; }

check "the machine answers ssh" on_box true
on_box 'systemctl is-system-running --wait' > "$OUT/state.txt" 2>&1 || true
echo "      system state: $(cat "$OUT/state.txt")"
check "docker runs" on_box 'systemctl is-active --quiet docker && docker info --format "{{.ServerVersion}}" >/dev/null'
check "kata is a Docker runtime" on_box 'docker info --format "{{json .Runtimes}}" | grep -q kata'
check "the containerd image store is on" on_box '[ "$(docker info --format "{{.Driver}}")" = overlayfs ]'
check "release.json names Intentic OS" on_box 'jq -e ".name == \"Intentic OS\"" /usr/lib/intentic-os/release.json >/dev/null'
check "the intentic user exists, in docker, lingering" on_box 'id intentic | grep -q docker && test -e /var/lib/systemd/linger/intentic'
check "bootc's auto-reboot timer is masked" on_box '[ "$(systemctl is-enabled bootc-fetch-apply-updates.timer 2>&1)" = masked ]'
check "the staging timer is armed" on_box 'systemctl is-active --quiet intentic-os-update.timer'
check "LAN pairing is off by default" on_box 'jq -e ".pairOnLan == false" /usr/lib/intentic-os/os.json >/dev/null'
if on_box 'test -e /var/lib/intentic-os/paired'; then
    skip "local pairing" "paired already"
elif on_box 'test -e /usr/lib/systemd/system/intentic-pair.service.d/50-console.conf'; then
    check "the pairing console runs" on_box 'systemctl is-active --quiet intentic-pair.service'
else
    check "the desktop pairs in the app" on_box '! systemctl is-enabled --quiet intentic-pair.service'
fi
check "the pairing service does not listen on the network" on_box 'listeners=$(ss -Hltpn "sport = :80 or sport = :8080") && ! grep -Fq "\"ic\"" <<< "$listeners"'
check "kernel logs and addresses are restricted" on_box '[ "$(sysctl -n kernel.dmesg_restrict)" = 1 ] && [ "$(sysctl -n kernel.kptr_restrict)" = 2 ]'
check "ic os status answers as the intentic user" on_box 'su -s /bin/sh intentic -c "ic os status --json" | jq -e ".os == \"intentic-os\" and .booted != null" >/dev/null'
check "recovery metadata can be read by root" on_box 'ic os recovery show --json | jq -e "has(\"recoveryKeys\") and has(\"bootMenu\")" >/dev/null'
check "the desktop and pairing user cannot pipe or acknowledge recovery data" on_box \
    '! su -s /bin/sh intentic -c "sudo -n -l /usr/bin/ic os recovery show --json" >/dev/null 2>&1 &&
     ! su -s /bin/sh intentic -c "sudo -n -l /usr/bin/ic os recovery acknowledge" >/dev/null 2>&1 &&
     ! su -s /bin/sh intentic -c "sudo -n /usr/libexec/intentic-os/recovery-console </dev/null" >/dev/null 2>&1'
if on_box 'test ! -e /usr/lib/systemd/system/intentic-pair.service.d/50-console.conf'; then
    check "legacy desktop recovery runs on tty1 before login" on_box 'systemctl is-enabled --quiet intentic-recovery-notice.service'
    check "the personal browser has a private profile and no Docker group" on_box \
        'test "$(id -u intentic-browser)" = 1991 && test "$(id -G intentic-browser)" = 1991 &&
         test "$(stat -c %u:%a /var/lib/intentic-browser)" = 1991:700 &&
         test -x /usr/libexec/intentic-os/personal-browser && test -x /usr/bin/bwrap && test -x /usr/bin/chromium-browser'
fi
check "the initramfs offers no root shell" on_box 'grep -qw rd.shell=0 /proc/cmdline && grep -qw rd.emergency=reboot /proc/cmdline'
# Memory, panics, hangs and disks (2026-12-07): the image's zram, sysctls, kernel arguments and units say why each.
check "swap is zram, compressed with zstd" on_box \
    'grep -q "^/dev/zram0 " /proc/swaps && grep -q "\[zstd\]" /sys/block/zram0/comp_algorithm'
check "swap is tuned for RAM (swappiness 180, page-cluster 0)" on_box \
    '[ "$(cat /proc/sys/vm/swappiness)" = 180 ] && [ "$(cat /proc/sys/vm/page-cluster)" = 0 ]'
check "a panic reboots after 10 s and is kept for pstore" on_box \
    'grep -qw panic=10 /proc/cmdline && [ "$(cat /proc/sys/kernel/panic)" = 10 ] && grep -qw efi_pstore.pstore_disable=0 /proc/cmdline'
check "systemd-pstore saves a panic's record at boot" on_box '[ "$(systemctl is-enabled systemd-pstore.service)" = enabled ]'
echo "      pstore backend: $(on_box 'cat /sys/module/pstore/parameters/backend 2>/dev/null || echo none')"
check "systemd is set to feed a hardware watchdog" on_box \
    '[ "$(systemctl show -P RuntimeWatchdogUSec)" = 1min ] && [ "$(systemctl show -P RebootWatchdogUSec)" = 5min ]'
if on_box 'test -e /sys/class/watchdog/watchdog0'; then
    check "the hardware watchdog is running" on_box '[ "$(cat /sys/class/watchdog/watchdog0/state)" = active ]'
else
    skip "the hardware watchdog is running" "no watchdog device: a VM, or a board whose firmware turned it off"
fi
# iocost on every whole disk /var is on, through dm-crypt and the partition: lsblk --inverse walks down to them.
check "iocost weighs the disks /var is on" on_box \
    'systemctl is-active --quiet intentic-iocost.service && src=$(findmnt -nvo SOURCE -T /var) && n=0 &&
     for disk in $(lsblk -nsro MAJ:MIN,TYPE "$src" | sed -n "s/ disk\$//p"); do
         grep -q "^$disk enable=1 " /sys/fs/cgroup/io.cost.qos || exit 1; n=$((n + 1))
     done; [ "$n" -gt 0 ]'
check "MGLRU keeps the last second's working set" on_box '[ "$(cat /sys/kernel/mm/lru_gen/min_ttl_ms)" = 1000 ]'
# The desktop edition preempts fully, the server keeps Fedora's lazy default. debugfs answers only without Secure Boot
# (lockdown keeps it closed), so the kernel's own line at boot is the other witness.
if [ "$(on_box 'jq -r .edition /usr/lib/intentic-os/release.json')" = desktop ]; then
    check "the desktop's kernel preempts fully" on_box \
        'grep -qw preempt=full /proc/cmdline &&
         { grep -q "(full)" /sys/kernel/debug/sched/preempt 2>/dev/null ||
           journalctl -k -b --no-pager | grep -q "Dynamic Preempt: full"; }'
    # The app's web engine decodes a sandbox's browser with Cisco's OpenH264, which each machine fetches for itself
    # (intentic-openh264.service); started here too, so a box checked before its timer fired still answers.
    check "the screen has Cisco's OpenH264 for a sandbox's browser" on_box \
        'systemctl start intentic-openh264.service && [ -s /var/lib/intentic-os/openh264/libopenh264.so.8 ]'
    # And the app is given it: a library on the disk that the app's loader is not pointed at leaves the stub to decode,
    # which fails every frame (kiosk-app says why the session cannot set it).
    if on_box 'pgrep -u intentic -f "^/usr/bin/intentic-desktop" >/dev/null'; then
        check "the app's web engine is pointed at that OpenH264, not the image's stub" on_box \
            'p=$(pgrep -u intentic -f "^/usr/bin/intentic-desktop" | head -n 1) &&
             tr "\0" "\n" < "/proc/$p/environ" | grep -Eq "^LD_LIBRARY_PATH=/var/lib/intentic-os/openh264(:|$)"'
    else
        skip "the app's web engine is pointed at that OpenH264, not the image's stub" "the app is not running"
    fi
else
    check "the server's kernel keeps its default preemption" on_box '! grep -q "preempt=" /proc/cmdline'
fi
# An encrypted root the TPM unlocks (an install from the ISO): the key and the boot menu's password are this boot's.
if on_box 'for d in $(/usr/libexec/intentic-os/root-luks); do cryptsetup luksDump "$d" 2>/dev/null | grep -q systemd-tpm2 && exit 0; done; exit 1'; then
    check "the boot menu wants a password to change an entry" on_box \
        'grep -q "^GRUB2_PASSWORD=grub\.pbkdf2\.sha512\." /boot/grub2/user.cfg && [ "$(stat -c %a /boot/grub2/user.cfg)" = 600 ] &&
         jq -e ".password | length > 0" /var/lib/intentic-os-recovery/boot-menu.json >/dev/null'
    check "the disk's recovery key is kept until the owner has it" on_box \
        'ic os recovery show --json | jq -e "(.recoveryKeys | length > 0) or .acknowledged" >/dev/null'
else
    skip "the boot menu wants a password to change an entry" "no TPM-bound encrypted disk"
    skip "the disk's recovery key is kept until the owner has it" "no TPM-bound encrypted disk"
fi
if on_box 'test -e /usr/lib/intentic-os/signing/os.pub'; then
    check "images of ghcr.io/intentic must carry Intentic's signature" on_box \
        'jq -e ".transports.docker[\"ghcr.io/intentic\"][0] | .type == \"sigstoreSigned\" and .keyPath == \"/usr/lib/intentic-os/signing/os.pub\"" /etc/containers/policy.json >/dev/null &&
         grep -q "use-sigstore-attachments: true" /etc/containers/registries.d/intentic-os.yaml'
else
    skip "images of ghcr.io/intentic must carry Intentic's signature" "this image carries no signing key"
fi
check "ic os health is green" on_box 'ic os health --wait 120'
check "greenboot ran this boot's checks" on_box 'systemctl is-active --quiet greenboot-healthcheck.service || systemctl show -p Result greenboot-healthcheck.service | grep -q success'
# An update's first boots count toward the rollback even when they panic before their health check
# (rootfs/usr/libexec/intentic-os/arm-boot-counter): the drop-in is on greenboot's trigger, which ostree's finalize needs.
check "an update staged here arms greenboot's boot counter" on_box \
    'systemctl cat greenboot-set-rollback-trigger.service | grep -q "^ExecStop=/usr/libexec/intentic-os/arm-boot-counter" &&
     systemctl show -p RequiredBy greenboot-set-rollback-trigger.service | grep -q ostree-finalize-staged.service'
if [ -n "$IMAGE" ]; then
    check "the machine booted $IMAGE" on_box "bootc status --json | jq -e --arg ref '$IMAGE' '.status.booted.image.image.image == \$ref' >/dev/null"
fi
if [ -n "$DIGEST" ]; then
    check "the booted image is $DIGEST" on_box "bootc status --json | jq -e --arg d '$DIGEST' '.status.booted.image.imageDigest == \$d' >/dev/null"
fi
# Wine's fast NT synchronization (rootfs/usr/lib/modules-load.d/50-intentic-ntsync.conf), handed to a sandbox with its
# game controllers: the node is there at boot, 0666, and a labelled container given it opens it as a user that is not
# root, which is SELinux's say on a device runc made in the container's own /dev.
check "/dev/ntsync is there, open to every user" on_box 'test -c /dev/ntsync && [ "$(stat -c %a /dev/ntsync)" = 666 ]'
if on_box 'test -c /dev/ntsync && timeout 120 docker pull -q busybox >/dev/null 2>&1'; then
    check "a container handed /dev/ntsync opens it as a user that is not root" on_box \
        'timeout 60 docker run --rm --device=/dev/ntsync --user 65534:65534 busybox sh -c ": <>/dev/ntsync"'
else
    skip "a container handed /dev/ntsync opens it as a user that is not root" "no /dev/ntsync, or busybox could not be pulled"
fi
# The screen's share of the graphics card's memory (ic's os/devices/gpu_memory.rs), on the desktop edition where a driver
# reports a region to the kernel's dmem controller: the reserve on user.slice; the controller still enabled at the root
# and in system.slice once systemd has re-read its units and realized a new unit there (it writes only its own five
# controllers to subtree_control); and the status saying so to the intentic user. A VM's virtio-gpu reports none.
if on_box 'jq -e ".edition == \"desktop\"" /usr/lib/intentic-os/release.json >/dev/null && grep -q "^drm/" /sys/fs/cgroup/dmem.capacity'; then
    check "the screen keeps its share of graphics memory" on_box \
        'awk '\''$1 ~ /^drm\// && $2 != "max" && $2 > 0 { kept = 1 } END { exit !kept }'\'' /sys/fs/cgroup/user.slice/dmem.low'
    check "systemd leaves the dmem controller enabled" on_box \
        'systemctl daemon-reload && systemd-run --quiet --wait true &&
         grep -qw dmem /sys/fs/cgroup/cgroup.subtree_control && grep -qw dmem /sys/fs/cgroup/system.slice/cgroup.subtree_control'
    check "ic os screen status reports the screen's graphics memory" on_box \
        'su -s /bin/sh intentic -c "ic os screen status --json" | jq -e ".gpuMemory.available and (.gpuMemory.regions | length) > 0" >/dev/null'
else
    skip "the screen keeps its share of graphics memory" "not the desktop edition, or no graphics driver here reports a dmem region"
fi
if [ "$KATA" = 1 ]; then
    if on_box 'test -e /dev/kvm'; then
        # A microVM boots a kernel of its own; runc would answer with the machine's. A guest that cannot boot (nested
        # virtualization) hangs rather than fails, and docker run hands a plain SIGTERM on to it and waits: hence the
        # deadline with a KILL after it, and the container removed whichever way.
        check "a container runs in a Kata microVM" on_box \
            'timeout 60 docker rm -f intentic-check-kata >/dev/null 2>&1
             guest="$(timeout -k 10 180 docker run --rm --name intentic-check-kata --runtime kata busybox uname -r)"; ok=$?
             timeout 60 docker rm -f intentic-check-kata >/dev/null 2>&1
             [ "$ok" = 0 ] && [ -n "$guest" ] && [ "$guest" != "$(uname -r)" ]'
    else
        skip "a container runs in a Kata microVM" "no /dev/kvm on the machine: virtualization is off in its firmware"
    fi
fi
if [ -n "$IDLE" ]; then
    # shellcheck disable=SC2329 # Passed to check below.
    idle_check() {
        on_box 'rm -rf /tmp/intentic-idle && mkdir -m 0755 /tmp/intentic-idle' &&
            on_box 'cat > /tmp/intentic-idle/exec-log.so' < "$IDLE/exec-log.so" &&
            on_box 'cat > /tmp/intentic-idle/idle-spawn.sh' < "$IDLE/idle-spawn.sh" &&
            on_box 'chmod 0755 /tmp/intentic-idle/* &&
                su -s /bin/bash intentic -c "cd /tmp && bash /tmp/intentic-idle/idle-spawn.sh --shim /tmp/intentic-idle/exec-log.so --window 30 -- ic os watch --json"' \
                > "$OUT/idle.txt" 2>&1
        local ok=$?
        sed 's/^/      /' "$OUT/idle.txt"
        return "$ok"
    }
    check "ic os watch starts nothing while the machine is idle" idle_check
fi
# NVIDIA: the NVIDIA image's own block (Containerfile.nvidia), passing with an NVIDIA card and without one (a VM).
if on_box 'test -e /usr/lib/intentic-os/nvidia/driver.json'; then
    nvidia_modules='nvidia nvidia_modeset nvidia_drm nvidia_uvm'
    check "the NVIDIA modules are built for the booted kernel" on_box "
        k=\$(uname -r); [ \"\$(jq -r .kernel /usr/lib/intentic-os/nvidia/driver.json)\" = \"\$k\" ] || exit 1
        for m in $nvidia_modules; do
            f=\$(modinfo -k \"\$k\" -n \$m) || exit 1
            case \"\$f\" in */modules/\$k/extra/nvidia/*) ;; *) exit 1 ;; esac
            [ \"\$(modinfo -F vermagic \"\$f\" | cut -d' ' -f1)\" = \"\$k\" ] || exit 1
        done"
    check "the NVIDIA modules carry the machine owner key's signature" on_box "
        signer=\$(jq -r .signer /usr/lib/intentic-os/nvidia/driver.json)
        for m in $nvidia_modules; do [ \"\$(modinfo -F signer \$m)\" = \"\$signer\" ] || exit 1; done"
    check "NVIDIA's libraries and GSP firmware are the modules' version" on_box '
        v=$(jq -r .version /usr/lib/intentic-os/nvidia/driver.json)
        [ "$(modinfo -F version nvidia)" = "$v" ] && test -e "/usr/lib64/libEGL_nvidia.so.$v" &&
            test -e "/usr/lib64/libnvidia-eglcore.so.$v" && test -L /usr/lib64/gbm/nvidia-drm_gbm.so &&
            ls "/usr/lib/firmware/nvidia/$v"/gsp_*.bin >/dev/null'
    check "nouveau is blacklisted nowhere but the initramfs" on_box '
        ! modprobe -c | grep -Eq "^blacklist nouveau( |$)" && ! grep -Eq "(^| )modprobe\.blacklist=([^ ]*,)?nouveau" /proc/cmdline'
    check "a failing nvidia falls back to nouveau" on_box \
        'modprobe -c | grep -q "^install nouveau /usr/bin/modprobe nvidia_drm || /usr/bin/modprobe --ignore-install nouveau"'
    check "the key's state is this boot's" on_box \
        'ic os nvidia --json | jq -e ".image == true and .key != null" >/dev/null'
    if on_box 'ic os nvidia --json | jq -e ".cards | length > 0" >/dev/null'; then
        # A card runs on nvidia, or on nouveau exactly while the key waits for a person (or the firmware refused it).
        check "each NVIDIA card is driven: by nvidia, or by nouveau while the key waits" on_box \
            'ic os nvidia --json | jq -e ".key as \$k | all(.cards[]; .driver == \"nvidia\" or (.driver == \"nouveau\" and (\$k == \"pending\" or \$k == \"failed\")))" >/dev/null'
        check "the screen's session runs on it" on_box 'pgrep -u intentic -x sway >/dev/null'
    else
        check "with no NVIDIA card, nvidia stays unloaded and the screen is another driver's" on_box '
            ! test -d /sys/module/nvidia || exit 1
            for card in /sys/class/drm/card*; do
                case "${card##*/}" in *-*) continue ;; esac
                [ -e "$card/device/driver" ] || continue
                [ "$(basename "$(readlink -f "$card/device/driver")")" != nvidia ] && exit 0
            done; exit 1'
        # What a card nvidia cannot load for gets: asking for nouveau tries nvidia first, which finds no NVIDIA GPU
        # here (or, under Secure Boot, a key the kernel does not trust) and fails, and nouveau loads.
        check "asking for nouveau tries nvidia, and nouveau loads when nvidia cannot" on_box '
            modprobe nouveau; ok=$?
            [ "$ok" = 0 ] && test -d /sys/module/nouveau && ! test -d /sys/module/nvidia; ok=$?
            modprobe -r nouveau >/dev/null 2>&1; exit "$ok"'
    fi
else
    skip "the NVIDIA checks" "not the NVIDIA image"
fi
on_box 'ic os status --json' > "$OUT/status.json" 2>&1 || true
on_box 'journalctl -b --no-pager -u intentic-pair -u greenboot-healthcheck -u docker -u kata-osbuilder-generate | tail -n 80' \
    > "$OUT/journal.txt" 2>&1 || true
exit "$fail"
