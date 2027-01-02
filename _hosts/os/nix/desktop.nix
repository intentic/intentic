# The desktop edition's programs, laid over the server's root: a compositor, sound, notifications and the Intentic app,
# whose Intentic Browser is the screen. They are ordinary packages with their libraries beside them, so they sit in
# /nix/store inside the verified root, and nothing of them is on the path the machine starts by.
#
# `deb` is the app's package. It is not named here: ../build.sh takes OS_APP, or the newest release.
{ pkgs, cursors, deb }:
let
  inherit (pkgs) lib;

  # What the image plays, records and streams is VP9, AV1 and Opus, which are free to pass on. H.264, H.265 and AAC take a
  # licence for each computer they go out to, so none of it comes along: ./free-codecs.sh reads the finished list and the
  # engine and says what does. The four packages below brought it.
  #
  libcamera = import ./libcamera.nix { inherit pkgs; };
  # Sound: PipeWire without ffmpeg, which it only used to play files from a terminal, and without AAC for headphones,
  # which then take LDAC, aptX, LC3, Opus or SBC. Our patch tells programs of the channels surround on headphones has. Only
  # what is named with it here is built again; a name bound here goes before the one in `pkgs`, also below `with pkgs`.
  pipewire = (pkgs.pipewire.override { inherit libcamera; inherit (pkgs) bluez; }).overrideAttrs (was: {
    buildInputs = lib.filter (p: !lib.elem (lib.getName p) [ "ffmpeg-headless" "fdk-aac" ]) was.buildInputs;
    mesonFlags = was.mesonFlags ++ map (o: lib.mesonEnable o false) [ "ffmpeg" "pw-cat-ffmpeg" "bluez5-codec-aac" "installed_tests" "docs" "man" ];
    outputs = lib.subtractLists [ "doc" "man" "installedTests" ] was.outputs;
    patches = (was.patches or [ ]) ++ [ ./pipewire-channels.patch ];
  });
  # Our patch is about how loud a microphone is heard before anybody sets it.
  wireplumber = (pkgs.wireplumber.override { inherit pipewire; }).overrideAttrs (was: { patches = (was.patches or [ ]) ++ [ ./wireplumber-microphone.patch ]; });
  sound = import ./sound.nix { inherit pkgs; };
  # Flatpak was looked at for what its own programs are called over D-Bus, and brought a picture library that reads H.265.
  xdg-desktop-portal = (pkgs.xdg-desktop-portal.override { inherit pipewire; }).overrideAttrs (was: {
    buildInputs = lib.filter (p: lib.getName p != "flatpak") was.buildInputs;
    mesonFlags = was.mesonFlags ++ [ (lib.mesonEnable "flatpak-interfaces" false) ];
    doCheck = false;
  });
  xdg-desktop-portal-wlr = pkgs.xdg-desktop-portal-wlr.override { inherit pipewire; };

  unpacked = pkgs.runCommand "intentic-desktop-unpacked" { nativeBuildInputs = [ pkgs.dpkg ]; } ''
    dpkg-deb -x ${/. + deb} $out
    dpkg-deb -f ${/. + deb} Version | tr -d '\n' > $out/version
  '';

  # The app. The libraries it links are WebKit's and GTK's; the Chromium its browser is drawn by is `engine`.
  app = pkgs.stdenv.mkDerivation {
    pname = "intentic-desktop";
    version = builtins.readFile "${unpacked}/version";
    src = unpacked;
    nativeBuildInputs = with pkgs; [ autoPatchelfHook wrapGAppsHook3 ];
    buildInputs = with pkgs; [ webkitgtk_4_1 gtk3 libsoup_3 glib-networking libayatana-appindicator stdenv.cc.cc.lib ]
      ++ (with gst_all_1; [ gstreamer gst-plugins-base gst-plugins-good pipewire ]);
    # The app says where it is when it starts the program that needs it.
    autoPatchelfIgnoreMissingDeps = [ "libcef.so" ];
    dontStrip = true;
    # The machine's own `ic` is the one that counts here, and it is not in this package.
    installPhase = "mkdir -p $out; cp -r usr/* $out/; rm $out/bin/intentic-ic; ln -s /usr/bin/ic $out/bin/intentic-ic";
    preFixup = ''
      gappsWrapperArgs+=(--prefix LD_LIBRARY_PATH : ${lib.makeLibraryPath [ pkgs.libayatana-appindicator pkgs.gtk-layer-shell ]})
      gappsWrapperArgs+=(--set INTENTIC_BROWSER_ENGINE ${engine})
    '';
  };

  # Our own Chromium (_editor/browser-engine), the one this version of the app was checked with. Elsewhere the app fetches
  # it once the browser is opened; here the browser is the screen, so it is in the image, and there is no other browser.
  named = "${unpacked}/usr/lib/Intentic/browser-engine/engine.json";
  engine = if !builtins.pathExists named then throw "this app names no engine: build it with INTENTIC_BROWSER_PROGRAM (_editor/browser-engine/scripts/program.sh)"
    else let said = builtins.fromJSON (builtins.readFile named); in pkgs.stdenv.mkDerivation {
      pname = "intentic-browser-engine";
      version = said.chromium;
      src = pkgs.fetchurl { inherit (said) url sha256; };
      nativeBuildInputs = with pkgs; [ zstd autoPatchelfHook ];
      buildInputs = engineLibraries;
      # What Chromium opens by name once it runs: the graphics driver's front, the video decoder's (`graphics` below), sound,
      # GTK's look, cameras and recording. Its libraries do that, not its program, so each of them is told where to look
      # (`runtimeDependencies` tells programs only).
      appendRunpaths = [ (lib.makeLibraryPath (with pkgs; [ libglvnd libva libpulseaudio pipewire gtk3 systemdLibs ])) ];
      sourceRoot = "engine";
      unpackPhase = "mkdir engine; tar -I 'zstd --long=26' --strip-components=1 -C engine -xf $src";
      # What a program is built against, and nothing runs.
      installPhase = "rm -rf include cmake libcef_dll CMakeLists.txt; mkdir $out; cp -r . $out/";
      # Cisco's library arrives after the build, so autoPatchelf never sees its dependency on libstdc++.
      # The browser searches this directory even for dependencies of /run/h264.so (base/browser.blood).
      postFixup = "ln -s ${pkgs.stdenv.cc.cc.lib}/lib/libstdc++.so.6 $out/libstdc++.so.6";
      # Nor may it lead to what it was made with, which would come along into the image.
      disallowedReferences = [ pkgs.stdenv.cc.cc pkgs.zstd ];
      dontStrip = true;
    };
  # Cisco's decoder of H.264, which goes from Cisco to each PC (the app's browser/engine/openh264.rs) and is not in the image:
  # what the image has of it is how to tell it from anything else in its place.
  ciscos = let said = builtins.fromJSON (builtins.readFile "${engine}/openh264.json"); in pkgs.fetchurl { inherit (said) url sha256; };
  # Ask the packaged engine whether it could load the same decoder a PC fetches. Only its hash goes in the image.
  h264Hash = pkgs.runCommand "intentic-browser-h264.sha256" { } ''
    bzip2 -dc ${ciscos} > "$TMPDIR/h264.so"
    LD_LIBRARY_PATH=${engine} OPENH264_LIBRARY="$TMPDIR/h264.so" ${pkgs.python3}/bin/python3 -S - <<'PY'
    import ctypes
    ffmpeg = ctypes.CDLL("libffmpeg.so")
    ffmpeg.avcodec_find_decoder_by_name.restype = ctypes.c_void_p
    if not ffmpeg.avcodec_find_decoder_by_name(b"h264"):
        raise SystemExit("The packaged browser could not load Cisco's H.264 decoder")
    PY
    sha256sum "$TMPDIR/h264.so" | cut -d ' ' -f 1 > $out
  '';
  engineLibraries = with pkgs; [
    alsa-lib at-spi2-core cairo cups dbus expat glib libgbm libxkbcommon nspr nss pango stdenv.cc.cc.lib systemdLibs
    libx11 libxcb libxcomposite libxdamage libxext libxfixes libxrandr
  ];

  # The graphics drivers. Mesa decodes video on AMD's chips; on Intel's (2014 and later) that takes Intel's own driver, and
  # without one the processor decodes it, which costs a laptop its battery. A film under Widevine is always the processor's.
  graphics = pkgs.symlinkJoin { name = "intentic-os-graphics"; paths = with pkgs; [ mesa intel-media-driver ]; };

  # Without a rule for it, "monospace" is any font there is, and code on a page stands in letters of different widths.
  fonts = pkgs.writeText "fonts.conf" ''
    <?xml version="1.0"?>
    <!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">
    <fontconfig>
      <alias binding="same"><family>monospace</family><prefer><family>Noto Sans Mono</family></prefer></alias>
      <include>${pkgs.makeFontsConf { fontDirectories = with pkgs; [ noto-fonts noto-fonts-color-emoji ]; }}</include>
    </fontconfig>
  '';
  printing = import ./printing.nix { inherit pkgs fonts; };
  scanning = import ./scanning.nix { inherit pkgs; inherit (printing) cups; };

  # An agent works in windows of this screen whether or not anybody looks at it: locked and dark, they go on. And the pointer
  # follows the hand more closely where the graphics chip is quick enough (`max_render_time auto`), and moves as smoothly on
  # a screen of the second graphics card. A picture of a window has nothing around that window. What has screens and cannot
  # draw, as a USB dock does, gets its pictures from the card that can.
  sway = (pkgs.sway-unwrapped.override {
    wlroots_0_20 = pkgs.wlroots_0_20.overrideAttrs (was: { patches = (was.patches or [ ]) ++ [ ./wlroots-clock.patch ./wlroots-busy.patch ./wlroots-picture.patch ./wlroots-second-card.patch ./wlroots-leave.patch ./wlroots-only-shows.patch ./wlroots-holes.patch ./wlroots-still.patch ]; });
  }).overrideAttrs (was: { patches = was.patches ++ [ ./sway-unseen.patch ./sway-pace.patch ./sway-again.patch ./sway-picture.patch ./sway-dark.patch ./sway-hands.patch ]; });

  # The Print Screen key's clipboard and recorder (the app's shell/capture.rs), without what only their packages bring: a
  # wrapper that finds what kind a file is, which the app says itself, and all that ffmpeg can do beyond VP9 and Opus in WebM.
  clipboard = pkgs.wl-clipboard.overrideAttrs { postInstall = ""; };
  recorder = pkgs.wf-recorder.override {
    inherit pipewire;
    x264 = null;
    ffmpeg_8 = (pkgs.ffmpeg_8-headless.override {
      withHeadlessDeps = false;
      withGPL = false;
      withVpx = true;
      withOpus = true;
      buildAvcodec = true;
      buildAvdevice = true;
      buildAvfilter = true;
      buildAvformat = true;
      buildAvutil = true;
      buildSwresample = true;
      buildSwscale = true;
    }).overrideAttrs (was: {
      doCheck = false;
      configureFlags = was.configureFlags ++ [
        "--disable-encoders" "--disable-decoders" "--disable-parsers" "--disable-demuxers" "--disable-muxers" "--disable-hwaccels"
        "--disable-protocols" "--enable-encoder=libvpx_vp9,libopus" "--enable-muxer=webm" "--enable-protocol=file"
      ];
    });
  };

  # What Synaptics' program for DisplayLink's docks needs, once a PC has it.
  displaylink = import ./displaylink.nix { inherit pkgs; };

  # What a sandbox hears and sees of the PC's microphone and camera.
  capture = import ./capture.nix { inherit pkgs pipewire; };

  programs = with pkgs; [
    seatd dbus sway swaybg swaylock mako grim clipboard recorder
    pipewire wireplumber pulseaudio xdg-desktop-portal xdg-desktop-portal-wlr capture
    # What the app keeps the browser apart with (its browser/engine/container.rs), and WebKit the pages of its own.
    bubblewrap xdg-dbus-proxy
    app
  ];

  share = pkgs.buildEnv {
    name = "intentic-os-desktop-share";
    paths = programs ++ [ cursors ] ++ (with pkgs; [ adwaita-icon-theme hicolor-icon-theme shared-mime-info gsettings-desktop-schemas gtk3 ]);
    pathsToLink = [ "/share/icons" "/share/applications" "/share/dbus-1" "/share/xdg-desktop-portal" "/share/mime" ];
    ignoreCollisions = true;
  };
in
pkgs.runCommand "intentic-os-desktop" { passthru = { inherit app engine h264Hash fonts programs printing scanning; inherit (pkgs) bluez; }; } ''
  mkdir -p $out/bin
  for p in ${lib.concatStringsSep " " (map (p: "${lib.getBin p}") programs)}; do
    for f in $p/bin/* $p/libexec/*; do
      [ -f "$f" ] && [ -x "$f" ] || continue
      [ -e "$out/bin/$(basename "$f")" ] || ln -s "$f" "$out/bin/$(basename "$f")"
    done
  done
  # Its service only: its tools and its file sharing are not wanted here.
  ln -s ${pkgs.bluez}/libexec/bluetooth/bluetoothd $out/bin/bluetoothd
  # What puts paper out (../base/printing.blood), and what reads it for ic.
  ln -s ${printing} $out/printing
  ln -s ${scanning} $out/scanning
  ln -s ${displaylink.libraries} $out/displaylink
  # NVIDIA's power service is the image's own file as NVIDIA made it (./nvidia.nix), and opens the bus's library by name. So
  # it runs with the C library that one is for.
  printf '#!/bin/sh\nexec %s --library-path %s /usr/lib/nvidia/bin/nvidia-powerd "$@"\n' \
    ${pkgs.glibc}/lib/ld-linux-x86-64.so.2 ${lib.makeLibraryPath [ pkgs.glibc pkgs.dbus.lib ]} > $out/bin/nvidia-powerd
  chmod 755 $out/bin/nvidia-powerd
  ln -s ${graphics} $out/gl
  # The same with NVIDIA's own beside them, for a computer that has such a card (../base/session.blood). Its files are the
  # image's, exactly as NVIDIA made them (./nvidia.nix), so they do not say where the libraries are that they need of others:
  # `needs` has those, and the session names it.
  mkdir -p $out/gl-nvidia/{needs,lib/gbm,share/glvnd/egl_vendor.d,share/vulkan/icd.d}
  ln -s ${graphics}/lib/* $out/gl-nvidia/lib/ 2> /dev/null || true
  ln -s ${pkgs.mesa}/lib/gbm/* $out/gl-nvidia/lib/gbm/
  ln -s /usr/lib/nvidia/lib/libnvidia-allocator.so.1 $out/gl-nvidia/lib/gbm/nvidia-drm_gbm.so
  for l in libEGL_nvidia.so.0 libGLX_nvidia.so.0 libGLESv2_nvidia.so.2 libGLESv1_CM_nvidia.so.1 libcuda.so.1 libnvcuvid.so.1 libnvidia-encode.so.1; do
    ln -s /usr/lib/nvidia/lib/$l $out/gl-nvidia/lib/$l
  done
  ln -s ${pkgs.mesa}/share/drirc.d $out/gl-nvidia/share/drirc.d
  ln -s ${pkgs.mesa}/share/glvnd/egl_vendor.d/* /usr/lib/nvidia/10_nvidia.json $out/gl-nvidia/share/glvnd/egl_vendor.d/
  ln -s ${pkgs.mesa}/share/vulkan/icd.d/* /usr/lib/nvidia/nvidia_icd.json $out/gl-nvidia/share/vulkan/icd.d/
  for p in ${toString (map lib.getLib (with pkgs; [ libdrm libgbm wayland libx11 libxext libxcb ]))}; do
    for f in $p/lib/*.so.*; do case ''${f##*.so.} in *.*) ;; *) ln -s $f $out/gl-nvidia/needs/ ;; esac; done
  done
  # The app itself, past what starts it: who asks for a password goes by this file (../base/passwords.blood).
  [ -x ${app}/bin/.intentic-desktop-wrapped ]
  ln -s ${app}/bin/.intentic-desktop-wrapped $out/app
  # The browser's program and its Chromium, for who starts it (../base/browser.blood).
  ln -s ${app}/lib/Intentic/browser-engine $out/browser
  ln -s ${engine} $out/browser-engine
  cp ${h264Hash} $out/h264.sha256
  ln -s ${fonts} $out/fonts.conf
  ln -s ${pkgs.alsa-ucm-conf}/share/alsa $out/alsa
  ln -s ${sound}/sound $out/sound
  ln -s ${sound}/lib/ladspa $out/ladspa
  ln -s ${pkgs.xkeyboard_config}/share/X11/xkb $out/xkb
  ln -s ${pkgs.dbus}/share/dbus-1 $out/dbus
  ln -s ${lib.getBin pkgs.glib}/bin/gsettings $out/bin/gsettings
  ln -s ${pkgs.gsettings-desktop-schemas}/share/gsettings-schemas/*/glib-2.0/schemas $out/schemas
  ln -s ${share}/share $out/share

  # What a session loads until its app is on the screen, about in that order, for `os` to read ahead until a machine has
  # noted what its own does (../base/ahead.blood).
  loads() {
    for f in "$@"; do
      f=$(readlink -f "$f"); wrapped=$(dirname "$f")/.$(basename "$f")-wrapped
      [ ! -e "$wrapped" ] || f=$wrapped
      echo "$f"
      ${lib.getBin pkgs.glibc}/bin/ldd "$f" | grep -o '/nix/store/[^ ]*' || true
    done
  }
  {
    loads $out/bin/{dbus-daemon,sway,swaybg,swaybar}
    loads ${pkgs.mesa}/lib/libgallium*.so ${pkgs.mesa}/lib/libEGL_mesa.so.0 ${pkgs.mesa}/lib/gbm/*.so
    loads $out/bin/{pipewire,wireplumber,pipewire-pulse,xdg-desktop-portal,xdg-desktop-portal-wlr,mako,intentic-desktop}
    loads ${pkgs.webkitgtk_4_1}/libexec/webkit2gtk-4.1/{WebKitNetworkProcess,WebKitWebProcess}
    loads ${engine}/libcef.so; ls ${engine}/{icudtl.dat,*.pak,v8_context_snapshot.bin}
    # What they find by looking in a folder, and is linked to nothing.
    find -L ${pipewire}/lib/{spa-0.2,pipewire-0.3} ${wireplumber}/{lib/wireplumber-0.5,share/wireplumber} \
      ${pkgs.fontconfig.out}/etc ${pkgs.libinput.out}/share/libinput ${pkgs.xkeyboard_config}/share/X11/xkb/{rules,symbols,compat,keycodes,types} \
      ${pkgs.glib-networking}/lib/gio/modules ${pkgs.mesa}/share/drirc.d -type f -size -4M
    find ${pkgs.noto-fonts}/share/fonts -name 'NotoSans*.ttf' | grep -E 'NotoSans(-Regular|-Bold|\[.*\])?\.ttf$'
  } | xargs readlink -f | awk '!seen[$0]++' > $out/ahead
''
