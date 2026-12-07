#!/usr/bin/env bash
# Build qcow2, raw or anaconda-iso boot media with bootc-image-builder; default image is ghcr.io/intentic/os:stable.
# The ISO erases the first disk and installs encrypted, TPM2-bound storage; its default config is installer/bib-config.toml.
# Output defaults to out/<type>. With Docker, copy the image into a volume-backed podman store; OS_ENGINE=podman uses the host store.
# --name NAME names its containers (NAME, NAME-load) and removes them on INT/TERM/HUP, so a caller's stop really stops.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ENGINE="${OS_ENGINE:-$(command -v docker >/dev/null 2>&1 && echo docker || echo podman)}"
# A command, not a name: CI runs "sudo podman", since bootc-image-builder needs a rootful podman.
read -r -a ENGINE_CMD <<< "$ENGINE"
# Pinned: the `latest` pushed 2026-12-07 13:12 UTC (sha256:b928804c…) failed the installer build twice out of two at its
# first Fedora 44 package ("error reading from file sha256:…" from rpm, in the build pipeline), where this one, `latest`
# from 2026-11-24 to that morning, built the 1.443.0 ISO and builds it still. Move it on once a newer one builds the ISO.
BIB="${BIB_IMAGE:-quay.io/centos-bootc/bootc-image-builder@sha256:a829b782ecee4764edcac472d5672a76f20002143618fcfbd17dc1cc7319e642}"
# osbuild's build root: our image is built FROM scratch on a minimal rootfs without Python, which osbuild's runners are
# written in ("bwrap: execvp /run/osbuild/runner/org.osbuild.linux: No such file or directory"), so bootc-image-builder
# builds in the Fedora image our base is made with (the Containerfile's BUILDER) instead of in the image itself.
BUILD_IMAGE="${BIB_BUILD_IMAGE:-$(sed -n 's/^ARG BUILDER=//p' "$HERE/Containerfile")}"

TYPE=qcow2
IMAGE=ghcr.io/intentic/os:stable
CONFIG=""
OUT=""
NAME=""
while [ $# -gt 0 ]; do
    case "$1" in
        --type) TYPE="$2"; shift 2 ;;
        --image) IMAGE="$2"; shift 2 ;;
        --config) CONFIG="$2"; shift 2 ;;
        --out) OUT="$2"; shift 2 ;;
        --name) NAME="$2"; shift 2 ;;
        -h | --help) sed -n '2,6p' "$0"; exit 0 ;;
        *) echo "disk.sh: unknown argument $1 (see --help)" >&2; exit 2 ;;
    esac
done
case "$TYPE" in qcow2 | raw | anaconda-iso) ;; *) echo "disk.sh: --type is qcow2, raw or anaconda-iso" >&2; exit 2 ;; esac
if [ -z "$CONFIG" ] && [ "$TYPE" = anaconda-iso ]; then
    CONFIG="$HERE/installer/bib-config.toml"
fi
OUT="${OUT:-$HERE/out/$TYPE}"
mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"

# Killing the engine's CLI leaves its container running (a Stop of view-run.sh left bootc-image-builder at work for
# minutes), so a named run is removed by name. The containers run as jobs, since a trap waits for a foreground command.
named=()
named_load=()
if [ -n "$NAME" ]; then
    named=(--name "$NAME")
    named_load=(--name "$NAME-load")
    "${ENGINE_CMD[@]}" rm -f "$NAME" "$NAME-load" >/dev/null 2>&1 || true
    trap '"${ENGINE_CMD[@]}" rm -f "$NAME" "$NAME-load" >/dev/null 2>&1; echo "disk.sh: stopped" >&2; exit 143' INT TERM HUP
fi

config_mount=()
config_arg=()
if [ -n "$CONFIG" ]; then
    CONFIG="$(cd "$(dirname "$CONFIG")" && pwd)/$(basename "$CONFIG")"
    ext="${CONFIG##*.}"
    config_mount=(-v "$CONFIG:/config.$ext:ro")
    config_arg=(--config "/config.$ext")
fi

cgroup=()
"${ENGINE_CMD[@]}" image inspect "$BUILD_IMAGE" >/dev/null 2>&1 || "${ENGINE_CMD[@]}" pull "$BUILD_IMAGE"
if [[ "$ENGINE" == *podman* ]]; then
    store=(-v /var/lib/containers/storage:/var/lib/containers/storage)
else
    # A docker volume, not a host directory: podman's overlay driver needs a real filesystem under it, which a
    # directory inside a container's own overlay root is not.
    STORE_VOLUME="${OS_PODMAN_STORE:-intentic-os-podman-store}"
    docker volume create "$STORE_VOLUME" >/dev/null
    echo "disk.sh: copying $IMAGE and $BUILD_IMAGE into the podman store ($STORE_VOLUME)"
    # Then the images that load left untagged go: a tag rebuilt run after run (view-run.sh's checkout build) would
    # otherwise keep every earlier build of it in the volume, a few GB each.
    # In braces, so the job's status is the whole pipeline's (pipefail).
    { docker save "$IMAGE" "$BUILD_IMAGE" | docker run --rm -i --privileged "${named_load[@]}" \
        -v "$STORE_VOLUME:/var/lib/containers" \
        --entrypoint sh "$IMAGE" -c 'podman load && podman image prune -f >/dev/null'; } &
    wait $!
    # Mounted where bootc-image-builder looks, exactly: it checks that path itself, not a parent of it.
    store=(--mount "type=volume,src=$STORE_VOLUME,dst=/var/lib/containers/storage,volume-subpath=storage")
    # The host's cgroup namespace: in a private one on a cgroup v2 host, the podman inside cannot enable the pids
    # controller for the container it runs the image in ("controller `pids` is not available", Debian 13, Docker 29).
    cgroup=(--cgroupns=host)
fi

echo "disk.sh: building $TYPE from $IMAGE into $OUT"
"${ENGINE_CMD[@]}" run --rm --privileged --pull=missing "${named[@]}" \
    --security-opt label=type:unconfined_t \
    "${store[@]}" "${cgroup[@]}" "${config_mount[@]}" \
    -v "$OUT:/output" \
    "$BIB" --type "$TYPE" --rootfs xfs --build-container "$BUILD_IMAGE" "${config_arg[@]}" "$IMAGE" &
wait $!

if [ "$TYPE" = anaconda-iso ]; then
    # bootc-image-builder's boot menu waits 60 seconds and calls its entry "Install Fedora Linux 44": a few seconds
    # and Intentic OS instead (installer/boot-menu.sh), in the Fedora image the build already holds. OS_ISO_MENU_WAIT
    # sets the seconds.
    "${ENGINE_CMD[@]}" run --rm "${named[@]}" --security-opt label=disable \
        -v "$OUT/bootiso:/iso" -v "$HERE/installer/boot-menu.sh:/boot-menu.sh:ro" \
        "$BUILD_IMAGE" bash /boot-menu.sh /iso/install.iso "${OS_ISO_MENU_WAIT:-5}" &
    wait $!
fi

find "$OUT" -maxdepth 2 -type f \( -name '*.qcow2' -o -name '*.raw' -o -name '*.iso' \) -printf 'disk.sh: %p (%s bytes)\n'
