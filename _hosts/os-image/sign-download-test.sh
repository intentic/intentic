#!/usr/bin/env bash
# Run offline with cosign 2.6.6. The AWS stub records calls, never uploads.
set -euo pipefail
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cp "$(dirname "$0")"/{sign-download,publish-download,verify-download}.sh "$tmp/"
cd "$tmp"
mkdir signing client
export COSIGN_PASSWORD='' R2_ACCOUNT_ID=test AWS_ACCESS_KEY_ID=test AWS_SECRET_ACCESS_KEY=test
export PATH="$tmp:$PATH" SIGNATURE="$tmp/sums.sig"
cat > aws <<'STUB'
#!/bin/sh
echo "$*" >> calls
case "$6" in
    s3://intentic-os/os/stable.json) cp "$5" manifest.json ;;
    s3://intentic-os/os/1.2.3/*) cp "$5" "client/${6##*/}" ;;
esac
STUB
chmod +x aws
echo install > iso
echo disk > qcow
reject() {
    if "$@" > /dev/null 2>&1 || [ -f calls ]; then echo "Unexpected acceptance" >&2; exit 1; fi
}
sign() { bash sign-download.sh 1.2.3 iso qcow "$SIGNATURE"; }
publish() { bash publish-download.sh --version "$1" --iso iso --qcow2 qcow; }
cosign generate-key-pair
COSIGN_PRIVATE_KEY=$(cat cosign.key)
export COSIGN_PRIVATE_KEY
reject sign
cp cosign.pub signing/os.pub
sign
publish 1.2.3
grep -q '/SHA256SUMS.sig ' calls
test "$(grep -c ' cp ' calls)" = 5
grep -q '/os/stable.json ' <<< "$(grep ' cp ' calls | tail -1)"
jq -e '.version == "1.2.3" and .files.iso.name == "intentic-os-1.2.3-x86_64.iso"' manifest.json >/dev/null
rm calls
verify() { bash verify-download.sh signing/os.pub "$1" "client/intentic-os-1.2.3-x86_64.$2"; }
verify 1.2.3 iso
verify 1.2.3 qcow2
reject verify 1.2.4 iso
echo damaged >> client/intentic-os-1.2.3-x86_64.iso
reject verify 1.2.3 iso
echo damaged >> client/SHA256SUMS
reject verify 1.2.3 qcow2
SIGNATURE=missing reject publish 1.2.3
reject publish 1.2.4
echo damaged >> qcow
reject publish 1.2.3
echo disk > qcow
echo damaged >> iso
reject publish 1.2.3
echo install > iso
cosign generate-key-pair --output-key-prefix=wrong
cp wrong.pub signing/os.pub
reject publish 1.2.3
reject sign
echo "Signing and all refusal checks passed"
