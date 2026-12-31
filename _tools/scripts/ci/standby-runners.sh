#!/usr/bin/env bash
# Runners that take omen's CI jobs while omen is paused, on a computer that does something else the rest of the time.
# They are the account's own systemd user units and are never enabled: nothing starts them but `start`, so a slower computer
# does not pick up heavy jobs on an ordinary day. No root is needed, only the docker group and lingering.
#
#   standby-runners.sh install <count> <token-file>   registers them; the file holds a registration token and is deleted
#   standby-runners.sh start <minutes>                answers once each listens for jobs; they drain by themselves after <minutes>
#   standby-runners.sh drain                          stops each one the moment its job ends
#   standby-runners.sh status
set -euo pipefail

VERSION=2.339.1
SHA256=54f810059f43463d2caf9d57fec2fc04fab8f57fd207c6d77be57ff7f07ba11f
URL=https://github.com/intentic/intentic
LABELS=intentic,desktop
ROOT=$HOME/ci-standby
UNITS=$HOME/.config/systemd/user
# The way back runs this copy, so it needs nothing of a checkout that may have moved on by then.
SELF=$ROOT/standby-runners.sh
LISTEN_SECONDS=90

say() { echo "standby-runners: $*"; }
die() { say "$*" >&2; exit 1; }

export XDG_RUNTIME_DIR=${XDG_RUNTIME_DIR:-/run/user/$(id -u)}

names() { find "$ROOT" -mindepth 2 -maxdepth 2 -name .runner -printf '%h\n' 2>/dev/null | xargs -r -n1 basename | sort; }
active() { systemctl --user is-active --quiet "ci-standby@$1.service"; }
busy() { pgrep -f "^$ROOT/$1/bin[^/]*/Runner\.Worker" >/dev/null; }

install_runners() {
    local count=${1:-} token_file=${2:-} token tarball name dir n
    [[ "$count" =~ ^[1-9]$ ]] || die "install needs how many runners, 1 to 9"
    [ -r "$token_file" ] || die "install needs a file holding a registration token"
    token=$(cat "$token_file")
    rm -f "$token_file"
    docker info >/dev/null 2>&1 || die "this account cannot use Docker, which every job runs in"
    [ "$(loginctl show-user "$(id -un)" -p Linger --value)" = yes ] || die "lingering is off, so units would stop at sign-out: sudo loginctl enable-linger $(id -un)"
    mkdir -p "$ROOT" "$UNITS"
    tarball=$ROOT/actions-runner-$VERSION.tar.gz
    if ! echo "$SHA256  $tarball" | sha256sum --check --status 2>/dev/null; then
        curl -fsSL -o "$tarball" "https://github.com/actions/runner/releases/download/v$VERSION/actions-runner-linux-x64-$VERSION.tar.gz"
        echo "$SHA256  $tarball" | sha256sum --check --status || die "the runner download does not match its published SHA-256"
    fi
    cat > "$UNITS/ci-standby@.service" <<UNIT
# Written by standby-runners.sh. It has no [Install] section on purpose: a standby starts only when it is asked to.
[Unit]
Description=Standby GitHub Actions runner %i

[Service]
WorkingDirectory=$ROOT/%i
ExecStart=$ROOT/%i/runsvc.sh
KillMode=process
KillSignal=SIGTERM
TimeoutStopSec=5min
Restart=on-failure
RestartSec=10
UNIT
    systemctl --user daemon-reload
    for n in $(seq 1 "$count"); do
        name=standby-$n
        dir=$ROOT/$name
        if [ -f "$dir/.runner" ]; then
            say "$name: already registered"
            continue
        fi
        mkdir -p "$dir"
        tar -xzf "$tarball" -C "$dir"
        (cd "$dir" && ./config.sh --unattended --replace --url "$URL" --token "$token" --name "$name" --labels "$LABELS" >/dev/null)
        cp "$dir/bin/runsvc.sh" "$dir/runsvc.sh"
        chmod 755 "$dir/runsvc.sh"
        say "$name: registered with $LABELS"
    done
}

start_runners() {
    local minutes=${1:-} name since deadline
    [[ "$minutes" =~ ^[1-9][0-9]*$ ]] || die "start needs after how many minutes they drain by themselves"
    [ -n "$(names)" ] || die "no standby runner is installed here"
    # A drain still waiting would stop them again, and the way back comes before the start.
    systemctl --user stop ci-standby-drain.service ci-standby-expiry.timer 2>/dev/null || true
    systemctl --user reset-failed ci-standby-drain.service ci-standby-expiry.service ci-standby-expiry.timer 2>/dev/null || true
    [ "$0" -ef "$SELF" ] || install -m 755 "$0" "$SELF"
    systemd-run --user --quiet --collect --unit=ci-standby-expiry --on-active="${minutes}m" /bin/bash "$SELF" drain
    since=$(date +%s)
    for name in $(names); do systemctl --user start "ci-standby@$name.service"; done
    deadline=$((since + LISTEN_SECONDS))
    for name in $(names); do
        until busy "$name" || journalctl --user -u "ci-standby@$name.service" --since "@$since" --no-pager -o cat 2>/dev/null | grep -q "Listening for Jobs"; do
            # One that was up already said so before this start.
            if active "$name" && [ "$(systemctl --user show "ci-standby@$name.service" -p ActiveEnterTimestamp --value | xargs -I{} date -d {} +%s)" -lt "$((since - 1))" ]; then break; fi
            [ "$(date +%s)" -lt "$deadline" ] || die "$name is not listening for jobs after ${LISTEN_SECONDS}s: journalctl --user -u ci-standby@$name"
            sleep 1
        done
        say "$name: listening"
    done
}

# Waits in the background, so whoever asked is not held for the length of a build.
drain_runners() {
    systemctl --user stop ci-standby-expiry.timer 2>/dev/null || true
    systemctl --user is-active --quiet ci-standby-drain.service && { say "already draining"; return; }
    [ "$0" -ef "$SELF" ] || install -m 755 "$0" "$SELF"
    systemd-run --user --quiet --collect --unit=ci-standby-drain /bin/bash "$SELF" drain-wait
    say "each stops once it has no job"
}

drain_wait() {
    local left name
    while :; do
        left=0
        for name in $(names); do
            active "$name" || continue
            if busy "$name"; then left=1; else systemctl --user stop "ci-standby@$name.service"; say "$name: stopped"; fi
        done
        [ "$left" -eq 1 ] || return 0
        sleep 0.25
    done
}

status() {
    local name
    for name in $(names); do
        if ! active "$name"; then say "$name: off"; elif busy "$name"; then say "$name: running a job"; else say "$name: waiting for a job"; fi
    done
    [ -n "$(names)" ] || say "none installed"
}

case "${1:-}" in
    install) install_runners "${2:-}" "${3:-}" ;;
    start) start_runners "${2:-}" ;;
    drain) drain_runners ;;
    drain-wait) drain_wait ;;
    status) status ;;
    *) die "usage: standby-runners.sh install <count> <token-file> | start <minutes> | drain | status" ;;
esac
