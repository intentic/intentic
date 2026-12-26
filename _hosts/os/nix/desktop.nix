# The desktop edition's programs, laid over the server's root: a compositor, sound, notifications, a browser and the
# Intentic app. They are ordinary packages with their libraries beside them, so they sit in /nix/store inside the
# verified root, and nothing of them is on the path the machine starts by.
{ pkgs, deb ? "" }:
let
  inherit (pkgs) lib;

  # The app as it was released, or `deb`. Its libraries are WebKit's and GTK's.
  app = pkgs.stdenv.mkDerivation rec {
    pname = "intentic-desktop";
    version = "1.468.0";
    src = if deb != "" then /. + deb else pkgs.fetchurl {
      url = "https://github.com/intentic/intentic/releases/download/v${version}/Intentic-${version}-amd64.deb";
      sha256 = "7435d71e01f03743dd517883c905a4d92f8c25db89c69674af5f77f769ebeedf";
    };
    nativeBuildInputs = with pkgs; [ dpkg autoPatchelfHook wrapGAppsHook3 ];
    buildInputs = with pkgs; [ webkitgtk_4_1 gtk3 libsoup_3 glib-networking libayatana-appindicator stdenv.cc.cc.lib ]
      ++ (with gst_all_1; [ gstreamer gst-plugins-base gst-plugins-good gst-plugins-bad pkgs.pipewire ]);
    unpackPhase = "dpkg-deb -x $src .";
    dontStrip = true;
    # The machine's own `ic` is the one that counts here, and it is not in this package.
    installPhase = "mkdir -p $out; cp -r usr/* $out/; rm $out/bin/intentic-ic; ln -s /usr/bin/ic $out/bin/intentic-ic";
    preFixup = ''gappsWrapperArgs+=(--prefix LD_LIBRARY_PATH : ${lib.makeLibraryPath [ pkgs.libayatana-appindicator ]})'';
  };

  fonts = pkgs.makeFontsConf { fontDirectories = with pkgs; [ noto-fonts noto-fonts-color-emoji ]; };

  programs = with pkgs; [
    seatd dbus sway-unwrapped swaybg swaylock swayidle mako grim
    pipewire wireplumber pulseaudio xdg-desktop-portal xdg-desktop-portal-wlr
    chromium bubblewrap app
  ];

  share = pkgs.buildEnv {
    name = "intentic-os-desktop-share";
    paths = programs ++ (with pkgs; [ adwaita-icon-theme hicolor-icon-theme shared-mime-info gsettings-desktop-schemas gtk3 ]);
    pathsToLink = [ "/share/icons" "/share/applications" "/share/dbus-1" "/share/xdg-desktop-portal" "/share/mime" ];
    ignoreCollisions = true;
  };
in
pkgs.runCommand "intentic-os-desktop" { passthru = { inherit app fonts programs; }; } ''
  mkdir -p $out/bin
  for p in ${lib.concatStringsSep " " (map (p: "${lib.getBin p}") programs)}; do
    for f in $p/bin/* $p/libexec/*; do
      [ -f "$f" ] && [ -x "$f" ] || continue
      [ -e "$out/bin/$(basename "$f")" ] || ln -s "$f" "$out/bin/$(basename "$f")"
    done
  done
  ln -s ${pkgs.mesa} $out/gl
  ln -s ${fonts} $out/fonts.conf
  ln -s ${pkgs.alsa-ucm-conf}/share/alsa $out/alsa
  ln -s ${pkgs.xkeyboard_config}/share/X11/xkb $out/xkb
  ln -s ${pkgs.dbus}/share/dbus-1 $out/dbus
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
    # What they find by looking in a folder, and is linked to nothing.
    find -L ${pkgs.pipewire}/lib/{spa-0.2,pipewire-0.3} ${pkgs.wireplumber}/{lib/wireplumber-0.5,share/wireplumber} \
      ${pkgs.fontconfig.out}/etc ${pkgs.libinput.out}/share/libinput ${pkgs.xkeyboard_config}/share/X11/xkb/{rules,symbols,compat,keycodes,types} \
      ${pkgs.glib-networking}/lib/gio/modules ${pkgs.mesa}/share/drirc.d -type f -size -4M
    find ${pkgs.noto-fonts}/share/fonts -name 'NotoSans*.ttf' | grep -E 'NotoSans(-Regular|-Bold|\[.*\])?\.ttf$'
  } | xargs readlink -f | awk '!seen[$0]++' > $out/ahead
''
