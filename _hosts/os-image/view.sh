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
#
# Every command takes --out DIR (default out/view) and --name NAME (default intentic-os-view, the runner container).
# The default image is ghcr.io/intentic/os-desktop:stable, 1600x900, 6 GiB and 4 vCPUs. Needs /dev/kvm and docker or
# podman; Xvfb, QEMU and the monitor client run in a Fedora container. disk.sh makes the VM's disk once per image,
# trusting a throwaway root SSH key (never part of a released image), and the VM writes to an overlay on it, so what
# happens in the VM (a pairing, a login) survives a down and an up. --fresh starts the overlay again, --rebuild the disk
# too, and a different image (by its id) rebuilds by itself; --pull fetches the newest REF first.
# --web DIR serves an editor build (`_editor/web/dist`) as https://app.intentic.dev to the VM (view-web.py, in the runner,
# under a certificate from a CA of its own kept in OUT/web-tls), and pin-web, once the VM answers SSH, makes the guest
# resolve that name to it and trust that CA, then restarts the app: the app opens that editor, which still calls the
# real api.intentic.dev, the one origin the platform admits being exactly the page's.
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
case "${1:-}" in up | shot | type | key | click | ssh | display | down | pin-web) VERB="$1"; shift ;; esac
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
        -h | --help) sed -n '2,28p' "$0"; exit 0 ;;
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
        # kiosk-app starts it again a second later; the first boot's app may come up only after this, and opens it anyway.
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
    display)
        need_up; echo ":$(cat "$OUT/display")"; exit 0 ;;
    down)
        if running; then
            # A clean shutdown, so the overlay is left consistent; then the container goes regardless.
            qmp powerdown >/dev/null 2>&1 || true
            for _ in $(seq 1 30); do running || break; sleep 2; done
        fi
        "${ENGINE_CMD[@]}" rm -f "$NAME" >/dev/null 2>&1 || true
        forget_display
        echo "view.sh: down (the disk stays in $OUT)"
        exit 0 ;;
esac

# --- up ---------------------------------------------------------------------------------------------------------
[ -e /dev/kvm ] || die "needs /dev/kvm"
[[ "$SIZE" =~ ^([0-9]+)x([0-9]+)$ ]] || die "--size is WIDTHxHEIGHT, like 1600x900"
WIDTH="${BASH_REMATCH[1]}"
HEIGHT="${BASH_REMATCH[2]}"
if running; then
    if [ "$FRESH" = 0 ] && [ "$REBUILD" = 0 ]; then
        echo "view.sh: already up, on display :$(cat "$OUT/display")"
        exit 0
    fi
    bash "$0" down --out "$OUT" --name "$NAME"
fi
"${ENGINE_CMD[@]}" rm -f "$NAME" >/dev/null 2>&1 || true
forget_display

if [ "$PULL" = 1 ] || ! "${ENGINE_CMD[@]}" image inspect "$IMAGE" >/dev/null 2>&1; then
    "${ENGINE_CMD[@]}" pull "$IMAGE"
fi
IMAGE_ID="$("${ENGINE_CMD[@]}" image inspect -f '{{.Id}}' "$IMAGE")"

if [ "$REBUILD" = 1 ] || [ ! -s "$OUT/qcow2/disk.qcow2" ] || [ "$(cat "$OUT/qcow2/image-id" 2>/dev/null)" != "$IMAGE_ID" ]; then
    echo "view.sh: making the VM's disk from $IMAGE ($IMAGE_ID)"
    rm -f "$OUT/id_ed25519" "$OUT/id_ed25519.pub" "$OUT/overlay.qcow2" "$OUT/qcow2/image-id"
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
    bash "$HERE/disk.sh" --type qcow2 --image "$IMAGE" --config "$OUT/config.toml" --out "$OUT"
    echo "$IMAGE_ID" > "$OUT/qcow2/image-id"
fi
[ "$FRESH" = 1 ] && rm -f "$OUT/overlay.qcow2"

if ! "${ENGINE_CMD[@]}" image inspect "$RUNNER" >/dev/null 2>&1; then
    printf '%s' "$RUNNER_FILE" | "${ENGINE_CMD[@]}" build -t "$RUNNER" -
fi

# The editor to serve, copied under OUT (the one folder the runner mounts), or none: a VM booted without --web serves
# nothing, even one an earlier up served. The CA and the certificate are made once and kept, so a guest that already
# trusts the CA keeps trusting each run's server.
rm -rf "$OUT/web"
if [ -n "$WEB" ]; then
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
# server in a container leaves its lock file in its own /tmp.
mkdir -p /tmp/.X11-unix
display=""
for n in $(seq 70 99); do
    if [ ! -e "/tmp/.X11-unix/X$n" ] && [ ! -e "/tmp/.X$n-lock" ]; then display="$n"; break; fi
done
[ -n "$display" ] || die "no free X display between :70 and :99"
echo "$display" > "$OUT/display"

cat > "$OUT/inside.sh" <<'EOF'
#!/bin/bash
# Runs in the runner container: an X server sized to the VM's screen, and QEMU's window filling it. remoted reads
# DISPLAY and XAUTHORITY from QEMU's environment, so both are exported before anything starts.
set -uo pipefail
cd "$VIEW"
[ -e overlay.qcow2 ] || qemu-img create -q -f qcow2 -b qcow2/disk.qcow2 -F qcow2 overlay.qcow2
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
# The USB tablet gives absolute pointer positions, so a click in the editor and a click through the monitor land on the
# pixel a shot shows. grab-on-hover takes the keyboard while the pointer is over the window, which once the desktop is
# up is always.
qemu-system-x86_64 -name "Intentic OS" -enable-kvm -cpu host -m "$MEM" -smp "$CPUS" \
    -vga none -device "virtio-vga,edid=on,xres=$WIDTH,yres=$HEIGHT" \
    -device qemu-xhci -device usb-tablet \
    -device virtio-rng-pci \
    -drive file=overlay.qcow2,if=virtio,format=qcow2,discard=unmap \
    -nic user,model=virtio-net-pci,hostfwd=tcp:127.0.0.1:2222-:22 \
    -serial file:serial.log -monitor none \
    -qmp unix:/tmp/qmp.sock,server=on,wait=off \
    -display gtk,zoom-to-fit=off,show-menubar=off,show-tabs=off,grab-on-hover=on,window-close=off,gl=off &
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
"${ENGINE_CMD[@]}" run -d --name "$NAME" --device /dev/kvm --ipc=host \
    -e VIEW="$OUT" -e DISPLAY_NUM="$display" -e MEM="$MEM" -e CPUS="$CPUS" -e WIDTH="$WIDTH" -e HEIGHT="$HEIGHT" \
    -v /tmp/.X11-unix:/tmp/.X11-unix -v "$OUT:$OUT" "$RUNNER" "$OUT/inside.sh" >/dev/null

for _ in $(seq 1 30); do
    [ "$(qmp status 2>/dev/null)" = running ] && break
    running || die "the VM stopped as it started: ${ENGINE_CMD[*]} logs $NAME"
    sleep 1
done
[ "$(qmp status 2>/dev/null)" = running ] || die "QEMU's monitor did not answer: ${ENGINE_CMD[*]} logs $NAME"
echo "view.sh: up, its window on display :$display (${WIDTH}x${HEIGHT})"
# By its command line: a process name stops at 15 characters, `intentic-remote`.
if pgrep -f '/intentic-remoted run' >/dev/null 2>&1; then
    echo "view.sh: see it as this computer's screen in the editor (Devices); remoted picks the display up within seconds"
else
    echo "view.sh: no intentic-remoted runs here, so the screen is only in shots (turn on remote access for this computer)"
fi
echo "view.sh: the desktop takes a minute to boot; serial console in $OUT/serial.log"
echo "view.sh: drive it with: bash $0 shot | type TEXT | key COMBO | click X Y | ssh | down"
