#!/usr/bin/env bash
# Build the sandbox image's castd (_sandbox/castd) into one tree, /opt/castd: castd and castd-bench (build-blood.sh), and
# the Xvfb whose pointer it scrolls smoothly (castd's xvfb.Dockerfile). The host needs docker and nothing else. The
# image's Dockerfile copies the tree in.
#   bash _tools/scripts/image/build-castd.sh [out-dir]   (default .image-out/castd; the tree lands in <out>/opt/castd)
set -euo pipefail
. "$(dirname "$0")/../lib/repo-root.sh"
. "$(dirname "$0")/../lib/docker-config.sh"
. "$(dirname "$0")/../lib/buildkit-retry.sh"
. "$(dirname "$0")/../lib/registry-retry.sh"
cd "$(repo_root)"

out="${1:-.image-out/castd}"
# What an earlier build left (a library castd no longer needs) would be copied into the image with the rest.
rm -rf "$out/opt/castd"
# prepare-native.sh supplies a verified cache directory for either part independently.
if [ -n "${2:-}" ]; then
    mkdir -p "$out/opt/castd/bin"
    cp "$2/castd" "$2/castd-bench" "$out/opt/castd/bin/"
else
    bash _tools/scripts/image/build-blood.sh castd.main castd "$out/opt/castd/bin"
    bash _tools/scripts/image/build-blood.sh castd.bench.main castd-bench "$out/opt/castd/bin"
fi
if [ -n "${3:-}" ]; then
    cp "$3/Xvfb" "$out/opt/castd/bin/"
else
    docker_config_without_missing_helpers
    buildkit_retry registry_retry docker buildx build --file _sandbox/castd/xvfb.Dockerfile --output "type=local,dest=$out" _sandbox/castd
fi
for bin in castd castd-bench Xvfb; do
    [ -x "$out/opt/castd/bin/$bin" ] || { echo "$out/opt/castd/bin/$bin was not produced" >&2; exit 1; }
done
echo "castd built at $out/opt/castd"
