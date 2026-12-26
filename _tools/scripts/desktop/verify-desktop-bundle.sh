#!/usr/bin/env bash
# Inspect installers for byte-identical launcher scripts, intentic:// registration (including Exec %u), and the declared glibc floor.
# Require the bundled intentic-ic CLI under its namespaced filename; a bare ic would pollute the user's PATH.
# Also execute the extracted local-files sidecar's version: AppImage rpath rewriting can leave an otherwise valid bundle unlaunchable.
# Defaults to _editor/desktop-app/dist-bin; archive inspection needs no display, Docker or privileges and covers Windows NSIS too.
set -euo pipefail
SCRIPTS="$(cd "$(dirname "$0")" && pwd)"
. "$(dirname "$0")/../lib/repo-root.sh"
. "$(dirname "$0")/../lib/desktop-artifacts.sh"

ROOT="$(repo_root)"
SOURCE_REL="_site/site/public/scripts"

if [ ! -d "${1:-$ROOT/_editor/desktop-app/dist-bin}" ]; then
    echo "error: no artifact directory at ${1:-$ROOT/_editor/desktop-app/dist-bin} — build first (build-desktop.sh or stage-local-downloads.sh)" >&2
    exit 1
fi
# Absolute, because the extractors run from inside their own output directory.
DIST="$(cd "${1:-$ROOT/_editor/desktop-app/dist-bin}" && pwd)"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

failures=0
checked=0

fail() {
    echo "  ✗ $1" >&2
    failures=$((failures + 1))
}

need() {
    command -v "$1" >/dev/null 2>&1 || {
        echo "error: $1 is required to inspect $2 — install it and re-run." >&2
        exit 1
    }
}

# The scripts as the COMMIT carries them, extracted once — not as they happen to sit in the working tree. The
# runners keep their checkout between jobs (`clean: false`, docs/ops/ci-runner.md) and share the machine with five
# others, so what is on disk can hold an untracked leftover, and it can CHANGE while the six-minute bundle build
# runs: in job 92707727494 the .deb was packed with a cleanup.sh that the .rpm, bundled two seconds later, no
# longer saw — three correct installers, a tree that moved under them, and a failed build. A release ships what the
# commit says, so that is the thing worth asserting; a dirty working tree is the developer's business, not this
# script's. The bundlers now read the commit too (stage-desktop-scripts.sh), which is what turned the two sides
# of this comparison into one source — this reads it back out of the artifact rather than trusting that.
git -C "$ROOT" archive HEAD "$SOURCE_REL" | tar -x -C "$WORK"
SOURCE_SCRIPTS="$WORK/$SOURCE_REL"

# Every script the site ships, by basename. This is the expectation the glob is supposed to satisfy.
mapfile -t EXPECTED < <(find "$SOURCE_SCRIPTS" -maxdepth 1 -type f -printf '%f\n' | sort)
if [ "${#EXPECTED[@]}" -eq 0 ]; then
    echo "error: no scripts committed at $SOURCE_REL — the source of truth is empty, which cannot be right." >&2
    exit 1
fi

# The bundled `scripts/` directory inside an extracted payload. Found rather than hardcoded: each bundler lays
# resources out under its own prefix (/usr/lib/<product>/ for deb and rpm, an AppDir root, $INSTDIR for nsis),
# and pinning four paths here would make this script the next thing that breaks when a bundler moves one.
find_scripts_dir() {
    find "$1" -type d -name scripts -exec test -e '{}/connect.sh' ';' -print -quit
}

# The comparison itself: present, and identical. Applied to whatever an extractor produced.
compare_scripts() {
    local label="$1" root="$2" dir
    dir="$(find_scripts_dir "$root")"
    if [ -z "$dir" ]; then
        fail "$label: no bundled scripts/ directory (looked for one containing connect.sh)"
        return
    fi
    local problems=0
    for name in "${EXPECTED[@]}"; do
        if [ ! -f "$dir/$name" ]; then
            fail "$label: $name did not ship"
            problems=$((problems + 1))
        elif ! cmp -s "$SOURCE_SCRIPTS/$name" "$dir/$name"; then
            fail "$label: $name differs from the committed $SOURCE_REL/$name"
            problems=$((problems + 1))
        fi
    done
    # A file in the bundle that the commit does not carry means the bundler read something other than the
    # staged copy — the app would spawn a script nobody can review at its source path.
    while IFS= read -r name; do
        if [[ ! -f "$SOURCE_SCRIPTS/$name" || -L "$SOURCE_SCRIPTS/$name" ]]; then
            fail "$label: stale $name is bundled but is not committed at $SOURCE_REL"
            problems=$((problems + 1))
        fi
    done < <(find "$dir" -maxdepth 1 -type f -printf '%f\n')
    if [ "$problems" -eq 0 ]; then
        echo "  ✓ $label: all ${#EXPECTED[@]} scripts present and identical"
    fi
}

# The deep-link scheme, as the installed desktop entry declares it. Absent ⇒ the OS routes `intentic://` nowhere
# and every link into the app is dead.
compare_desktop_entry() {
    local label="$1" root="$2" entry
    # The app's own entry, not Intentic Browser's (check_browser_entry).
    entry="$(find "$root" -type f -name '*.desktop' ! -name intentic-browser.desktop -print -quit)"
    if [ -z "$entry" ]; then
        fail "$label: no .desktop entry in the payload"
        return
    fi
    if grep -q '^MimeType=.*x-scheme-handler/intentic' "$entry"; then
        echo "  ✓ $label: $(basename "$entry") registers x-scheme-handler/intentic"
    else
        fail "$label: $(basename "$entry") does not register x-scheme-handler/intentic — deep links would not route"
    fi
    # The url has to survive the launch as well as reach the right binary. A handler entry whose Exec carries no
    # %u/%U is started with an EMPTY argv (desktop-entry spec, "The Exec key"), which is indistinguishable from a
    # user opening the app from the menu — the link is not delivered anywhere, it stops existing.
    if grep -qE '^Exec=.*%[uU]([[:space:]]|$)' "$entry"; then
        echo "  ✓ $label: $(basename "$entry") passes the url to the app (%u)"
    else
        fail "$label: $(basename "$entry") has no %u in Exec — the OS would start the app without the link"
    fi
}

# Intentic Browser's entry, the packages' second (src-tauri/linux/intentic-browser.desktop): its icon travels with it, it
# opens the browser, and it lists no web link, since a desktop may make a program that does the default browser unasked.
check_browser_entry() {
    local label="$1" root="$2" entry
    entry="$root/usr/share/applications/intentic-browser.desktop"
    if [ ! -f "$entry" ] || ! grep -q '^Exec=intentic-desktop --browser %u$' "$entry"; then
        fail "$label: no Intentic Browser entry that opens the browser"
    elif [ ! -f "$root/usr/share/icons/hicolor/256x256/apps/intentic-browser.png" ]; then
        fail "$label: Intentic Browser has no icon"
    elif grep -q '^MimeType=' "$entry"; then
        fail "$label: Intentic Browser lists types, so installing it could take a person's default browser"
    else
        echo "  ✓ $label: Intentic Browser has an entry and an icon of its own"
    fi
}

# The ic CLI, beside the app as intentic-ic. Looked for beside the other sidecar, intentic-files, because the bundlers put every
# `externalBin` in the one folder they put the app's own binary in (/usr/bin, the AppDir's usr/bin, $INSTDIR), and a
# hardcoded path per bundler is the next thing to break when one moves.
check_ic() {
    local label="$1" root="$2" ic="$3" sidecar="$4" found dir where
    found="$(find "$root" -type f -name "$sidecar" -print -quit)"
    if [ -z "$found" ]; then
        fail "$label: no $sidecar in the payload, so no app folder to look for $ic in"
        return
    fi
    dir="$(dirname "$found")"
    where="${dir#"$root"}"
    where="${where#/}"
    if [ ! -f "$dir/$ic" ]; then
        fail "$label: $ic did not ship beside the app (${where:-.}) — every setup would download it from GitHub again"
    elif [ "${ic%.exe}" = "$ic" ] && [ ! -x "$dir/$ic" ]; then
        fail "$label: $ic shipped without its executable bit (${where:-.}/$ic)"
    elif [ -e "$dir/${ic#intentic-}" ]; then
        fail "$label: a bare ${ic#intentic-} ships beside the app (${where:-.}) — on Linux that is on every PATH, ahead of the ic the machine agent keeps current"
    else
        echo "  ✓ $label: $ic beside the app (${where:-.})"
    fi
}

# The local files sidecar, started out of one extracted Linux payload (class 5 above). A missing one is check_ic's
# to report, so it is not failed twice. Bundles are built for the host they are built on, so a host that cannot
# run an x86_64 Linux binary says it did not look rather than passing a sidecar nobody started.
check_sidecar_runs() {
    local label="$1" root="$2" found out status
    found="$(find "$root" -type f -name intentic-files -print -quit)"
    if [ -z "$found" ]; then
        return
    fi
    if [ "$(uname -s)-$(uname -m)" != "Linux-x86_64" ]; then
        echo "    ($label: intentic-files not started, this host cannot run an x86_64 Linux binary)"
        return
    fi
    status=0
    out="$(timeout 30 "$found" version 2>&1)" || status=$?
    if [ "$status" -eq 0 ]; then
        echo "  ✓ $label: intentic-files starts (version ${out})"
    else
        fail "$label: intentic-files does not start (exit $status${out:+: $out}), so the app could not open a local folder"
    fi
}

# The program Intentic Browser's windows are in, where this build was given one: whole, able to run, and without the engine,
# which each computer fetches (engine.json).
check_browser_program() {
    local label="$1" root="$2" dir
    [ -n "${INTENTIC_BROWSER_PROGRAM:-}" ] || return 0
    dir="$(dirname "$(find "$root" -type f -path '*/browser-engine/intentic-browser' -print -quit)")"
    if [ ! -x "$dir/intentic-browser" ]; then
        fail "$label: the program Intentic Browser's windows are in did not ship, or not as one that runs"
    elif ! grep -q '"sha256": *"[0-9a-f]\{64\}"' "$dir/engine.json"; then
        fail "$label: no engine.json that names an engine beside the program Intentic Browser's windows are in"
    elif [ -n "$(find "$root" -name libcef.so -print -quit)" ]; then
        fail "$label: carries Intentic Browser's engine, which is fetched"
    # In the deb it needs a profile of its own, or Ubuntu gives its pages no sandbox and it does not start (linux/apparmor).
    elif [ "$label" = deb ] && ! grep -q "^profile .* ${dir#"$root"}/intentic-browser " "$root/etc/apparmor.d/intentic-desktop"; then
        fail "deb: no AppArmor profile for ${dir#"$root"}/intentic-browser"
    else
        echo "  ✓ $label: Intentic Browser's program, and the engine it goes with named beside it"
    fi
}

# The floor, over one extracted Linux payload and, for a package, over the metadata the bundler wrote into it.
check_glibc_floor() {
    need objdump "the Linux binaries' glibc symbol versions"
    need node "the glibc floor"
    if ! node "$SCRIPTS/glibc-floor.mjs" "$@"; then
        failures=$((failures + 1))
    fi
}

check_deb() {
    local deb="$1" out="$WORK/deb"
    need dpkg-deb "the .deb"
    mkdir -p "$out"
    dpkg-deb --fsys-tarfile "$deb" | tar -x -C "$out"
    compare_scripts "deb" "$out"
    compare_desktop_entry "deb" "$out"
    check_browser_entry "deb" "$out"
    check_ic "deb" "$out" intentic-ic intentic-files
    check_sidecar_runs "deb" "$out"
    check_browser_program "deb" "$out"
    check_glibc_floor "deb" "$out" "$deb"
    checked=$((checked + 1))
}

check_rpm() {
    local rpm="$1" out="$WORK/rpm"
    # rpm2archive, not rpm2cpio: on the rpm tauri writes, rpm2cpio emits the COMPLETE payload and then exits 1
    # anyway (the package is sound — `rpm -K` verifies both digests and `rpm -i` installs it), which under
    # `pipefail` aborted this script with nothing printed. rpm2archive ships in the same `rpm` package, is what
    # upstream points at now, and needs no cpio.
    need rpm2archive "the .rpm"
    mkdir -p "$out"
    rpm2archive -n <"$rpm" | tar -x -C "$out"
    compare_scripts "rpm" "$out"
    compare_desktop_entry "rpm" "$out"
    check_browser_entry "rpm" "$out"
    check_ic "rpm" "$out" intentic-ic intentic-files
    check_sidecar_runs "rpm" "$out"
    check_browser_program "rpm" "$out"
    check_glibc_floor "rpm" "$out" "$rpm"
    checked=$((checked + 1))
}

# A bundled library whose partner linuxdeploy leaves to the host must bring the partner along: the host's can be older
# than the one it was built against. libgcrypt.so.20 from Debian 13 needs libgpg-error 1.49, and Ubuntu 24.04 has 1.47,
# so the 1.437.0 AppImage, which bundled the one and not the other, did not start there at all (appimage-env.sh,
# appimage_linux_config). Pairs are "bundled|partner", both looked for in the AppDir's usr/lib.
APPIMAGE_LIBRARY_PAIRS=("libgcrypt.so.20|libgpg-error.so.0")

check_appimage_library_pairs() {
    local label="$1" root="$2" pair bundled partner
    for pair in "${APPIMAGE_LIBRARY_PAIRS[@]}"; do
        bundled="${pair%%|*}"
        partner="${pair##*|}"
        [ -e "$root/squashfs-root/usr/lib/$bundled" ] || continue
        if [ -e "$root/squashfs-root/usr/lib/$partner" ]; then
            echo "  ✓ $label: $bundled travels with its own $partner"
        else
            fail "$label: bundles $bundled without $partner, so a host with an older $partner (Ubuntu 24.04) cannot start it"
        fi
    done
}

check_appimage() {
    local image="$1" out="$WORK/appimage"
    mkdir -p "$out"
    # --appimage-extract is the runtime's own self-extract; it needs no FUSE, which CI containers do not have.
    chmod +x "$image"
    (cd "$out" && "$image" --appimage-extract >/dev/null)
    compare_scripts "appimage" "$out"
    # NOTE: the AppImage's .desktop entry is what its runtime integration reads, but nothing installs it — the
    # app registers the scheme itself at startup (lib.rs). The entry is still asserted: it is what a desktop
    # integrator (appimaged, Gear Lever) would install, and the runtime registration is the fallback, not the plan.
    compare_desktop_entry "appimage" "$out"
    check_ic "appimage" "$out" intentic-ic intentic-files
    check_sidecar_runs "appimage" "$out"
    check_browser_program "appimage" "$out"
    check_glibc_floor "appimage" "$out"
    check_appimage_library_pairs "appimage" "$out"
    checked=$((checked + 1))
}

check_nsis() {
    local label="${2:-nsis}" exe="$1" out="$WORK/${2:-nsis}"
    need 7z "the NSIS installer"
    mkdir -p "$out"
    # NSIS installers are a readable archive format to 7z. This is the only look inside the Windows artifact
    # anything in this pipeline gets: it is cross-built by cargo-xwin on a Linux runner and, until a Windows
    # runner exists, never executed before a user runs it.
    7z x -o"$out" -y "$exe" >/dev/null
    compare_scripts "$label" "$out"
    check_ic "$label" "$out" intentic-ic.exe intentic-files.exe
    # "Open with Intentic" in Windows 11's own menu: the DLL beside the app (tauri.windows.conf.json), which the
    # installer's hooks hand to regsvr32. Missing, every install falls back to the classic entry and says nothing.
    if [ -z "$(find "$out" -maxdepth 2 -type f -name intentic_explorer_menu.dll -print -quit)" ]; then
        fail "$label: intentic_explorer_menu.dll did not ship"
    else
        echo "  ✓ $label: explorer menu DLL present"
    fi
    # Intentic Browser's icon, which its Start menu shortcut and its taskbar button name by path (installer-hooks.nsh).
    if [ -z "$(find "$out" -maxdepth 2 -type f -name browser.ico -print -quit)" ]; then
        fail "$label: browser.ico did not ship, so Intentic Browser's shortcut has no icon"
    else
        echo "  ✓ $label: browser.ico present"
    fi
    # `intentic .` in a terminal: the two launchers in bin/ (tauri.windows.conf.json), the folder the installer's hooks
    # put on the user's PATH. Missing, the hooks still add the folder and the command is not there.
    local launcher
    for launcher in intentic intentic.cmd; do
        if [ -z "$(find "$out" -maxdepth 3 -type f -path "*/bin/$launcher" -print -quit)" ]; then
            fail "$label: the terminal command's bin/$launcher did not ship"
        else
            echo "  ✓ $label: bin/$launcher present"
        fi
    done
    # The release-signed package ships only when this build could sign it (stage-local-files.sh); a signing build
    # without it means WINDOWS_SIGN_PUBLISHER was not given, and users meet a UAC prompt instead of nothing.
    if [ -n "${WINDOWS_SIGN_TOOL:-}" ] && [ -z "$(find "$out" -maxdepth 2 -type f -name intentic-explorer-menu.msix -print -quit)" ]; then
        fail "$label: signing build without the signed intentic-explorer-menu.msix (set WINDOWS_SIGN_PUBLISHER)"
    fi
    # No .desktop file on Windows — the scheme is a registry key the installer writes at install time, which is
    # only observable by installing. That assertion lives in @intentic/desktop-smoke-windows, which installs
    # this same artifact on a real Windows session and reads the key back before the app has ever run.
    check_signature "$exe"
    checked=$((checked + 1))
}

# The Microsoft Store's installer (build-desktop.sh, build_store_installer): everything the ordinary one is held to, and the
# two things that make it the Store's. WebView2 travels inside it, since the Store refuses an installer that downloads; and
# the app is the ordinary installer's own, byte for byte, which is the one Windows installed and ran (windows-verify).
check_msstore() {
    local exe="$1" regular="$2"
    check_nsis "$exe" msstore
    if [ -z "$(find "$WORK/msstore" -type f -iname 'MicrosoftEdgeWebView2RuntimeInstaller*.exe' -size +50M -print -quit)" ]; then
        fail "msstore: WebView2 is not inside, so the Store would refuse it as a downloader"
    else
        echo "  ✓ msstore: WebView2 travels inside"
    fi
    if [ -z "$regular" ]; then
        return
    fi
    local name
    for name in intentic-desktop.exe intentic-files.exe intentic-ic.exe; do
        if cmp -s "$WORK/nsis/$name" "$WORK/msstore/$name"; then
            echo "  ✓ msstore: $name is the ordinary installer's"
        else
            fail "msstore: $name differs from the one in $(basename "$regular"), which is the one that was tested"
        fi
    done
}

# THE SIGNATURE, WHEN THIS BUILD WAS MEANT TO MAKE ONE.
#
# "Windows protected your PC" is what a user meets when nothing we ship carries a publisher identity, and the
# only cure is an Authenticode signature (sign-windows.sh, docs/ops/windows-code-signing.md). A release that was
# configured to sign and produced an unsigned installer anyway is the one failure mode worth failing a build
# over — it looks exactly like a release that worked, right up until it is in front of somebody.
#
# Nothing at all when signing is not configured: that is every developer build and every non-release CI run,
# and the honest answer there is the one the signer already prints.
check_signature() {
    local exe="$1"
    if [ -z "${WINDOWS_SIGN_TOOL:-}" ]; then
        echo "    (unsigned build — WINDOWS_SIGN_TOOL is not set)"
        return 0
    fi
    if bash "$SCRIPTS/../build/sign-windows.sh" --check "$exe"; then
        echo "    signed"
        return 0
    fi
    echo "error: $(basename "$exe") carries no Authenticode signature, but WINDOWS_SIGN_TOOL=${WINDOWS_SIGN_TOOL} says this build signs. Windows will warn about it." >&2
    failures=$((failures + 1))
}

echo "==> verifying desktop bundles in ${DIST#"$ROOT"/}"
echo "    against the ${#EXPECTED[@]} scripts committed at $SOURCE_REL ($(git -C "$ROOT" rev-parse --short HEAD))"

# Found by kind rather than by name: the version in each file name belongs to the build being verified, which
# is not something this script is told. `if` rather than `[ -n … ] && check_…`: under `set -e` a trailing
# AND-list whose test is false exits the script non-zero, so an absent Windows artifact — the normal state of
# a --linux-only build — would read as a verification failure.
deb="$(desktop_artifact "$DIST" deb)"
rpm="$(desktop_artifact "$DIST" rpm)"
appimage="$(desktop_artifact "$DIST" appimage)"
nsis="$(desktop_artifact "$DIST" nsis)"
msstore="$(desktop_artifact "$DIST" msstore)"
if [ -n "$deb" ]; then check_deb "$deb"; fi
if [ -n "$rpm" ]; then check_rpm "$rpm"; fi
if [ -n "$appimage" ]; then check_appimage "$appimage"; fi
if [ -n "$nsis" ]; then check_nsis "$nsis"; fi
if [ -n "$msstore" ]; then check_msstore "$msstore" "$nsis"; fi

if [ "$checked" -eq 0 ]; then
    echo "error: no known artifacts in $DIST (expected $(desktop_artifact_glob deb) / $(desktop_artifact_glob rpm) / $(desktop_artifact_glob appimage) / $(desktop_artifact_glob nsis))" >&2
    exit 1
fi

if [ "$failures" -gt 0 ]; then
    echo
    echo "==> $failures problem(s) across $checked bundle(s)" >&2
    exit 1
fi
echo "==> $checked bundle(s) verified"
