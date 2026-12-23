# Hosts

What runs on the machine under a sandbox rather than inside it: the host CLI that starts, updates and repairs sandbox containers, and the operating system a machine can boot straight into.

| Package | Role |
| --- | --- |
| [ic](ic) | Rust host CLI: run, update and repair sandboxes and runners; built for each host platform, never baked into the sandbox image |
| [os-image](os-image) | The bootc images (`ghcr.io/intentic/os`, `ghcr.io/intentic/os-desktop`, `ghcr.io/intentic/os-desktop-nvidia`), their files, build and boot test |
| [os](os) | The operating system that is to replace those images: one Linux kernel, one program of ours in Blood, and Docker, with no Fedora under it. Not published yet; everything below is about the images people have |

## Intentic OS

An immutable Linux that boots straight into Intentic: Docker, `ic`, the machine agent and a first sandbox that manages the box, with nothing else to install or keep up to date by hand.

```mermaid
flowchart TB
    subgraph os["Intentic OS image (bootc: A/B deployments, rollback)"]
        systemd["systemd · greenboot<br/>health checks"]
        dockerd["dockerd<br/>runc · kata"]
        ic(["ic<br/>the host authority"])
        agent["intentic-machine<br/>user service, scopes + audit"]
        pair["intentic-pair<br/>first boot: setup code"]
        shell["desktop edition:<br/>sway kiosk + Intentic app"]
    end
    pair -->|"ic sandbox connect"| ic
    steward["Steward sandbox<br/>(the first one)"] -->|"device tools"| agent
    agent -->|"ic os · ic sandbox"| ic
    ic --> dockerd
    dockerd --> sandboxes["Sandboxes<br/>runc, or a microVM"]
    ic -->|"sudo bootc"| systemd
    shell -->|"loopback"| steward
```

On a Windows PC a sandbox sits on Windows, WSL's VM and Intentic's engine distro. On Intentic OS the same parts
run on the metal: dockerd is a plain systemd unit, `ic` is in `/usr/bin`, and the machine agent runs as a user
service of the `intentic` user, started at boot (linger), not at a login. The agent in the first sandbox manages the
box through the machine agent's device tools, which are thin callers of `ic`. It never gets the Docker socket. The
deterministic layer (systemd restarts, `ic sandbox watch`, greenboot's rollback) keeps the box converging when the
agent gets something wrong.


### Editions and channels

- **server** (`ghcr.io/intentic/os`) pairs on the local console by default. After pairing, manage the server
  from app.intentic.dev or the phone apps.
- **desktop** (`ghcr.io/intentic/os-desktop`): the server image plus a sway kiosk session that opens the Intentic
  desktop app tiled below a system bar, sandbox Spaces, notifications and an optional screen PIN.
  Super+B and external web links open Chromium under a dedicated account.
- **desktop for NVIDIA** (`ghcr.io/intentic/os-desktop-nvidia`): the desktop image plus NVIDIA's open kernel modules,
  signed with Intentic's machine owner key, which each machine enrolls once at a restart; until then, and on a card the
  modules do not drive, the card runs on nouveau. Built only once the key is committed
  ([os-image README](os-image/README.md#nvidia-and-the-machine-owner-key)).
- A channel is the image tag: `stable` or `beta`. `ic os channel beta` switches, keeping the edition.

### The host interface

Everything that changes the OS goes through `ic os`, and everything that calls it (the machine agent's tools, the
desktop app, greenboot, the systemd units) reads its JSON rather than bootc's. `ic os` refuses with exit code 3 on a
machine that is not Intentic OS (no `/usr/lib/intentic-os/release.json`).

| Verb | What it does | Needs root |
| --- | --- | --- |
| `ic os bar` | Desktop system bar: an i3bar JSON stream with navigation-only click actions | no |
| `ic os watch --json` | The system bar's state as it changes: one line `{"network", "sound", "power", "updateStaged", "lock"}` (each part what its own `status --json` prints, null when unread), then a whole line again per change, on NetworkManager's, the sound server's and the kernel's events, never on a clock but for a battery's level (every 30 s) | no |
| `ic os lock status --json` | Desktop screen lock: `{ "enabled": bool, "idleMinutes": number }` | no |
| `ic os lock set-pin` | Set or change the screen PIN (4–12 digits on stdin, kept as a salted hash); turns the lock on | no |
| `ic os lock off` | Turn the lock off, forget the PIN, and open a lock screen that is up | no |
| `ic os lock check` | Exit 0 when stdin is the screen PIN: what `/etc/pam.d/swaylock` asks, with a lockout after five misses | no |
| `ic os lock idle <minutes>` | Set the idle delay, 1–240 minutes; does not enable a lock without a PIN | no |
| `ic os status --json` | One line of JSON, the shape below | no (bootc status through `sudo -n`) |
| `ic os update --check --json` | Asks the registry whether a newer image is out: `{"available", "version", "digest", "failed"}`; an image that failed here is not available, and `failed` names it | sudo |
| `ic os update` | Downloads and stages the newer image for the next boot; nothing restarts. Never an image that failed its boots here | sudo |
| `ic os update --apply` | Stages it, then reboots into it (see Reboots); no reboot when nothing new was staged | sudo |
| `ic os update --scheduled` | What the daily timer runs: `ic os update`, or nothing when the policy says `updates: off` | root |
| `ic os rollback [--apply]` | Queues the previous deployment for the next boot; `--apply` reboots into it | sudo |
| `ic os channel <stable\|beta>` | Stages the same edition from another channel (`bootc switch`) | sudo |
| `ic os reboot` | Reboots, the orderly way (see Reboots) | sudo |
| `ic os shutdown` | Turns the machine off the same orderly way; only its power button starts it again. Refused from a command an agent started | sudo |
| `ic os recovery show [--json]` | The disk's recovery key while the machine still keeps it, and the boot menu's password (see Disk encryption and recovery) | root |
| `ic os recovery acknowledge` | The owner has the key: the machine deletes its copy and stops showing it | root |
| `ic os trust <slug> [--off]` | Runs this sandbox on the machine's own kernel from when it is made again, whatever the isolation policy says of the rest: it then shares the graphics card and memory at full speed, and could reach the whole machine. Refused from a command an agent started | no |
| `ic os nvidia [--json]` | The NVIDIA image's driver: `{"image", "version", "cards": [{"address", "driver"}], "key", "secureBoot", "password"}`, the password only while the machine owner key waits for a person at the next restart | no |
| `ic os record` | Writes which sandboxes run now to `/var/lib/intentic-os/expected-running.json` | docker |
| `ic os health [--wait <s>]` | The boot's health verdict; exit 0 when healthy (greenboot calls it). Also keeps the newest kernel crash record for `status` (see Kernel crashes) | docker; root to read crash records |
| `ic os pair` | Takes a setup code on the server console, then runs `ic sandbox connect` | docker |
| `ic os screen serve` | Desktop sway session: serves restricted, labelled Wayland sockets for the running sandboxes the owner has not denied, and holds their windows to the rules | intentic + docker |
| `ic os screen status --json` | `{"available":bool,"reason":string\|null,"sandboxes":[{"slug","allowed":bool,"trusted":bool,"controllers":bool,"kvm":bool,"socket":bool,"gpuMemory":[{"region","max","used"}]\|null}],"gpuMemory":{"available","reason","regions":[{"region","capacity","reserve","used"}]}}` (bytes; see Sandbox windows); exit 4 on the server edition | no |
| `ic os screen allow <slug> [--trusted]` / `deny <slug>` | Let a sandbox show windows on the screen, in the amber frame or (`--trusted`) as the owner's own apps, or stop it (closing any it has open); every one may until denied. `--trusted` is refused from a command an agent started | no |
| `ic os devices status [--json]` | `{"controllers":{"available","reason"},"kvm":{"available","reason"},"sandboxes":[{"slug","controllers":bool,"kvm":bool}]}`; either edition | docker |
| `ic os devices allow <slug> [--controllers] [--kvm]` / `deny <slug> [--controllers] [--kvm]` | Grant a sandbox the game controllers plugged in or the processor's hardware virtualization, from its next recreate on, or take it away (both, without a flag). `allow` is refused from a command an agent started | no |
| `ic os devices serve` | Keeps the folder of every sandbox granted controllers holding a device file for each gamepad and joystick plugged in, and takes back what it may no longer hold; on the desktop edition it also keeps the screen's share of graphics memory (intentic-input.service) | root |
| `ic os network status --json` | How the machine is online: `{"connected", "kind": "wifi"\|"ethernet"\|"none", "name", "signal"}` | no |
| `ic os network wifi list --json` | Scans, then the networks in reach: `{"adapter", "enabled", "networks": [{"ssid", "signal", "secured", "known", "active"}]}` | polkit rule |
| `ic os network wifi connect [--password-stdin] -- <ssid>` | Joins a network; a password only on stdin. Exit 5 when it needs one, or refused the one given | polkit rule |
| `ic os network wifi forget -- <ssid>`, `wifi on\|off` | Forgets a network's saved profile; turns Wi-Fi on or off | polkit rule |
| `ic os sound status --json` | `{"volume": 0-100, "muted", "output"}` of what plays now | no |
| `ic os sound set [--volume N] [--mute\|--unmute] [--json]`, `sound outputs --json`, `sound output <id>` | The volume and mute; every speaker and headphone, and which one plays | no |
| `ic os sound inputs --json`, `sound input <id>`, `sound set-input [--volume N] [--mute\|--unmute] [--json]` | The microphones, `{"volume", "muted", "inputs": [{"id", "name", "default"}]}`, the level being the one in use's; which one hears, and how loud | no |
| `ic os power status --json` | The battery, from `/sys/class/power_supply`: `{"battery": bool, "percent": 0-100\|null, "charging": bool\|null}`; no battery reads `{false, null, null}` | no |
| `ic os display list --json`, `display set <output> [--mode WxH@Hz] [--scale N]` | The screens, their modes and scale; a change kept in `/etc/intentic/sway.d/50-display.conf` and shown at once. Exit 4 on the server edition | no |
| `ic os keyboard status\|layouts --json`, `keyboard set <layout> [--variant v]` | The keyboard layout, xkb's list of them; a change kept in `/etc/intentic/sway.d/40-keyboard.conf` and applied at once. Exit 4 on the server edition | no |
| `ic os pointer status --json`, `pointer set touchpad\|mouse [--tap on\|off] [--natural-scroll on\|off] [--speed N] [--json]` | How the touchpad and the mouse move the pointer, each null while none is plugged in: tap to click (a touchpad only), whether the page follows the fingers, speed from -100 to 100 round the device's own; a change kept in `/etc/intentic/sway.d/45-pointer.conf` and applied at once. Exit 4 on the server edition | no |
| `ic os clock status --json`, `clock zones --json`, `clock set-timezone <zone>` | The time zone and whether the network sets the clock, `{"timezone", "synced"}`; every zone by its tz database name; another zone, which running programs follow at once | no; polkit rule to set it |
| `ic os drives list --json` | The USB drives and memory cards plugged in, never the machine's own disks | no |
| `ic os drives files <device> [--path <folder>] [--json]` | One folder of a drive, from its top: `{"device", "mountedAt", "path", "entries": [{"name", "kind", "size", "modified", "hidden"}], "truncated"}`, folders first, at most 5,000 | polkit rule |
| `ic os drives import <device> --to <slug> [--path <folder>] [--from <path>] [--json]` | Copies a drive into a sandbox's `/work/Imports/<label>-<YYYY-MM-DD>/`, or with `--from` only that folder or file, into that folder. Exit 6, nothing copied, when it would not fit | docker, polkit rule |
| `ic os drives eject <device>` | Closes every part of the drive and powers it off | polkit rule |

#### `ic os status --json`

```json
{
    "os": "intentic-os",
    "edition": "server",
    "version": "2026.10.13.0",
    "channel": "stable",
    "image": "ghcr.io/intentic/os:stable",
    "booted": { "image": "ghcr.io/intentic/os:stable", "version": "2026.10.13.0", "digest": "sha256:…", "timestamp": "2026-10-13T09:12:00Z" },
    "staged": null,
    "rollback": { "image": "ghcr.io/intentic/os:stable", "version": "2026.10.06.0", "digest": "sha256:…", "timestamp": null },
    "rollbackQueued": false,
    "rebootRequired": false,
    "health": { "verdict": "green", "failed": [] },
    "isolation": "container",
    "vmRuntime": true,
    "failedUpdate": null,
    "kernelCrash": { "at": 1791240000000, "kind": "panic", "headline": "Kernel panic - not syncing: Attempted to kill init! exitcode=0x00000009", "lines": ["BUG: kernel NULL pointer dereference, address: 0000000000000008", "RIP: 0010:ext4_mb_regular_allocator+0x2b1/0xe30"], "version": "2026.10.13.0", "digest": "sha256:…" }
}
```

- `edition`, `version` and the default `channel` come from `/usr/lib/intentic-os/release.json`, which the image
  build writes. `channel` is read from the booted image's tag when it has one. `image` is the image the machine
  follows (bootc's `spec.image`), so right after `ic os channel beta` it names `:beta` while `channel` still says
  what is booted.
- `booted`, `staged` and `rollback` come from `bootc status --json` (`status.booted|staged|rollback`), each
  `{image, version, digest, timestamp}` with `null` for what bootc does not say. `staged` and `rollback` are `null`
  when there is none.
- `rebootRequired` is `staged != null || rollbackQueued`.
- `health` is the last verdict `ic os health` wrote for this boot (`/run/intentic-os/health.json`), `unknown` before
  it ran. `failed` says each failed check in words (`sandbox <slug> is not running`).
- `failedUpdate` is `{version, digest, at}` of the last image that failed its boots on this machine (greenboot went
  back from it), until a newer image boots green; `null` otherwise. ic keeps each digest it stages in
  `/var/lib/intentic-os/update-trials.json` (staged, trial, promoted or trial-failed), settled at every boot by
  `ic os health` and before every `ic os update`, and never stages a failed digest again: the daily run would otherwise
  stage it once more and ask the owner to restart into it every day. The channel's next image is offered as usual.
- `isolation` is the host policy below, `vmRuntime` whether dockerd has the `kata` runtime.
- `kernelCrash` is the newest kernel panic or oops this machine keeps a record of, `null` when it keeps none (Kernel
  crashes, below): `at` (ms) when the kernel wrote it, `kind` (`panic`, `oops` or `other`), `headline` (the
  `Kernel panic - not syncing: …` line, else the oops' first), `lines` (the oops' first lines up to its call trace,
  at most six, register dumps left out) and the `version` and `digest` booted then, `null` when no boot ic saw places
  it. The human `ic os status` says it on one line.

#### Reboots

`ic os update --apply`, `ic os rollback --apply`, `ic os reboot` and `ic os shutdown` first leave every running sandbox
the daemon's resume ask (`/history/restart-resume.json`, as every other restart `ic` makes does), then `ic os record`,
then `systemctl reboot` (or `poweroff`), so what was running runs again whenever the machine next starts. The `intentic-os-record` unit also runs `ic os record` at every orderly shutdown, so a reboot
from anywhere else is covered too.

#### Health and rollback

greenboot runs `ic os health --wait 600` as a required check on every boot: dockerd answers, and every sandbox in
`expected-running.json` is running again with its daemon answering within the wait. A failed required check
makes greenboot reboot, and after three failed boots it rolls back to the previous deployment. The verdict is also
written to `/run/intentic-os/health.json` for `ic os status`.

#### Kernel crashes

A kernel that panics or oopses writes the end of its log to the firmware's persistent store (EFI variables, or ERST on
servers) before the machine resets, and at the next boot systemd-pstore archives each record in
`/var/lib/systemd/pstore` (`<seconds>/<count>/` since systemd 253, `<id>/` before; each holds the kernel's
`dmesg-efi_pstore-*` or `dmesg-efi-*` chunks and usually `dmesg.txt`). The records are root's alone, so `ic os
health`, which greenboot runs as root before it waits for anything, reads the newest one and keeps a summary in
`/var/lib/intentic-os/kernel-crash.json` for `ic os status` (as the `intentic` user) to show as `kernelCrash`, with the
last 16 boots it saw (boot id, start, digest), which say which deployment a crash happened in. The machine agent's
`os_status` carries it to the steward, whose tool description asks it to tell the owner, and the desktop app's This
computer card shows it. Nothing is acknowledged and nothing else is stored: systemd's own tmpfiles rule deletes a
record after 14 days, ic reads records with `O_NOATIME` so that clock is not reset, and the first boot after the
newest record is gone clears the summary.

ic only reports a crash; it never changes the health verdict. A panic before an update's first healthy boot is already
a failed boot to greenboot: `panic=10` resets the machine before greenboot marks the boot a success, so GRUB has spent
one of the boot counter's tries on it, and an update that keeps panicking runs it out and is rolled back without ic.
Counting the same panic again on the next boot would spend a second try on it. The counter is armed when the update is
staged, by the image's `arm-boot-counter` (a drop-in on greenboot's rollback trigger), since Fedora 44's greenboot-rs
sets it only on a failed health check, which a boot that panics first never reaches
([os-image README](os-image/README.md)). A panic after the first healthy boot is past greenboot's reach, since a healthy boot clears its
counter and its rollback trigger, and one panic on an image that has worked here is no proof against the image (a
hardware fault looks the same). It is reported for the owner to decide: `kernelCrash` names the version it hit, and
`ic os rollback --apply`, or the steward's `os_rollback` when asked, goes back.

#### Pairing

On the server, enter the setup code from app.intentic.dev on tty1. Choose New sandbox, then On my own machine.
`ic os pair` accepts the code or the whole setup command and runs `ic sandbox connect <code> -y`.
On the desktop, pair in the app.

The HTTP listener is off by default. Setting `pairOnLan` to true on a server opens port 80 or, if busy, 8080
until pairing succeeds. Anyone on that network can submit the first valid setup code and take control of the
machine. Use this option only on an isolated setup network.

The sandbox image (gigabytes) starts downloading as soon as Docker answers, before any code arrives: `ic os pair`
starts `ic image prefetch` in the background, which pulls the image into Docker, and the connect that a code starts
joins that pull instead of beginning its own. On a new machine the download overlaps the time the owner spends getting
the code. If the early pull fails, the connect pulls the image as before.

#### Disk encryption and recovery

The [image installer](os-image/README.md#installing) encrypts root with LUKS2. A desktop or a server without
both TPM2 and Secure Boot asks for a disk passphrase. Keep a copy offline. The machine has no copy to recover.

A server that unlocks through its TPM has a recovery key. **Save it before pairing.** On tty1, type
`/recovery`, then `show`. Copy the key and GRUB password somewhere safe off the machine. Press Enter to hide
them or type `saved` to delete the saved copy of the recovery key. The GRUB password remains available to root.
Anyone at this console before pairing has this access. Keep the machine under your control during setup.

On older TPM desktops with a saved key, tty1 offers the same prompt before login and checks the screen PIN
when configured. Press Enter to skip. The prompt returns on the next boot until you acknowledge the key.
An OS update leaves existing disk encryption and keyslots alone.

After pairing, an administrator can use `ic os recovery show` and `ic os recovery acknowledge` as root. The JSON
form includes the secrets. Keep it out of logs. The machine agent has no recovery tool. Granting a shell under
the host's Docker account still gives root-equivalent access.

#### Settings

What a person changes in the desktop app's System settings, the agent in the machine's own sandbox changes through
the machine agent's tools, and both go through these verbs, as the `intentic` user and without sudo: the network
(NetworkManager, through `nmcli`), the sound (WirePlumber, through `wpctl`), the screens, the keyboard, the touchpad and
mouse (the desktop edition's sway session, through `swaymsg`), the time zone (timedated, through `timedatectl`), and
removable drives (udisks, through `udisksctl`, and `lsblk`). Nothing
that calls `ic os` speaks to those tools itself; the shapes are the contract's (`intentic-os.ts`), with an example of
each in `golden/intentic-os.json`.

- **Who may.** The machine agent starts at boot with no session on a seat, which polkit treats as an inactive caller
  that needs an administrator. `/usr/share/polkit-1/rules.d/50-intentic.rules` lets the `intentic` user turn Wi-Fi on
  and off, scan, join and leave networks and add or delete the machine's connection profiles, choose the time zone (never
  set the clock, or stop the network setting it), and mount, unmount and power off removable drives (udisks'
  `drive.removable`), and nothing else. A Wi-Fi profile is the machine's, so it
  rejoins at boot before anyone signs in, and it is kept in `/var` (2026-12-07): bootc gives each deployment its own
  `/etc`, and a rollback to one from before a network was joined would have left a box with no wire offline. The user is in the `audio` group, so its sound server opens the sound card
  with nobody at the screen.
- **A password never rides on a command line**, which anyone on the machine can read: `wifi connect --password-stdin`
  takes it on stdin and hands it to NetworkManager the same way (a `passwd-file` on nmcli's stdin). A new profile is
  added without it and deleted again when the network refuses it, so a wrong password is not retried at every boot.
- **The screen's session** is found without help: the machine agent starts before sway and has no `SWAYSOCK`, so ic
  takes the newest `sway-ipc.<uid>.<pid>.sock` in `/run/user/1990` whose sway still runs. A screen, keyboard or pointer setting
  is written under `/etc/intentic/sway.d` (group-writable by `intentic`), which the session's config includes, so it
  holds at the next start.
- **A drive's folders** are listed one at a time (`drives files`). The drive is opened read-only when it is not open
  already and left open, so the next folder lists at once; pulling it out loses nothing, and `drives eject` closes it.
  A symbolic link is listed as one and never followed: a `--path` or `--from` through one is refused, so nothing off
  the drive is read.
- **An import** opens the drive read-only when it is not open already, measures it, and stops with exit 6 before
  copying a byte when the sandbox would be left with less than 256 MB. It copies with `docker cp`, gives the files to
  whoever owns the sandbox's `/work`, and closes the drive again if it opened it. With `--from` it copies only that
  folder or file, into the import's folder (made when missing, kept when there) under its own name, or `<name>-2`,
  `-3`… when that is taken; `path` in the result is then the copy's own. `--json` prints
  `{"progress": {"bytes", "total"}}` every few seconds, then the result `{"device", "sandbox", "path", "bytes", "files"}`
  last.

| Exit | Means |
| --- | --- |
| 3 | Not Intentic OS (every verb) |
| 4 | A screen verb on the server edition, which has no screen |
| 5 | `wifi connect`: the network needs a password it was not given, or refused the one given |
| 6 | `drives import`: it would not fit in the sandbox; nothing was copied |

#### Host policy: `/etc/intentic/os.json`

Defaults ship in `/usr/lib/intentic-os/os.json`; the owner's own values in `/etc/intentic/os.json` win, key by key.

```json
{ "isolation": "auto", "pairOnLan": false, "updates": "stage" }
```

- With `auto`, privileged sandboxes and runners require Kata. Ordinary containers lose the explicit
  `SYS_PTRACE` grant and keep `SYS_ADMIN` for mount namespaces. A host namespace or Docker API socket request
  fails. If Kata is required and unavailable or incompatible with the run command, startup fails.
- `vm` requires Kata for every sandbox. `container` explicitly allows runc, including for privileged work that
  can control the host. A policy change takes effect on connect or recreate. Tunnel sidecars keep using runc.
- `pairOnLan` enables the optional server setup page described under [Pairing](#pairing).
- `updates`: `stage` downloads a new OS image daily and waits for an approval to reboot into it (`ic os update
  --apply`, from the agent's card or the desktop app); `off` checks nothing.

#### Sandbox windows

On the desktop edition, the sway session keeps `ic os screen serve` running. Every sandbox may draw until the owner turns
it off, in System settings, Sandbox windows, or with `ic os screen deny <slug>` (2026-12-22; before that none could until
allowed). The list is `/var/lib/intentic-os/screen-allowed.json`: `denied` decides, `allowed` keeps those let draw by name
for an `ic` from before the default, which lets only them, and a file that cannot be read lets none draw, since whom it
denied is not known. An older file names nobody denied, so a sandbox its owner had switched off before may draw again
until it is turned off once more. Each running runc sandbox that may draw gets its own
security-context-v1 listener at `/run/user/1990/intentic/screen/<slug>/wayland-0`, under directories owned by
`intentic` with mode 0700. The host policy mounts every sandbox's **directory** read-only at `/run/intentic/screen`
when Docker starts the container: empty while its sandbox may not draw, so allowing or denying one takes effect within
seconds without a recreate, a sway restart can replace the socket without replacing the container, and a sandbox can
never write into the session's runtime folder. Server editions and other operating systems receive no mount. Kata
containers receive no mount (and a warning, if their owner allowed them): Unix sockets cannot cross their VM
boundary; waypipe over vsock is future work.

The same run line carries what an app on the screen needs to run at native speed (2026-12-06), for a sandbox that may
draw when the line is built (one let draw later gets it at its next recreate): every DRM render node
of the machine (`/dev/dri/renderD*`; never the `card*` nodes, which can set display modes), `--group-add` for the
group that owns them, and a `/dev/shm` of half the sandbox's memory cap, 2 to 4 GiB, where Docker gives
64 MB (shm pages count toward the cap either way; Discord takes 1.1 GiB as it starts and hangs with less). Measured on z440 on 2026-12-06 (Debian 13, Quadro P2000 on nouveau,
headless sway 1.10, Chromium on Wayland animating 2,500 canvas particles): crossing the sandbox boundary costs nothing
by itself (a Wayland round trip of 13–15 µs inside the compositor's container and out of it), but without the GPU and
with 64 MB of `/dev/shm` the p95/p99 frame took 19–21/22–23 ms against 16.7/16.8 ms natively, a key reached the page
4.6 ms after it was sent against 0.6–1.5 ms, and there was no WebGL; with both, 16.4/16.8–17.5 ms and 0.7 ms, WebGL
on Mesa. Kata containers get none of it, as they get no socket, and server editions get none. A sandbox created
before this gets it at its next recreate. NVIDIA's proprietary driver is out of scope: it has no Mesa render path.

Those apps' sound reaches the speakers without any socket into the owner's sound server (2026-12-07): PipeWire 1.6
cannot restrict a hostile client ([os.md](../docs/architecture/os.md#not-done-yet) has the exact reason). Beside each
live listener the service makes a FIFO, `/run/user/1990/intentic/screen/<slug>/sound` (`/run/intentic/screen/sound`
inside, read-only like the folder, which a FIFO still opens for writing on). The sandbox's own PulseAudio writes raw
s16le 48 kHz stereo into it from a sink that keeps its own clock, and `on-screen` points the apps it starts at that
sink. The service reads only bytes from the FIFO and hands whole frames to one `pw-cat --playback --raw` run as
`intentic`, a stream named after the sandbox (`node.name` `intentic-sandbox-<slug>`) that follows the default output.
It starts on the first sound that is not silence and ends after 5 s of silence, so the sound panel's volume, mute and
output govern it like any other stream while it plays (there is no volume per app). It holds at most 50 ms unplayed
and drops what more comes, reads a flooding sandbox at most about twice as fast as sound plays, and never blocks on
the sandbox or the player. When the socket goes, the player is killed and the FIFO removed, and a service starting
again sweeps any FIFO left behind (`os/screen/sound.rs`).

With the render node comes the power to fill the graphics card's memory, and a game or a WebGL page that asks for all
of it would push the bar's and the shell's buffers out to system memory. So the desktop edition keeps a share of each
card's memory for the screen through the kernel's device memory controller (cgroup v2 `dmem`, 2026-12-07;
`os/devices/gpu_memory.rs`). `ic os devices serve`, which runs as root, writes two settings Docker has no flag for:

- **The screen's reserve:** `dmem.low` on `user.slice`, per region (`drm/0000:03:00.0/vram`) an eighth of it, at least
  512 MiB and at most 1 GiB, never more than half. The slice, not `user@1990.service`: greetd starts the session through
  PAM, so sway and the app run in logind's `session-N.scope` beside the user manager. `user.slice` holds both and nothing
  of a sandbox's. The figure is arithmetic, not a measurement: one 4K screen's swapchains, the app's window and the
  wallpaper come to about 300 MB, two to about 550 MB.
- **A cap per sandbox that draws:** `dmem.max` on its container's cgroup (`system.slice/docker-<id>.scope`), each region
  less the reserve, so no one sandbox holds the whole card. "Draws" is what the container was given: a DRM device on its
  line, or privileged (which could lift the cap; there it guards against an honest app). A sandbox's cgroup namespace
  keeps it from raising its own: systemd mounts cgroup2 with `nsdelegate`.

The service enables the controller where it is not yet (`+dmem` in `cgroup.subtree_control` of the root and of
`system.slice`). systemd writes only its own five controllers there, so it never takes dmem back out. The service then
writes one region per write (Linux 7.3 takes exactly one), opened `O_NONBLOCK`, so lowering a cap under what a sandbox
holds throttles it without waiting on the driver. A container's cgroup is new at every start, so the service looks again
whenever Docker starts one (one `docker events` child), at its own start and at Docker's. It records what it did in
`/run/intentic-os/gpu-memory.json`, and `ic os screen status` reads that file and the live `dmem.current` and
`dmem.max` beside it.

The cap always holds: a charge over it fails, and the sandbox then evicts only its own buffers. The reserve holds one way
on 7.3. While the screen is under its reserve, its own allocations may evict a sandbox's buffers rather than spill to
system memory. But a sandbox under its cap that allocates into a full card measures protection from the cgroup the two
share, the root, where the kernel lets anything be evicted (`dmem_cgroup_state_evict_valuable`, `dmem.min` alike). With
one sandbox drawing, its cap alone keeps the reserve free; two drawing at once can crowd the screen until it allocates
again. Only amdgpu (an APU's carve-out included), xe on discrete Arc and nouveau register a region. i915, virtio-gpu,
vmwgfx, qxl and NVIDIA's own driver register none, so there the service does nothing and says why once, as it does on a
kernel without the controller.

The service holds every sandbox window to its rules itself, rather than leaving them to the app on screen: it watches
sway's window events and takes back fullscreen at once, closes the windows of a sandbox whose owner has stopped letting
it draw, closes every socket while it cannot watch sway, and refuses to serve on a sway older than 1.11, which could not
mark the windows.

A sandbox the owner uses themselves, like the one with their everyday browser, can be **trusted** (2026-12-07): the
card's second switch, or `ic os screen allow <slug> --trusted`, which adds it to `trusted` beside `allowed` in the same
file (a file without `trusted`, as every older `ic` wrote it, trusts none, and an older `ic` reading the new file lets
the same sandboxes draw, all framed). The service registers a trusted sandbox's listener under the security-context
engine `dev.intentic.trusted-sandbox` instead of `dev.intentic.sandbox`; sway attests that engine on every window from
the socket and no client can claim it, so the sway rules tell the tiers apart by it. A trusted sandbox's windows open
with the keyboard, may go fullscreen (the service leaves it) and wear a 1-pixel frame with no title. Sway has one set of
frame colours for every window, so that hairline is the same amber. Withdrawing trust closes the windows drawn through
the trusted listener (a Wayland connection keeps its context for as long as it lives), and the app draws again framed
once it reconnects. Trusting an already-allowed sandbox changes its socket at once, but windows it already shows keep
the frame until the app showing them is started again.

Since the frame no longer tells the system's windows from a trusted sandbox's, **Ctrl+Alt+Delete** is the attention
key: a sway binding with `--inhibited` and `--locked`, so it works while any window holds the keyboard shortcuts (sway
withholds that protocol from sandboxes in the first place) and on the lock screen. It takes every sandbox window out of fullscreen, and the desktop app brings its own window, which draws
the bar and the shell, to the Space on screen and gives it the keyboard. On the lock screen it leaves the real one
standing and takes a window pretending to be one out of fullscreen, so pressing it before typing the PIN is always safe.
No sandbox can press it: none gets a virtual keyboard, and the machine agent's input tools refuse the chord. The bar
names the sandbox whose window has the keyboard, by the same attested metadata: the app-drawn bar shows its logo and
name before the clock, and `ic os bar` adds a block for it.

Only the owner grants trust. The desktop app's local window runs the verb (the workspace's remote page has no way to
it), `ic` refuses `--trusted` from a command marked `INTENTIC_AGENT_COMMAND=1`, no machine-agent tool sets it, and the
machine agent's command doors (`run_command`, `app_start`, `open`, typed text) refuse a command that grants it or names
`screen-allowed.json`, whatever the device's switches. That holds an agent that means well; an agent whose owner gave it
"Run commands" already reaches what the `intentic` user can, Docker included, and could write the file by a route the
scan cannot read. With "Use the mouse and keyboard" on, an agent can also press the card's switch on the screen.

Inside the sandbox, `on-screen <command>` runs a native Wayland app on the owner's screen. Its amber titlebar names
the sandbox using compositor-supplied metadata, and it starts tiled. The sandbox's desktop tools can still see only
its own virtual desktop, so agents are told to check the app there first. The one exception is a Chromium-family
browser it shows (2026-12-07): `on-screen` gives it a profile in the workspace and a DevTools port on the sandbox's
loopback, so the sandbox's agent can drive that window with `browser_connect`. Nothing else on the screen is visible to
it, and the port never reaches the compositor. The daemon's `system.screenApps` lists the sandbox's desktop entries for
the screen's launcher, and `system.launchScreenApp` starts one through `on-screen`
([sandbox README](../_sandbox/sandbox/README.md)). Missing security-context-v1 support is an
error, never a reason to expose the unrestricted display. The [image README](os-image/README.md#sandbox-window-boundary)
lists the protocols sway withholds and the remaining limits.

#### Sandbox windows on a Windows PC

A sandbox on Intentic's own engine opens windows on the PC's screen the same way (2026-12-22). Its containers run in a
WSL distro, where WSLg already puts a Wayland compositor whose every window is a Windows window: `ic` mounts that
compositor's folder read-only at `/run/intentic/screen` in connect and recreate run lines ([engine/screen.rs](ic/src/engine/screen.rs)),
the path Intentic OS mounts, so `on-screen`, the daemon and the editor find it with nothing Windows-specific in them.
Runners get no mount. `INTENTIC_SCREEN=off` in `ic`'s environment leaves it out. A sandbox made earlier gets it at its
next recreate.

- **Only the Wayland folder.** WSLg's X display would let one sandbox read another's windows and keys, and its sound
  server is an anonymous one that also serves the PC's microphone, so neither is mounted.
- **Sound** plays through a FIFO per sandbox, `/run/intentic-engine/sound/<slug>/sound` in the distro and
  `/run/intentic/screen-sound/sound` inside. The engine's own keeper ([rootfs/intentic-engine](ic/engine/rootfs/intentic-engine))
  plays what comes through it as one stream named after the sandbox, so a sandbox can send sound and hear nothing.
- **The GPU** is `/dev/dxg`, on the run line only where the owner lent the sandbox a GPU, and `on-screen` points Mesa at it
  (`GALLIUM_DRIVER=d3d12`). Without it the app draws on the CPU.
- **What WSLg does not do.** It marks no window with its sandbox: every sandbox's windows carry the distro's name,
  "(intentic-engine)", in their titles, there is no amber frame, and a window may go fullscreen and take the keyboard, as
  any Windows program's may. It speaks an old `xdg_wm_base` (version 1), which the `xwayland` pack's satellite is patched
  for, so without that pack an app that speaks only X11 opens in a Browsers tab.
- **Checked** on rog (WSL 3.0.5, WSLg 1.0.79): native Wayland apps open as Windows windows, a sound stream reaches WSLg's
  sink, and Mesa draws on D3D12. Docker Desktop is mounted by the path WSLg's documentation gives and has not been tried.

#### Device grants

Two more of the owner's switches per sandbox (2026-12-07), in System settings, Sandbox windows, under each sandbox
or with `ic os devices allow <slug> --controllers|--kvm` at the machine, kept in
`/var/lib/intentic-os/devices-allowed.json` (`{"controllers": [slug…], "kvm": [slug…]}`) beside `screen-allowed.json`
rather than in it: neither goes with drawing (a sandbox on the server edition runs virtual machines with no screen),
and `ic os screen allow|deny`, which an agent may run, rewrite that file whole. Both are read when a sandbox's run line
is built, so a grant reaches a running sandbox at its next recreate, as the render nodes do, and both apply on either
edition. Only the owner grants them, by the same doors as trust: `ic` refuses `allow` from a command marked
`INTENTIC_AGENT_COMMAND=1`, and the machine agent's command doors refuse `ic os devices allow` and any program naming
`devices-allowed.json`. `deny` stays an agent's to run.

- **Game controllers** (`--controllers`): the gamepads and joysticks plugged in, and nothing else on the input bus. A
  sandbox reading a keyboard is a keylogger on the owner's session, and one that can create a virtual keyboard
  (`/dev/uinput`) can type into it, so neither is ever given. The run line gets `--device-cgroup-rule=c 13:* rw` (every
  input device may be opened), `--cap-drop=MKNOD` (the container can make no device file itself) and
  `-v /run/intentic/input/<slug>:/dev/input:ro`. `ic os devices serve` (root, `intentic-input.service`) fills that
  folder with a device file per controller made by mknod under the kernel's own name and number, and nothing else. A
  controller is a device udev marks `ID_INPUT_JOYSTICK=1` and not keyboard, mouse, touchpad, touchscreen, tablet,
  pointing stick or trackball, read from udev's record of the input device itself (`/run/udev/data/+input:inputN`),
  never by the minor: the kernel numbers each plugged-in device once but hands a freed minor to the next device, so a
  gamepad's minor can be a keyboard's a moment later. The service watches `/dev/input` (the kernel removes a device's
  file there before freeing its minor), udev's records and the grants with inotify, and takes a file away the moment
  its device goes or its grant is withdrawn. Every 10 seconds, and right after anything was taken away, it revokes
  (evdev's `EVIOCREVOKE`, on a copy taken with `pidfd_getfd`) every input file a process in a container given that
  cgroup rule holds open on a device that is not a controller of a sandbox granted them now; a `js*` file cannot be
  revoked, and its minors only ever belong to joysticks. The folder is a tmpfs of its own (`run-intentic-input.mount`,
  mode 0700, `context=system_u:object_r:container_file_t:s0`), since `/run` is mounted `nodev`; Docker waits for it, so
  a container restarted at boot binds its folder there rather than one Docker made on `/run`. Each folder is only ever
  emptied, never removed, because a container keeps the one it was created with.

  The cgroup rule opens every input device, so what keeps a keyboard out is that no file for one reaches the sandbox.
  Every sandbox holds CAP_SYS_ADMIN for its own mounts, which Docker's seccomp lets it use: without SELinux it could
  mount the kernel's devtmpfs and open a keyboard's file there. SELinux keeps container_t from that mount and from
  opening a host device file (`event_device_t`), so `ic` puts the controllers on a run line only while SELinux
  enforces, `docker info` reports `name=selinux`, container-selinux's `container_use_devices` boolean is off and the
  tmpfs is mounted without `nodev`, and never on a line that adds CAP_MKNOD back or sets `label=disable`. A sandbox
  granted controllers can no longer make device files, which nothing in its own work needs.

  The same grant puts `--device=/dev/ntsync` on the line (with `--group-add` for its group where that is not root's;
  the kernel makes the node root's and 0666). That is the kernel's NT synchronization, which Wine 11 uses whenever it
  can open it: without it every wait on a Windows event, mutex or semaphore is a round trip to wineserver, since plain
  Wine has no esync or fsync (Proton falls back to fsync). It rides with controllers as the other thing a Windows game
  in a sandbox wants, and needs none of their confinement: an open of it makes sync objects of its own and reaches
  nothing else. So it comes wherever the machine has `/dev/ntsync`, even where the conditions above keep the
  controllers back, and the line says so where the machine has none. The image loads the module at boot
  ([`50-intentic-ntsync.conf`](os-image/rootfs/usr/lib/modules-load.d/50-intentic-ntsync.conf)), because its node has
  a dynamic minor and opening it loads nothing. Withdrawn, a sandbox keeps it until its next recreate, as with
  `/dev/kvm`.
- **Hardware virtualization** (`--kvm`): `--device=/dev/kvm`, with `--group-add` for its group where that is not root,
  so a sandbox runs whole virtual machines (QEMU/KVM) at full speed without the Docker capability. It hands the
  sandbox's programs the kernel's KVM code directly, which is the cost. Not `/dev/net/tun`: QEMU's user-mode network
  (slirp, passt) gives a guest the sandbox's own network without it, and a tap device would also need CAP_NET_ADMIN,
  which an image asks for with its own `# intentic:runtime` directive. The image ships `options kvm
  enable_vmware_backdoor=1` ([`50-intentic-kvm.conf`](os-image/rootfs/usr/lib/modprobe.d/50-intentic-kvm.conf)), which
  QEMU's patched VMware SVGA device needs for a guest's accelerated 3D; the file says what it costs every VM on the
  machine, Kata's microVMs included. Withdrawn, a sandbox keeps `/dev/kvm` until its next recreate: the container keeps
  its device node and the cgroup's leave to open it until then.

A privileged sandbox (the Docker capability) already sees every host device under runc, so neither grant adds anything
there, and a Kata microVM reaches neither; the run line says so in a warning rather than pretending. `ic os devices
status` says per power whether this machine can give it now: no `/dev/kvm` (virtualization off in the firmware, or none
in the processor), or which of the controllers' conditions fails, or that the controller service is not running; and,
under `ntsync`, whether it has `/dev/ntsync` for the sandboxes granted controllers.

#### Files

| Path | What |
| --- | --- |
| `/usr/lib/intentic-os/release.json` | `{ "name": "Intentic OS", "edition", "version", "channel", "repository" }`, written at build |
| `/usr/lib/intentic-os/os.json` | The policy defaults |
| `/etc/intentic/os.json` | The owner's policy |
| `/var/lib/intentic-os/expected-running.json` | `{ "recordedAt": <ms>, "slugs": [...] }` |
| `/var/lib/intentic-os/update-trials.json` | `{ "digests": [{ "digest", "version", "state": "staged"\|"trial"\|"promoted"\|"trial-failed", "at" }] }`: each image ic staged and whether it stuck |
| `/run/intentic-os/health.json` | `{ "verdict": "green"\|"red", "failed": [...], "at": <ms> }` |
| `/run/user/1990/intentic/screen/<slug>/wayland-0` | The sandbox's security-context Wayland listener; its directory is bind-mounted |
| `/var/lib/intentic-os/devices-allowed.json` | `{ "controllers": [slug…], "kvm": [slug…] }`: the device grants |
| `/run/intentic-os/gpu-memory.json` | Desktop only: `{ "available", "reason", "regions": [{ "region", "capacity", "reserve" }], "sandboxes": [{ "slug", "cgroup" }] }`, what `ic os devices serve` keeps of the graphics card's memory for the screen and which sandboxes it capped |
| `/run/intentic/input/<slug>/` | A sandbox's `/dev/input`: the controller device files `ic os devices serve` makes, on the tmpfs `run-intentic-input.mount` mounts |
| `/usr/lib/modprobe.d/50-intentic-kvm.conf` | `options kvm enable_vmware_backdoor=1`, and what it costs |
| `/usr/lib/modules-load.d/50-intentic-ntsync.conf` | `ntsync`, loaded at boot so `/dev/ntsync` is there for Wine in a sandbox granted controllers, and why its 0666 is safe |
| `/etc/sudoers.d/intentic-os` | The `intentic` user may run listed bootc commands, reboot, shut down and invoke the tty1 recovery helper without arguments |
| `/usr/share/intentic-os/sway/config.d/60-lock.conf` | Desktop only: the session's lock lines (restart the idle lock, lock at login), which do nothing while no PIN is stored. Until 2026-12-07 ic wrote them to `/etc/intentic/sway.d/60-lock.conf`, which a rollback took back |
| `/var/lib/intentic-os-recovery/` | Root's alone (0700): `disk-recovery-key.json` (`{ "createdAt", "keys": [{ "volume", "uuid", "key" }] }`, 0600) until acknowledged, then `acknowledged`; `boot-menu.json` (`{ "user", "password", "setAt" }`, 0600) |
| `/boot/grub2/user.cfg` | TPM unlock only. GRUB reads the boot menu password's PBKDF2 hash here (0600). Updates preserve it. |
| `/etc/containers/policy.json`, `/etc/containers/registries.d/intentic-os.yaml` | Once the signing key is committed: images of `ghcr.io/intentic` must carry a cosign signature by `/usr/lib/intentic-os/signing/os.pub` ([image README](os-image/README.md#signed-updates)) |
| `/etc/ssh/sshd_config.d/40-intentic.conf` | The `intentic` user signs in over SSH with a key only, never a password or keyboard-interactive login |
| `/var/lib/intentic-os/screen-lock/` | Desktop only, the `intentic` user's alone (0700): the screen PIN's salted hash (`pin`), its misses (`attempts.json`) and the idle delay (`idle-minutes`). The lock is on exactly while `pin` exists |
| `/var/lib/NetworkManager/system-connections/` | The machine's network profiles, there rather than in `/etc` (`/usr/lib/NetworkManager/conf.d/50-intentic-keyfile.conf`) so a rollback keeps every network joined since an update |
| `/etc/pam.d/swaylock` | Desktop only: the lock screen takes the screen PIN through `ic os lock check`, never an account password |
| `/usr/share/polkit-1/rules.d/50-intentic.rules` | The `intentic` user may change Wi-Fi and the time zone, and open, close and power off removable drives, without a password |
| `/etc/intentic/sway.d/40-keyboard.conf`, `45-pointer.conf`, `50-display.conf` | The keyboard layout, how the touchpad and mouse move the pointer, and each screen's mode and scale, written by `ic os keyboard\|pointer\|display set` |
