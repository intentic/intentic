#!/usr/bin/env bash
# Keep the release signing key out of the job step that handles storage credentials.
set -euo pipefail
version=$1 iso=$2 qcow=$3 destination=$4
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
key="$(dirname "$0")/signing/os.pub"
test -s "$key"
: "${COSIGN_PRIVATE_KEY:?OS signing key missing}"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
sha256sum "$iso" "$qcow" > "$work/raw"
awk -v prefix="intentic-os-$version-x86_64." '{print $1 "  " prefix (NR==1 ? "iso" : "qcow2")}' "$work/raw" > "$work/SHA256SUMS"
"${COSIGN:-cosign}" sign-blob --yes --key env://COSIGN_PRIVATE_KEY --tlog-upload=false \
    --output-signature "$destination" "$work/SHA256SUMS"
"${COSIGN:-cosign}" verify-blob --key "$key" --insecure-ignore-tlog=true --signature "$destination" "$work/SHA256SUMS"
