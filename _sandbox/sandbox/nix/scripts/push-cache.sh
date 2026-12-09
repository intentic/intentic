#!/usr/bin/env bash
# Builds installables of this flake and pushes their closures to a binary cache, each path signed as it goes up. Used by
# .github/workflows/nix-cache.yml (Cloudflare R2) and for the measured local cache (README, "The Intentic flake").
#
#   push-cache.sh <store-url> <installable>...
#   push-cache.sh 'file:///srv/cache?compression=zstd' path:.#public
#   push-cache.sh 's3://intentic-nix-cache?endpoint=…&region=auto&compression=zstd' path:.#public
#
# The whole closure goes up, the paths cache.nixos.org serves as well: a binary cache refuses a path whose references
# it does not hold. Sandboxes still take those from cache.nixos.org, which they ask first (the Intentic cache is
# configured at a lower priority, bin/environment-nix-intentic.mjs), so the Intentic cache serves only what nixpkgs'
# does not have. A path the cache already holds is not sent again.
#
# The signing key is NIX_CACHE_SIGNING_KEY_FILE (a `nix key generate-secret` file); nothing is pushed without one.
set -euo pipefail
dest="${1:?usage: push-cache.sh <store-url> <installable>...}"
shift
key="${NIX_CACHE_SIGNING_KEY_FILE:?NIX_CACHE_SIGNING_KEY_FILE names the secret key the cache is signed with}"

built=$(nix build --no-link --print-out-paths "$@")
mapfile -t outputs <<<"$built"
case "$dest" in
*\?*) signed="$dest&secret-key=$key" ;;
*) signed="$dest?secret-key=$key" ;;
esac
nix copy --to "$signed" "${outputs[@]}"
echo "push-cache: ${#outputs[@]} outputs and their closures are in ${dest%%\?*}"
