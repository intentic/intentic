#!/usr/bin/env bash
# engined, the daemon Intentic's engine can run in dockerd's place (_hosts/ic/engine/daemon), into _hosts/ic/dist-bin for the
# release to attach.
#
#   build-engined.sh             the latest release's build when that has this version, else built here
#   build-engined.sh --build     built here in any case (a change to the fork, before it is in a release)
#
# One version is compiled once and every release after that hands on the same bytes, so a PC that updates Intentic fetches
# engined again only when engined changed. What a release holds is taken only with proof that release.yml made it on main;
# without that proof it is built again, from the pinned source. Taking it needs `gh` with a token, building it docker.
set -euo pipefail
. "$(dirname "$0")/../lib/repo-root.sh"
cd "$(repo_root)"

REPO="${GITHUB_REPOSITORY:-intentic/intentic}"
OUT="_hosts/ic/dist-bin"
NAME="$(bash _hosts/ic/engine/daemon/build.sh name)"

from_release() {
  local tag
  tag="$(gh release view --repo "$REPO" --json tagName,assets --jq "select(any(.assets[]; .name == \"$NAME\")) | .tagName")" || return 1
  if [ -z "$tag" ]; then
    echo "the latest release of $REPO has no $NAME"
    return 1
  fi
  local got
  got="$(mktemp -d)"
  if gh release download "$tag" --repo "$REPO" --pattern "$NAME" --dir "$got" \
    && gh attestation verify "$got/$NAME" --repo "$REPO" --signer-workflow "$REPO/.github/workflows/release.yml" --source-ref refs/heads/main >/dev/null; then
    mkdir -p "$OUT"
    mv "$got/$NAME" "$OUT/$NAME"
    rm -rf "$got"
    echo "took $NAME from $tag, attested as this repository's own release build"
    return 0
  fi
  rm -rf "$got"
  echo "::warning title=engined is built again::$NAME of $tag could not be fetched with its attestation"
  return 1
}

if [ "${1:-}" != "--build" ] && from_release; then
  exit 0
fi
bash _hosts/ic/engine/daemon/build.sh "$OUT"
