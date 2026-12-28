# X11-only apps on the owner's own screen (bin/on-screen --x11, 2026-12-07): Xwayland, and xwayland-satellite, which runs
# it rootless as an ordinary Wayland client. Pointed at the sandbox's screen socket, it brings every X window of an app
# to sway as one client carrying the sandbox's security context.
# Debian trixie does not package satellite, so it is built here from a pinned upstream release (MPL-2.0) with trixie's
# own Rust, 1.85, which is exactly v0.8.3's rust-version: a bump must stay within it or bring a toolchain. Cargo's
# downloads go to a cache of their own, and the compilers and headers this step installed are purged in it, so the
# layer holds the stripped binary (under 6 MB) and its runtime libraries. Built in the step, not apart as castd is, so
# the pack stays overlay-installable: `environment propose xwayland --pack`, for an image without it.
# In every published image since 2026-12-28: Steam and nearly every game open X11 windows only, and asking for the pack
# takes an agent, which someone who pressed Steam in the Apps view of a new sandbox does not have.
# Mesa's EGL, GL and GBM are named so Xwayland's glamor draws on the GPU on-screen hands over, whatever pack is here.
# bin/on-screen waits for satellite's "Connected to Xwayland on :N" line: a bump checks it still says that.
# ONE LINE IS CHANGED (2026-12-22): satellite asks for xdg_wm_base 2 or newer and ends without it, and WSLg, the screen
# on a Windows PC, offers version 1. Version 2 only added the `tiled` window states, which satellite does without: with
# 1 accepted it runs on WSLg (rog, WSLg 1.0.79). The grep fails the build when a bump moves that line.
ARG XWAYLAND_SATELLITE_VERSION=0.8.3
ARG XWAYLAND_SATELLITE_SHA256=8b32873d7d740143ce9efa3cfb43c17d0176b89d2e8ffaa497db709f154fc478
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \
    --mount=type=cache,target=/var/cache/xwayland-satellite-cargo,sharing=locked \
    set -eu; \
    apt-get update; \
    apt-get install -y --no-install-recommends xwayland libxcb1 libxcb-cursor0 libegl1 libegl-mesa0 libgl1-mesa-dri libgbm1; \
    build=""; \
    for package in cargo rustc clang libclang-dev pkg-config libxcb1-dev libxcb-cursor-dev; do \
        dpkg-query -W -f '${Status}' "$package" 2>/dev/null | grep -q '^install ok installed$' || build="$build $package"; \
    done; \
    [ -z "$build" ] || apt-get install -y --no-install-recommends $build; \
    curl -fsSL --retry 5 --retry-all-errors "https://github.com/Supreeeme/xwayland-satellite/archive/refs/tags/v${XWAYLAND_SATELLITE_VERSION}.tar.gz" -o /tmp/xwayland-satellite.tar.gz; \
    echo "${XWAYLAND_SATELLITE_SHA256}  /tmp/xwayland-satellite.tar.gz" | sha256sum -c -; \
    mkdir /tmp/xwayland-satellite; \
    tar -xzf /tmp/xwayland-satellite.tar.gz -C /tmp/xwayland-satellite --strip-components=1; \
    cd /tmp/xwayland-satellite; \
    sed -i 's/bind::<XdgWmBase, _, _>(&qh, 2\.\.=6, ())/bind::<XdgWmBase, _, _>(\&qh, 1..=6, ())/' src/server/mod.rs; \
    grep -qF 'bind::<XdgWmBase, _, _>(&qh, 1..=6, ())' src/server/mod.rs; \
    env -u RUSTC_WRAPPER CARGO_HOME=/var/cache/xwayland-satellite-cargo RUSTC=/usr/bin/rustc CARGO_TARGET_DIR=/tmp/xwayland-satellite/target \
        /usr/bin/cargo build --release --locked; \
    install -s -m 0755 target/release/xwayland-satellite /usr/local/bin/xwayland-satellite; \
    install -D -m 0644 LICENSE /usr/local/share/doc/xwayland-satellite/LICENSE; \
    cd /; \
    rm -rf /tmp/xwayland-satellite /tmp/xwayland-satellite.tar.gz; \
    [ -z "$build" ] || apt-get purge -y --auto-remove $build; \
    xwayland-satellite -version; \
    Xwayland -version
