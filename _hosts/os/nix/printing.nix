# What puts paper out: CUPS' scheduler with its filters and drivers, and ipp-usb, which speaks with newer USB printers
# (../base/printing.blood starts both, in an account of its own). None of CUPS' tools, pages or notifiers are here, and no
# Avahi: `ic os printers` looks for printers itself and says to CUPS what to do.
#
# Pages come as PDF. Poppler makes the printer's dots of them, so there is no Ghostscript or MuPDF, which would also be the
# largest part. PostScript as a page is refused for that reason, and a printer that speaks only PostScript gets it from
# Poppler.
#
# Most printers since about 2012 need no driver: they say themselves what they can do (IPP Everywhere, AirPrint). The
# drivers are for older ones, and only free ones that run no program of a maker's.
{ pkgs, fonts }:
let
  inherit (pkgs) lib;

  # Since 2.4.20 or so it reads and writes the dots of one whole line at a time or none, and says no more than that. Filters
  # take a colour's part of a line (pdftoraster, SpliX) or many lines (Epson's), and went on without a dot: their pages came
  # out white, or not at all.
  #
  # It prints with the name and password in a printer's address, but asked the same printer without them what it can do.
  cups = pkgs.cups.overrideAttrs (was: {
    postPatch = (was.postPatch or "") + ''
      test $(grep -c ' || len != r->header.cupsBytesPerLine)$' cups/raster-stream.c) = 2
      sed -i 's/ || len != r->header.cupsBytesPerLine)$/)/' cups/raster-stream.c
      substituteInPlace scheduler/ipp.c \
        --replace-fail "/*
     * 'create_local_bg_thread()'" "static const char *signs_in(const char *prompt, http_t *http, const char *method, const char *resource, void *data)
    {
      const char **password = data, *once = *password;
      *password = NULL;
      return (once);
    }

    /*
     * 'create_local_bg_thread()'" \
        --replace-fail "  if ((http = httpConnect2(host, port, NULL, AF_UNSPEC, encryption, 1, 30000, NULL)) == NULL)" "  char *password = strchr(userpass, ':');
      if (password)
      {
        *password++ = '\\0';
        cupsSetUser(userpass);
        cupsSetPasswordCB2(signs_in, &password);
        httpAssembleURI(HTTP_URI_CODING_ALL, device_uri, sizeof(device_uri), scheme, NULL, host, port, resource);
      }
      if ((http = httpConnect2(host, port, NULL, AF_UNSPEC, encryption, 1, 30000, NULL)) == NULL)"
    '';
  });

  # PDF in, dots out: no pictures of its own, no network, no signatures.
  poppler = (pkgs.poppler.override { minimal = true; withData = false; }).overrideAttrs (was: {
    # What cups-filters draws with, and a PostScript printer's pages are written by.
    cmakeFlags = was.cmakeFlags ++ [ "-DENABLE_CPP=on" "-DENABLE_UTILS=on" ];
    propagatedBuildInputs = was.propagatedBuildInputs ++ [ pkgs.lcms2 ];
    doCheck = false;
  });

  without = lib.subtractLists [ pkgs.ghostscript pkgs.mupdf pkgs.poppler pkgs.poppler-utils ];
  plain = [ "--disable-ghostscript" "--disable-mutool" ];
  libcupsfilters = (pkgs.libcupsfilters.override { inherit cups; }).overrideAttrs (was: {
    buildInputs = without was.buildInputs ++ [ poppler ];
    # A plain text began where the printer can print at all, 3 mm from the paper's edge on most. It gets 15 mm around it.
    postPatch = (was.postPatch or "") + ''
      substituteInPlace cupsfilters/texttopdf.c --replace-fail "  // Process command-line options and write the prolog..." "  //
      if (doc.PageWidth > 288.0f)
      {
        if (doc.PageLeft < 43.0f) doc.PageLeft = 43.0f;
        if (doc.PageBottom < 43.0f) doc.PageBottom = 43.0f;
        if (doc.PageRight > doc.PageWidth - 43.0f) doc.PageRight = doc.PageWidth - 43.0f;
        if (doc.PageTop > doc.PageLength - 43.0f) doc.PageTop = doc.PageLength - 43.0f;
      }"
    '';
    # A colour profile of the session is nothing it could ask for from its account.
    configureFlags = [ "--with-cups-config=${lib.getExe' (lib.getDev cups) "cups-config"}" "--enable-imagefilters" "--enable-poppler" "--disable-dbus" ] ++ plain;
  });
  libppd = (pkgs.libppd.override { inherit cups libcupsfilters; }).overrideAttrs (was: {
    buildInputs = without was.buildInputs;
    configureFlags = [ "--with-pdftops=pdftops" "--with-pdftops-path=${poppler}/bin/pdftops" "--with-pdftocairo-path=/none" "--disable-acroread" "--disable-ppdc-utils" ] ++ plain;
  });
  filters = (pkgs.cups-filters.override { inherit cups libcupsfilters libppd; }).overrideAttrs (was: {
    buildInputs = without was.buildInputs;
    configureFlags = [ "--localstatedir=/var" "--sysconfdir=/etc" "--disable-foomatic" "--disable-driverless" "--enable-individual-cups-filters" ] ++ plain;
    # What Nixpkgs wraps each filter in is for the scripts among them, and there is none left.
    postInstall = "";
    doCheck = false;
    # libcups has functions of libppd's names, for structures of another shape. The filters that find those first print
    # a picture and then crash, so libppd is named first in each of them.
    nativeBuildInputs = was.nativeBuildInputs ++ [ pkgs.patchelf ];
    postFixup = (was.postFixup or "") + ''
      for f in $(grep -lr libppd.so.2 $out/lib/cups/filter); do patchelf --remove-needed libppd.so.2 $f; patchelf --add-needed libppd.so.2 $f; done
    '';
  });

  drivers = {
    # Brother's and Lenovo's small lasers.
    brlaser = pkgs.brlaser.override { inherit cups; };
    # Samsung's and Xerox' lasers before HP bought them (SPL). Its colour ones came with a filter that starts Ghostscript;
    # they take the dots like the others.
    splix = (pkgs.splix.override { inherit cups; cups-filters = filters; }).overrideAttrs (was: {
      postInstall = ''
        rm $out/lib/cups/filter/pstoqpdl
        find $out/share -name '*.ppd' -exec sed -i 's|"application/vnd.cups-postscript 0 pstoqpdl"|"application/vnd.cups-raster 0 rastertoqpdl"|' {} +
      '';
    });
    # Epson's inkjets.
    epson-escpr = pkgs.epson-escpr.override { inherit cups; };
    epson-escpr2 = pkgs.epson-escpr2.override { inherit cups; };
    # Canon's, Epson's and many others' older inkjets, and photo printers.
    gutenprint = pkgs.gutenprint.override { inherit cups; };
    # HP's, of which this builds the filter and its list of printers alone: the rest is Python, a window and a daemon.
    hpcups = pkgs.stdenv.mkDerivation {
      pname = "hpcups";
      inherit (pkgs.hplip) version;
      src = builtins.head pkgs.hplip.srcs;
      nativeBuildInputs = with pkgs; [ pkg-config autoreconfHook ];
      buildInputs = [ cups ] ++ (with pkgs; [ libjpeg zlib dbus libusb1 ]);
      patches = pkgs.hplip.patches;
      postPatch = ''
        substituteInPlace createPPD.sh --replace-fail ppdc "${cups}/bin/ppdc" --replace-fail "gzip -c" "gzip -cn"
        find . -type f -exec sed -i -e s,/etc/hp,$out/etc/hp,g -e s,/var/lib/hp,/nowhere,g {} +
        echo 'AUTOMAKE_OPTIONS = foreign' >> Makefile.am
      '';
      configureFlags = [
        "--enable-hpcups-only-build" "--enable-hpcups-install" "--disable-hpijs-install" "--disable-imageProcessor-build"
        "--enable-cups-ppd-install" "--with-cupsfilterdir=${placeholder "out"}/lib/cups/filter" "--with-hpppddir=${placeholder "out"}/share/cups/model/HP"
      ];
      env = { inherit (pkgs.hplip) NIX_CFLAGS_COMPILE; CUPS_DATADIR = "${cups}/share/cups"; };
      enableParallelBuilding = true;
      # What makes the list, and the printers that need a closed program of HP's from its site.
      postInstall = ''
        rm -rf $out/share/hplip/{locatedriver,dat2drv} $out/share/cups/drv $out/lib/cups/filter/hpps
        cd $out/share/cups/model/HP
        rm $(zgrep -l 'proprietary plugin' *)
      '';
      disallowedReferences = [ pkgs.stdenv.cc.cc ];
    };
  };

  # It asks to be root for the printers' files, which its account is given here.
  ipp-usb = pkgs.ipp-usb.overrideAttrs (was: {
    postPatch = (was.postPatch or "") + ''
      substituteInPlace main.go --replace-fail 'if os.Geteuid() != 0 {' 'if false {'
    '';
  });

  # What a plain text is written with, letter by letter. The filter's own list ends before the dash and the euro.
  plainLetters = pkgs.writeText "pdf.utf-8" ''
    charset utf8
    0000 058F ltor single monospace monospace:bold monospace:oblique monospace:bold:oblique
    0590 08FF rtol single monospace
    0900 FFFF ltor single monospace
  '';

  # A page may name Helvetica, Times or Courier and not bring it, as many a bill does. These are as wide letter by letter.
  # The signs are for the ticks in a form's boxes. Every other letter is one of the desktop's fonts (`fonts`).
  signs = pkgs.runCommand "intentic-os-printing-signs" { } ''
    install -D -m 644 -t $out ${pkgs.ghostscript.fonts}/share/fonts/{COPYING,d050000l.pfb,s050000l.pfb}
  '';
  letters = pkgs.writeText "fonts.conf" ''
    <?xml version="1.0"?>
    <!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">
    <fontconfig>
      <dir>${pkgs.liberation_ttf}/share/fonts</dir>
      <dir>${signs}</dir>
      <alias binding="strong"><family>monospace</family><prefer><family>Liberation Mono</family></prefer></alias>
      <alias binding="same"><family>ZapfDingbats</family><prefer><family>Dingbats</family></prefer></alias>
      <include>${pkgs.fontconfig.out}/etc/fonts/conf.d/30-metric-aliases.conf</include>
      <include>${fonts}</include>
    </fontconfig>
  '';

  backends = [ "ipp" "ipps" "socket" "lpd" "usb" ];
in
# One folder of each kind, as CUPS wants its programs and its data (../image/desktop/usr/lib/os/printing/cups-files.conf).
pkgs.runCommand "intentic-os-printing" { passthru = { inherit cups poppler libcupsfilters libppd filters drivers ipp-usb; }; } ''
  mkdir -p $out/{bin,lib/cups/{backend,daemon,driver,filter},share/cups/{banners,drv,mime,model,ppdc,usb}}
  ln -s ${cups}/bin/cupsd ${ipp-usb}/bin/ipp-usb $out/bin/
  ln -s ${ipp-usb}/share/ipp-usb/quirks $out/share/ipp-usb-quirks
  for b in ${toString backends}; do ln -s ${cups}/lib/cups/backend/$b $out/lib/cups/backend/; done
  ln -s ${cups}/lib/cups/daemon/cups-{deviced,driverd,exec} $out/lib/cups/daemon/
  for from in ${cups} ${filters} ${toString (lib.attrValues drivers)}; do
    for kind in lib/cups/{driver,filter} share/cups/{drv,mime,model,ppdc,usb}; do
      for f in $from/$kind/*; do [ ! -e "$f" ] || ln -s "$f" $out/$kind/; done
    done
  done
  install -D -m 644 ${plainLetters} $out/share/cups/charsets/pdf.utf-8
  ln -s ${letters} $out/share/fonts.conf
  # A file nothing is known of is refused. CUPS would send it to the printer as it is, which prints pages of signs.
  rm $out/share/cups/mime/mime.convs
  grep -v '^application/octet-stream' ${cups}/share/cups/mime/mime.convs > $out/share/cups/mime/mime.convs
''
