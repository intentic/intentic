#!/usr/bin/env bash
# Whether an image of the desktop edition can go out without a licence for its video and sound: free-codecs.sh <paths>
#
# <paths> is $DESKTOP_PATHS, the list of everything the desktop's programs need. H.264, H.265 and AAC take a licence for
# each copy that goes out, so a release has nothing that makes or reads them: no library of theirs, no full ffmpeg, and a
# browser engine built without them (_editor/browser-engine). Names what it finds and answers 1.
#
# The drivers of the graphics chips are not looked at: what they drive is in the chip, and nothing in the image asks for it.
set -euo pipefail
found=0
say() { echo "error: $1" >&2; found=1; }

while read -r path; do
  name=${path##*/}
  name=${name:33}
  case $name in
    x264-* | x265-* | openh264-* | libde265-* | kvazaar-* | svt-hevc-* | fdk-aac-* | faac-* | faad2-* | vo-aacenc-*) say "$name is in the image" ;;
  esac
  for library in "$path"/lib/libavcodec.so "$path"/libffmpeg.so; do
    [ -f "$library" ] || continue
    # The recorder's own ffmpeg has the encoders it uses and no other (desktop.nix).
    for codec in ff_h264_decoder ff_hevc_decoder ff_aac_decoder ff_aac_encoder; do
      ! grep -aqF "$codec" "$library" || say "$name has $codec"
    done
  done
done < "$1"
[ "$found" = 1 ] || echo "nothing in the image takes a codec licence"
exit "$found"
