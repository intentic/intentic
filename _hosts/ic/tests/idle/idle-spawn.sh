#!/usr/bin/env bash
# AN IDLE PROCESS STARTS NOTHING. Runs a long-lived command with every exec it or any descendant makes logged (the
# preloaded exec-log.c beside this script), lets its startup settle, then watches it sit idle and fails naming every
# process it started meanwhile. The rule it holds (docs/architecture/os.md, "Nothing polls"): what runs all day on an
# Intentic OS machine, the system bar's `ic os watch` and the desktop shell first, waits on events, so a machine nobody
# touches spawns nothing and wakes nothing. Ported from Omarchy's shell-idle-spawn-test.sh.
#
#   idle-spawn.sh --shim exec-log.so [--window SECONDS] [--allow REGEX]... -- COMMAND [ARGS...]
#
# --window is how long it watches once startup has settled (default 30, long enough to catch any poll at 30 s or
# faster). --allow names a command line (extended regex) an idle process may still run, with the reason in a comment
# where it is passed. Startup has settled once nothing has been started for 3 s, and at least 5 s after the command
# started; a command that never settles fails within 60 s. checks.sh runs it on a booted machine against the real
# `ic os watch` (its `--idle`); tests/os_watch.rs holds the same rule with fake tools in `cargo test`.
set -uo pipefail

SHIM=""
WINDOW=30
ALLOW=()
while [ $# -gt 0 ]; do
    case "$1" in
        --shim) SHIM="$2"; shift 2 ;;
        --window) WINDOW="$2"; shift 2 ;;
        --allow) ALLOW+=("$2"); shift 2 ;;
        --) shift; break ;;
        -h | --help) sed -n '2,15p' "$0"; exit 0 ;;
        *) echo "idle-spawn.sh: unknown argument $1 (see --help)" >&2; exit 2 ;;
    esac
done
[ -n "$SHIM" ] && [ -f "$SHIM" ] && [ $# -gt 0 ] || { echo "idle-spawn.sh: --shim FILE and a command are required" >&2; exit 2; }

WORK="$(mktemp -d)"
LOG="$WORK/exec.log"
: > "$LOG"
PID=""

descendants() {
    local child
    for child in $(cat /proc/"$1"/task/*/children 2>/dev/null); do
        echo "$child"
        descendants "$child"
    done
}

cleanup() {
    if [ -n "$PID" ] && kill -0 "$PID" 2>/dev/null; then
        local tree
        tree="$(descendants "$PID")"
        kill "$PID" $tree 2>/dev/null
        wait "$PID" 2>/dev/null
    fi
    rm -rf "$WORK"
}
trap cleanup EXIT

count() { wc -l < "$LOG"; }

LD_PRELOAD="$SHIM" INTENTIC_EXEC_LOG="$LOG" "$@" > "$WORK/stdout" 2> "$WORK/stderr" &
PID=$!

alive() {
    kill -0 "$PID" 2>/dev/null && return 0
    echo "FAIL: $* exited during the test; its stderr:" >&2
    tail -n 40 "$WORK/stderr" >&2
    exit 1
}

# Startup: whatever it reads once as it comes up. Settled once quiet for 3 s, and no sooner than 5 s in.
start=$SECONDS
quiet_since=$SECONDS
last=$(count)
while [ $((SECONDS - start)) -lt 60 ]; do
    alive "$1"
    sleep 0.5
    now=$(count)
    if [ "$now" != "$last" ]; then
        last=$now
        quiet_since=$SECONDS
    elif [ $((SECONDS - quiet_since)) -ge 3 ] && [ $((SECONDS - start)) -ge 5 ]; then
        break
    fi
done
alive "$1"
[ $((SECONDS - quiet_since)) -ge 3 ] || { echo "FAIL: $1 never went quiet in 60 s; it kept starting:" >&2; tail -n 20 "$LOG" >&2; exit 1; }
[ "$(count)" -gt 0 ] || echo "note: nothing was logged at startup; is $SHIM loading?" >&2

settled=$(count)
sleep "$WINDOW"
alive "$1"

tail -n +"$((settled + 1))" "$LOG" > "$WORK/window.log"
# A fork logs a line with no command, and the program it runs a line of its own under the same pid: one process, named
# by its program. A shell's exec tries each folder on PATH in turn, each try a line: named once.
declare -A execed=() named=()
while read -r pid _ command; do
    [ -n "$command" ] && execed[$pid]=1
done < "$WORK/window.log"
unexpected=()
while read -r pid ppid command; do
    if [ -z "$command" ]; then
        [ -n "${execed[$pid]:-}" ] && continue
        command="(a child of $ppid that ran no program)"
    fi
    [ -n "${named[$pid]:-}" ] && continue
    named[$pid]=1
    allowed=0
    for pattern in "${ALLOW[@]+"${ALLOW[@]}"}"; do
        [[ $command =~ $pattern ]] && allowed=1 && break
    done
    [ "$allowed" = 1 ] || unexpected+=("$command")
done < "$WORK/window.log"

if [ "${#unexpected[@]}" -gt 0 ]; then
    echo "FAIL: $1 started ${#unexpected[@]} process(es) in ${WINDOW}s of idling:"
    printf '%s\n' "${unexpected[@]}" | sort | uniq -c | sort -rn | head -40 | sed 's/^/  /'
    echo "Wait on an event instead (docs/architecture/os.md, \"Nothing polls\"), or pass --allow with the reason."
    exit 1
fi
echo "PASS: $1 started nothing in ${WINDOW}s of idling"
