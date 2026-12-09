# Flutter at the version the workspace pins (3.47.7; nixpkgs' 26.11 has 3.47.4 and 3.50.1), built by nixpkgs' own
# Flutter machinery from a data file its updater wrote for this version (pkgs/development/compilers/flutter/update in
# nixpkgs: `update.py --version 3.47.7`), with the patches nixpkgs applies to its own 3.47.
{
  lib,
  path,
  flutterPackages,
}:
let
  data = lib.importJSON ./3.47.7.json;
  nixpkgsFlutter = path + "/pkgs/development/compilers/flutter";
  patchesIn =
    dir:
    lib.optionals (builtins.pathExists dir) (
      map (name: dir + "/${name}") (builtins.attrNames (builtins.readDir dir))
    );
in
flutterPackages.wrapFlutter (
  flutterPackages.mkFlutter (
    data
    // {
      patches = patchesIn (nixpkgsFlutter + "/patches") ++ patchesIn (nixpkgsFlutter + "/versions/3_47/patches");
    }
  )
)
