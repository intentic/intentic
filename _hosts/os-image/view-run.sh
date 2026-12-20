#!/usr/bin/env bash
# The Run view's `os` and `os-stable` targets (.intentic/run.json): view.sh's VM as a run on a computer, so Run boots
# it, the run's log is its serial console, and Stop shuts it down cleanly. Arguments go to `view.sh up` (--image,
# --size, --fresh, ...).
#
# FROM THE CHECKOUT (`os`): the target's build made the desktop app's .rpm and `ic` in the sandbox from the checkout,
# and the run carried them here beside the image's own files (the Containerfiles, base, rootfs, signing, build.sh, disk.sh). This
# builds both editions from them with build.sh on this computer's engine, under local tags no registry holds, and boots
# that: the session, the app and `ic` are the checkout's. The editor the app opens is the checkout's too: its build,
# carried as `web`, is served to the VM as https://app.intentic.dev (view.sh --web, view-web.py), the one origin the
# platform's API admits, while every call still goes to the real api.intentic.dev. Without those files (`os-stable`) it
# boots view.sh's default, the published :stable as the registry has it now, on the released editor, taking out any pin
# an `os` run left in a VM it keeps.
#
# EACH RUN IS A CLEAN VM (view.sh --fresh): no pairing, login, sandbox or browser tab of an earlier run, and on this
# run's image from its first frame. Until 2026-12-20 a run kept the VM's overlay, and a changed build was pulled in while
# the old one was already on the screen: the owner saw an older build, with an earlier run's tabs. Now a changed build is
# taken first into the clean layer the overlay sits on, by a VM with no screen (view.sh says how), and the screen
# appears once that is done. OS_VIEW_KEEP=1 in the run's environment keeps the VM's overlay instead, a pairing and a
# login included, updated in place on the screen as before. The disk and the clean layer stay in OS_VIEW_OUT (default
# ~/.local/state/intentic-os-view), outside the run's own folder, which each new build replaces: a fresh folder would
# make the disk again (10 to 15 minutes). A shell on the computer drives the same VM with
# `bash view.sh shot|type|key|click|ssh --out "$OS_VIEW_OUT"`.
# OS_VIEW_NAME names the runner container (view.sh's --name, default intentic-os-view): with an OS_VIEW_OUT of its own,
# a second VM beside the first.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
OUT="${OS_VIEW_OUT:-${XDG_STATE_HOME:-$HOME/.local/state}/intentic-os-view}"
mkdir -p "$OUT"

NAME="${OS_VIEW_NAME:-intentic-os-view}"

view() { bash "$HERE/view.sh" "$@" --out "$OUT" --name "$NAME"; }

# Local tags, never pushed: `checkout` as the channel too, so the image's release.json names no channel a machine follows.
CHECKOUT_SERVER=localhost/intentic-os-view/os:checkout
CHECKOUT_DESKTOP=localhost/intentic-os-view/os-desktop:checkout
if [ -f "$HERE/app.rpm" ] && [ -f "$HERE/ic" ] && [ -f "$HERE/Containerfile.desktop" ]; then
    ENGINE="${OS_ENGINE:-$(command -v docker >/dev/null 2>&1 && echo docker || echo podman)}"
    read -r -a ENGINE_CMD <<< "$ENGINE"
    # The images this replaces, removed once nothing tags them, so a run a day does not leave gigabytes behind.
    old=()
    for tag in "$CHECKOUT_SERVER" "$CHECKOUT_DESKTOP"; do
        id="$("${ENGINE_CMD[@]}" image inspect -f '{{.Id}}' "$tag" 2>/dev/null)" && old+=("$id")
    done
    echo "view-run: building Intentic OS from the checkout (its app .rpm and ic were built in the sandbox)"
    bash "$HERE/build.sh" --edition server --channel checkout --ic "$HERE/ic" --tag "$CHECKOUT_SERVER" || exit 1
    bash "$HERE/build.sh" --edition desktop --channel checkout --base "$CHECKOUT_SERVER" --app-rpm "$HERE/app.rpm" \
        --tag "$CHECKOUT_DESKTOP" || exit 1
    # Only an image the build left untagged: an unchanged build kept its id, and that one is the image to boot.
    for id in "${old[@]}"; do
        if [ "$("${ENGINE_CMD[@]}" image inspect -f '{{len .RepoTags}}' "$id" 2>/dev/null)" = 0 ]; then
            "${ENGINE_CMD[@]}" image rm "$id" >/dev/null 2>&1 || true
        fi
    done
    set -- --image "$CHECKOUT_DESKTOP" "$@"
else
    # "As released" is the newest :stable, not whichever one this computer pulled first (view.sh boots its copy when
    # the registry cannot be reached).
    set -- --pull "$@"
fi
[ "${OS_VIEW_KEEP:-0}" = 1 ] || set -- --fresh "$@"
# The checkout's editor (`_editor/web/dist`), carried as `web`: served to the VM as app.intentic.dev, so the app opens it
# rather than the released one (view.sh --web, pin-web).
[ -s "$HERE/web/index.html" ] && set -- --web "$HERE/web" "$@"

# A Stop is a SIGTERM (forced once the target's stopGraceSeconds pass): power the VM off, so its overlay is consistent.
# An up still at work (making the disk, updating in place) is stopped first, with everything it started, and down
# removes the containers it left (the disk builder, the registry), which killing their CLI does not; a runner it
# started meanwhile goes after it. The up runs as a job in a process group of its own (set -m), since a trap waits for
# a foreground command to end, which making a disk does after 15 minutes.
stopping=0
up=""
shut_down() {
    [ "$stopping" = 1 ] && return
    stopping=1
    # On a line of its own: the serial console usually ends on a prompt with no newline.
    printf '\nview-run: stopping the VM\n'
    [ -n "$up" ] && kill -TERM -- "-$up" 2>/dev/null
    view down
    if [ -n "$up" ]; then
        wait "$up" 2>/dev/null
        view down >/dev/null
    fi
    exit 0
}
trap shut_down TERM INT HUP

# Not through view(): $! would then be a subshell running it, not view.sh.
set -m
bash "$HERE/view.sh" up "$@" --out "$OUT" --name "$NAME" </dev/null &
up=$!
set +m
wait "$up" || exit 1
up=""
if [ -s "$HERE/web/index.html" ]; then
    echo "view-run: pointing the VM's app.intentic.dev at the checkout's editor once it answers SSH"
    view pin-web || echo "view-run: the VM's app opens the released editor (app.intentic.dev) instead"
else
    # The disk is shared with `os` runs, and a pin one of them left in the guest's /etc would send the app to an editor
    # this run does not serve (nothing answers at 10.0.2.2): the released one is this run's.
    view unpin-web || echo "view-run: could not check the VM's app.intentic.dev; if its app shows no page, run: bash $HERE/view.sh unpin-web --out $OUT --name $NAME"
fi
echo "view-run: its screen is this computer's screen in the editor (Devices); this log follows its serial console"
tail -n +1 -F "$OUT/serial.log" 2>/dev/null &
# Polled with an interruptible sleep, so a Stop's trap runs at once rather than after the sleep.
noted=0
while view display >/dev/null 2>&1; do
    # The boot ends on the serial getty's login prompt, which nobody can answer (the image has no passwords, and this
    # log takes no input), and the line above has long scrolled away by then: say where the VM is used, once.
    if [ "$noted" = 0 ] && grep -aq 'login: ' "$OUT/serial.log" 2>/dev/null; then
        noted=1
        printf '\nview-run: that login prompt is the serial console, which takes no login (no passwords in the image, and this log takes no typing).\n'
        printf "view-run: use the VM as this computer's screen in the editor (Devices); a root shell in it: bash %s ssh --out %s --name %s\n" "$HERE/view.sh" "$OUT" "$NAME"
    fi
    sleep 5 &
    wait $! 2>/dev/null
done
kill %1 2>/dev/null
[ "$stopping" = 1 ] || { echo "view-run: the VM stopped by itself (powered off inside, or its container ended)"; exit 1; }
