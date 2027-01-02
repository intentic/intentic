#!/bin/bash
# The images system.py wants, out of parts already built: make-images.sh <out dir> ["one two bad dead oldest desktop desktop-two now"]. Takes
# what ../image/assemble.sh takes, and for `oldest` what oldest.sh made, in $OLDEST. One after the other: they link their kernels in the same folder.
# Their releases are signed with keys made here, which only these images accept.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$1"; out=$(cd "$1" && pwd)
if [ "${OS_ARCH:-amd64}" = arm64 ]; then export OS_EXTRA_CMDLINE=${OS_EXTRA_CMDLINE-console=ttyAMA0 loglevel=6}; fi
export OS_HARNESS=1 OS_ZSTD_LEVEL=${OS_ZSTD_LEVEL:-1} OS_EXTRA_CMDLINE=${OS_EXTRA_CMDLINE-console=hvc0 loglevel=6}
[ -f "$out/key.pem" ] || openssl req -x509 -newkey rsa:4096 -nodes -sha256 -days 30 -subj "/CN=test release" -keyout "$out/key.pem" -out "$out/cert.pem" 2> /dev/null
openssl x509 -in "$out/cert.pem" -outform DER -out "$out/cert.der"
export OS_RELEASE_CERT=$out/cert.der
# The hsig-root/1 key is two, and so are its signatures: Ed25519's bytes, then SLH-DSA's (_shared/pq-suite).
for kind in ed25519 slh-dsa-sha2-256s; do [ -f "$out/key-$kind.pem" ] || openssl genpkey -algorithm $kind -out "$out/key-$kind.pem"; done
public() { openssl pkey -in "$out/key-$1.pem" -pubout -outform DER | tail -c "$2"; }
{ public ed25519 32; public slh-dsa-sha2-256s 64; } > "$out/release.slh.pub"
export OS_RELEASE_SLH_KEY=$out/release.slh.pub
sign() { # folder
  openssl dgst -sha256 -sign "$out/key.pem" -out "$1/release.sig" "$1/release.json"
  { echo "intentic-sig/1 intentic-os-release"; cat "$1/release.json"; } > "$1/signed"
  for kind in ed25519 slh-dsa-sha2-256s; do openssl pkeyutl -sign -rawin -inkey "$out/key-$kind.pem" -in "$1/signed"; done > "$1/release.slh.sig"
  rm "$1/signed"
}
# The kernels are signed for Secure Boot too, with a key of 2048 bits because no other is sure to be read, and there is a
# firmware's memory as a PC comes with it: Secure Boot on, and trust in what Microsoft signs and in nothing else.
[ -f "$out/boot.pem" ] || openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 30 -subj "/CN=test start" -addext basicConstraints=critical,CA:FALSE \
  -addext extendedKeyUsage=codeSigning -keyout "$out/boot.pem" -out "$out/boot.crt" 2> /dev/null
export OS_SIGN_KEY=$out/boot.pem OS_SIGN_CERT=$out/boot.crt
mkdir -p "$out/tools"
"$VIRT_FW_VARS" --input "$OVMF/OVMF_VARS.fd" --output "$out/tools/locked.fd" --secure-boot --enroll-generate "a PC's maker" \
  --microsoft-db all --microsoft-kek all > /dev/null 2>&1
cp -f "$WPA_CLI" "$out/tools/wpa_cli"
cp -f "$STUCK_ROUTER" "$out/tools/router"
cp -f "$TEST_PAD" "$out/tools/pad"
cp -f "$TEST_CARD" "$out/tools/card"
cp -f "$TEST_CALL" "$out/tools/call"
# The address a virtual machine reaches system.py's server by.
export OS_REPOSITORY=http://10.0.2.2:18780
# What these images know as Synaptics' program for USB docks is a stand-in of the tests' (dock.c), and is fetched from there too.
cp -f "$TEST_DOCK" "$out/tools/displaylink.deb"
printf '{"version":"1.0.0","url":"%s","bytes":%s,"sha256":"%s","licence":"test","terms":"%s"}' "$OS_REPOSITORY/tools/displaylink.deb" \
  "$(stat -c %s "$TEST_DOCK")" "$(sha256sum "$TEST_DOCK" | cut -d' ' -f1)" "$OS_REPOSITORY/terms" > "$out/tools/displaylink.json"
export DISPLAYLINK_PART=$out/tools/displaylink.json
# The one channel laid out there, whichever a release is being made for (.github/workflows/os-release.yml sets OS_CHANNEL).
export OS_CHANNEL=stable
make() { # name version parts
  OS_VERSION=$2 PARTS=$3 "$here/../image/assemble.sh" "$out/$1"
  sign "$out/$1"
}
# Of another kernel in its folder, and signed for that.
sum_again() { # name
  sum=$(sha256sum "$out/$1/kernel.efi" | cut -d' ' -f1)
  sed -i "s/\"kernelSha256\":\"[0-9a-f]*\"/\"kernelSha256\":\"$sum\"/" "$out/$1/release.json"
  sign "$out/$1"
}
# A channel as machines ask for it.
channel() { # name image
  mkdir -p "$out/feed"
  "$here/../image/feed.sh" "$out/$2" "$out/feed" "$1"
}
# Their versions are of a year far off: one from before OLDEST_UPDATED_FROM (../base/release.blood) is refused the next.
want=" ${2:-one two bad dead} "
# An older NVIDIA card's driver takes a minute to pack, so only these know of it: `one`, `two` and `now`. The one of `two` is
# another, by a file.
older=${OLDER_NVIDIA_MODULES:-}
unset OLDER_NVIDIA_MODULES
with_older() { if [ -n "$older" ]; then OLDER_NVIDIA_MODULES=$older "$@"; else "$@"; fi; }
case $want in *" one "*)
  with_older make one 2099.12.1.0 "$PARTS"
  # Where a machine finds its own system's, after it was installed from a stick.
  if [ -n "$older" ]; then mkdir -p "$out/feed/2099.12.1.0"; ln -f "$out/one/nvidia-580.img" "$out/feed/2099.12.1.0/"; fi ;;
esac
case $want in *" two "*)
  if [ -n "$older" ]; then
    rm -rf "$out/older-two"; cp -a "$OLDER_NVIDIA" "$out/older-two"; chmod -R u+w "$out/older-two"
    echo two > "$out/older-two/share/two"
    OLDER_NVIDIA=$out/older-two with_older make two 2099.12.2.0 "$PARTS"; rm -rf "$out/older-two"
  else
    make two 2099.12.2.0 "$PARTS"
  fi
  channel "$OS_CHANNEL" two
  mkdir -p "$out/foreign"
  other=arm64
  if [ "${OS_ARCH:-amd64}" = arm64 ]; then other=amd64; fi
  sed "s/\"arch\":\"[^\"]*\"/\"arch\":\"$other\"/" "$out/two/release.json" > "$out/foreign/release.json"
  sign "$out/foreign"
  # The same release, had its kernel not been signed.
  mkdir -p "$out/unsigned"; ln -f "$out/two/root.img" "$out/unsigned/root.img"
  cp "$out/two/kernel.efi" "$out/two/release.json" "$out/unsigned/"
  sbattach --remove "$out/unsigned/kernel.efi" 2> /dev/null
  sum_again unsigned ;;
esac
case $want in *" oldest "*) BASE=$OLDEST/base IC=$OLDEST/ic make oldest "$(cat "$OLDEST/version")" "$PARTS" ;; esac
# The desktop edition, which wants the desktop's inputs (../build.sh with OS_EDITION=desktop).
case $want in *" desktop "*) OS_EDITION=desktop make desktop 2099.12.1.0 "$PARTS" ;; esac
case $want in *" desktop-two "*) OS_EDITION=desktop make desktop-two 2099.12.2.0 "$PARTS" ;; esac
# What is built right now, newer than any before it: for a PC that is given one after the other (../metal).
case $want in *" now "*) with_older make now "$(date -u +%Y.%-m.%-d.%-H%M)" "$PARTS" ;; esac
case $want in *" bad "*)
  # An engine that cannot start: its program is not one.
  rm -rf "$out/parts-bad"; cp -a "$PARTS" "$out/parts-bad"; chmod -R u+w "$out/parts-bad"
  echo nothing > "$out/parts-bad/usr/bin/dockerd"; chmod 755 "$out/parts-bad/usr/bin/dockerd"
  make bad 2099.12.3.0 "$out/parts-bad"; rm -rf "$out/parts-bad" ;;
esac
case $want in *" dead "*)
  # The root is right and signed for, and the kernel looks for one that is on no disk.
  make dead 2099.12.4.0 "$PARTS"
  make nowhere 2099.12.0.0 "$PARTS"
  cp "$out/nowhere/kernel.efi" "$out/dead/kernel.efi"
  # Its stick's boot partition too (../image/assemble.sh).
  dd if="$out/nowhere/disk.img" of="$out/dead/disk.img" bs=1M skip=1 seek=1 count=64 conv=notrunc status=none
  rm -rf "$out/nowhere"
  sum_again dead ;;
esac
