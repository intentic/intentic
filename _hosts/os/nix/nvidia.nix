# NVIDIA's driver, of one release throughout: the kernel's part and the programs' part refuse each other otherwise. There are
# two, because no release drives every card: NVIDIA's open kernel modules want a card with a GSP, a processor of its own that
# does most of the driver's work, and for the cards before NVIDIA goes on mending an older release.
#
#   source   the open kernel modules (MIT or GPL), which ../kernel/build-nvidia.sh compiles with this kernel's compiler
#   parts    what is laid over the root of both editions: firmware, the libraries, nvidia-smi and what Docker is told
#   cards    the PCI numbers of the cards these modules drive, one a line: every one with a GSP, so GTX 16 and RTX 20 on
#   older    the cards before, GTX 745 to TITAN V. No image has this driver: a PC with such a card fetches it
#            (../base/older_card.blood). `driver` is all of NVIDIA's files, for ../kernel/build-nvidia-580.sh; `parts` is
#            what lies over /usr/lib/nvidia on such a PC; `cards` also says what each is called; `ld` links its modules
#
# NVIDIA's licence lets its files be handed out with a system whose kernel is free software, on two conditions: they are
# exactly as NVIDIA made them, and the licence comes along. So nothing here may be stripped or patched (no patchelf, as
# Nixpkgs' own package does), and it lies in /usr/share/licenses/nvidia. Both releases have it in the same words, and half of
# the older one's kernel modules are such files: that is why they are handed out as they are, and the PC links them.
#
# The older release is NVIDIA's 580 branch, which has security fixes until the middle of 2028. The newest of it is on
# https://www.nvidia.com/en-us/drivers/unix/. For a kernel after 7.3 it needs changes that NVIDIA has in the branch
# `580-linux-compat` of its open modules until a release comes with them.
{ pkgs }:
let
  inherit (pkgs) lib;
  version = "620.85.02";
  olderVersion = "580.196.11";

  driver = version: sha256: pkgs.fetchurl {
    url = "https://download.nvidia.com/XFree86/Linux-x86_64/${version}/NVIDIA-Linux-x86_64-${version}.run";
    inherit sha256;
  };
  newest = driver version "7e4d8a1e690ca3d4b9bd5650d19450b864ef970eb4d0a8b3a74dfcb84395e534";
  older = driver olderVersion "ffc99e852d31cc0d01d246a35374c8ff18035b4adb328ead4cd06ef878dac57e";

  # Left out, each of them only of use to a few and together a tenth of the image: CUDA's compiler for "tile" programs and
  # its debugger, DLSS ray reconstruction, Vulkan for safety-critical machines, and everything of X11's.
  libraries = [
    # computing, and telling how the card is
    "cuda" "nvidia-ml" "nvidia-cfg" "nvidia-ptxjitcompiler" "nvidia-nvvm" "nvidia-nvvm70" "nvidia-opencl" "nvidia-gpucomp"
    # video
    "nvcuvid" "nvidia-encode" "nvidia-opticalflow"
    # drawing: OpenGL, Vulkan, ray tracing, and how a picture reaches a Wayland screen
    "EGL_nvidia" "GLX_nvidia" "GLESv1_CM_nvidia" "GLESv2_nvidia" "nvidia-eglcore" "nvidia-glcore" "nvidia-glsi" "nvidia-tls"
    "nvidia-glvkspirv" "nvidia-rtcore" "nvoptix" "nvidia-allocator" "nvidia-egl-gbm" "nvidia-egl-wayland"
  ];

  # For 32-bit programs in containers, which many Windows games still are: OpenGL in an X11 window and Vulkan, which Direct3D
  # is turned into. Without them such a game does not find this card. They are 64 MB of the image.
  libraries32 = [ "GLX_nvidia" "nvidia-glcore" "nvidia-glsi" "nvidia-tls" "nvidia-glvkspirv" "nvidia-gpucomp" ];

  # DLSS of a Windows game in a container: Proton takes these from beside the driver and gives them to the game, which without
  # them does not offer DLSS and draws with a slower or blurrier way (2026-12-28). They are 11 MB of the image.
  windows = [ "nvngx.dll" "_nvngx.dll" "nvngx_dlssg.dll" ];

  # What programs use of a release, where a root has it. `isFor` is a word of Python about each card `c` the release knows, and
  # `named` says what each is called.
  laidOut = { version, driver, libraries, windows, programs, platforms, firmware, isFor, named ? false }: pkgs.runCommand "intentic-os-nvidia-${version}" {
    nativeBuildInputs = with pkgs; [ zstd xz python3Minimal patchelf ];
    outputs = [ "out" "cards" ];
    dontFixup = true;
  } ''
    sh ${driver} --extract-only --target driver > /dev/null
    cd driver
    to=$out/usr/lib/nvidia
    mkdir -p $to/{lib,lib32,wine,bin} $out/usr/share/{licenses,egl}/ $out/usr/bin
    install -D -m 644 -t $out/usr/share/licenses/nvidia LICENSE README.txt
    ${lib.optionalString firmware "install -D -m 644 -t $out/usr/lib/firmware/nvidia/${version} firmware/*.bin"}
    for name in ${toString libraries}; do
      file=$(ls lib$name.so.*); install -m 755 $file $to/lib/
      # A program asks for the name inside it. CUDA's and a few others are also asked for without a number.
      inside=$(patchelf --print-soname $file)
      [ "$inside" = "$file" ] || ln -s $file $to/lib/$inside
    done
    # By the name inside them alone: only containers get these.
    for name in ${toString libraries32}; do
      file=$(ls 32/lib$name.so.*); install -m 755 $file $to/lib32/$(patchelf --print-soname $file)
    done
    for file in ${toString windows}; do install -m 644 $file $to/wine/; done
    install -m 755 -t $to/bin ${toString programs}
    printf '#!/bin/sh\nLD_LIBRARY_PATH=/usr/lib/nvidia/lib exec /usr/lib/nvidia/bin/nvidia-smi "$@"\n' > $out/usr/bin/nvidia-smi; chmod 755 $out/usr/bin/nvidia-smi
    # Where the libraries look for what they load.
    mkdir -p $out/usr/share/nvidia $out/usr/share/egl/egl_external_platform.d
    install -m 644 nvoptix.bin nvidia-application-profiles-${version}-rc $out/usr/share/nvidia/
    install -m 644 -t $out/usr/share/egl/egl_external_platform.d ${toString platforms}
    install -m 644 10_nvidia.json nvidia_icd.json nvidia.icd $to/
    # The engine passes `--gpus` on to a card's description (../base/graphics.blood) only when it finds this program. The
    # description never asks for it to be run.
    printf '#!/bin/sh\nexit 0\n' > $out/usr/bin/nvidia-cdi-hook; chmod 755 $out/usr/bin/nvidia-cdi-hook

    python3 - $to supported-gpus/supported-gpus.json $cards <<'E'
    import json, pathlib, sys
    to, cards = pathlib.Path(sys.argv[1]), json.load(open(sys.argv[2]))["chips"]
    # A number several cards share is called what it is without a word about who sold it.
    found = {}
    for c in cards:
        if ${isFor}:
            found.setdefault(c["devid"][2:].upper().zfill(4), []).append(("subdeviceid" in c, c["name"]))
    open(sys.argv[3], "w").write("".join(number${lib.optionalString named '' + " " + min(names)[1]''} + "\n" for number, names in sorted(found.items())))

    # What a container with the card finds, where its own system looks without being told: Debian's place and everybody
    # else's. NVIDIA's toolkit puts them where they are outside and has the container's linker search again, which takes
    # a program run in every container as it starts.
    mounts = []
    def mount(host, inside):
        mounts.append({"hostPath": str(host), "containerPath": inside, "options": ["ro", "nosuid", "nodev", "bind"]})
    at = pathlib.Path("/usr/lib/nvidia")
    names = {}
    for f in sorted((to / "lib").iterdir()):
        names.setdefault(f.resolve().name, []).append(f.name)
    for file, called in names.items():
        # By the name inside it, which is the one that is asked for.
        wanted = [n for n in called if n != file] or [file]
        if file.startswith(("libcuda.", "libnvcuvid.", "libnvidia-encode.", "libnvidia-ml.", "libnvidia-opticalflow.")):
            wanted.append(file.split(".so")[0] + ".so")
        for name in wanted:
            for folder in ("/usr/lib/x86_64-linux-gnu", "/usr/lib64"):
                mount(at / "lib" / file, f"{folder}/{name}")
    # Debian's place only: elsewhere 32-bit libraries lie in /usr/lib itself.
    for f in sorted((to / "lib32").iterdir()):
        mount(at / "lib32" / f.name, f"/usr/lib/i386-linux-gnu/{f.name}")
    # Proton looks in this folder beside the libGLX_nvidia it finds.
    for f in sorted((to / "wine").iterdir()):
        for folder in ("/usr/lib/x86_64-linux-gnu", "/usr/lib64"):
            mount(at / "wine" / f.name, f"{folder}/nvidia/wine/{f.name}")
    mount(at / "bin/nvidia-smi", "/usr/bin/nvidia-smi")
    mount(at / "nvidia_icd.json", "/etc/vulkan/icd.d/nvidia_icd.json")
    mount(at / "nvidia.icd", "/etc/OpenCL/vendors/nvidia.icd")
    mount(at / "10_nvidia.json", "/usr/share/glvnd/egl_vendor.d/10_nvidia.json")
    for folder in ("share/nvidia", "share/egl/egl_external_platform.d", "share/licenses/nvidia"):
        for f in sorted((to.parent.parent / folder).iterdir()):
            mount(f"/usr/{folder}/{f.name}", f"/usr/{folder}/{f.name}")
    (to / "container.json").write_text(json.dumps({"mounts": mounts}, separators=(",", ":")))
    E
  '';

  # The cards of the newer release. It calls those it has left to an older one `kernelopen` too, and its modules then refuse
  # them: until 2027-01-01 such a PC got this driver, and no nouveau beside it.
  newParts = laidOut {
    inherit version windows;
    driver = newest;
    # Of use only to a card that can do DLSS: nvidia-ngx and what it has for Windows games.
    libraries = libraries ++ [ "nvidia-ngx" "nvidia-egl-wayland2" ];
    programs = [ "nvidia-smi" "nvidia-powerd" ];
    platforms = [ "10_nvidia_wayland.json" "15_nvidia_gbm.json" "09_nvidia_wayland2.json" ];
    firmware = true;
    isFor = ''"kernelopen" in c["features"] and "legacybranch" not in c'';
  };

  # A card is the older driver's when the open modules do not drive it, and no release before this one is its last.
  olderParts = laidOut {
    version = olderVersion;
    driver = older;
    inherit libraries;
    windows = [ ];
    programs = [ "nvidia-smi" ];
    platforms = [ "10_nvidia_wayland.json" "15_nvidia_gbm.json" ];
    firmware = false;
    isFor = ''"kernelopen" not in c["features"] and "legacybranch" not in c'';
    named = true;
  };
in
{
  inherit version;

  source = pkgs.fetchFromGitHub {
    owner = "NVIDIA";
    repo = "open-gpu-kernel-modules";
    tag = version;
    hash = "sha256-pMAfJikevW482raBJdRBfqMwP9tJemA2znTVJRumPCo=";
  };

  parts = newParts;

  older = {
    version = olderVersion;
    driver = pkgs.runCommand "nvidia-${olderVersion}" { nativeBuildInputs = with pkgs; [ zstd xz ]; } "sh ${older} --extract-only --target $out > /dev/null";
    inherit (olderParts) cards;
    # In one folder, which a PC mounts over the newer release's. What belongs elsewhere is in `share` (../base/older_card.blood).
    parts = pkgs.runCommand "intentic-os-nvidia-older-${olderVersion}" { } ''
      # The kernel has one driver of NVIDIA's at a time, so a card may be in one list alone.
      if cut -c1-4 ${olderParts.cards} | grep -xFf - ${newParts.cards}; then echo "both releases say these cards are theirs" >&2; exit 1; fi
      mkdir -p $out/share
      cp -a ${olderParts}/usr/lib/nvidia/. $out/
      cp -a ${olderParts}/usr/share/{nvidia,licenses} $out/share/
      cp -a ${olderParts}/usr/share/egl/egl_external_platform.d $out/share/
    '';
    # Static, so that it runs alike where the modules are signed and on the PC.
    ld = "${pkgs.pkgsStatic.binutils-unwrapped}/bin/ld";
  };
}
