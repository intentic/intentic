#!/usr/bin/env bash
# THE BROWSER A CI JOB DRIVES, WHICH IS THE ONE A SANDBOX HAS: our own build of Chromium, at the version and checksum the
# image's browser pack pins, where this checkout's Playwright looks for its own. So a page is tested in what agents and
# people open it in, and a bump of the pack is proved by the jobs of its own pull request.
#
#   install-chromium.sh     prints the folder to name in PLAYWRIGHT_BROWSERS_PATH, which .github/actions/chromium does
#
# Every version has a folder of its own under /ci-cache, which the jobs of a machine share: it is made aside and renamed
# into place whole, so a job never finds half a browser, nor loses the one it runs to a job of another commit. Without
# /ci-cache (a hosted runner) it goes to the job's own temporary folder.
#
# Only jobs that name that folder see it. Never $HOME, which in a job container is /github/home and stays between jobs: a
# browser left there made every later job on that runner run suites it has no libraries for.
set -euo pipefail

. "$(dirname "$0")/../lib/repo-root.sh"
root="$(repo_root)"
pack="$root/_sandbox/sandbox/image-packs/browser.Dockerfile"

pin() {
    local found
    found="$(sed -nE "$1" "$pack")"
    if [ -z "$found" ]; then
        echo "install-chromium: $pack has nothing for $1" >&2
        exit 1
    fi
    printf '%s' "$found"
}
case "$(uname -m)" in
    x86_64) arch=amd64 ;;
    aarch64) arch=arm64 ;;
    *) echo "install-chromium: no Chromium of ours for $(uname -m)" >&2; exit 1 ;;
esac
version="$(pin 's/^ARG CHROMIUM_VERSION=(.+)$/\1/p')"
build="$(pin 's/^ARG CHROMIUM_BUILD=(.+)$/\1/p')"
platform="$(pin "s/^ *$arch\) platform=([a-z0-9-]+); chromium_sha=.*/\1/p")"
sha256="$(pin "s/^ *$arch\) .*chromium_sha=([0-9a-f]{64}) .*/\1/p")"

playwright() { pnpm --dir "$root" --filter @intentic/e2e exec playwright "$@"; }

store="${RUNNER_TEMP:-/tmp}/chromium"
if [ -d /ci-cache ] && [ -w /ci-cache ]; then store=/ci-cache/chromium; fi
mkdir -p "$store"
made="$(mktemp -d "$store/.making-XXXXXX")"
trap 'rm -rf "$made"' EXIT

# chromium-<revision>, by which this checkout's Playwright names the folder it looks in.
revision="$(PLAYWRIGHT_BROWSERS_PATH="$made" playwright install --dry-run chromium | sed -n 's/^ *Install location: *//p' | sed -n 's,^.*/chromium-,,p')"
[ -n "$revision" ] || { echo "install-chromium: Playwright did not say where it looks for Chromium" >&2; exit 1; }
home="$store/$version-$build-$revision"
chrome="chromium-$revision/chrome-$platform/chrome"

if [ ! -x "$home/$chrome" ]; then
    curl -fsSL --retry 5 --retry-all-errors -o "$made/chromium.tar.zst" \
        "https://github.com/intentic/intentic/releases/download/browser-engine/chrome-$version-$build-$platform.tar.zst"
    echo "$sha256  $made/chromium.tar.zst" | sha256sum --check >&2
    shell="chromium_headless_shell-$revision"
    mkdir -p "$made/whole/$(dirname "$chrome")" "$made/whole/$shell/chrome-headless-shell-$platform"
    zstd -q -d --long=26 -c "$made/chromium.tar.zst" | tar -xf - -C "$made/whole/$(dirname "$chrome")" --strip-components=1
    # As in the pack: a launch without a channel asks for the headless shell, which is this browser too.
    ln -s "../../$chrome" "$made/whole/$shell/chrome-headless-shell-$platform/chrome-headless-shell"
    touch "$made/whole/chromium-$revision/INSTALLATION_COMPLETE" "$made/whole/$shell/INSTALLATION_COMPLETE"
    # The small ffmpeg Playwright records a test's video with.
    for attempt in 1 2 3; do
        if PLAYWRIGHT_BROWSERS_PATH="$made/whole" playwright install ffmpeg >&2; then break; fi
        [ "$attempt" -lt 3 ] || exit 1
        sleep "$((attempt * 15))"
    done
    # A job of the same version may have been quicker: then its folder stays.
    mv -T "$made/whole" "$home" 2>/dev/null || [ -x "$home/$chrome" ]
fi

# ci-base has the libraries, so apt is asked only where one is missing. A runner can briefly lose its route to the
# mirrors, which leaves an empty package index: the whole install is tried again.
if ldd "$home/$chrome" | grep "not found" >&2; then
    for attempt in 1 2 3; do
        if playwright install-deps chromium >&2; then break; fi
        [ "$attempt" -lt 3 ] || exit 1
        sleep "$((attempt * 15))"
    done
fi
"$home/$chrome" --version | tee /dev/stderr | grep -qF "Chromium $version"
printf '%s\n' "$home"
