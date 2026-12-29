#!/bin/bash
# Puts key files on an install stick, or into the image one is written from:
#
#   stick.sh <disk.img or /dev/sdX> <key file>...
#
# A key file is what an editor saves: from a computer's card in a sandbox, or from an organisation's page. One with choices
# only, `{"ownSandbox": false}` say, is as welcome. They go beside `EFI`, each under the name the installer looks for
# (../base/stick.blood). Copying them there by hand is as good. Windows
# does not show that partition, which is what this is for. Needs mtools.
set -euo pipefail
[ $# -ge 2 ] || { sed -n '2,/^set/{/^#/p}' "$0" | cut -c3-; exit 2; }
to=$1; shift
export MTOOLS_SKIP_CHECK=1
mdir -i "$to@@1M" ::/EFI > /dev/null || { echo "$to is not an Intentic OS stick" >&2; exit 1; }
for file; do
  case $(tr -d ' \n\r\t' < "$file") in
    *'"platform":"'*'"key":"'* | *'"key":"'*'"platform":"'*) name=intentic-organisation.json ;;
    *'"sandbox":"'*'"key":"'* | *'"key":"'*'"sandbox":"'*) name=intentic-enroll.json ;;
    *'"key":'*) echo "$file has a key, and does not say what for" >&2; exit 1 ;;
    '{'*'"ownSandbox":'*'}' | '{'*'"unattended":'*'}' | '{'*'"wifi":'*'}' | '{'*'"telemetry":'*'}') name=intentic-install.json ;;
    *) echo "$file is not a key file" >&2; exit 1 ;;
  esac
  mcopy -o -i "$to@@1M" "$file" "::/$name"
  echo "$name is on the stick"
done
