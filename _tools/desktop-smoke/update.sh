#!/usr/bin/env bash
# Verify automatic download/signature validation, banner offer/apply, exact replacement bytes, relaunch and current-version status.
# Exercise install-with-restart; clean quit needs a window manager, so xdotool windowclose cannot test install_on_exit here.
# Signing key and loopback endpoint are build-time test inputs; do not introduce runtime overrides into shipped apps.
# APPIMAGE_EXTRACT_AND_RUN avoids FUSE while preserving APPIMAGE, so the updater must replace the bundle rather than its extracted binary.
set -euo pipefail

DISPLAY_NUM=99
export DISPLAY=":${DISPLAY_NUM}"
export LANG=C.UTF-8
# Hermetic: the manifest, the artifact and the page in the workspace window are all served from inside this
# container, so nothing in this tier can fail on the network.
export INTENTIC_APP_URL="http://127.0.0.1:8099"
# The same three WebKit-in-a-container accommodations smoke.sh explains at length — properties of this test
# host, which has no GPU and no user namespaces, rather than of the app.
export WEBKIT_DISABLE_SANDBOX=1
export WEBKIT_DISABLE_DMABUF_RENDERER=1
export WEBKIT_DISABLE_COMPOSITING_MODE=1
export LIBGL_ALWAYS_SOFTWARE=1
export APPIMAGE_EXTRACT_AND_RUN=1

# Where the installed app lives for this run, and the file assertion 4 is about.
INSTALLED=/opt/Intentic.AppImage
# The app's own staging directory, by the identifier in tauri.conf.json. Read rather than inferred from
# behaviour, because it is what tells "it never downloaded" apart from "it downloaded and did not install" —
# two different bugs that look identical from outside.
STAGING_DIR="$HOME/.cache/dev.intentic.desktop/updates"
# The page the workspace window loads. Its own directory rather than the image's /srv/stub, which the install
# tier's assertions depend on being inert.
STUB=/tmp/update-stub

failures=0
pass() { echo "  ✓ $1"; }
fail() {
    echo "  ✗ $1" >&2
    failures=$((failures + 1))
}

# Everything here is asynchronous — a scheduled check, a download, a window map, an installer replacing the
# process — so every assertion carries a deadline of its own rather than a fixed sleep that is either flaky or
# slow.
until_true() {
    local seconds="$1" description="$2"
    shift 2
    local deadline=$((SECONDS + seconds))
    while [ "$SECONDS" -lt "$deadline" ]; do
        if "$@" >/dev/null 2>&1; then
            pass "$description"
            return 0
        fi
        sleep 1
    done
    fail "$description (waited ${seconds}s)"
    return 1
}

staged_download() { compgen -G "$STAGING_DIR/*" >/dev/null; }
workspace_window() { xdotool search --onlyvisible --name "^Intentic$"; }
hash_of() { sha256sum "$1" | cut -d' ' -f1; }
app_log() {
    echo "--- app output ---" >&2
    cat /tmp/intentic-app.log >&2 || true
}
# The stub server's access log, which is the only witness to what the PAGE did — the app's offer arriving
# (`announced`), every poll for `press`, and the status each got back. Read on the failures that are otherwise
# indistinguishable from outside.
stub_log() {
    echo "--- what the workspace page asked the stub for ---" >&2
    tail -n 20 /tmp/stub.log >&2 || true
}

echo "==> smoke: update"

for required in from.AppImage to.AppImage latest.json; do
    [ -f "/artifacts/$required" ] || {
        echo "error: /artifacts/$required is missing — verify-desktop-update.sh builds and stages all three" >&2
        exit 1
    }
done
EXPECTED_VERSION="$(python3 -c 'import json; print(json.load(open("/artifacts/latest.json"))["version"])')"

# The excludelist baseline this deliberately bare image does not carry — the same set smoke.sh installs in its
# AppImage tier, for the same reason: an AppImage is self-contained above that line and host-dependent below it.
# Keep the two lists identical; smoke.sh carries the note on how the set is derived.
apt-get update -qq
apt-get install -y -qq --no-install-recommends \
    libfribidi0 libharfbuzz0b libasound2 libegl1 libgbm1 libgpg-error0 libcom-err2 >/dev/null

install -m 0755 /artifacts/from.AppImage "$INSTALLED"
BEFORE="$(hash_of "$INSTALLED")"
AFTER_EXPECTED="$(hash_of /artifacts/to.AppImage)"
[ "$BEFORE" != "$AFTER_EXPECTED" ] || {
    echo "error: the two builds are byte-identical — this tier would pass without updating anything" >&2
    exit 1
}

# THE BANNER, REDUCED TO WHAT IT DOES. The real one is a card in the notification lane that appears when the app
# tells the page an update is downloaded and navigates to `intentic://update` when pressed
# (web/src/composables/notificationSources.ts, drawn by web/src/shell/NotificationHost.vue).
# Standing the hosted SPA up in here would test Vue; what needs testing is that a NAVIGATION from this window
# is honoured while the same link from the OS handler is not. So the page waits for `press` to appear beside it
# — same origin, so no CORS — and then navigates, which is the button reduced to its one effect.
#
# IT ALSO WAITS FOR THE APP TO SAY THERE IS SOMETHING TO TAKE, on the same two inputs the real banner reads
# (web/src/app/environments/desktop.ts): the `update` field the init script carries for a page that loaded after the
# download finished, and the `intentic-desktop-update` event for a page that was already up. Without that the button
# presses itself in a state where there is nothing to press — see the assertion below for why that is not theoretical.
# Reported to this container's own server, which is the only way anything out here can see into the webview.
mkdir -p "$STUB"
cat >"$STUB/index.html" <<'PAGE'
<!doctype html><title>stub workspace</title><h1>stub</h1>
<script>
const desktop = window.__INTENTIC_DESKTOP__;
if (desktop) {
    fetch(`running?version=${desktop.version}`, { cache: `no-store` }).catch(() => {});
}
let announced = null;
const announce = (version) => {
    if (version && announced === null) {
        announced = version;
        fetch(`announced?version=${version}`, { cache: `no-store` }).catch(() => {});
    }
};
announce(desktop && desktop.update);
window.addEventListener(`intentic-desktop-update`, (event) => announce(event.detail.version));

// Polled unconditionally even while there is nothing to take, because these 404s are the only witness out here that
// this script is still running: a page that never loaded and a page still waiting on the app must not look alike.
(async function waitForPress() {
    try {
        const pressed = (await fetch(`press`, { cache: `no-store` })).ok;
        if (pressed && announced !== null) {
            location.href = `intentic://update`;
            return;
        }
    } catch (ignored) {}
    setTimeout(waitForPress, 500);
})();
</script>
PAGE

python3 -m http.server 8098 --directory /artifacts >/tmp/releases.log 2>&1 &
python3 -m http.server 8099 --directory "$STUB" >/tmp/stub.log 2>&1 &
until_true 15 "the release endpoint is serving" \
    python3 -c "import urllib.request;urllib.request.urlopen('http://127.0.0.1:8098/latest.json').read()" || exit 1
# BOTH SERVERS, because the app loads this one the moment it starts and the release endpoint is not asked for
# until 20 seconds later. An interpreter that has not finished binding by then is a CONNECTION REFUSED in the
# workspace webview — an error page in place of the stub, whose script is the only thing that ever presses the
# button. Nothing downstream notices: the update still downloads (that half is Rust, on a timer), the window is
# still there to be found, the app logs nothing because it was never asked to install anything, and the run
# dies 120 seconds later on an assertion about the app. Job 103427489791 is that run — passing on the same
# commit, on the same runner, eight minutes earlier and fourteen minutes later.
until_true 15 "the workspace page is serving" \
    python3 -c "import urllib.request;urllib.request.urlopen('http://127.0.0.1:8099/').read()" || exit 1

Xvfb ":${DISPLAY_NUM}" -screen 0 1600x1000x24 >/tmp/xvfb.log 2>&1 &
until_true 20 "Xvfb is up on ${DISPLAY}" xdpyinfo -display "$DISPLAY" || exit 1
eval "$(dbus-launch --sh-syntax)"
export DBUS_SESSION_BUS_ADDRESS DBUS_SESSION_BUS_PID

# AN INSTALL LAST USED THROUGH THE WORKSPACE, which is where the banner lives. Since the main window took the
# launcher's place (be3dcc2ada) a launch opens the face last chosen (lib.rs `opening`), and a fresh install's is the
# main local window, which never loads this stub: the update downloaded and then nothing on screen could offer it.
# The app's own record of that choice (state.rs `Face`, `last-face.json` under tauri.conf.json's identifier).
CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/dev.intentic.desktop"
mkdir -p "$CONFIG_DIR"
printf '"workspace"\n' >"$CONFIG_DIR/last-face.json"
# Since 2026-12-08 that face opens only where the workspace last listed a sandbox (state.rs `opening`); otherwise the
# launch lands on This computer's Agents. So a roster with one is pinned, as smoke.sh and the Windows tier do.
printf '%s\n' '{"sandboxes":[{"id":"smoke-sandbox","name":"Smoke sandbox","place":"cloud","shared":false}]}' >"$CONFIG_DIR/roster.json"
# And a reader who asked to be told of an update as soon as it is out (update/quiet.rs): by default the app says nothing of
# one for a week, and takes it once it has been in the tray for ten minutes, which this tier does not wait for.
printf '%s\n' '{"version":1,"values":{"ui-update-pace":"asap"}}' >"$CONFIG_DIR/ui-prefs.json"

# 1. it downloads without being asked
setsid "$INSTALLED" >/tmp/intentic-app.log 2>&1 &
until_true 60 "the app started" workspace_window || app_log

# The first check is deliberately delayed so it never competes with a window painting or an install starting
# (update.rs FIRST_CHECK_AFTER); the download itself is a copy across loopback.
if ! until_true 120 "the update downloaded on its own, and its signature verified" staged_download; then
    app_log
    echo "--- what the release endpoint was asked for ---" >&2
    cat /tmp/releases.log >&2 || true
fi

# The app says so once the release's post-quantum signature held too, before it stages anything (update.rs `pq_checked`).
# An app built without that key checks nothing and downloads just the same, so the line is what tells the two apart.
until_true 5 "its post-quantum signature verified" \
    grep -Fq "intentic: update v$EXPECTED_VERSION: post-quantum signature verified" /tmp/intentic-app.log || app_log

# 2. the app offers it to the page
#
# AND THIS ORDER IS THE WHOLE POINT. The staged file appears when the write OPENS it, which is a
# ~100 MB write before `Stage::Ready` is set and the page is told (update.rs `check_now`), so `staged_download` above
# goes true inside that gap on a loaded runner. A press landing there reaches `act` in `Downloading` and is dropped by
# its catch-all arm: no install, no restart, and — until the arm learned to say so — not one line in the app's log to
# tell it from an app that ignored the link. Run 35072221066 is that race, passing eight minutes either side of it.
announced() { grep -q 'GET /announced' /tmp/stub.log; }
until_true 60 "the app offered the update to the page" announced || {
    app_log
    stub_log
}

# 3. the banner's button applies it
# Harmless to leave in place afterwards: a page that navigates here again meets an app that is already current,
# and `intentic://update` does nothing in any state but `ready` (update.rs `act`).
: >"$STUB/press"

# A PRESS IS ONLY A PRESS ONCE THE PAGE ASKS FOR IT, and that is not a given worth assuming. The button here is
# a poll inside a webview nothing out here can see into, so a page that stopped polling — an unmapped window, a
# suspended web process, a script that never loaded — produces a run indistinguishable from an app that ignored
# the link: a staged download, no install, and an app log with nothing in it either way. That is job
# 103427489791 exactly, and the evidence that would have settled it was sitting unread in the stub server's
# access log. It is asserted here so the next one says which half broke.
took_press() { grep -q 'GET /press HTTP/1.1" 200' /tmp/stub.log; }
until_true 60 "the workspace page took the press" took_press || stub_log

# 4. the file it runs from IS the newer release
if ! until_true 120 "the update installed over the running app" \
    bash -c "[ \"\$(sha256sum $INSTALLED | cut -d' ' -f1)\" = \"$AFTER_EXPECTED\" ]"; then
    AFTER="$(hash_of "$INSTALLED")"
    if [ "$AFTER" = "$BEFORE" ]; then
        fail "the AppImage on disk is still the old build — nothing was installed"
    else
        fail "the AppImage changed into something that is neither build (${AFTER:0:12})"
    fi
    app_log
    stub_log
fi

# 5. and it still starts
# The half that makes an update worth having at all. A swap that boots into nothing trades a machine that was
# merely out of date for one with no working app — the outcome `intentic-machine upgrade` rolls back for, and the
# reason this is asserted rather than assumed. Installing relaunches the app itself (update.rs), so this waits
# for the window to come back rather than starting anything. Its native version must be the new one: the old window
# remaining visible after an install was refused used to pass this assertion too.
updated_running() {
    workspace_window && grep -Fq "GET /running?version=$EXPECTED_VERSION HTTP/1.1" /tmp/stub.log
}
if ! until_true 90 "the updated app is running" updated_running; then
    app_log
    stub_log
    pkill -f intentic-desktop 2>/dev/null || true
    echo "==> update smoke FAILED ($failures)" >&2
    exit "$failures"
fi

# 6. Verify that the installed build is current.
# The assertion that closes the loophole in 4: identical bytes would satisfy a hash check too. This one passes
# only if the running app's own version now outranks the manifest, so it declines the update it just took
# instead of taking it again forever. Do not delete a staged update to manufacture the evidence of being current.
sleep 90
if staged_download; then
    fail "the updated app downloaded the same release again — it does not believe it moved"
else
    pass "the updated app reports itself current against the same manifest"
fi

pkill -f intentic-desktop 2>/dev/null || true

echo
if [ "$failures" -eq 0 ]; then
    echo "==> update smoke passed"
else
    echo "==> update smoke FAILED ($failures)" >&2
fi
exit "$failures"
