# Intentic OS

An operating system for running sandboxes: one Linux kernel, one static program in Blood, and the container engine.

No boot menu, initial RAM disk, systemd or package manager: a signed kernel has the read-only root's hash in its command line.

An update goes into the spare of two slots and starts once. It becomes permanent only after the engine and sandboxes answer and the desktop shows a window.

## Rules

- Only [base/kernel](base/kernel) makes system calls.
- The build stops when the kernel did not take an option from [kernel/base.config](kernel/base.config).
- It also stops at a driver that Arch Linux's kernel has and ours does not, unless [kernel/left-out.txt](kernel/left-out.txt) says why ([kernel/compare.py](kernel/compare.py)). So every driver a new kernel brings is decided on.
- What is in a PC and has no driver that works is named before the installer erases anything, in **System settings ▸ System** and by `ic os status` ([base/undriven.blood](base/undriven.blood)). For a PC that runs another system, [kernel/covers.py](kernel/covers.py) says it from its list of devices.
- **Hardware check** in the same pane and `ic os check` show the drivers and let the owner try each test or skip it ([VM test](test/check_pc.py)). Only a separate confirmation after the full preview sends a [report](../../_shared/api-contract/src/ingress/pc-compat.ts). A PC whose name holds one of its own serial numbers, or whose maker is not known there, keeps its report to itself. `ic os check --json` never sends.
- A Thunderbolt device is let in by itself only where the processor keeps it out of memory that is not its own ([base/devices.blood](base/devices.blood)).
- An image built with `OS_HARNESS=1` has a root shell on a virtual port. Never publish one.
- `OS_TRACE=1` builds a kernel that can be traced ([kernel/trace.config](kernel/trace.config)), for PCs of our own. The published kernel leaves tracing out, for safety, and `publish-os.sh` takes no such image.
- The desktop's browser has an account of its own and runs in a container the base starts ([base/browser.blood](base/browser.blood)): no Docker, no sway, nothing of the home. What it keeps is in `/var/lib/os/browser`, which only it and root can read. A file or socket of the system it is to have is named there too. The `apart` test looks from inside, `vault` from outside.
- What the browser keeps, and the passwords, leave their folders only sealed with the PC's recovery key ([base/vault](base/vault)), and only the base's own screen asks for another PC's. A new kind of file in there goes along by itself; what belongs to one PC has to be added to `STAYS`. The `backup` test goes both ways.
- The owner's passwords have an account of their own too ([base/passwords.blood](base/passwords.blood), [keyring](../../_devices/keyring)). The base says with every request whether the app on the screen asks or any other program, and only the app gets a value. So nothing is asked again, unless the owner picks Secure. The `passwords` test signs in, restarts, and tries as another program.
- A stop may take minutes on a slow disk. PID 1 winds the hardware clock meanwhile, as long as something still gets written ([base/watchdog.blood](base/watchdog.blood)). The `slow_disk` test cuts a disk to 1.5 MB/s.
- Once a week the disk is told which of its blocks are free, a minute after a good start or, on a machine that is never off, with the daily look for updates ([base/disk/trim.blood](base/disk/trim.blood)).
- When its kernel crashes, the end of the log goes into the PC's firmware. The next start moves it to `/var/log/os/crashes`, since an update needs that little room ([base/crashes.blood](base/crashes.blood)). The last 20 are kept.
- Docker's start can be cut short by the power, and Docker would then refuse to start ever again. So the next start goes on from the networks as they were before that one ([base/engine/start.blood](base/engine/start.blood)).
- The owner's programs reach Docker through the base ([base/engine](base/engine)), which refuses what would make a container root on the PC. Whatever a newer Docker adds is refused until it is written there. The `closed` test tries both sides.
- A recovery key is 5 groups of 5 letters, each group with a check letter, behind argon2id ([base/disk/recovery_key.blood](base/disk/recovery_key.blood)). The code on its screen is a link that the phone app keeps the key from. The key is after the `#`, which no browser sends anywhere. It counts as kept only once one of its groups was typed back at its screen ([base/paper.blood](base/paper.blood)).
- The owner's programs draw with a graphics card, and only root's have its screen ([kernel/patches](kernel/patches)): whoever has it reads what is shown, the disk's recovery key too, and can keep it dark.
- A sandbox may mount (`SYS_ADMIN`), and so could write the kernel's settings if [base/kernel/guard.blood](base/kernel/guard.blood) did not refuse it. `BINFMT_MISC` and a lockdown below `confidentiality` would each be a way around it, so both stay off.
- What it says without the app is in [locales](locales), one file for each language of the web app (`_editor/ui/src/i18n/locales.ts`). Only the file of the language that is set is read, and English for what it lacks, so another language costs its 10 KB on the disk and nothing else. Never put a sentence for a person into a program. A letter the console's font lacks stops the build ([image/languages.py](image/languages.py)).
- There is one language, asked for by the installer and set again by whatever language is picked in the app (`ic os language set`). The boot partition has a copy, for a locked disk and the recovery menu ([base/language.blood](base/language.blood)). Command lines, logs and reasons from the kernel stay English.
- Names in `base/` are global: two functions with the same name in different files do not compile.
- It is proven on one real PC, the [ASUS ROG G731GV](test/measured.md), including its security chip, both graphics chips and Secure Boot. Since the public beta `os-2026.12.31.1319`, we do not know which other PCs have it.
- A PC with any version from `OLDEST_UPDATED_FROM` on ([base/release.blood](base/release.blood)) updates straight to this one. So what it left on the disk, and what its `ic` and its base can read of a release, stays understood, and going back to it works. Mark each line that is only for an older version, `compat(os<first version without it>): why`. **To clean up, raise that version**: the check `compat-tags` then lists every such line, and older PCs refuse the release.
- Losing a release key ends updates: machines take new keys only from a release signed with the old ones ([Releases](#releases)).
- SSH is off, and nothing of it runs, until the owner turns it on at the PC ([SSH](#ssh)).
- A stick's root has another partition id than the same root on a disk, and a kernel of its own that looks for it ([image/assemble.sh](image/assemble.sh)). With one id for both, a stick with the version a PC has would start the PC's copy.
- Bluetooth is proven with emulated devices ([test/bluetooth.py](test/bluetooth.py)), not with real ones. The base runs BlueZ and a message bus of its own only while the machine has an adapter and Bluetooth is on.
- Printing is proven with CUPS' own emulated printer and an old laser made of its USB messages ([test/printers.py](test/printers.py)), and each driver family by what it sends for a known model, not by paper. CUPS and `ipp-usb` are in an account of their own and run only while there is something to print ([base/printing.blood](base/printing.blood)). [nix/printing.nix](nix/printing.nix) mends CUPS' raster functions: without that some drivers send a page without a dot. After an update of CUPS or a driver, print on one of each family again.
- A printer's password is in CUPS' own list alone, which only its account reads, and never on a command line. CUPS keeps the list as it was before the last change too, so the base removes that copy ([base/printing.blood](base/printing.blood)).
- Scanning is proven with emulated scanners ([test/office.py](test/office.py)), not with real ones. No service scans: `ic` reads from the scanner itself, and for an old one on a cable through SANE's drivers ([nix/scanning.nix](nix/scanning.nix)), which run as the owner. The base opens only the scanners on that build's list to them. SANE's make-believe scanner is for the test and stays out of the image.
- Only the base writes the panel's brightness. Whatever turns it down for a while asks for that (`DimScreen`). A dark screen is switched off instead, and a sleep puts the brightness back.

## Secure Boot

PCs trust what Microsoft signed, and Microsoft signs no kernel of ours. So the firmware starts Debian's `shim` ([nix/default.nix](nix/default.nix)), and that starts our kernel once the PC's owner [confirmed our certificate](../../docs/guide/intentic-os.md#with-secure-boot-on), `keys/boot.x509.bin`.

- Every stick and every disk starts by `shim`, Secure Boot or not ([base/disk/slots.blood](base/disk/slots.blood)).
- Never sign with another key: every owner would have to be at the PC again. An update signed with one is refused while Secure Boot is on, because `shim` waits for a key press and the version before would not come back.
- `shim` starts what is called `grubx64.efi` beside it. Do not put `fbx64.efi` there, which writes entries of its own into the firmware's menu.
- A newer `shim` starts the update after the one that brings it, on trial like that. The version that works keeps the one it has.
- When [an advisory](https://github.com/rhboot/shim/security/advisories) says that a `shim` is revoked, a PC with the new list refuses it. The new one has to be in a release before that.
- The security chip counts `shim` and the kernel, not whether Secure Boot is on, so turning it on or off never locks the disk. Firmwares count the kernel in one of two ways, and no virtual machine shows the second: an update that is foretold wrong goes back by itself ([base/disk/tpm.blood](base/disk/tpm.blood), `Sums`).
- The test `signed` does what an owner does, on a firmware with Microsoft's keys.

## NVIDIA

Both editions have NVIDIA's own driver for the GTX 16, the RTX 20 and newer. The images grow by about 290 MB, and a machine without such a card loads none of it. [Cards before those](#nvidia-cards-before-the-gtx-16) get another.

- One version for everything: [nix/nvidia.nix](nix/nvidia.nix) names it, and the kernel modules and the libraries only work together.
- The libraries go into the image as NVIDIA made them, with their licence beside them. It forbids changing them, so no `patchelf` or `strip`.
- `CONFIG_CFI_AUTO_DEFAULT` stays off: the driver stops the machine with it ([kernel/build-nvidia.sh](kernel/build-nvidia.sh)).
- [base/graphics.blood](base/graphics.blood) makes the device files and the list that `docker run --gpus=all` reads, `/run/cdi/nvidia.json`.
- A laptop's second card switches itself off while nobody uses it. Whatever opens it wakes it, so the desktop's programs draw on the first. While it stays at work and the charger is in, the firmware's profile is `performance`, which gave a game 9 % more frames, unless somebody chose another ([base/power.blood](base/power.blood)).
- Containers get the drawing libraries for 32-bit programs too: many Windows games are 32-bit, and do not find the card without them.
- They get the driver's few Windows libraries as well (`nvidia/wine`): Proton gives them to a game, which offers no DLSS without them.

### NVIDIA cards before the GTX 16

GTX 745 to TITAN V (Maxwell, Pascal, Volta) need NVIDIA's 580 driver, which has security fixes [until June 2028](https://docs.nvidia.com/datacenter/tesla/drivers/supported-drivers-and-cuda-toolkit-versions.html). Nouveau shows a picture on them and [never leaves the clock they start with](https://nouveau.freedesktop.org/FeatureMatrix.html) from the GTX 950 on, without video decoding. Older ones than these stay with nouveau.

**No such card was ever here.** That the driver fits this kernel, loads, and gives way to nouveau is tested with [an emulated one](test/older_card.py), which draws nothing. Whether a real one shows a picture, and how fast, is not known.

- Only a PC with such a card fetches the driver: `nvidia-580.img` of its own release, about 400 MB, and 120 MB more on its disk for the modules ([base/older_card.blood](base/older_card.blood)). Until then, and on a stick, nouveau has the card.
- The verified root holds the part's root hash, so the system's signatures cover it, and the kernel checks each block it reads.
- **The PC links the modules itself.** Half of two of them is a file of NVIDIA's that may only be handed on as it is. Linker and input are the same as where they were signed, so the result is too, or its hash is wrong ([image/older-card.sh](image/older-card.sh)).
- The kernel takes modules from the root alone. `CONFIG_SECURITY_LOADPIN_VERITY` adds the one file system that the root names.
- An update brings its own part, and each of the two systems keeps one.
- The first start is a try. If the card does not start, nouveau takes it at once. If nobody could see anything, the next start has nouveau. Then only `ic os graphics nvidia` or System settings tries again.
- A laptop's second card keeps nouveau, because 580 cannot put one of these to sleep. Its owner can choose otherwise.
- Patches 01 and 04 of [kernel/nvidia](kernel/nvidia) are here too ([kernel/nvidia-580](kernel/nvidia-580)). The others change `nvidia-modeset`, whose source NVIDIA keeps for these cards.
- NVIDIA's half knows nothing of kCFI: what calls into it does not check ([kernel/build-nvidia-580.sh](kernel/build-nvidia-580.sh)).
- A new kernel needs NVIDIA's changes for it. They are on the branch [`580-linux-compat`](https://github.com/NVIDIA/open-gpu-kernel-modules/commits/580-linux-compat/) before they are in a release.

## Build and test

`build.sh <out>` needs only Nix. `OS_EDITION=desktop` adds the desktop, whose screen is the browser of the newest released desktop app, or in the one `OS_APP` names, with the Chromium that app was checked with. What keeps the passwords is that release's too, or `OS_KEYRING`. The system tests are whole machines in QEMU:

```sh
OS_WORK=~/os-work OS_ONLY=inputs ./build.sh out
. ~/os-work/inputs && test/make-images.sh images
test/system.py work images            # every test, or name some: stick keys update dead
```

`oldest` updates a PC from `OLDEST_UPDATED_FROM` to this version and goes back. Its image has that version's base and `ic`, built from its tag, on today's kernel: `test/oldest.sh ~/oldest`, then `OLDEST=~/oldest test/make-images.sh images oldest`.

`blood test` in `base/` runs the unit tests.

### Testing the arm64 server build

`OS_ARCH=arm64` selects the server kernel and programs. Keep a separate `OS_WORK` for it. The build host can be x86-64 or arm64.
The test machine has UEFI, ACPI, a TPM, a USB stick and NVMe. On x86-64, QEMU emulates its CPUs. With no KVM in the guest,
`sandbox` starts the trusted container alone. [The manual CI job](../../.github/workflows/os-arm64.yml) uses test keys only.

```sh
# From _hosts/os
bash ../../_tools/scripts/build/build-ic.sh linux-arm64
export IC="$PWD/../ic/dist-bin/ic-linux-arm64" OS_WORK="$HOME/os-arm64" OS_ARCH=arm64
OS_NO_FIRMWARE=1 OS_ONLY=inputs ./build.sh out
. "$OS_WORK/inputs"
test/make-images.sh "$OS_WORK/images"
python3 test/system.py "$OS_WORK/vm" "$OS_WORK/images" stick disk keys update bad dead closed programs sandbox
```

[arm64.config](kernel/arm64.config) starts from kernel defaults and hardening. The comparison with Arch Linux ARM
applies [left-out.txt](kernel/left-out.txt) and [arm64-left-out.txt](kernel/arm64-left-out.txt). The signed EFI kernel
contains the command line and ignores a replacement from the boot loader. ARM uses `BOOTAA64.EFI` and `grubaa64.efi`.
Its test images contain neither NVIDIA driver. Board-specific firmware and device trees, and a desktop, are outside this build.

## Releases

[os-release.yml](../../.github/workflows/os-release.yml), started by hand, builds the desktop edition from `main` with the newest released app, runs the system tests except `sandbox`, `organisation`, `windows`, `rest` and `battery`, which fetch a sandbox image and are run by hand before it, signs the result, publishes it on a channel, `beta` or `stable`, and has the site built again, whose page offers it. [publish-os.sh](../../_tools/scripts/release/publish-os.sh) says where each file goes.

- The x86-64 address stays `intentic.dev/os/system`. The arm64 server build uses a separate path, `intentic.dev/os/system/arm64`. Both `ic` and the base check the processor in the release note. The base also checks the EFI machine type. The site [sends it on](../../_site/site/src/lib/worker/os-releases.ts) to GitHub's releases, so it has to be deployed first.
- Every release is signed twice, with RSA and with `hsig-root/1` ([pq-suite](../../_shared/pq-suite)), over `release.json`, and a machine asks for both. The public halves are in [keys](keys); the private ones are `OS_RELEASE_SIGNING_KEY` and `OS_RELEASE_PQ_SIGNING_SEED`.
- Before that the kernels are signed for [Secure Boot](#secure-boot), with `OS_BOOT_SIGNING_KEY` ([image/sign.sh](image/sign.sh)).
- Nothing in it may take a licence for each copy, as H.264, H.265 and AAC do: [free-codecs.sh](nix/free-codecs.sh) stops the release that has one. So the app it takes must name an engine built without them. Each PC fetches Cisco's decoder of H.264 itself.
- Never sign an image with a root shell (`OS_HARNESS=1`) with them: every PC would take it.

## On a real PC

[metal/metal.py](metal/metal.py) installs an image on a test PC over the network, checks it, and tries updates, as often as you like. The PC keeps a USB stick with a small NixOS rescue that the firmware always starts first. The rescue starts Intentic OS once, so a crash, hang or power cut ends in the rescue again. `--help` has the first-time steps.

The `os` job of the [Run targets](../../.intentic/run.json) updates jurek, the test laptop, from the checkout, its app included ([metal/run.py](metal/run.py)): Run in Apps, or `devices run os`. It never erases, and starts on no other computer.

Erasing is for a terminal: `run.py jurek --erase <serial>` reinstalls the PC, and wants the serial number of the disk that goes.

`metal.py` refuses a PC that was not set up for it, and one that answers without the disk its `pc.json` names, as when the stick was moved to another PC.

An update sends only the blocks the PC does not have, about a tenth of an image. Where the PC's network is closed to the sandbox, as by a VPN on the computer the sandbox runs on, it goes through the connection the PC keeps to the sandbox itself, once `card` in its `pc.json` names it.

`test/rehearse.py` runs all of it against a virtual PC; run it before changing anything in `metal/`.

## When it breaks

[The guide](../../docs/guide/intentic-os-recovery.md) says what somebody can do. What keeps it working:

- Only an install erases the data partition. A repair from the stick writes one slot and the boot files.
- `/EFI/BOOT` and `/EFI/intentic/recovery` always have the last system that proved itself.
- Anybody at the keyboard reaches the recovery menu, past the lock. So it shows nothing from the disk, takes no lock away and opens no shell.
- Whatever in the data can stop both slots needs an entry there ([base/recovery.blood](base/recovery.blood)): a published image has no other way in.

## A stick that says where the PC belongs

A key file beside `EFI` on the install stick connects the PC by itself after every install. A stick may carry several:

| Saved in the editor | File | The PC |
| --- | --- | --- |
| A Linux computer's card, **Intentic OS install stick** | `intentic-enroll.json` | becomes a computer of that sandbox |
| An organisation's page, **Intentic OS install sticks** | `intentic-organisation.json` | runs a sandbox of its own in that organisation |
| By hand, for choices without a key | `intentic-install.json` | does what the choices say |

Any of them may hold `"wifi": {"ssid", "password"}`, `"unattended": true`, `"ownSandbox": false`, `"screenLock": false` for a screen that asks nobody for a PIN, `"language": "pl"`, which the installer then does not ask for, `"sshKey": "ssh-ed25519 ..."` for a PC that is [signed in to](#ssh) from elsewhere, and `"telemetry": "send"` or `"off"` (below).

- `image/stick.sh <stick or disk.img> <file>...` puts them there. Windows does not show that partition.
- A PC is known by its serial numbers and network chips (`os computer`), so installing it again gives it the same card or sandbox.
- **Install without asking** erases the PC's disk 15 seconds after the start. It takes exactly one internal disk, without this system on it. Otherwise the installer asks as usual.
- Left in, such a stick starts the system it installed: many firmwares start a stick before the disk, and a PC nobody sits at would wait in the installer for good. Enter, within 15 seconds, opens the installer instead. Any other stick asks.
- The recovery key then stays on the PC: `os recovery-key`.
- Whoever holds the stick can read its key and Wi-Fi password. Revoke the key when a stick is lost.

[base/stick.blood](base/stick.blood) reads the files and [enroll](image/root/usr/lib/os/enroll) does what they say. `metal.py enroll <file>` keeps a sandbox's file for a test PC.

## SSH

For a PC that is used from elsewhere: [the guide](../../docs/guide/intentic-os-ssh.md). [base/ssh](base/ssh) takes the connections and has OpenSSH serve each. OpenSSH rather than dropbear: it costs the image 8 MB and not one, but what reads the network before a sign-in is a process of its own there, without rights and in an empty folder.

- **An agent is a program of the owner's**, so no file of the owner's and no word of `ic` lets anybody in. What does is asked on the system's own screen, which no program reads or types into, or stands on the install stick.
- The base listens to `/usr/bin/ic` alone. The `ic` a connect script puts into the owner's home is refused, since any program of the owner's can write there.
- The keys are in `/var/lib/os/ssh`. `~/.ssh/authorized_keys` counts for nothing.
- Whoever signs in is the owner, without new rights, and finds `/var/lib/os` empty. Nothing is forwarded.
- Each connection is a group of processes that ends as a whole.
- The firewall lets through what the base itself listens with, not a port: a container on the PC's network could take the port.
- The server edition has no session to turn it on in. It knows only the stick's key.
- The tests `ssh`, `ssh_screen` and `ssh_stick` try all of it.

## The PC's own sandbox

An installed desktop comes with one sandbox, for the first person who signs in. Its image is fetched from the first moment there is a network; the sandbox is made at the sign-in. `ownSandbox: false`, on the stick or in `os.json`, leaves both out, and an organisation's stick says so by itself. `/var/lib/intentic-os/own-sandbox.json` remembers whose it is, so a second person gets none and a removed one stays away. It starts hands-off, for a person who may never have used git.

[ic's own_sandbox](../ic/src/os/own_sandbox.blood) keeps that file, and the app's [own_sandbox.rs](../../_editor/desktop-app/src-tauri/src/own_sandbox.rs) makes the sandbox.

It has the PC's `~/Downloads` as its own ([policy/downloads.blood](../ic/src/os/policy/downloads.blood)), and only while it has no other member ([pc-downloads.ts](../../_sandbox/sandbox/src/app-state/homes/pc-downloads.ts)).

## What uses the machine

The base counts what each part of the system takes: processor, memory, disk, network, graphics and energy, every 10 seconds, and its programs every minute. It keeps 48 hours in full and 14 days by the minute, in 256 MB at most. `ic os telemetry show`, **Usage** in System settings and a sandbox's `os_usage` tool all read that.

- A part is a control group: a service of the base, or one of the groups of `session` and `programs`. What is in none of them belongs to the kernel by the name of its thread. The rest is `unexplained`, which the `usage` test keeps under 5 %.
- Memory that drivers take in whole pages is `kernel/drivers`. Linux counts it for graphics, and for NVIDIA's driver by [a patch of ours](kernel/nvidia/01-count-its-pages.patch). A kernel built with `OS_TRACE=1` says it for every driver, and a capture there says which code took it.
- `telemetry` in `os.json` says where the figures go: `local` keeps them on the PC, `send` lets the agent hand them to its sandboxes, `off` deletes them and stops counting. `metal.py` sets `send`.
- When memory runs out, a part takes far more than in its own week, or the processor holds itself back, the base takes a closer look for 10 seconds, at most six times a day: `ic os telemetry capture`.
- Never written down: titles and addresses of tabs, command lines, names of files, networks and sandboxes. A program goes by its name only if it is the image's.
- The telemetry never opens an NVIDIA card that is asleep, and is a part itself.
- [test/limits.json](test/limits.json) has what each part takes of a machine nobody uses. The `limits` test stops a release that takes 1.6 times as much. Where more is meant, record it anew: `LIMITS=write` and then `LIMITS=more` for a second run, since no two are the same.
- [test/measured.md](test/measured.md) is how the figures on intentic.dev/os were taken.

It starts in [base/telemetry/service.blood](base/telemetry/service.blood).

## Dark, and asleep

A dark or locked screen stops nothing. Asleep, the hardware stops, and every sandbox with it.

- [ic's rest](../ic/src/os/rest.blood) decides: when the screen goes dark, when the machine sleeps, and when its clock wakes it for what a sandbox has planned. `ic os power` has its verbs.
- A sandbox nobody uses is put to sleep on its own, by the agent. An app of it open on this screen counts as use (`on-screen-apps.ts` in the daemon).
- [base/power.blood](base/power.blood) does what only root may: the sleep itself, thrift on battery, and stopping in order at 3 %.
- [nix/sway-unseen.patch](nix/sway-unseen.patch) keeps windows drawing that a lock or a dark screen hides, and lets no program type at the lock screen. When sway is updated, `test/system.py work images windows rest` says whether it still does.

## Screens on HDMI

- 4K at 60 Hz needs a cable and a port for 18 Gbit/s. With a slower one the screen stays black while the driver and sway both report a good link. [ic's link task](../ic/src/os/display/link.blood) asks the screen itself, over the wires its EDID comes on. When no picture gets through, it has the colours of four pixels sent as one, which takes half the signal, and only then a slower mode. The mode the owner chose stays in the settings.
- Over other plugs, and through many adapters and docks, no screen can be asked. So the app asks the person, once for each new screen, on one that is known to have a picture ([new_screen.rs](../../_editor/desktop-app/src-tauri/src/shell/new_screen.rs)). A no makes the picture simpler. Only where no other screen is on does that go on by itself, every 30 seconds, and after the simplest it is back as it was. `ic os display seen <screen>` is the yes.
- Those steps were walked through for 143,277 real screens ([linuxhw/EDID](https://github.com/linuxhw/EDID)) behind links that carry 165 to 590 MHz. Of the screens that could show something over such a link, 999 in 1000 did.
- Only NVIDIA's driver can be told to halve the colours, with [our patch](kernel/nvidia/03-halve-the-colours-for-a-slow-cable.patch). On other cards the slower mode comes at once. GTX 16 and RTX 20 cards have to draw such a picture once more at each refresh: [this patch](kernel/nvidia/05-say-when-a-drawn-picture-is-done.patch) makes that work under Wayland, and leaves out the refreshes at which nothing changed.
- NVIDIA's driver leaves open whether a TV may cut the edges off, and many then do. [Our patch](kernel/nvidia/02-cut-nothing-off-on-a-tv.patch) says no, as Linux says for every other card.
- NVIDIA's I²C adapters answer single-byte reads only. A write and a read in one transfer give the same wrong byte each time.

## Screens on DisplayLink docks

Most docks with a plain USB plug are no graphics card: the computer packs every picture and sends it over USB, in a way only Synaptics knows. Nobody here has had one. The whole way was walked with a dock made of USB messages and a stand-in for Synaptics' program ([test/dock.c](test/dock.c), `test/system.py work images docks`), never with the real program.

- Three parts: `evdi`, an open driver that shows the kernel a screen with nothing behind it ([kernel/build-evdi.sh](kernel/build-evdi.sh)), the libraries to it ([nix/displaylink.nix](nix/displaylink.nix)), and Synaptics' program, which takes the pictures there.
- **Only Synaptics may hand the program on**, and only to owners of such a dock. So no image has it. The owner accepts the agreement once, the PC fetches the package from Synaptics, and the base takes it only with the hash the image knows. Do not download it to look at without a dock: that is agreeing too.
- Nobody can read what it does, and it listens to whatever is plugged in. So it runs while such a dock is there and in rooms of its own: an account with the files of these docks and screens and no others, no network, no power over the system ([base/displaylink.blood](base/displaylink.blood)).
- The screen has no graphics card of its own, which wlroots took for one that cannot be used. [nix/wlroots-only-shows.patch](nix/wlroots-only-shows.patch) has the PC's card draw and copies the picture over. The copy waits for the card, on a screen that gets its pictures over USB anyway.
- An open driver that talks to the docks itself was [withdrawn over Synaptics' patents](https://www.phoronix.com/news/Experimental-Vino-DRM-Driver). Look again before putting more work into this.
- **Updating:** version, address, size and hash are in `nix/displaylink.nix`, from the package source Synaptics has for Ubuntu. Read its agreement first. If the text changed, change `licence`, and everybody is asked again. `evdi` comes with nixpkgs, and that source also says from which version on the program takes it.

## The pointer

- It goes from screen to screen where they touch. A new one stands to the right of the others, and System settings ▸ Displays, or `ic os display arrange`, moves it ([places.blood](../ic/src/os/display/places.blood)).
- A picture drawn late in a refresh has a newer pointer in it, but one that is late misses the refresh. [nix/sway-pace.patch](nix/sway-pace.patch) adds `max_render_time auto`, which takes the latest start that the screen's own pictures are quick enough for: 8, 12, 16 or 24 ms before the refresh. `swaymsg -t get_outputs` shows which holds right now, 0 for none. Above 111 Hz it is always off.
- A laptop's HDMI port is often on the other graphics card than the one that draws. NVIDIA's shows a pointer of its own only from plain memory, which wlroots does not try, so each move of the hand copied a whole 4K picture. [nix/wlroots-second-card.patch](nix/wlroots-second-card.patch) tries it, and copies only what changed ([measured](test/measured.md#a-tv)).
- Nothing in sway may wait for a graphics card: a picture's fence says when it is done. NVIDIA's driver waited all the same each time sway left its context, which halved a 4K TV's pictures. [nix/wlroots-leave.patch](nix/wlroots-leave.patch) asks it not to.
- An agent's pointer is `ic os hands` ([point.blood](../ic/src/os/hands/point.blood)). [nix/sway-hands.patch](nix/sway-hands.patch) gives it fingers and a touchpad's pinch, tells it when the person holds a mouse button, so that its click waits, and whether what it drags would be taken. When sway is updated, `pnpm perf:pointer` in a headless one says whether all of it still works.

## Sound

- What is played reaches the output unchanged until the owner turns something on in **System settings ▸ Sound**. The filters run inside the output's own node, put there by [our WirePlumber script](image/desktop/usr/lib/os/sound/wireplumber/scripts/intentic-sound.lua). So there is no second output to choose, and the volume works on what comes out of them. A fault in the script costs the effects, not the sound.
- [sound/finish.c](sound/finish.c) is the filter for **Fuller speakers** and **Even loudness**, with a limiter behind both. It may not allocate, wait or make a system call while it runs.
- **Surround sound** gives headphones eight channels and plays each from its own place in a small room. [sound/room.py](sound/room.py) makes that room from measurements of an artificial head (SADIE II, University of York, Apache 2.0). A new set of measurements needs a licence that lets us ship it. Over HDMI, a TV that says it takes six channels or more is sent them.
- A sandbox has a stereo pipe to the speakers, and with surround on a second one of eight channels ([ic's os/screen/sound.blood](../ic/src/os/screen/sound.blood)). A game asks how many speakers there are as it starts, so start it again after a change.
- No Dolby or DTS: both need a licence, and what they carry reaches a TV as plain channels.
- The session's programs may ask to go before others ([base/session.blood](base/session.blood)). Without that the sound server and sway were refused it, and a busy processor made both stutter.
- What we checked by measurement is in [measured](test/measured.md#sound).

## Microphone and camera

An app in a sandbox with a window on the screen uses the PC's microphone and camera as an app of the PC would: it finds one of each and nothing is set up. The first time it wants one, the shell asks on a card, and the answer holds for that sandbox until it is changed in **System settings ▸ Sandbox windows** or with `ic os devices allow|deny <sandbox> --microphone --camera`. While one is used the bar says which sandbox it is. A press there ends it, and the next use asks again.

- No sandbox gets a device of the PC's or a way to its sound server. One program of the session, [capture](capture/capture.c), opens the PC's own through PipeWire, and only while an app records and may. It hands samples into a pipe of the sandbox's and pictures into a camera made for that sandbox. Which sandbox may is [ic's recording.blood](../ic/src/os/recording.blood) to say.
- Until somebody answers, and after a no, the app gets silence and a dark picture, not an error. So no app has to be started again after a yes, a sleep, or a change of microphone or camera.
- The camera is a device of the kernel's module `v4l2loopback` ([kernel/build-camera.sh](kernel/build-camera.sh)), since apps for X11, Wine and Electron look for nothing else. Our own two patches are in [kernel/camera](kernel/camera); both have to apply to a newer version of it.
- A sandbox may mount (`SYS_ADMIN`), and with the kernel's own device folder it has the file of every camera and sound card. [A guard](base/kernel/guard.blood) on the group of all containers refuses to open them, and what is plugged in at USB. Once `ic` has made a sandbox its camera, it puts its own in that place, which lets each open its own and no other.
- Every picture goes in at 1280×720. A camera that is read through PipeWire alone, as [a laptop's own](#a-laptops-own-camera), needs nothing more here.
- In the sandbox its sound server has the microphone as `intentic_microphone`, the default source. The commands of agents record silence unless they name it, so that none of them asks the owner by accident.
- A sandbox in a microVM gets neither: a pipe does not reach into another kernel. Its row in the settings says so.
- While the screen is locked nobody is asked and nothing begins. What already ran goes on, as a call should.

The `call` test does all of it with a made-up microphone and camera ([test/call.c](test/call.c)), and tries from inside a sandbox to get past it. What it takes is in [measured](test/measured.md#microphone-and-camera).

## A laptop's own camera

Many laptops since 2021 have a camera that is not on USB but a bare sensor, on a receiver in the processor: Intel's IPU6 and IPU7, and IPU3 in tablets before. The kernel gives what the sensor has, raw, and [libcamera](nix/libcamera.nix) makes a picture of it that programs can use. **No such laptop was at hand**: all of this is proven with the kernel's made-up sensors alone.

- libcamera runs in the session's sound server, which is where the apps of a sandbox get their camera from already. The browser opens a file in `/dev` as for a webcam, so the base makes a camera for each sensor ([base/built_in_camera.blood](base/built_in_camera.blood)) and [capture](capture/capture.c) puts the picture in while somebody looks. About a second after the last look the sensor is off, and its light with it.
- The raw files are for the owner's programs and not for the browser. They are numbered from 64 and the made ones from 32 ([kernel/patches](kernel/patches)), since apps for Windows look no further than `/dev/video9`.
- Without such a camera nothing of it loads, libcamera in the sound server included. `/run/os/cameras` says so, which the base writes before the session starts.
- A sensor needs a driver and a line in the kernel's `ipu-bridge.c`. With a line and no driver it also keeps away the laptop's other camera, for good. Linux 7.3 came with eight such lines, which our patch takes out, and [kernel/compare.py](kernel/compare.py) stops the build at the next.
- A camera that has its receiver and gives no picture is named like any device without a driver ([base/undriven.blood](base/undriven.blood)), once libcamera had 40 seconds.
- On AMD's processors the graphics card's firmware makes the picture (ISP4). That camera is a webcam to everybody, and none of this is for it.
- Intel's own image processing (`ipu6-camera-bins`, `ipu7-camera-bins`) is left out, and with it what it knows of each sensor's colours and light. It is a closed binary that wants a driver from outside the kernel, and its licence gives no patents for using it together with anything. libcamera has one setting for every sensor, so the picture is plainer than on Windows.
- These sensors have no driver in this kernel: OV01A1S, OV05C10 on Intel, OV08A10, HM11B1, HM2170, HM2172, and the infrared HM1092. What Intel and others have for them outside it is not taken.

The `built_in_camera` test goes from three made-up sensors into a page and into an app of a sandbox. Their driver is in the tests' images alone. A virtual machine has no graphics chip, so there the processor makes the picture, and how it goes on a real one is not tested. Which real laptops have what is [counted](test/measured.md#laptops-with-a-camera-of-their-own).

## Games

All options in **System settings ▸ Games** and the gaming options in **Displays** start off. The desktop uses the sandbox window to decide when to apply them. Any app in a trusted sandbox can go full screen. A window filling a browser tab still counts as windowed.

```sh
ic os games status
ic os games set --first fullscreen
ic os games set --screen DP-1 --adaptive-sync on --tearing off
ic os games set --first off
ic os games set --screen DP-1 --adaptive-sync off
```

Each command changes only the named settings. Use a connector from `status`. Each switch takes `on` or `off`.

- **Priority** (`--first fullscreen`) has every other sandbox give up a processor as soon as the game wants it (`cpu.idle`), raises the game's disk weight and protects its memory under contention. `--first front` also covers the focused sandbox when none is full screen. Other sandboxes may slow down. Work in the same sandbox still competes with the game. [The service](../ic/src/os/games/front.blood) restores previous values on exit. Graphics memory protection needs a driver that supports `dmem.low`. NVIDIA's proprietary driver ignores that protection.
- **Full power** (`--full-power`) asks the firmware for its performance profile as soon as a window fills the screen. A laptop whose second graphics card stays busy gets that profile without the switch ([base/power.blood](base/power.blood)). **NVIDIA Dynamic Boost** (`--nvidia-boost`) starts [NVIDIA's power service](base/boost.blood) on laptops whose driver says `Notebook Dynamic Boost: Supported` in `/proc/driver/nvidia/gpus/*/power`. Elsewhere the switch is not offered. Both require a full-screen window and external power. Firmware support varies. The service loads the `msr` module for reading processor registers. Kernel lockdown still prevents writes.
- **Variable refresh** (`--adaptive-sync`) and **tearing** (`--tearing`) apply to the selected screen in full screen. Variable refresh can cause flicker. Tearing trades image continuity for lower latency. The display's own chip has to allow it. On a laptop with an NVIDIA card and an Intel processor older than the 11th generation it does not, and sway then waits for the screen as before: the kernel says `modifier 0x0 does not support async flip` with `drm.debug=0x4`.
- **Suspend the split-lock penalty** (`--relax-split-locks`) can help some older Windows games. It changes a system-wide kernel setting during full screen and may slow other work.
- **Close games that hang the GPU** (`--stop-hung`) can lose unsaved progress. The driver must identify a process in the full-screen sandbox before the service will end it.
- **HDMI audio** (`--hdmi-awake`) keeps the output awake between sounds. **Bluetooth LE** (`--fast-bluetooth`) requests 8.75–11.25 ms connection intervals. Both can increase power use. `--disable-ertm` disables Bluetooth enhanced retransmission for controllers that disconnect. These settings affect the whole session, including other devices. Restart after turning them on or off.

The owner can grant a sandbox access to gamepads and joysticks with `ic os devices allow box --controllers`. Replace `box` with the sandbox name and recreate the sandbox once. [The controller service](../ic/src/os/devices/mirror.blood) tracks hotplug and removes the nodes on `ic os devices deny box --controllers`. A filter on the parent cgroup restricts input devices to the granted controllers. Privileged containers can access those controllers while a grant is active. MicroVMs cannot. The grant does not include `/dev/uinput` for virtual controllers. Sandboxes with screen access already get `/dev/ntsync` for Wine.

A full-screen game could freeze for good while every core is busy. It had two causes:

- The kernel refused the game's last few pictures (`Atomic commit failed: Device or resource busy` in `/var/log/os/session.log`), and sway neither gave them back to the game nor drew again. [nix/wlroots-busy.patch](nix/wlroots-busy.patch) takes away why it refused them and gives back one refused all the same. [nix/sway-again.patch](nix/sway-again.patch) draws again. When sway or wlroots is updated, play a game beside twelve busy processes and look for that line: there should be none.
- An NVIDIA card sleeps while nothing uses it. With no TV on its port it sometimes woke without ever sending an interrupt, and its driver looks for itself only every 5 seconds. [Our patch](kernel/nvidia/04-look-again-for-a-finished-picture.patch) has it look every 4 ms while a picture is pending. The likely reason: a message it sent before the driver was ready for interrupts was never answered, and it sends no other before. [A second patch](kernel/nvidia/06-hear-the-card-after-it-slept.patch) answers it, and has not been tried on a PC yet. When NVIDIA's driver is updated, start a game twenty times with no TV plugged in, beside twelve busy processes: the card was silent in [8 of 43 starts](test/measured.md), and both of those without the patch froze.

The `controllers` VM test uses a virtual gamepad. No physical controller has been tried, nor VRR and Dynamic Boost: the test laptop's screen and card do not offer them.

## Key files

- [base/init/init.blood](base/init/init.blood): PID 1, in order.
- [base/init/services.blood](base/init/services.blood): the services and what each waits for.
- [base/install.blood](base/install.blood) and [base/repair.blood](base/repair.blood): installing, and putting the system back.
- [base/recovery.blood](base/recovery.blood) and [base/verdict.blood](base/verdict.blood): the recovery menu, and when a start counts as good.
- [base/bluetooth.blood](base/bluetooth.blood) and [base/backlight.blood](base/backlight.blood): Bluetooth and brightness.
- [base/ssh/settings.blood](base/ssh/settings.blood) and [base/ssh/listen.blood](base/ssh/listen.blood): who may sign in, and what becomes of whoever comes.
- [base/printing.blood](base/printing.blood) and [ic's printers](../ic/src/os/printers.blood): what starts printing, and what finds printers and prints. [ic's scanners](../ic/src/os/scanners.blood) scan.
- [base/displaylink.blood](base/displaylink.blood) and [ic's docks](../ic/src/os/displaylink.blood): screens on DisplayLink docks.
- [base/control/wire.blood](base/control/wire.blood): every request a machine accepts.
- [base/engine/asks.blood](base/engine/asks.blood): what a program may ask of Docker.
- [capture/capture.c](capture/capture.c): what a sandbox hears and sees of the PC.
- [test/system.py](test/system.py): what is known to work.
- [metal/rescue-start.sh](metal/rescue-start.sh): how a test PC always comes back.
