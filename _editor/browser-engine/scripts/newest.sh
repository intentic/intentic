#!/usr/bin/env bash
# THE NEWEST ENGINE THAT PASSED ITS CHECK, fetched from where computers fetch it too: the release `browser-engine` of this
# repository, which .github/workflows/browser-engine.yml adds each one to.
#
#   GH_TOKEN=... scripts/newest.sh <folder to make>
#
# Beside the folder comes <folder>.json: which engine it is, its address, its size and its hash, by which the desktop app
# fetches the same one. Only one that this repository's own workflow made on main is taken.
#
# With none published yet it makes neither and says so, which is no failure: the browser is then drawn by WebKitGTK.
set -euo pipefail

folder="${1:?usage: scripts/newest.sh <folder to make>}"
repository="${GITHUB_REPOSITORY:-intentic/intentic}"

packed="$(mktemp -d)"
trap 'rm -rf "$packed"' EXIT

if ! said="$(gh api "repos/$repository/releases/tags/browser-engine" --jq .tag_name 2>&1)"; then
  case "$said" in
    *"HTTP 404"*)
      echo "::notice::no engine is published yet, so Intentic Browser is drawn by WebKitGTK here"
      exit 0
      ;;
    *)
      echo "::error::GitHub did not say which engine is the newest: $said" >&2
      exit 1
      ;;
  esac
fi

gh release download browser-engine --repo "$repository" --pattern newest.json --dir "$packed"
name="$(jq -er .name "$packed/newest.json")"
gh release download browser-engine --repo "$repository" --pattern "$name.tar.zst" --dir "$packed"
echo "$(jq -er .sha256 "$packed/newest.json")  $packed/$name.tar.zst" | sha256sum --check
gh attestation verify "$packed/$name.tar.zst" --repo "$repository" \
  --signer-workflow "$repository/.github/workflows/browser-engine.yml" --source-ref refs/heads/main > /dev/null

mkdir -p "$folder"
zstd -q -d --long=26 -c "$packed/$name.tar.zst" | tar -xf - -C "$folder" --strip-components=1
cp "$packed/newest.json" "$folder.json"
echo "$name in $folder"
