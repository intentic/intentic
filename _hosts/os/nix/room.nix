# The Bluetooth devices the system test brings into the room (../test/bluetooth.py): a disk with BlueZ's emulated
# controllers, Bumble, and all they need. The machine under test mounts it and starts them in a root of their own.
{ pkgs }:
let
  python = pkgs.python3.withPackages (p: [ p.bumble ]);
  btvirt = pkgs.bluez.overrideAttrs (o: {
    pname = "btvirt";
    # It uses one end's number for a connection at the other end too, where it is another connection's, or nobody's, as
    # soon as one of them has two. So both ends get the same number.
    postPatch = o.postPatch + ''
      substituteInPlace emulator/btdev.c --replace-fail 'conn1 = conn_new(dev, handle, type);' \
        'while (queue_find(dev->conns, match_handle, UINT_TO_PTR(handle)) || queue_find(remote->conns, match_handle, UINT_TO_PTR(handle))) handle++; conn1 = conn_new(dev, handle, type);'
    '';
    configureFlags = o.configureFlags ++ [ "--enable-testing" ];
    buildFlags = [ "emulator/btvirt" ];
    outputs = [ "out" ];
    installPhase = "install -D -m 0755 emulator/btvirt $out/bin/btvirt";
    postInstall = ""; preFixup = ""; postFixup = "";
    doCheck = false; doInstallCheck = false;
  });
in
pkgs.runCommand "intentic-os-room" { nativeBuildInputs = [ pkgs.erofs-utils ]; } ''
  mkdir -p root/{bin,dev,proc,sys,tmp,room,nix/store}
  xargs cp -a -t root/nix/store < ${pkgs.closureInfo { rootPaths = [ python btvirt ]; }}/store-paths
  ln -s ${python}/bin/python3 ${btvirt}/bin/btvirt root/bin/
  mkfs.erofs --quiet -zlz4 --all-root $out root
''
