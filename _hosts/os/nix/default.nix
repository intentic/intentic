# Everything the image is made of that is not ours, and the tools that make it, at one pinned revision.
#
#   parts       what is laid over the root: the container engine, the firewall's and the file system's tools, Wi-Fi's
#               key exchange, a shell, time zones and certificates, and what starts it all with Secure Boot on. Every
#               program in it is static.
#   desktop     what the desktop edition has beyond the server's: ./desktop.nix
#   firmware    what the drivers load into devices, all of it; ../image/assemble.sh takes what this kernel's modules name
#   nvidia      NVIDIA's driver, which both editions have: ./nvidia.nix
#   microcode   processor updates, as ../image/microcode.py wants them
#   env         a file to source: the toolchain for the kernel, the base and the image, and for the tests
#   nvidiaEnv   another: where NVIDIA's driver is
#
# `app` is the desktop app's .deb, which only the desktop edition has.
# system is where the tools run. arch is what they build.
{ system ? builtins.currentSystem, arch ? (if system == "aarch64-linux" then "arm64" else "amd64"), app ? "" }:
assert builtins.elem system [ "x86_64-linux" "aarch64-linux" ];
assert arch == "arm64" || (arch == "amd64" && system == "x86_64-linux");
let
  pkgs = import (fetchTarball {
    url = "https://github.com/NixOS/nixpkgs/archive/08188e72276848880a783b2a36619fe3766f3173.tar.gz";
    sha256 = "05hb68adgdddsb2vdy62pfarwnpq1rxnibb9xc0j46jwbx7rfaj7";
  }) { inherit system; config.allowUnsupportedSystem = true; config.allowUnfree = true; };
  inherit (pkgs) lib;
  arm = arch == "arm64";
  cpu = if arm then "aarch64" else "x86_64";
  efi = if arm then "aa64" else "x64";
  cross = system != "${cpu}-linux";
  static = if cross then pkgs.pkgsCross.aarch64-multiplatform.pkgsStatic else pkgs.pkgsStatic;
  emulator = if cross then pkgs.qemu else pkgs.qemu_kvm;

  docker = pkgs.fetchurl {
    url = "https://download.docker.com/linux/static/stable/${cpu}/docker-29.10.2.tgz";
    sha256 = if arm then "99b00c61e432feedd1c723fb95c9d8b639e7d46948d527346764f467611d205f"
      else "6813af07af22b513006ef8c5a06ce9de8e19342274fdd300999ebd11ef5501d9";
  };

  # `ic` builds a sandbox's own environment with the first and runs one kept as a Compose folder with the second.
  buildx = pkgs.fetchurl {
    url = "https://github.com/docker/buildx/releases/download/v0.38.1/buildx-v0.38.1.linux-${arch}";
    sha256 = if arm then "3b83b3731916ba433feccaaa689fe5bcdc81c641d92c8e6c2ea865dfa141c97a"
      else "e25d5cd675092bb5d1d03632fdc46cdf3fede7b514dc5f023a105e00d3ce5ad4";
  };
  compose = pkgs.fetchurl {
    url = "https://github.com/docker/compose/releases/download/v5.8.1/docker-compose-linux-${cpu}";
    sha256 = if arm then "e169103deb35aa6633a78eca0a2a0658275d573dd689a33c839c71badfa00cce"
      else "cf2713394ca63900da5d00e0be12045634cea93a504e1ab2f2ae24eed7f2d359";
  };

  # What a PC with Secure Boot on starts. It trusts what Microsoft signed and nothing of ours, and Microsoft signs `shim` for
  # a distribution, which then starts what the PC's owner trusts too: once, on its blue screen (`mm${efi}.efi`), they confirm our
  # key. This is Debian's, because it has both of Microsoft's signatures, the one new PCs will want (2023) and the one old PCs
  # know (2011). A newer one is only as good as it has both: `sbverify --list`. The third package is for its licences.
  shim = let
    debian = path: x64: aa64: pkgs.fetchurl {
      url = "https://snapshot.debian.org/archive/debian/20260701T000000Z/pool/main/s/${path}_${arch}.deb";
      sha256 = if arm then aa64 else x64;
    };
    signed = debian "shim-signed/shim-signed_1.51+16.1-2"
      "993868c31cca3eab054a0c51c124a4a8b3904f49fb002feb4b09cb9415200e74"
      "ad83dab5f01f550344e71dce28ef9d50d02251c96699828c1899c6d284f5cf54";
    helpers = debian "shim-helpers-${arch}-signed/shim-helpers-${arch}-signed_1+16.1+2"
      "6a6d340710ffc067198af33785d1e04836b2cc0d259ec4b080a06604d333a8cb"
      "d1eab420871ff3d5f7cc93836274f6873fd1960db171f6d6231b276f68c1cd1a";
    built = debian "shim/shim-unsigned_16.1-2"
      "65ee29801e47cd8dccdc73e4eb785271450862a2141842490f79ae3bd1ba5e4d"
      "44d4a604bd25263e8bc5dd3d72f47f0ff9a361429614f09fe89748b1a8eb0402";
  in pkgs.runCommand "shim-16.1" { nativeBuildInputs = [ pkgs.binutils-unwrapped pkgs.xz ]; } ''
    for deb in ${signed} ${helpers} ${built}; do ar p $deb data.tar.xz | tar -xJ; done
    install -D -m 644 usr/lib/shim/shim${efi}.efi.signed $out/shim${efi}.efi
    install -m 644 usr/lib/shim/mm${efi}.efi.signed $out/mm${efi}.efi
    install -m 644 usr/share/doc/shim-unsigned/copyright $out/copyright
  '';

  # Only the two programs a machine needs, without the scrubber (Python) and Unicode tables (ICU).
  xfsprogs = (static.xfsprogs.override { python3 = pkgs.python3; }).overrideAttrs (o: {
    doCheck = false;
    doInstallCheck = false;
    buildInputs = builtins.filter (p: !(lib.hasInfix "icu" (p.name or ""))) o.buildInputs;
    outputs = [ "out" ];
    postInstall = "";
    preFixup = "";
    postFixup = "";
    installPhase = "mkdir -p $out/bin; cp mkfs/mkfs.xfs repair/xfs_repair $out/bin/";
    configureFlags = (o.configureFlags or [ ]) ++ [ "--disable-libicu" "--enable-scrub=no" ];
  });

  # As it was released, byte for byte: its standard library was compiled by exactly this program and is refused by any
  # other, one with another loader written into it too. So the machine that builds needs a C library in the usual place.
  blood = pkgs.stdenv.mkDerivation {
    name = "blood-0.0.28";
    src = pkgs.fetchurl {
      url = "https://github.com/anomalyco/blood/releases/download/v0.0.28/blood-0.0.28-linux-${if system == "aarch64-linux" then "arm64" else "x86_64"}.tar.gz";
      sha256 = if system == "aarch64-linux" then "657610f36a2c0b04148a651f2f1308f58ef304e11f2991a4b7e0ad2207db1bce"
        else "6722f48ec0407017595c0539682077132385607710f1657e3766884a6483365b";
    };
    dontUnpack = true;
    dontStrip = true;
    dontPatchELF = true;
    dontFixup = true;
    installPhase = ''
      mkdir -p $out/opt/blood $out/bin
      tar -xzf $src -C $out/opt/blood
      bin=$(find $out/opt/blood -name blood -type f | head -1)
      ln -s "$bin" $out/bin/blood
    '';
  };

  # The C library the base is linked with, laid out as Blood looks for it.
  muslSysroot = pkgs.runCommand "musl-sysroot" { } ''
    mkdir -p $out/usr/lib/${cpu}-linux-musl $out/usr/include
    cp -L ${lib.getLib static.musl}/lib/* $out/usr/lib/${cpu}-linux-musl/
    ln -s ${lib.getDev static.musl}/include $out/usr/include/${cpu}-linux-musl
    # A GCC for static programs only keeps all of it in libgcc.a, and Blood asks for both by name.
    printf '!<arch>\n' > $out/usr/lib/${cpu}-linux-musl/libgcc_eh.a
  '';

  # What Blood links with. It names the machine's own GCC for the few objects every static program starts and ends with;
  # they come from the pinned one instead. Its test programs are linked for this machine and need its loader named.
  bloodCC = pkgs.writeShellScript "blood-cc" ''
    clang=${pkgs.llvmPackages_22.clang-unwrapped}/bin/clang
    case " $* " in
      *" --gcc-toolchain="*)
        args=()
        for a in "$@"; do case $a in --gcc-toolchain=*) a=--gcc-toolchain=${static.stdenv.cc.cc} ;; esac; args+=("$a"); done
        exec $clang -fuse-ld=lld "''${args[@]}" ;;
      *" -c "* | *" -static"* | *" -shared "* | *musl* | *" --version "* | *" -r "*) exec $clang "$@" ;;
    esac
    exec ${pkgs.clang}/bin/clang "$@"
  '';

  # Virtual machines for sandboxes that are not trusted: Kata's runtime with its own hypervisor in it, a kernel for
  # the guest, and its Ubuntu for one library. Four files of a release of a gigabyte.
  kata = pkgs.runCommand (if arm then "kata-4.5.0-arm64-microvm" else "kata-4.5.0-microvm") {
    nativeBuildInputs = [ pkgs.curl pkgs.zstd pkgs.gnutar ];
    SSL_CERT_FILE = "${pkgs.cacert}/etc/ssl/certs/ca-bundle.crt";
    outputHashMode = "recursive";
    outputHashAlgo = "sha256";
    outputHash = if arm then "sha256-xZu/kegX+u2rmDt+LVE6PhWOlyJ53rsLrBDZGwrPGxw="
      else "sha256-Qt937d+SMIjYU2ieGtY0SfZXfLyPdZu78TvbxF8UJSo=";
  } ''
    mkdir -p $out x
    curl -fsSL https://github.com/kata-containers/kata-containers/releases/download/4.5.0/kata-static-4.5.0-${arch}.tar.zst | zstd -dc | tar -x -C x \
      ./opt/kata/runtime-rs/bin/containerd-shim-kata-v2 \
      ./opt/kata/share/kata-containers/vmlinux-6.18.62-216-dragonball-experimental \
      ./opt/kata/share/kata-containers/kata-ubuntu-resolute.image \
      ./opt/kata/share/defaults/kata-containers/runtime-rs/configuration-dragonball.toml
    find x -type f -exec cp {} $out/ \;
    chmod 644 $out/*
  '';

  # Kata's program inside the virtual machine, from source for one correction and to be static. Its guest is an Ubuntu
  # with systemd, which takes longer to start than the guest's kernel does; ours is this and the base (../image/assemble.sh).
  kataAgent = static.rustPlatform.buildRustPackage {
    pname = "kata-agent";
    version = "4.5.0";
    src = pkgs.fetchFromGitHub {
      owner = "kata-containers";
      repo = "kata-containers";
      tag = "4.5.0";
      hash = "sha256-l/CPjZ5MoHQApnSienBuGBC5rXcTZsa5RQNUZ9Xacp0=";
    };
    cargoHash = "sha256-CnCqw9yE+8iog9aMmq2HjV7flcU1CX7N6Q6uQUZkfsI=";
    patches = [ ./kata-agent.patch ];
    postPatch = ''
      sed "s|@AGENT_VERSION@|4.5.0|; s|@API_VERSION@|0.0.1|; s|@VERSION_COMMIT@|4.5.0|; s|@COMMIT@|4.5.0|; s|@AGENT_NAME@|kata-agent|; s|@BINDIR@|/usr/bin|" \
        src/agent/src/version.rs.in > src/agent/src/version.rs
    '';
    buildAndTestSubdir = "src/agent";
    buildFeatures = [ "seccomp" ];
    nativeBuildInputs = [ pkgs.protobuf ];
    buildInputs = [ static.libseccomp ];
    env = {
      LIBSECCOMP_LINK_TYPE = "static";
      LIBSECCOMP_LIB_PATH = "${static.libseccomp.lib}/lib";
      AWS_LC_SYS_CMAKE_BUILDER = "0";
    };
    # Its cryptography comes from the crate's own source; the hook asks for a library of the system's.
    preBuild = "export AWS_LC_SYS_USE_SYSTEM=0";
    doCheck = false;
  };

  # A C library, taken from the Ubuntu in Kata's guest. Nothing of the system is linked with it, but the machine's agent is,
  # and so is most of what an owner downloads to run. Nixpkgs' own looks for libraries in /nix/store alone.
  glibc = pkgs.runCommand "a-c-library-for-downloads" { nativeBuildInputs = [ pkgs.erofs-utils pkgs.python3 ]; } ''
    python3 - ${kata}/kata-ubuntu-*.image root.erofs <<'E'
    import struct, sys
    image = open(sys.argv[1], "rb")
    start, size = struct.unpack("<II", image.read(512)[446 + 8 : 446 + 16])
    image.seek(start * 512)
    open(sys.argv[2], "wb").write(image.read(size * 512))
    E
    fsck.erofs --extract=x root.erofs > /dev/null
    mkdir -p $out
    cp -L x/usr/lib/${cpu}-linux-gnu/{${if arm then "ld-linux-aarch64.so.1" else "ld-linux-x86-64.so.2"},libc.so.6,libm.so.6,libdl.so.2,libpthread.so.0,librt.so.1,libutil.so.1,libresolv.so.2,libnss_dns.so.2,libnss_files.so.2,libgcc_s.so.1,libstdc++.so.6} $out/
  '';

  tools = with pkgs; [
    llvmPackages_22.clang-unwrapped llvmPackages_22.lld llvmPackages_22.llvm
    flex bison gnumake bc perl python3 kmod cpio zstd xz rsync gawk gnused findutils diffutils patch curl
    erofs-utils util-linux cryptsetup mtools dosfstools gptfdisk sbsigntool openssl.bin
    emulator swtpm openssh coreutils bash gnugrep file gnutar gzip which
  ];
  headers = with pkgs; [ openssl elfutils zlib ];
in
rec {
  inherit kataAgent;

  parts = pkgs.runCommand "intentic-os-parts" { } ''
    mkdir -p $out/usr/bin $out/usr/share $out/usr/lib/os $out/usr/lib/firmware $out/etc/ssl/certs
    tar -xzf ${docker} --strip-components=1 -C $out/usr/bin
    cp ${static.nftables}/bin/nft ${static.busybox}/bin/busybox $out/usr/bin/
    cp ${xfsprogs}/bin/* $out/usr/bin/
    cp ${static.wpa_supplicant}/bin/wpa_supplicant $out/usr/bin/
    install -D -m 644 -t $out/usr/lib/os/start ${shim}/*.efi
    install -D -m 644 ${shim}/copyright $out/usr/share/licenses/shim/copyright
    # What scripts of the machine's agent, and of anybody working here, take for granted.
    cp ${static.curlMinimal}/bin/curl ${static.bash}/bin/bash ${static.openssh}/bin/{ssh,ssh-keygen,ssh-keyscan} $out/usr/bin/
    # The listener is the base's. OpenSSH separates authentication, the monitor and the owner's session.
    cp ${static.openssh}/bin/sshd ${static.openssh}/libexec/{sshd-session,sshd-auth} $out/usr/lib/os/
    install -D -m 755 ${buildx} $out/usr/lib/docker/cli-plugins/docker-buildx
    install -D -m 755 ${compose} $out/usr/lib/docker/cli-plugins/docker-compose
    ${pkgs.llvmPackages_22.llvm}/bin/llvm-strip -o $out/usr/lib/os/microvm-runtime ${kata}/containerd-shim-kata-v2
    chmod 755 $out/usr/lib/os/microvm-runtime
    # The engine finds it by this name, and it is the base, which starts the real one (../base/microvm.blood).
    ln -s os $out/usr/bin/containerd-shim-kata-v2
    mkdir -p $out/usr/share/kata $out/etc/kata-containers/runtime-rs
    cp ${kata}/vmlinux-* $out/usr/share/kata/vmlinux
    mkdir -p $out/usr/share/kata/guest/usr/bin
    ${pkgs.llvmPackages_22.llvm}/bin/llvm-strip -o $out/usr/share/kata/guest/usr/bin/kata-agent ${kataAgent}/bin/kata-agent
    chmod 755 $out/usr/share/kata/guest/usr/bin/kata-agent
    cp ${glibc}/* $out/usr/lib/
    ln -s /run/os/microvm.toml $out/etc/kata-containers/runtime-rs/configuration.toml
    cp ${pkgs.cacert}/etc/ssl/certs/ca-bundle.crt $out/etc/ssl/certs/ca-certificates.crt
    cp ${pkgs.wireless-regdb}/lib/firmware/regulatory.db* $out/usr/lib/firmware/
    # Times as they were and will be, without the two copies that count leap seconds or list the names again.
    cp -r ${pkgs.tzdata}/share/zoneinfo $out/usr/share/zoneinfo
    chmod -R u+w $out/usr/share/zoneinfo
    rm -rf $out/usr/share/zoneinfo/{right,posix}
  '';

  # The console's letters: the one font for it that has those of every language with a Latin, Greek or Cyrillic alphabet.
  consoleFonts = pkgs.runCommand "intentic-console-fonts" { } ''
    mkdir $out
    for size in 16 32; do gunzip -c ${pkgs.terminus_font}/share/consolefonts/ter-v''${size}n.psf.gz > $out/ter-v''${size}n.psf; done
    tar -xOf ${pkgs.terminus_font.src} --wildcards '*/OFL.TXT' > $out/OFL.txt
  '';

  cursors = pkgs.runCommand "intentic-cursors" {
    nativeBuildInputs = with pkgs; [ python3 resvg xcursorgen ];
  } ''
    python3 ${../cursors}/build.py "$out/share/icons"
  '';

  # A native window in a browser tab floats over its pane. Only the compositor can keep it inside that pane.
  desktop = import ./desktop.nix {
    inherit cursors;
    deb = app;
    pkgs = pkgs // {
      sway-unwrapped = pkgs.sway-unwrapped.overrideAttrs (old: {
        patches = old.patches ++ [ ./sway-tabs.patch ];
      });
      # A locked screen says that it is one.
      swaylock = pkgs.swaylock.overrideAttrs (old: { patches = (old.patches or [ ]) ++ [ ./swaylock-pin-field.patch ]; });
      # A paired device could overflow the stack of 5.87 (CVE-2026-85218), which Nixpkgs still has. Take this away once its
      # own is as new: https://github.com/NixOS/nixpkgs/pull/591835
      bluez = pkgs.bluez.overrideAttrs (old: {
        version = "5.88";
        # One of its patches is in this version already, the other is for its tools, and one of those is gone.
        patches = [ ];
        postInstall = builtins.replaceStrings [ "install -Dm755 attrib/gatttool $out/bin/gatttool" ] [ "" ] old.postInstall;
        src = pkgs.fetchurl {
          url = "mirror://kernel/linux/bluetooth/bluez-5.88.tar.xz";
          sha256 = "6952c39eb5f8b0ee712cc50ab3bcff03be17c410dd97ca640f4849d9a1653ba3";
        };
      });
      # The browser's container may send notifications, and their markup could overflow the stack of what draws them, with the
      # person's rights: Pango 1.58.2 (https://gitlab.gnome.org/GNOME/pango/-/issues/902). Nothing else here reads markup of a
      # stranger's, so the rest keeps Nixpkgs' own. Take this away once that is as new: https://github.com/NixOS/nixpkgs/pull/600561
      mako = pkgs.mako.override {
        pango = pkgs.pango.overrideAttrs (old: {
          version = "1.58.3";
          # The second of its patches is in this version already.
          patches = lib.take 1 old.patches;
          src = pkgs.fetchurl {
            url = "mirror://gnome/sources/pango/1.58/pango-1.58.3.tar.xz";
            hash = "sha256-urJBHii/qSaZe+mEZ2HKZ/brMz9X071u8n/Fdvmjiqw=";
          };
          doInstallCheck = true;
          installCheckPhase = ''
            $bin/bin/pango-view --markup -q -o drawn.png --text "$(cat ${../test/notice.txt})"
          '';
        });
      };
    };
  };

  # Exercise the desktop's actual compositor without needing the app, a disk image or KVM.
  tabTest = pkgs.runCommandCC "intentic-os-tab-test" {
    nativeBuildInputs = [
      (lib.findFirst (p: p.pname or "" == "sway-unwrapped") (throw "desktop has no sway") desktop.programs)
      pkgs.grim pkgs.python3 pkgs.pkg-config
    ];
    buildInputs = [ pkgs.gtk3 ];
    FONTCONFIG_FILE = pkgs.makeFontsConf { fontDirectories = []; };
  } ''
    cc -o wide ${../test/wide.c} $(pkg-config --cflags --libs gtk+-3.0)
    cp ${../test/takes.py} takes.py
    python3 ${../test/tabs.py}
    touch $out
  '';

  # For the tests: a router that gets stuck, a game controller, a program that wants the graphics card, and both sides of a call.
  stuckRouter = static.runCommandCC "intentic-os-stuck-router" { } "$CC -static -Wall -Werror -O2 -o $out ${../test/router.c}";
  testPad = static.runCommandCC "intentic-os-test-pad" { } "$CC -static -Wall -Werror -O2 -o $out ${../test/pad.c}";
  testCard = static.runCommandCC "intentic-os-test-card" { } "$CC -static -Wall -Werror -O2 -o $out ${../test/card.c}";
  testCall = static.runCommandCC "intentic-os-test-call" { } "$CC -static -Wall -Werror -O2 -o $out ${../test/call.c} -lm";
  room = import ./room.nix { inherit pkgs; scanner = desktop.scanning.testing; };

  # What a virtual machine starts with. KVM drops the signal that wakes a processor which is in system management mode just
  # then, and 202611 waits for that processor for ever: on a busy host some starts end at "BdsDxe: starting". These three send
  # the signal again. They go once nixpkgs has an edk2 that was released with them (all are on its main since 2026-12).
  ovmf = pkgs.OVMFFull.overrideAttrs (was: {
    patches = (was.patches or [ ]) ++ map (each: pkgs.fetchpatch { url = "https://github.com/tianocore/edk2/commit/${each.commit}.patch"; inherit (each) hash; }) [
      { commit = "e49e1842c32f2020ac3ef3c5ccec6b3cf9510728"; hash = "sha256-ocus2WoGuzDHj51FEsaTrUyHLzyZ0DYsWMjgXI/4wYo="; }
      { commit = "48a80b65d667973c2f3dd4fe7e5b07757a4588d1"; hash = "sha256-RkuujsylxhZxe04PdNVansjUdgYXyPeUOxeieK/8Ies="; }
      { commit = "60c71ec6935d309e7fb85b0ec2342cc44046840a"; hash = "sha256-xUGjtz1Xvryg+WOGqvO4Ri7HG68205e3rO6wWfuOfvk="; }
    ];
  });

  # Debian builds ArmVirtQemu with TPM support and a writable variable store for BootNext.
  # The 2026.11 build faults reading the TPM at 0x0c000000 before it starts a kernel. Use Debian stable.
  aavmf = let
    package = pkgs.fetchurl {
      url = "https://snapshot.debian.org/archive/debian/20270101T000000Z/pool/main/e/edk2/qemu-efi-aarch64_2025.02-8+deb13u1_all.deb";
      sha256 = "a00b2411a79c8aeafd95a7c868ac3cd1aab592f1af9fff965f02d81a625276ed";
    };
  in pkgs.runCommand "arm-virt-firmware" { nativeBuildInputs = [ pkgs.binutils-unwrapped pkgs.xz ]; } ''
    ar p ${package} data.tar.xz | tar -xJ
    install -D -m 644 usr/share/AAVMF/AAVMF_CODE.secboot.fd $out/OVMF_CODE.fd
    install -m 644 usr/share/AAVMF/AAVMF_VARS.fd $out/OVMF_VARS.fd
  '';

  # Intel's for the sound on its processors is a collection of its own.
  firmware = "${pkgs.linux-firmware}/lib/firmware:${soundFirmware}";
  soundFirmware = pkgs.runCommand "intentic-os-sound-firmware" { } ''
    mkdir -p $out/intel
    tar -xf ${pkgs.sof-firmware.src} --strip-components=1
    cp -a sof* $out/intel/
    install -D -m 0644 -t $out/licenses LICENCE.* Notice.NXP
  '';

  # What Intel and AMD let their firmware for a laptop's camera be passed on under, which wants to go along.
  cameraLicenses = pkgs.runCommand "intentic-os-camera-licenses" { } (let
    of = name: sha256: pkgs.fetchurl { url = "https://gitlab.com/kernel-firmware/linux-firmware/-/raw/20261224/LICENSES/LICENSE.${name}"; inherit sha256; };
  in ''
    install -D -m 644 ${of "ivsc" "646957007887aed50d56c1f4fd9c6ef760d5b96d0a03577bda3492206dba1d05"} $out/LICENSE.ivsc
    install -m 644 ${of "intel" "23b74c4d8fa70f9ec99166804b6369f6f9f833ef105c529bb245a1184f7570c9"} $out/LICENSE.intel
    install -m 644 ${of "ipu3-firmware" "22324f462d5c82e0ea4e265413af7b019454e478112822d21ed0c65eb3cb3cc2"} $out/LICENSE.ipu3-firmware
    install -m 644 ${of "amdisp" "632bd1450a8e26ee4996cdec5d956f6a5ddfe29ca3167f6ec74b066a5cdd6bb6"} $out/LICENSE.amdisp
  '');

  microcode = if arm then "" else pkgs.runCommand "microcode" { nativeBuildInputs = [ pkgs.cpio ]; } ''
    mkdir -p $out/amd-ucode
    cpio -i --to-stdout kernel/x86/microcode/GenuineIntel.bin < ${pkgs.microcode-intel}/intel-ucode.img > $out/GenuineIntel.bin
    cp ${pkgs.linux-firmware}/lib/firmware/amd-ucode/microcode_amd*.bin $out/amd-ucode/
  '';

  # What a test PC starts when the system under test does not: ./rescue.nix, driven by ../metal.
  rescue = import ./rescue.nix { inherit pkgs; };

  # Everything the desktop's programs refer to, less what only scripts nobody runs here do: interpreters, a General MIDI
  # sound set, and names of languages and of Chinese fonts in PDF files.
  desktopPaths = pkgs.runCommand "intentic-os-desktop-paths" { } ''
    grep -vE -- '-(python3|perl|perl5[.0-9]*|freepats|iso-codes|poppler-data)-[^/]*$' ${pkgs.closureInfo { rootPaths = [ desktop ]; }}/store-paths > $out
  '';

  # Sourced after `env` for the desktop edition alone, which is three gigabytes to fetch.
  desktopEnv = pkgs.writeText "intentic-os-desktop-env" ''
    export DESKTOP=${desktop} DESKTOP_PATHS=${desktopPaths}
    # For the tests: the Bluetooth devices, printers and scanners near the machine.
    export ROOM=${room} TEST_PRINTER=${room.printer}/bin/ippeveprinter TEST_PYTHON=${room.python}/bin/python3
  '';

  # The sandboxes' cameras (../kernel/build-camera.sh). Only its source: this kernel is not one of Nixpkgs'.
  camera = pkgs.linuxPackages.v4l2loopback.src;

  # The screens of USB docks (../kernel/build-evdi.sh), and what the image knows of the program they take.
  displaylink = import ./displaylink.nix { inherit pkgs; };

  nvidia = import ./nvidia.nix { inherit pkgs; };

  # Apart as well: a gigabyte to fetch, which an image for virtual machines does without.
  nvidiaEnv = pkgs.writeText "intentic-os-nvidia-env" ''
    export NVIDIA=${nvidia.parts} NVIDIA_CARDS=${nvidia.parts.cards} NVIDIA_SOURCE=${nvidia.source}
    export OLDER_NVIDIA=${nvidia.older.parts} OLDER_NVIDIA_CARDS=${nvidia.older.cards} OLDER_NVIDIA_DRIVER=${nvidia.older.driver}
    export OLDER_NVIDIA_VERSION=${nvidia.older.version} OLDER_NVIDIA_LD=${nvidia.older.ld}
  '';

  env = pkgs.writeText "intentic-os-env" ''
    export PATH=${lib.makeBinPath (tools ++ [ blood ])}
    export HOSTCC=${pkgs.gcc}/bin/gcc
    export OS_HOSTCFLAGS="-Wno-error=deprecated-declarations ${lib.concatMapStringsSep " " (p: "-I${lib.getDev p}/include") headers}"
    export OS_HOSTLDFLAGS="${lib.concatMapStringsSep " " (p: "-L${lib.getLib p}/lib -Wl,-rpath,${lib.getLib p}/lib") headers}"
    export PKG_CONFIG_PATH=${lib.concatMapStringsSep ":" (p: "${lib.getDev p}/lib/pkgconfig") headers}
    export BLOOD_CC=${bloodCC} BLOOD_CPU=generic BLOOD_MUSL_SYSROOT=${muslSysroot}
    export OS_FIRMWARE=${firmware} SOUND_LICENSES=${soundFirmware}/licenses CAMERA_LICENSES=${cameraLicenses} OS_MICROCODE_FROM=${microcode} CAMERA_SOURCE=${camera} EVDI_SOURCE=${displaylink.source} DISPLAYLINK_PART=${displaylink.part} PARTS=${parts} CONSOLE_FONTS=${consoleFonts}
    # For the tests: an access point is made with the first one's help, a firmware that trusts one key with the second's.
    export WPA_CLI=${static.wpa_supplicant}/bin/wpa_cli STUCK_ROUTER=${stuckRouter} TEST_PAD=${testPad} TEST_CARD=${testCard} TEST_CALL=${testCall} TEST_DOCK=${displaylink.testing} VIRT_FW_VARS=${pkgs.python3Packages.virt-firmware}/bin/virt-fw-vars
    # How an image made for testing is reached over a network (../test/on-a-pc.sh).
    export DROPBEAR=${static.dropbear}
    export QEMU=${emulator}/bin/qemu-system-${cpu} OVMF=${if arm then aavmf else "${ovmf.fd}/FV"}${lib.optionalString arm " OS_ARCH=arm64"}
    export SSL_CERT_FILE=${pkgs.cacert}/etc/ssl/certs/ca-bundle.crt
  '';
}
