# The rescue of a test PC (../metal): one file that a firmware starts from any FAT stick. It is another system on purpose,
# with a kernel and drivers many people run, so that nothing that is wrong with ours can be wrong with it.
#
# All of it is in memory once it runs. It can erase every disk of the machine, and the stick it came from.
{ pkgs }:
let
  inherit (pkgs) lib;

  kernel = pkgs.linuxPackages.kernel;

  # What wired and wireless adapters load. The rest of linux-firmware is hundreds of megabytes of graphics and phones.
  firmware = pkgs.runCommand "rescue-firmware" { nativeBuildInputs = [ pkgs.buildPackages.kmod ]; } ''
    to=$out/lib/firmware
    mkdir -p $to
    cd ${pkgs.linux-firmware}/lib/firmware
    for f in iwlwifi-*.pnvm intel/iwlwifi/*.pnvm rtl_nic rtw88 rtw89 ath9k_htc ath10k ath11k ath12k mediatek brcm tigon; do
      [ ! -e "$f" ] || cp -r --no-preserve=mode --parents "$f" $to/
    done
    # Intel's are kept in ten versions each. The driver takes the newest that is not newer than it knows.
    modinfo -F firmware $(find ${lib.getOutput "modules" kernel}/lib/modules -name 'iwlwifi.ko*') | while read -r want; do
      want=''${want%.ucode}; want=''${want##*/}; most=''${want##*[!0-9]}; stem=''${want%"$most"}; stem=''${stem%c}
      best=
      for f in iwlwifi-*.ucode intel/iwlwifi/iwlwifi-*.ucode; do
        n=''${f%.ucode}; n=''${n##*/}
        case $n in "$stem"*) n=''${n#"$stem"}; n=''${n#c} ;; *) continue ;; esac
        case $n in "" | *[!0-9]*) continue ;; esac
        if [ "$n" -le "$most" ] && [ "$n" -gt "''${best:-0}" ]; then best=$n from=$f; fi
      done
      if [ -n "$best" ]; then cp --no-preserve=mode --parents "$from" $to/; else echo "no firmware for $want"; fi
    done
    ls $to/iwlwifi-9000-pu-b0-jf-b0-*.ucode $to/intel/iwlwifi/iwlwifi-9000-pu-b0-jf-b0-*.ucode 2> /dev/null | grep . # what the first test PC has
    # Phones' and access points' radios.
    rm -rf $to/mediatek/mt{7996,7981,7986,81}* $to/ath10k/{WCN3990,QCA4019,QCA9888,QCA9984,QCA99X0} $to/ath11k/{WCN6750,IPQ,QCN}* $to/ath12k/{IPQ,QCN}*
    cp ${pkgs.wireless-regdb}/lib/firmware/regulatory.db* $to/
    find $out -xtype l -delete
  '';

  start = pkgs.writeShellApplication {
    name = "rescue-start";
    runtimeInputs = with pkgs; [ coreutils gnused gnugrep util-linux efibootmgr systemd kmod dosfstools ];
    # Every step is tried whether or not the one before it worked.
    bashOptions = [ "nounset" "pipefail" ];
    text = builtins.readFile ../metal/rescue-start.sh;
  };

  system = import "${pkgs.path}/nixos/lib/eval-config.nix" {
    system = null;
    modules = [
      "${pkgs.path}/nixos/modules/installer/netboot/netboot.nix"
      "${pkgs.path}/nixos/modules/profiles/minimal.nix"
      ({ config, ... }: {
        nixpkgs.pkgs = pkgs;
        system.stateVersion = lib.trivial.release;
        system.nixos.label = "rescue";
        networking.hostName = "intentic-rescue";

        boot.kernelPackages = pkgs.linuxPackages;
        boot.supportedFilesystems = lib.mkForce [ "vfat" "ext4" ];
        # hvc0 is what a virtual machine has; the screen, named last, is where a PC says everything.
        boot.kernelParams = [ "console=hvc0" "console=tty0" "panic=10" "oops=panic" "nmi_watchdog=panic" "loglevel=4" ];
        # Laptops with two graphics chips are known to freeze in it when they restart, and a text screen needs neither.
        boot.blacklistedKernelModules = [ "nouveau" ];
        # A chipset's own clocks come by no device's name alone. systemd winds whichever there is.
        boot.kernelModules = [ "intel_oc_wdt" "iTCO_wdt" "efi_pstore" "tpm_crb" "tpm_tis" ];
        systemd.settings.Manager = { RuntimeWatchdogSec = "60s"; RebootWatchdogSec = "2min"; };
        # Reads the last crash itself, onto the stick.
        systemd.services.systemd-pstore.enable = false;
        hardware.enableRedistributableFirmware = lib.mkForce false;
        hardware.firmware = [ firmware ];

        # A laptop with its lid shut is the usual test machine.
        services.logind.settings.Login = { HandleLidSwitch = "ignore"; HandleLidSwitchExternalPower = "ignore"; HandleSuspendKey = "ignore"; IdleAction = "ignore"; };
        systemd.targets = lib.genAttrs [ "sleep" "suspend" "hibernate" "hybrid-sleep" ] (_: { enable = false; });

        networking.useNetworkd = true;
        networking.useDHCP = false;
        networking.firewall.enable = false;
        networking.wireless.iwd = { enable = true; settings.General.EnableNetworkConfiguration = false; };
        systemd.network.wait-online.enable = false;
        systemd.network.networks."10-any" = {
          matchConfig.Name = "en* eth* wl*";
          networkConfig = { DHCP = "yes"; MulticastDNS = true; };
          # The address follows the adapter, so the router gives this system the one it gives the system under test.
          dhcpV4Config = { ClientIdentifier = "mac"; UseDomains = false; };
          linkConfig.RequiredForOnline = "no";
        };
        services.resolved.settings.Resolve.MulticastDNS = "yes";

        # Not `rescue`: systemd has one of that name, which is a shell for emergencies.
        systemd.services.intentic-rescue = {
          description = "Keep the way back, then get ready to be reached";
          wantedBy = [ "multi-user.target" ];
          before = [ "iwd.service" "sshd.service" ];
          serviceConfig = { Type = "oneshot"; RemainAfterExit = true; ExecStart = "${start}/bin/rescue-start"; TimeoutStartSec = 180; };
        };
        systemd.services.intentic-rescue-screen = {
          description = "Say on the screen what this is and where";
          wantedBy = [ "multi-user.target" ];
          after = [ "intentic-rescue.service" ];
          path = with pkgs; [ iproute2 gawk ];
          serviceConfig = { Restart = "always"; StandardOutput = "tty"; TTYPath = "/dev/tty1"; };
          script = ''
            while :; do
              turn=$(((''${turn:-0} + 1) % 10))
              at=$(ip -4 -br address | awk '$1 != "lo" && $3 { sub("/.*", "", $3); print "  " $1 ": " $3 }')
              now=$(printf '\n  Intentic rescue. This PC is being tested and is waiting for its next job.\n\n%s\n\n%s\n\n' \
                "$(cat /run/rescue/said 2> /dev/null)" "''${at:-  No network yet.}")
              [ "$now" = "''${shown:-}" ] && [ "$turn" != 0 ] || { printf '\033[2J\033[H%s\n' "$now"; shown=$now; }
              sleep 3
            done
          '';
        };
        systemd.services."getty@tty1".enable = false;
        systemd.services."autovt@tty1".enable = false;
        services.getty.autologinUser = lib.mkForce "root";

        services.openssh = {
          enable = true;
          hostKeys = [ ];
          settings = { PermitRootLogin = "prohibit-password"; PasswordAuthentication = false; KbdInteractiveAuthentication = false; HostKey = "/run/rescue/host_key"; };
          authorizedKeysFiles = lib.mkForce [ "/run/rescue/authorized_keys" ];
        };
        # Whatever is wrong with it, it is tried again: it is the only way in.
        systemd.services.sshd = { startLimitIntervalSec = lib.mkForce 0; serviceConfig = { Restart = lib.mkForce "always"; RestartSec = lib.mkForce 2; }; };
        users.users.root.initialHashedPassword = "";

        environment.systemPackages = with pkgs; [
          efibootmgr gptfdisk dosfstools util-linux nvme-cli smartmontools pciutils usbutils iw zstd
          cryptsetup tpm2-tools python3Minimal rsync
        ];
        environment.defaultPackages = lib.mkForce [ ];
        nix.enable = false;
        systemd.services.register-nix-paths.enable = false;
        documentation.enable = lib.mkForce false;
        i18n.supportedLocales = [ "C.UTF-8/UTF-8" ];
        i18n.defaultLocale = "C.UTF-8";
        fonts.fontconfig.enable = false;
        security.polkit.enable = false;
        security.sudo.enable = false;
        programs.nano.enable = false;
        netboot.squashfsCompression = "zstd -Xcompression-level 19";
        # As netboot.nix has it, with `symlinks` said: left out, a package of that name takes its place in this nixpkgs.
        system.build.netbootRamdisk = lib.mkForce (pkgs.makeInitrdNG {
          inherit (config.boot.initrd) compressor compressorArgs;
          symlinks = { };
          prepend = [ "${config.system.build.initialRamdisk}/initrd" ];
          contents = [{ source = config.system.build.squashfsStore; target = "/nix-store.squashfs"; }];
        });
      })
    ];
  };
  c = system.config;
in
pkgs.runCommand "intentic-rescue" { nativeBuildInputs = [ pkgs.buildPackages.systemdUkify ]; passthru = { inherit system; }; } ''
  mkdir $out
  ukify build --linux ${c.system.build.kernel}/${c.system.boot.loader.kernelFile} --initrd ${c.system.build.netbootRamdisk}/initrd \
    --cmdline "init=${c.system.build.toplevel}/init ${toString c.boot.kernelParams}" --os-release @${c.system.build.etc}/etc/os-release \
    --stub ${pkgs.systemd}/lib/systemd/boot/efi/linuxx64.efi.stub --output $out/rescue.efi
''
