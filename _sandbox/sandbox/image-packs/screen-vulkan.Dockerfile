# Vulkan for apps on the owner's own screen, in every published image (2026-12-28): Mesa's drivers for real graphics chips,
# kept in /opt/screen-vulkan, where bin/on-screen alone points an app at them. PhotoCraft, LightCraft and EffectCraft
# (native-apps/debian/craft-apps.ts) compute on a GPU through Vulkan only, and PhotoCraft's first start on Intel's OpenGL
# ended in a crash. 67 MB, 14 MB to download.
# REJECTED: installing Debian's package, as the opt-in vulkan pack does. It registers lavapipe, Vulkan on the CPU, for the
# whole container, and measured in this image on the CPU every Chromium moved its WebGL from SwiftShader to lavapipe, two
# to three times slower, and apps that had drawn with OpenGL took it too: LightCraft's CPU use went from 76% to 366%.
# Taken out of the package instead, these are found by no other program, and that pack or a project's own
# `apt-get install mesa-vulkan-drivers` still installs whole on top; on-screen then leaves these alone.
# Left out with lavapipe: gfxstream and virtio, which draw on a virtual machine's GPU. The loader (libvulkan1) and every
# library a driver needs come with the browser pack; `satisfy` holds the build to that. The gate is each driver finding
# its libraries: no build has a graphics chip to ask.
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \
    set -eu; \
    apt-get update; \
    mkdir -p /tmp/screen-vulkan /opt/screen-vulkan/icd.d; \
    cd /tmp/screen-vulkan; \
    apt-get download mesa-vulkan-drivers; \
    apt-get satisfy -y --no-install-recommends "$(dpkg-deb -f mesa-vulkan-drivers_*.deb Depends)"; \
    dpkg-deb -x mesa-vulkan-drivers_*.deb mesa; \
    rm -f mesa/usr/share/vulkan/icd.d/lvp_* mesa/usr/share/vulkan/icd.d/gfxstream_* mesa/usr/share/vulkan/icd.d/virtio_*; \
    for manifest in mesa/usr/share/vulkan/icd.d/*.json; do \
        driver="$(jq -er .ICD.library_path "$manifest")"; \
        install -m 0644 mesa/usr/lib/*/"$driver" "/opt/screen-vulkan/$driver"; \
        jq --arg path "/opt/screen-vulkan/$driver" '.ICD.library_path = $path' "$manifest" > "/opt/screen-vulkan/icd.d/${manifest##*/}"; \
        if ldd "/opt/screen-vulkan/$driver" | grep 'not found'; then exit 1; fi; \
    done; \
    install -D -m 0644 -t /usr/share/drirc.d mesa/usr/share/drirc.d/*; \
    install -m 0644 mesa/usr/share/doc/mesa-vulkan-drivers/copyright /opt/screen-vulkan/copyright; \
    cd /; \
    rm -rf /tmp/screen-vulkan; \
    test -s /opt/screen-vulkan/icd.d/radeon_icd.json
