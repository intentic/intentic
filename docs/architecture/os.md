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

## What it is

On a PC, a sandbox sits on Windows, WSL's VM and Intentic's engine distro ([`_hosts/ic/engine`](../../_hosts/ic/engine)).
Intentic OS removes everything under the engine: the machine boots a bootc image of Fedora
([`_hosts/os-image`](../../_hosts/os-image)) whose `/usr` is the image, read-only, with `/etc` and `/var` kept across
updates. Docker is a plain systemd unit, `ic` is in `/usr/bin`, and the machine agent runs as the `intentic` user's
systemd user service, started at boot rather than at a login.

The first boot asks for a setup code (on the screen and on a page on port 80) and runs `ic sandbox connect`, which
starts the first sandbox and connects the machine to it as a device. That sandbox is the **steward**: its agent manages
the machine through the device tools, which are the machine agent's thin callers of `ic`, as every other door is.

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
- The steward never receives the Docker socket. What it may do is what the device's scopes allow, enforced on the
  machine ([`policy.ts`](../../_devices/machine/src/device/policy.ts)) and logged there.

The `intentic` user is in the `docker` group, which is root on the machine in all but name, and has sudo for `bootc`
and reboot. Its own password stays locked: the screen PIN is the lock screen's, never a way to log in as it. So the boundary that matters is the device scopes, not Unix permissions: an owner who switches
"Run commands" on for the steward has given it the machine.

## Isolation between sandboxes

A sandbox with the Docker capability runs privileged, which under runc is the host's root. On Intentic OS, `ic`
applies the machine's isolation policy (`/etc/intentic/os.json`) to the run command the image hands it: `auto` adds
`--runtime=kata` to a privileged sandbox, so its nested Docker runs inside a microVM with its own kernel. The image's
run contract is untouched: this is a host decision `ic` makes, and only on Intentic OS. A sandbox whose run command asks
for something a microVM cannot honour (the host's network or PID namespace) runs on runc with a warning rather than not
at all.

The image ships `isolation: container` for now. Kata is installed and wired into Docker, but on the only machine it was
tried on (a nested VM under WSL2) its guest dies at boot (`kvm run failed Bad address`), so turning it on by default
would trade a known risk for an unverified one. Flipping the shipped default to `auto` waits for a sandbox seen running
under Kata on bare metal.

## The screen

The desktop edition answers "shared UI layer over sandboxes, or a browser on the OS?" with the existing desktop app as
the shell. Boot, pairing, recovery and switching between sandboxes have to work when no sandbox is up, so they cannot
live inside one. The app already has a local face that needs no sandbox (This device, the engine card, Repair).
Everything else is the editor web app it already loads. The machine agent drives that screen through sway's IPC like
any Linux desktop.

On Windows, Intentic is a guest and Windows provides the shell around it. On Intentic OS nothing else does, so the
session provides what a person sitting at the machine expects of an operating system (2026-10-16). Its users are
everybody, not only developers, so nothing on screen says sway, bootc or polkit:

```mermaid
flowchart TB
    subgraph app["The app's one editor window, drawn by the page (_editor/web shell/os/)"]
        bar["System bar, the whole top: the desktop (Super+D) · This computer (Super+0) · every sandbox (Super+1–9)<br/>the day · update · network · sound · battery · the account"]
        rail["Rail, under it: the own apps of the place gone into, none on the desktop"]
    end
    subgraph spaces["Spaces: the desktop (Super+D), one sandbox each (Super+1–9), This computer (Super+0), Web (Super+B)"]
        windows["The sandbox's own windows<br/>tagged by the compositor, amber frame, its name in the title"]
    end
    status["shell/status.rs<br/>ic os network · sound · power · status"]
    swaybar["swaybar ← ic os bar<br/>until the page draws its own bar"]
    status -->|"intentic-os-status"| bar
    bar -->|"intentic://shell"| spaces
    bar -->|"system corner"| settings["This computer: System, Network, Sound, Display, Keyboard, Drives, Security"]
```

- **The app draws the bar.** One thin system bar takes the whole top of the screen. Under its left end the editor's
  own rail stands once something has been gone into, holding the own apps of that place and nothing else: a sandbox's
  apps (no logo, no other sandboxes) or This computer's sections, and it never unrolls. The bar is the screen's, what is
  the place's is the rail's. The screen's own ground is the wallpaper (`skins/wallpapers.css`): the bar is frosted
  glass over it, and the **desktop** is the picture alone under the bar, with no rail, no page and no chat
  (`features/home/osDesktop.ts`). Home before there is any sandbox is the desktop, with no page explaining sandboxes,
  since the bar already holds the add tile and the sign-in (2026-12-03, the owner: "it's not an app, it's an OS"); after,
  the desktop is a Space of its own (`Desktop`), where the app shows Home marked as the desktop (`/home?desktop=1`), so
  no sandbox's own windows stand on it (2026-12-04, the owner: from This computer there was no way back to the
  wallpaper, and the rail belongs only to a place gone into). The rail stays its own solid material, so the system's
  layer and the open place's tell apart at a glance. With the wallpaper set to None, the bar is cut from the rail's own
  material, one shade deeper, lying behind the rail and the page. On its left the places the screen can be, marks
  only and no ground behind any: the desktop first (the lotus, Super+D), then This computer (Super+0), then every
  sandbox's logo in the owner's order, which is the order Super+1–9 counts, then the way to add one. The place the
  screen is in is at full strength and the others dimmed, and on the desktop no sandbox is lit; each sandbox carries what
  needs the owner there as a small count in its tile's lower right corner. In the middle the day and the time; on the
  right, quiet, a staged update, the network, the sound and the battery, each its own press that opens This computer at
  the card where it is changed (the sound at Sound), and the owner's account. A press on another place is a
  navigation-only `intentic://shell` link (`open=desktop`, `open=device[&card=sound]`, `open=sandbox&id=…`): the app
  moves its one window to that place's Space. This computer's own window, which draws the same bar, is heard on these
  links too. The lotus is drawn only when the app says it takes `open=desktop` (`osDesktop`).
  A press on the open one opens its settings, as its logo at the rail's top does off this screen; the bar also keeps
  what that logo does besides (Alt+1–9, the roster the app is told: `features/sandbox/gates/switching/switcherDuties.ts`).
  (2026-11-29: the bar first lay over the top of the view with no ground of its own, the owner's own sandbox's apps in
  its middle; the owner had it made solid and full width, and set those apps aside.) The window's own buttons are put
  away while the bar is up, since the app refuses all three in kiosk mode. The app says the page is the OS's screen
  (`osShell` on `__INTENTIC_DESKTOP__`) and pushes the machine's state into it every few seconds as the
  `intentic-os-status` event (`src-tauri/src/shell/status.rs`), which a page that loads later asks for with
  `intentic://shell?status=hello`. This computer's own window draws the same bar, without the needs-you counts, since
  it reaches no sandbox's daemon.
- **swaybar is the fallback.** The app hides it (`bar mode invisible`) once a page drawing the bar says hello
  (`intentic://shell?status=hello`), so an older hosted editor or the offline page keeps it; the session's
  `kiosk-app` wrapper shows it again whenever the app exits, so a crashed app leaves the text bar (`ic os bar`, which
  counts what needs the owner across every sandbox on this machine through `ic sandbox attention`, below) rather than
  an empty top. mako shows the app's notifications.
- **A Space is a sandbox.** The app follows sway's binding and window events (`src-tauri/src/shell/`): Super+N moves
  its one editor window to that sandbox's workspace and switches the sandbox in place, the way Alt+N does inside the
  editor. Super+D moves it to the desktop's own workspace, named rather than numbered, and Super+Tab back onto it
  brings the window with it, since an empty workspace has no bar. A sandbox's own windows join its Space. Super+Space starts a new chat on the sandbox in front.
- **Sandboxes may draw windows on the physical screen, once the owner lets each one.** Every sandbox is off until
  the owner turns it on in This computer's Sandbox windows card (or `ic os screen allow <slug>`). `ic os screen serve`
  then gives that sandbox its own Wayland socket through security-context-v1, the mechanism Flatpak uses. The
  compositor tags every window from it with the sandbox's slug and withholds the powers that would let a sandbox read
  or drive anything else: screen capture, synthetic input, layer surfaces, other windows' lists, session lock. Every
  such window wears an amber frame and its sandbox's name, opens without the keyboard, and may not go fullscreen,
  since that would hide both and let it imitate the system. The service that hands out the sockets enforces this
  itself: it watches sway's window events, takes fullscreen back, closes the windows of a sandbox once it may no
  longer draw, and serves no socket while it cannot watch or on a sway too old to mark the windows. Inside the
  sandbox, `on-screen <program>` runs a program there. The agent cannot see that screen and checks its work on its own
  virtual desktop first. `ic`'s run policy mounts every sandbox's (empty, read-only) socket folder when it is made,
  so turning a sandbox on or off takes effect within seconds. Under Kata a socket cannot cross the VM boundary, so a
  microVM sandbox draws nothing. The [os-image README](../../_hosts/os-image/README.md) lists the withheld protocols as
  checked against Fedora 44's sway.
- **Settings are verbs first** (below): This computer's cards and the steward's device tools run the same `ic os`
  verbs. A USB drive plugged in raises a notification, and the Drives card copies it into the sandbox chosen.
- **The screen locks with a PIN, once the owner sets one.** The PIN is the lock screen's own secret, never an
  account password: ic keeps its salted hash where only the `intentic` user reads it, and swaylock's PAM asks
  `ic os lock check`, which refuses for a while after repeated misses. The `intentic` password stays locked, so no
  console or text login accepts the PIN. A session started with a PIN set begins locked, so restarting the machine is
  no way past it, and swayidle locks again after the idle time.

With no internet the screen still works. The editor the app loads lives at app.intentic.dev, so when that address does
not answer, the app shows its own copy of the editor instead, built into its bundle, on this machine's sandboxes. Each
one is reached on its loopback port with a session the machine minted for its owner through `docker exec` (`ic sandbox
session`). The daemon accepts that as proof because whoever holds the machine is root over the container already,
but only on a request netd marked as arriving on the loopback port, never over the tunnel, and for a week: the token
sits in the machine's caches, and a copy of it must be worth nothing anywhere else.
netd marks requests that arrived on the loopback port, and only those may come from the app's own page origin; the
bearer session stays the boundary. Whatever needs the platform (billing, sharing, a new sandbox) says in plain words
that it needs the internet, and the face offers the online workspace again when it answers. The same session lets
`ic sandbox attention` ask each daemon's `GET /agents/attention`, which counts with the editor's own rules (moved into
the contract package), so the bar and the board agree. The first sign-in to a sandbox still needs the internet.

The risk is the renderer: Tauri on Linux is WebKitGTK, which trails Chromium (WebTransport, WebGPU, codecs). The app
reaches the OS only through `ic os … --json`, so moving the shell onto a Chromium kiosk later means a loopback service
in front of those verbs, not a rewrite.

## The machine's settings

A person and the steward change the machine the same way. The Wi-Fi, the sound, the screens, the keyboard layout and
the USB drives plugged in are each an `ic os` verb (the [host interface](../../_hosts/README.md#settings)); the desktop app's
This computer cards run them, and every one is also a device tool, so "connect to the guest Wi-Fi" or "copy the stick
into my sandbox" is something the steward can do. ic does them as the `intentic` user through the tools any Linux
desktop's settings use (NetworkManager, WirePlumber, sway, udisks), and a polkit rule lets that user change exactly
those things with no seat session and no password: the machine agent that calls ic has neither.

## Channels and releases

`ghcr.io/intentic/os` and `ghcr.io/intentic/os-desktop` carry `beta` (built from main) and `stable` plus `<version>`
(built from a release's own `ic` and desktop app). [`os.yml`](../../.github/workflows/os.yml) boots the server edition
in a VM before it pushes anything, so a tag never points at an image that did not boot. `ic os channel` moves a
machine between them, within intentic's own repositories (the sudo rule allows nothing else).

A release starts the stable build by dispatching `os.yml` at its tag (`dispatch-publish.sh`): a Release published with
GITHUB_TOKEN starts no workflow by itself. Once the installer ISO has installed and booted (below),
[`publish-download.sh`](../../_hosts/os-image/publish-download.sh) puts it and the qcow2 VM disk in the `intentic-os` R2
bucket, since the ISO is past a GitHub release asset's 2 GB cap. The site worker serves them as `intentic.dev/os/iso`
and `/os/qcow2`, which the [download page](../../_site/site/src/pages/download.astro) links to, from the bucket's
`os/stable.json`. The newest three versions are kept.

## How it is checked

[`smoke.sh`](../../_hosts/os-image/smoke.sh) boots the server edition in a VM and checks Docker, the Kata runtime, the
pairing page, `ic os status` and a green `ic os health` under greenboot; `os.yml` runs it before every push.
[`install-test.sh`](../../_hosts/os-image/install-test.sh) runs the installer ISO onto a blank disk with Secure Boot and a
software TPM, then checks that the first boot opens the encrypted root by itself; `os.yml` runs it for every release.
What neither can reach: a real pairing (it needs a setup code from an account), a sandbox under Kata (the VMs these run
in are nested), and physical hardware. [`metal.sh`](../../_hosts/os-image/metal.sh) covers the last two on a test
machine on the local network: it keeps a controller OS on a disk of its own, first in the firmware's boot order, and
boots Intentic OS from a second disk for one boot at a time, so a bad image falls back to the controller, which
reinstalls with nobody at the machine. Its images carry a dev layer that is never released (root's SSH key, the
local registry, the hardware watchdog), and its checks are smoke.sh's own ([`checks.sh`](../../_hosts/os-image/checks.sh))
plus the booted digest and a Kata container. The [os-image README](../../_hosts/os-image/README.md) keeps the table of
machines tried.

## Not done yet

- Kata on bare metal: the shipped isolation default moves to `auto` once a privileged sandbox has run under it.
- A device-code pairing (the box shows a short code, the owner types it in the editor) would replace the setup code;
  it needs a platform route and an editor page.
- Machine owner keys for out-of-tree kernel modules (NVIDIA), so GPU boxes keep Secure Boot.
- The hosted plan on bare metal: the same image with `isolation: vm` could replace the per-sandbox Fly machine.
- The desktop shell on physical hardware: the bar, Spaces, sandbox windows, the lock and the settings cards were checked
  piece by piece (a headless sway 1.10 for security contexts, recorded tool output for the settings parsers), never
  together on a screen, and never on sway 1.11, which first matches windows by their security context. The app-drawn
  bar was looked at in the demo editor only, with the machine's state pushed by hand.
- The owner's favourite apps on every sandbox's screen, from a sandbox of their own: set aside on 2026-11-29. The app
  still takes the links they used (`intentic://shell?open=sandbox&id=…&app=…[&view=…]`, `open=web`; setup_link.rs).
  The editor runs extensions for the open sandbox only, so such an app opens in its own sandbox's Space; drawing it over
  another needs the extension host to run a view for a sandbox other than the open one.
- A microVM sandbox's windows: waypipe over vsock would carry its Wayland socket across the VM boundary.
- Agent-built sites in the offline face: netd already routes preview hosts on the loopback port, but the editor builds
  preview addresses from the public zone.
- X11-only programs on the physical screen: `on-screen --x11` needs `xwayland-satellite`, which the sandbox image's
  distribution does not package yet.
