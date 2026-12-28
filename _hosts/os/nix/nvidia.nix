# NVIDIA's driver, of one release throughout: the kernel's part and the programs' part refuse each other otherwise.
#
#   source   the open kernel modules (MIT or GPL), which ../kernel/build-nvidia.sh compiles with this kernel's compiler
#   parts    what is laid over the root of both editions: firmware, the libraries, nvidia-smi and what Docker is told
#   cards    the PCI numbers of the cards these modules drive, one a line: every one with a GSP, so GTX 16 and RTX 20 on
#
# NVIDIA's licence lets its files be handed out with a system whose kernel is free software, on two conditions: they are
# exactly as NVIDIA made them, and the licence comes along. So nothing here may be stripped or patched (no patchelf, as
# Nixpkgs' own package does), and it lies in /usr/share/licenses/nvidia.
{ pkgs }:
let
  inherit (pkgs) lib;
  version = "620.85.02";

  driver = pkgs.fetchurl {
    url = "https://download.nvidia.com/XFree86/Linux-x86_64/${version}/NVIDIA-Linux-x86_64-${version}.run";
    sha256 = "7e4d8a1e690ca3d4b9bd5650d19450b864ef970eb4d0a8b3a74dfcb84395e534";
  };

  # Left out, each of them only of use to a few and together a tenth of the image: CUDA's compiler for "tile" programs and
  # its debugger, DLSS ray reconstruction, Vulkan for safety-critical machines, and everything of X11's.
  libraries = [
    # computing, and telling how the card is
    "cuda" "nvidia-ml" "nvidia-cfg" "nvidia-ptxjitcompiler" "nvidia-nvvm" "nvidia-nvvm70" "nvidia-opencl" "nvidia-gpucomp"
    # video
    "nvcuvid" "nvidia-encode" "nvidia-opticalflow"
    # drawing: OpenGL, Vulkan, ray tracing, and how a picture reaches a Wayland screen
    "EGL_nvidia" "GLX_nvidia" "GLESv1_CM_nvidia" "GLESv2_nvidia" "nvidia-eglcore" "nvidia-glcore" "nvidia-glsi" "nvidia-tls"
    "nvidia-glvkspirv" "nvidia-rtcore" "nvoptix" "nvidia-ngx" "nvidia-allocator" "nvidia-egl-gbm" "nvidia-egl-wayland"
    "nvidia-egl-wayland2"
  ];

  # For 32-bit programs in containers, which many Windows games still are: OpenGL in an X11 window and Vulkan, which Direct3D
  # is turned into. Without them such a game does not find this card. They are 64 MB of the image.
  libraries32 = [ "GLX_nvidia" "nvidia-glcore" "nvidia-glsi" "nvidia-tls" "nvidia-glvkspirv" "nvidia-gpucomp" ];

  # DLSS of a Windows game in a container: Proton takes these from beside the driver and gives them to the game, which without
  # them does not offer DLSS and draws with a slower or blurrier way (2026-12-28). They are 11 MB of the image.
  windows = [ "nvngx.dll" "_nvngx.dll" "nvngx_dlssg.dll" ];
in
{
  inherit version;

  source = pkgs.fetchFromGitHub {
    owner = "NVIDIA";
    repo = "open-gpu-kernel-modules";
    tag = version;
    hash = "sha256-pMAfJikevW482raBJdRBfqMwP9tJemA2znTVJRumPCo=";
  };

  parts = pkgs.runCommand "intentic-os-nvidia-${version}" {
    nativeBuildInputs = with pkgs; [ zstd xz python3Minimal patchelf ];
    outputs = [ "out" "cards" ];
    dontFixup = true;
  } ''
    sh ${driver} --extract-only --target driver > /dev/null
    cd driver
    to=$out/usr/lib/nvidia
    mkdir -p $to/{lib,lib32,wine,bin} $out/usr/lib/firmware/nvidia/${version} $out/usr/share/{licenses,egl}/ $out/usr/bin
    install -D -m 644 -t $out/usr/share/licenses/nvidia LICENSE README.txt
    cp firmware/*.bin $out/usr/lib/firmware/nvidia/${version}/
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
    install -m 644 -t $to/wine ${toString windows}
    install -m 755 nvidia-smi nvidia-powerd $to/bin/
    printf '#!/bin/sh\nLD_LIBRARY_PATH=/usr/lib/nvidia/lib exec /usr/lib/nvidia/bin/nvidia-smi "$@"\n' > $out/usr/bin/nvidia-smi; chmod 755 $out/usr/bin/nvidia-smi
    # Where the libraries look for what they load.
    mkdir -p $out/usr/share/nvidia $out/usr/share/egl/egl_external_platform.d
    install -m 644 nvoptix.bin nvidia-application-profiles-${version}-rc $out/usr/share/nvidia/
    install -m 644 10_nvidia_wayland.json 15_nvidia_gbm.json 09_nvidia_wayland2.json $out/usr/share/egl/egl_external_platform.d/
    install -m 644 10_nvidia.json nvidia_icd.json nvidia.icd $to/
    # The engine passes `--gpus` on to a card's description (../base/graphics.blood) only when it finds this program. The
    # description never asks for it to be run.
    printf '#!/bin/sh\nexit 0\n' > $out/usr/bin/nvidia-cdi-hook; chmod 755 $out/usr/bin/nvidia-cdi-hook

    python3 - $to supported-gpus/supported-gpus.json $cards <<'E'
    import json, pathlib, sys
    to, cards = pathlib.Path(sys.argv[1]), json.load(open(sys.argv[2]))["chips"]
    open(sys.argv[3], "w").write("".join(sorted({c["devid"][2:].upper().zfill(4) + "\n" for c in cards if "kernelopen" in c["features"]})))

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
}
