#!/usr/bin/env bash
# Restore only complete, exact hits into a clean output tree. The cache holds binaries, never package
# directories, and a damaged download is equivalent to a miss. Local builds use Docker's own cache.
set -euo pipefail
out="${1:?image output directory}"
cache="${IMAGE_NATIVE_CACHE:-}"
bin="$out/castd/opt/castd/bin"
blood=""
xvfb=""

valid() (
    [[ -d "$1" && ! -L "$1" ]] && cd "$1" || exit 1
    [[ -f SHA256SUMS && ! -L SHA256SUMS ]] || exit 1
    shift
    for name in "$@"; do
        [[ -f "$name" && -x "$name" && -s "$name" && ! -L "$name" ]] || exit 1
    done
    sha256sum "$@" | cmp -s - SHA256SUMS
)

rm -f "$out/netd/intentic-netd" "$out/netd/intentic-run-holder" "$out/netd/intentic-filesd"
if [[ -n "$cache" && ${IMAGE_BLOOD_HIT:-} == true ]] && valid "$cache/blood" intentic-netd intentic-run-holder intentic-filesd castd castd-bench; then
    blood="$cache/blood"
    echo "Reusing netd, run-holder, filesd, castd and castd-bench"
    mkdir -p "$out/netd"
    cp "$blood/intentic-netd" "$blood/intentic-run-holder" "$blood/intentic-filesd" "$out/netd/"
else
    bash _tools/scripts/image/build-netd.sh "$out/netd"
fi
if [[ -n "$cache" && ${IMAGE_XVFB_HIT:-} == true ]] && valid "$cache/xvfb" Xvfb; then
    xvfb="$cache/xvfb"
    echo "Reusing patched Xvfb"
fi
bash _tools/scripts/image/build-castd.sh "$out/castd" "$blood" "$xvfb"

# Stage only freshly built files, with the manifest last. Never write into a partial restore or
# let an unavailable cache prevent a successful build from shipping.
stage() (
    dir="$cache/$1"
    shift
    mkdir -p "$cache" && mkdir "$dir" && cp "$@" "$dir/" &&
        cd "$dir" && sha256sum "${@##*/}" > SHA256SUMS
)
if [[ -n "$cache" && -z "$blood" ]]; then
    stage blood "$out/netd/intentic-netd" "$out/netd/intentic-run-holder" "$out/netd/intentic-filesd" "$bin/castd" "$bin/castd-bench" || echo "Skipping Blood cache save" >&2
fi
if [[ -n "$cache" && -z "$xvfb" ]]; then
    stage xvfb "$bin/Xvfb" || echo "Skipping Xvfb cache save" >&2
fi
