#!/bin/bash
# Fedora test container, as root. Use a regular file and two random keys. No device or TPM access.
set -euo pipefail
umask 077
here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cd "$work"
export PATH="$work:$PATH"
# Substitute just the root discovery and paths. Model an existing TPM token on the second slot.
# shellcheck disable=SC2016 # The script under test expands PWD in its temporary directory.
sed -e 's|^KEY=.*|KEY=initial|' -e 's|^RECOVERY_DIR=.*|RECOVERY_DIR=store|' \
    -e 's|^roots=.*|roots=/dev/mock|' -e 's|^volume=.*|volume=$PWD/volume|' \
    "$here/rootfs/usr/libexec/intentic-os/tpm-enroll" > enroll
cat > cryptsetup <<'SH'
#!/bin/bash
set -eo pipefail
if [ "$1" = luksDump ] && [ -f bound ]; then
    /usr/bin/cryptsetup "$@" | jq '.tokens["99"] = {type:"systemd-tpm2",keyslots:["1"]}'
else
    exec /usr/bin/cryptsetup "$@"
fi
SH
cat > systemd-cryptenroll <<'SH'
#!/bin/bash
if [[ $* == *--wipe-slot=0* && -e interrupt ]]; then exit 19; fi
exec /usr/bin/systemd-cryptenroll "$@"
SH
chmod +x cryptsetup systemd-cryptenroll
head -c 32 /dev/urandom > initial
head -c 32 /dev/urandom > owner
truncate -s 64M volume
options=(--batch-mode --pbkdf pbkdf2 --pbkdf-force-iterations 1000)
cryptsetup luksFormat --type luks2 "${options[@]}" --key-file initial volume
cryptsetup luksAddKey "${options[@]}" --key-file initial volume owner
saved=store/disk-recovery-key.json
reject() {
    if bash enroll > log 2>&1 || [ ! -f initial ]; then echo "Unsafe enrollment" >&2; exit 1; fi
}
reject
test ! -e "$saved"
touch bound interrupt
reject
test "$(stat -c %a "$saved")" = 600
cp "$saved" copy
cp initial stale
rm interrupt
touch store/acknowledged
reject
cmp copy "$saved"
rm store/acknowledged
jq '.keys[0].uuid = "other"' copy > "$saved"
reject
jq '.keys[0].key |= (explode | reverse | implode)' copy > "$saved"
reject
cryptsetup open --test-passphrase --key-slot 0 --key-file initial volume
cp copy "$saved"
bash enroll > log 2>&1
test ! -e initial
cmp copy "$saved"
# A power loss after removing slot zero but before deleting its key file.
cp stale initial
bash enroll >> log 2>&1
test ! -e initial
cmp copy "$saved"
if cryptsetup open --test-passphrase --key-file stale volume 2>/dev/null; then exit 1; fi
cryptsetup open --test-passphrase --key-file owner volume
jq -jr '.keys[0].key' copy | cryptsetup open --test-passphrase --key-file=- volume
test "$(cryptsetup luksDump --dump-json-metadata volume | jq '.keyslots | length')" = 2
if grep -qE '([a-z]{8}-){7}[a-z]{8}' log; then exit 1; fi
rm "$saved"
bash enroll
test ! -e "$saved"
echo "PASS interrupted enrollment, acknowledgement, wrong volume, bad recovery, owner slot and retry"
