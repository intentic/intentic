# os-image

The Intentic OS images: a bootc container image built from Fedora's packages that boots straight into Docker, `ic` and a first sandbox that manages the machine, plus the scripts that build it, turn it into a disk or an installer, and boot it in a VM.

```mermaid
flowchart LR
    base["base/rootfs.sh<br/>Fedora's minimal bootc manifest<br/>+ what Intentic OS uses"] --> build
    build["build.sh<br/>docker or podman build,<br/>rechunked under podman"] --> server[("ghcr.io/intentic/os<br/>server edition")]
    server --> desktop[("ghcr.io/intentic/os-desktop<br/>+ sway kiosk, app")]
    server --> disk["disk.sh<br/>bootc-image-builder"]
    desktop --> disk
    disk --> qcow2["qcow2 · raw<br/>VM or drive"]
    disk --> iso["anaconda-iso<br/>USB installer"]
    qcow2 --> smoke["smoke.sh<br/>boot in QEMU, check"]
    qcow2 --> view["view.sh<br/>screen in the editor,<br/>driven over QMP"]
```

- **The image is the OS.** bootc boots the image's `/usr` read-only and keeps `/etc` and `/var`. An update is a newer
  image pulled into a second deployment that boots next, with the old one kept for rollback. So the OS is built like
  any container image (`Containerfile`), versioned by tag, and released by moving a tag: a machine on `:stable`
  stages what `:stable` points at. `os.yml` moves a channel's tags only once both editions have booted in a VM and,
  once the OS key is committed, been signed (Signed updates, below). Each deployment has its own copy of `/etc`,
  taken from the one before it when it is staged, while `/var` is one for all of them: a rollback puts back the older deployment's `/etc` as it was then. So
  what the owner or the machine sets and a rollback must keep lives in `/var`: the screen PIN and lock settings, the
  network profiles (`rootfs/usr/lib/NetworkManager/conf.d/50-intentic-keyfile.conf`, with
  `intentic-nm-profiles.service` moving an older machine's out of `/etc`), which sandboxes may draw, and which images
  failed here (docs/architecture/os.md says what stays in `/etc` and why).
- **Our own base, built from Fedora's packages.** The server edition no longer starts from Fedora's standard bootc
  image (`quay.io/fedora/fedora-bootc:44`, 1055 MB compressed: a generic headless server with sssd, NFS and Samba
  clients, Python with boto, kdump, fwupd, toolbox and qemu-user-static for 17 architectures, none of which anything
  here uses). That image only builds ours: [base/rootfs.sh](base/rootfs.sh) runs Fedora's own
  `bootc-base-imagectl build-rootfs` with its `minimal` manifest (systemd, the kernel, bootc, GRUB and shim, SELinux,
  dnf) and each package Intentic OS uses, named there with what it is for, and the Containerfile copies that root
  filesystem onto scratch. The manifest is extended by one line: `docker` and `audio` join the groups kept in
  `/etc/group`, since a composed image keeps its groups in `/usr/lib/group`, where systemd-sysusers cannot add the
  `intentic` user to them. Everything installed still comes from Fedora's signed repositories, resolved and scripted
  by rpm-ostree as Fedora builds its own images. `moby-engine` is Fedora's own Docker build, which Fedora's updates
  keep current (it need not match the version the sandbox image pins for its nested engine), `kata-containers` can run
  a privileged sandbox as a microVM (the `auto` isolation policy in [../README.md](../README.md), off by default until
  verified on bare metal), and `greenboot` runs `ic os health` on every boot and rolls back a deployment that fails it
  three boots running. `greenboot-default-health-checks` is left out because its DNS and repository checks would roll
  back a box that is merely offline. Firmware is a selection, not all of linux-firmware: the shared set, CPU microcode
  and the Wi-Fi chips of Intel (which Fedora's image did not carry), Qualcomm Atheros, MediaTek, Broadcom and Realtek;
  the desktop edition adds AMD's and Intel's GPU and Intel's audio firmware. dnf stays (10 MB) because the desktop
  edition installs its packages with it. Measured on z440 (2026-12-05), rechunked: the server edition is 985 MB
  compressed and 1.94 GB unpacked, against 1329 MB and 2.80 GB on Fedora's standard image (and 1055 MB and 1.98 GB
  for that image alone), and the desktop edition 1375 MB and 2.88 GB, against 1991 MB and 4.50 GB.
- **The base is built in a privileged container.** rpm-ostree runs each package's scripts in a bubblewrap sandbox,
  which needs namespaces docker gives no build step (podman does, with Fedora's flags `--cap-add=all --security-opt
  label=type:container_runtime_t --device /dev/fuse`, and a plain `podman build` of the Containerfile builds its
  builder stage that way). So build.sh runs base/rootfs.sh in a privileged container of the builder image with either
  engine, commits it as `localhost/intentic-os-base:<key>`, keyed by the script and the builder image's id, and hands
  it to the Containerfile as `BASE_ROOTFS`, which takes the builder stage's place. An unchanged base is built once
  (about six minutes on z440); the RPMs it downloads stay in the `intentic-os-base-cache` volume.
- **An update downloads what changed.** A fresh `dnf install` rewrites its whole layer, so a plain build made
  every update fetch the server's 818 MB package layer even when only `ic` had changed. Under rootful podman (CI),
  `build.sh` rechunks each edition with `rpm-ostree compose build-chunked-oci`: the finished filesystem is re-packed
  into 96 layers by package, and Intentic's own files (`ic`, `rootfs/`, `release.json`) go into one small
  `intentic-os` layer with the few files a build rewrites every time (the desktop's font caches), marked by the
  `user.component` attribute in the Containerfiles. The layout follows the published image of the same channel, so
  packages keep their layer from release to release. An update that changed only `ic` (a 9 MB binary) came to 5.7 MB
  for the server edition and 18.5 MB for the desktop, 12 MB of which is the rpm database the desktop's `dnf install`
  rewrites on every build (z440, 2026-12-05, against a baseline layout kept on disk); before rechunking it was 282 MB
  and about 950 MB. CI pushes the OCI layout rpm-ostree wrote, not podman's store, whose push drops the layer
  annotations the next build reads the layout from. A docker build skips rechunking and boots the same.
- **Nothing reboots by itself.** bootc's own update timer (which pulls and reboots) is masked;
  `intentic-os-update.timer` only stages. Rebooting into an update is `ic os update --apply`, from the steward agent
  with the owner's yes or from the desktop app.
- **The `intentic` user (uid 1990) is who Intentic runs as.** It is in the `docker` group, has sudo for `bootc`, reboot and the narrow screen-PIN helper, and its user manager starts at boot (linger), so the machine agent that `ic sandbox connect` installs
  as a systemd user unit runs without anyone logging in. The uid is fixed because a system unit has no way to name
  the runtime directory of its own `User=`.
- **The machine's settings need no administrator.** `NetworkManager-wifi`, `wpa_supplicant` and `udisks2` are in the
  base, and a polkit rule
  ([rootfs/usr/share/polkit-1/rules.d/50-intentic.rules](rootfs/usr/share/polkit-1/rules.d/50-intentic.rules)) lets
  the `intentic` user change Wi-Fi and mount, unmount and power off removable drives, nothing broader, since the
  machine agent calling `ic os network|drives` has no seat session for the stock policies to trust. The user is in the
  `audio` group, so PipeWire, which its user manager socket-activates, opens the sound card with nobody at the screen.
  On the desktop edition `/etc/intentic/sway.d` belongs to the `intentic` group, where `ic os keyboard|display set`
  keep what a person chose.
- **First boot pairs.** `intentic-pair.service` runs `ic os pair` until a sandbox exists: on tty1 (server edition) and
  on a page on port 80 (both), it takes the setup code from app.intentic.dev and runs `ic sandbox connect`, which
  also connects this machine as that sandbox's device.
- **Kata's initrd is built on the machine.** The package's own `%post` would build it from the build host's kernel,
  so it is installed without scripts and `kata-osbuilder-generate.service` runs before Docker on each boot, building
  only when the booted kernel has none yet.
- **The desktop edition is the server edition plus a screen.** greetd logs `intentic` into a sway session
  (`desktop/rootfs/usr/share/intentic-os/sway/config`) that tiles the Intentic desktop app across the screen
  (`INTENTIC_KIOSK=1`, restarted if it exits); the app draws the system bar itself. Super+D shows the desktop (the bar over the wallpaper, in a Space of its
  own), Super+1–9 opens the account’s sandboxes in roster order, Super+0 opens This computer, Super+Tab goes back and forth, and
  Super+Space opens a new chat with its message box focused. Sandbox windows join their sandbox’s Space by the
  compositor’s security context; an ordinary sandbox's fullscreen is undone so the system bar and Space label remain
  visible, while a sandbox the owner trusts may go fullscreen, and Ctrl+Alt+Delete always brings the bar back. The app
  follows binding and window events over sway IPC, without starting a process for each sandbox shortcut.
  Pairing happens in the app or on the LAN page, so the console drop-in is removed. There is no web browser and no
  Xwayland: a link out of the app opens in a window of the app's own, and signing in on this screen is by emailed
  code, since Google refuses to sign in inside an embedded webview. Chromium was 440 MB of the 1.5 GB the desktop added. A
  sandbox may still show a browser of its own, from its own image.
- **The app draws the bar; swaybar is its fallback.** The page draws the sandboxes, the day, a launcher for the apps
  installed in the sandboxes that may draw, and this computer's state (docs/architecture/os.md, "The screen"), and the app hides swaybar (`bar mode invisible`) once the page
  drawing the bar says hello. `kiosk-app` runs `swaymsg bar mode dock` whenever the app exits, so a crashed app leaves swaybar on screen. swaybar
  reads `ic os bar`, an i3bar JSON stream: needs-you and working counts (hidden at zero), network, sound, battery, a
  staged update, and the clock. Missing or failing readers quietly lose their block. Both the app and the bar take the
  machine's state from `ic os watch --json`, which says each change as NetworkManager, the sound server, the kernel or
  the files it watches announce it, so an idle machine starts no process for the bar (`checks.sh` holds that;
  docs/architecture/os.md, "Nothing polls"). Clicks open This computer or the
  first sandbox needing attention on its Agents board through a navigation-only `intentic://shell` link. Mako displays
  the app’s existing notifications and their default click action, at the top right.
- **Screen locking is optional until a PIN is set.** This computer’s Security card calls `ic os lock`. A PIN of
  4–12 digits goes on stdin and is kept as a salted PBKDF2 hash in `/var/lib/intentic-os/screen-lock/`, which only
  the `intentic` user can read; it is never an account password and never in the settings file. The lock screen
  checks it through `/etc/pam.d/swaylock`, whose one line runs `ic os lock check` with pam_exec: four misses in a row
  are free, and the fifth and each one after start a wait (30 s, doubling up to an hour) during which no PIN is checked. The
  `intentic` password stays locked, so the PIN opens no console login, no agreety prompt and no SSH session.
  The lock is on exactly while a PIN is stored, and the idle delay (1–240 minutes, initially 5) sits beside the PIN,
  all in `/var`, which every deployment shares. The lock lines are the image's
  ([config.d/60-lock.conf](desktop/rootfs/usr/share/intentic-os/sway/config.d/60-lock.conf)): its `exec_always`
  restarts one systemd user service, so reloads cannot stack swayidle processes, and its `exec` locks the screen as
  the session starts, so restarting the machine is no way past the PIN; both do nothing while no PIN is stored. Until
  2026-12-07 they were written to `/etc/intentic/sway.d/60-lock.conf`, and a rollback past the day a PIN was set booted
  unlocked; `intentic-lock-migrate.service` moves an old file's idle delay beside the PIN and removes it before the
  session starts.
  `screen-lock` locks only while a PIN is stored, so a missing PIN can never lock the screen shut; swayidle runs it
  before sleep and after the idle delay. Turning locking off forgets the PIN and opens a lock screen that is up.
  greetd’s initial automatic login stays the same. If that session ends, its agreety fallback has no password that
  works, and restarting the machine starts a session that is locked again.

## Sandbox window boundary

The desktop sway include `desktop/rootfs/usr/share/intentic-os/sway/config.d/50-sandbox-windows.conf` starts
`/usr/libexec/intentic-os/screen-serve`. Its restart loop inherits the session's display and stops when that sway
IPC socket no longer answers, including a stale file left after a crash. This avoids a user unit importing a stale
display environment; `ic` also holds a file lock so duplicate starts cannot replace a live server's sockets.
The service serves only the sandboxes the owner allowed (`/var/lib/intentic-os/screen-allowed.json`, empty on a new
machine). It looks again whenever Docker says a container was created, started, stopped, removed or renamed (one
`docker events` child), the owner's grants file changes, or sway restarts, and never on a clock; it identifies
each running primary container by its full container id, and commits a security context with engine
`dev.intentic.sandbox` (`dev.intentic.trusted-sandbox` for a sandbox the owner trusts, `trusted` in the same file),
app id `<slug>` and instance id `<container id>`. Container replacement, disappearance of a
socket file, and a restarted compositor all create a new listener. Docker listing failures revoke listeners until
Docker answers again. A close socketpair held by the service revokes **new connections** when dropped; Wayland's
protocol deliberately leaves clients already connected alive. Stopping their container ends those clients.
The listener binds through a short `/proc/self/fd/<directory fd>` path so even the longest valid sandbox slug fits
Linux's Unix socket address limit; the socket file still lives in the sandbox's own directory.

Before it serves, the service subscribes to sway's window events (through `_hosts/ic/sway-ipc`, the IPC client the
desktop app's shell shares). Every ordinary sandbox window that goes fullscreen is taken out of it at once, every
window of a sandbox the owner has not allowed (or no longer allows) is closed, so is every window drawn through a
trusted listener once its sandbox is trusted no longer, and each poll squares the whole tree with the same rules. A
trusted sandbox's windows keep their fullscreen. If that subscription falls, every socket closes in the same moment and none opens until it stands again. The
service also refuses to start on a sway older than 1.11, which cannot mark sandbox windows.

As checked on 2026-10-16, [Fedora 44 ships sway 1.11-3.fc44](https://packages.fedoraproject.org/pkgs/sway/sway/fedora-44.html).
Its [package spec](https://src.fedoraproject.org/rpms/sway/raw/f44/f/sway.spec) uses the upstream 1.11 source with no
protocol-filter patch. In that version, [`is_privileged` and `filter_global` in sway/server.c](https://github.com/swaywm/sway/blob/1.11/sway/server.c)
withhold these globals from security-context clients:

| Protocol globals | Power withheld |
| --- | --- |
| `wp_drm_lease_device_v1` (when the DRM backend is built) | DRM leases |
| `zwlr_output_manager_v1`, `zwlr_output_power_manager_v1`, `zxdg_output_manager_v1` | Output management, power and extended output descriptions |
| `zwp_input_method_manager_v2` | Input methods |
| `ext_foreign_toplevel_list_v1`, `zwlr_foreign_toplevel_manager_v1` | Listing and controlling other windows |
| `zwlr_data_control_manager_v1`, `ext_data_control_manager_v1` | Unfocused clipboard control |
| `zwlr_screencopy_manager_v1`, `ext_image_copy_capture_manager_v1`, `zwlr_export_dmabuf_manager_v1` | Screen capture |
| `wp_security_context_manager_v1` | Creating nested security contexts |
| `zwlr_gamma_control_manager_v1` | Output gamma |
| `zwlr_layer_shell_v1` | Desktop layers and panels |
| `ext_session_lock_manager_v1` | Locking the session |
| `zwp_keyboard_shortcuts_inhibit_manager_v1` | Inhibiting compositor shortcuts |
| `zwp_virtual_keyboard_manager_v1`, `zwlr_virtual_pointer_manager_v1`, `ext_transient_seat_manager_v1` | Synthetic input and transient seats |

Sway separately exposes `xwayland_shell_v1` only to its own Xwayland server. Normal focused keyboard, pointer and
clipboard interactions remain available to sandbox windows. Security-context metadata does not make a privileged
runc container safe from the host: that container already has the host powers described in the OS isolation policy.
The title is a compositor decoration using `%sandbox_app_id`, with Pango markup enabled and an amber frame; clients
cannot supply that identity through their own app id or title. The palette applies to visible server decorations,
and the kiosk config gives no other window one (`default_border none`, `default_floating_border none`), so amber is
a sandbox's alone. `no_focus` keeps a new sandbox window from taking the keyboard from what someone is typing into.

Those rules match `sandbox_engine="^dev\.intentic\.sandbox$"`. A trusted sandbox's windows match the other engine,
`^dev\.intentic\.trusted-sandbox$`, and get `border pixel 1` and nothing else: no `no_focus`, no `floating disable`,
no title, the native behaviour the owner's everyday browser needs. Sway 1.11 has one palette for every frame, so their
hairline is the same amber; what names their sandbox is the bar, which reads the focused window's attested
`sandbox_app_id` (the desktop app's shell and `ic os bar` alike). Because such a window may cover the screen without a
title, the same include binds the attention key, `bindsym --to-code --inhibited --locked Ctrl+Mod1+Delete nop
intentic-attention; [sandbox_engine="^dev\.intentic\.(sandbox|trusted-sandbox)$"] fullscreen disable`: compositor
input, which no client hears before sway, which works while a client holds keyboard-shortcuts-inhibit (sway withholds
that protocol from sandboxes anyway; `--inhibited` covers every other client) and on the lock screen. It takes every
sandbox window out of fullscreen, and the app answers the nop by bringing its own window, the bar and the shell, to the
Space on screen with the keyboard. Pressed on the lock screen it leaves swaylock standing, while a sandbox window
dressed up as the lock screen falls out of fullscreen, so pressing it before typing the PIN is always safe. No sandbox
gets a virtual keyboard to press it with (table above), and the machine agent's input tools refuse the chord.

No extra desktop package is needed beyond sway 1.11 or later. The `ic` client uses Wayland's Rust backend, without a
runtime dependency on libwayland. An X11-only app brings its own Xwayland: `on-screen --x11` starts xwayland-satellite
in the sandbox, built into the sandbox image's `xwayland` pack because Debian trixie has
[no package of it](https://packages.debian.org/search?keywords=xwayland-satellite&searchon=names&suite=trixie&section=all).
Satellite is one more Wayland client of the sandbox's socket, so the host needs no Xwayland for it and sway's own stays
out of reach. Other apps need native Wayland toolkit support. Screen sockets are offered only to runc containers whose
owner allowed them.

A sandbox that may draw also gets the machine's render nodes (`/dev/dri/renderD*`, never the `card*` nodes that set
display modes) and a `/dev/shm` sized from its memory cap, which `ic`'s run policy adds where it mounts the screen
folder ([_hosts/README.md](../README.md#sandbox-windows) has the measurement behind it). Nothing in this image changes
for that: Fedora's udev already makes render nodes `0666` in group `render`, and the node keeps that mode and group
inside the container. The app's half is the sandbox image's: Mesa's EGL, GL and VA-API drivers in its browser pack, and
`on-screen` taking off the software-rendering pins every other process in the sandbox keeps. No sound socket is
passed, since `pipewire-pulse` cannot serve one a hostile client cannot widen
([os.md](../../docs/architecture/os.md#not-done-yet)): the screen service plays each sandbox's sound from a FIFO in
its screen folder with `pw-cat`, which is why this image carries `pipewire-utils`
([_hosts/README.md](../README.md#sandbox-windows)).

A full desktop image boot must still check physical GPU rendering through the passed render node, Fedora SELinux access
to the bind-mounted socket and to the render node from a container, and the shell's workspace/fullscreen handling
together, the trusted tier's focus, fullscreen and hairline, and Ctrl+Alt+Delete under a fullscreen window, a shortcut
inhibitor and the lock screen.

## Installing

`disk.sh --type anaconda-iso` makes an unattended installer ([installer/bib-config.toml](installer/bib-config.toml)). It
erases the first internal disk only, never the stick it booted from. "First" is the order `lsblk` lists disks in, so
on a machine with more than one internal disk it need not be the one meant: a data disk on the first SATA port is
erased before the SSD on the second. Where the machine has a TPM2, the root is LUKS2
with a random one-time passphrase, bound to the TPM's PCR 7 (the Secure Boot state) during the install, so the first
boot unlocks by itself. On that boot `intentic-tpm-enroll` adds a recovery key, removes the one-time passphrase,
prints the key on the console and keeps it, root's alone, until the owner says they have it: the desktop shows it at
every session start, and the steward reads it to the owner through `ic os recovery`
([hosts README](../README.md#disk-encryption-and-recovery)). Without a TPM nothing could unlock an unattended disk, so
the root is left unencrypted.

PCR 7 measures whether Secure Boot is on and which keys it trusts, not the kernel command line (PCR 8) or the kernel
and initramfs (PCR 9), so the TPM unseals the disk for any boot Secure Boot lets through. Two things keep a person at
the keyboard from turning that boot into a shell over the open disk:

- The boot menu has a password ([intentic-boot-password](rootfs/usr/libexec/intentic-os/boot-password), on that same
  first boot): random, one per machine, kept beside the recovery key, with its PBKDF2 hash in `/boot/grub2/user.cfg`,
  which bootupd's GRUB config reads and no bootc update touches. The entries boot without it; editing one
  (`init=/bin/sh`, `rd.break`, `systemd.debug_shell`), GRUB's command line and its firmware-settings entry ask for it.
- The image's kernel arguments carry `rd.shell=0 rd.emergency=reboot`, so an initramfs that fails after the unlock
  reboots instead of opening dracut's root shell.

Binding PCR 8 or 9 as well would not do: both change with each update's kernel and initramfs, so the disk would stop
unlocking by itself after every update. What stays open is a boot from other media Secure Boot accepts: a Fedora live
USB measures the same PCR 7 and can unseal the key. A machine that matters should have a firmware password and booting
from USB turned off in its firmware settings; closing it properly is a TPM policy that follows signed updates
([architecture](../../docs/architecture/os.md#not-done-yet)).

Secure Boot works with the stock keys: Fedora's shim and kernel are signed by Microsoft's UEFI CA. A kernel module
built outside Fedora (NVIDIA's) would need a machine owner key, which this image does not do yet.

`disk.sh --type raw` is a disk image to write straight onto a drive; `qcow2` is a VM disk.

Each release's ISO and qcow2 disk (server edition) are published by [publish-download.sh](publish-download.sh) to the
`intentic-os` R2 bucket, and downloaded from [intentic.dev/download](https://intentic.dev/download/#os) through
`intentic.dev/os/iso` and `/os/qcow2`. `os.yml` runs it only after `install-test.sh` passed, with an R2 access key in
the `R2_OS_ACCESS_KEY_ID` and `R2_OS_SECRET_ACCESS_KEY` secrets.

## Signed updates

Once the OS key's public half is committed as `signing/os.pub`, a machine takes an image of `ghcr.io/intentic` only if
it carries a cosign signature by that key. Until then nothing is signed and nothing checked, and every `os.yml` run
says so in a warning.

bootc pulls every image (`bootc upgrade`, `switch`, `upgrade --check`) through skopeo's image proxy, which holds each
pull to `/etc/containers/policy.json` whatever the deployment's origin says (`ostree-unverified-registry:` only means
ostree-ext does not also insist on a policy that refuses by default). With the key there, the
[Containerfile](Containerfile) installs [signing/policy.json](signing/policy.json) (images of `ghcr.io/intentic` must
be `sigstoreSigned` by `/usr/lib/intentic-os/signing/os.pub`, identity `matchRepository`; everything else as Fedora
ships it, so view.sh's and metal.sh's test registries need no signature) and
[signing/intentic-os.yaml](signing/intentic-os.yaml) (read the signatures cosign attaches beside the image). On a
local registry, skopeo under this policy refused an unsigned image and one signed by another key, and took one signed
by the key (2026-12-07). On a booted VM of this image (built with a throwaway key), `bootc switch
ghcr.io/intentic/os:beta` failed with "A signature was required, but no signature exists" and, with Fedora's policy put
back, started downloading; an image signed by the key, served from a local registry in ghcr.io/intentic's place, got
past the policy (2026-12-07).

The key is in `/usr` and the policy in `/etc`. A machine has never edited Fedora's policy file, so ostree's merge of
`/etc` takes the image's at the first boot of an image carrying it, and every update after that is checked. A machine
installed before the key landed is covered from its second update on: the first comes from an image with no policy.
An owner who edited `/etc/containers/policy.json` keeps their file and no check; checks.sh reports it.

`matchRepository`, because cosign's signature names the repository and not the tag: a signed beta image passes on a
stable machine, and an older signed image passes a `bootc switch` by digest. The timer follows its channel's tag, so
neither happens by itself; the policy keeps out images Intentic did not build, not every one it did.

In CI each edition is built and booted in a job of its own and pushed as `:candidate-<channel>`. `publish` then signs
both candidates by digest (cosign 2.6, without a transparency log, the key from the `OS_COSIGN_PRIVATE_KEY` secret and
its password from `OS_COSIGN_PASSWORD`), verifies them against `signing/os.pub`, and only then moves `:<channel>` (and
`:<version>` for stable) to those digests. Cosign 2, not 3: cosign 3 attaches signatures as OCI referrers, which
containers/image does not read. With the key committed and a secret missing, `publish` fails and no tag moves.

Turning it on is the owner's, once, secrets first (a commit of `os.pub` without them fails the next run):

```bash
cosign generate-key-pair                         # cosign 2.x; asks for the key's password
gh secret set OS_COSIGN_PRIVATE_KEY < cosign.key
gh secret set OS_COSIGN_PASSWORD                 # the password typed above
cp cosign.pub _hosts/os-image/signing/os.pub     # commit this; keep cosign.key out of the repository
```

Replacing the key takes two releases: one signed by the old key whose policy accepts both (`keyPaths`), then the
switch. A lost private key leaves machines unable to update from `ghcr.io/intentic` until someone edits their policy.

## Looking at it in a VM

[view.sh](view.sh) boots an edition (the desktop by default, `ghcr.io/intentic/os-desktop:stable`) in QEMU/KVM on a
computer connected to Intentic, and its screen is that computer's screen in the editor (Devices), so the session, the
bar and the app can be tried by hand. The same screen is scriptable through QEMU's monitor (QMP), with
[view-qmp.py](view-qmp.py) running next to QEMU in the runner container:

```sh
bash _hosts/os-image/view.sh up                    # boots it; the screen shows up in the editor within seconds
bash _hosts/os-image/view.sh shot                  # out/view/shots/<time>.png
bash _hosts/os-image/view.sh key super-0           # This computer
bash _hosts/os-image/view.sh type 'hello\n'
bash _hosts/os-image/view.sh click 800 450
bash _hosts/os-image/view.sh ssh journalctl -b -u greetd
bash _hosts/os-image/view.sh down
```

- **The editor's Run view starts it too, built from the checkout.** The `os` target in the repository's
  `.intentic/run.json` builds the desktop app's `.rpm` and `ic` in the sandbox from the checkout
  (`build-desktop.sh 0.0.0 --linux-only`), carries them to a computer (z440 unless another is picked) with
  [view-run.sh](view-run.sh), view.sh, build.sh, disk.sh and the image's own files, and there build.sh makes both
  editions under local tags (`localhost/intentic-os-view/os-desktop:checkout`, channel `checkout`, never pushed) and
  `view.sh up --image` boots them. So the session, the app and `ic` are the checkout's, and so is the editor the app
  opens: the build also carries `_editor/web/dist`, which `view.sh up --web` serves from the runner as
  `https://app.intentic.dev` ([view-web.py](view-web.py), under a certificate from a CA of its own kept in
  `web-tls/` beside the disk), and `view.sh pin-web` makes the guest resolve that name to the runner (`10.0.2.2`) and
  trust that CA, then restarts the app. The page's origin is the one the platform's API admits, and every call still
  goes to the real `api.intentic.dev`, so signing in works as it does on the released editor. A build that changed the
  image is taken in place (below), so the VM keeps its pairing and login. `os-stable` carries the scripts alone and
  boots the published `:stable`. Either way the run's log follows the VM's serial console, and Stop powers it off with
  `view.sh down`, stopping first whatever `up` still had at work (bootc-image-builder, the update's registry), which
  killing their docker CLI would leave running. The boot ends on the serial getty's `login:` prompt, which takes no
  login (the image has no passwords, and the log takes no typing), so the run adds a line after it pointing to
  Devices. Its disk and overlay stay in
  `~/.local/state/intentic-os-view` on that computer (`OS_VIEW_OUT`), since each run's own folder is new, so to drive
  that VM from a shell there, pass `--out ~/.local/state/intentic-os-view` to view.sh.
- **The screen is streamed by remoted, not served by view.sh.** QEMU's window fills an Xvfb of its own in the runner
  container, sized to the VM's screen, and the computer's [intentic-remoted](../../_devices/remoted/README.md) finds
  that display through QEMU's environment (`DISPLAY`, `XAUTHORITY`) as it would a person's X11 session, then streams it
  as H.264 to the editor, peer to peer where the networks allow. So nothing listens on a port, the editor's sign-in and
  the computer's view and control switches decide who sees and drives it, and the computer needs no desktop installed.
  The runner shares the computer's `/tmp/.X11-unix` and its IPC namespace (`--ipc=host`), since remoted captures
  through MIT-SHM. A computer with a desktop session of its own streams that instead, and one without remoted shows
  the VM only in shots.
- **The disk is made once; a new image is taken in place.** disk.sh turns the image into a qcow2 with a throwaway root
  SSH key and a 60 GiB root (sparse), and the VM writes to an overlay on it, so a pairing or anything else done in the
  VM survives a `down` and the next `up`. When the image (by its id) is another than the VM runs, a rebuilt checkout,
  a `--pull` that brought a newer one or another `--image`, `up` boots the VM as it was (taking it down first if it is
  up on another build) and updates it the way a machine takes an update: the engine pushes the image to a registry
  (`registry:2`) that shares the runner's network, the guest pulls it from QEMU's `10.0.2.2` with `bootc switch`
  (`bootc upgrade` once it follows that ref), fetching only the layers it lacks, and reboots into it. The overlay,
  `/etc` and `/var` stay, `pin-web`'s `/etc/hosts` and CA included. On z440 (2026-12-04) a checkout build whose
  desktop package layer changed took 190 s (659 MB pulled) and a two-layer change 91 s, most of it the VM's two boots,
  where making the disk again took 19 minutes with no VM to look at; the update shows the VM throughout. If any step
  fails, `up` says why and makes the disk again. `overlay.image-id` beside the disk records what the overlay was
  updated to, and `registry/` the registry's storage, so the next push sends only new layers too. `--fresh` starts the
  overlay again (from the image the disk was made from, then updated in place); `--rebuild` makes the disk again.
- **The screen is virtio-vga in a window matchbox holds at the X screen's size**, so sway takes `--size` (default
  1600x900) as the screen's preferred mode and the window is the guest's screen pixel for pixel. virtio-vga's cursor
  plane keeps the guest's pointer out of the picture: QEMU's window wears it as its X cursor, and the editor's pointer
  takes that look with no round trip (on std VGA sway drew it into every picture and the editor's own pointer was
  blank). A USB tablet makes a click in the editor or through `click` land on the pixel a shot shows. Typing through
  the monitor goes by `send-key` on a US layout, which is what the session starts with. SSH is never published:
  `view.sh ssh` runs ssh inside the runner container.

## Testing on a physical machine

[metal.sh](metal.sh) installs, updates and checks Intentic OS on a test machine, run from another machine on the same
network (the hub). The test machine keeps a second OS on a disk of its own, the **controller**: any Linux with podman
and efibootmgr. The controller stays first in the firmware's BootOrder and Intentic OS, on the **target** disk, is
booted for one boot at a time through BootNext. So a hang, a panic or a power cut lands back on the controller, and
the controller can always reinstall the target: nobody has to be at the machine.

```mermaid
flowchart LR
    hub["hub: metal.sh,<br/>registry :5000"] -->|"ssh root"| box
    subgraph box["test machine"]
        controller["controller OS<br/>first in BootOrder"]
        target["Intentic OS<br/>target disk, BootNext"]
    end
    controller -->|"bootc install to-disk"| target
    target -->|"bootc switch · ic os update"| hub
    target -.->|"watchdog · panic · power cut"| controller
```

- `metal.sh build` builds `ic` from the checkout, the edition with build.sh, and the dev layer
  ([Containerfile.dev](Containerfile.dev)) over it, and pushes it to the hub's registry. The dev layer is never part
  of a release: it signs root in with the hub's key, trusts the registry over plain HTTP, feeds the hardware
  watchdog and reboots on a panic. Without rechunking, a docker build keeps its package layer from build to build (the
  version arguments sit below it), so an update downloads `ic` and Intentic's own files, not the packages.
- `metal.sh update` stages the new build on the running target (`bootc switch`, or `ic os update` once the machine
  follows the tag), reboots into it and runs [checks.sh](checks.sh), the same checks smoke.sh runs in its VM, plus
  the booted digest and a container in a Kata microVM.
- `metal.sh reinstall` boots the controller, refuses a disk the controller runs from or has mounted, wipes the
  target with `bootc install to-disk`, keeps the controller first in BootOrder, boots the target once and checks it.
  `--loopback FILE` does the same install into a disk image on the controller instead, with no firmware change.
  Its installs get `systemd.gpt_auto=0`: `to-disk` makes no /boot partition and no fstab, so systemd's GPT
  auto-generator mounts the EFI partition over ostree's /boot, and the staged deployment fails to finalize at shutdown.
  Every update was silently dropped (ostree 2026.4, bootc 1.17.1, 2026-11-23). The installer ISO makes a /boot
  partition (`reqpart --add-boot`) and an fstab, so it should not be affected; that is not checked yet.
- `metal.sh logs` reads the target's last boot from its disk, from the controller, after a boot that fell back.

The machine's own settings (its address, the target disk by id, the registry, the key) live in an env file on the hub,
outside the repository; `metal.sh --help` lists them. [metal-box.sh](metal-box.sh) is the half that runs on the
machine, sent over SSH at each step.

## Hardware

| Machine | Edition | Result |
| --- | --- | --- |
| QEMU/KVM, 2 vCPU, 4 GiB, virtio, nested under WSL2 (smoke.sh) | server | boots to `running`; Docker, the Kata runtime and its initrd, the pairing page, `ic os status` and a green `ic os health` under greenboot (2026-10-13). Not paired: that needs a real setup code. Kata's guest does not boot under nested virtualization |
| QEMU/KVM, 4 vCPU, 6 GiB, std VGA, nested under WSL2 | desktop | greetd logs in, sway starts, the Intentic app (1.334.0) fills the screen (2026-10-13) |
| QEMU/KVM, q35, OVMF with Secure Boot on, swtpm TPM2, blank 40 GiB disk (install-test.sh) | server, from the installer ISO | unattended install; first boot unlocks the LUKS2 root through the TPM with nobody typing, shows the recovery key, serves the pairing page; the disk ends with only the TPM and recovery-key slots (2026-10-13) |
| QEMU/KVM, 2 vCPU, 4 GiB, virtio, on z440 (Debian 13) in a privileged container (smoke.sh) | desktop, on its own minimal base | boots to `running`; Docker, the Kata runtime and its initrd, the pairing page, `ic os status`, a green `ic os health` under greenboot, and the `intentic` user in `docker` and lingering (2026-12-05). The screen was not looked at, and the installer ISO was not run on this base |

Physical machines are added here as they are tried. The kernel is Fedora 44's, so anything Fedora supports should
boot; the firmware is a selection ([base/rootfs.sh](base/rootfs.sh), and the desktop edition's GPU and sound firmware
in [Containerfile.desktop](Containerfile.desktop)), so hardware whose firmware is left out (an NVIDIA GPU, a less common
Wi-Fi chip) needs its package added there. Wi-Fi is joined from the desktop app's network card, or with `ic os network wifi connect` on the
console.

## Key files

- [base/rootfs.sh](base/rootfs.sh) — the base root filesystem: Fedora's minimal bootc manifest and every package Intentic OS adds, with why.
- [Containerfile](Containerfile) — the server edition: that base, `ic`, units, policy, sudo rules.
- [Containerfile.desktop](Containerfile.desktop) — the desktop edition on top of it.
- [rootfs/usr/lib/systemd/system/intentic-pair.service](rootfs/usr/lib/systemd/system/intentic-pair.service) — first-boot pairing.
- [rootfs/usr/libexec/intentic-os/tpm-enroll](rootfs/usr/libexec/intentic-os/tpm-enroll) — the disk bound to the TPM, the recovery key kept until acknowledged.
- [rootfs/usr/libexec/intentic-os/boot-password](rootfs/usr/libexec/intentic-os/boot-password) — the boot menu's password on an encrypted machine.
- [desktop/rootfs/usr/libexec/intentic-os/recovery-notice](desktop/rootfs/usr/libexec/intentic-os/recovery-notice) — the recovery key over the desktop until the owner has it.
- [signing/](signing) — the containers policy and registry config that make machines check update signatures, once `os.pub` is there.
- [intentic-input.service](rootfs/usr/lib/systemd/system/intentic-input.service), [run-intentic-input.mount](rootfs/usr/lib/systemd/system/run-intentic-input.mount) — the game controllers the owner hands a sandbox (`ic os devices serve`), on a tmpfs of their own that Docker waits for ([docker.service.d/50-intentic-input.conf](rootfs/usr/lib/systemd/system/docker.service.d/50-intentic-input.conf)).
- [rootfs/usr/lib/modprobe.d/50-intentic-kvm.conf](rootfs/usr/lib/modprobe.d/50-intentic-kvm.conf) — KVM's VMware backdoor, for a sandbox's VM with accelerated 3D, and what it costs every VM on the machine.
- [rootfs/usr/share/polkit-1/rules.d/50-intentic.rules](rootfs/usr/share/polkit-1/rules.d/50-intentic.rules) — what the `intentic` user may change without an administrator: Wi-Fi, removable drives.
- [build.sh](build.sh), [disk.sh](disk.sh), [smoke.sh](smoke.sh) — build an image, make a disk or installer, boot and check it.
- [view.sh](view.sh), [view-qmp.py](view-qmp.py) — an edition in a VM whose screen is the computer's screen in the editor, with screenshots, typing and clicks from a shell.
- [view-run.sh](view-run.sh) — that VM as the Run view's `os` target: up on Run, its serial console as the log, down on Stop.
- [install-test.sh](install-test.sh) — the installer end to end, with a software TPM and Secure Boot.
- [metal.sh](metal.sh), [metal-box.sh](metal-box.sh), [Containerfile.dev](Containerfile.dev), [checks.sh](checks.sh) — install, update and check a physical test machine, with the dev layer its images carry and the checks it shares with smoke.sh.
- [publish-download.sh](publish-download.sh) — a release's ISO and VM disk, up to the R2 bucket intentic.dev/os serves.
