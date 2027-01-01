# The screens of DisplayLink's docks and adapters, which most docks with a plain USB plug have. They are no graphics card:
# the computer draws, packs every picture and sends it over USB, in a way that only the maker knows. So three parts:
#
#   evdi      an open driver of the maker's that shows the kernel a screen with nothing behind it (../kernel/build-evdi.sh)
#   the program that takes the pictures there and talks with the dock, which is Synaptics' alone. Nobody else may hand it
#             on to who has no such dock, so it is not here: what the image has is its address and how to tell it from
#             anything else (`part`), and a PC whose owner accepted its licence gets it from Synaptics (../base/displaylink.blood)
#   the libraries that program was linked with and does not bring, here
#
# It was looked at on 2027-01-01 whether anything open could take the program's place. There is none: a driver for the
# kernel that was worked out from what goes over the cable (Vino) was withdrawn over Synaptics' patents.
{ pkgs }:
let
  inherit (pkgs) lib;

  # One source for the module and the library to it, which have to be of one version.
  source = pkgs.linuxPackages.evdi.src;

  evdi = pkgs.stdenv.mkDerivation {
    pname = "libevdi";
    inherit (pkgs.linuxPackages.evdi) version;
    src = source;
    nativeBuildInputs = [ pkgs.pkg-config ];
    buildInputs = [ pkgs.libdrm ];
    buildPhase = "make -C library";
    installPhase = "make -C library install PREFIX=$out";
    meta.license = lib.licenses.lgpl21Only;
  };

  # It hears of what is plugged in from the kernel itself and not from udev, which is not here. The program runs in rooms of
  # its own, where the kernel's root has no name any more, and the dock's file is the program's only once the base has given
  # it, a moment after the kernel says that it is there: both were taken for refusals.
  usb = (pkgs.libusb1.override { enableUdev = false; }).overrideAttrs (was: {
    postPatch = (was.postPatch or "") + ''
      substituteInPlace libusb/os/linux_netlink.c --replace-fail "if (cred->uid != 0) {" "if (0) {"
      substituteInPlace libusb/os/linux_usbfs.c \
        --replace-fail "if (errno == ENOENT) {
    		const long delay_ms = 10L;" "if (errno == ENOENT || errno == EACCES) {
    		const long delay_ms = 10L;" \
        --replace-fail "uint8_t retry = 3;" "uint8_t retry = 200;" \
        --replace-fail "if (!silent)
    				usbi_err(ctx, \"File doesn't exist, wait" "if (!silent && retry == 199)
    				usbi_err(ctx, \"File doesn't exist, wait" \
        --replace-fail "if (errno != ENOENT)
    				break;" "if (errno != ENOENT && errno != EACCES)
    				break;"
    '';
  });

  # By the names the program asks for them. Its C library and the one for C++ are the system's, which are there for programs
  # that were made elsewhere (./default.nix).
  libraries = pkgs.runCommand "intentic-os-displaylink" { } ''
    mkdir -p $out/lib
    ln -s ${evdi}/lib/libevdi.so.1 ${lib.getLib usb}/lib/libusb-1.0.so.0 ${lib.getLib pkgs.libuuid}/lib/libuuid.so.1 $out/lib/
    for f in $out/lib/*; do [ -e "$f" ]; done
  '';
in
{
  inherit source libraries;

  # `licence` is how Synaptics' agreement is called here. Change it with the version when its text has changed: whoever
  # accepted the one is asked about the other. The address is the one of its own package source for Ubuntu, and the hash is the
  # one that source says (dists/stable, non-free).
  part = pkgs.writeText "displaylink.json" (builtins.toJSON {
    version = "6.4.0";
    url = "https://www.synaptics.com/sites/default/files/Ubuntu/pool/stable/non-free/amd64/displaylink-driver-6.4.0-22_amd64.deb";
    bytes = 6760036;
    sha256 = "f03bc9618edbb3a3443fa976e1194470fe262bd7519249cb0ecb290d5e302912";
    licence = "2026";
    terms = "https://www.synaptics.com/products/displaylink-usb-graphics-software-ubuntu-64?filetype=exe";
  });

  # What the system's tests have in its place (../test/dock.c), packed as Synaptics packs its own.
  testing = pkgs.runCommandCC "displaylink-of-the-tests.deb" { nativeBuildInputs = [ pkgs.patchelf pkgs.xz ]; } ''
    mkdir -p tree/opt/displaylink
    $CC -Wall -Werror -O2 -o tree/opt/displaylink/DisplayLinkManager ${../test/dock.c} -I${source}/library \
      -I${lib.getDev usb}/include/libusb-1.0 -L${libraries}/lib -l:libevdi.so.1 -l:libusb-1.0.so.0
    patchelf --set-interpreter /lib64/ld-linux-x86-64.so.2 --remove-rpath tree/opt/displaylink/DisplayLinkManager
    echo nothing > tree/opt/displaylink/dock.spkg
    echo 2.0 > debian-binary
    for part in control data; do
      tar -cJf $part.tar.xz --sort=name --mtime=@1 --owner=0 --group=0 -C tree $([ $part = control ] && echo --files-from=/dev/null || echo ./opt)
    done
    $AR rcD $out debian-binary control.tar.xz data.tar.xz
  '';
}
