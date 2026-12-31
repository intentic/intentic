#!/usr/bin/env bash
# Self-check for tmux-run: a fast command must return its COMPLETE output and REAL exit code.
# This is the contract the tail-follow streaming used to break — fast commands (ls/pwd/echo) finished
# before `tail -f` flushed, so the SDK captured empty stdout ("Bash completed with no output").
# Run: bash tmux-run.test.sh   (needs tmux; skips cleanly if absent)
set -u
W="$(dirname "$0")/tmux-run"
command -v tmux >/dev/null || { echo "SKIP: tmux not installed"; exit 0; }
S=selftest
R=selftest-race
# This script inherits a REAL sandbox's environment when it runs inside one, so it pins the two vars that decide
# where its output goes and whether it is filtered. Neither may be left ambient:
#
#   INTENTIC_TERMINAL_LOGS_DIR — both downstream writers key off it: tmux-run's pane logs and, since
#       agent-output-filter is on PATH image-wide, its telemetry row per command ($dir/../filter-stats.jsonl).
#       Left inherited, this script's fixtures — `ls -la /` twenty times, `exit 7`, `echo hi; exit 3` — land in
#       the REAL savings ledger and are then reported to the owner as agent traffic. A test must not be able to
#       write the product's telemetry.
#   INTENTIC_RUN_FILTER — off for the cases below, which assert on RAW capture; the filter block at the bottom
#       turns it on for itself. Left inherited it is whatever the host sandbox's "Clean command output" switch
#       implies (off exports 0), so the filter cases would quietly assert nothing.
#   INTENTIC_TURN_OWNER — the owner-stamp case asserts what an UNSTAMPED run does, and inside a real turn this
#       is set, so the wrapper stamped the conversation's own id and the case failed on a true statement. The
#       stamped half of that case exports it per command, which is the only place it should come from here.
LOGS="$(mktemp -d)"
F=""
export INTENTIC_TERMINAL_LOGS_DIR="$LOGS/terminals"
export INTENTIC_RUN_FILTER=0
unset INTENTIC_TURN_OWNER
mkdir -p "$INTENTIC_TERMINAL_LOGS_DIR"
# One cleanup for the whole run — a second `trap ... EXIT` later would silently replace this one, not add to it.
DS=agent-selfdoor
DOORPID=""
QUEUEHOLDER=""
# A tmux server of its own. On the sandbox's shared one two runs of this script ended each other's sessions, and the
# daemon's reaper ended them too: the owner-stamp case names a conversation that does not exist, which is what it reaps.
export TMUX_TMPDIR="$(mktemp -d)"
unset TMUX
cleanup() {
    tmux kill-server 2>/dev/null
    rm -rf "$TMUX_TMPDIR"
    [ -n "$DOORPID" ] && kill "$DOORPID" 2>/dev/null
    [ -n "$QUEUEHOLDER" ] && kill "$QUEUEHOLDER" 2>/dev/null
    rm -rf "$LOGS" ${F:+"$F"}
}
trap cleanup EXIT

# Fast command, many times: never empty, always exit 0.
for i in $(seq 1 20); do
    out="$(bash "$W" "$S" 'ls -la /' run)"; rc=$?
    [ -n "$out" ] || { echo "FAIL: empty output on fast run $i"; exit 1; }
    [ "$rc" = 0 ] || { echo "FAIL: exit $rc (want 0) on fast run $i"; exit 1; }
done

# Concurrent commands race on creating the session, on pruning the same dead predecessor, and on the session
# being destroyed by that prune between another command's has-session check and its new-window. No expected
# race may leak tmux's "duplicate session" / "can't find session" / "can't find window" diagnostics into the
# tool result, and every command must still report its own exit code.
D="$(mktemp -d)"
race() {
    for i in $(seq 1 20); do
        { INTENTIC_RUN_FILTER=0 bash "$W" "$R" 'true' run >"$D/$1-$i.out" 2>"$D/$1-$i.err"; echo $? >"$D/$1-$i.rc"; } &
    done
    wait
}
# Round one starts from no session at all (the new-session race); round two runs against a session whose
# windows are now ALL dead, so a prune can destroy it out from under a command that just saw it exist.
race a
race b
errors="$(grep -h . "$D"/*.err 2>/dev/null)"
codes="$(grep -hv '^0$' "$D"/*.rc 2>/dev/null)"
rm -rf "$D"
[ -z "$errors" ] || { echo "FAIL: concurrent runner leaked tmux diagnostics: $errors"; exit 1; }
[ -z "$codes" ] || { echo "FAIL: concurrent runner lost an exit code: $codes"; exit 1; }

# Exit code fidelity through the tee pipeline.
bash "$W" "$S" 'exit 7' run >/dev/null; [ $? = 7 ] || { echo "FAIL: exit-code not preserved"; exit 1; }
out="$(bash "$W" "$S" 'echo hi; exit 3' run)"; rc=$?
[ "$out" = hi ] && [ "$rc" = 3 ] || { echo "FAIL: got out='$out' rc=$rc (want hi/3)"; exit 1; }

# The owner stamp lands on the SESSION (a tmux user option the daemon's reaper lists by), from the wrapper's
# own environment — and a run without the stamp leaves the option untouched rather than blanking it.
INTENTIC_TURN_OWNER=conv-reap-test bash "$W" "$S" 'true' run >/dev/null
owner="$(tmux show-options -t "=$S:" -v @intentic_owner 2>/dev/null)"
[ "$owner" = conv-reap-test ] || { echo "FAIL: session owner option got '$owner' (want conv-reap-test)"; exit 1; }
bash "$W" "$S" 'true' run >/dev/null
owner="$(tmux show-options -t "=$S:" -v @intentic_owner 2>/dev/null)"
[ "$owner" = conv-reap-test ] || { echo "FAIL: unstamped run disturbed the owner option: '$owner'"; exit 1; }

# Both halves of the finished-session contract, checked on a session whose every command has completed.
# 1. The session SURVIVES with its last command's output still readable — a dead window (remain-on-exit) is
#    what the terminal panel shows after a turn. remain-on-exit has to be set from inside the pane: a fast
#    command exits before an option set from outside lands, and tmux then destroys the window — the whole
#    session with it, since no bootstrap shell holds it open.
# 2. NO pane is alive — not even the shell `tmux new-session` would leave in window 0. One never-dying pane
#    makes the daemon report the agent session as `running` forever (paneStates, src/system/system.routes.ts),
#    so the panel's "clear finished terminals" sweep can never take a finished agent's terminal.
panes="$(tmux list-panes -s -t "=$S" -F '#{pane_dead} #{window_name} #{pane_current_command}' 2>&1)" \
    || { echo "FAIL: session gone after a finished command (want it kept, dead, readable): $panes"; exit 1; }
printf '%s\n' "$panes" | grep -q '^0 ' \
    && { echo "FAIL: live pane left in a session whose commands all finished:"; printf '  %s\n' "$panes"; exit 1; }

# And where the wrapper gets to its prune late, as on a busy machine, with the command long over: its own window stays.
SLOW="$(mktemp -d)"
printf '#!/bin/bash\ncase "$*" in *list-panes*window_id*) sleep 1 ;; esac\nexec %q "$@"\n' "$(command -v tmux)" > "$SLOW/tmux"
chmod +x "$SLOW/tmux"
for n in 1 2; do
    PATH="$SLOW:$PATH" bash "$W" "$S-late" "echo $n" run >/dev/null
    panes="$(tmux list-panes -s -t "=$S-late" -F '#{pane_dead}' 2>&1)"
    [ "$panes" = 1 ] || { echo "FAIL: a quick command's window went with its own prune, or its predecessor's stayed: '$panes'"; exit 1; }
done
rm -rf "$SLOW"

# -e NAME resolves from the wrapper's own env onto the window (name-only; the value never rides an argv).
out="$(FOO=bar bash "$W" -e FOO "$S" 'echo "$FOO"' run)"; rc=$?
[ "$out" = bar ] && [ "$rc" = 0 ] || { echo "FAIL: -e name got out='$out' rc=$rc (want bar/0)"; exit 1; }

# Fresh per window: the server (started above without FOO) must not mask the caller's CURRENT value.
out="$(FOO=second bash "$W" -e FOO "$S" 'echo "$FOO"' run)"; rc=$?
[ "$out" = second ] && [ "$rc" = 0 ] || { echo "FAIL: stale window env got out='$out' rc=$rc (want second/0)"; exit 1; }

# Unset and invalid names are skipped, never fatal (set -u + indirect-expansion guard).
out="$(bash "$W" -e NOPE_UNSET -e 'no good' "$S" 'echo "ok-${NOPE_UNSET:-unset}"' run)"; rc=$?
[ "$out" = ok-unset ] && [ "$rc" = 0 ] || { echo "FAIL: unset/invalid -e got out='$out' rc=$rc (want ok-unset/0)"; exit 1; }

# Output cap: only the tail of the capture ships over stdout (the pane keeps the full output).
out="$(INTENTIC_RUN_FILTER=0 INTENTIC_RUN_OUTPUT_BYTES=3 bash "$W" "$S" 'printf abcdef' run)"; rc=$?
[ "$out" = def ] && [ "$rc" = 0 ] || { echo "FAIL: output cap got out='$out' rc=$rc (want def/0)"; exit 1; }

# Soft timeout: a long-running command returns early with exit 0 and a follow handle, pane left alive.
out="$(INTENTIC_RUN_SOFT_TIMEOUT_S=1 bash "$W" "$S" 'echo started; sleep 60' run)"; rc=$?
[ "$rc" = 0 ] || { echo "FAIL: soft timeout exited $rc (want 0)"; exit 1; }
case "$out" in *started*"still running"*) ;; *) echo "FAIL: soft-timeout output missing started/still-running: '$out'"; exit 1;; esac
# The path it names is the run's own capture, there to read while the command runs on (never the pane log, which the
# hourly prune may already have taken).
f="${out##*output so far: }"
grep -q started "$f" 2>/dev/null || { echo "FAIL: soft-timeout output names '$f', which does not hold the command's output"; exit 1; }
# Beside it, how much of the capture the early return showed, so the progress news that follows says only what came after.
[ "$(cat "$(dirname "$f")/shown" 2>/dev/null)" -ge 8 ] 2>/dev/null || { echo "FAIL: soft timeout left no shown size beside '$f'"; exit 1; }
tmux list-panes -s -t "=$S" -F '#{pane_dead}' | grep -q 0 || { echo "FAIL: long-running pane did not survive early return"; exit 1; }

# A call that asked for more time says so in `soft` beside its line, and is waited on that long: a command finishing at
# 2 s under a 1 s default returns finished, with its real code, when the file grants it 5.
C="$(mktemp -d "${TMPDIR:-/tmp}/intentic-run-XXXXXXXX")"
printf 'sleep 2; echo late; exit 4\n' > "$C/line"; printf '5\n' > "$C/soft"
out="$(INTENTIC_RUN_FILTER=0 INTENTIC_RUN_SOFT_TIMEOUT_S=1 bash "$W" -f "$C/line" "$S")"; rc=$?
[ "$out" = late ] && [ "$rc" = 4 ] || { echo "FAIL: soft file did not extend the wait, got out='$out' rc=$rc (want late/4)"; exit 1; }

# While the command runs the wrapper asks /proc, four times a second, and tmux itself only now and then: a client per look
# was the wrapper's whole cost for as long as a command ran. The stub counts, and hands every call to the real tmux.
N="$(mktemp -d)"
printf '#!/usr/bin/env bash\n[ "$1" = display ] && echo asked >> %q\nexec %q "$@"\n' "$N/asked" "$(command -v tmux)" > "$N/tmux"
chmod +x "$N/tmux"; : > "$N/asked"
out="$(PATH="$N:$PATH" bash "$W" "$S" 'sleep 3; echo slept; exit 6' run)"; rc=$?
asked="$(wc -l < "$N/asked")"
rm -rf "$N"
[ "$out" = slept ] && [ "$rc" = 6 ] || { echo "FAIL: a 3 s command got out='$out' rc=$rc (want slept/6)"; exit 1; }
[ "$asked" -le 3 ] || { echo "FAIL: asked tmux about a running pane $asked times in 3 s (want at most 3)"; exit 1; }
# A pane somebody closes still ends the wait at once, with a failure.
( sleep 1; tmux kill-window -t "=$S:closed" 2>/dev/null ) &
started=$SECONDS
bash "$W" "$S" 'sleep 30' closed >/dev/null; rc=$?
[ "$rc" = 1 ] && [ $((SECONDS - started)) -le 8 ] || { echo "FAIL: a closed pane ended with rc=$rc after $((SECONDS - started)) s (want 1, at once)"; exit 1; }

# Queue waiting pauses the foreground window. Real locks and the real queue-run exercise the record handover.
# The shared tmux server can predate this worktree's mount. /tmp carries the script under test into its pane.
Q="$LOGS/queue-run"
cp "$(dirname "$W")/queue-run" "$Q"
queue="$LOGS/queue"
mkdir -p "$queue/heavy"
hold_queue() {
    rm -f "$queue/held"
    ( exec 9>>"$queue/heavy/slot.1"; flock 9; touch "$queue/held"; exec sleep "$1" ) &
    QUEUEHOLDER=$!
    for _ in $(seq 100); do [ -f "$queue/held" ] && return; sleep 0.05; done
    echo "FAIL: fixture never held the queue"; exit 1
}
queue_cmd="$(printf 'INTENTIC_QUEUE_DIR=%q bash %q --pool heavy --limit 1 --wait 30 --label cargo --' "$queue" "$Q")"
hold_queue 4
out="$(INTENTIC_RUN_SOFT_TIMEOUT_S=2 bash "$W" "$S" "$queue_cmd bash -c 'echo built; exit 7'" queue-finish)"; rc=$?
[ "$rc" = 7 ] || { echo "FAIL: a queued command lost its execution window: rc=$rc '$out'"; exit 1; }
case "$out" in *built*) ;; *) echo "FAIL: queued command never ran: '$out'"; exit 1;; esac
wait "$QUEUEHOLDER"; QUEUEHOLDER=""

# Concurrent waits discount their overlap once. Double-counting would let the final sleep finish inside the window.
hold_queue 5
out="$(INTENTIC_RUN_SOFT_TIMEOUT_S=3 bash "$W" "$S" "$queue_cmd true & $queue_cmd true & wait; echo body-ready; sleep 5; echo body-finished" queue-overlap)"; rc=$?
[ "$rc" = 0 ] || { echo "FAIL: overlapping queue run exited $rc"; exit 1; }
case "$out" in *body-ready*'still running'*) ;; *) echo "FAIL: overlapping waits did not preserve execution timeout: '$out'"; exit 1;; esac
case "$out" in *body-finished*) echo "FAIL: overlapping waits were counted twice: '$out'"; exit 1;; esac
wait "$QUEUEHOLDER"; QUEUEHOLDER=""

# The SDK's separate wall ceiling returns while still queued, saying explicitly that nothing has run.
hold_queue 30
C="$(mktemp -d "${TMPDIR:-/tmp}/intentic-run-XXXXXXXX")"
printf '%s true\n' "$queue_cmd" > "$C/line"
printf '2\n' > "$C/wall"
out="$(INTENTIC_RUN_SOFT_TIMEOUT_S=2 bash "$W" -f "$C/line" "$S")"; rc=$?
[ "$rc" = 0 ] || { echo "FAIL: queued overrun exited $rc"; exit 1; }
case "$out" in *'queued: position 1, behind pid '*"$QUEUEHOLDER"*'still running'*) ;; *) echo "FAIL: queued overrun omitted position/holder: '$out'"; exit 1;; esac
tmux kill-window -t "=$S:run" 2>/dev/null
kill "$QUEUEHOLDER"; wait "$QUEUEHOLDER" 2>/dev/null; QUEUEHOLDER=""

# With the output filter on PATH: failures pass through verbatim; command-matched noise is stripped on
# success with the footer naming the elision.
command -v node >/dev/null || { echo "SKIP filter cases: node not installed"; echo "PASS: tmux-run self-check"; exit 0; }
F="$(mktemp -d)"
# The filter lives in its own package (_sandbox/output-cleaners) and sits beside this script only in the image's
# /usr/local/bin; looked up only beside it, the cases below ran no filter at all and failed on the raw output.
here="$(cd "$(dirname "$0")" && pwd)"
filter="$here/agent-output-filter.mjs"
[ -f "$filter" ] || filter="$here/../../output-cleaners/src/agent-output-filter.mjs"
printf '#!/usr/bin/env bash\nexec node %q "$@"\n' "$filter" > "$F/agent-output-filter"
chmod +x "$F/agent-output-filter"
out="$(INTENTIC_RUN_FILTER=1 PATH="$F:$PATH" bash "$W" "$S" 'echo hi; exit 3' run)"; rc=$?
[ "$out" = hi ] && [ "$rc" = 3 ] || { echo "FAIL: filtered failure got out='$out' rc=$rc (want hi/3)"; exit 1; }

# A LOT of progress noise, deliberately. The trim has to dwarf the retrieval footer, because the filter's
# "never worse than raw" guard hands back the raw capture whenever the final text would be longer than what
# came in — and the footer carries this run's pane-log path, whose length is a temp directory nobody controls.
# A handful of lines put the two within a few bytes of each other and the assertion passed or failed by which
# mktemp name it drew. `:` keeps the command a no-op while still NAMING pnpm, which is what the cleaner matches.
noise='for i in $(seq 1 40); do printf "Progress: resolved %d, reused %d, downloaded 0, added 0\n" "$i" "$i"; done; printf "done in 4s\n"'

out="$(INTENTIC_RUN_FILTER=1 PATH="$F:$PATH" bash "$W" "$S" ": pnpm install; $noise" run)"; rc=$?
[ "$rc" = 0 ] || { echo "FAIL: filtered success exited $rc"; exit 1; }
case "$out" in *"Progress: resolved"*) echo "FAIL: pnpm progress survived the filter: '$out'"; exit 1;; esac
case "$out" in *"done in 4s"*"filtered to"*) ;; *) echo "FAIL: filtered success missing summary/footer: '$out'"; exit 1;; esac

# -f hands the command over by file: `line` is what runs, `said` what the FILTER is told the command is (by then the
# executed line carries the daemon's wrapping: namespace hop, nice/ionice, the heavy table), `name` the window's name.
#
# Asserted through a stub filter rather than the real one, because the question here is purely "which string
# reaches argv[1]". Routing it through the cleaners instead would make the assertion depend on their matching,
# the session cache and the size guard above, none of which this flag has anything to do with.
printf '#!/usr/bin/env bash\nprintf "ARGV1=%%s\\n" "$1"\n' > "$F/echo-argv1"
chmod +x "$F/echo-argv1"
C="$(mktemp -d "${TMPDIR:-/tmp}/intentic-run-XXXXXXXX")"
printf 'echo ignored\n' > "$C/line"; printf 'pnpm install' > "$C/said"; printf 'install' > "$C/name"
out="$(INTENTIC_RUN_FILTER=1 INTENTIC_FILTER_CMD="$F/echo-argv1" bash "$W" -f "$C/line" "$S")"
[ "$out" = "ARGV1=pnpm install" ] || { echo "FAIL: -f said did not reach the filter, got '$out'"; exit 1; }
[ ! -d "$C" ] || { echo "FAIL: -f run left its capture dir behind"; exit 1; }
# Without a file the two are the same string — the daemon's own terminal runner has no wrapping to see past.
out="$(INTENTIC_RUN_FILTER=1 INTENTIC_FILTER_CMD="$F/echo-argv1" bash "$W" "$S" 'echo ignored' run)"
[ "$out" = "ARGV1=echo ignored" ] || { echo "FAIL: filter got '$out' with no said file (want the executed command)"; exit 1; }

# THE REASON -f EXISTS: an agent command that pkills a pattern it names must not kill its own call. Every place the
# pattern could sit — the line, the words, the window name — is a file, so no wrapper's argv matches it.
C="$(mktemp -d "${TMPDIR:-/tmp}/intentic-run-XXXXXXXX")"
pat="selfkill-probe-$$"
printf "pkill -f '%s'; pgrep -f '%s' >/dev/null && echo matched || echo survived\n" "$pat" "$pat" > "$C/line"
printf 'pkill -f %s' "$pat" > "$C/said"; printf '%s' "$pat" > "$C/name"
out="$(INTENTIC_RUN_FILTER=0 bash "$W" -f "$C/line" "$S")"; rc=$?
[ "$rc" = 0 ] || { echo "FAIL: pkill of a pattern the command names killed its own call (exit $rc): '$out'"; exit 1; }
case "$out" in *survived*) ;; *) echo "FAIL: self-kill probe got '$out' (want survived)"; exit 1;; esac

# The pane exports where the agent hook's EXIT trap leaves the last pipeline's statuses; the filter gets them as
# argv[5], which is what lets it report a failure `| tail` hid behind an exit 0. Written by hand here: the trap
# itself is the hook's, and this asserts only the wrapper's half of the handoff.
printf '#!/usr/bin/env bash\nprintf "ARGV5=%%s\\n" "$5"\n' > "$F/echo-argv5"
chmod +x "$F/echo-argv5"
out="$(INTENTIC_RUN_FILTER=1 INTENTIC_FILTER_CMD="$F/echo-argv5" bash "$W" "$S" 'printf "1 0" > "$INTENTIC_PIPESTATUS_FILE"' run)"
[ "$out" = "ARGV5=1 0" ] || { echo "FAIL: pipeline statuses did not reach the filter, got '$out'"; exit 1; }
out="$(INTENTIC_RUN_FILTER=1 INTENTIC_FILTER_CMD="$F/echo-argv5" bash "$W" "$S" 'true' run)"
[ "$out" = "ARGV5=" ] || { echo "FAIL: a run that left no statuses handed the filter '$out'"; exit 1; }

# A DEGRADED RUN SAYS SO. Falling back to a plain `bash -c` when tmux is unreachable is correct — a tmux fault
# must never cost the caller its command — but doing it silently made a run with no pane, no capture and no
# filter indistinguishable from an ordinary one, and a command that ran outside the view it asked for reported
# nothing at all. `/proc/0/ns/mnt` is a namespace that cannot exist, so every tmux call goes through an nsenter
# that fails, which is exactly the shape of the fault this line exists to name.
err="$F/fallback.err"
out="$(INTENTIC_TMUX_NS=/proc/0/ns/mnt bash "$W" "$S" 'echo plain; exit 3' fallback 2>"$err")"; rc=$?
[ "$rc" = 3 ] || { echo "FAIL: degraded run exited $rc (want the command's own 3)"; exit 1; }
[ "$out" = "plain" ] || { echo "FAIL: degraded run lost the command's output, got '$out'"; exit 1; }
grep -q 'ran outside a terminal pane' "$err" || { echo "FAIL: degraded run said nothing: '$(cat "$err")'"; exit 1; }
# And it names the CAUSE rather than only the symptom: the namespace it was told to reach tmux from is gone.
grep -q 'is unreachable' "$err" || { echo "FAIL: degraded run did not name the unreachable namespace: '$(cat "$err")'"; exit 1; }

# DOOR MODE (an agent domain's panes, src/terminal/pane-door.ts). The real door starts the pane inside a domain, which
# this script cannot build; this one is a stand-in that opens a plain window running the runner, so what is asserted is
# the wrapper's half: every tmux call becomes a door call, the forwarded values reach the pane through their file and
# leave no trace, and the command's output and exit code come back as in root mode. A `tmux` on PATH that only records
# being run proves the wrapper never calls tmux itself here; the stand-in names the real one by its path.
REALTMUX="$(command -v tmux)"
DOOR="$F/door.sock"
cat > "$F/door.cjs" <<'JS'
const http = require("node:http");
const { execFileSync } = require("node:child_process");
const [sock, tmux] = process.argv.slice(2);
const opened = new Set();
const run = (args) => execFileSync(tmux, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
        const url = new URL(req.url, "http://pane");
        const form = req.method === "POST" ? new URLSearchParams(body) : url.searchParams;
        try {
            if (url.pathname === "/open") {
                const session = form.get("session");
                const line = `bash ${form.get("runner")}`;
                const settle = [";", "set-option", "-w", "-t", `=${session}:`, "remain-on-exit", "on"];
                let pane;
                try { pane = run(["new-window", "-t", `=${session}:`, "-P", "-F", "#{pane_id}", "-c", form.get("cwd"), line, ...settle]); }
                catch { pane = run(["new-session", "-d", "-s", session, "-P", "-F", "#{pane_id}", "-c", form.get("cwd"), line, ...settle]); }
                opened.add(pane);
                res.end(`${pane}\n`);
            } else if (url.pathname === "/dead" && opened.has(form.get("pane"))) {
                res.end(`${run(["display-message", "-p", "-t", form.get("pane"), "#{pane_dead}"]) === "0" ? "0" : "1"}\n`);
            } else if (url.pathname === "/kill" && opened.has(form.get("pane"))) {
                run(["kill-window", "-t", form.get("pane")]);
                res.end("killed\n");
            } else {
                res.statusCode = 404;
                res.end("no\n");
            }
        } catch (error) {
            res.statusCode = 500;
            res.end(`${String(error)}\n`);
        }
    });
}).listen(sock);
JS
node "$F/door.cjs" "$DOOR" "$REALTMUX" & DOORPID=$!
for _ in $(seq 50); do [ -S "$DOOR" ] && break; sleep 0.1; done
[ -S "$DOOR" ] || { echo "FAIL: the stand-in door never listened"; exit 1; }
mkdir -p "$F/stub"
printf '#!/usr/bin/env bash\necho "$*" >> %q\nexit 1\n' "$F/tmux-called" > "$F/stub/tmux"
chmod +x "$F/stub/tmux"
out="$(PATH="$F/stub:$PATH" INTENTIC_PANES_SOCKET="$DOOR" bash "$W" "$DS" 'echo door-ok; exit 4' run)"; rc=$?
[ "$rc" = 4 ] || { echo "FAIL: door run exited $rc (want 4): '$out'"; exit 1; }
[ "$out" = "door-ok" ] || { echo "FAIL: door run returned '$out' (want door-ok)"; exit 1; }
[ ! -e "$F/tmux-called" ] || { echo "FAIL: door mode ran tmux itself: $(cat "$F/tmux-called")"; exit 1; }
# -e by file: the pane's shell is the server's, so the value can only have come through the runner's env file.
C="$(mktemp -d "${TMPDIR:-/tmp}/intentic-run-XXXXXXXX")"
printf 'echo "got=$DOOR_PROBE"; ls "%s"\n' "$C" > "$C/line"
out="$(DOOR_PROBE='a b$c' PATH="$F/stub:$PATH" INTENTIC_PANES_SOCKET="$DOOR" bash "$W" -e DOOR_PROBE -f "$C/line" "$DS")"
case "$out" in *'got=a b$c'*) ;; *) echo "FAIL: forwarded value did not reach the door pane: '$out'"; exit 1;; esac
case "$out" in *env*) echo "FAIL: the env file was still there while the command ran: '$out'"; exit 1;; esac
[ ! -d "$C" ] || { echo "FAIL: door run left its capture dir behind"; exit 1; }
# A door that will not open degrades to a plain run, and says so, as a tmux fault does.
out="$(PATH="$F/stub:$PATH" INTENTIC_PANES_SOCKET="$F/no-door.sock" bash "$W" "$DS" 'echo plain; exit 5' run 2>"$err")"; rc=$?
[ "$rc" = 5 ] && [ "$out" = "plain" ] || { echo "FAIL: a missing door did not degrade to a plain run (exit $rc, '$out')"; exit 1; }
grep -q 'pane door would not open' "$err" || { echo "FAIL: a missing door was not named: '$(cat "$err")'"; exit 1; }

echo "PASS: tmux-run returns full output + real exit code, -e env, -f command files, pkill-proof, pipeline statuses, output cap, soft timeout + filter, honest fallback, door mode, few tmux calls while running"
