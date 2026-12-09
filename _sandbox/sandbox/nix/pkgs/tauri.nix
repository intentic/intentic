# What Tauri 2 needs to build a Linux app from a plain profile, with no `nix develop`: the libraries the rust-tauri
# overlay block installed from Debian (WebKitGTK 4.1, GTK 3, libsoup 3, Ayatana's appindicator, librsvg, OpenSSL), Nix's
# C compiler to link against them, and a pkg-config that finds them.
#
# A profile links only the packages it is given, so a library's .pc file is there but the ones it Requires (glib's under
# webkit2gtk's) are not, and nothing points pkg-config at a profile anyway: the reason the 2026-12 trial needed a dev
# shell. Here pkg-config is wrapped with the whole set (every .pc the libraries propagate, collected at build time the
# way a dev shell's setup hooks gather them), then the profile's own lib/pkgconfig for anything else declared there.
# The C compiler is Nix's, so a binary links Nix's glibc and libraries and records where they are (rpath): it runs
# without them on any library path, and never mixes them with Debian's.
#
# Add `intentic.rust` beside it for cargo, and from nixpkgs whatever else the build calls (clang, lld, llvm and
# cargo-xwin for the Windows cross-check; xdg-utils and file for an AppImage bundle).
{
  lib,
  stdenv,
  buildEnv,
  runCommand,
  writeTextDir,
  makeWrapper,
  pkg-config,
  patchelf,
  webkitgtk_4_1,
  gtk3,
  libsoup_3,
  glib,
  glib-networking,
  gsettings-desktop-schemas,
  cairo,
  pango,
  gdk-pixbuf,
  atk,
  harfbuzz,
  librsvg,
  libayatana-appindicator,
  openssl,
  dbus,
  zlib,
}:
let
  libraries = [
    webkitgtk_4_1
    gtk3
    libsoup_3
    glib
    cairo
    pango
    gdk-pixbuf
    atk
    harfbuzz
    librsvg
    libayatana-appindicator
    openssl
    dbus
    zlib
  ];

  # Every pkgconfig folder of the libraries and of what they propagate, transitively, as one search path.
  searchPath = runCommand "tauri-pkg-config-path" { roots = map lib.getDev libraries; } ''
    seen=" "
    queue="$roots"
    dirs=
    while [ -n "$queue" ]; do
      set -- $queue
      path="$1"
      shift
      queue="$*"
      case "$seen" in *" $path "*) continue ;; esac
      seen="$seen$path "
      for dir in "$path/lib/pkgconfig" "$path/share/pkgconfig"; do
        if [ -d "$dir" ]; then dirs="$dirs''${dirs:+:}$dir"; fi
      done
      if [ -f "$path/nix-support/propagated-build-inputs" ]; then
        queue="$queue $(cat "$path/nix-support/propagated-build-inputs")"
      fi
    done
    printf '%s' "$dirs" > $out
  '';

  # The profile's own folders come after the set, so a library declared there is found too.
  profile = "/nix/var/nix/profiles/intentic";
  wrappedPkgConfig = runCommand "pkg-config-tauri" { nativeBuildInputs = [ makeWrapper ]; } ''
    mkdir -p $out/bin
    makeWrapper ${pkg-config}/bin/pkg-config $out/bin/pkg-config \
      --suffix PKG_CONFIG_PATH : "$(cat ${searchPath})" \
      --suffix PKG_CONFIG_PATH : ${profile}/lib/pkgconfig:${profile}/share/pkgconfig
  '';

  # What a built app needs at run time beyond its rpath: TLS for WebKit's network process, GTK's settings schemas. Read
  # by every shell and turn, each set only where nothing set it already.
  runtimeEnv = writeTextDir "share/intentic-environment/env.d/tauri.env" ''
    GIO_EXTRA_MODULES=${glib-networking}/lib/gio/modules
    XDG_DATA_DIRS=${gsettings-desktop-schemas}/share/gsettings-schemas/${gsettings-desktop-schemas.name}:${gtk3}/share/gsettings-schemas/${gtk3.name}:/usr/local/share:/usr/share
  '';
in
buildEnv {
  name = "tauri-env";
  paths = [
    wrappedPkgConfig
    stdenv.cc
    patchelf
    runtimeEnv
  ];
  pathsToLink = [
    "/bin"
    "/share/intentic-environment"
  ];
  passthru = { inherit libraries searchPath; };
  meta = {
    description = "Tauri 2's Linux build environment for a plain Nix profile: WebKitGTK and its libraries, Nix's cc, a pkg-config that finds them";
    # Wins a collision on pkg-config or cc with a package declared beside it (a plain pkg-config, clang's cc).
    priority = 4;
  };
}
