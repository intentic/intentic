# Intentic OS

How intentic runs as the whole operating system of a machine: what the OS image is, who may change it, and how a bad
update or a misbehaving agent is undone without a person at the box.

```mermaid
flowchart TB
    subgraph floor["Deterministic floor: works with no agent"]
        bootc["bootc<br/>A/B deployments"]
        greenboot["greenboot<br/>ic os health each boot"]
        systemd["systemd<br/>restarts, timers"]
        dockerd["dockerd<br/>restart unless-stopped"]
    end
    ic(["ic<br/>the one host authority"])
    agent["intentic-machine<br/>scopes, audit log"]
    steward["Steward sandbox<br/>agent turns"]
    owner["Owner<br/>chat cards, desktop app"]
    steward -->|"device tools"| agent -->|"ic os · ic sandbox"| ic
    owner -->|"yes to a reboot"| steward
    owner -->|"OS card"| ic
    ic --> bootc
    ic --> dockerd
    greenboot -->|"red three boots running"| bootc
```

## Two systems

What this page describes from here on is the system people install today, made from Fedora's packages in
[`_hosts/os-image`](../../_hosts/os-image). Its successor is in [`_hosts/os`](../../_hosts/os): one Linux kernel, one
program of ours in Blood in place of everything Fedora brought, and Docker. It installs without a restart, starts in
about a second in a virtual machine, and keeps the rules below: who may change what, two slots with a way back, and a
sandbox that is not trusted on a kernel of its own. [Its README](../../_hosts/os/README.md) says how it works and what it
still lacks. `ic` serves both and asks which one it is on ([`base.rs`](../../_hosts/ic/src/os/base.rs)).

It takes over once it has run on real PCs, with their security chips, Secure Boot and graphics cards. Until then a change
to how the operating system behaves goes into both, or into the first alone when it concerns Fedora's parts. There is no
way over from one to the other but installing again.

## What it is

On a PC, a sandbox sits on Windows, WSL's VM and Intentic's engine distro ([`_hosts/ic/engine`](../../_hosts/ic/engine)).
Intentic OS removes everything under the engine: the machine boots a bootc image built from Fedora's packages
([`_hosts/os-image`](../../_hosts/os-image)) whose `/usr` is the image, read-only, with `/etc` and `/var` kept across
updates. The image is not Fedora's generic bootc image with ours on top but a root filesystem built by Fedora's own
tool from its minimal manifest and only the packages Intentic OS uses (2026-12-05), so a machine downloads and keeps
nothing it does not run. Docker is a plain systemd unit, `ic` is in `/usr/bin`, and the machine agent runs as the `intentic` user's
systemd user service, started at boot rather than at a login.

First boot takes a setup code on tty1 or in the desktop app. The LAN page is opt-in. `ic sandbox connect`
starts the first sandbox and connects the machine to it as a device. That sandbox is the **steward**: its agent manages
the machine through the device tools, which are the machine agent's thin callers of `ic`, as every other door is.

How the image is built, published and checked is the [os-image README](../../_hosts/os-image/README.md).

## Who may change what

The design rule is that **the agent sits above the deterministic floor and never is it**. The floor keeps a machine
converging when the agent gets something wrong, the agent is down, or the machine has no network:

- dockerd restarts every sandbox after a reboot (`--restart unless-stopped`), and the machine agent's minute tick runs
  `ic sandbox watch`, which puts a failed sandbox update back on its own.
- An OS update is staged by a daily timer and never applied by it. The reboot that applies it is `ic os update
  --apply`, which the steward may run only after the owner's yes in chat (its device skill says so, and the "Manage
  sandboxes" switch gates the verb).
- greenboot runs `ic os health` as a required check on every boot: Docker answers, and every sandbox that ran before
  the reboot runs again with its daemon answering. Three red boots in a row roll the machine back to the previous
  deployment. This is the OS's form of the sandbox update probation ([`update-probation.ts`](../../_shared/sandbox-contract/src/state/update-probation.ts)).
  An image greenboot went back from is never staged or offered again (2026-12-07): ic keeps each digest it stages in
  `/var` as staged, trial, promoted or trial-failed ([`update_trial.rs`](../../_hosts/ic/src/os/update_trial.rs)),
  since the daily timer used to stage the same digest the next morning and ask the owner to restart into it again.
  `ic os status` names it as `failedUpdate`, and the channel's next image is offered as usual.
- A machine that panics or hangs resets itself (2026-12-07). `panic=10` and systemd feeding the hardware watchdog,
  until then in dev images only, are in every image, so a box nobody is at no longer waits for the power button, and
  each reset is a boot to greenboot's counter. Fedora 44's greenboot (greenboot-rs 0.16.6) sets that counter only when
  a health check fails, which a boot that panics first never reaches, so the image arms it itself as the machine shuts
  down with an update staged ([`arm-boot-counter`](../../_hosts/os-image/rootfs/usr/libexec/intentic-os/arm-boot-counter)):
  an update that keeps panicking before its first healthy boot runs out of tries and is rolled back, instead of
  rebooting into itself forever. The kernel's last messages are kept (EFI pstore, saved by `systemd-pstore`), and
  `ic os status` names the newest crash as `kernelCrash` ([crash.rs](../../_hosts/ic/src/os/crash.rs)), which the
  steward's `os_status` and System settings show. A crash never changes the health verdict: a panic after
  an update's first healthy boot is reported only, since one panic on an image that has worked here is no proof
  against it (a hardware fault looks the same), and going back is the owner's `ic os rollback`.
- Both editions must boot in a VM and pass signature verification before CI moves their channel tags.
  CI blocks publication without the signing key. See [signed updates](../../_hosts/os-image/README.md#signed-updates)
  for the transition from an unsigned installation and the limits on rollback protection.
- The steward never receives the Docker socket. What it may do is what the device's scopes allow, enforced on the
  machine ([`policy.ts`](../../_devices/machine/src/device/policy.ts)) and logged there.

The `intentic` user is in the `docker` group, which is root on the machine in all but name, and has sudo for `bootc`
and reboot. Its own password stays locked: the screen PIN is the lock screen's, never a way to log in as it. So the boundary that matters is the device scopes, not Unix permissions: an owner who switches
"Run commands" on for the steward has given it the machine.

The ISO installer encrypts root. Desktops require a passphrase. Servers can unlock unattended with TPM2 and
Secure Boot. Save the recovery key at the [local console](../../_hosts/README.md#disk-encryption-and-recovery)
before pairing. The machine agent has no command to display or acknowledge it.

The [verified boot pilot](../../_hosts/os-image/verified/README.md) boots separately. Its signed kernel image
pins the root hash. A verifier checks a fresh TPM quote and replays the firmware and module measurements.
The ordinary bootc deployment makes no such claim.

## What a rollback puts back

bootc gives each deployment its own `/etc`, copied from the running one when the next is staged, and one `/var` for
all of them. So a rollback, the owner's or greenboot's, boots the older image with its `/etc` as it was when the machine
left it, and keeps everything in `/var`. What has to survive a rollback is therefore kept in `/var`, and `/etc` holds
only configuration that may go back with the image (decided 2026-12-07):

- **The screen lock** is in `/var`: the PIN, its misses and the idle delay, with the session's lock lines in the image's
  `/usr`, doing nothing without a PIN. Kept in `/etc` until then, a rollback past the day a PIN was set booted with no
  lock while the PIN stood.
- **Network profiles** are in `/var/lib/NetworkManager/system-connections`. A Wi-Fi network joined after an update
  would otherwise be gone after greenboot's rollback, and a box with no wire offline, just when the steward most needs to
  reach it.
- **Which images failed here** is in `/var` (`update-trials.json`), and so are which sandboxes may draw on the screen,
  the sandboxes expected back after a reboot, and Docker with every sandbox's volumes.
- **The host policy** (`/etc/intentic/os.json`: isolation, LAN pairing, updates, the egress baseline) stays in `/etc`.
  Only a person at the machine writes it, by hand, and its values are read by the image's own `ic`, which a rollback
  also takes back: an older `ic` may not know a key a newer one added. A rollback that takes back a change made to it
  since the update takes back the owner's own edit of a system file, as for any other file in `/etc`.
- **The keyboard layout, the screens, the touchpad and mouse** (`/etc/intentic/sway.d`) stay in `/etc` as well: sway
  syntax read by the image's own sway, put back to the older choice by a rollback and set again in System settings. So
  does **the time zone** (`/etc/localtime`), which is where every program looks for it. One cost remains. A PIN
  typed on the number row under a layout a rollback took back may come out as other keys; the keypad types the same
  digits under every layout.

A deployment from before 2026-12-07 still keeps its lock and network profiles in its own `/etc`, so rolling back to one
behaves as it always did. Each move happens once, at the first boot of a newer image (`intentic-lock-migrate.service`,
`intentic-nm-profiles.service`), and leaves the older deployment's `/etc` as it was.

## Isolation between sandboxes

The default `auto` policy requires Kata for a privileged sandbox or runner. The host chooses the runtime in
[`ic`](../../_hosts/ic/src/os/policy.rs) before connect, recreate or retry. A missing runtime or an incompatible
device request stops a required VM. Existing containers keep their runtime until recreated. A host with an
explicit `container` policy allows privileged runc containers to control the host.

Ordinary containers keep the shared kernel and the mount capabilities used by the daemon. The host removes
the explicit ptrace capability in `auto` mode. Kernel settings restrict address disclosure, kernel logs,
unprivileged BPF, profiling and tracing of unrelated processes. An owner who needs broader debugging can
choose a development policy.

## Memory, disks and the processor

Intentic OS boots Fedora's own signed kernel, and takes from a kernel tuned for desktops (the CachyOS kernels, read
on 2026-12-07) only what that kernel already has and the image can switch on: a kernel of its own would lose Secure
Boot's signature, which the disk's TPM unlock rests on, and CachyOS's configuration leaves SELinux out of the active
security modules, which the controllers' grant (below) needs. What the image sets
([os-image README](../../_hosts/os-image/README.md)):

- **Swap is compressed RAM.** zram, zstd, half the memory and at most 8 GiB, with the swappiness and page clustering
  tuned for it. `zram-generator` came with Fedora's standard base and went with the move to the minimal one on
  2026-12-05, which left a box with no swap at all, so a sandbox's swap bound and the daemon's `memory.swap.max 0` meant
  nothing there. `ic sandbox doctor`'s machine-swap warning counts disk swap only.
- **The last second's working set stays in memory** (MGLRU's `min_ttl_ms=1000`), so the shell and the compositor are
  not paged out when sandboxes fill the machine; where that cannot hold, the kernel's out-of-memory killer acts
  instead. Only reclaim of the whole machine reads it, so a sandbox's own `memory.high` and `memory.max` work as before.
- **Disk time is weighed between cgroups** (iocost on the disks `/var` is on). The sandbox already gives its daemon
  an io weight of 1000 and Mutagen's sync 20, but NVMe disks run the `none` scheduler, under which weights do nothing.
- **The desktop edition preempts fully** (`preempt=full`; Fedora's default, lazy, stays on the server), as CachyOS
  chooses between its desktop and server kernels, for input that answers while an agent builds.

None of these has run on a booted image yet: `checks.sh` checks each once one does.

## Undoing an agent's changes to apps

Each sandbox snapshots its apps' state (browser profiles, `~/.config`, `~/.local/share`, `~/.var/app`) before every
agent turn, and the owner can restore any kept snapshot ([sandbox README](../../_sandbox/sandbox/README.md#app-state-snapshots)).
The snapshots are files on the history volume, linked to the snapshot before them where nothing changed, so they need
nothing from the filesystem underneath. What the filesystem changes is the cost of a changed file's copy.

On Intentic OS that filesystem is XFS. `bootc install` lays the root down as XFS
([`50-intentic.toml`](../../_hosts/os-image/rootfs/usr/lib/bootc/install/50-intentic.toml)), the installer's kickstart
makes one XFS root partition with no separate `/var` and no LVM ([`bib-config.toml`](../../_hosts/os-image/installer/bib-config.toml)),
and nothing in the image sets Docker's `data-root`. So `/var/lib/docker`, every sandbox's volumes and the snapshots in
them share one XFS, which `mkfs.xfs` formats with reflinks on by default (xfsprogs 5.1 and later). A changed file's
copy then shares blocks with the live file until either side writes, where the ext4 under WSL copies every byte. XFS
has no snapshots of its own and the disk has no LVM, so snapshots made of files are what this OS has as well.

## The screen

The desktop edition's shell is the existing desktop app, not a layer inside a sandbox or a browser on the OS: boot,
pairing, recovery and switching between sandboxes have to work when no sandbox is up, so they cannot live inside one.
On Intentic OS nothing else provides a shell, so the app draws what a person at the machine expects of an operating
system (a system bar over every sandbox, a Space per sandbox; the editor's `shell/os/`, the
[os-image README](../../_hosts/os-image/README.md)), and since its users are everybody, not only developers, nothing on
screen says sway, bootc or polkit (2026-10-16).

A sandbox draws windows on the physical screen unless its owner turns that off (System settings, Sandbox windows), and
the compositor withholds every power that would let it read or drive anything else. Until 2026-12-22 none could until its
owner switched it on, so an app opened in a sandbox came up as a video of that sandbox's own desktop in a Browsers tab;
the owner asked for the app's own window to be the default everywhere, and the video what is left where there is none. A
Windows PC gets the same through WSLg, by the same mount at the same path ([_hosts](../../_hosts/README.md#sandbox-windows-on-a-windows-pc)),
so nothing in a sandbox or the editor asks which of the two it is on. An ordinary sandbox's windows wear an amber frame and its name and may not go fullscreen,
since that would hide both and let it imitate the system; the service that hands out the sockets serves none while it
cannot enforce that.

The owner's own browser and apps live in a sandbox too, and those rules made them strangers on their own screen. A
sandbox the owner trusts (2026-12-07; System settings, Sandbox windows, or `ic os screen allow <slug> --trusted` at
the machine) draws windows that behave as native ones, over whichever sandbox's Space is on screen, so a game from the
pinned personal sandbox fills the screen while a work sandbox is the one open: they open with the keyboard, may go fullscreen and wear a
hairline instead of the amber title. The compositor tells the two apart by the security context the service registers
each sandbox's socket under, which no window can choose. Since the frame no longer proves which windows are the
system's, Ctrl+Alt+Delete is the attention key: the compositor's, heard before any window, on the lock screen as well,
it takes every sandbox window out of fullscreen and brings back the bar and the shell, and the bar names the sandbox
whose window has the keyboard. Only the owner grants trust: no agent's tool does, and the machine agent refuses a
command that would.

An app a sandbox shows there runs at native speed (2026-12-06): a sandbox that may draw gets the machine's GPU
render nodes when its container is created (one that was kept from drawing then, at its next recreate), which draw but cannot set display
modes, and a `/dev/shm` sized from its memory cap. Measured on z440 on 2026-12-06, the socket boundary cost nothing (a
Wayland round trip of 13–15 µs inside the compositor's container and out of it); without the GPU and with Docker's 64 MB
`/dev/shm`, Chromium's p95 frame took 19–21 ms against 16.7 ms natively, a key reached the page in 4.6 ms against
0.6–1.5 ms, and there was no WebGL. With both it matched native ([host
interface](../../_hosts/README.md#sandbox-windows) has the full figures).

A sandbox drawing on the card could take all of its memory and leave the screen none (2026-12-07). The root service
that keeps the controllers (`ic os devices serve`, [gpu_memory.rs](../../_hosts/ic/src/os/devices/gpu_memory.rs))
switches on the kernel's device memory controller, gives `user.slice`, where sway and the app run, a reserve of an
eighth of each region (512 MiB to 1 GiB), and caps every container that draws or is privileged at the region less that
reserve, as each one starts. The cap holds. The reserve only partly does in kernel 7.3: a sandbox under its cap may
still evict the screen's buffers, since the two meet only at the root cgroup, where the kernel lets any eviction
through. So one drawing sandbox leaves the reserve free, and two at once may crowd it. Only drivers that report their
memory take part (amdgpu, xe on discrete Arc, nouveau); i915, NVIDIA's own driver and virtual GPUs report none, and
`ic os screen status` says so. Its sound plays on the speakers as one stream
named after the sandbox (2026-12-07), which reaches the owner's sound server through a FIFO and a player of the host's,
never a socket a sandbox could reach it by (below).

Two kinds of app need more than the socket and the render node (2026-12-07). One that draws through Vulkan, as games do,
finds Mesa's Vulkan drivers in the sandbox image's `vulkan` pack. Every other process in the sandbox keeps Vulkan on the
CPU, and `on-screen` takes that pin off as it does OpenGL's. An app that speaks only X11 runs with `on-screen --x11`,
which starts xwayland-satellite (the `xwayland` pack) on an X display of the app's own. Satellite is one Wayland client
of the sandbox's socket, so every X window reaches the compositor under the sandbox's security context, framed and
limited like its native ones, and the display ends with the app. Neither pack is in a published image: the drivers
alone are 81 MB. An agent asks the owner for one as for any other pack (`environment propose vulkan --pack`).

The bar and the rail are one frame round the page, an L of the same material with no step between them, over a
wallpaper too (2026-12-08, the owner: the bar "should share the same background as the icons rail"); the page lies in
front of both and casts its shade onto each. The desktop is a Space of its own (Super+D, or a press in the screen's
top-left corner, `features/home/osDesktop.ts`): the wallpaper alone under the bar, with no rail, no page and no chat,
since the rail belongs only to a place gone into (2026-12-04, the owner: from This computer there was no way back to the
wallpaper). That corner is the square where the bar meets the rail, empty until the pointer is on it and the whole of it
a press, as the sliver at the end of Windows' taskbar is; the lotus that was the desktop's press until then read as an
app's mark that opened no app. This computer is the first of the places after it, before the sandboxes (2026-12-08, the
owner: the empty corner looks better than This computer in it). Going into This computer or a
sandbox opens nothing in it yet: its Space shows its rail over the same wallpaper, and the reader picks from the rail
what to open (2026-12-04, the owner). Going from a view of one sandbox into another keeps that view, its board on the
other's board (2026-12-07, the owner: switching "should keep me on that view, just at different sandbox"). A press on the place already open opens its own page, a sandbox's settings or
This computer's Devices.

A press on one of the bar's signs (the network, the sound, the battery, a staged update) opens a small panel right
under it rather than This computer's page (2026-12-06, the owner: managing the wired network or the sound "should not
be opening a full-screen view", a neat overlay instead, as omarchy does; the account keeps its own panel). The page that
draws the bar is remote content that can change no setting, so the app draws the panel in a window of its own bundle
([os_panel.rs](../../_editor/desktop-app/src-tauri/src/windows/os_panel.rs), [`src/osPanel`](../../_editor/desktop-app/src/osPanel)),
kept alive between presses and put under the sign through sway's IPC. Each panel answers what its sign's reader came
for and changes it there: the networks in reach to join or forget and Wi-Fi on or off, the volume, mute and the speaker
it plays on, the battery's level and whether it charges, and the restart into the waiting update with what it does to
the sandboxes. Its foot opens System settings (below) at the same subject, for the rest. Escape, a press
anywhere else, or the same sign again put it away, and the sign is lit while its panel is up. A system dialog would take
the focus and put the panel away, so nothing in one asks through a dialog: the restart's press is the yes.

### System settings

What the computer itself needs set lives in one window of the app's, System settings (2026-12-22;
[`src/systemSettings`](../../_editor/desktop-app/src/systemSettings),
[system_settings.rs](../../_editor/desktop-app/src-tauri/src/windows/system_settings.rs)), over whichever Space is on
screen. It opens from the account's menu on the bar, from the foot of a sign's panel, from Super+I, and from This
computer's Devices page. Until then these were eight cards down that page, between the machine and its sandboxes: a
person after the volume scrolled past the update channel, and nothing on the bar said where the rest was.

Almost every setting on this OS belongs to a sandbox or to the account, and stays there. The rule for what is in System
settings is whether it still needs an answer with every sandbox stopped: the hardware (network, sound, screens, keyboard,
touchpad and mouse, the clock's zone), who gets to use the screen and the devices (the lock, Sandbox windows), and the
system itself (its version, updates, isolation, restart and shut down). So the look, the language and notifications are
not in it: those are the account's, and follow it to every machine. For the same reason it is not a page of the bar's,
which is remote content that can change nothing, nor of a sandbox's, which may not be running; and it is not a page of
This computer, which would take the reader out of the sandbox they were in to change a volume.

Every change applies as it is made; there is no Save. A restart, shutting down and another update channel ask first,
since the first two stop every sandbox and the third changes what the machine becomes. A screen's new mode or scale puts itself back unless it is kept, since a wrong one may leave no screen to
undo it on.

This computer's Devices page keeps what a computer holds: its sandboxes, its engine and the drives plugged into it. One
row there names the system's version, says when it needs the reader, and opens System settings.

The machine's agent has a tool for each of these but three (`os_*`, the [machine agent](../../_devices/machine/README.md)):
the lock and what a sandbox may do on the screen, which are the owner's alone to grant, and shutting down, after which
nothing on its side could turn the computer on again.

### The apps pinned to the bar

The apps that live in sandboxes open from the bar's right end, where the reader pins one sandbox (2026-12-08,
the owner: "dock one of sandboxes", keeping "his personal sandbox apps" at hand). The reader drags one of their
sandboxes along the bar, from the places on its left to its right end, or picks Pin to the bar from its tile's
menu (a right press, or Shift+F10), and it stands there before this computer's signs: the sandbox their own
browser, chat and other programs live in (`shell/os/OsDock.vue`, `shell/os/osDock.ts`). It is drawn as the dock at
the screen's foot was: the sandbox's mark (its waiting count and awake dot; a press goes into it), a hairline, its
rail's tiles, then its apps, every one a mark and a press of its own, and a hairline before the signs. Its name is in
the tooltips only (2026-12-08, the owner: its full name after its logo, one press into its agents, did not read as
different from its tile on the left). The rail's tiles are the ones its rail keeps, its permanent ones and the
reader's pins, as this browser last drew them (`shell/rail/railMemory.ts` `rememberedTiles`), its agents alone for one
never opened here; a press opens that page of it in its Space (`intentic://shell?open=sandbox&id=…&page=board`, the
app's `SandboxAt::Page`, which opens `/s/<id>/<page>`). An app from before takes only `at=agents` and an app's
`app=…&view=…`, so the bar draws only those tiles for it (`osPages`). The rail stays the place gone
into, any sandbox's, and the pinned apps stay the same under every one, so the reader works in one sandbox with
another's apps a press away. One sandbox is pinned at a time: dropping another replaces it, and Unpin from the bar (in
the menu of any of its marks, or the tile's) clears it. The tile stays on the left either way. The pick belongs to this screen
and is kept in this browser per account (`models/home/dockedSandbox.ts`), since a sandbox kept at hand on one machine
may run on another. With nothing pinned nothing is drawn there until a sandbox is carried along the bar.
It was a dock floating at the screen's foot first, the same day. Over a page a dock either covers what the page ends
with, the chat's composer first, or takes a strip of the frame across the whole width, which the owner did not want
("I don't like how this dock takes entire width on the bottom"). The bar costs the page nothing: the rail keeps the
screen's height, and a pointer thrown at the screen's top edge cannot overshoot it. The price is the icons' size, a
bar tile's, and a row that scrolls once it holds more apps than the bar's right half.

Its apps depend on where the sandbox runs:

- On this computer (this browser has reached it on its loopback port, or a probe of that port just did): each
  graphical app installed in it. Each daemon lists them from its freedesktop desktop entries and starts one through
  `on-screen` (`system.screenApps`, `system.launchScreenApp`; the [sandbox README](../../_sandbox/sandbox/README.md)),
  so an app installed a minute ago is there the next time the pointer comes onto them. The page names the pinned
  sandbox to the app on the roster link (`docked=`, the name it had while it was a dock), and the app leaves that
  sandbox's windows on the Space on screen instead of moving them to the sandbox's own
  ([spaces.rs](../../_editor/desktop-app/src-tauri/src/shell/spaces.rs)), so an app opens where the reader is,
  whichever sandbox they are in. An app from before still moves them, so the page follows the window to its Space there.
  One that lists no browser (`system.screenApps` `browser` null) is offered Add a browser, a press that starts an agent
  in it asking for the image's browser pack (`environment propose browser --pack`), which arrives with the rebuild its
  owner approves. A browser installed by hand was the other way, and the environment skill forbids it.
- Anywhere else (on the platform, on another machine): no apps, since they would open on the screen of the computer it
  runs on, and the bar says "On another computer" in words beside its rail's tiles. Its browser stays a press away: the
  person's own window of its Chromium, drawn as a live picture in its Space on the page that shows that window alone
  (`/browsers/yours`: no live apps, desktop or agents' windows, which are one chip away; `osDock.ts` `dockBrowserOf`,
  `openStreamed`). Until 2026-12-09 it opened the full Browsers view, on whatever tab was in front there. Before this (2026-12-08) such a sandbox showed its mark and
  tiles alone, the reason in a tooltip, and the owner, with their own sandbox on another computer, found "no browser
  icon nor ability to install browser". An app from before opens only agents and app pages in a Space, so it gets the
  words and no browser.
- Someone else's sandbox, shared with the reader below maintainer: no apps and no browser, since they are its owner's
  to start, and the bar says "Shared with you".

A sandbox pinned on this computer is offered the setup that makes its windows feel like this computer's own, once when
it is pinned and from its apps' menu after. The setup has three steps: its apps open wherever you are (pinning did
that), it may open windows on this screen (the sandbox says whether it may), and its windows behave like your own apps
(the trusted tier below: focused, fullscreen if they ask, no amber frame). The page cannot read the third, so it stays a
step to take. The page that draws the bar can change none of them, so its one button opens System settings at Sandbox
windows (`intentic://shell?open=device&card=screen`, the link it had as a card of This computer). There the pinned sandbox stands first, with one press, Make it
work like my own apps, that turns on both (since 2026-12-22 the second step is done unless the owner turned it off, so
what is left is trust, which stays a person's press on the machine's own settings). While the sandbox may not draw, its pinned apps are dimmed and a press on
one opens the setup. A start the sandbox refuses is reported as a notice with its reason: it may not draw yet, or the
app ended as it started, in its own last words.

The pinned apps took the place of the bar's apps mark (2026-12-07), a panel that listed every reached sandbox's apps at once
and moved the screen to the app's Space after a start. They also stand in for the favourite apps set aside on
2026-11-29 (below): those were the editor's extension views, and these are the sandbox's own programs.

The signs' panels and the account's menu behave as one set, the way a desktop top bar's menus do (GNOME
Shell's, a Mac's menu bar; `shell/os/osBarPanels.ts`, 2026-12-07). Only one is up at a time. While a panel the reader
pressed open is up, moving the pointer onto another panel's mark opens that panel in its place at once, and a press on
the mark of the panel that is up puts it away. The account's menu, which also opens when the pointer rests on the
avatar, moves nothing when raised that way. While any of these panels is up, no hover label shows anywhere on the page
except on the panel itself: the panel is what the reader asked for, and a sign's panel is a window over the page, so a
label the page drew where it hangs would land under it (the owner had seen exactly that).

Super+B and external HTTP(S) links on the desktop start Fedora Chromium as `intentic-browser` (uid 1991).
The [launcher](../../_hosts/os-image/desktop/rootfs/usr/libexec/intentic-os/run-personal-browser) gives it a
private profile, a separate process tree and a restricted Wayland socket. Its bubblewrap environment has no
workspace mount, Docker socket or session bus. Chromium keeps its own sandbox. The host network and normal
Wayland clipboard remain shared. Host administration and screen-control grants still matter.

The [desktop shell](../../_editor/desktop-app/src-tauri/src/shell.rs) keeps its own sign-in callback on the
link card. If the launcher exists but fails, the shell reports the failure without forwarding the link to a
workspace. Older desktops without the launcher retain the pinned sandbox route. Sandbox apps keep their own
profiles and workspace downloads. No profile, sign-in or download moves into the personal browser automatically.

A sandbox's own browser is another matter (2026-12-07). A Chromium-family browser that a sandbox shows on the screen
(its own Chromium is among its apps pinned to the bar) keeps a profile in the sandbox's workspace and opens a DevTools port on the
sandbox's loopback. So the sandbox's agent can drive the very window the owner sees, by ref, with the `web` tools'
`browser_connect`, while the owner uses it too: the agent can open a page there, fill a form, or finish what the owner
started. Nothing else on the screen can be read or driven from a sandbox. The port reaches that browser inside the
sandbox, never the compositor, and its window wears the amber frame like any other.

The sandbox browser requires a site grant for agent access. `browser_connect` tells it apart by its `_on-screen-` profile and attaches only through a
site filter the daemon runs in front of its DevTools port
([screen-browser-gate.ts](../../_sandbox/sandbox/src/browser/tools/apps/screen-browser-gate.ts),
[site-filter-proxy.ts](../../_sandbox/sandbox/src/browser/tools/apps/site-filter-proxy.ts)): the agent sees only the
tabs on sites the owner listed in Sandbox ▸ Access ▸ Allowed, "Sandbox browser on your screen", and the blank tabs it opens; any
other site is refused with a sentence saying where the owner allows it; a tab that leaves the list is taken out of its
reach; browser-wide reads (all cookies, storage, downloads, permissions) are refused; and each page it holds wears a
marker the owner sees. The list is the owner's alone to write (no agent, panel or extension token reaches its route),
and a pause takes everything at once. The page shows that list only once the sandbox has opened such a browser (a
`_on-screen-` profile exists) or a choice about it stands (2026-12-23). It is a consent gate on the agent's tools, not a
wall: agents run as root in the same container as the profile, so one set on getting around it could read the profile
from disk or dial the port itself. A wall would be keeping agents with a shell out of the sandbox the owner browses in, which a role can do today.

With no internet the app shows its own copy of the editor and reaches each sandbox on its loopback port with a session
the machine mints through `docker exec`. The daemon accepts that because whoever holds the machine is root over the
container already, but only on a request netd marked as arriving on the loopback port, and only for a week: the token
sits in the machine's caches, and a copy of it must be worth nothing anywhere else.

The risk is the renderer: Tauri on Linux is WebKitGTK, which trails Chromium (WebTransport, WebGPU, codecs). The app
reaches the OS only through `ic os … --json`, the same verbs the steward's device tools run, so a person and the
steward change the machine the same way ([host interface](../../_hosts/README.md#settings)), and moving the shell onto
a Chromium kiosk later means a loopback service in front of those verbs, not a rewrite.

## Nothing polls

What runs for as long as the machine is up (the app's shell, `ic os watch`, `ic os bar`, `ic os screen serve`, the
session's scripts) waits on events, never on a clock (2026-12-07). Until then the shell ran `ic os network|sound|power
status` every 5 s, each starting nmcli or wpctl, and the screen service asked Docker every 3 s: some 180,000 processes a
day on a machine nobody touched, a processor kept out of its deepest sleep, and a change that took seconds to show. Now
each source says when it changed, and only then is it read again: NetworkManager's and the sound server's signals
through one monitor child each, the kernel's uevents, inotify on the files ic and bootc write, `docker events`, sway's
IPC events ([events.rs](../../_hosts/ic/src/os/events.rs)). The shell follows one `ic os watch --json` for the bar's
whole state and draws each line it prints
([status.rs](../../_editor/desktop-app/src-tauri/src/shell/status.rs)).

The rule for what comes next on the screen:

- A new sign on the bar is a part of `ic os watch`, read again when its source announces a change. The shell never runs
  a verb on a timer to find out.
- A source that announces nothing is read only while something shows it, as seldom as keeps it true, and by opening a
  file rather than starting a process where it can. Its loop carries `allow(product-polling): <why>` on the line above
  it. The battery's level, read every 30 s while there is a battery, is the one such read in `ic os watch`.
- A monitor child is started once and followed for the life of its reader, and started again when it ends: at once
  after a long run, backing off while it keeps failing. Never a process per reading.
- A wall-clock schedule (the bar's clock wakes as the minute turns), a deadline, a retry's backoff and a keepalive are
  timers, not polls. A loop that sleeps for one carries the same mark.

Two tests hold it, both built on an exec logger ported from Omarchy's shell idle test
([tests/idle](../../_hosts/ic/tests/idle)): `cargo test --test os_watch` runs the built `ic os watch` against fake
nmcli, gdbus, wpctl and pactl and fails if it starts any process once its startup has settled, and `checks.sh --idle`
(smoke.sh's VM and metal.sh's machine pass it) does the same against the real NetworkManager for 30 s. A change that
makes either fail waits on an event instead.

## Devices the owner hands a sandbox

Games and virtual machines need two powers beyond drawing (2026-12-07), and each is the owner's own switch in System
settings, Sandbox windows ("Game controllers", "Run virtual machines"), or `ic os devices allow <slug>
--controllers|--kvm` at the machine. No agent's tool grants either, and the machine agent refuses a command that would.
Both reach a sandbox when its container is next created, as the GPU does, and both work on either edition. Neither is
about Windows: an emulator wants a gamepad, an Android emulator wants KVM, and the Windows apps extension is one user of
both.

Game controllers are the gamepads and joysticks plugged in, and nothing else on the input bus: a keyboard read from a
sandbox is a keylogger on the owner's session, and a virtual keyboard (`/dev/uinput`) made in one could type into it,
so neither is ever given. The sandbox may open input devices but cannot make a device file, and its `/dev/input` is a
folder a root service keeps holding a file for each controller and nothing else. The service tells controllers from
keyboards by udev's record of each plugged-in device, never by its number, since the kernel hands a freed number to the
next device, and it revokes an input file a sandbox still holds once it may not keep it. Every sandbox can mount
filesystems for its own work, and without SELinux it could mount the kernel's device filesystem and open the keyboard
there. So controllers are handed out only while SELinux enforces and Docker labels its containers: SELinux keeps a
container from that mount and from any host device file.

The controllers' switch also hands the sandbox `/dev/ntsync` (2026-12-07), through which Wine 11 makes Windows'
synchronization objects in the kernel instead of asking its wineserver for every wait. It opens nothing but sync
objects of the sandbox's own, so it comes wherever the machine has it, whether or not SELinux lets the controllers
themselves be handed out.

Hardware virtualization is `/dev/kvm`, so a sandbox runs whole virtual machines at full speed without the Docker
capability, at the cost of the kernel's KVM code being in its reach. The image turns on KVM's VMware backdoor, which a
guest's accelerated 3D through QEMU's patched VMware display needs. That holds for every VM on the machine, Kata's
microVMs included; what it costs them is in the [modprobe file](../../_hosts/os-image/rootfs/usr/lib/modprobe.d/50-intentic-kvm.conf).
A privileged sandbox already sees every host device, so neither switch adds anything there, and a microVM reaches
neither; System settings and `ic` both say so. [The host interface](../../_hosts/README.md#device-grants) has the run line's
flags and the service.

## Not done yet

- Validate the full privileged sandbox lifecycle under Kata on bare metal, including device compatibility.
- App-state snapshots on an Intentic OS machine. That the XFS there has reflinks on, and that a clone succeeds between
  two Docker volumes bind-mounted into one container, is argued from the image, not measured. If the clone is refused,
  the copy falls back to a plain one, so only the cost is in question.
- A device-code pairing (the box shows a short code, the owner types it in the editor) would replace the setup code;
  it needs a platform route and an editor page.
- NVIDIA's own driver (2026-12-07). The NVIDIA image (`os-desktop-nvidia`, `Containerfile.nvidia`) builds NVIDIA's
  open modules against the image's exact kernel and signs them with a machine owner key, which the box queues for the
  firmware's MOK manager and the owner confirms at one reboot; a module the firmware refuses falls back to nouveau. It
  is off until the owner generates that key and commits `signing/mok.pem` with CI's `OS_MOK_PRIVATE_KEY` secret
  ([os-image README](../../_hosts/os-image/README.md)). The modules were compiled and signed against Fedora 44's
  kernel-devel outside a container; unchecked are a container build, the CI leg, a VM boot and everything on a real
  card (lockdown refusing an unenrolled module, the MOK manager step, sway on nvidia-drm). It has no installer (a
  machine reaches it with `bootc switch`), and no device tool reads `ic os nvidia`, so the steward cannot pass on the
  enrollment password. The plain desktop image lacks the GSP firmware nouveau needs for Turing and newer cards, so
  such a card likely shows nothing there.
- The tuning of 2026-12-07 (zram, MGLRU's working set, iocost, `preempt=full`, panic and watchdog resets, the boot
  counter armed at staging) is held by `checks.sh` and scripts run against stubs; no image carrying it was built or
  booted. Unchecked on hardware: EFI pstore writes on real firmware, iocost's weights through LUKS, what `preempt=full`
  and `min_ttl_ms` change for the screen, and greenboot-rs counting a staged update's panicking boots down to a
  rollback.
- The screen's graphics-memory reserve is held by unit tests and the kernel's source, never a GPU; Wine using
  `/dev/ntsync` inside a sandbox under SELinux is unchecked.
- On ordinary TPM installations, another boot path satisfying PCR 7 may unseal the disk. Binding unlock to an
  approved kernel and initramfs across updates requires a signed PCR policy and tested recovery. The separate
  verified boot pilot has no access to this disk.
- Provision the release signing key and test upgrades from old installations. A valid repository signature also
  covers older signed versions. Enforcing a minimum security version needs a separate rollback policy.
- Validate the legacy desktop recovery prompt with a physical keyboard and a configured PIN.
- The hosted plan on bare metal: the same image with `isolation: vm` could replace the per-sandbox Fly machine.
- The desktop shell on physical hardware: the bar, Spaces, sandbox windows, the lock and the settings were checked
  piece by piece (a headless sway 1.10 for security contexts, recorded tool output for the settings parsers), never
  together on a screen, and never on sway 1.11, which first matches windows by their security context. The app-drawn
  bar was looked at in the demo editor only, with the machine's state pushed by hand.
- System settings (2026-12-22) were run as the real app under a headless sway 1.10 with the image's session settings,
  with compositing and without: opened by link and by Super+I, a section changing under the reader, a smaller screen,
  Escape, and a new scale going back by itself when nobody keeps it. The screen's own verbs ran the real `ic`; every
  other answer was recorded. Never on a real machine, nor on sway 1.11. Unchecked there: Super+I as the image binds it
  (`--to-code`, which the run's virtual keyboard cannot press), a new resolution, a time zone, microphone or touchpad
  change taking hold, the shutdown, and WebKitGTK as Fedora builds it (the run used nixpkgs').
- The trusted tier (2026-12-07) is held by unit tests only: the allowed list, the rules by tier, the sway rules matched
  against the service's engines, the bar's reading of the focused window. Unchecked on sway 1.11: that a trusted
  window opens focused, keeps its fullscreen and wears the hairline; that Ctrl+Alt+Delete fires under a fullscreen
  window, a client holding keyboard-shortcuts-inhibit and swaylock, and that its criteria command runs after the nop;
  that the app's frame then comes forward with the keyboard; that the bar's name follows focus as fast as a person
  moves it; and that withdrawing trust closes the trusted connection's windows as they reopen.
- The owner's favourite extension views on every sandbox's screen stay set aside (2026-11-29). The pinned apps
  are a sandbox's own programs instead. The app still takes the links those views used
  (`intentic://shell?open=sandbox&id=…&app=…[&view=…]`; setup_link.rs). The editor runs extensions for the open sandbox
  only, so such a view opens in its own sandbox's Space. Drawing it over another needs the extension host to run a view
  for a sandbox other than the open one.
- The pinned apps (2026-12-08) were checked in the demo editor with the app faked (a mouse drag along the bar pinning a
  sandbox, the roster link naming it, its apps from the demo's fixture, the setup's link to Sandbox windows) and by unit tests in
  the page, the app's Rust (the roster's `docked`, the Space rule exempting it, the `screen` card) and the app's
  Sandbox windows. Never on a screen. Unchecked there:
  - A pinned sandbox's window staying on the Space on screen as sway maps it, and going back to its own Space at the
    next roster change once unpinned.
  - The setup's link opening System settings at Sandbox windows.
  - Chromium on the sandbox's security-context socket with `--ozone-platform=wayland`.
  - Real apps' icons and Flatpak exports.
  - An X11-only app ending soon enough to be reported.
  - SELinux's view of a profile under the workspace.
  - `browser_connect` driving the owner's window end to end.

  This computer's own window pins nothing, since it reaches no sandbox's daemon. The pinned apps have no key of their own (one
  needs the sway config and the app's bindings), a drag is mouse and pen only (the tile's menu is the keyboard's way),
  and apps' names show untranslated (`Name[pl]=` and the like are read past).
- A sign-in the app starts by itself on this screen (a folder's setup, a repair, an `intentic://` link asking for one)
  opens the platform's `/desktop-auth` page on the link card, which cannot tell it is there and still offers Google,
  whose sign-in refuses the card; its emailed-code link is the way through, untried on a real screen.
- The link card has not been opened on a real Intentic OS screen yet: its tests are the app's own.
- Links opening in the pinned sandbox's browser (2026-12-08) are held by unit tests in the app's Rust (the door, the
  `peek` link from the app's own pages only), the page (`osLinks.test.ts`: each fallback to the card) and the daemon (a
  url launch, a refused one, a running Chromium taking the url and ending at once), and `on-screen`'s downloads and
  chooser settings by tests against stand-in profiles. Never on a screen. Unchecked there: a running Chromium on another
  Space taking the new tab without coming to the reader (the app cannot tell which of a sandbox's windows is its
  browser, sway's security context naming only the sandbox), Chromium's Wayland handover of a url to the running
  instance, the GTK chooser reading the bookmarks, and a download landing in `Downloads/` as set.
- The browser of a pinned sandbox elsewhere and Add a browser (2026-12-08) are held by unit tests in the page
  (`osDock.test.ts` `dockBrowserOf`, `streamedPage`; `osLinks.test.ts` a link streamed, its failure, one shared never
  streamed), and the bar was looked at in the demo with the app's flags stood in: both states, light and dark. Never on
  a screen. Unchecked: WebKitGTK playing the live picture (it decodes with WebCodecs' `VideoDecoder`, which the view
  needs and says so without), the new tab coming to the front in the Space opened, and the agent's answer to the brief.
- The site filter in front of the owner's browser (2026-12-08) is held by tests against a fake CDP browser, never a real
  Chromium under Playwright: auto-attach, popups, out-of-process frames and the marker drawing are unchecked. Known
  holes, by design of a proxy: a cross-origin frame Chromium keeps in the page's own process is reachable through the
  page's session, a navigation the owner starts can be read for a moment before the filter cuts the tab, and a site is a
  host and its subdomains with no public-suffix list (`github.io` covers every Pages site).
- The bar's panels were looked at only in a browser, with the app's IPC answered from a fixture. What puts one under
  its sign is unverified on a screen: sway showing it from its scratchpad and moving it in one command, a floating
  window keeping its top-left as the page resizes it, and the focus loss that puts it away.
- A microVM sandbox's windows: waypipe over vsock would carry its Wayland socket across the VM boundary.
- The GPU for sandbox windows on Intentic OS itself. The measurement ran on z440 with containers wired by hand on Debian
  and nouveau; the run line `ic` builds is held by unit tests, the browser pack's new Mesa layer was not built, and
  rendering, VA-API decode and SELinux's view of a passed render node are unchecked on a real desktop boot. Vulkan (the
  `vulkan` pack) was built as an image layer but has not run on a real GPU: that an app reaches RADV, ANV or NVK and
  not lavapipe is unchecked. NVIDIA's proprietary driver has no Mesa render path and is not handled.
- Sound from sandbox windows (2026-12-07) is held by tests, not yet heard on a real screen. No socket into the owner's
  sound server is served, since PipeWire 1.6 (1.6.9, Fedora 44's) cannot restrict a hostile client: pipewire-pulse
  merges a client's own properties over the `pipewire.client.access=restricted` it was given (`do_set_client_name`,
  `module-protocol-pulse/pulse-server.c`), so a client that sends `unrestricted` gets every permission and one that
  sends `remote.name` picks the manager socket, and even a client that stays restricted gets read and execute on every
  object from WirePlumber 0.5.18 (`find-default-access.lua`), enough to destroy any app's stream (`impl-core.c`).
  Instead the sandbox mixes its sound in a server of its own, the PulseAudio its daemon already runs for the owner's
  sources, into a sink that writes raw 48 kHz 16-bit stereo into a FIFO `ic os screen serve` makes beside each live
  screen socket. For each one the service reads only bytes from that FIFO and hands whole frames to one `pw-cat`,
  which plays them into the owner's graph as one stream named after the sandbox; the host never speaks a sound
  protocol to the sandbox, and garbage plays as noise on that stream at most. `on-screen` points the apps it starts at
  that sink, while the sandbox's default sink keeps discarding, so an agent's command does not reach the speakers by
  accident (the sink is not a boundary: whatever may draw on the screen may also sound on it). The player holds at
  most 50 ms and what more comes is dropped, and the sandbox's sink drops rather than waits, so the bridge adds about
  0.1 s by arithmetic. The stream exists only while sound plays, the owner's volume, mute and output govern it like any
  other, and withdrawing the screen kills it at once. The sound panel and `ic os sound` have no volume per app, so
  there is none per sandbox. ic's unit tests hold the FIFO per sandbox folder, which sandboxes get one, the player's
  argv and its 50 ms bound, and a withdrawn sandbox's player killed; the sandbox's tests run the real PulseAudio (a
  stream played into the sink comes out of the FIFO as its own samples, an idle sink stops writing within a second).
  Unchecked on Intentic OS: the desktop image built with `pipewire-utils` (pw-cat), WirePlumber linking the stream to
  the default output under the sandbox's name, the latency heard, SELinux letting a container open the FIFO in its
  bind-mounted folder, and real apps (Chromium, SDL, Wine) playing through `PULSE_SINK`. A sandbox without the
  browser pack has no PulseAudio and stays silent.
- Agent-built sites in the offline face: netd already routes preview hosts on the loopback port, but the editor builds
  preview addresses from the public zone.
- X11-only programs on the physical screen (`on-screen --x11`, the `xwayland` pack) were checked against a headless
  sway 1.10 on its plain socket: the display came up in 0.2 s, an X window arrived as one `xdg_shell` toplevel, a
  display another server held was skipped, and stopping satellite took Xwayland and its clients with it. Unchecked:
  satellite through a security-context socket on sway 1.11, Xwayland's glamor and DRI3 on the passed render node (the
  headless sway drew on the CPU). The `xwayland` and `vulkan` packs were built as image layers on a plain trixie base
  on z440 (2026-12-07): satellite 0.8.3 compiled and its compilers were purged, and `vulkaninfo` found lavapipe. The
  pinned apps start without `--x11`, so an X11-only one still ends at once and is reported.
- Device grants (2026-12-07) are held by unit tests only: the grants file, the run line's flags, the controller filter,
  the folder plan, the sweep's choices and the refusals. Unchecked on Fedora and real hardware:
  - That container-selinux keeps container_t from mounting devtmpfs and from opening `event_device_t`, which the
    controllers' safety rests on (argued from its policy, never tried). That container_t opens the service's files on a
    tmpfs mounted with `context=container_file_t:s0`, and that systemd passes that option through as written.
  - That Fedora's moby-engine runs with `--selinux-enabled`; if it does not, `ic` hands out no controllers and says why.
  - udev keeping a record for each input device under `+input:inputN`, which the service reads.
  - inotify on devtmpfs firing before the kernel frees a device's minor, and `pidfd_getfd` plus `EVIOCREVOKE` under
    SELinux.
  - A game finding the controllers through SDL or Wine with no udev in the sandbox: SDL may need
    `SDL_JOYSTICK_DISABLE_UDEV=1` to watch `/dev/input` itself. Controllers on `hidraw` (Steam Input's DualSense
    features) and motion sensors are not handed.
  - QEMU with `/dev/kvm` in a sandbox, the VMware backdoor reaching a guest's display driver, and whether the QEMU Kata
    runs here gives its microVMs a VMware port.
  - The card does not say when this computer cannot give a power (no `/dev/kvm`, SELinux off); `ic os devices status`
    does.
