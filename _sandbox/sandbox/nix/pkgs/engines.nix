# The agent engines at the versions the sandbox image packs install (_sandbox/sandbox/image-packs/*.Dockerfile), each from
# the same upstream download as its pack. pins.json holds each version beside the hash of every download; the engines and
# tool-pins checks hold it to the packs, and the bumpers move both (_tools/scripts/engines/nix-pins.mjs).
#
# Vendor builds are used as they are, never rebuilt: a static binary is copied, a glibc one gets Nix's loader and
# libraries (autoPatchelf), and an npm package runs on nixpkgs' Node. Closed-source engines are marked unfree, so a
# workspace installs them only once its config.nix allows unfree packages, and the public cache never carries them.
{
  lib,
  stdenv,
  stdenvNoCC,
  fetchurl,
  autoPatchelfHook,
  makeWrapper,
  nodejs,
  importNpmLock,
  pins,
}:
let
  inherit (stdenv.hostPlatform) system;
  npmArch =
    {
      x86_64-linux = "x64";
      aarch64-linux = "arm64";
    }
    .${system};
  uname =
    {
      x86_64-linux = "x86_64";
      aarch64-linux = "aarch64";
    }
    .${system};

  # A tarball from the npm registry, as npm itself fetches it, checked against the registry's own integrity.
  npmTarball =
    name: version: hash:
    fetchurl {
      url = "https://registry.npmjs.org/${name}/-/${lib.last (lib.splitString "/" name)}-${version}.tgz";
      inherit hash;
    };

  # An engine pinned per system in pins.json.
  pinned = id: {
    inherit (pins.${id}) version;
    hash = pins.${id}.hash.${system};
  };

  # A vendor binary shipped as one file or folder, given Nix's loader and libraries where it links glibc.
  vendorBinary =
    {
      pname,
      version,
      src,
      license,
      description,
      homepage,
      install,
      buildInputs ? [ ],
      ignoreMissing ? [ ],
      dontUnpack ? false,
      sourceRoot ? null,
    }:
    stdenvNoCC.mkDerivation (
      {
        inherit
          pname
          version
          src
          dontUnpack
          ;
        nativeBuildInputs = [ autoPatchelfHook ];
        buildInputs = [ stdenv.cc.cc.lib ] ++ buildInputs;
        autoPatchelfIgnoreMissingDeps = ignoreMissing;
        # Single-file executables (Bun's, Node's) carry their program after the ELF image: stripping would cut it off.
        dontStrip = true;
        installPhase = ''
          runHook preInstall
          ${install}
          runHook postInstall
        '';
        meta = {
          inherit license description homepage;
          platforms = [
            "x86_64-linux"
            "aarch64-linux"
          ];
          sourceProvenance = [ lib.sourceTypes.binaryNativeCode ];
          mainProgram = pname;
        };
      }
      // lib.optionalAttrs (sourceRoot != null) { inherit sourceRoot; }
    );

  # An npm package with dependencies, installed from the lockfile in npm/<id>/ (every package's integrity in it), with
  # no install scripts, as the packs install them.
  npmTree =
    id:
    importNpmLock.buildNodeModules {
      npmRoot = ./npm/${id};
      inherit nodejs;
      derivationArgs.npmFlags = [ "--ignore-scripts" ];
    };
  lockedVersion = id: name: (lib.importJSON ./npm/${id}/package.json).dependencies.${name};
in
{
  codex =
    let
      pin = pinned "codex";
      triple = "${uname}-unknown-linux-musl";
    in
    vendorBinary {
      pname = "codex";
      inherit (pin) version;
      src = npmTarball "@openai/codex" "${pin.version}-linux-${npmArch}" pin.hash;
      # The CLI is static; only the optional voice host links glibc and the GStreamer it ships beside itself.
      ignoreMissing = [ "*" ];
      install = ''
        mkdir -p $out/libexec $out/bin
        cp -r vendor/${triple} $out/libexec/codex
        ln -s $out/libexec/codex/bin/codex $out/bin/codex
      '';
      license = lib.licenses.asl20;
      description = "OpenAI's Codex CLI, as the codex image pack installs it";
      homepage = "https://github.com/openai/codex";
    };

  opencode =
    let
      pin = pinned "opencode";
    in
    vendorBinary {
      pname = "opencode";
      inherit (pin) version;
      src = npmTarball "@opencode/cli-linux-${npmArch}" pin.version pin.hash;
      install = ''
        install -Dm755 bin/opencode $out/bin/opencode
      '';
      license = lib.licenses.mit;
      description = "The OpenCode 2 CLI, as the opencode image pack installs it";
      homepage = "https://opencode.ai";
    };

  devin =
    let
      pin = pinned "devin";
    in
    vendorBinary {
      pname = "devin";
      inherit (pin) version;
      src = npmTarball "devin" "${pin.version}-linux-${npmArch}" pin.hash;
      install = ''
        mkdir -p $out/lib $out/bin
        cp -r . $out/lib/devin
        ln -s $out/lib/devin/bin/devin $out/bin/devin
      '';
      license = lib.licenses.unfree;
      description = "Cognition's Devin CLI, as the devin image pack installs it";
      homepage = "https://devin.ai";
    };

  grok-build =
    let
      pin = pinned "grok-build";
    in
    vendorBinary {
      pname = "grok";
      inherit (pin) version;
      src = fetchurl {
        url = "https://x.ai/cli/grok-${pin.version}-linux-${uname}.gz";
        sha256 = pin.hash;
      };
      dontUnpack = true;
      install = ''
        mkdir -p $out/bin
        gzip -dc $src > $out/bin/grok
        chmod 0755 $out/bin/grok
      '';
      # Apache-2.0 source, but this is xAI's own build from its CDN, which the pack never re-hosts either.
      license = lib.licenses.unfree;
      description = "xAI's Grok Build CLI, as the grok-build image pack installs it";
      homepage = "https://github.com/xai-org/grok-build";
    };

  muse =
    let
      pin = pinned "muse";
      platform =
        {
          x86_64-linux = "x86-linux";
          aarch64-linux = "aarch64-linux";
        }
        .${system};
    in
    vendorBinary {
      pname = "muse";
      inherit (pin) version;
      src = fetchurl {
        name = "muse-${pin.version}-${platform}";
        url = "https://lookaside.facebook.com/lookaside/muse/download/?channel=muse&version=${pin.version}&file=muse-${platform}";
        sha256 = pin.hash;
      };
      dontUnpack = true;
      install = ''
        install -Dm755 $src $out/bin/muse
      '';
      license = lib.licenses.unfree;
      description = "Meta's Muse Code CLI, as the muse image pack installs it";
      homepage = "https://dev.meta.ai";
    };

  translator =
    let
      pin = pinned "translator";
      arch =
        {
          x86_64-linux = "amd64";
          aarch64-linux = "aarch64";
        }
        .${system};
    in
    vendorBinary {
      pname = "cli-proxy-api";
      inherit (pin) version;
      src = fetchurl {
        url = "https://github.com/router-for-me/CLIProxyAPI/releases/download/v${pin.version}/CLIProxyAPI_${pin.version}_linux_${arch}.tar.gz";
        sha256 = pin.hash;
      };
      sourceRoot = ".";
      install = ''
        install -Dm755 cli-proxy-api $out/bin/cli-proxy-api
      '';
      license = lib.licenses.mit;
      description = "CLIProxyAPI, the subscription translator, as the translator image pack installs it";
      homepage = "https://github.com/router-for-me/CLIProxyAPI";
    };

  kimi = stdenvNoCC.mkDerivation {
    pname = "kimi-code";
    inherit (pins.kimi) version;
    src = npmTarball "@moonshot-ai/kimi-code" pins.kimi.version pins.kimi.hash;
    nativeBuildInputs = [ makeWrapper ];
    # A bundled Node program; its one optional dependency (a clipboard addon) is left out, as nothing in a sandbox
    # has a clipboard for it.
    installPhase = ''
      runHook preInstall
      mkdir -p $out/lib $out/bin
      cp -r . $out/lib/kimi-code
      makeWrapper ${lib.getExe nodejs} $out/bin/kimi --add-flags $out/lib/kimi-code/dist/main.mjs
      runHook postInstall
    '';
    meta = {
      description = "Moonshot's Kimi Code CLI, as the kimi image pack installs it";
      homepage = "https://github.com/MoonshotAI/kimi-code";
      license = lib.licenses.mit;
      mainProgram = "kimi";
    };
  };

  pi =
    let
      tree = npmTree "pi";
    in
    stdenvNoCC.mkDerivation {
      pname = "pi-coding-agent";
      version = lockedVersion "pi" "@earendil-works/pi-coding-agent";
      dontUnpack = true;
      nativeBuildInputs = [ makeWrapper ];
      installPhase = ''
        runHook preInstall
        makeWrapper ${lib.getExe nodejs} $out/bin/pi \
          --add-flags ${tree}/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js
        runHook postInstall
      '';
      meta = {
        description = "Pi's coding agent, as the pi image pack installs it";
        homepage = "https://github.com/earendil-works/pi";
        license = lib.licenses.mit;
        mainProgram = "pi";
      };
    };

  # The in-process SDK the daemon loads (no command): its node_modules tree, under lib/node_modules.
  cursor-sdk = stdenvNoCC.mkDerivation {
    pname = "cursor-sdk";
    version = lockedVersion "cursor" "@cursor/sdk";
    src = npmTree "cursor";
    nativeBuildInputs = [ autoPatchelfHook ];
    buildInputs = [ stdenv.cc.cc.lib ];
    dontStrip = true;
    installPhase = ''
      runHook preInstall
      mkdir -p $out/lib
      cp -r node_modules $out/lib/node_modules
      runHook postInstall
    '';
    meta = {
      description = "The Cursor SDK, as the cursor image pack installs it";
      homepage = "https://cursor.com";
      license = lib.licenses.unfree;
    };
  };
}
