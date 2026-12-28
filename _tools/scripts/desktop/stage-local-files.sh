#!/usr/bin/env bash
# Stage intentic-files and the terminals library per target, the ONLYOFFICE page and ripgrep before app cargo/bundle commands; Tauri checks these resources.
# Windows also stages the Explorer DLL and, with WINDOWS_SIGN_PUBLISHER, a signed identity package; otherwise setup requires UAC.
# Default to the host triple; INTENTIC_VERSION stamps the sidecar, otherwise it reports working-tree version 0.0.0.
set -euo pipefail
. "$(dirname "$0")/../lib/repo-root.sh"

ROOT="$(repo_root)"
BINARIES="$ROOT/_editor/desktop-app/src-tauri/binaries"
TERMINALS="$BINARIES/terminals"
VERSION="${INTENTIC_VERSION:-0.0.0}"

# Blood builds on Linux alone. On Windows the app runs without what is written in it, and Tauri only wants each folder to
# hold a file; an installer is always built on Linux.
NO_BLOOD=""
case "$(uname -s)" in
    MINGW* | MSYS* | CYGWIN*) NO_BLOOD=1 ;;
esac

if [ ! -f "$ROOT/_extensions/onlyoffice/dist/editor/editor.js" ]; then
    echo "==> building the ONLYOFFICE editor page"
    # Through turbo, so the workspace packages its server bundles (@intentic/base and the rest) are built first: a
    # release job starts from an emptied workspace (release.yml), where no dist/ of theirs exists to resolve.
    (cd "$ROOT" && pnpm turbo run build --filter=@intentic/ext-onlyoffice)
fi

triples=("$@")
if [ "${#triples[@]}" -eq 0 ]; then
    triples=("$(rustc -vV | sed -n 's/^host: //p')")
fi

# "Open with Intentic" for Windows 11's own context menu: the DLL always, the release-signed package when there is a
# certificate to sign it with. A package left from an earlier signed build is removed first, so an unsigned build
# never ships a package whose signature it did not make.
stage_explorer_menu() {
    local out="$BINARIES/explorer-menu"
    rm -rf "$out"
    mkdir -p "$out"
    echo "==> explorer menu DLL"
    if [ -n "$NO_BLOOD" ]; then
        echo "warning: no explorer menu DLL: it is built on Linux (WSL included), so this app has no entry in Explorer's menu." >&2
        echo "Built on Linux only (stage-local-files.sh)." > "$out/not-built.txt"
        return
    fi
    (cd "$ROOT" && _tools/blood/build.sh windows-x64 _editor/desktop-app/explorer-menu "$out/intentic_explorer_menu.dll" --emit cdylib)
    # The linker's import library, made beside it: the installer packs this whole folder, and nobody links against the DLL.
    rm -f "$out/intentic_explorer_menu.lib"
    bash "$ROOT/_tools/scripts/build/sign-windows.sh" "$out/intentic_explorer_menu.dll"
    if [ -n "${WINDOWS_SIGN_TOOL:-}" ] && [ -n "${WINDOWS_SIGN_PUBLISHER:-}" ]; then
        echo "==> explorer menu package, signed for ${WINDOWS_SIGN_PUBLISHER}"
        node "$ROOT/_tools/scripts/desktop/explorer-menu-msix.mjs" \
            --publisher "$WINDOWS_SIGN_PUBLISHER" --version "$VERSION" --out "$out/intentic-explorer-menu.msix"
        bash "$ROOT/_tools/scripts/build/sign-windows.sh" "$out/intentic-explorer-menu.msix"
    else
        echo "==> no signed explorer menu package (needs WINDOWS_SIGN_TOOL and WINDOWS_SIGN_PUBLISHER); the DLL signs one on the PC"
    fi
}

# ripgrep, what a folder's search runs (_devices/local-files/src/ripgrep.ts), into src-tauri/binaries/search/, which
# tauri.conf.json's `resources` carry and the app names to the sidecar (sidecar.rs `--search-tools`). Windows gets its
# own rg.exe and, as rg-linux, a static Linux rg that runs inside a WSL distro for a folder that lives there; Linux gets
# its own rg. Pinned to a release and checked against the sha256 GitHub publishes for each asset; downloaded once into
# a cache. Without it the sidecar reads a folder itself, which across a WSL share takes 37 s where rg in the distro
# takes 0.13 s (measured 2026-10-17).
RG_VERSION=15.2.0
RG_CACHE="${XDG_CACHE_HOME:-$HOME/.cache}/intentic/ripgrep/$RG_VERSION"
SEARCH="$BINARIES/search"

sha256_of() {
    if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1
}

# stage_rg <asset> <sha256> <name in search/>: the release asset's rg, unpacked as <name>.
stage_rg() {
    local asset="$1" sha="$2" name="$3" archive="$RG_CACHE/$1" inner="${1%.zip}"
    inner="${inner%.tar.gz}"
    mkdir -p "$RG_CACHE"
    if [ ! -f "$archive" ] || [ "$(sha256_of "$archive")" != "$sha" ]; then
        echo "==> ripgrep $RG_VERSION: $asset"
        curl -fsSL --retry 5 --retry-all-errors --retry-delay 2 --connect-timeout 15 -o "$archive.part" "https://github.com/BurntSushi/ripgrep/releases/download/$RG_VERSION/$asset"
        if [ "$(sha256_of "$archive.part")" != "$sha" ]; then
            echo "error: $asset does not match its pinned sha256 ($sha); refusing to ship it." >&2
            rm -f "$archive.part"
            exit 1
        fi
        mv "$archive.part" "$archive"
    fi
    case "$asset" in
        *.zip)
            if command -v unzip >/dev/null 2>&1; then
                unzip -p "$archive" "$inner/rg.exe" >"$SEARCH/$name"
            else
                python3 -c 'import sys, zipfile; sys.stdout.buffer.write(zipfile.ZipFile(sys.argv[1]).read(sys.argv[2]))' "$archive" "$inner/rg.exe" >"$SEARCH/$name"
            fi
            ;;
        *) tar -xzOf "$archive" "$inner/rg" >"$SEARCH/$name" ;;
    esac
    chmod +x "$SEARCH/$name"
    # The licence travels with the binary (ripgrep is MIT or Unlicense, at the user's choice).
    case "$asset" in
        *.zip) unzip -p "$archive" "$inner/LICENSE-MIT" >"$SEARCH/ripgrep-LICENSE-MIT" 2>/dev/null || true ;;
        *) tar -xzOf "$archive" "$inner/LICENSE-MIT" >"$SEARCH/ripgrep-LICENSE-MIT" ;;
    esac
}

stage_search() {
    case "$1" in
        x86_64-pc-windows-msvc)
            stage_rg "ripgrep-$RG_VERSION-x86_64-pc-windows-msvc.zip" 71b2fef860abe467217a538ff31de02f5258807c0129f771846f87bd029aafc5 rg.exe
            bash "$ROOT/_tools/scripts/build/sign-windows.sh" "$SEARCH/rg.exe"
            stage_rg "ripgrep-$RG_VERSION-x86_64-unknown-linux-musl.tar.gz" 33e15bcf1624b25cdd2a55813a47a2f95dbe126268203e76aa6a585d1e7b149c rg-linux
            ;;
        x86_64-unknown-linux-gnu)
            stage_rg "ripgrep-$RG_VERSION-x86_64-unknown-linux-musl.tar.gz" 33e15bcf1624b25cdd2a55813a47a2f95dbe126268203e76aa6a585d1e7b149c rg
            ;;
        aarch64-unknown-linux-gnu)
            stage_rg "ripgrep-$RG_VERSION-aarch64-unknown-linux-gnu.tar.gz" a740b91c82eaf9914cfedd353572f2791cbe0162c84101ee0951058f4dcbc90d rg
            ;;
    esac
}

# This computer's own shells (src/terminals.rs): a library written in Blood that the app loads from its resources, into
# src-tauri/binaries/terminals/<platform>/, of which each platform's tauri config carries its own.
stage_terminals() {
    local target platform file
    case "$1" in
        x86_64-unknown-linux-gnu) target=linux-x64 platform=linux file=libintentic_terminals.so ;;
        aarch64-unknown-linux-gnu) target=linux-arm64 platform=linux file=libintentic_terminals.so ;;
        x86_64-pc-windows-msvc) target=windows-x64 platform=windows file=intentic_terminals.dll ;;
    esac
    local out="$TERMINALS/$platform"
    mkdir -p "$out"
    echo "==> terminals for $1"
    if [ -n "$NO_BLOOD" ]; then
        echo "warning: no terminals library: it is built on Linux (WSL included), so this app opens no terminal of this computer's." >&2
        echo "Built on Linux only (stage-local-files.sh)." > "$out/not-built.txt"
        return
    fi
    (cd "$ROOT" && _tools/blood/build.sh "$target" _editor/desktop-app/terminals "$out/$file" --emit cdylib)
    # The linker's import library, as with the menu's.
    rm -f "$out/intentic_terminals.lib"
    if [ "$platform" = windows ]; then
        bash "$ROOT/_tools/scripts/build/sign-windows.sh" "$out/$file"
    fi
}

mkdir -p "$BINARIES"
# Emptied first, so nothing staged for another target's build ships beside this one's.
rm -rf "$SEARCH" "$TERMINALS"
mkdir -p "$SEARCH"
for triple in "${triples[@]}"; do
    ext=""
    case "$triple" in
        x86_64-unknown-linux-gnu) target=bun-linux-x64 ;;
        aarch64-unknown-linux-gnu) target=bun-linux-arm64 ;;
        x86_64-pc-windows-msvc)
            target=bun-windows-x64
            ext=".exe"
            ;;
        *)
            echo "error: intentic-files has no build for $triple; add its bun target here first." >&2
            exit 1
            ;;
    esac
    out="$BINARIES/intentic-files-$triple$ext"
    echo "==> intentic-files for $triple"
    # Ahead of time on this computer's own platform, or as the release's native job for the target compiled it
    # (INTENTIC_AGENT_PREBUILT); compile-agent.sh says the order.
    bash "$ROOT/_tools/scripts/build/compile-agent.sh" _devices/local-files "$target" "$out" "$VERSION"
    # Shipped inside the installer and run by the app, so it faces the same publisher question as the app itself.
    if [ "$ext" = ".exe" ]; then
        bash "$ROOT/_tools/scripts/build/sign-windows.sh" "$out"
    fi
    stage_search "$triple"
    stage_terminals "$triple"
    if [ "$triple" = "x86_64-pc-windows-msvc" ]; then
        stage_explorer_menu
    fi
done
