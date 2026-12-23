#!/usr/bin/env bash
# Cut the release whose artifacts release.yml built, tested and downloaded into this checkout:
#   bash _tools/scripts/release/release-cut.sh <version>
#
#   1. release-prepare.sh   check and sign what is staged; nothing outside this machine has changed if it fails
#   2. the tag              v<version> on this commit, which everything after it is published under
#   3. publish-github.sh    the Release and its files
#   4. release-images.sh    the image tags, `stable` among them
#   5. ship-stable.sh       the `latest` flag, last: from here every download link and update check serves this version
#
# semantic-release still chooses the version (release-plan.mjs) and no longer runs these steps: it runs them only while
# HEAD is main's newest commit, which is how finished releases were thrown away (release-standing.mjs says how many).
#
# RUNS AGAIN SAFELY. When something after the tag failed (an upload, the registry), "Re-run failed jobs" finds the tag on
# this very commit and carries on: publish-github.sh skips the files already attached, and the rest move pointers to
# where they should be anyway.
set -euo pipefail
VERSION="${1:?usage: release-cut.sh <version>}"
. "$(dirname "$0")/../lib/repo-root.sh"
DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$(repo_root)"
TAG="v$VERSION"

# Read by the workflow: every step after this one publishes under a tag that a stood-down release never made.
released() { if [ -n "${GITHUB_OUTPUT:-}" ]; then echo "released=$1" >> "$GITHUB_OUTPUT"; fi; }

standing="$(node "$DIR/release-standing.mjs" "$VERSION")"
case "$standing" in
    cut | resume) ;;
    "stand-down "*)
        echo "::notice title=No release cut::${standing#stand-down }, so $TAG is not released. Nothing below this step runs."
        released false
        exit 0
        ;;
    *) echo "error: release-standing.mjs answered '$standing'" >&2; exit 1 ;;
esac

bash "$DIR/release-prepare.sh" "$VERSION"
if [ "$standing" = cut ]; then
    git tag "$TAG" HEAD
    git push --quiet origin "refs/tags/$TAG"
    echo "==> tagged $(git rev-parse --short HEAD) as $TAG"
fi
bash "$DIR/publish-github.sh" "$VERSION"
bash "$DIR/release-images.sh" "$VERSION"
bash "$DIR/ship-stable.sh" "$VERSION"
released true

# The community server hears of a release that is out. A failed post is not a failed release.
node "$DIR/post-release-discord.mjs" "$VERSION" || true
