# Headed Chromium/Xvfb plus capture, input and desktop tools; keep display-specific tools out of core.
# Match the Playwright catalog pin to preserve chromium.executablePath(). The browser cache must enter the image; mount
# only npm's install cache. Remove only the headless shell (282 MB), never the payload cache, and link its path to this
# Chromium: a bare `chromium.launch()` is headless, headless asks for the shell, and Playwright starts Chromium there with
# the same flags as `channel: "chromium"`, so a script an agent writes without a channel launches instead of failing.
# Liberation/emoji fonts keep screenshots faithful; fonts-noto-cjk draws Chinese, Japanese and Korean pages, which showed
# boxes (2026-11-19: the person's own window is a browser they read the web in, not only a test target; rejected
# leaving CJK to an owner's overlay, which no owner knew to add).
# libxkbcommon-x11-0: winit (Bevy, most Rust games and GUIs) dlopens it for keyboard input on X11, and exits without it
# before opening a window, so a repo's Start that opens a window on this desktop needs it.
# For castd, the media daemon the castd pack bakes (_sandbox/castd): the stock libraries it links (libyuv0, libopus0,
# libpulse0, and libx264-164, the fallback for its patched x264), PulseAudio for each window's sound (a null sink per
# display, browser/media/cast-audio.ts) and xsettingsd for the window's pixel ratio (browser/media/screen-fit.ts). Here
# rather than in the castd pack, which is bake-only, so a browser added by an overlay is ready for castd when an image
# brings it, and runs as before without.
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \
    --mount=type=cache,target=/root/.npm \
    npx --yes playwright@1.64.1 install --with-deps chromium \
    && apt-get update && apt-get install -y --no-install-recommends xvfb ffmpeg xdotool openbox wmctrl xclip x11-utils libxkbcommon-x11-0 fonts-noto-color-emoji fonts-liberation \
        fonts-noto-cjk libyuv0 libopus0 libpulse0 libx264-164 pulseaudio pulseaudio-utils xsettingsd \
    && rm -rf /root/.cache/ms-playwright/chromium_headless_shell-* \
    && (set -eu; cd /root/.cache/ms-playwright; \
        for chrome in chromium-*/chrome-linux*/chrome; do \
            [ -x "$chrome" ] || { echo "no Playwright Chromium under /root/.cache/ms-playwright" >&2; exit 1; }; \
            revision="${chrome%%/*}"; revision="${revision#chromium-}"; \
            platform="${chrome#*/chrome-}"; platform="${platform%/chrome}"; \
            shell="chromium_headless_shell-$revision"; \
            mkdir -p "$shell/chrome-headless-shell-$platform"; \
            ln -s "../../$chrome" "$shell/chrome-headless-shell-$platform/chrome-headless-shell"; \
            touch "$shell/INSTALLATION_COMPLETE" "$shell/DEPENDENCIES_VALIDATED"; \
        done)
# The install's `.links` entry names npx's Playwright, inside the npm cache mount and so gone from the image, and the
# next `playwright install` of another version read the baked Chromium as unused and deleted it: the daemon's browser
# tools and every repo's Playwright then failed with "Executable doesn't exist" until a recreate (2026-12-08: `docker
# diff` of the dev sandbox read `D /root/.cache/ms-playwright/chromium-1248`). This keeps it; what agents install beside
# it lasts only until the container is recreated.
ENV PLAYWRIGHT_SKIP_BROWSER_GC=1
# Accessibility for the sandbox desktop (desktop/agent-desktop.ts), its own layer so a bump never re-fetches Chromium
# above. dbus-daemon runs the desktop's session bus and at-spi2-core its accessibility bus, which GTK, Qt, Chromium and
# Electron windows join. cua-driver-rs reads them for the desktop tools (desktop-automation's cua.ts): the release named
# here, each archive checked against its sha256 (the release's own SHA256SUMS line; the Sigstore bundles were verified
# with cosign when it was pinned). The same version and sums are desktop-automation's cua-pin.ts, and
# src/desktop/cua-driver-pin.test.ts holds this block to them, so a bump changes both. Only the driver binary is kept,
# off PATH: the daemon names it in INTENTIC_CUA_DRIVER, the desktop tools being the way in.
ARG CUA_DRIVER_VERSION=0.69.0
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \
    apt-get update && apt-get install -y --no-install-recommends dbus-daemon at-spi2-core \
    && set -eu; arch="$(dpkg --print-architecture)"; \
    case "$arch" in \
      amd64) label=linux-x86_64; cua_sha=83103437af93b2b88ed191e4b06babb730ec5183f54da53430e61c5e7257dfee ;; \
      arm64) label=linux-arm64; cua_sha=5c12fcbc68c249e831fac6f1073afee173ea83990fb7f01a89d72bf848a34dc4 ;; \
      *) echo "Unsupported architecture for cua-driver: $arch" >&2; exit 1 ;; \
    esac; \
    curl -fsSL --retry 5 --retry-all-errors "https://github.com/trycua/cua/releases/download/cua-driver-rs-v${CUA_DRIVER_VERSION}/cua-driver-rs-${CUA_DRIVER_VERSION}-${label}-binary.tar.gz" -o /tmp/cua-driver.tar.gz; \
    echo "$cua_sha  /tmp/cua-driver.tar.gz" | sha256sum -c -; \
    mkdir -p /opt/cua-driver; \
    tar -xzf /tmp/cua-driver.tar.gz -C /opt/cua-driver cua-driver; \
    rm /tmp/cua-driver.tar.gz; \
    /opt/cua-driver/cua-driver --version
# Mesa for apps on the owner's own screen (bin/on-screen; 2026-12-06): on Intentic OS desktop edition the host hands a
# sandbox that may draw its GPU's render nodes, and an app there draws with these instead of on the CPU. Chromium's
# dependencies above already bring EGL, GL and GBM with Mesa's Gallium drivers (named here so a change upstream cannot
# take them away); mesa-va-drivers adds Mesa's VA-API video decode for AMD and nouveau (47 kB on top of libgallium),
# libva-wayland2 lets a Wayland app use it. Vulkan (mesa-vulkan-drivers, 81 MB) is left out: Chromium draws through GL,
# and the drivers would also bring lavapipe, which bin/gpu-run then pins every Vulkan app to.
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \
    apt-get update && apt-get install -y --no-install-recommends libegl1 libegl-mesa0 libgl1-mesa-dri libgbm1 \
        mesa-va-drivers libva2 libva-drm2 libva-wayland2
