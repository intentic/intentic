#!/usr/bin/env bash
# THE NEWEST ENGINE THAT PASSED ITS CHECK, fetched from where computers fetch it too: the release `browser-engine` of this
# repository, which .github/workflows/browser-engine.yml adds each one to.
#
#   scripts/newest.sh <folder to make>
#
# Beside the folder comes <folder>.json: which engine it is, its address, its size and its hash, by which the desktop app
# fetches the same one. Only one that this repository's own workflow made on main is taken. It is all public, so nobody has
# to be signed in to GitHub; with a GH_TOKEN, GitHub lets one address ask more often.
#
# A folder that has the newest already is left as it is, and one with an older engine gets the newest in its place. With none published yet it makes neither and says so, which is no
# failure: the browser is then drawn by WebKitGTK.
set -euo pipefail

folder="${1:?usage: scripts/newest.sh <folder to make>}"
repository="${GITHUB_REPOSITORY:-intentic/intentic}"
release="https://github.com/$repository/releases/download/browser-engine"

packed="$(mktemp -d)"
trap 'rm -rf "$packed"' EXIT

status="$(curl -sSL --retry 3 -o "$packed/newest.json" -w '%{http_code}' "$release/newest.json")"
case "$status" in
  200) ;;
  404)
    echo "::notice::no engine is published yet, so Intentic Browser is drawn by WebKitGTK here"
    exit 0
    ;;
  *)
    echo "::error::GitHub did not say which engine is the newest: it answered $status" >&2
    exit 1
    ;;
esac
name="$(jq -er .name "$packed/newest.json")"
sha256="$(jq -er .sha256 "$packed/newest.json")"
if [ -d "$folder" ] && cmp -s "$packed/newest.json" "$folder.json"; then
  echo "$name is in $folder already"
  exit 0
fi

if [ -e "$folder" ] && [ ! -f "$folder/archive.json" ]; then
  echo "::error::$folder is there already, and is no engine" >&2
  exit 1
fi

curl -fsSL --retry 3 -o "$packed/$name.tar.zst" "$release/$name.tar.zst"
echo "$sha256  $packed/$name.tar.zst" | sha256sum --check

# `gh` wants a sign-in to look the proof up, and none to check one it is given, only something to call a token.
curl -fsSL --retry 3 ${GH_TOKEN:+-H "Authorization: Bearer $GH_TOKEN"} "https://api.github.com/repos/$repository/attestations/sha256:$sha256" |
  jq -c '.attestations[].bundle' > "$packed/proof.jsonl"
GH_TOKEN="${GH_TOKEN:-none}" gh attestation verify "$packed/$name.tar.zst" --bundle "$packed/proof.jsonl" --repo "$repository" \
  --signer-workflow "$repository/.github/workflows/browser-engine.yml" --source-ref refs/heads/main > /dev/null

rm -rf "$folder" "$folder.json"
mkdir -p "$folder"
zstd -q -d --long=26 -c "$packed/$name.tar.zst" | tar -xf - -C "$folder" --strip-components=1
cp "$packed/newest.json" "$folder.json"
echo "$name in $folder"
