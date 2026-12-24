#!/usr/bin/env bash
# Build the sandbox image's netd (_sandbox/netd) into one file (build-blood.sh).
#   bash _tools/scripts/image/build-netd.sh [out-dir]   (default .image-out/netd)
set -euo pipefail
exec bash "$(dirname "$0")/build-blood.sh" netd.main intentic-netd "${1:-.image-out/netd}"
