#!/usr/bin/env bash
# The pinned Blood, installed when missing, with the environment this repository builds with, from the workspace's root:
#   _tools/blood/blood.sh test _shared/reactor
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
eval "$("$here/setup.sh")"
cd "$here/../.."
# Docker gives a container 1024 open files on some computers, and a test here holds more connections than that. The
# limit it may go up to is far higher.
ulimit -Sn "$(ulimit -Hn)"
# What it compiled goes to the workspace's .blood, or to the folder BLOOD_STORES names, for CI: a checkout there is emptied
# by the next job.
[ -z "${BLOOD_STORES:-}" ] || export BLOOD_DB="$BLOOD_STORES/main"
exec blood "$@"
