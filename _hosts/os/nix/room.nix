# The devices the system test brings into the room (../test/bluetooth.py, ../test/printers.py): a disk with BlueZ's emulated
# controllers, Bumble, CUPS' emulated printer, and all they need. The machine under test mounts it and starts them in a root
# of their own. The printers on USB cables run outside of the machine, so the emulated printer is for them too (`printer`).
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
  # Without Avahi, whose part ../test/printers.py plays, and on one address of a machine that has no IPv6.
  printer = (pkgs.cups.override { avahi = null; }).overrideAttrs (o: {
    pname = "ippeveprinter";
    configureFlags = o.configureFlags ++ [ "--with-dnssd=no" ];
    postPatch = (o.postPatch or "") + ''
      sed -i '/Unable to create IPv6 listener/{n;s/goto bad_printer;/printer->ipv6 = -1;/}' tools/ippeveprinter.c
      grep -q 'printer->ipv6 = -1;' tools/ippeveprinter.c
    '';
  });
in
pkgs.runCommand "intentic-os-room" { nativeBuildInputs = [ pkgs.erofs-utils ]; passthru = { inherit printer; }; } ''
  mkdir -p root/{bin,dev,proc,sys,tmp,room,nix/store}
  xargs cp -a -t root/nix/store < ${pkgs.closureInfo { rootPaths = [ python btvirt printer ]; }}/store-paths
  ln -s ${python}/bin/python3 ${btvirt}/bin/btvirt ${printer}/bin/ippeveprinter root/bin/
  mkfs.erofs --quiet -zlz4 --all-root $out root
''
