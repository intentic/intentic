#!/usr/bin/env bash
# The Run view's `os` target (.intentic/run.json): view.sh's VM as a run on a computer, so Run boots it, the run's log is
# its serial console, and Stop shuts it down cleanly. Arguments go to `view.sh up` (--image, --size, --fresh, ...).
#
# The VM's disk and overlay stay in OS_VIEW_OUT (default ~/.local/state/intentic-os-view), outside the run's own folder,
# which each new build replaces: a fresh folder would make the disk again (minutes) and lose what was done in the VM.
# A shell on the computer drives the same VM with `bash view.sh shot|type|key|click|ssh --out "$OS_VIEW_OUT"`.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
OUT="${OS_VIEW_OUT:-${XDG_STATE_HOME:-$HOME/.local/state}/intentic-os-view}"
mkdir -p "$OUT"

view() { bash "$HERE/view.sh" "$@" --out "$OUT"; }

# A Stop is a SIGTERM (forced once the target's stopGraceSeconds pass): power the VM off, so its overlay is consistent.
stopping=0
shut_down() {
    [ "$stopping" = 1 ] && return
    stopping=1
    # On a line of its own: the serial console usually ends on a prompt with no newline.
    printf '\nview-run: stopping the VM\n'
    view down
    exit 0
}
trap shut_down TERM INT HUP

view up "$@" || exit 1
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
        printf "view-run: use the VM as this computer's screen in the editor (Devices); a root shell in it: bash %s ssh --out %s\n" "$HERE/view.sh" "$OUT"
    fi
    sleep 5 &
    wait $! 2>/dev/null
done
kill %1 2>/dev/null
[ "$stopping" = 1 ] || { echo "view-run: the VM stopped by itself (powered off inside, or its container ended)"; exit 1; }
