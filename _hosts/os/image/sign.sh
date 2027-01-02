#!/bin/bash
# Signs an image's kernels for Secure Boot: sign.sh <image dir> <key> <certificate>
#
# The PC's firmware starts shim, and shim starts a kernel only when it is signed with a key the PC's owner confirmed
# (../nix/default.nix). The certificate is the one the image was made with (assemble.sh, OS_SIGN_CERT): a person confirms the
# copy on the stick. It is a step of its own so that the key is nowhere near a machine that builds.
#
# Signs kernel.efi and stick.efi, puts both on disk.img, and writes the new sum of kernel.efi into release.json, so whoever
# signs that does it after this. What the firmware's register 4 will hold stays as it was: a signature is no part of that sum.
# Needs sbsigntool, mtools and OpenSSL. Signed kernels stay as they are, so it can be run again.
set -euo pipefail
folder=$1 key=$2 cert=$3
# Named from where the caller stands, which is left below. The release's own job names the certificate so.
[[ $key == /* ]] || key=$PWD/$key
[[ $cert == /* ]] || cert=$PWD/$cert
cd "$folder"
export MTOOLS_SKIP_CHECK=1
esp=disk.img@@1M
t=$(mktemp -d); trap 'rm -rf "$t"' EXIT
openssl x509 -in "$cert" -out "$t/cert.pem"
mcopy -i "$esp" ::/intentic-key.cer "$t/on-the-stick.cer"
openssl x509 -in "$cert" -outform DER | cmp -s - "$t/on-the-stick.cer" || { echo "$folder was made for another certificate: nobody could confirm the key of these signatures" >&2; exit 1; }
for file in kernel stick; do
  sbverify --cert "$t/cert.pem" $file.efi > /dev/null 2>&1 && continue
  sbsign --key "$key" --cert "$t/cert.pem" --output "$t/$file.efi" $file.efi 2> /dev/null
  # What shim will ask, asked here first.
  sbverify --cert "$t/cert.pem" "$t/$file.efi" > /dev/null
  cp "$t/$file.efi" $file.efi.signed && mv $file.efi.signed $file.efi
done
# Follow the image even when it is signed on a different processor.
case $(sed -n 's/^{"release":{[^}]*"arch":"\([^"]*\)".*/\1/p' release.json) in
  amd64) efi=x64 ;;
  arm64) efi=aa64 ;;
  *) echo "unknown image processor" >&2; exit 1 ;;
esac
mcopy -o -i "$esp" stick.efi "::/EFI/BOOT/grub$efi.efi"
mcopy -o -i "$esp" kernel.efi ::/EFI/intentic/disk.efi
sum=$(sha256sum kernel.efi | cut -d' ' -f1)
sed -i "s/\"kernelSha256\":\"[0-9a-f]*\"/\"kernelSha256\":\"$sum\"/" release.json
grep -qF "\"kernelSha256\":\"$sum\"" release.json
echo "the kernels are signed for Secure Boot: $(openssl x509 -in "$t/cert.pem" -noout -subject -fingerprint -sha256 | paste -sd' ')"
