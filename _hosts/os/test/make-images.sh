#!/bin/bash
# The images system.py wants, out of parts already built: make-images.sh <out dir> ["one two bad dead now"]. Takes what
# ../image/assemble.sh takes. One after the other: they link their kernels in the same folder.
# Their releases are signed with a key made here, which only these images accept.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$1"; out=$(cd "$1" && pwd)
export OS_HARNESS=1 OS_ZSTD_LEVEL=${OS_ZSTD_LEVEL:-1} OS_EXTRA_CMDLINE=${OS_EXTRA_CMDLINE-console=hvc0 loglevel=6}
[ -f "$out/key.pem" ] || openssl req -x509 -newkey rsa:4096 -nodes -sha256 -days 30 -subj "/CN=test release" -keyout "$out/key.pem" -out "$out/cert.pem" 2> /dev/null
openssl x509 -in "$out/cert.pem" -outform DER -out "$out/cert.der"
export OS_RELEASE_CERT=$out/cert.der
# The kernels are signed for the firmware too, with a key of 2048 bits because no other is sure to be read, and there is a
# firmware's memory that trusts this key and no other.
[ -f "$out/boot.pem" ] || openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 30 -subj "/CN=test start" -keyout "$out/boot.pem" -out "$out/boot.crt" 2> /dev/null
export OS_SIGN_KEY=$out/boot.pem OS_SIGN_CERT=$out/boot.crt
mkdir -p "$out/tools"
"$VIRT_FW_VARS" --input "$OVMF/OVMF_VARS.fd" --output "$out/tools/locked.fd" --secure-boot --no-microsoft --enroll-cert "$out/boot.crt" \
  --add-db 6f2a7c0e-5d1b-4c55-9d0c-3b1f0c6f2e11 "$out/boot.crt" > /dev/null 2>&1
cp -f "$WPA_CLI" "$out/tools/wpa_cli"
# The address a virtual machine reaches system.py's server by.
export OS_REPOSITORY=http://10.0.2.2:18780
make() { # name version parts
  OS_VERSION=$2 PARTS=$3 "$here/../image/assemble.sh" "$out/$1"
  openssl dgst -sha256 -sign "$out/key.pem" -out "$out/$1/release.sig" "$out/$1/release.json"
}
# A channel as machines ask for it.
channel() { # name image
  mkdir -p "$out/feed"
  "$here/../image/feed.sh" "$out/$2" "$out/feed" "$1"
}
want=" ${2:-one two bad dead} "
case $want in *" one "*) make one 2026.12.1.0 "$PARTS" ;; esac
case $want in *" two "*) make two 2026.12.2.0 "$PARTS"; channel stable two ;; esac
# What is built right now, newer than any before it: for a PC that is given one after the other (../metal).
case $want in *" now "*) make now "$(date -u +%Y.%-m.%-d.%-H%M)" "$PARTS" ;; esac
case $want in *" bad "*)
  # An engine that cannot start: its program is not one.
  rm -rf "$out/parts-bad"; cp -a "$PARTS" "$out/parts-bad"; chmod -R u+w "$out/parts-bad"
  echo nothing > "$out/parts-bad/usr/bin/dockerd"; chmod 755 "$out/parts-bad/usr/bin/dockerd"
  make bad 2026.12.3.0 "$out/parts-bad"; rm -rf "$out/parts-bad" ;;
esac
case $want in *" dead "*)
  # The root is right and signed for, and the kernel looks for one that is on no disk.
  make dead 2026.12.4.0 "$PARTS"
  make nowhere 2026.12.0.0 "$PARTS"
  cp "$out/nowhere/kernel.efi" "$out/dead/kernel.efi"; rm -rf "$out/nowhere"
  sum=$(sha256sum "$out/dead/kernel.efi" | cut -d' ' -f1)
  sed -i "s/\"kernelSha256\":\"[0-9a-f]*\"/\"kernelSha256\":\"$sum\"/" "$out/dead/release.json"
  openssl dgst -sha256 -sign "$out/key.pem" -out "$out/dead/release.sig" "$out/dead/release.json" ;;
esac
