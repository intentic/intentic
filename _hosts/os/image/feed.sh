#!/bin/bash
# Lay a signed release out as machines fetch it: feed.sh <image dir> <feed dir> <channel>
#
#   <version>/root.img, <version>/kernel.efi, <version>/nvidia-580.img   never change once they are there
#   <channel>.json, <channel>.sig, <channel>.slh.sig   what the channel's newest release is; written last
set -euo pipefail
from=$1 feed=$2 channel=$3
version=$(sed -n 's/^{"release":{[^}]*"version":"\([^"]*\)".*/\1/p' "$from/release.json")
[ -n "$version" ] && [ -s "$from/release.sig" ] && [ -s "$from/release.slh.sig" ]
mkdir -p "$feed/$version"
cp "$from/root.img" "$from/kernel.efi" "$feed/$version/"
# What only a PC with an older NVIDIA card fetches.
[ ! -e "$from/nvidia-580.img" ] || cp "$from/nvidia-580.img" "$feed/$version/"
cp "$from/release.sig" "$feed/$channel.sig"
cp "$from/release.slh.sig" "$feed/$channel.slh.sig"
cp "$from/release.json" "$feed/$channel.json"
