#!/usr/bin/env bash
# Give a depth-1 checkout the history a job compares against: every commit between <base> and HEAD, and little more.
#
#   bash _tools/scripts/ci/fetch-base.sh [<base-sha> | --merged-into]
#
# `--merged-into` is a pull request's base. Its checkout is GitHub's merge of the branch into main as main is now, so
# what the pull request changes is that commit against its first parent. The event's `base.sha` is where the branch was
# cut: measured from there, a pull request answers for everything main took since, and #80 failed on a wire-contract
# change of main's (run 51228605262). origin/main is moved to that parent too, because a check that compares with main
# (contract-shrink.mjs) otherwise reads whichever main an earlier job left on the runner.
#
# WHY NOT fetch-depth: 0. The runners' workspaces are shared, every depth-1 job leaves them shallow, and the janitor's
# `git gc --prune=now` then drops the older history from the disk. The next depth-0 checkout downloads all of it again:
# about 600 MB, which on a slow line (181 KB/s measured on omen, 2026-12-22) outlasts the job, and a cancelled fetch keeps
# nothing, so each run started over (`migrations`, runs 50932309463 and 50940252332). The last 50 commits are 3 MB.
#
# No base (a first push, a dispatch) or one origin no longer has (a force push): main is fetched instead, as
# origin/main, and HEAD's own parents with it, which is what the callers fall back to. The whole history is fetched only
# when 500 commits do not reach the base.
set -euo pipefail

base="${1:-}"
if [[ "$base" =~ ^0*$ ]]; then base=""; fi
head="$(git rev-parse HEAD)"
merged=""
if [ "$base" = --merged-into ]; then
  # Read from the commit itself: at depth 1 git answers `HEAD^1` with nothing.
  base="$(git cat-file commit "$head" | sed -n '/^parent /{s///p;q}')"
  merged="$base"
fi

# Whether <commit> and HEAD meet, with no commit between them cut off by the shallow boundary.
reaches() {
  git merge-base "$1" "$head" >/dev/null 2>&1 || return 1
  local shallow
  shallow="$(git rev-parse --git-path shallow)"
  [ -s "$shallow" ] || return 0
  [ -z "$(git rev-list "$1..$head" | grep -Fxf "$shallow" || true)" ]
}

point_main() {
  if [ -n "$merged" ]; then git update-ref refs/remotes/origin/main "$merged"; fi
}

if [ -n "$base" ] && reaches "$base"; then
  echo "the history between ${base:0:9} and ${head:0:9} is already here"
  point_main
  exit 0
fi

to="$base"
want="$base"
if [ -z "$base" ] || ! git fetch --no-tags --depth=1 origin "$base"; then
  echo "no base commit to fetch${base:+ (origin did not give $base)}, so main is fetched to compare with"
  to="refs/remotes/origin/main"
  want="+refs/heads/main:$to"
fi

for depth in 50 500; do
  git fetch --no-tags --depth="$depth" origin "$head" "$want"
  if reaches "$to"; then
    echo "fetched $depth commits back, which reaches ${to:0:40}"
    point_main
    exit 0
  fi
done

echo "500 commits do not reach ${to:0:40}, so the whole history is fetched"
if [ "$(git rev-parse --is-shallow-repository)" = true ]; then
  git fetch --no-tags --unshallow origin "$head" "$want"
fi
point_main
