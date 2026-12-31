#!/usr/bin/env bash
# Nightly hermetic updater drill: build two AppImages with throwaway signing keys and loopback endpoint, then serve a signed update.
# Assert automatic download/verification, banner-triggered install, exact replacement bytes, relaunch and current-version status.
# Override key/endpoint only at build time; runtime overrides would expose test hooks in shipped apps. Never use the release key here.
# Costs two release-profile Tauri builds; released-artifact installation is covered by the separate install smoke tests.
set -euo pipefail
. "$(dirname "$0")/../lib/repo-root.sh"
. "$(dirname "$0")/../lib/buildkit-retry.sh"
. "$(dirname "$0")/../lib/appimage-env.sh"

ROOT="$(repo_root)"
APP="$ROOT/_editor/desktop-app"
CONTEXT="$ROOT/_tools/desktop-smoke"
IMAGE="${DESKTOP_SMOKE_IMAGE:-intentic-desktop-smoke:local}"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# Two versions nothing else could produce, so an artifact from another build cannot be mistaken for one of
# these — and high enough that the app under test can never consider itself newer than the manifest.
FROM_VERSION=9.9.9
TO_VERSION=9.9.10
# Loopback inside the smoke container, where update.sh serves /artifacts. Plain HTTP, which the plugin refuses
# outright unless told — `dangerousInsecureTransportProtocol` below is that permission, and it is set on THESE
# builds and nowhere near a shipped one. Terminating TLS on a throwaway certificate would buy nothing: what
# guards an update is the minisign signature on the artifact, which this tier verifies for real.
ENDPOINT="http://127.0.0.1:8098/latest.json"

echo "==> minting a throwaway signing key"
(cd "$APP" && pnpm exec tauri signer generate --ci -f -p "" -w "$WORK/updater.key" >/dev/null)
# Both files the signer writes are ALREADY base64 — the same encoding tauri.conf.json's committed `pubkey`
# carries, which is why this is read verbatim rather than encoded again.
PUBKEY="$(tr -d '\n' <"$WORK/updater.key.pub")"
export TAURI_SIGNING_PRIVATE_KEY="$(tr -d '\n' <"$WORK/updater.key")"
# The signer prints "Signing without password." and then BLOCKS on a prompt when this is absent — a build that
# hangs rather than one that fails. The same trap build-desktop.sh documents.
export TAURI_SIGNING_PRIVATE_KEY_PASSWORD=""

# The release's second key (src-tauri/src/update/pq.rs), required of the version served: both builds refuse an update
# without its signature, as every shipped app will once the owner's key and cut-over are committed. Made for this run, so
# the drill needs neither that key's seed nor to know whether there is one yet.
echo "==> making a throwaway post-quantum release key"
PQ_KEY="$WORK/release-pq-key.json"
PQ_SEED="$(cd "$ROOT" && pnpm exec bun --conditions=@intentic/src _tools/scripts/release/release-pq-keygen.mjs --out "$PQ_KEY" --from "$TO_VERSION")"

# The app's own pages once, for both builds — `tauri build` would otherwise re-run vue-tsc and vite per pass over
# bytes the first pass already produced, which is the same saving build-desktop.sh makes for the same reason.
bash "$ROOT/_tools/scripts/desktop/stage-desktop-scripts.sh"
# Its workspace dependencies first, as build-desktop.sh does and for its reason: they are read from dist/, and this runner's
# is whatever its last job left. Without @intentic/browser's the pages do not build at all (nightly 51927016070).
echo "==> building the app's workspace dependencies"
(cd "$ROOT" && pnpm turbo run build --filter='@intentic/desktop-app^...')
echo "==> building the app's own pages"
pnpm --filter @intentic/desktop-app build
# The ic CLI both AppImages carry beside the app, once: the drill is about the app replacing itself, and which ic
# rides along says nothing about that, so the two passes share one unstamped build (stage-desktop-ic.sh --bundle).
bash "$ROOT/_tools/scripts/desktop/stage-desktop-ic.sh" --bundle

# Cache prefetches may be paused, but a real setup must still hold the updater. The native test needs this desktop
# image's GTK/WebKit toolchain; the sandbox cannot run it. Stage the sidecar first, as the app's build requires it.
bash "$ROOT/_tools/scripts/desktop/stage-local-files.sh"
INTENTIC_VERSION="$FROM_VERSION" cargo test --manifest-path "$APP/src-tauri/Cargo.toml" --lib \
    scripts::tests::resumable_downloads_can_be_paused_but_setup_still_holds_an_update -- --exact
INTENTIC_VERSION="$FROM_VERSION" cargo test --manifest-path "$APP/src-tauri/Cargo.toml" --lib \
    onboarding::tests::prefetch_stop_
INTENTIC_VERSION="$FROM_VERSION" cargo test --manifest-path "$APP/src-tauri/Cargo.toml" --lib \
    windows::loopback_tests::the_workspace_reports_the_stamped_release_version -- --exact

# The AppImage bundler's environment, the same as build-desktop.sh's (appimage-env.sh says why for each).
appimage_env
appimage_fetch_tools
# The libraries the release's AppImage carries beyond linuxdeploy's choice, so the drill bundles what users get.
LINUX_MEMBERS="$(appimage_linux_config)"

TARGET_DIR="${CARGO_TARGET_DIR:-$APP/src-tauri/target}"

build_at() {
    local version="$1" out="$2"
    echo "==> building the AppImage at v${version}"
    # The app bundles the local-files sidecar and its editor page, just as the release build does. Stamp the
    # sidecar per pass so both versions carry their own binary rather than a stale runner's staged one.
    INTENTIC_VERSION="$version" bash "$ROOT/_tools/scripts/desktop/stage-local-files.sh"
    # INTENTIC_VERSION is what reaches RUST (build.rs); the --config override is what stamps the bundle and is
    # where the two staged inputs go in. Both have to say the same version or the app would compare a manifest
    # against a number its own binary does not carry.
    # As in build-desktop.sh, keep linuxdeploy's diagnostics and retry its packaging step (appimage_build_retrying);
    # a persistent failure still fails the drill.
    appimage_build_retrying "$TARGET_DIR/release/bundle" "AppImage v${version} bundling" \
        env INTENTIC_VERSION="$version" INTENTIC_RELEASE_PQ_KEY_FILE="$PQ_KEY" pnpm --filter @intentic/desktop-app exec tauri build --verbose \
        --config "{\"version\":\"${version}\",\"build\":{\"beforeBuildCommand\":\"\"},\"bundle\":{${LINUX_MEMBERS}},\"plugins\":{\"updater\":{\"pubkey\":\"${PUBKEY}\",\"endpoints\":[\"${ENDPOINT}\"],\"dangerousInsecureTransportProtocol\":true}}}" \
        --bundles appimage || return 1
    cp "$TARGET_DIR"/release/bundle/appimage/*.AppImage "$out"
    chmod +x "$out"
}

rm -rf "$TARGET_DIR/release/bundle"
build_at "$FROM_VERSION" "$WORK/from.AppImage"
rm -rf "$TARGET_DIR/release/bundle"
build_at "$TO_VERSION" "$WORK/to.AppImage"

# The manifest, in exactly the shape build-desktop.sh writes for a real release — the signature is the .sig the
# bundler produced beside the artifact, which is what the app verifies against the pubkey compiled into it.
SIGNATURE="$(cat "$TARGET_DIR"/release/bundle/appimage/*.AppImage.sig)"
cat >"$WORK/latest.json" <<MANIFEST
{
    "version": "${TO_VERSION}",
    "notes": "the update tier's own release",
    "pub_date": "2026-01-01T00:00:00Z",
    "platforms": {
        "linux-x86_64": { "signature": "${SIGNATURE}", "url": "http://127.0.0.1:8098/to.AppImage" }
    }
}
MANIFEST
# Its post-quantum signature, by the script that signs a real release's.
(cd "$ROOT" && RELEASE_PQ_SIGNING_SEED="$PQ_SEED" pnpm exec bun --conditions=@intentic/src _tools/scripts/release/release-pq-sign.mjs desktop "$TO_VERSION" "$WORK/latest.json" --key "$PQ_KEY")

echo "==> building the smoke image"
buildkit_retry docker build -q -t "$IMAGE" "$CONTEXT" >/dev/null

# A name unique per run, for the reason verify-desktop-install.sh spells out: container names are global to the
# daemon, and a fixed one is a name a concurrent job force-removes out from under this one.
CONTAINER="intentic-desktop-update-$(od -An -N6 -tx1 /dev/urandom | tr -d ' \n')"
trap 'docker rm -f "$CONTAINER" >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT

# create + cp + start rather than a bind mount: in CI the daemon is a separate dind service that has never seen
# this job's checkout, so a mount would silently be an empty directory (verify-desktop-install.sh, same note).
docker create --name "$CONTAINER" --entrypoint /usr/local/bin/update.sh "$IMAGE" >/dev/null
docker cp "$WORK/from.AppImage" "$CONTAINER:/artifacts/from.AppImage"
docker cp "$WORK/to.AppImage" "$CONTAINER:/artifacts/to.AppImage"
docker cp "$WORK/latest.json" "$CONTAINER:/artifacts/latest.json"
docker start -a "$CONTAINER"
