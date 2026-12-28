#!/usr/bin/env bash
# Whether an image of the desktop edition can go out without a licence for its video and sound: free-codecs.sh <paths>
#
# <paths> is $DESKTOP_PATHS, the list of everything the desktop's programs need. H.264, H.265 and AAC take a licence for
# each copy that goes out, so a release has nothing that makes or reads them: no library of theirs, no full ffmpeg, and a
# browser engine built without them (_editor/browser-engine). Names what it finds and answers 1.
#
# The engine alone reads AAC-LC, the part of AAC that Fedora ships after its lawyers looked, and has the way to Cisco's
# decoder of H.264, which each computer fetches from Cisco and which is no more in the image than in the engine.
#
# The drivers of the graphics chips are not looked at: what they drive is in the chip, and nothing in the image asks for it.
set -euo pipefail
found=0
say() { echo "error: $1" >&2; found=1; }
holds() {
  local library=$1 mark
  [ -f "$library" ] || return 0
  shift
  for mark in "$@"; do
    ! LC_ALL=C grep -aqF -e "$mark" "$library" || say "$name has $mark"
  done
}

while read -r path; do
  name=${path##*/}
  name=${name:33}
  case $name in
    x264-* | x265-* | openh264-* | libde265-* | kvazaar-* | svt-hevc-* | fdk-aac-* | faac-* | faad2-* | vo-aacenc-*) say "$name is in the image" ;;
  esac
  # The recorder's own ffmpeg has the encoders it uses and no other (desktop.nix).
  holds "$path/lib/libavcodec.so" ff_h264_decoder ff_hevc_decoder ff_aac_decoder ff_aac_encoder
  # What HE-AAC adds to AAC-LC, and Cisco's own words in a build of its library that is not Cisco's.
  holds "$path/libffmpeg.so" ff_h264_decoder ff_hevc_decoder ff_sbrdsp_init
  holds "$path/libcef.so" "[OpenH264]"
done < "$1"
[ "$found" = 1 ] || echo "nothing in the image takes a codec licence"
exit "$found"
