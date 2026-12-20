#!/usr/bin/env bash
# Boot an Intentic OS edition in a VM you can see and drive. Its screen is QEMU's window filling an X display of its
# own, which the computer's intentic-remoted streams to the editor as that computer's screen (H.264, peer to peer where
# the networks allow); from a shell, screenshots, typing, keys and clicks go through QEMU's monitor, so a person and an
# agent test the same screen.
#
#   bash _hosts/os-image/view.sh [up] [--image REF] [--web DIR] [--size WxH] [--mem MIB] [--cpus N] [--pull] [--fresh] [--rebuild]
#   bash _hosts/os-image/view.sh shot [FILE.png]       the screen as a PNG (default OUT/shots/<time>.png)
#   bash _hosts/os-image/view.sh type TEXT             type it; \n is Enter, \t is Tab
#   bash _hosts/os-image/view.sh key COMBO...          press keys in turn: super-1, ctrl-alt-t, ret, esc, f5
#   bash _hosts/os-image/view.sh click X Y [BUTTON]    click at pixel X,Y of a shot (left, right or middle)
#   bash _hosts/os-image/view.sh ssh [COMMAND...]      a shell or a command in the VM, as root
#   bash _hosts/os-image/view.sh display               the X display its window is on (:70)
#   bash _hosts/os-image/view.sh down                  stop the VM; its disk stays for the next up
#   bash _hosts/os-image/view.sh pin-web               point the VM's app.intentic.dev at the editor `up --web` serves
#   bash _hosts/os-image/view.sh unpin-web             give the VM the real app.intentic.dev back (what pin-web did, undone)
#
# Every command takes --out DIR (default out/view) and --name NAME (default intentic-os-view, the runner container).
# The default image is ghcr.io/intentic/os-desktop:stable, 1600x900, 6 GiB and 4 vCPUs. Needs /dev/kvm and docker or
# podman; Xvfb, QEMU and the monitor client run in a Fedora container. disk.sh makes the VM's disk once, trusting a
# throwaway root SSH key (never part of a released image), and the VM writes to an overlay on it, so what happens in
# the VM (a pairing, a login) survives a down and an up. A different image (by its id) is taken in place: the VM boots
# as it was, pulls the image with `bootc switch` from a registry beside it (only the layers it lacks) and reboots into
# it, so the overlay stays; should that fail, the disk is made again. --fresh starts a clean VM instead: nothing of an
# earlier up, on REF from its first frame. Its overlay sits on clean.qcow2, a layer no person ever uses, which a changed
# image is taken into first, in place, by a VM with no screen; only then does the VM with a screen boot. --rebuild
# makes the disk again too; --pull fetches the newest REF first (the copy here, when that fails).
# --web DIR serves an editor build (`_editor/web/dist`) as https://app.intentic.dev to the VM (view-web.py, in the runner,
# under a certificate from a CA of its own kept in OUT/web-tls), and pin-web, once the VM answers SSH, makes the guest
# resolve that name to it and trust that CA, then restarts the app: the app opens that editor, which still calls the
# real api.intentic.dev, the one origin the platform admits being exactly the page's. The pin lives in the guest's /etc,
# which an update in place and every later up keep, so an up without --web serves nothing at that name: unpin-web takes
# it out again (view-run.sh does, for `os-stable`), or the app opens a page nothing answers.
# Seeing it: open the computer's screen in the editor (Devices). remoted finds the display through QEMU's environment
# while nothing else on the computer draws to one; without remoted the screen is only in shots.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ENGINE="${OS_ENGINE:-$(command -v docker >/dev/null 2>&1 && echo docker || echo podman)}"
# A command, not a name: CI runs "sudo podman", since bootc-image-builder needs a rootful podman.
read -r -a ENGINE_CMD <<< "$ENGINE"
# Tagged by its own recipe, so a changed recipe builds a new runner rather than reusing an old one.
RUNNER_FILE='FROM quay.io/fedora/fedora:44
RUN dnf -y install qemu-system-x86-core qemu-ui-gtk qemu-device-display-virtio-vga qemu-img openssh-clients openssl python3 xorg-x11-server-Xvfb xorg-x11-xauth matchbox-window-manager && dnf clean all
'
RUNNER="localhost/intentic-os-view-runner:$(printf '%s' "$RUNNER_FILE" | sha256sum | cut -c1-12)"

VERB=up
case "${1:-}" in up | shot | type | key | click | ssh | display | down | pin-web | unpin-web) VERB="$1"; shift ;; esac
IMAGE=ghcr.io/intentic/os-desktop:stable
OUT=""
NAME=intentic-os-view
SIZE=1600x900
MEM=6144
CPUS=4
PULL=0
FRESH=0
REBUILD=0
WEB=""
ARGS=()
while [ $# -gt 0 ]; do
    case "$1" in
        --image) IMAGE="$2"; shift 2 ;;
        --out) OUT="$2"; shift 2 ;;
        --name) NAME="$2"; shift 2 ;;
        --size) SIZE="$2"; shift 2 ;;
        --mem) MEM="$2"; shift 2 ;;
        --cpus) CPUS="$2"; shift 2 ;;
        --pull) PULL=1; shift ;;
        --fresh) FRESH=1; shift ;;
        --rebuild) REBUILD=1; shift ;;
        --web) WEB="$2"; shift 2 ;;
        -h | --help) sed -n '2,30p' "$0"; exit 0 ;;
        --) shift; ARGS+=("$@"); break ;;
        --*) [ "$VERB" = ssh ] && { ARGS+=("$@"); break; }
             echo "view.sh: unknown option $1 (see --help)" >&2; exit 2 ;;
        *) ARGS+=("$1"); shift ;;
    esac
done
OUT="${OUT:-$HERE/out/view}"
mkdir -p "$OUT"
# Mounted at this same path in the runner, so a path QEMU's environment names (the X cookie) is one remoted can open.
OUT="$(cd "$OUT" && pwd)"

die() { echo "view.sh: $*" >&2; exit 1; }
running() { [ "$("${ENGINE_CMD[@]}" inspect -f '{{.State.Running}}' "$NAME" 2>/dev/null)" = true ]; }
need_up() { running || die "the VM is not up (bash $0 up)"; }
qmp() { "${ENGINE_CMD[@]}" exec "$NAME" python3 "$OUT/view-qmp.py" "$@"; }
# A command in the guest as root, over the SSH the runner reaches it by (QEMU forwards its port 22 to the runner's 2222).
vm_ssh() {
    "${ENGINE_CMD[@]}" exec -i "$NAME" ssh -q -i "$OUT/id_ed25519" -p 2222 \
        -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o ConnectTimeout=5 root@127.0.0.1 "$@"
}
# The display's socket, left behind when the runner is killed rather than stopped.
forget_display() {
    [ -s "$OUT/display" ] && rm -f "/tmp/.X11-unix/X$(cat "$OUT/display")"
    rm -f "$OUT/display"
}

case "$VERB" in
    shot)
        need_up
        file="${ARGS[0]:-$OUT/shots/$(date +%Y%m%d-%H%M%S).png}"
        mkdir -p "$(dirname "$file")"
        qmp shot "$OUT/.shot.png"
        mv -f "$OUT/.shot.png" "$file"
        echo "$file"
        exit 0 ;;
    type)
        need_up; [ "${#ARGS[@]}" = 1 ] || die "type takes one TEXT (quote it)"
        qmp type "${ARGS[0]}"; exit 0 ;;
    key)
        need_up; [ "${#ARGS[@]}" -ge 1 ] || die "key takes one or more combos, like super-1 or ctrl-alt-t"
        qmp key "${ARGS[@]}"; exit 0 ;;
    click)
        need_up; qmp click "${ARGS[@]}"; exit 0 ;;
    ssh)
        need_up
        tty=(-i); [ -t 0 ] && [ -t 1 ] && tty=(-it)
        exec "${ENGINE_CMD[@]}" exec "${tty[@]}" "$NAME" ssh -q -i "$OUT/id_ed25519" -p 2222 \
            -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o ConnectTimeout=5 root@127.0.0.1 "${ARGS[@]}" ;;
    pin-web)
        need_up
        [ -d "$OUT/web" ] && [ -s "$OUT/web-tls/ca.crt" ] || die "no editor is served to this VM (up --web DIR)"
        # QEMU's 10.0.2.2 is the runner, where view-web.py listens. The app is restarted only when something changed, and
        # kiosk-app starts it again at once; the first boot's app may come up only after this, and opens it anyway.
        pin='set -e
ca=/etc/pki/ca-trust/source/anchors/intentic-os-view.crt
changed=0
if ! cmp -s /tmp/intentic-os-view-ca.crt "$ca"; then install -m 0644 /tmp/intentic-os-view-ca.crt "$ca"; update-ca-trust; changed=1; fi
if ! grep -qx "10.0.2.2 app.intentic.dev" /etc/hosts; then sed -i "/[[:space:]]app\.intentic\.dev\$/d" /etc/hosts; echo "10.0.2.2 app.intentic.dev" >> /etc/hosts; changed=1; fi
[ "$changed" = 0 ] || pkill -f "^/usr/bin/intentic-desktop" || true
echo "$changed"'
        # The guest answers SSH a minute or so into its boot.
        for _ in $(seq 1 60); do
            if changed="$(vm_ssh "cat > /tmp/intentic-os-view-ca.crt && sh -c '$pin'" < "$OUT/web-tls/ca.crt" 2>/dev/null)"; then
                [ "$changed" = 1 ] && echo "view.sh: app.intentic.dev in the VM is now the editor --web serves; its app restarts on it" \
                    || echo "view.sh: app.intentic.dev in the VM was already the editor --web serves"
                exit 0
            fi
            running || die "the VM stopped before it answered SSH"
            sleep 5
        done
        die "the VM did not answer SSH within five minutes" ;;
    unpin-web)
        need_up
        # Only pin-web's own line and CA: an owner's other entries for the name stay. The app restarts only when something
        # was undone, onto the released editor.
        unpin='set -e
ca=/etc/pki/ca-trust/source/anchors/intentic-os-view.crt
changed=0
if [ -e "$ca" ]; then rm -f "$ca"; update-ca-trust; changed=1; fi
if grep -qx "10.0.2.2 app.intentic.dev" /etc/hosts; then sed -i "/^10\.0\.2\.2 app\.intentic\.dev\$/d" /etc/hosts; changed=1; fi
[ "$changed" = 0 ] || pkill -f "^/usr/bin/intentic-desktop" || true
echo "$changed"'
        for _ in $(seq 1 60); do
            if changed="$(vm_ssh "sh -c '$unpin'" </dev/null 2>/dev/null)"; then
                [ "$changed" = 1 ] && echo "view.sh: app.intentic.dev in the VM is the released editor again; its app restarts on it" \
                    || echo "view.sh: app.intentic.dev in the VM was already the released editor"
                exit 0
            fi
            running || die "the VM stopped before it answered SSH"
            sleep 5
        done
        die "the VM did not answer SSH within five minutes" ;;
    display)
        need_up; echo ":$(cat "$OUT/display")"; exit 0 ;;
    down)
        if running; then
            # A clean shutdown, so the overlay is left consistent; then the container goes regardless.
            qmp powerdown >/dev/null 2>&1 || true
            for _ in $(seq 1 30); do running || break; sleep 2; done
        fi
        # With what an up left at work: the disk builder (killing its CLI leaves it running) and the registry of an
        # in-place update, before the runner, since podman removes no container whose network another one shares.
        "${ENGINE_CMD[@]}" rm -f "$NAME-disk" "$NAME-disk-load" "$NAME-registry" "$NAME" >/dev/null 2>&1 || true
        forget_display
        echo "view.sh: down (the disk stays in $OUT)"
        exit 0 ;;
esac

# --- up ---------------------------------------------------------------------------------------------------------
[ -e /dev/kvm ] || die "needs /dev/kvm"
[[ "$SIZE" =~ ^([0-9]+)x([0-9]+)$ ]] || die "--size is WIDTHxHEIGHT, like 1600x900"
WIDTH="${BASH_REMATCH[1]}"
HEIGHT="${BASH_REMATCH[2]}"
# A stop ends up here and now: a failed in-place update must not go on to make the disk because its VM was taken down.
trap 'echo "view.sh: stopped" >&2; exit 143' INT TERM HUP

# The image a clean VM starts on, by id: the one an update out of sight took clean.qcow2 to, else the disk's own.
clean_image() {
    if [ -e "$OUT/clean.qcow2" ] && [ -s "$OUT/clean.image-id" ]; then cat "$OUT/clean.image-id"
    else cat "$OUT/qcow2/image-id" 2>/dev/null; fi
}
# The image the VM boots, by id: the one an in-place update took its overlay to, else the one it starts from.
vm_image() {
    if [ -e "$OUT/overlay.qcow2" ] && [ -s "$OUT/overlay.image-id" ]; then cat "$OUT/overlay.image-id"
    else clean_image; fi
}

# A VM already up on another build of the image (a run whose Stop never came) goes down to be updated in place.
if running; then
    if [ "$FRESH" = 0 ] && [ "$REBUILD" = 0 ]; then
        id="$("${ENGINE_CMD[@]}" image inspect -f '{{.Id}}' "$IMAGE" 2>/dev/null || true)"
        if [ -z "$id" ] || [ "$id" = "$(vm_image)" ]; then
            echo "view.sh: already up, on display :$(cat "$OUT/display")"
            exit 0
        fi
        echo "view.sh: up on another build than $IMAGE ($id); taking it down to update it in place"
    fi
    bash "$0" down --out "$OUT" --name "$NAME"
fi
"${ENGINE_CMD[@]}" rm -f "$NAME-registry" "$NAME" >/dev/null 2>&1 || true
forget_display

if [ "$PULL" = 1 ] || ! "${ENGINE_CMD[@]}" image inspect "$IMAGE" >/dev/null 2>&1; then
    if ! "${ENGINE_CMD[@]}" pull "$IMAGE"; then
        "${ENGINE_CMD[@]}" image inspect "$IMAGE" >/dev/null 2>&1 || die "could not pull $IMAGE"
        echo "view.sh: could not pull $IMAGE; booting the copy this computer has"
    fi
fi
IMAGE_ID="$("${ENGINE_CMD[@]}" image inspect -f '{{.Id}}' "$IMAGE")"

make_disk() {
    echo "view.sh: making the VM's disk from $IMAGE ($IMAGE_ID)"
    rm -f "$OUT/id_ed25519" "$OUT/id_ed25519.pub" "$OUT/overlay.qcow2" "$OUT/overlay.image-id" "$OUT/qcow2/image-id" \
        "$OUT/clean.qcow2" "$OUT/clean.image-id"
    ssh-keygen -q -t ed25519 -N "" -C intentic-os-view -f "$OUT/id_ed25519"
    # Room for a sandbox's images once the machine is paired; the qcow2 only grows as it is written.
    cat > "$OUT/config.toml" <<EOF
[[customizations.user]]
name = "root"
key = "$(cat "$OUT/id_ed25519.pub")"

[[customizations.filesystem]]
mountpoint = "/"
minsize = "60 GiB"
EOF
    bash "$HERE/disk.sh" --type qcow2 --image "$IMAGE" --config "$OUT/config.toml" --out "$OUT" --name "$NAME-disk"
    echo "$IMAGE_ID" > "$OUT/qcow2/image-id"
}

# What start_vm boots: the overlay people use, with a screen, or (VM_HIDDEN=1, VM_DRIVE=clean.qcow2) the clean layer a
# fresh overlay sits on, with none, while a changed image is taken into it.
VM_DRIVE=overlay.qcow2
VM_HIDDEN=0

# The file a drive is made on when it does not exist yet: the overlay on the clean layer once there is one, else on the
# disk, as the clean layer is.
backing_of() {
    if [ "$1" = overlay.qcow2 ] && [ -e "$OUT/clean.qcow2" ]; then echo clean.qcow2; else echo qcow2/disk.qcow2; fi
}

# start_vm [RUN OPTION...]: the runner container, with its X server and QEMU in it, booting VM_DRIVE; the options go
# to its `run` (the registry's port, for an in-place update). With VM_HIDDEN=1 there is no X server and QEMU shows
# nothing, so remoted finds no screen to stream: nobody sees or touches what boots.
start_vm() {
    if ! "${ENGINE_CMD[@]}" image inspect "$RUNNER" >/dev/null 2>&1; then
        printf '%s' "$RUNNER_FILE" | "${ENGINE_CMD[@]}" build -t "$RUNNER" -
    fi

    # The editor to serve, copied under OUT (the one folder the runner mounts), or none: a VM booted without --web serves
    # nothing, even one an earlier up served. The CA and the certificate are made once and kept, so a guest that already
    # trusts the CA keeps trusting each run's server. A VM with no screen has no app to open it.
    rm -rf "$OUT/web"
    if [ -n "$WEB" ] && [ "$VM_HIDDEN" = 0 ]; then
        [ -s "$WEB/index.html" ] || die "--web $WEB has no index.html (an editor build, _editor/web/dist)"
        cp -a "$WEB" "$OUT/web"
        install -m 0755 "$HERE/view-web.py" "$OUT/view-web.py"
        if [ ! -s "$OUT/web-tls/server.crt" ]; then
            mkdir -p "$OUT/web-tls"
            "${ENGINE_CMD[@]}" run --rm -v "$OUT:$OUT" -w "$OUT/web-tls" "$RUNNER" sh -c '
                set -e
                openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj "/CN=Intentic OS view (test only)" \
                    -addext basicConstraints=critical,CA:TRUE -addext keyUsage=critical,keyCertSign,cRLSign \
                    -keyout ca.key -out ca.crt 2>/dev/null
                openssl req -newkey rsa:2048 -nodes -subj "/CN=app.intentic.dev" -keyout server.key -out server.csr 2>/dev/null
                printf "subjectAltName=DNS:app.intentic.dev\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\n" > server.ext
                openssl x509 -req -in server.csr -CA ca.crt -CAkey ca.key -CAcreateserial -days 825 -extfile server.ext \
                    -out server.crt 2>/dev/null
                rm -f server.csr server.ext ca.srl'
        fi
    fi

    # A display number no X server on this computer holds: its socket and its lock file are both looked at, since a
    # server in a container leaves its lock file in its own /tmp. A VM with no screen takes none.
    mkdir -p /tmp/.X11-unix
    local display="" n
    if [ "$VM_HIDDEN" = 0 ]; then
        for n in $(seq 70 99); do
            if [ ! -e "/tmp/.X11-unix/X$n" ] && [ ! -e "/tmp/.X$n-lock" ]; then display="$n"; break; fi
        done
        [ -n "$display" ] || die "no free X display between :70 and :99"
        echo "$display" > "$OUT/display"
    fi

    cat > "$OUT/inside.sh" <<'EOF'
#!/bin/bash
# Runs in the runner container: an X server sized to the VM's screen, and QEMU's window filling it. remoted reads
# DISPLAY and XAUTHORITY from QEMU's environment, so both are exported before anything starts. DRIVE is what boots, made
# on BACKING when it does not exist yet; with HIDDEN=1 QEMU alone runs, showing nothing (view.sh's start_vm says why).
set -uo pipefail
cd "$VIEW"
[ -e "$DRIVE" ] || qemu-img create -q -f qcow2 -b "$BACKING" -F qcow2 "$DRIVE"
# The USB tablet gives absolute pointer positions, so a click in the editor and a click through the monitor land on the
# pixel a shot shows.
qemu=(qemu-system-x86_64 -name "Intentic OS" -enable-kvm -cpu host -m "$MEM" -smp "$CPUS"
    -vga none -device "virtio-vga,edid=on,xres=$WIDTH,yres=$HEIGHT"
    -device qemu-xhci -device usb-tablet
    -device virtio-rng-pci
    -drive "file=$DRIVE,if=virtio,format=qcow2,discard=unmap"
    -nic user,model=virtio-net-pci,hostfwd=tcp:127.0.0.1:2222-:22
    -serial "file:$SERIAL" -monitor none
    -qmp unix:/tmp/qmp.sock,server=on,wait=off)
[ "$HIDDEN" = 1 ] && exec "${qemu[@]}" -display none
export DISPLAY=":$DISPLAY_NUM" XAUTHORITY="$VIEW/xauthority" GDK_BACKEND=x11 NO_AT_BRIDGE=1
rm -f "$XAUTHORITY" "$XAUTHORITY.local"
# The cookie under the wildcard family (ffff), not this container's hostname, so a client on the computer itself
# (remoted, xdotool) finds it as well.
(
    umask 077
    touch "$XAUTHORITY" "$XAUTHORITY.local"
    xauth -q -f "$XAUTHORITY.local" add "$DISPLAY" . "$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
    xauth -q -f "$XAUTHORITY.local" nlist "$DISPLAY" | sed 's/^..../ffff/' | xauth -q -f "$XAUTHORITY" nmerge -
    rm -f "$XAUTHORITY.local"
)
Xvfb "$DISPLAY" -screen 0 "${WIDTH}x${HEIGHT}x24" -auth "$XAUTHORITY" -nolisten tcp -noreset &
for _ in $(seq 1 100); do [ -S "/tmp/.X11-unix/X$DISPLAY_NUM" ] && break; sleep 0.1; done
# virtio-vga gives sway a cursor plane, so the guest's pointer is not painted into its screen: QEMU's GTK window wears it
# as its own X cursor, which remoted sends the editor as the pointer's look, and the person's pointer there takes it with
# no round trip (std VGA has no cursor plane: sway drew the pointer into every picture, and QEMU's window showed a blank
# cursor, so the editor saw only the drawn pointer, a network and an encode late). virtio-gpu offers the guest the size
# of the window it is shown in as its preferred mode, so matchbox holds QEMU's window at the X screen's full size (with
# no window manager the window shrank to the firmware's 720x400 and the guest took that); the guest's screen is then
# the window at 0,0, pixel for pixel. Its root cursor stays blank until the window is up. Out of the jobs `wait -n`
# watches: it is no reason to stop the VM, and it ends with the container.
(matchbox-window-manager -use_titlebar no -use_cursor no &)
# The editor `up --web` copied here, as https://app.intentic.dev to the guest's 10.0.2.2 (view-web.py); outside `wait -n`
# too, so a server that falls over leaves the VM running, and says why in web.log.
[ -d web ] && (python3 view-web.py web web-tls >web.log 2>&1 &)
# grab-on-hover takes the keyboard while the pointer is over the window, which once the desktop is up is always.
"${qemu[@]}" -display gtk,zoom-to-fit=off,show-menubar=off,show-tabs=off,grab-on-hover=on,window-close=off,gl=off &
# Whichever ends first (QEMU on a power-off) takes the other with it, and the container stops; a stopped Xvfb removes
# its socket.
wait -n
kill $(jobs -p) 2>/dev/null
wait
EOF
    chmod 0755 "$OUT/inside.sh"
    install -m 0755 "$HERE/view-qmp.py" "$OUT/view-qmp.py"

    # --ipc=host: remoted captures the display through MIT-SHM, a System V segment the X server attaches, so the server
    # shares this computer's IPC namespace. The X socket directory is the computer's, where remoted looks for it.
    "${ENGINE_CMD[@]}" run -d --name "$NAME" --device /dev/kvm --ipc=host "$@" \
        -e VIEW="$OUT" -e DISPLAY_NUM="$display" -e MEM="$MEM" -e CPUS="$CPUS" -e WIDTH="$WIDTH" -e HEIGHT="$HEIGHT" \
        -e DRIVE="$VM_DRIVE" -e BACKING="$(backing_of "$VM_DRIVE")" -e HIDDEN="$VM_HIDDEN" \
        -e SERIAL="$([ "$VM_HIDDEN" = 1 ] && echo clean-serial.log || echo serial.log)" \
        -v /tmp/.X11-unix:/tmp/.X11-unix -v "$OUT:$OUT" "$RUNNER" "$OUT/inside.sh" >/dev/null

    for _ in $(seq 1 30); do
        [ "$(qmp status 2>/dev/null)" = running ] && break
        running || die "the VM stopped as it started: ${ENGINE_CMD[*]} logs $NAME"
        sleep 1
    done
    [ "$(qmp status 2>/dev/null)" = running ] || die "QEMU's monitor did not answer: ${ENGINE_CMD[*]} logs $NAME"
    if [ "$VM_HIDDEN" = 1 ]; then
        echo "view.sh: up with no screen, on the clean layer (serial console in $OUT/clean-serial.log)"
    else
        echo "view.sh: up, its window on display :$display (${WIDTH}x${HEIGHT})"
    fi
}

# --- updating in place -----------------------------------------------------------------------------------------
# A new image for a disk that exists is taken by the guest itself, as a machine takes an update: it pulls the image
# with `bootc switch` (`bootc upgrade` once it follows that ref) into a second deployment and reboots into it, so its
# overlay, /etc and /var (a pairing, a login, pin-web's /etc/hosts and CA) stay, and nothing but the layers it lacks
# moves: 190 s on z440 for a checkout build whose desktop package layer changed (659 MB pulled), 91 s for two small
# layers, where making the disk again took 19 minutes with no VM to look at (bootc-image-builder installs all 76 layers,
# 2 GB; measured 2026-12-04). The image reaches the guest through a registry (REGISTRY_IMAGE) that shares the
# runner's network: this computer's engine pushes to it on the loopback port the runner publishes, and the guest pulls
# from QEMU's 10.0.2.2, which is the runner's loopback. A registry rather than the image's files over a shared folder:
# a push sends only the layers the registry lacks and a pull fetches only the ones the guest lacks, where an export
# would write the whole image (7 GB) for every build. Its storage stays in OUT/registry, so the next push is small too.
REGISTRY_IMAGE="${OS_VIEW_REGISTRY:-docker.io/library/registry:2}"
VM_REGISTRY=10.0.2.2:5000

# The image as a repository and tag in that registry: its own name, less the registry it came from.
registry_path() {
    local ref="${1%%@*}" host
    if [[ "$ref" == */* ]]; then
        host="${ref%%/*}"
        if [[ "$host" == *.* || "$host" == *:* || "$host" == localhost ]]; then ref="${ref#*/}"; fi
    fi
    [[ "${ref##*/}" == *:* ]] || ref="$ref:latest"
    printf '%s\n' "$ref"
}

# vm_wait_ssh SECONDS [BOOT_ID]: wait until the guest answers SSH from a boot other than BOOT_ID, and echo its boot id.
vm_wait_ssh() {
    local until=$(($(date +%s) + $1)) boot
    while [ "$(date +%s)" -lt "$until" ]; do
        if boot="$(vm_ssh cat /proc/sys/kernel/random/boot_id </dev/null 2>/dev/null)" && [ -n "$boot" ] &&
            [ "$boot" != "${2:-}" ]; then
            echo "$boot"
            return 0
        fi
        running || return 1
        sleep 5
    done
    return 1
}

# update_in_place ID_FILE: the VM up now takes IMAGE, and ID_FILE records it once it runs it. A step that fails sets
# `why` and returns 1, and up makes the disk again instead. Called as a condition, so errexit is off in here: every step
# that can fail is checked.
update_in_place() {
    local start path vm_ref port push_ref boot staged booted args=()
    start="$(date +%s)"
    path="$(registry_path "$IMAGE")"
    vm_ref="$VM_REGISTRY/$path"
    echo "view.sh: updating $([ "$VM_HIDDEN" = 1 ] && echo "the clean layer" || echo "the VM") in place to $IMAGE ($IMAGE_ID), keeping its disk"
    port="$("${ENGINE_CMD[@]}" port "$NAME" 5000/tcp 2>/dev/null | head -n 1)"
    port="${port##*:}"
    [ -n "$port" ] || { why="the runner publishes no port for the registry"; return 1; }
    # Manifests the tag no longer names go first, with the layers only they held; the registry is not running yet.
    mkdir -p "$OUT/registry"
    "${ENGINE_CMD[@]}" run --rm -v "$OUT/registry:/var/lib/registry" "$REGISTRY_IMAGE" \
        garbage-collect --delete-untagged /etc/docker/registry/config.yml >/dev/null 2>&1 || true
    "${ENGINE_CMD[@]}" run -d --name "$NAME-registry" --network "container:$NAME" \
        -v "$OUT/registry:/var/lib/registry" "$REGISTRY_IMAGE" >/dev/null ||
        { why="its registry ($REGISTRY_IMAGE) did not start"; return 1; }
    for _ in $(seq 1 40); do
        "${ENGINE_CMD[@]}" exec "$NAME" python3 -c \
            'import urllib.request; urllib.request.urlopen("http://127.0.0.1:5000/v2/", timeout=2)' >/dev/null 2>&1 && break
        sleep 0.5
    done

    # The guest boots meanwhile. Pushed as one manifest, where containerd's store holds an index (the image beside its
    # attestations): what the tag names is then the manifest bootc records, and all that garbage-collect has to keep.
    push_ref="127.0.0.1:$port/$path"
    if [[ "$ENGINE" == *podman* ]]; then
        args=(--tls-verify=false)
    elif grep -q '"application/vnd.oci.image.index.v1+json"' \
        <<< "$("${ENGINE_CMD[@]}" image inspect -f '{{json .Descriptor}}' "$IMAGE" 2>/dev/null)"; then
        args=(--platform "$("${ENGINE_CMD[@]}" image inspect -f '{{.Os}}/{{.Architecture}}' "$IMAGE")")
    fi
    "${ENGINE_CMD[@]}" tag "$IMAGE" "$push_ref" || { why="the image could not be tagged for its registry"; return 1; }
    if ! "${ENGINE_CMD[@]}" push -q "${args[@]}" "$push_ref" >/dev/null; then
        "${ENGINE_CMD[@]}" image rm "$push_ref" >/dev/null 2>&1
        why="the push to its registry failed"
        return 1
    fi
    "${ENGINE_CMD[@]}" image rm "$push_ref" >/dev/null 2>&1
    echo "view.sh: the image is in the VM's registry ($(($(date +%s) - start))s); waiting for the VM to answer SSH"

    boot="$(vm_wait_ssh 300)" || { why="the VM did not answer SSH within five minutes"; return 1; }
    echo "view.sh: pulling it in the VM ($vm_ref), only the layers it lacks"
    # The registry speaks plain HTTP. Written to /etc, which every deployment carries on.
    vm_ssh sh -s -- "$vm_ref" "$VM_REGISTRY" <<'EOF' || { why="bootc could not stage it"; return 1; }
set -e
printf '[[registry]]\nlocation = "%s"\ninsecure = true\n' "$2" > /etc/containers/registries.conf.d/50-intentic-os-view.conf
if [ "$(bootc status --json | jq -r '.spec.image.image // empty')" = "$1" ]; then bootc upgrade; else bootc switch "$1"; fi
EOF
    "${ENGINE_CMD[@]}" rm -f "$NAME-registry" >/dev/null 2>&1
    staged="$(vm_ssh "bootc status --json | jq -r '.status.staged.image.imageDigest // empty'" </dev/null)" ||
        { why="bootc status failed in the VM"; return 1; }
    if [ -z "$staged" ]; then
        booted="$(vm_ssh "bootc status --json | jq -r '.status.booted.image.image.image // empty'" </dev/null)"
        [ "$booted" = "$vm_ref" ] || { why="bootc staged nothing, and the VM runs ${booted:-no image bootc knows}"; return 1; }
        booted="$(vm_ssh "bootc status --json | jq -r '.status.booted.image.imageDigest // empty'" </dev/null)"
        echo "view.sh: the VM runs that image already"
    else
        echo "view.sh: staged $staged ($(($(date +%s) - start))s); rebooting into it"
        vm_ssh systemctl --no-block reboot </dev/null
        vm_wait_ssh 300 "$boot" >/dev/null || { why="the VM did not come back within five minutes of its reboot"; return 1; }
        booted="$(vm_ssh "bootc status --json | jq -r '.status.booted.image.imageDigest // empty'" </dev/null)"
        [ "$booted" = "$staged" ] || { why="the VM booted ${booted:-no image bootc knows}, not $staged"; return 1; }
    fi
    echo "$IMAGE_ID" > "$1"
    echo "view.sh: updated in place in $(($(date +%s) - start))s: the VM runs $IMAGE ($booted)"
}

# A fresh VM is a new overlay; a clean layer whose update was cut short (no id recorded) runs no image anyone knows, and
# is made again on the disk.
if [ "$FRESH" = 1 ]; then
    rm -f "$OUT/overlay.qcow2" "$OUT/overlay.image-id"
    [ -e "$OUT/clean.qcow2" ] && [ ! -s "$OUT/clean.image-id" ] && rm -f "$OUT/clean.qcow2"
fi
UPDATED=0
if [ "$REBUILD" = 1 ] || [ ! -s "$OUT/qcow2/disk.qcow2" ] || [ ! -s "$OUT/qcow2/image-id" ]; then
    make_disk
    start_vm
elif [ "$FRESH" = 1 ] && [ "$(clean_image)" != "$IMAGE_ID" ]; then
    # The clean layer takes the image first, with no screen, so the VM a person sees runs IMAGE from its first frame and
    # holds nothing of an earlier up; the registry's port is a free one on this computer's loopback.
    echo "view.sh: the screen appears once the clean layer runs $IMAGE (an update out of sight, a few minutes)"
    VM_DRIVE=clean.qcow2 VM_HIDDEN=1 start_vm -p 127.0.0.1::5000
    trap '"${ENGINE_CMD[@]}" rm -f "$NAME-registry" >/dev/null 2>&1 || true' EXIT
    VM_HIDDEN=1 update_in_place "$OUT/clean.image-id" || {
        echo "view.sh: the in-place update failed ($why); making the VM's disk again instead"
        make_disk_after=1
    }
    # Powered off cleanly either way: the overlay about to be made reads the clean layer as it is left.
    bash "$0" down --out "$OUT" --name "$NAME" >/dev/null
    [ "${make_disk_after:-0}" = 1 ] && make_disk
    start_vm
elif [ "$(vm_image)" != "$IMAGE_ID" ]; then
    # The registry's port on this computer's loopback, a free one.
    start_vm -p 127.0.0.1::5000
    trap '"${ENGINE_CMD[@]}" rm -f "$NAME-registry" >/dev/null 2>&1 || true' EXIT
    if update_in_place "$OUT/overlay.image-id"; then
        UPDATED=1
    else
        echo "view.sh: the in-place update failed ($why); making the VM's disk again instead"
        bash "$0" down --out "$OUT" --name "$NAME" >/dev/null
        make_disk
        start_vm
    fi
else
    start_vm
fi

# By its command line: a process name stops at 15 characters, `intentic-remote`.
if pgrep -f '/intentic-remoted run' >/dev/null 2>&1; then
    echo "view.sh: see it as this computer's screen in the editor (Devices); remoted picks the display up within seconds"
else
    echo "view.sh: no intentic-remoted runs here, so the screen is only in shots (turn on remote access for this computer)"
fi
[ "$UPDATED" = 1 ] || echo "view.sh: the desktop takes a minute to boot; serial console in $OUT/serial.log"
echo "view.sh: drive it with: bash $0 shot | type TEXT | key COMBO | click X Y | ssh | down"
