#!/bin/bash
# NVIDIA'S DRIVER FOR THE NVIDIA IMAGE, built in Containerfile.nvidia's `build` stage, whose layers never reach the
# image. One step per subcommand, each a RUN of its own:
#
#   kernel           kernel-devel of exactly the kernel this image boots, and the compiler; any other version stops here
#   driver OUT       the driver's userspace and GSP firmware from NVIDIA's .run, laid out under OUT as installed
#   modules DIR      NVIDIA's open kernel modules compiled from source against that kernel-devel, debug info stripped
#   sign DIR OUT     DIR's modules signed with the machine owner key (the build secret mok_key, certificate
#                    /tmp/mok.pem), each signature checked against the certificate, laid out under OUT with the
#                    certificate a machine enrolls and driver.json
#
# NVIDIA_VERSION, NVIDIA_SOURCE_SHA256 and NVIDIA_RUN_SHA256 are Containerfile.nvidia's pins. Downloads are checked
# against them before anything reads them, and kept in /var/cache/intentic-os-nvidia, a build cache mount.
set -euo pipefail
CACHE=/var/cache/intentic-os-nvidia
# Not nvidia-peermem: it is GPUDirect RDMA for InfiniBand adapters, which loads only beside Mellanox's own stack.
MODULES=(nvidia nvidia-modeset nvidia-drm nvidia-uvm)
die() { echo "Containerfile.nvidia: $*" >&2; exit 1; }

# The kernel this image boots: the one /usr/lib/modules holds a vmlinuz for, and the kernel-core rpm installed.
image_kernel() {
    local found=() dir installed
    for dir in /usr/lib/modules/*/; do
        [ -e "$dir/vmlinuz" ] && found+=("$(basename "$dir")")
    done
    [ "${#found[@]}" -eq 1 ] || die "this image should boot one kernel, and /usr/lib/modules holds ${found[*]:-none}"
    installed=$(rpm -q --qf '%{VERSION}-%{RELEASE}.%{ARCH}\n' kernel-core) || die "kernel-core is not installed"
    [ "$installed" = "${found[0]}" ] || die "/usr/lib/modules/${found[0]} is not the kernel-core installed ($installed)"
    echo "${found[0]}"
}

# fetch URL SHA256 NAME: NAME in the cache, downloaded unless the copy there already has the pinned sha256. Prints its
# path. A download that does not match is deleted and the build stops.
fetch() {
    local url="$1" sum="$2" file="$CACHE/$3"
    mkdir -p "$CACHE"
    if ! printf '%s  %s\n' "$sum" "$file" | sha256sum --check --status 2>/dev/null; then
        echo "Containerfile.nvidia: downloading $url" >&2
        curl -fsSL --retry 3 -o "$file.part" "$url" || die "could not download $url"
        mv -f "$file.part" "$file"
        if ! printf '%s  %s\n' "$sum" "$file" | sha256sum --check --status; then
            rm -f "$file"
            die "$url is not the file Containerfile.nvidia pins (sha256 $sum)"
        fi
    fi
    echo "$file"
}

kernel() {
    local kver release arch devel
    kver=$(image_kernel)
    local dnf=(dnf -y --setopt=keepcache=1 --setopt=install_weak_deps=False --setopt=tsflags=nodocs)
    local tools=(gcc make binutils kmod openssl curl zstd jq)
    if ! "${dnf[@]}" install "kernel-devel-$kver" "${tools[@]}"; then
        # The base was built when its kernel was Fedora's newest. Once a newer one is pushed, the updates repository
        # carries only that one's kernel-devel; Fedora's updates archive keeps every update ever pushed, signed with the
        # same key.
        release=$(rpm -E %fedora)
        arch=$(rpm -E %_arch)
        echo "Containerfile.nvidia: kernel-devel-$kver is not in Fedora's repositories any more; trying its updates archive" >&2
        "${dnf[@]}" \
            --repofrompath="intentic-updates-archive,https://fedoraproject-updates-archive.fedoraproject.org/fedora/$release/$arch/" \
            --setopt=intentic-updates-archive.gpgcheck=1 \
            --setopt="intentic-updates-archive.gpgkey=file:///etc/pki/rpm-gpg/RPM-GPG-KEY-fedora-$release-$arch" \
            install "kernel-devel-$kver" "${tools[@]}" \
            || die "kernel-devel-$kver is in none of Fedora's repositories, so nothing can be built for this image's kernel"
    fi
    devel=$(rpm -q --qf '%{VERSION}-%{RELEASE}.%{ARCH}\n' kernel-devel)
    [ "$devel" = "$kver" ] || die "kernel-devel is $devel, but this image boots $kver"
    [ "$(cat "/usr/src/kernels/$kver/include/config/kernel.release")" = "$kver" ] \
        || die "/usr/src/kernels/$kver is not the source of $kver"
    echo "Containerfile.nvidia: building against kernel-devel-$kver, the kernel this image boots"
}

# put_lib FILE [LINK...]: one of the driver's libraries into /usr/lib64, with the sonames that name it.
put_lib() {
    local file="$1"
    shift
    [ -f "$RUN_DIR/$file" ] || die "the .run has no $file"
    install -m 0755 "$RUN_DIR/$file" "$LIB/$file"
    local link
    for link in "$@"; do ln -s "$file" "$LIB/$link"; done
}

# What of the driver's userspace this image carries is what its screen draws with, and nothing else: sway renders with
# OpenGL ES through EGL on GBM, and the app's WebKitGTK through EGL on Wayland. Left out: GLX and the X driver (there is
# no X here), Vulkan (the desktop edition draws without it), CUDA, OpenCL, NVENC and NVDEC, VDPAU, OptiX and ray
# tracing, nvidia-settings, the suspend helpers and the persistence daemon. A sandbox never sees the host's libraries:
# its apps bring their own (docs/architecture/os.md, "The screen").
driver() {
    local out="$1" v="$NVIDIA_VERSION" run file
    run=$(fetch "https://download.nvidia.com/XFree86/Linux-x86_64/$v/NVIDIA-Linux-x86_64-$v-no-compat32.run" \
        "$NVIDIA_RUN_SHA256" "NVIDIA-Linux-x86_64-$v-no-compat32.run")
    RUN_DIR=/tmp/nvidia-run
    rm -rf "$RUN_DIR"
    # A makeself archive: --extract-only unpacks it and runs nothing of NVIDIA's installer.
    sh "$run" --extract-only --target "$RUN_DIR" >/dev/null
    [ "$(sed -n 2p "$RUN_DIR/.manifest")" = "$v" ] || die "the .run is not version $v"
    LIB="$out/usr/lib64"
    install -d "$LIB/gbm" "$out/usr/bin" "$out/usr/share/glvnd/egl_vendor.d" \
        "$out/usr/share/egl/egl_external_platform.d" "$out/usr/share/nvidia" "$out/usr/lib/firmware/nvidia/$v"

    # EGL and OpenGL ES, through glvnd: the vendor library, its core, the shader compilers the core links and opens,
    # and the GLES libraries glvnd dispatches to.
    put_lib "libEGL_nvidia.so.$v" libEGL_nvidia.so.0
    put_lib "libnvidia-eglcore.so.$v"
    put_lib "libnvidia-glsi.so.$v"
    put_lib "libnvidia-gpucomp.so.$v"
    put_lib "libnvidia-glvkspirv.so.$v"
    put_lib "libGLESv2_nvidia.so.$v" libGLESv2_nvidia.so.2
    put_lib "libGLESv1_CM_nvidia.so.$v" libGLESv1_CM_nvidia.so.1
    install -m 0644 "$RUN_DIR/10_nvidia.json" "$out/usr/share/glvnd/egl_vendor.d/"
    # GBM, which wlroots allocates the screen's buffers with: Mesa's libgbm finds NVIDIA's backend by the DRM driver's
    # name.
    put_lib "libnvidia-allocator.so.$v" libnvidia-allocator.so.1
    ln -s ../libnvidia-allocator.so.1 "$LIB/gbm/nvidia-drm_gbm.so"
    # EGL's external platforms: GBM, the compositor's, and Wayland, its clients' (both of NVIDIA's Wayland libraries,
    # as its installer installs them; the newer one is tried first). These carry versions of their own.
    local platform
    for platform in egl-gbm egl-wayland egl-wayland2; do
        file=$(cd "$RUN_DIR" && compgen -G "libnvidia-$platform.so.1.*") || die "the .run has no libnvidia-$platform"
        [ "$(wc -l <<< "$file")" = 1 ] || die "the .run has more than one libnvidia-$platform: $file"
        put_lib "$file" "libnvidia-$platform.so.1"
    done
    install -m 0644 "$RUN_DIR"/{15_nvidia_gbm,10_nvidia_wayland,09_nvidia_wayland2}.json \
        "$out/usr/share/egl/egl_external_platform.d/"
    # The OpenGL driver's per-application settings.
    install -m 0644 "$RUN_DIR/nvidia-application-profiles-$v-rc" "$out/usr/share/nvidia/"
    # nvidia-smi and NVML: the card, its driver and its temperature from the console, and from checks.sh.
    put_lib "libnvidia-ml.so.$v" libnvidia-ml.so.1
    install -m 0755 "$RUN_DIR/nvidia-smi" "$out/usr/bin/"
    # The libraries run nvidia-modprobe to make a /dev/nvidia* node they find missing, so it is setuid root, as NVIDIA
    # installs it; udev runs it as root first (60-intentic-nvidia.rules).
    install -m 4755 "$RUN_DIR/nvidia-modprobe" "$out/usr/bin/"
    # The GSP firmware NVIDIA's open modules cannot start a GPU without, where nvidia.ko asks for it
    # ("nvidia/<version>/", kernel-open/nvidia/nv.c).
    install -m 0644 "$RUN_DIR"/firmware/gsp_*.bin "$RUN_DIR"/firmware/ucodes_*.bin "$out/usr/lib/firmware/nvidia/$v/"
    install -D -m 0644 "$RUN_DIR/LICENSE" "$out/usr/share/licenses/nvidia-driver/LICENSE"
    rm -rf "$RUN_DIR"
}

modules() {
    local dir="$1" v="$NVIDIA_VERSION" kver src work m ko
    kver=$(image_kernel)
    [ -d "/usr/src/kernels/$kver" ] || die "no kernel-devel for $kver: run the kernel step first"
    src=$(fetch "https://github.com/NVIDIA/open-gpu-kernel-modules/archive/refs/tags/$v.tar.gz" \
        "$NVIDIA_SOURCE_SHA256" "open-gpu-kernel-modules-$v.tar.gz")
    work=/tmp/open-gpu-kernel-modules
    rm -rf "$work"
    mkdir -p "$work"
    tar -xzf "$src" -C "$work" --strip-components=1
    [ "$(sed -n 's/^NVIDIA_VERSION = //p' "$work/version.mk")" = "$v" ] || die "the source is not version $v"
    # Everything from source, the OS-agnostic core included (the .run's kernel-open ships that core prebuilt). The
    # build container's own kernel is the build host's, so the kernel is named, never taken from uname.
    make -C "$work" -j"$(nproc)" modules \
        SYSSRC="/usr/src/kernels/$kver" SYSOUT="/usr/src/kernels/$kver" KERNEL_UNAME="$kver" \
        NV_EXCLUDE_KERNEL_MODULES=nvidia-peermem
    rm -rf "$dir"
    mkdir -p "$dir"
    for m in "${MODULES[@]}"; do
        ko="$work/kernel-open/$m.ko"
        [ -f "$ko" ] || die "$m.ko was not built"
        [ "$(modinfo -F vermagic "$ko" | cut -d' ' -f1)" = "$kver" ] || die "$m.ko was built for another kernel than $kver"
        # Without its debug information (hundreds of MB of it). Before signing: the signature covers every byte
        # before it, so stripping a signed module would void it.
        strip --strip-debug -o "$dir/$m.ko" "$ko"
    done
    rm -rf "$work"
}

# verify_signature KO CERT: whether KO's appended signature verifies against CERT, as the kernel checks it. A signed
# module ends with the PKCS#7 signature, a 12-byte struct module_signature whose last 4 bytes are the signature's
# length (big-endian), and the 28-byte marker "~Module signature appended~\n"; the signature covers every byte before
# it. sign-file puts no certificate in the signature, so the certificate is the only signer offered.
verify_signature() {
    local ko="$1" cert="$2" size length tmp ok=0
    [ "$(tail -c 28 "$ko")" = "~Module signature appended~" ] || return 1
    size=$(stat -c %s "$ko")
    length=$(tail -c 32 "$ko" | head -c 4 | od -An -tu1 | awk '{ print $1 * 16777216 + $2 * 65536 + $3 * 256 + $4 }')
    tmp=$(mktemp -d)
    head -c "$((size - 40 - length))" "$ko" > "$tmp/module"
    tail -c "$((40 + length))" "$ko" | head -c "$length" > "$tmp/signature"
    openssl cms -verify -binary -inform DER -in "$tmp/signature" -content "$tmp/module" \
        -certfile "$cert" -nointern -noverify -out /dev/null 2> "$tmp/said" || { cat "$tmp/said" >&2; ok=1; }
    rm -rf "$tmp"
    return "$ok"
}

sign() {
    local dir="$1" out="$2" kver key=/run/secrets/mok_key cert=/tmp/mok.pem signer fingerprint dest m
    kver=$(image_kernel)
    [ -s "$key" ] || die "no machine owner key: build.sh passes it as the build secret mok_key (--mok-key)"
    openssl x509 -in "$cert" -noout 2>/dev/null || die "the certificate is not a PEM X.509 certificate"
    # The key must be the certificate's: a module signed by any other key would never load on a machine that enrolled
    # this certificate.
    [ "$(openssl pkey -in "$key" -pubout)" = "$(openssl x509 -in "$cert" -noout -pubkey)" ] \
        || die "the machine owner key is not the certificate's (signing/mok.pem)"
    signer=$(openssl x509 -in "$cert" -noout -subject -nameopt multiline | sed -n 's/^ *commonName *= //p')
    [ -n "$signer" ] || die "the certificate names no common name, which modinfo shows as each module's signer"
    dest="$out/usr/lib/modules/$kver/extra/nvidia"
    mkdir -p "$dest" "$out/usr/lib/intentic-os/nvidia"
    openssl x509 -in "$cert" -outform DER -out "$out/usr/lib/intentic-os/nvidia/mok.der"
    for m in "${MODULES[@]}"; do
        install -m 0644 "$dir/$m.ko" "$dest/$m.ko"
        "/usr/src/kernels/$kver/scripts/sign-file" sha256 "$key" "$out/usr/lib/intentic-os/nvidia/mok.der" "$dest/$m.ko"
        [ "$(modinfo -F signer "$dest/$m.ko")" = "$signer" ] || die "$m.ko is not signed by $signer"
        verify_signature "$dest/$m.ko" "$cert" || die "$m.ko's signature does not verify against the certificate"
    done
    # What the box reads (`ic os nvidia`, intentic-nvidia-key, checks.sh): the versions, the signer modinfo shows, and
    # the certificate's SHA-1 fingerprint as mokutil lists it (lowercase, colon-separated).
    fingerprint=$(openssl x509 -in "$cert" -noout -fingerprint -sha1 | cut -d= -f2 | tr 'A-F' 'a-f')
    jq -n --arg version "$NVIDIA_VERSION" --arg kernel "$kver" --arg signer "$signer" --arg fingerprint "$fingerprint" \
        '{version: $version, kernel: $kernel, signer: $signer, fingerprint: $fingerprint}' \
        > "$out/usr/lib/intentic-os/nvidia/driver.json"
    echo "Containerfile.nvidia: signed ${MODULES[*]} for $kver as \"$signer\" ($fingerprint)"
}

step="${1:?usage: stage.sh kernel | driver OUT | modules DIR | sign DIR OUT}"
shift
case "$step" in
    kernel) kernel ;;
    driver) driver "${1:?usage: stage.sh driver OUT}" ;;
    modules) modules "${1:?usage: stage.sh modules DIR}" ;;
    sign) sign "${1:?usage: stage.sh sign DIR OUT}" "${2:?usage: stage.sh sign DIR OUT}" ;;
    *) die "unknown step $step" ;;
esac
