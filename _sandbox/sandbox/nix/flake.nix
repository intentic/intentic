# Intentic's packages for a sandbox's Nix profile: what nixpkgs lacks or lags (the README's "The Intentic flake").
#
# A workspace's own flake (.intentic/config/nix/, written by bin/environment-nix.mjs) takes this one as its `intentic`
# input from the image's copy at /opt/sandbox/nix, so the packages follow the image's release, and its nixpkgs follows
# the one pinned here: one nixpkgs in a profile, and the store paths the binary cache was filled with. Through the
# overlay, `pkgs.intentic.<name>` is built with the workspace's own nixpkgs config, so unfree packages and the Android
# SDK's licence stay refused until the workspace's config.nix accepts them.
{
  description = "Intentic's packages for a sandbox's Nix profile";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-26.11";
    # Rust toolchains as rustup ships them, with any target's standard library (nixpkgs' rustc has no Android one).
    rust-overlay = {
      url = "github:oxalica/rust-overlay";
      inputs.nixpkgs.follows = "nixpkgs";
    };
  };

  outputs =
    {
      self,
      nixpkgs,
      rust-overlay,
    }:
    let
      inherit (nixpkgs) lib;
      systems = [
        "x86_64-linux"
        "aarch64-linux"
      ];
      forSystems = lib.genAttrs systems;

      # `pkgs.intentic`, built from the nixpkgs it is applied to.
      intentic = final: _prev: {
        intentic = final.callPackage ./pkgs { pins = lib.importJSON ./pins.json; };
      };

      # This flake's nixpkgs with the overlay and the config given: what a workspace's flake builds through, and the
      # same store paths whatever the config, since a licence setting only decides whether a package evaluates.
      pkgsFor =
        system: config:
        import nixpkgs {
          inherit system config;
          overlays = [ self.overlays.default ];
        };
    in
    {
      overlays.default = lib.composeManyExtensions [
        rust-overlay.overlays.default
        intentic
      ];

      # Every package, for `nix build .#<name>`. Unfree ones and the Android SDK evaluate only with
      # NIXPKGS_ALLOW_UNFREE=1 / NIXPKGS_ACCEPT_ANDROID_SDK_LICENSE=1 and --impure: nothing here accepts a licence
      # for whoever builds it. `public` is what the public binary cache carries (scripts/push-cache.sh).
      packages = forSystems (system: lib.filterAttrs (_: lib.isDerivation) (pkgsFor system { }).intentic);

      lib = { inherit pkgsFor; };
    };
}
