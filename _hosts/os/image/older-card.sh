#!/bin/bash
# Make the part of the system that only a PC with an older NVIDIA card has: older-card.sh <out dir>
#
# OLDER_NVIDIA           what programs use of its driver (../nix/nvidia.nix)
# OLDER_NVIDIA_CARDS     the cards it is for
# OLDER_NVIDIA_VERSION   its release
# OLDER_NVIDIA_MODULES   what the PC makes the kernel modules from (../kernel/build-nvidia-580.sh)
#
# Leaves two things in <out dir>:
#
#   nvidia-580.img   a file system with everything above and its hash tree. It is published beside the system, and a PC with
#                    such a card fetches it (../base/older_card.blood)
#   nvidia-580/      what every system has of it, to know which cards, which file, and that nobody changed it. It goes into
#                    the verified root, so the system's own signature covers the part as well
#
# The kernel takes modules from a verified file system alone, the root or one the root names. So they get a file system of
# their own, made on the PC, and its root hash is known here because every byte of it is: what the PC links is the same every
# time. Here the same file system is made, and all the PC makes itself is taken out of it again. That is `modules.img`, and
# `places` says what goes where.
set -euo pipefail
out=$1
work=$out/older-card
rm -rf "$work" "$out/nvidia-580" "$out/nvidia-580.img"; mkdir -p "$work/modules" "$out/nvidia-580"

# A file system with its hash tree behind it, in one file, as the root's (assemble.sh): prints its root hash.
with_tree() {
  local size blocks
  size=$(stat -c %s "$1"); blocks=$(( (size + 4095) / 4096 ))
  truncate -s $((blocks * 4096)) "$1"
  veritysetup format --no-superblock --salt=- --data-block-size=4096 --hash-block-size=4096 --data-blocks=$blocks \
    --hash-offset=$((blocks * 4096)) "$1" "$1" | sed -n 's/^Root hash:[[:space:]]*//p'
}

cp "$OLDER_NVIDIA_MODULES"/made/*.ko "$OLDER_NVIDIA_MODULES"/nvidia-drm.ko "$OLDER_NVIDIA_MODULES"/nvidia-uvm.ko "$OLDER_NVIDIA_MODULES"/needs "$work/modules/"
# Not compressed, and each file in one piece, so that a PC can put its own there.
mkfs.erofs --quiet -b4096 -Enoinline_data -T0 --all-root -U 00000000-0000-0000-0000-000000000580 "$work/modules.img" "$work/modules"
modules_hash=$(with_tree "$work/modules.img")
[ ${#modules_hash} -eq 64 ]
cp -a "$OLDER_NVIDIA" "$work/part"; chmod -R u+w "$work/part"
mkdir "$work/part/link"
cp -a "$OLDER_NVIDIA_MODULES"/. "$work/part/link/"
rm -rf "$work"/part/link/{made,needs,nvidia-drm.ko,nvidia-uvm.ko}
python3 -I - "$work/modules.img" "$work/modules" "$work/part/link" <<'P'
import mmap, pathlib, sys
image, modules, link = map(pathlib.Path, sys.argv[1:])
with image.open("r+b") as f, mmap.mmap(f.fileno(), 0) as all:
    places = []
    for name in ("nvidia", "nvidia-modeset"):
        made = (modules / f"{name}.ko").read_bytes()
        at = all.find(made)
        assert at >= 0 and at % 4096 == 0, f"{name}.ko is not in one piece"
        all[at : at + len(made)] = bytes(len(made))
        places.append(f"{name} {at} {len(made)}\n")
(link / "places").write_text("".join(places))
P
mv "$work/modules.img" "$work/part/link/modules.img"
mkfs.erofs --quiet -zzstd,level=${OS_ZSTD_LEVEL:-12} -C65536 -Efragments,ztailpacking -T0 --all-root \
  -U 00000000-0000-0000-0000-000000000581 "$out/nvidia-580.img" "$work/part"
hash=$(with_tree "$out/nvidia-580.img")
[ ${#hash} -eq 64 ]

install -m 0644 "$OLDER_NVIDIA_CARDS" "$out/nvidia-580/cards"
# The form the kernel reads (LoadPin): which file systems it takes modules from beside the root.
printf '# LOADPIN_TRUSTED_VERITY_ROOT_DIGESTS\n%s\n' "$modules_hash" > "$out/nvidia-580/modules"
printf '{"version":"%s","bytes":%s,"rootHash":"%s","modulesBytes":%s,"modulesHash":"%s"}\n' "$OLDER_NVIDIA_VERSION" \
  "$(stat -c %s "$out/nvidia-580.img")" "$hash" "$(stat -c %s "$work/part/link/modules.img")" "$modules_hash" > "$out/nvidia-580/part.json"
rm -rf "$work"
echo "older NVIDIA cards $(($(stat -c %s "$out/nvidia-580.img") / 1048576)) MiB, hash $hash"
