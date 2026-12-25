#!/usr/bin/env bash
# THE NEWEST ENGINE GITHUB BUILT that passed `check` (.github/workflows/browser-engine.yml) and plays H.264, unpacked.
#
#   GH_TOKEN=... scripts/newest.sh <folder to make>
#
# With none to be had it makes no folder and says so, which is no failure: the app then draws its browser with WebKitGTK.
#
# H.264, because a sandbox streams its browser in it and WebKitGTK decodes that with Cisco's OpenH264 today: an engine
# built with `"decoders": "none"` (engine.json) would show no picture there.
set -euo pipefail

folder="${1:?usage: scripts/newest.sh <folder to make>}"
repository="${GITHUB_REPOSITORY:-intentic/intentic}"

# A run of a fork's pull request can carry any name and leave any artifact, and what is unpacked here ends in an image
# people run: only what the main line's own schedule or a person here started counts.
runs="$(gh api "repos/$repository/actions/workflows/browser-engine.yml/runs?branch=main&status=success&per_page=100" --jq '
  .workflow_runs[] | select((.event == "schedule" or .event == "workflow_dispatch") and .head_repository.id == .repository.id) | .id')"
for run in $runs; do
  # Most days found the engine already built, and left nothing.
  name="$(gh api "repos/$repository/actions/runs/$run/artifacts" --jq '
    [.artifacts[] | select((.expired | not) and (.name | test("^browser-engine-.*-h264-linux64$"))) | .name] | first // empty')"
  [[ -n "$name" ]] || continue
  packed="$(mktemp -d)"
  trap 'rm -rf "$packed"' EXIT
  gh run download "$run" --repo "$repository" --name "$name" --dir "$packed"
  (cd "$packed" && sha256sum --check "$name.tar.bz2.sha256")
  mkdir -p "$folder"
  tar -xjf "$packed/$name.tar.bz2" -C "$folder" --strip-components=1
  echo "$name, of run $run, in $folder"
  exit 0
done
echo "::notice::no engine build that plays H.264 and passed its check is kept (engine.json, decoders), so Intentic Browser stays on WebKitGTK here"
