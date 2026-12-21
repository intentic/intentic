#!/bin/bash
# INTENTIC OS'S BASE ROOT FILESYSTEM, built into $1 from Fedora's packages by Fedora's own tool for it. Runs in the
# server Containerfile's builder stage (quay.io/fedora/fedora-bootc:44), and build.sh runs it the same way in a
# privileged container where an engine cannot give a build step the namespaces it needs (Containerfile says why).
#
# bootc-base-imagectl build-rootfs is how Fedora builds its own bootc images: rpm-ostree resolves the packages from the
# builder's repositories (Fedora's, GPG-checked), runs their scripts, builds the initramfs and generates the
# bootloader's update payload, then `bootc container lint` checks the result. `--manifest=minimal` is Fedora's smallest
# set: systemd, the kernel, bootc (with ostree, composefs and skopeo, which bootc requires), GRUB and shim for
# UEFI and BIOS, xfsprogs/e2fsprogs/dosfstools for `bootc install`, SELinux with container-selinux, tpm2-tools,
# systemd-resolved, kmscon, the CA store and dnf. Weak dependencies are off. Everything else is named below, each for
# what Intentic OS does with it. Fedora's standard image (what this used to start from) adds sssd, NFS, Samba, Python
# with boto, kdump, man pages, fwupd, toolbox, qemu-user-static for 17 architectures and more that nothing here uses.
#
# dnf stays (10 MB of the 1.9 GB): the desktop edition installs its packages on top of this image with it, which keeps
# the desktop the server edition's layers plus its own.
set -euo pipefail
TARGET="${1:?usage: rootfs.sh TARGET}"
CACHE="${CACHE:-/var/cache/intentic-os-base}"
MANIFESTS=/usr/share/doc/bootc-base-imagectl/manifests

packages=(
    # Sandboxes. Fedora's own Docker build (moby-engine) with buildx, which `ic` builds a sandbox's environment with,
    # and compose, which a sandbox written out as a Compose folder runs under. kata-containers runs a privileged
    # sandbox as a microVM (the `auto` isolation policy); it brings qemu-kvm-core, virtiofsd, dracut and busybox, from
    # which kata-osbuilder-generate.service builds the microVM's initrd at boot, and dbus-daemon, which its dracut
    # config asks for even though the system bus here is dbus-broker.
    moby-engine docker-buildx docker-compose kata-containers dbus-daemon iptables-nft
    # Updates and rollback: bootc is in the manifest; greenboot runs `ic os health` each boot and rolls back a
    # deployment that fails it (it requires rpm-ostree, for its own rollback). Not greenboot-default-health-checks:
    # its DNS and repository checks would roll back a box that booted fine but is offline. crun is the runtime the
    # image's podman is configured for, which `bootc install` runs to set up its image store: the manifest's podman
    # is satisfied by Docker's runc and installs without it, then fails there ("default OCI runtime crun not found").
    # podman itself is named too: bootc 1.17.6 made it a weak dependency (1.17.1 still required it), so from that
    # build the image had none, and `bootc upgrade` failed ("podman executable not found in PATH; it is required for
    # container image storage operations", view.sh's in-place update, 2026-12-21), as did disk.sh, which loads the
    # image into its podman store with the image's own podman.
    greenboot crun podman
    # The network. NetworkManager for wired, its Wi-Fi plugin with wpa_supplicant (`ic os network`), mDNS so the box
    # answers as <name>.local on the LAN where it pairs (nss-mdns brings avahi), chrony for the clock TLS needs, and
    # SSH both ways: sshd for the owner's keys, the client for a machine agent syncing with a sandbox elsewhere.
    NetworkManager NetworkManager-wifi wpa_supplicant nss-mdns chrony openssh-server openssh-clients iproute hostname
    # Firmware for the hardware a box is most likely to have: CPU microcode (microcode_ctl, in the manifest, is
    # Intel's), the shared linux-firmware set (wired NICs among it), and the Wi-Fi chips of Intel (dvm for the old
    # cards, mvm for the rest; mvm brings mld and the Bluetooth half with it), Qualcomm Atheros, MediaTek, Broadcom and
    # Realtek. GPU and sound firmware is the desktop edition's.
    linux-firmware amd-ucode-firmware iwlwifi-dvm-firmware iwlwifi-mvm-firmware atheros-firmware mt7xxx-firmware
    brcmfmac-firmware realtek-firmware
    # Drives: udisks opens, closes and powers off USB drives and memory cards (`ic os drives`); cryptsetup is what
    # tpm-enroll binds the installer's encrypted root to the TPM with, and what puts dracut's crypt module in the
    # initramfs that unlocks it.
    udisks2 cryptsetup
    # Who may do what: sudo for the intentic user's bootc and reboot verbs, polkit for its Wi-Fi and drive rules.
    sudo polkit
    # Swap, in RAM: zram-generator makes a compressed swap device at each boot (2026-12-07). Fedora's standard image
    # had it, and the minimal manifest does not, so from the move to this base (2026-12-05) a box had no swap at all:
    # the installer makes no swap partition. Every sandbox's swap bound (`ic sandbox shape --swap`, the workload
    # leaf's memory.swap.max) and its daemon leaf's memory.swap.max 0 then had nothing to bound, and the kernel, unable
    # to move an idle heap out of the way, could only drop the file cache everything runs from. Its config is ours
    # (/usr/lib/systemd/zram-generator.conf, which says the size and why): Fedora's is zram-generator-defaults, a weak
    # dependency, and weak dependencies are off here.
    zram-generator
    # The commands the image's own files and checks run: setfattr (the Containerfiles mark Intentic's own files for a
    # layer of their own), find, pkill, tar (ic), jq (checks.sh and view.sh read `bootc status` with it on the box),
    # keyutils (bootc), timezones, and growpart, with which bootc-generic-growpart (installed below) grows the root
    # partition of a raw or qcow2 disk to the drive it was written to.
    attr findutils procps-ng tar jq keyutils tzdata cloud-utils-growpart
)

# Fedora's minimal manifest, with docker and audio among the groups kept in /etc/group. A composed image keeps the
# groups its packages create in /usr/lib/group, read through nss-altfiles, and systemd-sysusers adds a member only to a
# group in /etc/group, so without these two the intentic user's `m intentic docker` and `m intentic audio`
# (rootfs/usr/lib/sysusers.d) do nothing on a box. (On Fedora's standard image dnf wrote docker into /etc/group itself;
# audio was never there, so the intentic user was never in it.) wheel, systemd-journal, tss and kvm are the minimal
# manifest's own list, repeated so it holds whether rpm-ostree appends an included list or replaces it. The file goes
# in the builder's manifest directory, where build-rootfs looks a manifest up by name; the builder is thrown away after.
cat > "$MANIFESTS/intentic-os.yaml" <<'EOF'
include: minimal.yaml
etc-group-members: [wheel, systemd-journal, tss, kvm, docker, audio]
EOF

args=(--manifest=intentic-os --no-docs --cachedir="$CACHE")
for package in "${packages[@]}"; do args+=("--install=$package"); done
mkdir -p "$CACHE"
/usr/libexec/bootc-base-imagectl build-rootfs "${args[@]}" "$TARGET"

# The first-boot root growth Fedora's standard image has (standard/generic-growfs.yaml): disk.sh's raw and qcow2 images
# carry a root sized for the image, and this grows it to the disk once it boots on a bigger one. The installer's
# partitioning grows the root itself.
install -m 0755 "$MANIFESTS/standard/bootc-generic-growpart" "$TARGET/usr/libexec/bootc-generic-growpart"
install -m 0644 "$MANIFESTS/standard/bootc-generic-growpart.service" \
    "$TARGET/usr/lib/systemd/system/bootc-generic-growpart.service"
mkdir -p "$TARGET/usr/lib/systemd/system/local-fs.target.wants"
ln -sf ../bootc-generic-growpart.service "$TARGET/usr/lib/systemd/system/local-fs.target.wants/"
