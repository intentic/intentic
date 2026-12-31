#!/usr/bin/env bash
# Build Linux bundles and cross-build Windows NSIS on Linux; place artifacts for publication in _editor/desktop-app/dist-bin/.
# Missing tools install through the fallback below. TAURI_SIGNING_PRIVATE_KEY (optional _PASSWORD) enables signatures/updater metadata.
# Without the signing key, installers build but auto-update assets are skipped; the public key is committed in tauri.conf.json.
# POSTHOG_HOST/KEY are baked into native app pages at build time; unset keys disable their analytics. The hosted workspace SPA is separate.
set -euo pipefail

VERSION="${1:?usage: build-desktop.sh <version> [--linux-only|--windows-only|--windows-prebuilt <dir>|--assemble <windows-dir>]}"
. "$(dirname "$0")/../lib/repo-root.sh"
. "$(dirname "$0")/../lib/desktop-artifacts.sh"
. "$(dirname "$0")/../lib/appimage-env.sh"
# --linux-only/--windows-only build one platform; --windows-prebuilt stages tested NSIS bytes while building Linux.
# --assemble <windows-dir> builds nothing: Linux inputs already reside in dist-bin, which this mode must not empty.
# The caller must clear dist-bin before downloading this release's inputs, or stale bundles can be verified and published with them.
# Write latest.json only when both platforms are present, so updater metadata never points at an installer the run did not produce.
LINUX_ONLY=0
WINDOWS_ONLY=0
ASSEMBLE=0
WINDOWS_PREBUILT=""
case "${2:-}" in
    --linux-only) LINUX_ONLY=1 ;;
    --windows-only) WINDOWS_ONLY=1 ;;
    --windows-prebuilt)
        WINDOWS_PREBUILT="${3:?usage: build-desktop.sh <version> --windows-prebuilt <dir>}"
        ;;
    --assemble)
        ASSEMBLE=1
        WINDOWS_PREBUILT="${3:?usage: build-desktop.sh <version> --assemble <windows-dir>}"
        ;;
    "") ;;
    *)
        echo "error: unknown flag '${2}' (expected --linux-only, --windows-only, --windows-prebuilt <dir>, or --assemble <windows-dir>)" >&2
        exit 2
        ;;
esac
# What this build's artifacts are called (desktop-artifacts.sh) — resolved once, here, so the collect and
# the manifest below cannot drift from each other or from what the release attaches.
NSIS_NAME="$(desktop_artifact_name nsis "$VERSION")"
STORE_NAME="$(desktop_artifact_name msstore "$VERSION")"
APPIMAGE_NAME="$(desktop_artifact_name appimage "$VERSION")"
DEB_NAME="$(desktop_artifact_name deb "$VERSION")"
RPM_NAME="$(desktop_artifact_name rpm "$VERSION")"
# A prebuilt candidate is looked for by its EXACT versioned name, not by whatever installer happens to be in
# that directory. It was built by an earlier job at a version this run was told to release, so a name that does
# not match means the two disagree about what is being released — and staging it anyway would attach an
# installer whose contents claim one version under a file name promising another.
if [ -n "$WINDOWS_PREBUILT" ] && [ ! -f "$WINDOWS_PREBUILT/$NSIS_NAME" ]; then
    echo "error: no $NSIS_NAME in $WINDOWS_PREBUILT — the tested candidate is missing, or was built at a different version" >&2
    exit 2
fi
# The Microsoft Store's installer, which only a release has a use for: 0.0.0 is not submitted anywhere.
STORE=0
if [ "$VERSION" != "0.0.0" ]; then
    STORE=1
fi
if [ -n "$WINDOWS_PREBUILT" ] && [ "$STORE" -eq 1 ] && [ ! -f "$WINDOWS_PREBUILT/$STORE_NAME" ]; then
    echo "error: no $STORE_NAME in $WINDOWS_PREBUILT — the Microsoft Store's installer is missing, or was built at a different version" >&2
    exit 2
fi
# A RELEASE WITHOUT THE SIGNING KEY IS A RELEASE NOBODY CAN BE UPDATED TO, and it used to be a line of output.
#
# The tail of this script skips the .sig files and latest.json when TAURI_SIGNING_PRIVATE_KEY is unset, prints
# "no auto-update for this release", and exits 0. That is exactly right for the CI and nightly builds,
# which pass 0.0.0 and exist to prove the bundles install — and it is how every release up to and including
# v1.213.0 shipped with a 404 where its manifest should be. No copy in the wild was ever offered an update, the
# app said "it installs the next time you quit" over the top of it, and the pipeline passed throughout.
#
# A version that is not the 0.0.0 sentinel is a release. Refuse it here, before several minutes of building,
# rather than announcing it afterwards.
if [ "$VERSION" != "0.0.0" ] && [ -z "${TAURI_SIGNING_PRIVATE_KEY:-}" ]; then
    echo "error: releasing v${VERSION} with no TAURI_SIGNING_PRIVATE_KEY — the build would publish installers with no latest.json, and no copy of the app could ever update itself onto them. Set the secret, or build at 0.0.0 to verify the bundles without releasing." >&2
    exit 2
fi

ROOT="$(repo_root)"
# The program Intentic Browser's windows are in on Linux, and engine.json, which names the engine this version of the app
# fetches for it: the folder the two are in, as browser-program.yml makes it. Without one the app goes out as it does for
# a computer with no engine, and its browser is drawn by WebKitGTK.
BROWSER_PROGRAM="${INTENTIC_BROWSER_PROGRAM:-}"
if [ -n "$BROWSER_PROGRAM" ]; then
    BROWSER_PROGRAM="$(cd "$ROOT" && cd "$BROWSER_PROGRAM" && pwd)"
    for name in intentic-browser engine.json; do
        if [ ! -f "$BROWSER_PROGRAM/$name" ]; then
            echo "error: no $name in $BROWSER_PROGRAM (INTENTIC_BROWSER_PROGRAM)" >&2
            exit 2
        fi
    done
    # Artifacts keep no file modes.
    chmod +x "$BROWSER_PROGRAM/intentic-browser"
fi
APP="$ROOT/_editor/desktop-app"
TAURI_DIR="$APP/src-tauri"
OUT="$APP/dist-bin"
# Where the updater fetches an installer FROM: the GitHub Release for this exact version, so a manifest always
# points at the build it describes.
DOWNLOADS="https://github.com/intentic/intentic/releases/download/v${VERSION}"

echo "==> desktop release build v${VERSION}"

# The assemble path builds nothing, so it wants none of the toolchain below — it validates that the
# linux-build job's artifact is actually in place (by exact versioned name, same reasoning as the Windows
# candidate check above: a name that does not match means two jobs disagree about what is being released),
# stages the Windows candidate, and falls through to the manifest + checksums + verification tail.
if [ "$ASSEMBLE" -eq 1 ]; then
    for name in "$APPIMAGE_NAME" "$DEB_NAME" "$RPM_NAME"; do
        if [ ! -f "$ROOT/_editor/desktop-app/dist-bin/$name" ]; then
            echo "error: no $name in dist-bin — the linux-build artifact is missing, or was built at a different version" >&2
            exit 2
        fi
    done
    # Actions artifacts do not preserve file modes, and the verification at the end of this script EXECUTES
    # the AppImage (--appimage-extract, its runtime's own self-extract). Harmless to users — the download
    # surfaces chmod what they fetch — fatal to the verifier without this.
    chmod +x "$ROOT/_editor/desktop-app/dist-bin/$APPIMAGE_NAME"
fi

# A Nix toolchain cannot build a Linux bundle users can start (appimage-env.sh says why): refused before the fallback
# below apt-installs a gigabyte of Debian build inputs only for the bundle step to refuse it later.
if [ "$WINDOWS_ONLY" -eq 0 ] && [ "$ASSEMBLE" -eq 0 ]; then
    appimage_refuse_nix_toolchain || exit 1
fi
# Idempotent root toolchain fallback; CI's _tools/ci-desktop image already provides these tools.
# xdg-utils and file are AppImage bundle inputs, even when compilation succeeds without them.
# p7zip-full/rpm make installer inspection unconditional; missing verification tools must not turn an unopened bundle into a pass.
if [ "$ASSEMBLE" -eq 0 ] &&
    { ! command -v makensis >/dev/null 2>&1 || ! command -v xdg-mime >/dev/null 2>&1 ||
        ! command -v file >/dev/null 2>&1 ||
        ! command -v 7z >/dev/null 2>&1 || ! command -v rpm2archive >/dev/null 2>&1 ||
        ! dpkg -s libwebkit2gtk-4.1-dev >/dev/null 2>&1; }; then
    echo "==> installing system build deps"
    apt-get update -qq
    apt-get install -y -qq --no-install-recommends \
        libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev patchelf \
        build-essential libssl-dev pkg-config nsis lld llvm clang xdg-utils file \
        p7zip-full rpm
fi
# Make an already-installed toolchain visible BEFORE deciding to install one. This probe used to run first and
# the env file was sourced after it, so it could never see the cargo that rustup had put in $CARGO_HOME/bin —
# whose bin/ is not on a fresh job's PATH — and every run re-downloaded a toolchain it already had (41s, "info:
# downloading 3 components", release job 15686372011).
if [ -f "${CARGO_HOME:-$HOME/.cargo}/env" ]; then
    # shellcheck disable=SC1091
    source "${CARGO_HOME:-$HOME/.cargo}/env"
fi
if [ "$ASSEMBLE" -eq 0 ] && ! command -v cargo >/dev/null 2>&1; then
    echo "==> installing rust"
    # rustup-init pinned by version and checksum, as in _tools/ci-desktop/Dockerfile — bump the two together.
    case "$(uname -m)" in
        x86_64) rustup_triple=x86_64-unknown-linux-gnu rustup_sha=b1c8cb14e30889e7e2999e6b69e62d9e9b9ffc0f4df8180564d306d9680e6c55 ;;
        aarch64) rustup_triple=aarch64-unknown-linux-gnu rustup_sha=9f608c142e0e38a78957d0661ba1dfaf0b6fb37184cfaa4b9a0aa57af6184282 ;;
        *) echo "error: no pinned rustup-init for $(uname -m); install rust and re-run" >&2; exit 1 ;;
    esac
    rustup_init="$(mktemp -d)/rustup-init"
    curl --proto '=https' --tlsv1.2 -fsSL "https://static.rust-lang.org/rustup/archive/1.29.3/$rustup_triple/rustup-init" -o "$rustup_init"
    echo "$rustup_sha  $rustup_init" | sha256sum -c -
    chmod +x "$rustup_init"
    "$rustup_init" -y --default-toolchain stable --profile minimal
    rm -rf "$(dirname "$rustup_init")"
    # shellcheck disable=SC1091
    source "${CARGO_HOME:-$HOME/.cargo}/env"
fi
if [ "$LINUX_ONLY" -eq 0 ] && [ -z "$WINDOWS_PREBUILT" ]; then
    rustup target add x86_64-pc-windows-msvc >/dev/null
    if ! command -v cargo-xwin >/dev/null 2>&1; then
        echo "==> installing cargo-xwin"
        cargo install --locked cargo-xwin
    fi
fi

# Assembling starts from the artifacts already in $OUT, so it is the one mode that must NOT empty it.
if [ "$ASSEMBLE" -eq 0 ]; then
    rm -rf "$OUT"
fi
mkdir -p "$OUT"
cd "$APP"

if [ "$ASSEMBLE" -eq 0 ]; then
    # The scripts the installers carry, taken from the COMMIT (stage-desktop-scripts.sh says why). Called here
    # rather than left to the app's own `build` script, because the line below switches beforeBuildCommand off
    # for both bundle passes — and a release that stages nothing would bundle a directory that is empty or a
    # release older than this build.
    bash "$ROOT/_tools/scripts/desktop/stage-desktop-scripts.sh"
    # The local files sidecar for every target this run bundles, and the ONLYOFFICE page it serves
    # (stage-local-files.sh): tauri-build refuses to bundle an `externalBin` that is not there.
    if [ "$WINDOWS_ONLY" -eq 1 ]; then
        INTENTIC_VERSION="$VERSION" bash "$ROOT/_tools/scripts/desktop/stage-local-files.sh" x86_64-pc-windows-msvc
    elif [ "$LINUX_ONLY" -eq 1 ]; then
        # No Windows bundle, so no Windows sidecar: compiling one fetches bun's Windows runtime, a download
        # desktop-verify should not need.
        INTENTIC_VERSION="$VERSION" bash "$ROOT/_tools/scripts/desktop/stage-local-files.sh" "$(rustc -vV | sed -n 's/^host: //p')"
    else
        INTENTIC_VERSION="$VERSION" bash "$ROOT/_tools/scripts/desktop/stage-local-files.sh" "$(rustc -vV | sed -n 's/^host: //p')" x86_64-pc-windows-msvc
    fi
    # The ic CLI the installers put beside the app (tauri.conf.json's second `externalBin`), for exactly the targets
    # this run bundles. A release stages the very binaries it attaches for the shims to download, which build-ic.sh
    # already wrote into _hosts/ic/dist-bin at this version (release.yml's ic-build artifact) and which this never
    # rebuilds; any other build reuses a fresh one there or builds it. stage-desktop-ic.sh has the rules.
    ic_mode=(--bundle)
    if [ "$VERSION" != "0.0.0" ]; then
        ic_mode=(--release "$VERSION")
    fi
    ic_triples=()
    if [ "$WINDOWS_ONLY" -eq 0 ]; then
        ic_triples+=("$(rustc -vV | sed -n 's/^host: //p')")
    fi
    if [ "$LINUX_ONLY" -eq 0 ] && [ -z "$WINDOWS_PREBUILT" ]; then
        ic_triples+=(x86_64-pc-windows-msvc)
    fi
    if [ "${#ic_triples[@]}" -gt 0 ]; then
        bash "$ROOT/_tools/scripts/desktop/stage-desktop-ic.sh" "${ic_mode[@]}" "${ic_triples[@]}"
    fi
    # The app's own pages, once. tauri.conf.json's beforeBuildCommand would build them per `tauri build` invocation, and
    # this script invokes tauri twice against ONE frontendDist — so the Windows pass re-ran vue-tsc + vite over
    # bytes the Linux pass had already produced (34s + 14s, release job 15686372011). Built here instead, and
    # switched off in the config below for both passes; an empty beforeBuildCommand is how tauri is told to skip it.
    # Its workspace dependencies FIRST: their package.json `types` point at dist/, so vue-tsc reads whatever dist/ the
    # checkout holds — and the desktop runners keep their checkout between runs (clean: false), so a schema added since
    # the last build reads as "no exported member" (desktop-verify, run 38403991753). Turbo replays verify-core's cache.
    echo "==> building the app's workspace dependencies"
    pnpm turbo run build --filter='@intentic/desktop-app^...'
    echo "==> building the app's own pages"
    pnpm --filter @intentic/desktop-app build
fi

# THE VERSION, INTO THE BINARY ITSELF. The `--config` override below stamps the installer and the updater
# manifest, and reaches Rust not at all — CARGO_PKG_VERSION is Cargo.toml's `0.0.0` in every build this repo
# cuts. src-tauri/build.rs turns this variable into `INTENTIC_VERSION`, which is what the app reports as its
# own version and, more importantly, what it pins its `ic` download to: an app that fetches
# `releases/latest` runs a CLI from a different release than its own bundled scripts, and the two then
# disagree about a protocol neither of them mentions out loud.
export INTENTIC_VERSION="$VERSION"
# What is built here ships, so it holds updates to the committed key: the override is the updater drill's (build.rs).
unset INTENTIC_RELEASE_PQ_KEY_FILE

# A configured pubkey + createUpdaterArtifacts makes `tauri build` demand the private key — so when the CI
# variable is absent, updater artifacts must be switched off for the build to succeed at all.
NO_BEFORE_BUILD='"build":{"beforeBuildCommand":""}'
BUNDLE_MEMBERS=""
if [ -z "${TAURI_SIGNING_PRIVATE_KEY:-}" ]; then
    BUNDLE_MEMBERS='"createUpdaterArtifacts":false'
fi
# The override with $1 (more members of `bundle`, or nothing) added. Tauri merges it into tauri.conf.json.
config_with() {
    local members="$BUNDLE_MEMBERS" bundle=""
    if [ -n "${1:-}" ]; then
        members="${members:+$members,}$1"
    fi
    if [ -n "$members" ]; then
        bundle=",\"bundle\":{$members}"
    fi
    printf '{"version":"%s",%s%s}' "$VERSION" "$NO_BEFORE_BUILD" "$bundle"
}
CONFIG="$(config_with)"
LINUX_CONFIG="$CONFIG"

# The AppImage bundler runs linuxdeploy, which needs a self-extract instead of FUSE, no strip, and the system
# patchelf rather than its own (appimage-env.sh says why for each). Only the Linux pass below runs it, and only it
# carries the libraries the AppImage must bundle beyond linuxdeploy's own choice (appimage_linux_config).
if [ "$WINDOWS_ONLY" -eq 0 ] && [ "$ASSEMBLE" -eq 0 ]; then
    appimage_env
    appimage_fetch_tools
    linux_members="$(appimage_linux_config)" || exit 1
    if [ -n "$BROWSER_PROGRAM" ]; then
        linux_members="$linux_members,\"resources\":{\"$BROWSER_PROGRAM/intentic-browser\":\"browser-engine/intentic-browser\",\"$BROWSER_PROGRAM/engine.json\":\"browser-engine/engine.json\"}"
    fi
    LINUX_CONFIG="$(config_with "$linux_members")"
fi

# The signing key carries no password, and the signer WAITS FOR ONE unless it is told that in the environment:
# with the variable unset it prints "Signing without password." and then blocks on a prompt no CI job can
# answer, which is a release that hangs rather than one that fails. Defaulted rather than assigned, so a key
# that does have a password still signs with it.
export TAURI_SIGNING_PRIVATE_KEY_PASSWORD="${TAURI_SIGNING_PRIVATE_KEY_PASSWORD:-}"

# Stale bundles from a previous (cached) build would make the glob-copies below ambiguous.
# Both CI jobs that run this set CARGO_TARGET_DIR to the shared /ci-cache store, and cargo puts the bundles
# under THAT — so the src-tauri/target spelling cleaned nothing and the copies below looked for artifacts in a
# directory the build never wrote to.
TARGET_DIR="${CARGO_TARGET_DIR:-$TAURI_DIR/target}"
LINUX_BUNDLES="$TARGET_DIR/release/bundle"
WIN_BUNDLES="$TARGET_DIR/x86_64-pc-windows-msvc/release/bundle"
if [ "$ASSEMBLE" -eq 0 ]; then
    rm -rf "$LINUX_BUNDLES" "$WIN_BUNDLES"
fi

# ONE `tauri build` FOR ALL THREE LINUX BUNDLES. It used to be two, deb+rpm and then the AppImage, and the second
# recompiled the app crate from scratch with LTO (2m11s after the first's 2m47s on desktop-verify, run 39487890026)
# for a binary identical to the one already built. One invocation compiles once and bundles each kind from that binary.
# The retry is for linuxdeploy, the AppImage bundler's flaky step (appimage-env.sh, appimage_build_retrying).
if [ "$WINDOWS_ONLY" -eq 0 ] && [ "$ASSEMBLE" -eq 0 ]; then
    echo "==> building Linux packages (deb, rpm, AppImage)"
    appimage_build_retrying "$LINUX_BUNDLES" "Linux bundling" \
        pnpm exec tauri build --verbose --config "$LINUX_CONFIG" --bundles deb,rpm,appimage || exit 1
fi

if [ "$LINUX_ONLY" -eq 0 ] && [ -z "$WINDOWS_PREBUILT" ]; then
    echo "==> building Windows NSIS installer (cargo-xwin)"
    nsis_fetch_tools
    pnpm exec tauri build --config "$CONFIG" --runner cargo-xwin --target x86_64-pc-windows-msvc --bundles nsis
fi

# THE SAME APP AGAIN, WITH WEBVIEW2 INSIDE, for the Microsoft Store. The Store takes a standalone installer and no downloader,
# and the ordinary one fetches WebView2 on a PC without it, or stops there without installing the app. Not the download
# everyone gets, because the runtime is 295 MB against the app's 70.
#
# Both installers carry the same bytes. The bundler puts the unsigned app back once it has packed it, so this pass takes the
# signed one out of the ordinary installer; `--no-binary-patching` and `--if-unsigned` then leave it and the sidecars
# alone, and what this pass makes (the installer, its uninstaller, its plugins) is signed. zlib, because LZMA spends
# minutes on a runtime that does not get smaller. No updater signature: a copy from the Store updates from latest.json
# like any other.
#
# Called after the ordinary installer is collected: the bundler gives this one the same path. Up to three times, since the
# bundler fetches WebView2 from Microsoft.
build_store_installer() {
    local config attempt built="$TARGET_DIR/x86_64-pc-windows-msvc/release"
    # Removed first: cargo hard-links this name to its own copy, which must stay as compiled.
    rm -f "$built/intentic-desktop.exe"
    7z e -y -bso0 -bsp0 -o"$built" "$OUT/$NSIS_NAME" intentic-desktop.exe
    config="$(printf '{"version":"%s",%s,"bundle":{"createUpdaterArtifacts":false,"windows":{"signCommand":"%s","webviewInstallMode":{"type":"offlineInstaller","silent":true},"nsis":{"compression":"zlib"}}}}' \
        "$VERSION" "$NO_BEFORE_BUILD" "bash ../../../_tools/scripts/build/sign-windows.sh --if-unsigned %1")"
    echo "==> building the Microsoft Store's installer (the same app, with WebView2 inside)"
    for attempt in 1 2 3; do
        rm -rf "$WIN_BUNDLES/nsis"
        if pnpm exec tauri bundle --config "$config" --target x86_64-pc-windows-msvc --bundles nsis --no-binary-patching; then
            cp "$WIN_BUNDLES"/nsis/*-setup.exe "$OUT/$STORE_NAME"
            return 0
        fi
        echo "==> the Store installer failed (attempt $attempt/3)" >&2
        sleep $((attempt * 5))
    done
    echo "error: the Microsoft Store's installer could not be built" >&2
    return 1
}

# --- collect under the names the release attaches (desktop-artifacts.sh: version + architecture) ---
# The bundlers each spell their own output differently and none of them agrees with the others, so the names
# are imposed here rather than inherited — which is also what makes every downstream consumer able to ask for
# an artifact by KIND and get one answer.
if [ "$WINDOWS_ONLY" -eq 0 ] && [ "$ASSEMBLE" -eq 0 ]; then
    cp "$LINUX_BUNDLES"/appimage/*.AppImage "$OUT/$APPIMAGE_NAME"
    cp "$LINUX_BUNDLES"/deb/*.deb "$OUT/$DEB_NAME"
    cp "$LINUX_BUNDLES"/rpm/*.rpm "$OUT/$RPM_NAME"
    appimage_signatures=("$LINUX_BUNDLES"/appimage/*.AppImage.sig)
    if [ -f "${appimage_signatures[0]}" ]; then
        cp "${appimage_signatures[0]}" "$OUT/$APPIMAGE_NAME.sig"
    fi
fi
if [ -n "$WINDOWS_PREBUILT" ]; then
    cp "$WINDOWS_PREBUILT/$NSIS_NAME" "$OUT/$NSIS_NAME"
    if [ -f "$WINDOWS_PREBUILT/$NSIS_NAME.sig" ]; then
        cp "$WINDOWS_PREBUILT/$NSIS_NAME.sig" "$OUT/$NSIS_NAME.sig"
    fi
    if [ "$STORE" -eq 1 ]; then
        cp "$WINDOWS_PREBUILT/$STORE_NAME" "$OUT/$STORE_NAME"
    fi
elif [ "$LINUX_ONLY" -eq 0 ]; then
    cp "$WIN_BUNDLES"/nsis/*-setup.exe "$OUT/$NSIS_NAME"
    windows_signatures=("$WIN_BUNDLES"/nsis/*-setup.exe.sig)
    if [ -f "${windows_signatures[0]}" ]; then
        cp "${windows_signatures[0]}" "$OUT/$NSIS_NAME.sig"
    fi
    if [ "$STORE" -eq 1 ]; then
        build_store_installer
    fi
fi

# --- updater manifest (only when the artifacts were signed) ---
# Never on a one-sided build, in EITHER direction: the manifest names both platforms, so a run that produced
# only one of them would advertise an update that 404s for everyone on the other.
if [ -n "${TAURI_SIGNING_PRIVATE_KEY:-}" ] && [ "$LINUX_ONLY" -eq 0 ] && [ "$WINDOWS_ONLY" -eq 0 ]; then
    echo "==> writing latest.json"
    if [ ! -f "$OUT/$APPIMAGE_NAME.sig" ] || [ ! -f "$OUT/$NSIS_NAME.sig" ]; then
        echo "error: updater signing is enabled but a staged desktop signature is missing" >&2
        exit 1
    fi
    appimage_sig="$(cat "$OUT/$APPIMAGE_NAME.sig")"
    nsis_sig="$(cat "$OUT/$NSIS_NAME.sig")"
    # The last release whose users are asked to restart at once, whatever they chose, as the hosted editor's build.json says
    # of its pages (_editor/web/vite.shared.ts). An app from before it ignores the word.
    leave="$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).leave' "$ROOT/_editor/web/urgent.json")"
    if ! [[ "$leave" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
        echo "error: _editor/web/urgent.json names '${leave}', which is no release" >&2
        exit 1
    fi
    cat >"$OUT/latest.json" <<MANIFEST
{
    "version": "${VERSION}",
    "notes": "https://github.com/intentic/intentic/releases/tag/v${VERSION}",
    "pub_date": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
    "leave": "${leave}",
    "platforms": {
        "linux-x86_64": { "signature": "${appimage_sig}", "url": "${DOWNLOADS}/${APPIMAGE_NAME}" },
        "windows-x86_64": { "signature": "${nsis_sig}", "url": "${DOWNLOADS}/${NSIS_NAME}" }
    }
}
MANIFEST
    # Each platform's post-quantum signature (`pqSignature`, hsig-root/1) over the installer staged beside latest.json,
    # which a new app checks after the download and an installed one ignores. Without RELEASE_PQ_SIGNING_SEED it says
    # so and adds none (release-pq-sign.mjs).
    (cd "$ROOT" && pnpm exec bun --conditions=@intentic/src _tools/scripts/release/release-pq-sign.mjs desktop "$VERSION" "$OUT/latest.json")
else
    echo "==> TAURI_SIGNING_PRIVATE_KEY not set — skipping signatures + latest.json (no auto-update for this release)"
fi

# A dotfile first, because `./*` does not match one: a redirection straight into SHA256SUMS creates the file
# before the glob expands, so sha256sum hashes the list it is still writing and records a value no
# `sha256sum -c` can ever match.
rm -f "$OUT/SHA256SUMS"
(cd "$OUT" && sha256sum ./* >.SHA256SUMS && mv .SHA256SUMS SHA256SUMS)
echo "==> desktop artifacts:"
ls -lh "$OUT"

# Verify what was just built before anything publishes it. Here rather than as a separate CI step because this
# is the only place every release artifact exists at once, and because a bundle that shipped without its
# scripts, without the intentic:// registration or linked against a newer glibc than it declares is not a thing
# to discover after the GitHub Release is cut. Seconds, no Docker, no display; see the script's header for the
# regression classes it catches.
export INTENTIC_BROWSER_PROGRAM="$BROWSER_PROGRAM"
bash "$ROOT/_tools/scripts/desktop/verify-desktop-bundle.sh" "$OUT"
