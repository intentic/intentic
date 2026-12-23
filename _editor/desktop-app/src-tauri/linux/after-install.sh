#!/bin/sh
# AFTER THE DEB IS INSTALLED (tauri.conf.json: its postinst, 2026-12-22): the AppArmor profile it brings (linux/apparmor)
# takes effect now rather than at the next start. A computer without AppArmor has nothing to load, and one that refuses the
# profile runs the app all the same, its pages without the sandbox (src/page_sandbox.rs): never a failed install.
#
# $1 is configure, abort-upgrade, abort-remove or abort-deconfigure.
[ "$1" = configure ] || exit 0

if command -v aa-enabled >/dev/null 2>&1 && aa-enabled --quiet 2>/dev/null; then
    apparmor_parser --replace --write-cache --skip-read-cache /etc/apparmor.d/intentic-desktop || true
fi
exit 0
