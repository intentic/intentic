#!/usr/bin/env bash
# Verify one versioned download with an independently authenticated OS public key.
set -euo pipefail
if [ "$#" != 3 ]; then
    echo "Usage: verify-download.sh TRUSTED_OS_PUB EXPECTED_VERSION IMAGE" >&2
    exit 2
fi
key=$1 version=$2 image=$3
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || exit 2
directory=$(dirname -- "$image")
name=$(basename -- "$image")
case "$name" in
    "intentic-os-$version-x86_64.iso"|"intentic-os-$version-x86_64.qcow2") ;;
    *) echo "Unexpected filename for version $version" >&2; exit 1 ;;
esac
test -s "$key" && test -f "$image" || exit 1
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cp -- "$directory/SHA256SUMS" "$work/sums"
"${COSIGN:-cosign}" verify-blob --key "$key" --insecure-ignore-tlog=true \
    --signature "$directory/SHA256SUMS.sig" "$work/sums"
# Only read the file the user selected. Do not follow other filenames in the manifest.
expected=$(awk -v name="$name" '$2 == name {print $1}' "$work/sums")
[[ $expected =~ ^[0-9a-f]{64}$ ]] || { echo "Expected exactly one checksum for $name" >&2; exit 1; }
actual=$(sha256sum < "$image")
[[ ${actual%% *} == "$expected" ]] || { echo "Checksum mismatch for $name" >&2; exit 1; }
echo "Verified $name"
