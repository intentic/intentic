#!/usr/bin/env bash
# Source and call appimage_env before linuxdeploy: self-extract without FUSE and disable its old strip's unsupported RELR rewriting.
# Require current patchelf on PATH; linuxdeploy's bundled 0.8 can corrupt Bun-compiled intentic-files while still producing a bundle.
# PATCHELF selects the working tool rather than silently falling back to the broken bundled version.
appimage_env() {
    appimage_refuse_nix_toolchain || return 1
    export APPIMAGE_EXTRACT_AND_RUN=1
    export NO_STRIP=true
    # The program Intentic Browser's windows are in is linked to an engine that is fetched onto each computer
    # (_editor/browser-engine). linuxdeploy fails a bundle on any library it cannot find, but for those named here.
    export LINUXDEPLOY_EXCLUDED_LIBRARIES=libcef.so
    local patchelf
    patchelf="$(command -v patchelf || true)"
    if [ -z "$patchelf" ]; then
        echo "error: no patchelf on PATH. linuxdeploy would fall back to its bundled 0.8, which corrupts the bun-compiled intentic-files sidecar; install patchelf (apt-get install patchelf / pacman -S patchelf)." >&2
        return 1
    fi
    export PATCHELF="$patchelf"
}

# A Linux bundle has to be built with the host's own toolchain. A sandbox can carry Rust, a C compiler and Tauri's
# libraries in its Nix profile (`environment nix add intentic.rust intentic.tauri`), and a binary linked there loads its
# glibc and WebKitGTK by /nix/store path: the AppImage, .deb and .rpm then build and start fine on that machine and on no
# user's. Refused here, naming the tool, rather than shipped. The ci-desktop image is the release's own toolchain, so a
# bundle built in it is what users get: run the script inside it through Docker (the error says how).
appimage_refuse_nix_toolchain() {
    local tool resolved root
    for tool in cc rustc pkg-config; do
        resolved="$(command -v "$tool" || true)"
        [ -n "$resolved" ] || continue
        resolved="$(readlink -f "$resolved")"
        case "$resolved" in
            /nix/*)
                root="$(git -C "$(dirname "$0")" rev-parse --show-toplevel 2>/dev/null || pwd)"
                echo "error: $tool on PATH is Nix's ($resolved). A Linux bundle linked with it needs /nix/store at run time and would not start on a user's machine. Build it in the release's image instead, which in-desktop-image.sh does (building the image once here, as it is private on GHCR):" >&2
                echo "  bash $root/_tools/scripts/desktop/in-desktop-image.sh $(realpath --relative-to="$root" "$0") <the same arguments>" >&2
                return 1 ;;
        esac
    done
}

# LIBRARIES THAT HAVE TO TRAVEL TOGETHER (2026-12-04). linuxdeploy bundles libgcrypt.so.20 (WebKitGTK's crypto) but
# leaves libgpg-error.so.0 to the host, by its excludelist. libgcrypt from the build host (Debian 13, 1.11) calls
# gpgrt_add_post_log_func and gpgrt_logv_domain, which libgpg-error only has from 1.49, and Ubuntu 24.04 ships 1.47:
# the 1.437.0 AppImage died at once there with "symbol lookup error: …/libgcrypt.so.20: undefined symbol:
# gpgrt_add_post_log_func", which a double-click in Files shows as nothing happening at all. Bundling the build host's
# libgpg-error beside it (newer, and backward compatible with whatever on the host also loads it) was measured on that
# Ubuntu 24.04 desktop: every ELF in the AppImage then resolves with `ldd -r`, and the app starts.
#
# Prints the bundle config's `linux` member that adds the build host's copy to the AppImage's usr/lib, for a
# `tauri build --config` override (Tauri copies `appimage.files` into the AppDir before linuxdeploy runs). Searched
# where the bundler itself looks for WebKitGTK's helpers. Fails, naming the library, when the host has none.
appimage_linux_config() {
    local multiarch dir found=""
    case "$(uname -m)" in
        x86_64) multiarch=x86_64-linux-gnu ;;
        aarch64) multiarch=aarch64-linux-gnu ;;
        i686) multiarch=i386-linux-gnu ;;
        arm*) multiarch=arm-linux-gnueabihf ;;
        *) multiarch="" ;;
    esac
    for dir in ${multiarch:+/usr/lib/$multiarch} /usr/lib64 /usr/lib; do
        if [ -e "$dir/libgpg-error.so.0" ]; then
            found="$(readlink -f "$dir/libgpg-error.so.0")"
            break
        fi
    done
    if [ -z "$found" ]; then
        echo "error: no libgpg-error.so.0 on this build host. The AppImage bundles libgcrypt, which needs the libgpg-error it was built against; install libgpg-error0 (apt-get install libgpg-error0)." >&2
        return 1
    fi
    printf '"linux":{"appimage":{"files":{"/usr/lib/libgpg-error.so.0":"%s"}}}' "$found"
}

# Tauri 2.12.3 downloads its bundlers' tools without retrying DNS errors. Seed its cache before compiling/bundling, using
# the release assets' checksums, so a resolver outage retries the download rather than the entire build. `$name` is the
# path under Tauri's cache directory the bundler looks in.
tauri_cache_fetch() {
    local name="$1" url="$2" sha="$3" cache dest partial
    cache="${XDG_CACHE_HOME:-$HOME/.cache}/tauri"
    dest="$cache/$name"
    mkdir -p "$(dirname "$dest")"
    if [ -f "$dest" ] && printf '%s  %s\n' "$sha" "$dest" | sha256sum -c - >/dev/null 2>&1; then
        return 0
    fi
    partial="$(mktemp "$dest.XXXXXX")"
    if ! curl -fsSL --retry 5 --retry-all-errors --retry-max-time 180 --connect-timeout 15 --max-time 120 -o "$partial" "$url"; then
        rm -f "$partial"
        return 1
    fi
    if ! printf '%s  %s\n' "$sha" "$partial" | sha256sum -c -; then
        rm -f "$partial"
        return 1
    fi
    chmod +x "$partial"
    mv -f "$partial" "$dest"
}

appimage_fetch_tools() {
    local arch linuxdeploy_arch apprun_sha linuxdeploy_sha
    arch="$(uname -m)"
    linuxdeploy_arch="$arch"
    # ponytail: tools pinned by tauri-cli 2.12.3 (linux/appimage/linuxdeploy.rs); hashes from binary-releases.
    case "$arch" in
        x86_64)
            apprun_sha=f30140a43a0a59e46db21bdefdf749b9e9f2c6946e92afabbacf98b8ae73fb4f
            linuxdeploy_sha=36a2d7e274d12e1050d0e9ecfe11d339ed54720b2bec464c286d53f8b07f5c62 ;;
        aarch64)
            apprun_sha=072f17c0895a85c490282fe5395c5007e5fc75da727e553b3b8fb680feb11578
            linuxdeploy_sha=556ab80baa98e600aa80f0dcedfb70bca0e1ce7e9f147fb345be3fcc3e91b2b1 ;;
        i686)
            linuxdeploy_arch=i386
            apprun_sha=a573a682b1a4a3e9b5dddbd1f5785749b7bba6013149b51ae99d0f123fe11691
            linuxdeploy_sha=fab919e3f88ec4460631f744ed5205bb7965ab4bc2c276227e12db81543afe9a ;;
        arm*)
            arch=armhf
            linuxdeploy_arch=armhf
            apprun_sha=b14d89f0762bcf09fc6af2359d936675928b8833ff52a1aeda68cb28a309f6ba
            linuxdeploy_sha=2dad604a3b8110ff81f6f754d6fe1ba50b92bb75303385ab080966edddee28dd ;;
        *) echo "error: no AppImage tool pins for $arch" >&2; return 1 ;;
    esac
    tauri_cache_fetch "AppRun-$arch" "https://github.com/tauri-apps/binary-releases/releases/download/apprun-old/AppRun-$arch" "$apprun_sha"
    tauri_cache_fetch "linuxdeploy-07333c6-$linuxdeploy_arch.AppImage" "https://github.com/tauri-apps/binary-releases/releases/download/linuxdeploy-07333c6/linuxdeploy-$linuxdeploy_arch.AppImage" "$linuxdeploy_sha"
}

# The NSIS bundler's one download on a Linux host (its makensis is the system's): the nsis-tauri-utils plugin, which it
# fetches into a cache no CI container keeps, so every Windows cross-build met the network at its very last step and a
# DNS blip there threw away the whole build (nightly run 42603122329). The paths, URLs and assets are the ones tauri-cli
# 2.12.3 pins (bundle/windows/nsis), whose SHA-1s they match; the SHA-256s are the assets' own.
#
# NSIS.exe is Windows' own and no Linux build runs it, but the bundler checks it on every host, and where it is missing
# deletes the whole folder, the seeded plugin with it, and downloads the plugin again (nightly run 51207197823, a 504).
nsis_fetch_tools() {
    local cache="${XDG_CACHE_HOME:-$HOME/.cache}/tauri" exe_sha=78e17de55fa013be7620487e85b6676c204c6c51d7ebabb74ee8a9cfce6252a0
    tauri_cache_fetch "NSIS/Plugins/x86-unicode/additional/nsis_tauri_utils.dll" \
        "https://github.com/tauri-apps/nsis-tauri-utils/releases/download/nsis_tauri_utils-v0.5.3/nsis_tauri_utils.dll" \
        5ba143b5db4a87d32d6e7802e033330aae56cbceabe0d1e3ba41948385ad4709 || return 1
    if printf '%s  %s\n' "$exe_sha" "$cache/NSIS/NSIS.exe" | sha256sum -c - >/dev/null 2>&1; then
        return 0
    fi
    tauri_cache_fetch "nsis-3.13.zip" "https://github.com/tauri-apps/binary-releases/releases/download/nsis-3.13/nsis-3.13.zip" \
        ba63dffc4410ee89193e1cb5a41989991bd77c61068da17e3156d136b7b0b3d8 || return 1
    7z e -y -bso0 -bsp0 -o"$cache/NSIS" "$cache/nsis-3.13.zip" nsis-3.13/NSIS.exe || return 1
    printf '%s  %s\n' "$exe_sha" "$cache/NSIS/NSIS.exe" | sha256sum -c -
}

# Runs a command that bundles an AppImage ("$@", a `tauri build`) up to three times, five then ten seconds apart:
# linuxdeploy, the AppImage bundler, fails now and then for reasons a second run does not repeat. A retry keeps the
# compiled binary, so it re-bundles only, but cannot reuse linuxdeploy's partial AppDir, which goes from under
# `$bundles` (the bundle directory, `<target>/release/bundle`) first. `$what` names the step in the log. Returns 1 after
# the third failure, so a persistent failure still fails the build.
appimage_build_retrying() {
    local bundles="$1" what="$2" attempt delay
    shift 2
    for attempt in 1 2 3; do
        if "$@"; then
            return 0
        fi
        if [ "$attempt" -eq 3 ]; then
            echo "error: $what failed after 3 attempts" >&2
            return 1
        fi
        rm -rf "$bundles/appimage"
        delay=$((attempt * 5))
        echo "==> $what failed (attempt $attempt/3) — retrying in ${delay}s" >&2
        sleep "$delay"
    done
}
