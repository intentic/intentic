#!/bin/bash
# Make a bootable Intentic OS image out of parts that are already built.
#
#   assemble.sh <out dir>
#
# KERNEL_SRC, KERNEL_OUT   the kernel tree and its build (../kernel/build-kernel.sh ran `config` and `modules`)
# BASE                     the `base` program
# PARTS                    a folder laid over the root: Docker, nft, mkfs.xfs, certificates (../nix)
# CONSOLE_FONTS            the console's letters, as ./languages.py takes them (../nix)
# OS_FIRMWARE              the folders with every firmware file there is, a colon between them; those this kernel's drivers
#                          name are taken (left out: none). SOUND_LICENSES has the licences of Intel's for sound,
#                          CAMERA_LICENSES those for a laptop's own camera
# NVIDIA, NVIDIA_MODULES   NVIDIA's driver: what is laid over the root, and its modules for this kernel (../nix/nvidia.nix,
#                          ../kernel/build-nvidia.sh; left out: nouveau drives what it can of every NVIDIA card)
# OLDER_NVIDIA, OLDER_NVIDIA_MODULES, …   the same for the cards before, which is not in the image: it only knows the part
#                          that ./older-card.sh makes of them (left out: nouveau drives those, and nothing is fetched)
# CAMERA_MODULES           with OS_EDITION=desktop, the sandboxes' cameras for this kernel (../kernel/build-camera.sh)
# EVDI_MODULES             with OS_EDITION=desktop, the screens of USB docks for it (../kernel/build-evdi.sh)
# DISPLAYLINK_PART         with OS_EDITION=desktop, which program of Synaptics' those take (../nix/displaylink.nix)
# IC                       the `ic` program (left out: a machine that runs containers and knows nothing of sandboxes)
# OS_ARCH, OS_EDITION, OS_VERSION, OS_CHANNEL, OS_REPOSITORY
# DESKTOP, DESKTOP_PATHS   with OS_EDITION=desktop, its programs and the list of everything they need (../nix/desktop.nix)
# OS_KEYRING               with OS_EDITION=desktop, the program that keeps the owner's passwords (../build.sh)
# OS_SIGN_CERT             the certificate the owner of a PC with Secure Boot confirms once, in either form; the kernels are signed for it
# OS_SIGN_KEY              the key it is of; left out, sign.sh signs them later, or nobody does and they start without Secure Boot alone
# OS_RELEASE_CERT, OS_RELEASE_SLH_KEY  what a newer release has to be signed for: the certificate (DER) of an RSA key and
#                          the 96 bytes of an hsig-root/1 one; left out, none is accepted
# OS_HARNESS=1             put the test harness's root shell in it (../test/vm.py); DROPBEAR, for one reached over a network
# OS_TRACE=1               the kernel was built for tracing (../build.sh)
# OS_EXTRA_CMDLINE         more kernel options, for a development image; the default is a quiet start
#
# Leaves in <out dir>: root.img (file system and its hash tree), kernel.efi (which holds the root hash), release.json,
# nvidia-580.img, which a PC with an older NVIDIA card fetches beside them, stick.efi, the same kernel for a stick,
# shimx64.efi or shimaa64.efi, which starts either on a PC with Secure Boot, and disk.img, a whole disk to write to a stick or start in a
# virtual machine.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
export OS_ARCH=${OS_ARCH:-amd64}
case $OS_ARCH in
  amd64) efi=x64 repository=https://intentic.dev/os/system ;;
  arm64)
    efi=aa64 repository=https://intentic.dev/os/system/arm64
    [ "${OS_EDITION:-server}" = server ] && [ -z "${NVIDIA:-}${OLDER_NVIDIA_MODULES:-}" ] ||
      { echo "arm64 needs server inputs without NVIDIA" >&2; exit 2; }
    ;;
  *) echo "unknown processor: $OS_ARCH" >&2; exit 2 ;;
esac
out=$1
mkdir -p "$out"
out=$(cd "$out" && pwd)
root=$out/root
rm -rf "$root" && mkdir -p "$root"

# ---- the tree
mkdir -p "$root"/{usr/bin,usr/lib/modules,usr/lib/firmware,usr/lib/intentic-os,usr/share,etc,proc,sys,dev,run,tmp,data,var,root,mnt}
ln -s usr/bin "$root/bin"; ln -s usr/bin "$root/sbin"; ln -s usr/lib "$root/lib"; ln -s usr/lib "$root/lib64"
ln -s bin "$root/usr/sbin"; ln -s var/home "$root/home"
cp -a "$PARTS/." "$root/"
chmod -R u+w "$root"
cp -a "$here/root/." "$root/"
# The copy makes the root itself read-only too, as everything in the Nix store is.
if [ -n "${NVIDIA:-}" ]; then cp -a "$NVIDIA/." "$root/"; chmod -R u+w "$root"; fi
rm -rf "$out/nvidia-580" "$out/nvidia-580.img"
if [ -n "${OLDER_NVIDIA_MODULES:-}" ]; then
  "$here/older-card.sh" "$out"
  cp -a "$out/nvidia-580" "$root/usr/lib/os/"
  # What it is laid over (../base/older_card.blood), also where an image has nothing of NVIDIA's.
  mkdir -p "$root"/usr/lib/nvidia "$root"/usr/share/{nvidia,egl/egl_external_platform.d,licenses/nvidia}
fi
if [ "${OS_EDITION:-server}" = desktop ]; then
  mkdir -p "$root/nix/store"
  xargs cp -a -t "$root/nix/store" < "$DESKTOP_PATHS"
  chmod -R u+w "$root/nix/store"
  # What only building against a library needs, its manual, and its messages in other languages: a quarter of it all.
  find "$root/nix/store" -type f \( -name '*.a' -o -name '*.la' -o -name '*.h' -o -name '*.hpp' -o -name '*.gir' -o -name '*.mo' -o -name '*.pc' \) -delete
  rm -rf "$root"/nix/store/*/share/{man,doc,info,gtk-doc,devhelp}
  # The same of the browser's own words, which are 50 MB: those of the languages this system has stay.
  for words in "$root"/nix/store/*-intentic-browser-engine-*/locales/*.pak; do
    language=${words##*/}; language=${language%%[-_.]*}
    [ -e "$here/../locales/$language.json" ] || rm "$words"
  done
  cp -a "$here/desktop/." "$root/"
  ln -s "$DESKTOP" "$root/usr/lib/os/programs"
  # What keeps the owner's passwords, for who starts it (../base/passwords.blood).
  install -m 0755 "${OS_KEYRING:?goes with the desktop edition}" "$root/usr/bin/intentic-keyring"
  # Where `ic os keyboard` reads the layouts.
  mkdir -p "$root/usr/share/X11"; ln -s ../../lib/os/programs/xkb "$root/usr/share/X11/xkb"
fi
if [ -n "${OS_RELEASE_CERT:-}" ]; then
  # Never one without the other: a machine started with this image asks for both of everything that follows it.
  [ "$(stat -c %s "${OS_RELEASE_SLH_KEY:?goes with OS_RELEASE_CERT}")" = 96 ]
  install -m 0644 "$OS_RELEASE_CERT" "$root/usr/lib/os/release.x509"
  install -m 0644 "$OS_RELEASE_SLH_KEY" "$root/usr/lib/os/release.slh.pub"
fi
# What the firmware starts first ($PARTS has it), and what its owner confirms on the way (../base/disk/slots.blood).
start=$root/usr/lib/os/start
if [ -n "${OS_SIGN_CERT:-}" ]; then
  openssl x509 -in "$OS_SIGN_CERT" -outform DER -out "$start/intentic-key.cer"
  chmod 0644 "$start/intentic-key.cer"
fi
cp "$start/shim$efi.efi" "$start/mm$efi.efi" "$out/"
# Catch a stale IC or a set of inputs from the other build before making an unbootable image.
python3 - "$OS_ARCH" "$BASE" "$root/usr/bin/busybox" ${IC:+"$IC"} <<'PYTHON'
import sys
for path in sys.argv[2:]:
    with open(path, "rb") as binary:
        header = binary.read(20)
    if header[:6] != b"\x7fELF\x02\x01" or int.from_bytes(header[18:20], "little") != {"amd64": 62, "arm64": 183}[sys.argv[1]]:
        sys.exit(f"{path} is not a Linux binary for {sys.argv[1]}")
PYTHON
install -m 0755 "$BASE" "$root/usr/bin/os"
python3 "$here/languages.py" "$here/../locales" "$CONSOLE_FONTS" "$root/usr/lib/os"
install -D -m 0644 "$CONSOLE_FONTS/OFL.txt" "$root/usr/share/licenses/terminus/OFL.txt"
ln -s os "$root/usr/bin/modprobe"
ln -s os "$root/usr/bin/init"
[ -z "${IC:-}" ] || install -m 0755 "$IC" "$root/usr/bin/ic"
# A shell and the usual small tools, for the owner's console and the agent that works here.
runner=()
if [ "$OS_ARCH" = arm64 ] && [ "$(uname -m)" = x86_64 ]; then runner=(qemu-aarch64); fi
"${runner[@]}" "$root/usr/bin/busybox" --list | while read -r tool; do
  [ -e "$root/usr/bin/$tool" ] || [ -L "$root/usr/bin/$tool" ] || ln -s busybox "$root/usr/bin/$tool"
done
if [ -n "${OS_HARNESS:-}" ]; then
  install -m 0644 "$here/../test/guest.sh" "$root/usr/lib/os/test.sh"
  install -D -m 0644 "$here/../test/on-a-pc.sh" "$root/usr/lib/os/harness/on-a-pc.sh"
  [ -z "${DROPBEAR:-}" ] || install -m 0755 "$DROPBEAR"/bin/{dropbear,dropbearconvert} "$root/usr/lib/os/harness/"
fi
# What publish-os.sh knows a kernel by that can be traced.
[ -z "${OS_TRACE:-}" ] || touch "$root/usr/lib/os/tracing-kernel"
version=$(ls "$KERNEL_OUT/mods/lib/modules")
cp -a "$KERNEL_OUT/mods/lib/modules/$version" "$root/usr/lib/modules/"
drivers=$root/usr/lib/modules/$version/kernel/drivers
# A camera that the kernel makes up is for the tests.
[ -n "${OS_HARNESS:-}" ] || rm -rf "$drivers"/media/test-drivers "$drivers"/media/common/v4l2-tpg
if [ "${OS_EDITION:-server}" = desktop ]; then
  install -D -m 0644 -t "$drivers/media" "$CAMERA_MODULES"/*.ko
  install -D -m 0644 -t "$drivers/gpu/drm/evdi" "$EVDI_MODULES"/*.ko
  # The program itself goes from Synaptics to each PC that asks for it (../base/displaylink.blood).
  install -m 0644 "$DISPLAYLINK_PART" "$root/usr/lib/os/displaylink.json"
else
  # What a laptop's own camera gives is made into a picture in the session, which only the desktop edition has.
  rm -rf "$drivers"/media/{i2c,pci/intel,test-drivers} "$drivers"/staging/media
fi
depmod -b "$root" "$version"
if [ -n "${NVIDIA:-}" ]; then
  install -D -m 0644 -t "$root/usr/lib/modules/$version/kernel/drivers/nvidia" "$NVIDIA_MODULES"/*.ko
  depmod -b "$root" "$version"
  # They ask for every card of NVIDIA's. The base gives them those they can drive.
  sed -i -E '/ nvidia(_[a-z]+)?$/d' "$root/usr/lib/modules/$version/modules.alias"
  cat "$NVIDIA_MODULES/aliases" >> "$root/usr/lib/modules/$version/modules.alias"
fi
# The base reads modules.dep and modules.alias; the rest is for programs that are not here.
(cd "$root/usr/lib/modules/$version" && rm -rf build source ./*.bin modules.symbols modules.devname modules.builtin.modinfo modules.order)
if [ -n "${OS_FIRMWARE:-}" ]; then
  python3 "$here/firmware.py" "$root/usr/lib/modules/$version" "$OS_FIRMWARE" "$root/usr/lib/firmware" ${NVIDIA:+'nvidia/(tu|ga|ad|gh|gb)[0-9a-z]+/|nvidia/[0-9]'}
  install -D -m 0644 -t "$root/usr/share/licenses/sof" "$SOUND_LICENSES"/*
  [ "${OS_EDITION:-server}" != desktop ] || install -D -m 0644 -t "$root/usr/share/licenses/camera" "$CAMERA_LICENSES"/*
fi
ln -s /run/os/resolv.conf "$root/etc/resolv.conf"
ln -s /run/os/machine-id "$root/etc/machine-id"
ln -s /var/lib/os/localtime "$root/etc/localtime"
ln -s /var/lib/intentic-os/etc "$root/etc/intentic"
release=$(printf '{"name":"Intentic OS","edition":"%s","version":"%s","channel":"%s","repository":"%s","arch":"%s"}' \
  "${OS_EDITION:-server}" "${OS_VERSION:-0.0.0}" "${OS_CHANNEL:-stable}" "${OS_REPOSITORY:-$repository}" "$OS_ARCH")
echo "$release" > "$root/usr/lib/intentic-os/release.json"
printf 'NAME="Intentic OS"\nID=intentic\nPRETTY_NAME="Intentic OS %s"\nVERSION_ID=%s\nHOME_URL="https://intentic.dev"\n' \
  "${OS_VERSION:-0.0.0}" "${OS_VERSION:-0.0.0}" > "$root/etc/os-release"

# ---- the root of a sandbox's own virtual machine: the base, which is its PID 1, and Kata's agent
guest=$root/usr/share/kata/guest
mkdir -p "$guest"/{proc,sys,dev,run,tmp,var,etc,usr/lib}
ln -s usr/bin "$guest/sbin"; ln -s usr/bin "$guest/bin"; ln -s usr/lib "$guest/lib"; ln -s usr/lib "$guest/lib64"
install -m 0755 "$BASE" "$guest/usr/bin/init"
touch "$guest/etc/resolv.conf" "$guest/etc/hostname" "$guest/etc/hosts"
mkfs.erofs --quiet -b4096 -T0 --all-root -U 00000000-0000-0000-0000-000000000001 "$out/guest.erofs" "$guest"
# The runtime starts the first partition of a disk. This one is not compressed: the root it lies in is.
truncate -s $((1048576 + ($(stat -c %s "$out/guest.erofs") + 1048575) / 1048576 * 1048576)) "$out/guest.img"
printf 'label: dos\nlabel-id: 0x1e7e4710\nstart=2048, type=83\n' | sfdisk --quiet "$out/guest.img"
dd if="$out/guest.erofs" of="$out/guest.img" bs=1M seek=1 conv=notrunc status=none
rm -rf "$guest" "$out/guest.erofs"; mv "$out/guest.img" "$root/usr/share/kata/guest.img"

# ---- the file system and its hash tree, in one file
# Every id and time is fixed: the same tree makes the same image, so an update sends only the blocks that changed.
rm -f "$out/root.img"
mkfs.erofs --quiet -zzstd,level=${OS_ZSTD_LEVEL:-12} -C65536 -Efragments,ztailpacking -T0 --all-root \
  -U 00000000-0000-0000-0000-000000000000 "$out/root.img" "$root"
size=$(stat -c %s "$out/root.img")
blocks=$(( (size + 4095) / 4096 ))
truncate -s $((blocks * 4096)) "$out/root.img"
hash=$(veritysetup format --no-superblock --salt=- --data-block-size=4096 --hash-block-size=4096 \
  --data-blocks=$blocks --hash-offset=$((blocks * 4096)) "$out/root.img" "$out/root.img" | sed -n 's/^Root hash:[[:space:]]*//p')
[ ${#hash} -eq 64 ]

# ---- the kernel, which will start this root and no other
kernel() { # file, the id of the partition the root is in
  local table="0 $((blocks * 8)) verity 1 PARTUUID=$2 PARTUUID=$2 4096 4096 $blocks $blocks sha256 $hash -" line
  line="root=/dev/dm-0 rootfstype=erofs ro dm-mod.create=\"root,,0,ro,$table\" dm-mod.waitfor=PARTUUID=$2"
  # A USB stick is looked at when it shows up: the second its driver waits by default is for sticks of twenty years ago.
  OS_CMDLINE="$line panic=5 usb_storage.delay_use=0 printk.devkmsg=on ${OS_EXTRA_CMDLINE-quiet loglevel=3}" \
    "$here/../kernel/build-kernel.sh" "$KERNEL_SRC" "$KERNEL_OUT" image > "$out/kernel.log" 2>&1
  cp "$KERNEL_OUT/kernel.efi" "$1"
}
id() { echo "${hash:$1:8}-${hash:$(($1 + 8)):4}-${hash:$(($1 + 12)):4}-${hash:$(($1 + 16)):4}-${hash:$(($1 + 20)):12}"; }
kernel "$out/kernel.efi" "$(id 0)"
# On a stick the root goes by the other half of its hash, and a kernel of its own looks for that. With one name for both, a
# stick with the version a PC has would start the PC's copy, and could not repair one that is damaged.
stick=$(id 32)
kernel "$out/stick.efi" "$stick"
older=
[ ! -e "$out/nvidia-580/part.json" ] || older=",\"olderCard\":$(cat "$out/nvidia-580/part.json")"
follows=$(sed -n 's/^pub const OLDEST_UPDATED_FROM: str = "\([0-9.]*\)"$/\1/p' "$here/../base/release.blood")
[ -n "$follows" ] || { echo "base/release.blood does not say which version this one can follow" >&2; exit 1; }
printf '{"release":%s,"rootHash":"%s","rootBytes":%s,"kernelSha256":"%s","updatesFrom":"%s"%s}\n' "$release" "$hash" \
  "$(stat -c %s "$out/root.img")" "$(sha256sum "$out/kernel.efi" | cut -d' ' -f1)" "$follows" "$older" > "$out/release.json"
rm -rf "$out/nvidia-580"

# ---- a stick that starts it: a boot partition with its kernel and the one an install puts on the disk, and the root
root_mib=$(( ($(stat -c %s "$out/root.img") + 1048575) / 1048576 ))
rm -f "$out/disk.img" "$out/esp.img"
truncate -s 64M "$out/esp.img"
mkfs.vfat -F 32 -s 1 -n INTENTIC -i 1e7e4710 --invariant "$out/esp.img" > /dev/null
export MTOOLS_SKIP_CHECK=1
mmd -i "$out/esp.img" ::/EFI ::/EFI/BOOT ::/EFI/intentic
# The firmware starts shim, and shim starts the kernel named for GRUB beside it, whatever it is.
mcopy -i "$out/esp.img" "$out/shim$efi.efi" "::/EFI/BOOT/BOOT${efi^^}.EFI"
mcopy -i "$out/esp.img" "$out/mm$efi.efi" "::/EFI/BOOT/mm$efi.efi"
mcopy -i "$out/esp.img" "$out/stick.efi" "::/EFI/BOOT/grub$efi.efi"
mcopy -i "$out/esp.img" "$out/kernel.efi" ::/EFI/intentic/disk.efi
[ -z "${OS_SIGN_CERT:-}" ] || mcopy -i "$out/esp.img" "$out/root/usr/lib/os/start/intentic-key.cer" ::/intentic-key.cer
truncate -s $((1 + 64 + root_mib + 1))M "$out/disk.img"
sgdisk -Z "$out/disk.img" > /dev/null 2>&1 || true
sgdisk -a 2048 -n 1:2048:+64M -t 1:c12a7328-f81f-11d2-ba4b-00a0c93ec93b -c 1:intentic-boot \
  -n 2:0:+${root_mib}M -t 2:8b6f5a1e-4d4b-4f3f-9f0a-1d1f1c0e0a01 -c 2:intentic-root-a -u 2:$stick "$out/disk.img" > /dev/null
dd if="$out/esp.img" of="$out/disk.img" bs=1M seek=1 conv=notrunc status=none
dd if="$out/root.img" of="$out/disk.img" bs=1M seek=65 conv=notrunc status=none
rm -rf "$out/esp.img" "$out/root" "$out/mm$efi.efi"
[ -z "${OS_SIGN_KEY:-}" ] || "$here/sign.sh" "$out" "$OS_SIGN_KEY" "$OS_SIGN_CERT"
echo "root $((blocks * 4096 / 1048576)) MiB, kernel $(($(stat -c %s "$out/kernel.efi") / 1048576)) MiB, hash $hash"
