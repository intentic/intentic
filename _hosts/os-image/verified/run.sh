#!/usr/bin/env bash
# Build and test only in disposable containers. The input is a trusted, locally built server image.
set -euo pipefail
umask 077
here=$(cd "$(dirname "$0")" && pwd)
image=${1:?Usage: verified/run.sh LOCAL_SERVER_IMAGE [NEW_RESULT_DIRECTORY]}
output=${2:-}
if [[ -n "$output" ]]; then mkdir -m 0700 -- "$output"; fi
test -c /dev/kvm
source_id=$(docker image inspect --format '{{.Id}}' "$image")
work=$(mktemp -d)
container=""
cleanup() {
    if [ -n "$container" ]; then docker rm -f "$container" >/dev/null; fi
    rm -rf "$work"
}
trap cleanup EXIT
# The standalone SDK archive includes the compiled files. A source checkout always builds its own.
sdk="$here/sdk"
if [[ -f "$here/build-sdk.sh" ]]; then
    sdk="$work/sdk"
    bash "$here/build-sdk.sh" "$sdk"
fi
test -s "$sdk/integrity.test.mjs"
tools=$(docker build --quiet -f "$here/Containerfile.verified" "$here")
container=$(docker create --network none "$source_id" /bin/true)
docker export "$container" > "$work/source.tar"
docker run --rm --network none -i -v "$work:/out" --entrypoint bash "$source_id" -s < "$here/initrd.sh"
# Keep the host-side directory removable even on rootful Docker. Only scratch files cross between containers.
docker run --rm --network none --device /dev/kvm -v "$sdk:/pilot/sdk:ro" -v "$work:/out" "$tools" bash -euc '
    mkdir root
    trap "rm -rf root disk" EXIT
    tar -xf source.tar -C root
    openssl req -x509 -newkey rsa:3072 -nodes -days 1 -subj "/CN=Disposable Intentic OS lab/" \
        -keyout test.key -out test.crt
    /pilot/seal.sh test.key test.crt
    rm -f test.key
    for storage in virtio nvme; do
        echo "Testing q35 with $storage"
        PILOT_STORAGE=$storage python3 /pilot/test.py test.crt disk/verified.raw measurements.json
    done
    mv disk/verified.raw verified.raw
    chmod 0644 verified.raw test.crt measurements.json
'
# The verifier needs the build measurements through a trusted channel independent of the guest.
if [[ -n "$output" ]]; then
    cp --sparse=always "$work/verified.raw" "$work/test.crt" "$work/measurements.json" "$output/"
fi
