#!/usr/bin/env bash
# Run a desktop build script (build-desktop.sh and its kin, "$@") where its Linux bundle comes out startable on a
# user's machine: on the host when the host's toolchain is its own, inside the release's ci-desktop image when it is
# Nix's (appimage-env.sh, appimage_refuse_nix_toolchain, says why a Nix-linked bundle starts nowhere else). A sandbox
# with `intentic.rust` in its Nix profile is the second case, and the `os` run target (.intentic/run.json) builds its
# .rpm through here so it works in both.
#
# The image is private on GHCR, so it is built here from _tools/ci-base and _tools/ci-desktop (minutes), and again when
# either has changed since: a tool a build script came to need is in the recipe, and not in the image from before it.
# The checkout is mounted at its own path (from wherever the daemon sees it), and so is its git directory when `.git` is a worktree's pointer file:
# stage-desktop-scripts.sh runs `git archive`. Cargo's registry, target directory, Tauri's tool cache and what Blood
# keeps live in named volumes, so the next run rebuilds only what changed and leaves the host's own target/ alone.
#
#   bash _tools/scripts/desktop/in-desktop-image.sh _tools/scripts/desktop/build-desktop.sh 0.0.0 --linux-only
set -euo pipefail

. "$(dirname "$0")/../lib/repo-root.sh"
. "$(dirname "$0")/../lib/appimage-env.sh"
ROOT="$(repo_root)"
SCRIPT="${1:?usage: in-desktop-image.sh <script under the repo> [arguments]}"
shift

if appimage_refuse_nix_toolchain 2>/dev/null; then
    exec bash "$SCRIPT" "$@"
fi
if ! command -v docker >/dev/null 2>&1; then
    echo "error: the toolchain on PATH is Nix's, which links a bundle that starts on no user's machine, and there is no docker here to build in the ci-desktop image instead." >&2
    exit 1
fi
# The CLI ships in the sandbox image whether or not an engine runs: without the Docker capability there is no socket,
# and the first `docker build` below would fail with a bare "cannot connect to the docker API".
if ! docker info >/dev/null 2>&1; then
    echo "error: the toolchain on PATH is Nix's, which links a bundle that starts on no user's machine, and no Docker engine answers here (docker info failed) to build in the ci-desktop image instead. In a sandbox, 'capabilities list' says whether Docker is connected: if not, 'capabilities request docker'; if it is, its engine did not start, and the panel-docker terminal says why." >&2
    exit 1
fi

IMAGE=ghcr.io/intentic/ci-desktop:latest
recipe="$(find "$ROOT/_tools/ci-base" "$ROOT/_tools/ci-desktop" -type f -print0 | sort -z | xargs -0 cat | sha256sum | cut -d' ' -f1)"
built="$(docker image inspect -f '{{.Id}} {{index .Config.Labels "intentic.recipe"}}' "$IMAGE" 2>/dev/null || true)"
if [ "${built#* }" != "$recipe" ]; then
    echo "==> building $IMAGE (minutes): $([ -n "$built" ] && echo "its recipe changed" || echo "there is none yet")"
    docker build -t ghcr.io/intentic/ci-base:latest "$ROOT/_tools/ci-base"
    docker build --label "intentic.recipe=$recipe" -t "$IMAGE" "$ROOT/_tools/ci-desktop"
    # 7 GB that nothing names any more. One a container still runs from stays.
    [ -z "$built" ] || docker image rm "${built%% *}" >/dev/null 2>&1 || true
fi

# WHERE THE DAEMON SEES THIS CHECKOUT. A sandbox's dockerd runs in the container's own mount namespace, where /work is
# the shared workspace; a conversation's checkout is a worktree laid over /work for that conversation only, and the
# daemon finds it under /history/worktrees/<name>. Mounting $ROOT as spelled here built main's tree, not this one.
# Each candidate is proved with a probe file this shell writes, rather than trusted.
probe=".in-desktop-image-probe.$$"
touch "$ROOT/$probe"
trap 'rm -f "$ROOT/$probe"' EXIT
candidates=("$ROOT")
case "$ROOT" in
    /work | /work/*)
        worktree="$(awk '$5 == "/work" { print $4 }' /proc/self/mountinfo | sed -n 's#^.*/\(worktrees/[^/]*\)$#/history/\1#p' | tail -1)"
        if [ -n "$worktree" ]; then
            candidates=("$worktree${ROOT#/work}" "$ROOT")
        fi
        ;;
esac
source_root=""
said=""
for candidate in "${candidates[@]}"; do
    if said="$(docker run --rm -v "$candidate:/probe:ro" "$IMAGE" test -e "/probe/$probe" 2>&1)"; then
        source_root="$candidate"
        break
    fi
done
rm -f "$ROOT/$probe"
# A container that saw no probe says nothing; words mean that none could be started.
if [ -z "$source_root" ] && [ -n "$said" ]; then
    printf 'error: docker started no container to build in:\n%s\n' "$said" >&2
    exit 1
fi
if [ -z "$source_root" ]; then
    echo "error: the docker daemon cannot see this checkout (tried: ${candidates[*]}); it would build some other tree." >&2
    exit 1
fi

mounts=(-v "$source_root:$ROOT")
# In a worktree, each node_modules and dist is an overlay of main's (/mnt/intentic-main here, /work to the daemon) that
# exists in this namespace only, so the daemon would mount an empty directory there. An empty dist is no clean start
# either: the tsbuildinfo beside it says everything is built, so tsc writes nothing. The daemon builds the same overlays
# itself for the run: this worktree's upper layer over main's, both read-only beneath a throwaway upper in a scratch
# volume, because the build writes there (each package's dist, and what its scripts generate) and must touch neither main
# nor the worktree's own layer. `--rm` drops the overlays with the container; the scratch volume goes after it.
scratch=""
if [ "$source_root" != "$ROOT" ]; then
    scratch="intentic-desktop-scratch-$$"
    docker volume create "$scratch" >/dev/null
    trap 'docker volume rm -f "$scratch" >/dev/null 2>&1 || true' EXIT
    scratch_dir="$(docker volume inspect -f '{{.Mountpoint}}' "$scratch")"
    layer=0
    while read -r point lower upper; do
        case "$lower" in /mnt/intentic-main/*) ;; *) continue ;; esac
        layer=$((layer + 1))
        mkdir -p "$scratch_dir/$layer/upper" "$scratch_dir/$layer/work"
        lowers="/work/${lower#/mnt/intentic-main/}"
        if [ -n "$upper" ]; then
            lowers="$upper:$lowers"
        fi
        mounts+=(--mount "type=volume,dst=$point,volume-driver=local,volume-opt=type=overlay,volume-opt=device=overlay,\"volume-opt=o=lowerdir=$lowers,upperdir=$scratch_dir/$layer/upper,workdir=$scratch_dir/$layer/work\"")
    done < <(awk -v root="$ROOT/" '
        index($5, root) == 1 && $5 ~ /\/(node_modules|dist)$/ {
            for (i = 7; $i != "-"; i++) {}
            if ($(i + 1) != "overlay") next
            n = split($(i + 3), opts, ",")
            lower = ""; upper = ""
            for (j = 1; j <= n; j++) {
                if (opts[j] ~ /^lowerdir=/) lower = substr(opts[j], 10)
                if (opts[j] ~ /^upperdir=/) upper = substr(opts[j], 10)
            }
            if (lower != "") print $5, lower, upper
        }' /proc/self/mountinfo)
fi
if [ -f "$ROOT/.git" ]; then
    gitdir="$(git -C "$ROOT" rev-parse --absolute-git-dir)"
    common="$(git -C "$ROOT" rev-parse --path-format=absolute --git-common-dir)"
    mounts+=(-v "$common:$common")
    case "$gitdir" in "$common"/*) ;; *) mounts+=(-v "$gitdir:$gitdir") ;; esac
fi

# EVERY CHECKOUT BUILDS AT THE SAME PATH INTO THE SAME VOLUME, and Cargo tells by a file's date whether what it built still
# holds: a source older than another checkout's build of it counts as built, and that checkout's program came out here
# without a word. So one builds at a time, and what the last other one made of this repository's own crates goes first: the
# note it left names it, and a build that leaves none (a checkout with an older copy of this script, or one that was broken
# off) shows by crates younger than the note. The rest of the volume, some 450 crates of others', is the same for all.
ours="$(git -C "$ROOT" ls-files '*Cargo.toml' | sed "s#^#$ROOT/#" | xargs sed -n 's/^name = "\([a-z0-9-]*\)"$/\1/p' | sort -u | tr '\n' ' ')"
# shellcheck disable=SC2016
of_this_checkout='
    exec 9> /desktop-target/.checkout-lock
    flock -n 9 || { echo "==> waiting for the build of another checkout"; flock 9; }
    note=/desktop-target/.checkout
    made() { for crate in $ours; do ls -d /desktop-target/{,*/}release/{build/"$crate",{build,.fingerprint}/"$crate"-*} 2>/dev/null; done; }
    ours=$1; shift
    if [ "$(cat "$note" 2>/dev/null)" != "$0" ] || [ -n "$(made | xargs -r -I{} find {} -newer "$note" -print -quit)" ]; then
        echo "==> another checkout built here last: this repository'"'"'s own crates are built anew"
        made | xargs -r rm -rf
    fi
    # Nothing else ever empties this volume (33 GB on 2026-12-28), so each build first drops what the last three days of
    # builds did not read: Cargo reads the fingerprint of every unit it finds fresh, and starts a new incremental session
    # for each checkout that builds.
    find /desktop-target -path "*/build/*/*/fingerprint" -type d -prune -print0 | while IFS= read -r -d "" unit; do
        [ -n "$(find "$unit" -type f \( -newermt "3 days ago" -o -newerat "3 days ago" \) -print -quit)" ] || rm -rf "${unit%/fingerprint}"
    done
    find /desktop-target -path "*/incremental/*" -prune -type d -mtime +0 -exec rm -rf {} +
    code=0
    bash "$@" || code=$?
    echo "$0" > "$note"
    exit "$code"
'
script_path="$(realpath "$SCRIPT")"
echo "==> host toolchain is Nix's; running $(realpath --relative-to="$ROOT" "$script_path") in $IMAGE"
docker run --rm "${mounts[@]}" -w "$ROOT" \
    -v intentic-desktop-cargo-registry:/usr/local/cargo/registry \
    -v intentic-desktop-cargo-git:/usr/local/cargo/git \
    -v intentic-desktop-target:/desktop-target \
    -v intentic-desktop-tool-cache:/root/.cache \
    -v intentic-desktop-blood:/root/.blood \
    -e CARGO_TARGET_DIR=/desktop-target \
    -e GIT_CONFIG_COUNT=1 -e GIT_CONFIG_KEY_0=safe.directory -e GIT_CONFIG_VALUE_0='*' \
    -e TURBO_TELEMETRY_DISABLED=1 \
    -e INTENTIC_BROWSER_PROGRAM \
    "$IMAGE" bash -c "$of_this_checkout" "$source_root" "$ours" "$script_path" "$@"
