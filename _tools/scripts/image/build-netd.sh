#!/usr/bin/env bash
# Build the sandbox image's netd (_sandbox/netd) and the holder of its running agents (_sandbox/run-holder), one file each
# (build-blood.sh).
#   bash _tools/scripts/image/build-netd.sh [out-dir]   (default .image-out/netd)
set -euo pipefail
bash "$(dirname "$0")/build-blood.sh" netd.main intentic-netd "${1:-.image-out/netd}"
exec bash "$(dirname "$0")/build-blood.sh" run_holder.main intentic-run-holder "${1:-.image-out/netd}"
