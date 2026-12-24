#!/usr/bin/env bash
# The pinned Blood, installed when missing, with the environment this repository builds with, from the workspace's root:
#   _tools/blood/blood.sh test _shared/reactor
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
eval "$("$here/setup.sh")"
cd "$here/../.."
exec blood "$@"
