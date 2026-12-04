#!/bin/sh
# A SCRIPT THE APP RUNS AS ROOT ON LINUX (src/scripts.rs, `elevate`), started as `pkexec <this> <script>` (2026-12-04).
#
# pkexec clears the environment, writes its whole command line to the system journal, and shows it to every user of the
# computer in /proc while its password dialog is up. The app used to run `pkexec /usr/bin/env CF_TOKEN=… SETUP_CODE…
# sh connect.sh <code> -y`, so the Cloudflare token and the setup code were kept in the journal, and the dialog asked
# to "run /usr/bin/env as the super user". Now the command line holds two paths, and the rest comes on stdin, which
# only root and the person can read: one NAME=value a line, then a line `--`, then the script's arguments, one a line.
# The deb and the rpm install this file where their polkit action names it (dev.intentic.desktop.policy), so their
# dialog says what the password is for.
set -eu

refuse() {
    printf 'elevated-run: %s\n' "$1" >&2
    exit 2
}

if [ "$(id -u)" != 0 ] || [ -z "${PKEXEC_UID:-}" ]; then
    refuse "the Intentic app starts this through pkexec"
fi
[ $# -eq 1 ] || refuse "usage: pkexec $0 SCRIPT"
script="$1"
case "$script" in
    /*) ;;
    *) refuse "$script is not an absolute path" ;;
esac
[ -f "$script" ] || refuse "$script is not a file"
# Nobody types the settings in: a terminal here is somebody running this by hand, who would wait on nothing.
[ ! -t 0 ] || refuse "the run's settings come on stdin, which is a terminal here"

in_args=""
set --
while IFS= read -r line || [ -n "$line" ]; do
    if [ -n "$in_args" ]; then
        set -- "$@" "$line"
        continue
    fi
    if [ "$line" = "--" ]; then
        in_args=1
        continue
    fi
    name="${line%%=*}"
    case "$name" in
        "$line" | "" | [!A-Za-z_]* | *[!A-Za-z0-9_]*) refuse "a line of the settings is not NAME=value" ;;
    esac
    export "$line"
done
[ -n "$in_args" ] || refuse "the settings ended before their arguments"
unset in_args line name

exec sh "$script" "$@" </dev/null
