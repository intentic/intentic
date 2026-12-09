#!/bin/sh
# Builds a minimal Tauri 2 app with whatever cargo, cc and pkg-config come first on PATH, and checks that the binary
# loads every library it links: the proof that `intentic.tauri` (with `intentic.rust`) builds Tauri from a plain Nix
# profile, with no `nix develop` and no Debian -dev package. Run it in a sandbox whose profile has both:
#
#   environment nix add intentic.rust intentic.tauri && sh /opt/sandbox/nix/scripts/tauri-smoke.sh
#
# It needs crates.io. Without a display the app cannot open a window, which is where it stops: GTK saying so means the
# dynamic loader found WebKitGTK and everything under it.
set -eu
work="${1:-$(mktemp -d)}"
mkdir -p "$work/src" "$work/dist" "$work/icons"
cd "$work"
cat >Cargo.toml <<'TOML'
[package]
name = "tauri-smoke"
version = "0.1.0"
edition = "2021"

[build-dependencies]
tauri-build = "2"

[dependencies]
tauri = "2"
TOML
cat >tauri.conf.json <<'JSON'
{
  "productName": "tauri-smoke",
  "version": "0.1.0",
  "identifier": "dev.intentic.tauri-smoke",
  "build": { "frontendDist": "dist" },
  "app": { "windows": [{ "title": "tauri-smoke" }] },
  "bundle": { "active": false, "icon": ["icons/icon.png"] }
}
JSON
echo 'fn main() { tauri_build::build() }' >build.rs
echo 'fn main() { tauri::Builder::default().run(tauri::generate_context!()).expect("the app runs"); }' >src/main.rs
echo '<!doctype html><title>tauri-smoke</title><p>tauri-smoke</p>' >dist/index.html
# A 32×32 RGBA PNG: Tauri embeds the window icon at compile time and refuses any other format.
echo 'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAL0lEQVR4nO3OIQEAAAgDMPpQjXA0hBg3E/Ornr2kEhAQEBAQEBAQEBAQEBAQSAceW9AYiMeS2HEAAAAASUVORK5CYII=' | base64 -d >icons/icon.png

echo "tauri-smoke: cargo $(cargo --version | cut -d' ' -f2), cc $(command -v cc), pkg-config finds webkit2gtk-4.1 $(pkg-config --modversion webkit2gtk-4.1)"
cargo build --quiet
binary="$work/target/debug/tauri-smoke"
echo "tauri-smoke: built $binary"
# Started with no display: every library has to load before GTK can say there is none.
out="$(env -u DISPLAY -u WAYLAND_DISPLAY timeout 20 "$binary" 2>&1 || true)"
case "$out" in
*"error while loading shared libraries"* | *"cannot open shared object"*)
    echo "tauri-smoke: FAILED, a library did not load:" >&2
    echo "$out" >&2
    exit 1
    ;;
esac
echo "tauri-smoke: the binary loaded its libraries; without a display it said: $(echo "$out" | head -n 1)"
