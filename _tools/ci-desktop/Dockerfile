# The desktop jobs' image (ghcr.io/intentic/ci-desktop) — desktop-check, desktop-verify and
# release run in this. Same reason ci-base exists, one layer further out: every one of those three jobs opened by
# apt-installing the Tauri build inputs and curl|sh-ing rustup, measured at 2m53s + 41s in release job
# 15686372011 and repeated per job per pipeline. Baked once here, all of it becomes free.
#
# Why a SEPARATE image rather than more lines in ci-base: webkit2gtk's dev headers, clang/llvm and the Windows
# cross-toolchain are ~1.5 GB that the verify, images and images-platform jobs have no use for.
# ci-base stays the small image every job pulls; this one is pulled by the three that build Rust.
#
# ponytail: FROM tracks ci-base's mutable `latest`, so the ci-desktop job below rebuilds when EITHER
# _tools/ci-base or _tools/ci-desktop changes — otherwise this image would silently pin a stale base.
# The base is wherever ci-base was just published — GHCR, which is where the pipeline puts it.
FROM ghcr.io/intentic/ci-base:latest

LABEL org.opencontainers.image.source=https://github.com/intentic/intentic

# Tauri/cargo-xwin inputs plus bundle tools: xdg-utils and file are required by AppImage, not just compilation.
# p7zip/rpm let verification inspect every installer; xz unpacks Zig, and jq reads Azure signing responses.
# osslsigncode handles file-held test certificates; release signing uses jsign below. build-desktop.sh carries the fallback installs.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev patchelf \
        build-essential libssl-dev pkg-config nsis lld llvm clang xdg-utils file p7zip-full rpm xz-utils \
        osslsigncode jq \
    && rm -rf /var/lib/apt/lists/*

# NVENC's API headers (ffnvcodec) and the libclang bindgen loads, for intentic-remoted's default `nvenc` feature
# (cast-core's build.rs binds nvEncodeAPI.h; nothing NVIDIA's is linked, the driver is opened at runtime). Without them
# ic-check's clippy and tests, netd-check's build and the release's build-remoted.sh all stop in cast-core's build
# script. A layer of its own so adding it rebuilds nothing above. NASM with them, for openh264's assembly: its build
# falls back to plain C without it, several times slower, and only build-remoted.sh says so.
RUN apt-get update \
    && apt-get install -y --no-install-recommends libffmpeg-nvenc-dev libclang-dev nasm \
    && rm -rf /var/lib/apt/lists/*

# JSIGN, the signer the release uses (WINDOWS_SIGN_TOOL=jsign): Authenticode against Azure Artifact Signing,
# where the private key lives in Microsoft's HSM and never in this image or a secret. It is Java, hence the
# headless JRE (~90 MB, the cost docs/ops/windows-code-signing.md weighs). `apt-get install ./x.deb` rather
# than dpkg -i so the .deb's own Java dependency resolves to the JRE named beside it.
# ponytail: version and sha256 from https://github.com/ebourg/jsign/releases — bump them together.
RUN jsign_version=7.5 jsign_sha=7b4a01ba81e9ee866f09a5e45d40c928707eb5286f4e20d4042c67a141ae5e62 \
    && curl -fsSL "https://github.com/ebourg/jsign/releases/download/${jsign_version}/jsign_${jsign_version}_all.deb" -o /tmp/jsign.deb \
    && echo "$jsign_sha  /tmp/jsign.deb" | sha256sum -c - \
    && apt-get update \
    && apt-get install -y --no-install-recommends default-jre-headless /tmp/jsign.deb \
    && rm -rf /var/lib/apt/lists/* /tmp/jsign.deb

# THE DOCKER ENGINE, not just the CLI ci-base bakes — the one thing the onboarding tier cannot borrow from the
# host. That tier serves its whole world on LOOPBACK ports (_tools/onboarding/src/docker.ts says why: the SPA's
# own CSP permits plain http to 127.0.0.1 and nowhere else), and it bind-mounts the per-run TLS pair into the
# containers it starts. A job container driving the HOST's daemon through a mounted socket breaks both at once:
# the ports are published on the host's loopback, which is not this process's, and a bind mount names a path in
# the host's filesystem, which is not this process's either — so the api came up with an empty /tls or the run
# died at the loopback check before it got that far (nightly run 34030369992). The fix is to put the daemon
# where the process is, which is these three packages plus `--privileged` on the job container.
#   docker-ce              dockerd itself
#   containerd.io          its runtime
#   docker-compose-plugin  the onboarding compose lane runs the wizard's own `docker compose up -d`, and
#                          ci-base bakes only the CLI and buildx, so `docker compose` did not exist here
#   iptables               dockerd publishes ports through it; the slim base ships none
RUN apt-get update \
    && apt-get install -y --no-install-recommends docker-ce containerd.io docker-compose-plugin iptables \
    && rm -rf /var/lib/apt/lists/*

# Rust, in the image rather than in $CARGO_HOME: the jobs point CARGO_HOME at the shared /ci-cache store for the
# registry, and a toolchain living there would be re-downloaded by any job whose PATH does not already have it.
# Splitting them is what makes the toolchain immutable-and-free and the registry shared-and-warm.
#   --profile minimal + rustfmt/clippy = exactly what desktop-check invokes, nothing else.
#   the msvc target + cargo-xwin = the Windows cross-build the release job runs; cargo-xwin from source is a
#   ~200-crate compile, which belongs in a rebuilt-on-change image and not in a release.
#   the musl + apple targets + cargo-zigbuild = the same trade for the other four `ic` binaries the release
#   attaches (build-ic.sh), and the same reason: a from-source compile does not belong in a release.
ENV RUSTUP_HOME=/usr/local/rustup \
    CARGO_HOME=/usr/local/cargo \
    PATH=/usr/local/cargo/bin:$PATH
# rustup-init itself is version- and checksum-pinned (not curl|sh of sh.rustup.rs); the toolchain it installs stays `stable`.
# Shasums from https://static.rust-lang.org/rustup/archive/<version>/<triple>/rustup-init.sha256 — bump
# together with build-desktop.sh's fallback.
RUN case "$(dpkg --print-architecture)" in \
        amd64) rustup_triple=x86_64-unknown-linux-gnu rustup_sha=b1c8cb14e30889e7e2999e6b69e62d9e9b9ffc0f4df8180564d306d9680e6c55 ;; \
        arm64) rustup_triple=aarch64-unknown-linux-gnu rustup_sha=9f608c142e0e38a78957d0661ba1dfaf0b6fb37184cfaa4b9a0aa57af6184282 ;; \
        *) echo "no rustup-init for $(dpkg --print-architecture)" >&2; exit 1 ;; \
    esac \
    && curl --proto '=https' --tlsv1.2 -fsSL "https://static.rust-lang.org/rustup/archive/1.29.3/$rustup_triple/rustup-init" \
        -o /tmp/rustup-init \
    && echo "$rustup_sha  /tmp/rustup-init" | sha256sum -c - \
    && chmod +x /tmp/rustup-init \
    && /tmp/rustup-init -y --no-modify-path --default-toolchain stable --profile minimal --component rustfmt,clippy \
    && rm /tmp/rustup-init \
    && rustup target add x86_64-pc-windows-msvc \
        x86_64-unknown-linux-musl aarch64-unknown-linux-musl x86_64-apple-darwin aarch64-apple-darwin \
    && cargo install --locked cargo-xwin cargo-zigbuild \
    && rm -rf "$CARGO_HOME/registry" "$CARGO_HOME/git"

# zig — the C compiler and linker cargo-zigbuild drives for those four targets: static musl for linux, because
# the connect one-liner runs on whatever distro the user has, and Mach-O for darwin. No Apple SDK is involved
# and none is needed — zig links ic against its own libSystem stub, and the Mach-O comes out with the macOS
# platform load command and the ad-hoc signature that dyld is the thing actually checking for.
#
# Baked because the release job proved the runtime fallback cannot work here: build-ic.sh installs zig with
# `pip3 install ziglang`, and this image carries python3 (node-gyp's) but no pip. prepareCmd died on "zig is
# required for the linux/darwin cross-builds" two and a half minutes in, with every desktop bundle already
# built and the version already computed — every release since the ic CLI landed failed there.
# Version and checksum pinned, like every other tool in these two images.
# ponytail: both shasums come from https://ziglang.org/download/index.json — bump them together.
RUN case "$(dpkg --print-architecture)" in \
        amd64) zig_arch=x86_64 zig_sha=70e49664a74374b48b51e6f3fdfbf437f6395d42509050588bd49abe52ba3d00 ;; \
        arm64) zig_arch=aarch64 zig_sha=ea4b09bfb22ec6f6c6ceac57ab63efb6b46e17ab08d21f69f3a48b38e1534f17 ;; \
        *) echo "no zig tarball for $(dpkg --print-architecture)" >&2; exit 1 ;; \
    esac \
    && curl -fsSL "https://ziglang.org/download/0.16.0/zig-$zig_arch-linux-0.16.0.tar.xz" -o /tmp/zig.tar.xz \
    && echo "$zig_sha  /tmp/zig.tar.xz" | sha256sum -c - \
    && mkdir -p /usr/local/zig \
    && tar -xJf /tmp/zig.tar.xz -C /usr/local/zig --strip-components=1 \
    && rm /tmp/zig.tar.xz \
    && ln -s /usr/local/zig/zig /usr/local/bin/zig

# Fail the image build, not some pipeline three days later, if any of the baked tooling is missing.
RUN cargo --version && rustc --version && cargo fmt --version && cargo clippy --version \
    && cargo xwin --version && cargo-zigbuild --version && zig version \
    && for t in x86_64-pc-windows-msvc x86_64-unknown-linux-musl aarch64-unknown-linux-musl \
                x86_64-apple-darwin aarch64-apple-darwin; do \
        rustup target list --installed | grep -qx "$t" || { echo "missing rust target $t" >&2; exit 1; }; \
    done \
    && pkg-config --exists webkit2gtk-4.1 && command -v makensis && command -v xdg-mime \
    && command -v file && command -v 7z && command -v rpm2archive && command -v osslsigncode && command -v jq \
    && jsign --version \
    && node --version && pnpm --version && docker --version \
    && dockerd --version && docker compose version && command -v iptables
