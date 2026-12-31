#!/usr/bin/env bash
# Build the sandbox image's netd (_sandbox/netd), the holder of its running agents (_sandbox/run-holder) and the program that
# carries its files (_sandbox/filesd), one file each (build-blood.sh).
#   bash _tools/scripts/image/build-netd.sh [out-dir]   (default .image-out/netd)
set -euo pipefail
bash "$(dirname "$0")/build-blood.sh" netd.main intentic-netd "${1:-.image-out/netd}"
bash "$(dirname "$0")/build-blood.sh" run_holder.main intentic-run-holder "${1:-.image-out/netd}"
exec bash "$(dirname "$0")/build-blood.sh" filesd.main intentic-filesd "${1:-.image-out/netd}"
