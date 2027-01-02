# Headed Chromium/Xvfb plus capture, input and desktop tools; keep display-specific tools out of core.
# First what Chromium needs of the system, which Playwright names, and the small ffmpeg Playwright records with.
# Liberation/emoji fonts keep screenshots faithful; fonts-noto-cjk draws Chinese, Japanese and Korean pages, which showed
# boxes (2026-11-19: the person's own window is a browser they read the web in, not only a test target; rejected
# leaving CJK to an owner's overlay, which no owner knew to add).
# libxkbcommon-x11-0: winit (Bevy, most Rust games and GUIs) dlopens it for keyboard input on X11, and exits without it
# before opening a window, so a repo's Start that opens a window on this desktop needs it.
# For castd, the media daemon every image carries (_sandbox/castd): PulseAudio for each window's sound (a null sink per
# display, browser/media/cast-audio.ts) with the client library castd opens to hear it (libpulse0), and xsettingsd for
# the window's pixel ratio (browser/media/screen-fit.ts). Here rather than beside castd, since only an image with a
# browser has a window for it to show.
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \
    --mount=type=cache,target=/root/.npm \
    npx --yes playwright@1.66.1 install-deps chromium \
    && npx --yes playwright@1.66.1 install ffmpeg \
    && apt-get update && apt-get install -y --no-install-recommends xvfb ffmpeg xdotool openbox wmctrl xclip x11-utils libxkbcommon-x11-0 fonts-noto-color-emoji fonts-liberation \
        fonts-dejavu-core fonts-noto-cjk libpulse0 pulseaudio pulseaudio-utils xsettingsd
# Accessibility for the sandbox desktop (desktop/agent-desktop.ts), its own layer so a bump never re-fetches the packages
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
# The browser itself: our own build of Chromium (_editor/browser-engine/scripts/chrome.sh; .github/workflows/browser-chrome.yml
# publishes one of every version once the sandbox's browser tests pass on it), which plays H.264 and AAC and is on the
# version Chrome's security fixes come to. It stands where the Playwright of the catalog looks for its own, so chromium.executablePath()
# and every script find it; Playwright names that folder, and the archive's platform is Playwright's word for it too.
# The version, its build and both checksums are one of _tools/scripts/tools/tool-pins.mjs's, moved by the tool bump, and CI's
# browser jobs install the same one (_tools/scripts/ci/install-chromium.sh reads it here). Last, so a bump re-fetches nothing else.
# The headless shell's path is a link to it: a bare `chromium.launch()` is headless, headless asks for the shell, and
# Playwright starts Chromium there with the same flags as `channel: "chromium"`, so a script an agent writes without a
# channel launches instead of failing. The picture at the end is such a launch.
ARG CHROMIUM_VERSION=156.0.8078.159
ARG CHROMIUM_BUILD=ca4584cf
RUN --mount=type=cache,target=/root/.npm \
    set -eu; arch="$(dpkg --print-architecture)"; \
    case "$arch" in \
      amd64) platform=linux64; chromium_sha=334124a8a9a6e52760be7008483a597c2841844b554e93c543e08fb318fc2979 ;; \
      arm64) platform=linux-arm64; chromium_sha=91744f13159aed367034d150a1a16f6d7105c5e1725a1bbd1cdda68257e490a0 ;; \
      *) echo "Unsupported architecture for Chromium: $arch" >&2; exit 1 ;; \
    esac; \
    curl -fsSL --retry 5 --retry-all-errors "https://github.com/intentic/intentic/releases/download/browser-engine/chrome-${CHROMIUM_VERSION}-${CHROMIUM_BUILD}-${platform}.tar.zst" -o /tmp/chromium.tar.zst; \
    echo "$chromium_sha  /tmp/chromium.tar.zst" | sha256sum -c -; \
    browser="$(npx --yes playwright@1.66.1 install --dry-run chromium | sed -n 's/^ *Install location: *//p' | grep '/chromium-')"; \
    shell="$(dirname "$browser")/chromium_headless_shell-${browser##*/chromium-}"; \
    rm -rf "$browser" "$shell"; \
    mkdir -p "$browser/chrome-$platform" "$shell/chrome-headless-shell-$platform"; \
    zstd -q -d --long=26 -c /tmp/chromium.tar.zst | tar -xf - -C "$browser/chrome-$platform" --strip-components=1; \
    rm /tmp/chromium.tar.zst; \
    ln -s "../../${browser##*/}/chrome-$platform/chrome" "$shell/chrome-headless-shell-$platform/chrome-headless-shell"; \
    touch "$browser/INSTALLATION_COMPLETE" "$browser/DEPENDENCIES_VALIDATED" "$shell/INSTALLATION_COMPLETE" "$shell/DEPENDENCIES_VALIDATED"; \
    "$browser/chrome-$platform/chrome" --version; \
    npx --yes playwright@1.66.1 screenshot --browser chromium about:blank /tmp/chromium.png; \
    rm -rf /tmp/chromium.png /root/.config/chromium
# No `.links` entry of Playwright's names this browser, and a `playwright install` of another version deletes what none
# does: the daemon's browser tools and every repo's Playwright then failed with "Executable doesn't exist" until a
# recreate (2026-12-08: `docker diff` of the dev sandbox read `D /root/.cache/ms-playwright/chromium-1248`). This keeps
# it; what agents install beside it lasts only until the container is recreated.
ENV PLAYWRIGHT_SKIP_BROWSER_GC=1
