#!/usr/bin/env bash
# Hash each Docker context, including paths and modes, without checkout timestamps or runner identities.
# Rebuild weekly for apt and Xorg, whose upstream packages can change under the same recipe.
set -euo pipefail
export LC_ALL=C
week="$(date -u +%G-W%V)"
scripts=_tools/scripts/image

# Both Dockerfiles have an explicit allowlist. Accept only literal includes after the initial '*', then
# exclusions. If that convention changes, the action falls back to building without these caches.
digest() {
    local root="$1" recipe="$2" rule path phase=start
    shift 2
    local inputs=("$recipe" "$recipe.dockerignore" "$scripts/native-cache-keys.sh" "$scripts/prepare-native.sh" "$@")
    local exclude=()
    while IFS= read -r rule || [ -n "$rule" ]; do
        case "$rule" in
            ''|'#'*) continue ;;
            '*') [[ "$phase" == start ]] || return 1; phase=include ;;
            !*)
                path="${rule#!}"
                [[ "$phase" == include && "$path" =~ ^[a-zA-Z0-9_][a-zA-Z0-9_./-]*$ && "$path" != *..* ]] || return 1
                inputs+=("$root$path") ;;
            '**/node_modules'|'**/target'|'**/dist'|'**/dist-bin'|'**/*.rs'|'**/*.ts'|'**/*.md'|'**/Cargo.*')
                [[ "$phase" != start ]] || return 1
                phase=exclude
                exclude+=("--exclude=${rule##*/}") ;;
            *)
                [[ "$phase" != start && "$rule" =~ ^[a-zA-Z0-9_][a-zA-Z0-9_./-]*$ ]] || return 1
                phase=exclude
                exclude+=("--anchored" "--exclude=$root$rule" "--no-anchored") ;;
        esac
    done < "$recipe.dockerignore"
    [[ "$phase" != start ]] || return 1
    tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner -cf - "${exclude[@]}" "${inputs[@]}" | sha256sum | cut -d' ' -f1
}

blood="$(digest '' _tools/blood/build.Dockerfile "$scripts"/build-{blood,netd,castd}.sh)"
xvfb="$(digest _sandbox/castd/ _sandbox/castd/xvfb.Dockerfile "$scripts/build-castd.sh")"
printf 'blood=%s-%s\nxvfb=%s-%s\n' "$week" "$blood" "$week" "$xvfb"
