# A Rust toolchain as rustup ships it, with the standard libraries the workspace cross-builds for, which nixpkgs' rustc
# has none of: Android's two (cargo-ndk, _editor/android-native, _devices/android) and Windows MSVC (cargo-xwin, the
# ic and desktop installers' cross-check). The components are the ones the overlay's rustup installed (--profile
# minimal, rustfmt and clippy) and rust-src, which rust-analyzer reads. The version is rust-overlay's newest stable as
# this flake's lock pins it: `nix flake update rust-overlay` moves it.
{ rust-bin }:
rust-bin.stable.latest.minimal.override {
  extensions = [
    "rustfmt"
    "clippy"
    "rust-src"
  ];
  targets = [
    "aarch64-linux-android"
    "x86_64-linux-android"
    "x86_64-pc-windows-msvc"
  ];
}
