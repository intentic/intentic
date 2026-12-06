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
Intentic OS removes everything under the engine: the machine boots a bootc image built from Fedora's packages
([`_hosts/os-image`](../../_hosts/os-image)) whose `/usr` is the image, read-only, with `/etc` and `/var` kept across
updates. The image is not Fedora's generic bootc image with ours on top but a root filesystem built by Fedora's own
tool from its minimal manifest and only the packages Intentic OS uses (2026-12-05), so a machine downloads and keeps
nothing it does not run. Docker is a plain systemd unit, `ic` is in `/usr/bin`, and the machine agent runs as the `intentic` user's
systemd user service, started at boot rather than at a login.

The first boot asks for a setup code (on the screen and on a page on port 80) and runs `ic sandbox connect`, which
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

The desktop edition's shell is the existing desktop app, not a layer inside a sandbox or a browser on the OS: boot,
pairing, recovery and switching between sandboxes have to work when no sandbox is up, so they cannot live inside one.
On Intentic OS nothing else provides a shell, so the app draws what a person at the machine expects of an operating
system (a system bar over every sandbox, a Space per sandbox; the editor's `shell/os/`, the
[os-image README](../../_hosts/os-image/README.md)), and since its users are everybody, not only developers, nothing on
screen says sway, bootc or polkit (2026-10-16).

A sandbox draws windows on the physical screen only once the owner lets it, and the compositor withholds every power
that would let it read or drive anything else. Its windows wear an amber frame and its name and may not go fullscreen,
since that would hide both and let it imitate the system; the service that hands out the sockets serves none while it
cannot enforce that.

The desktop is a Space of its own (Super+D, or a press in the screen's top-left corner, `features/home/osDesktop.ts`):
the wallpaper alone under the bar, with no rail, no page and no chat, since the rail belongs only to a place gone into
(2026-12-04, the owner: from This computer there was no way back to the wallpaper). The corner is the bar's edge before
its first mark, drawn as nothing until the pointer is on it, as the sliver at the end of Windows' taskbar is; the
lotus that was the desktop's press until then read as an app's mark that opened no app. Going into This computer or a
sandbox opens nothing in it yet: its Space shows its rail over the same wallpaper, and the reader picks from the rail
what to open (2026-12-04, the owner). A press on the place already open opens its own page, a sandbox's settings or
This computer's Devices.

A press on one of the bar's signs (the network, the sound, the battery, a staged update) opens a small panel right
under it rather than This computer's page (2026-12-06, the owner: managing the wired network or the sound "should not
be opening a full-screen view", a neat overlay instead, as omarchy does; the account keeps its own panel). The page that
draws the bar is remote content that can change no setting, so the app draws the panel in a window of its own bundle
([os_panel.rs](../../_editor/desktop-app/src-tauri/src/windows/os_panel.rs), [`src/osPanel`](../../_editor/desktop-app/src/osPanel)),
kept alive between presses and put under the sign through sway's IPC. Each panel answers what its sign's reader came
for and changes it there: the networks in reach to join or forget and Wi-Fi on or off (This computer's own Network
card, drawn bare), the volume, mute and the speaker it plays on (the Sound card, likewise), the battery's level and
whether it charges, and the restart into the waiting update with what it does to the sandboxes. Escape, a press
anywhere else, or the same sign again put it away, and the sign is lit while its panel is up. A system dialog would take
the focus and put the panel away, so nothing in one asks through a dialog: the restart's press is the yes.

There is no web browser on the screen (2026-12-05). Chromium was the desktop edition's largest package (440 MB of the
1.5 GB the edition added to the server image), there for the owner's own browsing and for what the app hands a browser.
A link out of the app now opens on the app's own link card, a small window over the app with the page's title and
address, Back and Close ([link_card.rs](../../_editor/desktop-app/src-tauri/src/windows/link_card.rs)); it downloads
nothing and opens a popup in its own place. Signing in on this screen is by emailed code (or a passkey): Google refuses
to sign in inside an embedded webview, and there is no browser to hand that sign-in to.

With no internet the app shows its own copy of the editor and reaches each sandbox on its loopback port with a session
the machine mints through `docker exec`. The daemon accepts that because whoever holds the machine is root over the
container already, but only on a request netd marked as arriving on the loopback port, and only for a week: the token
sits in the machine's caches, and a copy of it must be worth nothing anywhere else.

The risk is the renderer: Tauri on Linux is WebKitGTK, which trails Chromium (WebTransport, WebGPU, codecs). The app
reaches the OS only through `ic os … --json`, the same verbs the steward's device tools run, so a person and the
steward change the machine the same way ([host interface](../../_hosts/README.md#settings)), and moving the shell onto
a Chromium kiosk later means a loopback service in front of those verbs, not a rewrite.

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
  still takes the links they used (`intentic://shell?open=sandbox&id=…&app=…[&view=…]`; setup_link.rs).
  The editor runs extensions for the open sandbox only, so such an app opens in its own sandbox's Space; drawing it over
  another needs the extension host to run a view for a sandbox other than the open one.
- A sign-in the app starts by itself on this screen (a folder's setup, a repair, an `intentic://` link asking for one)
  opens the platform's `/desktop-auth` page on the link card, which cannot tell it is there and still offers Google,
  whose sign-in refuses the card; its emailed-code link is the way through, untried on a real screen.
- The link card has not been opened on a real Intentic OS screen yet: its tests are the app's own.
- The bar's panels were looked at only in a browser, with the app's IPC answered from a fixture. What puts one under
  its sign is unverified on a screen: sway showing it from its scratchpad and moving it in one command, a floating
  window keeping its top-left as the page resizes it, and the focus loss that puts it away.
- A microVM sandbox's windows: waypipe over vsock would carry its Wayland socket across the VM boundary.
- Agent-built sites in the offline face: netd already routes preview hosts on the loopback port, but the editor builds
  preview addresses from the public zone.
- X11-only programs on the physical screen: `on-screen --x11` needs `xwayland-satellite`, which the sandbox image's
  distribution does not package yet.
