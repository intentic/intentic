# syntax=docker/dockerfile:1
# The sandbox image's Xvfb, whose XTEST pointer has scroll axes (patches/xorg-server-xtest-scroll.patch), compiled on the
# image's own Debian release (trixie), whose libraries it links, and exported as opt/castd/bin/Xvfb beside castd
# (_tools/scripts/image/build-castd.sh). The context is castd's own directory.
FROM debian:trixie-20260918-slim@sha256:a99cfc517144bc59b1978475ec53b46ecabec7e43635402ee5b77cc54cd1b20a AS build
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \
    apt-get update && apt-get install -y --no-install-recommends \
        ca-certificates curl gcc libc6-dev patch xz-utils pkg-config \
        meson ninja-build x11proto-dev xtrans-dev xfonts-utils x11-xkb-utils libpixman-1-dev libxkbfile-dev \
        libxfont-dev libfontenc-dev libfreetype-dev libxcvt-dev libxau-dev libxdmcp-dev libxcb1-dev libxshmfence-dev \
        libgcrypt20-dev libbsd-dev libmd-dev libepoxy-dev libssl-dev mesa-common-dev libgl-dev
COPY image/build-xvfb.sh /src/image/
COPY patches/xorg-server-xtest-scroll.patch /src/patches/
RUN /src/image/build-xvfb.sh && strip /opt/castd/bin/Xvfb

FROM scratch
COPY --from=build /opt/castd /opt/castd
