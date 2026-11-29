#!/usr/bin/env bash
# Bound the self-hosted fleet's shared image store: remove per-build tags of our own images once they are old.
#
# The nightly `docker image prune --filter until=12h` steps evict DANGLING images only. Every tag a job pulls
# (ghcr.io/intentic/sandbox:sha-…-amd64, :1.4xx.0-amd64, :core-…, :tools-dry-…, api/web :sha-… and :turbo-…)
# stays tagged, so nothing ever removed it: on 2026-11-28 radarsu-server held 30 sandbox tags of 2.5–5.8 GB each
# and 27 GB of build cache, the disk reached 0 bytes free, and release's linux-build ("not enough free space in
# /var/cache/apt/archives") and nightly's update-survival ("FAIL Disk space") both died of it.
#
# Removes only tags that name ONE build (sha-, turbo-, core-, tools-dry-, a version), never the moving tags
# (stable, latest, main) that jobs resolve against, and only images older than PRUNE_MAX_AGE_HOURS (default 72).
# `docker rmi` without -f refuses an image a container still uses, so a concurrent job keeps what it is running;
# one that needs a removed tag again pulls it. Then the default builder's cache, past the same age.
# PRUNE_DRY_RUN=1 lists what would go and removes nothing.
set -uo pipefail

max_age_hours="${PRUNE_MAX_AGE_HOURS:-72}"
dry_run="${PRUNE_DRY_RUN:-0}"
cutoff=$(( $(date +%s) - max_age_hours * 3600 ))
per_build='^ghcr\.io/intentic/(sandbox|api|web):(sha-[0-9a-f]+|turbo-[0-9a-f]+|core-.+|tools-dry-.+|[0-9]+\.[0-9]+\.[0-9]+.*)$'

echo "==> before"
docker system df || true

removed=0
while read -r ref; do
  [[ "$ref" =~ $per_build ]] || continue
  created=$(docker image inspect --format '{{.Created}}' "$ref" 2>/dev/null) || continue
  created_s=$(date -d "$created" +%s 2>/dev/null) || continue
  (( created_s < cutoff )) || continue
  if [ "$dry_run" = 1 ]; then
    echo "    would remove $ref ($created)"
    removed=$((removed + 1))
  elif docker rmi "$ref" >/dev/null 2>&1; then
    echo "    removed $ref ($created)"
    removed=$((removed + 1))
  fi
done < <(docker image ls --format '{{.Repository}}:{{.Tag}}' 'ghcr.io/intentic/*')
echo "==> $([ "$dry_run" = 1 ] && echo would remove || echo removed) $removed per-build tag(s) older than ${max_age_hours}h"

[ "$dry_run" = 1 ] && exit 0
docker builder prune -f --filter "until=${max_age_hours}h" >/dev/null 2>&1 || true

echo "==> after"
docker system df || true
exit 0
