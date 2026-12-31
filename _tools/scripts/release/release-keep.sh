#!/usr/bin/env bash
# Point a branch at the commit a release is about to be built from, so that its tag can still be made when the build is
# done. The app's (release.yml) is `release/candidate`, the system's (os-release.yml) `release/os-candidate`:
#   bash _tools/scripts/release/release-keep.sh <branch>     prints `kept`, or `refused` when the tag would be refused too
#
# WHY A BRANCH. GitHub refuses GITHUB_TOKEN any push of a commit holding a workflow file that no branch's tip holds in
# that same version ("refusing to allow a GitHub App to create or update workflow"), and that token cannot be given the
# permission. A release builds for half an hour, so a workflow changed on main meanwhile left its tag refused after
# everything was built and signed: v1.499.0, 2026-12-31, by a commit to mobile.yml. Five releases before it went out
# through the same change only because engines/bump happened to hold the older file. GitHub does not document this for a
# push; it is read off those six releases. A tag made through its releases API is documented, and stricter: compared with
# main alone. So the tag has to be pushed with git, and the release made on it (release-cut.sh, publish-os.sh).
#
# The branch is pushed under the same rule, so it can be refused too, when main moved between this run's start and here.
# The caller then builds nothing: main has a newer commit to release from.
#
# One branch for each kind of release, moved by the next: the caller's lock lets one run at a time, and a re-run of a
# failed `publish` finds it where its own run left it. A push made with GITHUB_TOKEN starts no workflow.
set -euo pipefail
BRANCH="${1:?usage: release-keep.sh <branch>}"
. "$(dirname "$0")/../lib/repo-root.sh"
. "$(dirname "$0")/../lib/git-token.sh"
cd "$(repo_root)"

git_token "${GITHUB_TOKEN:-}"

for attempt in 1 2 3; do
    # Main as it is now, so git knows GitHub has this commit already and sends nothing from a clone without its blobs.
    if said="$({ git fetch --quiet origin "+refs/heads/main:refs/remotes/origin/main" && git push --force origin "HEAD:refs/heads/$BRANCH"; } 2>&1)"; then
        echo "release-keep: $BRANCH holds $(git rev-parse --short HEAD)" >&2
        echo kept
        exit 0
    fi
    printf '%s\n' "$said" >&2
    if grep -q 'refusing to allow .* workflow' <<<"$said"; then
        echo refused
        exit 0
    fi
    [ "$attempt" = 3 ] || sleep "${RELEASE_KEEP_RETRY_SECONDS:-10}"
done
echo "error: could not push $BRANCH, which the release's tag depends on" >&2
exit 1
