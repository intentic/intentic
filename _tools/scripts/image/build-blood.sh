#!/usr/bin/env bash
# Build one Blood program for the image it goes into, with docker and nothing else on the machine
# (_tools/blood/build.Dockerfile), and leave it in a folder.
#   bash _tools/scripts/image/build-blood.sh <entry> <name> <out-dir>   (netd.main intentic-netd .image-out/netd)
set -euo pipefail
. "$(dirname "$0")/../lib/repo-root.sh"
. "$(dirname "$0")/../lib/docker-config.sh"
. "$(dirname "$0")/../lib/buildkit-retry.sh"
. "$(dirname "$0")/../lib/registry-retry.sh"
. "$(dirname "$0")/../lib/image-out.sh"
cd "$(repo_root)"

[ $# = 3 ] || { sed -n '4p' "$0" >&2; exit 2; }
entry="$1" name="$2" out="$3"
mark_image_out "$out"
# The `# syntax=` line and the base are pulls, and a credential helper docker cannot run fails both before they reach
# the registry. dev-restart.sh runs these scripts on their own, so the fix is applied here.
docker_config_without_missing_helpers
# Without a working buildx plugin, `docker buildx build` falls through to docker's own parser and fails with "unknown
# flag: --file" (125), which names nothing. Say what is missing instead.
if ! docker buildx version >/dev/null 2>&1; then
    echo "docker buildx is missing or broken (docker buildx version fails), and $name is built with it." >&2
    echo "In a WSL distro the intentic engine serves, ic engine wsl enable <distro> links it again." >&2
    exit 1
fi
# Docker Hub counts those pulls against the machine's address, and a hosted runner shares its address with strangers: a
# refusal for their number is waited out as the pushing builds wait out theirs (run 51726390698 lost its images to one).
buildkit_retry registry_retry docker buildx build --file _tools/blood/build.Dockerfile --build-arg "ENTRY=$entry" --build-arg "NAME=$name" \
    --output "type=local,dest=$out" .
[ -x "$out/$name" ] || { echo "$out/$name was not produced" >&2; exit 1; }
echo "$name built at $out/$name"
