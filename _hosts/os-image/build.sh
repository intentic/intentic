#!/usr/bin/env bash
# Build server/desktop bootc images with Docker or OS_ENGINE=podman; desktop builds on the matching server version/channel.
# Use release ic binaries and desktop RPMs when available, otherwise build ic/fetch the RPM; flags can override both.
# The browser's own engine goes into the desktop edition where a folder of it was made (_editor/browser-engine/scripts/
# browser.sh) at _editor/browser-engine/dist or --browser DIR; without one the browser draws with WebKitGTK.
# Rootful podman rechunks against published layers (--previous none resets layout); push the rpm-ostree image kept in out/oci/.
# --edition desktop --nvidia builds the NVIDIA image on the desktop edition (Containerfile.nvidia): its modules are signed
# with --mok-key, the private half of signing/mok.pem (or of --mok-cert, a throwaway pair for a test).
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
ENGINE="${OS_ENGINE:-$(command -v docker >/dev/null 2>&1 && echo docker || echo podman)}"
# A command, not a name: CI runs "sudo podman", since bootc-image-builder needs a rootful podman.
read -r -a ENGINE_CMD <<< "$ENGINE"

EDITION=server
VERSION="0.0.0"
CHANNEL=stable
IC=""
APP_RPM=""
BROWSER=""
TAG=""
BASE=""
PREVIOUS="docker://ghcr.io/intentic"
PUSH=0
NVIDIA=0
MOK_KEY=""
MOK_CERT="$HERE/signing/mok.pem"
while [ $# -gt 0 ]; do
    case "$1" in
        --edition) EDITION="$2"; shift 2 ;;
        --version) VERSION="$2"; shift 2 ;;
        --channel) CHANNEL="$2"; shift 2 ;;
        --ic) IC="$2"; shift 2 ;;
        --app-rpm) APP_RPM="$2"; shift 2 ;;
        --browser) BROWSER="$2"; shift 2 ;;
        --tag) TAG="$2"; shift 2 ;;
        --base) BASE="$2"; shift 2 ;;
        --previous) PREVIOUS="$2"; shift 2 ;;
        --push) PUSH=1; shift ;;
        --nvidia) NVIDIA=1; shift ;;
        --mok-key) MOK_KEY="$2"; shift 2 ;;
        --mok-cert) MOK_CERT="$2"; shift 2 ;;
        -h | --help) sed -n '2,8p' "$0"; exit 0 ;;
        *) echo "build.sh: unknown argument $1 (see --help)" >&2; exit 2 ;;
    esac
done
case "$EDITION" in server | desktop) ;; *) echo "build.sh: --edition is server or desktop" >&2; exit 2 ;; esac
case "$CHANNEL" in [a-z0-9]*) ;; *) echo "build.sh: --channel must start with a lowercase letter or digit" >&2; exit 2 ;; esac
# The NVIDIA image is off until the owner commits the key's certificate (README, "NVIDIA and the machine owner key"),
# and never built with unsigned modules: a machine with Secure Boot on would load none of them.
if [ "$NVIDIA" = 1 ]; then
    [ "$EDITION" = desktop ] || { echo "build.sh: --nvidia builds on the desktop edition (--edition desktop)" >&2; exit 2; }
    [ -f "$MOK_CERT" ] || { echo "build.sh: --nvidia needs the machine owner key's certificate, signing/mok.pem (or --mok-cert)" >&2; exit 2; }
    [ -n "$MOK_KEY" ] && [ -s "$MOK_KEY" ] || { echo "build.sh: --nvidia needs the machine owner key's private half (--mok-key FILE)" >&2; exit 2; }
fi

case "$(uname -m)" in
    x86_64) ARCH=amd64 ;;
    aarch64) ARCH=arm64 ;;
    *) echo "build.sh: no Intentic OS for $(uname -m)" >&2; exit 2 ;;
esac

SERVER_TAG="ghcr.io/intentic/os:$CHANNEL"
DESKTOP_TAG="ghcr.io/intentic/os-desktop:$CHANNEL"
NVIDIA_TAG="ghcr.io/intentic/os-desktop-nvidia:$CHANNEL"

# Rechunking. A plain build is new from its first layer up: the rpm database and file times differ from build to
# build, so the 818 MB `dnf install` layer had a new digest every release and an update downloaded all of it (282 MB
# compressed, measured 2026-10-20) when only the 6 MB `ic` had changed. rpm-ostree's rechunker
# (`rpm-ostree compose build-chunked-oci`) re-packs the finished filesystem into layers by package instead, each
# layer's bytes a function of its files alone (--format-version=2 is the reproducible format), so a layer whose
# packages did not change keeps its digest and a machine already has it. Two builds of the same packages with a
# different `ic`: 94 of 97 layers kept their digests, and the update came to 18 MB for the server edition and 22 MB
# for the desktop (rechunked metadata, the `intentic-os` layer the Containerfiles mark, the rpm database), against
# 282 MB and about 950 MB before.
#
# It reads and writes podman's own container storage from a privileged container, so it needs rootful podman; docker's
# store is not one it can open. The rechunker is the server edition's builder image, Fedora's standard bootc image,
# which carries rpm-ostree and is in the store already: the same floating tag the Containerfile's builder stage uses.
BUILDER="$(sed -n 's/^ARG BUILDER=//p' "$HERE/Containerfile")"
RECHUNKER="$BUILDER"
# Layers in the rechunked image. On an update that bumped docker-buildx and added four packages: 358 MB to download
# with rpm-ostree's default of 64, 249 MB with 96, 248 MB with 128, since more layers mean smaller bins of small
# packages. Not 128: docker's overlay2 store takes no image past 128 layers, and the desktop edition is built with
# its own layers stacked on the server's (podman 4.9, the runner's, built it on 97; verified 2026-10-20).
MAX_LAYERS=96
RECHUNK=0
if [[ "$ENGINE" == *podman* ]] && [ "$("${ENGINE_CMD[@]}" info --format '{{.Host.Security.Rootless}}')" = false ]; then
    RECHUNK=1
else
    echo "build.sh: not rechunking ($ENGINE): rpm-ostree needs rootful podman's store (OS_ENGINE=\"sudo podman\"); the" \
        "image works the same, only an update to it downloads more"
fi

# Where an edition is built: under its own tag, or, when it is to be rechunked, under a scratch name rechunk removes.
build_ref() {
    if [ "$RECHUNK" = 1 ]; then echo "localhost/intentic-$1-unchunked"; else echo "$2"; fi
}

# rechunk <built> <tag> <os|os-desktop>: rechunk <built> into out/oci/<name> and, from there, into <tag>.
#
# The layer layout follows the published image of the same edition and channel (--previous-build), which rpm-ostree
# reads from the registry without pulling it: packages keep the layer they had, a new one joins the layer kept for
# new packages, so a release does not reshuffle what a machine already has. A first release, a new channel or no
# network lays them out afresh. rpm-ostree takes the layout from each layer's ostree.components annotation, which a
# push from podman's store drops (podman 4.9's and Fedora 44's skopeo 1.22 alike), so it is the OCI layout written
# here that gets pushed.
rechunk() {
    local built="$1" tag="$2" name="$3" graphroot layout="$HERE/out/oci/$3"
    graphroot="$("${ENGINE_CMD[@]}" info --format '{{.Store.GraphRoot}}')"
    mkdir -p "$layout"
    echo "build.sh: rechunking $built into $tag ($MAX_LAYERS layers)"
    "${ENGINE_CMD[@]}" run --rm -i --privileged --security-opt label=type:unconfined_t \
        -v "$graphroot:/var/lib/containers/storage" -v "$layout:/layout" \
        "$RECHUNKER" bash -s -- "$built" "$tag" "$PREVIOUS/$name:$CHANNEL" "$MAX_LAYERS" <<'EOF'
set -euo pipefail
built="$1" tag="$2" previous="$3" max_layers="$4"
# An empty layout, not an empty directory: with no --previous-build rpm-ostree opens --output as the baseline, and an
# empty directory is an error to it where an empty layout is no image.
find /layout -mindepth 1 -delete
echo '{"imageLayoutVersion":"1.0.0"}' > /layout/oci-layout
echo '{"schemaVersion":2,"manifests":[]}' > /layout/index.json
baseline=()
if [[ "$previous" == none/* ]]; then
    echo "build.sh: laying the layers out afresh (--previous none)"
elif skopeo inspect --raw "$previous" >/dev/null 2>&1; then
    baseline=(--previous-build "$previous")
else
    echo "build.sh: no $previous to keep the layer layout of; laying it out afresh"
fi
rpm-ostree compose build-chunked-oci --bootc --format-version=2 --max-layers="$max_layers" "${baseline[@]}" \
    --from="$built" --output=oci:/layout:latest
skopeo copy --quiet oci:/layout:latest "containers-storage:$tag"
EOF
    "${ENGINE_CMD[@]}" rmi "$built" >/dev/null
    # What ships is the rechunked image, so it is linted too; the Containerfile linted only what it built.
    "${ENGINE_CMD[@]}" run --rm "$tag" bootc container lint
}

# base_rootfs: the server edition's base root filesystem (base/rootfs.sh) built in a privileged container of the builder
# image and committed, echoing its tag for the Containerfile's BASE_ROOTFS. A build step gets no namespaces for
# rpm-ostree's script sandbox under docker, and under podman only with flags CI's runner has not been tried with, where
# a privileged container is what rechunking already runs in. Tagged by the script and the builder image, so an
# unchanged base is built once; earlier ones go. The RPM cache is a volume, so a changed list downloads only what is
# new.
base_rootfs() {
    local id key tag name="intentic-os-base-build" old
    "${ENGINE_CMD[@]}" image inspect "$BUILDER" >/dev/null 2>&1 || "${ENGINE_CMD[@]}" pull "$BUILDER" >&2
    id="$("${ENGINE_CMD[@]}" image inspect -f '{{.Id}}' "$BUILDER")"
    key="$({ cat "$HERE/base/rootfs.sh"; echo "$id"; } | sha256sum | cut -c1-16)"
    tag="localhost/intentic-os-base:$key"
    if ! "${ENGINE_CMD[@]}" image inspect "$tag" >/dev/null 2>&1; then
        echo "build.sh: building the base root filesystem (base/rootfs.sh) in $BUILDER" >&2
        local label=()
        [[ "$ENGINE" != *podman* ]] || label=(--security-opt label=type:unconfined_t)
        "${ENGINE_CMD[@]}" rm -f "$name" >/dev/null 2>&1 || true
        "${ENGINE_CMD[@]}" run --privileged "${label[@]}" --name "$name" \
            -v "$HERE/base:/tmp/base:ro" -v intentic-os-base-cache:/var/cache/intentic-os-base \
            "$BUILDER" bash /tmp/base/rootfs.sh /target-rootfs >&2 \
            || { "${ENGINE_CMD[@]}" rm -f "$name" >/dev/null 2>&1; return 1; }
        "${ENGINE_CMD[@]}" commit "$name" "$tag" >/dev/null || return 1
        "${ENGINE_CMD[@]}" rm "$name" >/dev/null
        for old in $("${ENGINE_CMD[@]}" images --format '{{.Repository}}:{{.Tag}}' | grep '^localhost/intentic-os-base:'); do
            [ "$old" = "$tag" ] || "${ENGINE_CMD[@]}" rmi "$old" >/dev/null 2>&1 || true
        done
    fi
    echo "$tag"
}

build_server() {
    local tag="$1" base
    mkdir -p "$HERE/bin"
    if [ -n "$IC" ]; then
        cp "$IC" "$HERE/bin/ic"
    elif [ -x "$REPO/_hosts/ic/dist-bin/ic-linux-$ARCH" ]; then
        cp "$REPO/_hosts/ic/dist-bin/ic-linux-$ARCH" "$HERE/bin/ic"
    else
        echo "build.sh: building ic from source (no --ic and no _hosts/ic/dist-bin/ic-linux-$ARCH)"
        bash "$REPO/_tools/scripts/build/build-ic.sh" "linux-${ARCH/amd64/x64}"
        cp "$REPO/_hosts/ic/dist-bin/ic-linux-$ARCH" "$HERE/bin/ic"
    fi
    chmod 0755 "$HERE/bin/ic"
    local built
    built="$(build_ref os "$tag")"
    base="$(base_rootfs)"
    "${ENGINE_CMD[@]}" build \
        --build-arg BASE_ROOTFS="$base" \
        --build-arg VERSION="$VERSION" \
        --build-arg CHANNEL="$CHANNEL" \
        --build-arg REPOSITORY=ghcr.io/intentic/os \
        -f "$HERE/Containerfile" -t "$built" "$HERE"
    [ "$RECHUNK" = 0 ] || rechunk "$built" "$tag" os
}

build_desktop() {
    local tag="$1" base="$2"
    mkdir -p "$HERE/desktop/rpm"
    rm -f "$HERE/desktop/rpm/"*.rpm
    if [ -z "$APP_RPM" ]; then
        APP_RPM="$(ls -t "$REPO"/_editor/desktop-app/dist-bin/*.rpm 2>/dev/null | head -n 1 || true)"
    fi
    if [ -n "$APP_RPM" ]; then
        cp "$APP_RPM" "$HERE/desktop/rpm/"
    else
        echo "build.sh: fetching the newest released desktop app .rpm"
        # Unauthenticated API calls share a small per-IP limit that a CI runner's address often has spent already
        # (a 403); CI hands its GITHUB_TOKEN in, a local build without one goes unauthenticated.
        auth=()
        [ -z "${GITHUB_TOKEN:-}" ] || auth=(-H "Authorization: Bearer $GITHUB_TOKEN")
        url="$(curl -fsSL "${auth[@]}" https://api.github.com/repos/intentic/intentic/releases/latest \
            | grep -o '"browser_download_url": *"[^"]*x86_64\.rpm"' | head -n 1 | cut -d'"' -f4)"
        [ -n "$url" ] || { echo "build.sh: no .rpm on the newest release; pass --app-rpm" >&2; exit 1; }
        curl -fsSL -o "$HERE/desktop/rpm/intentic.rpm" "$url"
    fi
    # Always a folder, empty without an engine: Containerfile.desktop mounts it.
    rm -rf "$HERE/desktop/browser"
    mkdir -p "$HERE/desktop/browser"
    BROWSER="${BROWSER:-$REPO/_editor/browser-engine/dist}"
    if [ -x "$BROWSER/intentic-browser" ]; then
        cp -a "$BROWSER/." "$HERE/desktop/browser/"
    else
        echo "build.sh: no browser engine at $BROWSER: Intentic Browser draws with WebKitGTK in this image"
    fi
    local built
    built="$(build_ref os-desktop "$tag")"
    "${ENGINE_CMD[@]}" build \
        --build-arg BASE="$base" \
        --build-arg VERSION="$VERSION" \
        --build-arg CHANNEL="$CHANNEL" \
        --build-arg REPOSITORY=ghcr.io/intentic/os-desktop \
        -f "$HERE/Containerfile.desktop" -t "$built" "$HERE"
    [ "$RECHUNK" = 0 ] || rechunk "$built" "$tag" os-desktop
}

# build_nvidia <tag> <desktop image>: Containerfile.nvidia on the desktop edition. The private key goes in as a build
# secret, which no layer keeps; the certificate is staged in bin/ (gitignored), so a throwaway one for a test never
# lands in signing/.
build_nvidia() {
    local tag="$1" base="$2" built
    mkdir -p "$HERE/bin"
    cp "$MOK_CERT" "$HERE/bin/mok.pem"
    built="$(build_ref os-desktop-nvidia "$tag")"
    "${ENGINE_CMD[@]}" build \
        --build-arg BASE="$base" \
        --build-arg VERSION="$VERSION" \
        --build-arg CHANNEL="$CHANNEL" \
        --build-arg REPOSITORY=ghcr.io/intentic/os-desktop-nvidia \
        --secret id=mok_key,src="$MOK_KEY" \
        -f "$HERE/Containerfile.nvidia" -t "$built" "$HERE"
    [ "$RECHUNK" = 0 ] || rechunk "$built" "$tag" os-desktop-nvidia
}

if [ "$EDITION" = server ]; then
    TAG="${TAG:-$SERVER_TAG}"
    NAME=os
    build_server "$TAG"
elif [ "$NVIDIA" = 1 ]; then
    # --base names the desktop image under it, built (with its server edition) when it is not here.
    TAG="${TAG:-$NVIDIA_TAG}"
    NAME=os-desktop-nvidia
    if [ -z "$BASE" ]; then
        BASE="$DESKTOP_TAG"
        if ! "${ENGINE_CMD[@]}" image inspect "$BASE" >/dev/null 2>&1; then
            "${ENGINE_CMD[@]}" image inspect "$SERVER_TAG" >/dev/null 2>&1 || build_server "$SERVER_TAG"
            build_desktop "$BASE" "$SERVER_TAG"
        fi
    fi
    build_nvidia "$TAG" "$BASE"
else
    TAG="${TAG:-$DESKTOP_TAG}"
    NAME=os-desktop
    if [ -z "$BASE" ]; then
        BASE="$SERVER_TAG"
        "${ENGINE_CMD[@]}" image inspect "$BASE" >/dev/null 2>&1 || build_server "$BASE"
    fi
    build_desktop "$TAG" "$BASE"
fi

echo "build.sh: built $TAG ($NAME, $VERSION, $CHANNEL)"
if [ "$PUSH" = 1 ]; then
    if [ "$RECHUNK" = 1 ]; then
        # The OCI layout, not the store (rechunk says why), with skopeo under the engine's own sudo, if any.
        layout="$HERE/out/oci/$NAME"
        "${ENGINE_CMD[@]:0:${#ENGINE_CMD[@]}-1}" skopeo copy "oci:$layout" "docker://$TAG"
    else
        "${ENGINE_CMD[@]}" push "$TAG"
    fi
fi
