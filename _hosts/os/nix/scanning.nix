# What reads paper on a scanner that does not say itself what it can do (`ic os scanners` speaks with those that do): SANE's
# scanimage with the drivers for scanners on a cable. Nothing of it runs but while ic looks or scans.
#
# `usb-ids` lists those scanners, `04a9:1909` a line, for the base to open them to whoever is at the screen
# (../base/printing.blood).
#
# Left out are SCSI and parallel cables, cameras, every way SANE has onto the network, and what needs a closed program of the
# maker's, in the computer or as the scanner's own firmware. `testing` has SANE's make-believe scanner, which is not on the
# machine: the system test brings it (./room.nix).
{ pkgs, cups }:
let
  inherit (pkgs) lib;

  drivers = [
    "avision" "canon_dr" "canon_lide70" "cardscan" "epson2" "epsonds" "fujitsu" "genesys" "gt68xx" "hp" "hp3500"
    "hp3900" "hp4200" "hp5400" "hp5590" "hpljm1005" "kodakaio" "kvs1025" "kvs20xx" "kvs40xx" "lexmark" "lexmark_x2600" "ma1509" "magicolor"
    "microtek2" "mustek_usb" "mustek_usb2" "niash" "pieusb" "pixma" "plustek" "ricoh2" "rts8891" "sm3600" "sm3840" "snapscan" "u12" "umax1220u" "xerox_mfp"
  ];

  # HP's printers that scan, from before they spoke the network's language over a cable. Of HPLIP this builds that driver
  # alone, and of its list of printers what the driver looks for.
  hps = pkgs.stdenv.mkDerivation {
    pname = "hpaio";
    inherit (pkgs.hplip) version patches;
    src = builtins.head pkgs.hplip.srcs;
    nativeBuildInputs = with pkgs; [ pkg-config autoreconfHook python3 ];
    buildInputs = [ cups ] ++ (with pkgs; [ libjpeg zlib libusb1 sane-backends python3 ]);
    postPatch = ''
      find . -type f -exec sed -i -e s,/etc/hp,$out/etc/hp,g -e s,/var/lib/hp,/nowhere,g {} +
      echo 'AUTOMAKE_OPTIONS = foreign' >> Makefile.am
    '';
    configureFlags = [
      "--enable-scan-build" "--disable-network-build" "--disable-gui-build" "--disable-dbus-build" "--disable-fax-build" "--disable-doc-build" "--disable-hpijs-install"
      "--disable-hpcups-install" "--disable-imageProcessor-build"
    ];
    env.NIX_CFLAGS_COMPILE = "${toString (pkgs.hplip.NIX_CFLAGS_COMPILE or "")} -I${lib.getDev pkgs.libusb1}/include/libusb-1.0";
    enableParallelBuilding = true;
    buildFlags = [ "libsane-hpaio.la" ];
    installPhase = ''
      mkdir -p $out/lib/sane $out/etc/hp $out/share/hplip/data/models
      ./libtool --mode=install install libhpip.la libhpmud.la libhpipp.la $out/lib
      ./libtool --mode=install install libsane-hpaio.la $out/lib/sane
      find $out/lib -name '*.la' -delete
      printf '[hplip]\nversion=${pkgs.hplip.version}\n[dirs]\nhome=%s\n' $out/share/hplip > $out/etc/hp/hplip.conf
      python3 ${./hp-scanners.py} data/models/models.dat $out/share/hplip/data/models/models.dat > $out/usb-ids
    '';
    disallowedReferences = [ pkgs.stdenv.cc.cc pkgs.python3 pkgs.sane-backends ];
  };
in
(pkgs.sane-backends.override { withSystemd = false; }).overrideAttrs (was: {
  pname = "intentic-os-scanning";
  # Nixpkgs' own has it look for drivers and settings in /etc, where nothing is here.
  patches = lib.filter (p: !lib.hasSuffix "paths.patch" (toString p)) was.patches;
  buildInputs = with pkgs; [ libjpeg libusb1 libxml2 ];
  configureFlags = [
    "--with-usb" "--disable-locking" "--disable-nls" "--without-avahi" "--without-gphoto2" "--without-ieee1284" "--without-libcurl"
    "--without-poppler-glib" "--without-snmp" "--without-v4l"
  ];
  env.BACKENDS = toString (drivers ++ [ "test" ]);
  # Of a driver's scanners those that it does not have to send firmware to first.
  without = ''
    import re, sys
    for one in re.split(r"^(?=:(?:model|mfg)\b)", sys.stdin.read(), flags=re.M):
        print(re.sub(r"^:usbid.*$", ':usbid "ignore"', one, flags=re.M) if "firmware" in one.lower() else one, end="")
  '';
  doInstallCheck = false;
  outputs = [ "out" "testing" "doc" "man" ];
  postInstall = ''
    mkdir known
    for d in ${toString drivers}; do
      python3 -c "$without" < doc/descriptions/$d.desc > known/$d.desc
      [ ! -e $out/etc/sane.d/$d.conf ] || install -D -m 644 -t settings $out/etc/sane.d/$d.conf
    done
    ./tools/sane-desc -m hwdb -s known > hwdb
    sed -n 's/^usb:v\(....\)p\(....\)\*$/\1:\2/p' hwdb | tr A-Z a-z | sort -u - ${hps}/usb-ids > usb-ids
    [ $(wc -l < usb-ids) -gt 1000 ]

    mkdir -p $testing/lib $testing/etc/sane.d
    mv $out/lib/sane/libsane-test.so.1* $testing/lib/
    mv $out/etc/sane.d/test.conf $testing/etc/sane.d/
    echo test > $testing/etc/sane.d/dll.conf

    rm -rf $out/etc $out/include $out/sbin $out/share $out/lib/pkgconfig $out/lib/libsane.{la,so} $out/lib/sane/{*.la,*.so,libsane-dll.*,libsane-test.*}
    find $out/bin -type f ! -name scanimage -delete
    mkdir -p $out/etc
    cp -r settings $out/etc/sane.d
    printf '%s\n' hpaio ${toString drivers} > $out/etc/sane.d/dll.conf
    ln -s ${hps}/lib/sane/libsane-hpaio.so.1 $out/lib/sane/
    install -m 644 usb-ids $out/usb-ids
  '';
  passthru = { inherit hps; };
  disallowedReferences = [ pkgs.stdenv.cc.cc pkgs.python3 ];
})
