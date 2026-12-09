# The Intentic package set (`pkgs.intentic`), built from whichever nixpkgs the flake's overlay is applied to.
{
  lib,
  callPackage,
  linkFarm,
  pins,
}:
let
  # Derivations only: callPackage adds `override` functions beside them.
  packages = lib.filterAttrs (_: lib.isDerivation) (
    callPackage ./engines.nix { inherit pins; }
    // {
      rust = callPackage ./rust.nix { };
      flutter = callPackage ./flutter/flutter.nix { };
      android-sdk = callPackage ./android.nix { };
      tauri = callPackage ./tauri.nix { };
    }
  );

  # A licence that lets anyone pass the bytes on. A package that names none is this flake's own (an environment of
  # free libraries, a wrapper), or a free toolchain rust-overlay ships without one.
  redistributable =
    drv: lib.all (license: license.redistributable or false) (lib.toList (drv.meta.license or [ ]));
in
packages
// {
  # What the public binary cache carries: every package anyone may redistribute. The closed engines (Cursor, Devin,
  # Grok Build, Muse) and the Android SDK are not: their licences grant no redistribution, so they are fetched from
  # their vendors on the machine that installs them, or served from a cache of the owner's own.
  public = linkFarm "intentic-public" (
    lib.mapAttrsToList (name: path: { inherit name path; }) (lib.filterAttrs (_: redistributable) packages)
  );
}
