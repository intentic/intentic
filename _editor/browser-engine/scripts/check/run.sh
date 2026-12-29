#!/usr/bin/env bash
# CAN THIS ENGINE CARRY INTENTIC BROWSER? Opens the check's window (host.cc) on an engine and asks it (drive.ts), as an
# ordinary user, with the page sandbox on.
#
#   scripts/check/run.sh <engine folder> [x11|wayland]…     both, side by side, when neither is named
#
# H.264 plays where the computer has Cisco's decoder, and nowhere else. OPENH264_LIBRARY names the file (scripts/openh264.sh
# fetches it), and X11's engine is given it: Wayland's, or both without one, has to say that H.264 does not play.
#
# The engine folder is one of engine.sh, which makes one of any CEF package. Needs g++, make,
# python3, node, and Xvfb or Weston. Exits 1 when an answer is wrong.
set -uo pipefail

check="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
engine="$(cd "${1:?usage: scripts/check/run.sh <engine folder> [x11|wayland]…}" && pwd)"
shift
[[ $# -gt 0 ]] || set -- x11 wayland

build="${ENGINE_CHECK_BUILD:-$(mktemp -d /tmp/engine-check.XXXXXX)}"
make -s -C "$check" -j"$(nproc)" ENGINE="$engine" BUILD="$build" || exit 1
chmod -R a+rX "$build"

# Root would have to switch the page sandbox off, which is one of the things being checked.
ordinary=()
if [[ $EUID -eq 0 ]]; then ordinary=(setpriv --reuid=65534 --regid=65534 --clear-groups); fi

free_port() { python3 -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])'; }

# Waits until the test holds of the file, which the screen started last makes once it can be drawn on. The first start on a
# fresh machine reads everything from its disk and has taken over five seconds. One that never comes says why itself: an
# engine started without it only says that there is no screen.
screen_up() {
  local test="$1" file="$2" log="$3" server=$!
  for _ in $(seq 600); do
    test "$test" "$file" && return
    kill -0 "$server" 2> /dev/null || break
    sleep 0.1
  done
  test "$test" "$file" && return
  if kill -0 "$server" 2> /dev/null; then echo "FAIL  $screen  its screen was not up within a minute"; else echo "FAIL  $screen  its screen ended as it started"; fi
  tail -n 20 "$log"
  exit 1
}

one() (
  screen="$1"
  home="$(mktemp -d /tmp/engine-home.XXXXXX)"
  mkdir "$home/run"
  cp -r "$check/extension" "$home/extension"
  if [[ $EUID -eq 0 ]]; then chown -R 65534:65534 "$home"; fi
  chmod 700 "$home/run"
  # The engine's own processes end a moment after it does, and still write to the profile until then.
  trap 'kill $(jobs -p) 2> /dev/null; wait 2> /dev/null; rm -rf "$home" 2> /dev/null || { sleep 1; rm -rf "$home"; }' EXIT

  site="$(free_port)"
  port="$(free_port)"
  python3 -m http.server "$site" --bind 127.0.0.1 --directory "$check/site" > /dev/null 2>&1 &
  clean=(env -i "PATH=$PATH" "HOME=$home" "XDG_RUNTIME_DIR=$home/run")
  if [[ "$screen" == x11 ]]; then
    Xvfb -displayfd 3 -screen 0 1400x900x24 3> "$home/display" > "$home/run/xvfb.log" 2>&1 &
    screen_up -s "$home/display" "$home/run/xvfb.log"
    clean+=("DISPLAY=:$(cat "$home/display")")
  else
    "${clean[@]}" "${ordinary[@]}" weston --backend=headless --renderer=pixman --socket=check --width=1400 --height=900 > "$home/run/weston.log" 2>&1 &
    screen_up -S "$home/run/check" "$home/run/weston.log"
    clean+=("WAYLAND_DISPLAY=check")
    unset OPENH264_LIBRARY
  fi
  if [[ -n "${OPENH264_LIBRARY:-}" ]]; then clean+=("OPENH264_LIBRARY=$OPENH264_LIBRARY"); fi
  (cd "$build/app" && exec "${clean[@]}" "${ordinary[@]}" ./host --ozone-platform="$screen" --home="$home" --site="http://127.0.0.1:$site" --port="$port" \
    --remote-allow-origins='*' --enable-unsafe-extension-debugging --autoplay-policy=no-user-gesture-required --disable-gpu --disable-dev-shm-usage) > "$home/run/host.log" 2>&1 &
  host=$!
  timeout 150 node "$check/drive.ts" "$screen" "$port" "http://127.0.0.1:$site" "$home/extension" "$host"
  code=$?
  if ((code != 0)); then tail -n 20 "$home/run/host.log"; fi
  exit "$code"
)

runs=()
for screen in "$@"; do
  one "$screen" > "$build/$screen.txt" 2>&1 &
  runs+=("$!")
done
failed=0
for run in "${runs[@]}"; do wait "$run" || failed=1; done
for screen in "$@"; do cat "$build/$screen.txt"; done
exit "$failed"
