# remoted

`intentic-remoted`, the daemon on one of the owner's computers that serves people's terminals and screens to the editor, and the computer's sound and cameras to the sandbox itself, over an uplink it dials to each sandbox that turned remote access, hearing or seeing on.

```mermaid
flowchart LR
    agent["intentic-machine<br/>device/remote/"] -->|"starts or adopts it, writes remoted.json"| remoted(["intentic-remoted"])
    remoted -->|"status and log lines<br/>over the control endpoint"| agent
    remoted -->|"wss …/system/device-uplink<br/>one yamux session per sandbox"| netd["Sandbox's netd"]
    netd -->|"a stream per viewer or daemon call<br/>HTTP/1.1 on each"| remoted
    editor["Editor terminal"] -->|"/system/device-terminal/&lt;device&gt;/&lt;session&gt;"| netd
    remoted --> pty["ConPTY / openpty<br/>pwsh, cmd, wsl.exe -d, login shell"]
```

One process per computer environment, beside that environment's machine agent: the Windows side of a PC, a Linux
machine, and each WSL distro that runs an agent of its own, whose remoted is a Linux one serving native Linux shells
there. The machine agent starts it only while some link's remote switch is on, and it serves one uplink per linked
sandbox, each with that sandbox's own token, key and switches, and its own terminals: one sandbox cannot list, open or
end another's.

(2026-11-20) Each connection is served by its own remoted, and the sandbox decides it
([`remote-environments.ts`](../../_sandbox/sandbox/src/hosts/remote/remote-environments.ts)): a terminal opened on a
distro's row is that distro's own remoted's `native` shell, and the screen is the Windows side's alone (a distro's
connection offers none). The Windows side's remoted still lists `wsl:<distro>` for every distro `wsl.exe` can enter;
the sandbox leaves out and refuses there every distro with a connection of its own, so `wsl.exe -d` serves only a distro
with no agent. Rejected: the Windows side's remoted as the only one on a PC, reaching each distro through `wsl.exe -d`;
a distro with its own agent would have had two remoteds offering its shell.

## Command line, configuration, status

`intentic-remoted run --config <file> [--control <endpoint> | --parent-stdin] [--sandbox-url <url> --device <name>]`;
`intentic-remoted control-protocol` prints the control protocols it speaks (`{protocol, accepts}`); `intentic-remoted version`
prints the bare version (`0.0.0` from source, the release's when `build-remoted.sh --version` stamped it through
`INTENTIC_REMOTED_VERSION`). On Windows, `intentic-remoted service status|install|uninstall` manages the lock screen
and admin prompts service and `desktop-helper` is that service's helper (below, "The lock screen and admin prompts").
On Linux, `intentic-remoted encoder-probe <nvenc|vaapi|vaapi-vpp>` is one hardware encoder's self-test, which remoted
runs in a child process of its own (below, "Encoders"), its answer one JSON line.

- **`--config`** is JSON the agent writes 0600 by rename, read again as the system says it changed
  ([`src/config.rs`](src/config.rs), [`src/file_watch.rs`](src/file_watch.rs): inotify on Linux, `ReadDirectoryChangesW`
  on Windows, on the file's directory so a rename into place is seen; every 500 ms only where no watch can be had), so a
  switch reaches remoted inside the 2 s the agent promises without a restart:
  `{ paused, notBefore, uplinks: [{ id, url, device, uplinkToken, mediaKey, allow: {view, control, terminal,
  hearOutput, hearMic, seeCamera}, generation, iceServers? }] }`. `url` is the sandbox's daemon base (loopback when it runs on this computer); `mediaKey`
  is base64url and tokens are checked under its decoded bytes. `iceServers` are the sandbox's ICE server URLs
  (`stun:host:port`), written by an agent that advertises `remote-ice`; absent, screens offer host candidates only. A file that does not parse leaves the last good one standing, said
  once. With `--sandbox-url` and `--device` the file holds one uplink's fields at its top level instead (by hand, tests).
- **`--control <endpoint>`** (2026-11-24): how the agent starts it now, so it outlives the agent and the next one adopts
  it (below, "Outliving the agent").
- **`--parent-stdin`**: remoted ends when stdin ends. An agent holds the pipe, so remoted never outlives it, on Windows
  included, where a killed parent takes no child with it. Its terminals end with it. How an agent from before
  `--control` starts it, and how today's agent starts it before anyone signed in on Windows (that remoted has no desktop,
  so it ends at the sign-in's handover rather than being adopted by the session's agent).
- **What changes do.** An uplink's terminal switch turned off ends that uplink's terminals (each viewer told why) and
  refuses new ones; its view switch turned off closes its screens' sockets, its control switch turned off leaves them
  watching; an uplink removed is closed and its terminals ended; `notBefore` moving drops every person's socket
  and refuses every token minted before it (`intentic-machine remote end`); `paused` (the person's pause hotkey) drops
  everyone's typing and closes every capture of the computer's sound and stops every camera until it lifts. A hearing
  switch turned off ends that uplink's streams of what it covered within a second, each with `end {reason: "revoked"}`
  (below, "Sound"), and `seeCamera` turned off its camera streams the same way (below, "Cameras"). What stays allowed
  keeps running.
- **Status**: one JSON line on stdout (and to the adopting agent) at start and on every change ([`src/status.rs`](src/status.rs)):
  `{type: "status", version, pid, uplinks: [{id, state, generation, since, error?}], people: [{uplink, kind, session,
  readOnly, since}], terminals, environments, monitors, paused, listening: [{source, label, since, readers: [{uplink,
  since}]}], watching: [{camera, label, since, readers: [{uplink, since}]}]}`; `listening` is each capture of the
  computer's sound running and `watching` each camera being captured, which the agent shows the person at the computer
  and audits. `state` is `connecting`, `up`, `down`, `withdrawn` or
  `refused`; `generation` is the config's for that state, so the agent waits for `up` at the generation it just wrote.
  The log goes to stderr (`RUST_LOG`, default `info`), in castd's format; under `--control`, also to the adopting agent.

## Outliving the agent

(2026-11-24, [`src/control.rs`](src/control.rs)) The agent restarts on every upgrade, at a watchdog kill and after a
crash; a remoted tied to it ended every person's terminal and the programs in it each time. Started with `--control`,
remoted is the agent's no longer:

- **One per environment.** It holds `remoted.lock` beside its config locked for its life (the system lets go when it
  ends, however it ends) and writes `remoted.pid` beside it (`{pid, protocol, accepts, build, control, startedAt}`),
  removed when it ends gracefully. A second remoted waits 5 s for the lock and exits 3. Only the lock's holder touches the
  endpoint's name: a socket left at the path is a dead remoted's (its lock is free), and is replaced, never removed on
  the way out.
- **The endpoint is the owner's alone**: a Unix socket made 0600 whose peer must run as the same user, or a named pipe
  whose access list names this process's user alone and which refuses remote clients. The agent names it
  (`remoted.sock` beside its state, or `\\.\pipe\intentic-remoted-control-<hash of the state directory>`).
- **The protocol**, lines of JSON: every connection is greeted with `{type: "hello", protocol, accepts, build, pid,
  startedAt}`; `{type: "adopt", protocol}` with a protocol `accepts` lists makes the connection the adopter, which then
  gets every status line and `{type: "log", line}` for each log record (a newer adopter replaces it: `{type:
  "replaced"}`); another protocol is `{type: "refused", reason}`; `{type: "stop"}` ends remoted as a signal does
  (`{type: "stopping"}`, its terminals ended). Unknown types are ignored. The hello and `stop` keep their shape in every
  protocol, so any agent can tell what it found and ask one it cannot adopt to leave. `PROTOCOL` moves when a message's
  meaning changes, and the one it replaces stays in `PREVIOUS_PROTOCOLS` (and the agent's list) while it is still
  spoken: [`_tools/checks/remoted-protocol.mjs`](../../_tools/checks/remoted-protocol.mjs) fails a change that drops
  main's, or where remoted and the agent disagree.
- **Unadopted**, it leaves after 60 s with no terminal and nobody connected, and after 10 minutes whatever is open:
  an agent restarting is back within seconds, and one gone longer is not showing the person at the computer who is
  connected, nor passing their pause on. So orphans do not pile up, and uninstall asks it to stop over the endpoint.
- **What the agent does with what it finds** is the machine agent's README's ("The supervisor"): adopt it when a
  protocol is shared, replace it when none is, and after an upgrade keep the older build while anything is open on it
  and replace it once nothing is. Replacing ends its terminals; adopting ends none.

## The uplink

([`src/uplink.rs`](src/uplink.rs)) `GET <url>/system/device-uplink` upgraded to a WebSocket with `authorization: Bearer
<uplinkToken>` and `x-intentic-device: <device>`; its binary messages carry one yamux session, exactly the ingress
tunnel's carrier: the tunnel crate's `pump` (`Liveness::Listens`, since netd pings every 15 s; either end drops a peer
silent 45 s) and `mux::server`. netd opens a stream per viewer and per daemon call and remoted serves each as one
HTTP/1.1 connection ([`src/http.rs`](src/http.rs)); remoted opens none. TLS is rustls on aws-lc-rs, offering the hybrid
post-quantum X25519MLKEM768 key exchange first, trusting the bundled Mozilla roots and this computer's own store
(2026-12-01: ring before it has no ML-KEM, and aws-lc builds under cargo-xwin without cmake or NASM after all;
[_shared/relay](../../_shared/relay/README.md) says why).

- A drop is dialled again after 1 s, doubling to 30 s with a fifth of jitter, from the start again after an uplink that
  held 30 s: a sandbox restarting is back within one or two tries. A newer uplink of the same device closing this one
  (4001) is a drop like any other.
- The sandbox withdrawing it (4003) stops the dialling until the agent starts it again, which moves its `generation`.
- 401 or 403 on the upgrade (a token or a device the sandbox does not know) is `refused`, tried again on a backoff up to
  5 minutes, and at once when the agent writes a new token.
- A changed `url`, token or device closes a held uplink (1000) and dials again; a changed switch does not.

## What is served on a stream

| Route | Answer |
|---|---|
| `GET /health` | `{ok, version}` |
| `GET /info` | `{version, features, monitors, environments, encoders, screen, audio, camera, allow, paused}`. `environments` lists `native` and the Windows PC's `wsl:<distro>` entries except Docker Desktop's own. `screen` describes how to reach the screens. `audio` and `camera` say whether this build can hear sound and see cameras here. |
| `POST /terminals` | `{session, environment?, shell?, container?, cwd?, cols?, rows?}` → 201 `{session, title, environment, createdAt, viewers}`. 400 (invalid session, environment, shell or container, or Docker unavailable), 403 (terminal switch off), 409 (name taken), 429 (16 per uplink, 64 in all), 500 (the program did not start) |
| `GET /terminals` | the uplink's terminals, oldest first |
| `DELETE /terminals/<session>` | `{ok: true}`, or 404 |
| `POST /viewers/drop[?read_write=1]` | castd's drop for this uplink: closes its viewers with 4001 (only those that can type) and refuses tokens minted before now; `{dropped: n}` |
| `GET /stats` | `{uptimeS, terminals, viewers, screens: [{monitor, viewers, encoder, capture?}], uplinks}`; `encoder` is what the screen's current picture is encoded with (`nvenc`, `mf`, `openh264`, …); on Windows `capture` is `{via, blocked?, reason?, error?, since}`: duplication (`dxgi`), the service's helper (`helper`), `gdi`, or a `placeholder`, and why |
| `GET /screenshot/<session>` | a running screen's picture as its viewers get it (a placeholder included), PNG; 403 viewing switched off, 404 not running (a screenshot opens no screen) |
| `GET /terminal/<session>?token=…` | a viewer's terminal socket (below); 401 without a token, 403 refused |
| `GET /media/<session>?token=…` | a viewer's media socket on `screen-<monitor id>` (below); 401 without a token, 403 refused or viewing switched off, 404 no such screen |
| `GET /audio/sources` | `{sources: [{id, kind, label, endpoint?, isDefault?, pid?, process?, available, granted, reason?, listeners}]}`: `output`, `mic`, each output and microphone (`output:<endpoint>`, `mic:<endpoint>`, with `isDefault`), and with `hearOutput` on each program with sound (`app:<pid>`) |
| `GET /audio/stream?source=<id>[&channels=1\|2][&exclude=<pid>]` | 200 and a body of audio frames until either end closes (below, "Sound"); 400 a bad `channels` or `exclude`, 403 `{error, switch}` its switch off, 404 no such source, 501 not on this platform (`exclude` on Linux, process loopback before Windows 10 2004), 503 the capture would not open |
| `GET /camera/list` | `{cameras: [{id, label, kind, facing, available, granted, reason?, formats?, controls?, watchers}]}`; formats and controls only with `seeCamera` on |
| `GET /camera/stream?camera=<id>[&width=W][&height=H][&fps=N][&quality=Q]` | 200 and a body of camera frames until either end closes (below, "Cameras"); 400 a bad number, 403 `{error, switch}` `seeCamera` off, 404 no such camera, 409 held by a program that will not share it, 501 not on this platform, 503 it would not open (`error` says why) |
| `GET /camera/snapshot?camera=<id>[&width=W][&height=H][&quality=Q]` | 200 `image/jpeg`, one settled frame, `x-intentic-captured: <monoNs> <wallMs>`; 400, 403, 404, 409, 501, 503 |
| `GET /camera/controls?camera=<id>` | `{controls}` as they stand, read without starting the camera; 403, 404, 501, 503 |
| `POST /camera/controls?camera=<id>` | `{set: {<control>: <value> \| "auto"}}`, applied in order, all or none → `{controls}`; 400 `{error, control}` (nothing changed), 403, 404, 501, 503 |

The daemon's calls carry no token: the uplink is the sandbox's alone, and netd puts only viewer paths
(`/terminal/…`, `/media/…`) down it for a browser.

## Terminals

([`crates/terminals/`](crates/terminals), a crate of its own that the desktop app builds too for the Terminal on This
computer, which has no sandbox and no uplink; [`src/term/`](src/term) carries one over a viewer's socket) Shells on a
pseudo-terminal through portable-pty (wezterm's, MIT): ConPTY on Windows, openpty elsewhere. On Windows `pwsh` where it is installed (on PATH or under Program Files), else Windows PowerShell; `cmd` and
`powershell` when asked for; `wsl.exe -d <distro> --cd <cwd or ~>` for `wsl:<distro>`. On Linux the user's login shell
(`$SHELL`, else the password database, run as `-bash`), or a shell `/etc/shells` lists when asked for by name, with
`TERM=xterm-256color`. A terminal outlives every viewer and the uplink dropping, for as long as remoted runs, which under
`--control` includes the machine agent restarting (above).

- **Container shells** (`container-terminal` in `GET /info`'s `features`) take a Docker name matching
  `^[A-Za-z0-9][A-Za-z0-9_.-]{0,254}$` in `container` and refuse a simultaneous `shell`. The pseudo-terminal runs
  `docker exec -it` with `TERM=xterm-256color` and `COLORTERM=truecolor`, passing the name as one argument. The
  container's `sh` starts bash if installed, otherwise sh. Windows uses `docker.exe` on the native side and
  `wsl.exe -d <distro> -- docker` for a distro. A missing Docker CLI refuses the open. The container name is the
  initial title and the working directory is the container's default.
- **The socket is netd's terminal protocol exactly**: browser-wire's `TerminalClientMessage` in, `TerminalServerMessage`
  and the pane's bytes as binary messages out, `cols`, `rows`, `away=1` and `deflate=1` in the query, `ping`/`pong`, 45 s
  and 90 s silence rules, so the editor's terminal client opens one unchanged but for its URL. It also takes
  `{"type":"token","token":"…"}`: a fresh token keeping the socket's own access moves its expiry on, and `kill`, and
  sends `foreground` (2026-12-07, both below), which netd's own terminal does not.
- **Tokens** are castd's format ([`src/token.rs`](src/token.rs), castd's test vector holds the two equal) with `s =
  terminal/<session>`, signed under the uplink's media key; `ro: true` makes a watcher, whose typing is dropped and whose
  size bounds nothing. A socket outlives its newest token by `MEDIA_TOKEN_GRACE_SECONDS` (600 s) and is then closed with
  4002; a drop closes it with 4001. A debug build reads a shorter grace from `INTENTIC_REMOTED_TOKEN_GRACE_MS`, which the
  end-to-end test ("Measured end to end") uses to see a socket closed for its token and another kept by a fresh one.
- **One hub per terminal** ([`session.rs`](crates/terminals/src/session.rs)), a single task, so a joining viewer's snapshot
  is cut exactly where its live output resumes. The grid is netd's rule: the per-axis minimum over the viewers in sight
  that may type, recomputed on join, resize, `away` and leave, applied to the pseudo-terminal only when it changes; with
  none in sight it stays. A viewer 1 MiB behind drops its backlog and, once its socket drained, is drawn a fresh snapshot.
- **The screen is kept by vt100** ([`screen.rs`](crates/terminals/src/screen.rs)), 5,000 lines of history: a snapshot is a
  reset, the history scrolled into the viewer's scrollback, the screen, the cursor and the input modes (an alternate
  screen as the alternate screen). remoted is the terminal the program talks to: it answers the status and cursor-position
  queries (`ESC[5n`, `ESC[6n`) itself and keeps them from the viewers, so the answer is typed once however many watch.
  (2026-11-20) ConPTY asks for the cursor position as it starts (portable-pty opens it with
  `PSEUDOCONSOLE_INHERIT_CURSOR`) and holds the program's output until it is answered, so a terminal created before any
  viewer attached would otherwise hang. vt100 was chosen over alacritty_terminal for its formatted-redraw output, which is
  the snapshot; the cost is that a scroll region and the title are not re-sent.
- A program's exit ends the terminal, its viewers sent `exit` with its code; output still on its way is waited for until
  the pseudo-terminal is quiet 200 ms, 2 s at most (a ConPTY reader ends only once the pseudo-console is closed).
- **What runs in front** ([`procs.rs`](crates/terminals/src/procs.rs)): the hub reads the terminal's foreground
  process group (`tcgetpgrp` on the pseudo-terminal) 100 ms after output arrives and every second while anyone watches,
  never with nobody attached. When it is not the shell's own group, browser-wire's `{"type":"foreground","command"}`
  names its leader (`/proc/<pgid>/comm`, or a member's once the leader has exited); at the prompt `command` is absent.
  Sent to every viewer, watchers included, when it changes, and to each viewer as it joins, after its snapshot. Windows
  has no foreground group, so there it is the newest child the shell started that is still on its console
  ([`consoles.rs`](crates/terminals/src/consoles.rs), 2026-12-22): a program with a window of its own, which gives the
  prompt back at once, is not counted. A shell inside a WSL distro is seen as `wsl.exe` alone; what it runs is asked of the
  distro (`busy_in`), which the desktop app does before it quits. macOS, not a platform remoted ships for, not yet.
- **Force quit** (`{"type":"kill"}`): on Linux SIGKILL to the foreground group and to every process of the shell's
  session descending from one of its members (a worker that made a group of its own), read before anything is
  signalled, since a killed parent's children are init's at once; the shell is spared. From a viewer that may type
  only: a watcher's is dropped as its typing is, and so is anyone's while typing is paused or switched off. Nothing at
  the prompt. On Windows the program in front is ended with every process it started.
- **A terminal ended ends what its shell started** (Linux): deleted, its switch turned off, its uplink removed or
  remoted stopping, every process of the shell's kernel session (the shell is a session leader, so its pid is the
  session's id) is sent SIGTERM alongside the shell's SIGHUP (a stopped one SIGCONT too, so it hears it), and whatever
  is left 3 s later SIGKILL. On a thread of its own, so the viewers' `exit` comes as soon as before. remoted stopping
  waits for it within its 2 s end and kills what is left then, since the agent kills a remoted still running 3 s after
  asking it to leave. A process that left with a `setsid` of its own (a daemon) is spared, and a shell ending by itself
  (`exit`) ends nothing more than it did. Windows: unchanged, closing the pseudo-console ends its console's processes.

(2026-12-07) Why the last three: after a Ctrl+C the editor could not tell whether the program had stopped, closing a tab
left processes running, and a program slow to honour Ctrl+C could not be forced. portable-pty's kill is a SIGHUP to the
shell alone, and the kernel then hangs up only the foreground group, so background jobs (`cmd &`), a dev server whose
launcher had exited and turbo's workers outlived the tab. The editor's "Stopping…", Force quit and undoable close read
`foreground` and send `kill`. Rejected: killing only the foreground group (a worker in a group of its own survives),
and only the shell's process group on close (every background job is a group of its own).

(2026-11-20) Rejected: one remoted per sandbox link (the design's `--sandbox-url` alone). A PC is linked to many
sandboxes, and two daemons would each hold the screen and its input in phase 2; one process with an uplink per link keeps
one owner of both. Rejected: building the tunnel's WebSocket and yamux plumbing again; the tunnel crate is depended on
by path, which brings quinn into the binary (about a megabyte) in exchange for netd's own liveness rules.

## Measured

`cargo test --test terminal -- --ignored --nocapture measure` against release builds (the Windows one from
`build-remoted.sh`; the Linux one glibc, where the shipped one was static musl until 2026-11-21), named to the suite through
`CARGO_BIN_EXE_intentic-remoted`, with a fake sandbox on loopback; keystroke echo is the round
trip through both yamux ends, the hub and the shell. 2026-11-20:

| | Windows 11, ConPTY, pwsh 7 (omen) | Linux, `/bin/sh` (Debian 13, z440) |
|---|---|---|
| uplink up after start | 69 ms | 53 ms |
| shell at its prompt after the create | 0.46 s | 8 ms |
| keystroke to its echo, median / p90 / worst of 20 | 15.7 / 16.2 / 28 ms | 0.70 / 0.76 / 0.90 ms |
| 20,000 lines printed and drawn | 3.4 s (`1..20000`) | 0.11 s (`seq`) |
| a second viewer drawn the screen and its 5,000 lines of history | 19 ms | 42 ms |

The Windows echo is ConPTY's own frame pacing (it renders about every 16 ms), and the long print is pwsh writing through
it; neither is remoted's. A `wsl:archlinux` terminal opened from the Windows side and answered in 1.3 s (debug build).
The release binaries are 4.8 MB (Windows, C runtime linked in) and 4.5 MB (Linux, glibc).

### Measured end to end

(2026-11-20) The whole path a person's keystroke takes, on the real binaries:
[`remote-terminal-netd.integration.test.ts`](../../_sandbox/sandbox/src/hosts/remote/remote-terminal-netd.integration.test.ts)
in the sandbox package starts the real netd and this remoted (debug builds), registers the device over netd's control
socket as the daemon does, opens a viewer's WebSocket at `/system/device-terminal/<device>/<session>` on netd's daemon
port, and times each keystroke from the WebSocket send to its echo arriving back: browser socket → netd → the yamux
uplink → remoted's hub → the pseudo-terminal (bash) and back, on loopback. Measured in an Intentic sandbox container
(Linux under WSL2 on rog), four runs of 20 keys each: median 0.51-0.68 ms, p90 0.62-1.03 ms, worst 1.21 ms. A typed
command's output arrives about 1 ms after its Enter. An uplink was up about 0.5 s after its config was rewritten, which
was remoted's half-second re-read of the file; since 2026-12-07 the system tells remoted of the rewrite instead (not
measured again). A remoted started fresh reads it at once (69 / 53 ms above). The test also
runs in CI's netd-check job, which builds both binaries.

## Screens

([`src/media/`](src/media)) A person's view of one of this computer's monitors is browser-wire's media socket on
`/media/screen-<monitor id>`, message for message what castd serves for a sandbox window, from the same engine:
[cast-core](../../_sandbox/castd/crates/cast-core) does the capture loop, the shared encoder, rate control, paint-over,
the per-viewer flow and the peer connections, and a platform ([`media/platform.rs`](src/media/platform.rs)) brings
the monitors, the capture, the encoders and the input. Windows' is [`media/windows.rs`](src/media/windows.rs) on
[cast-win](../../_sandbox/castd/crates/cast-win) (DXGI capture, NVENC and Media Foundation encoders, SendInput,
WASAPI), whose README holds its measurements; Linux's is below.

- **One pipeline per monitor**, shared by every viewer of every uplink: opened on the first viewer, stopped 10 s after
  the last left (a reload rejoins it warm), and ended alone when its capture fails for good: its viewers are closed
  with 1011 and the reason, the next viewer opens it again, and remoted, its terminals and its other screens go on.
- **Who may do what**: the token's `s` is `media/<session>` under the uplink's key, as a terminal's; `allow.view` opens
  the socket, `allow.control` and the person's pause gate input (a viewer without them is a watcher); the socket is a
  person in the status line (`view` or `control`), and a drop or the view switch going off closes it with 4001.
- **Exact pictures**: a screen that has stood still comes to the person as its own pixels, over the video track they
  watch it on (since 2026-12-22; castd's README, "Exact pictures across a network"), so small and coloured text is as
  sharp as on the computer itself. Photographs and moving parts stay the video's.
- **Peer connections**: one UDP port for every screen, full ICE (cast-core's `rtc`, `Ice::Full`), started on the first
  viewer with the STUN servers the uplinks that allow viewing name (`iceServers`); with none named, host candidates
  only. The socket carries everything when no direct path opens. `INTENTIC_REMOTED_NO_RTC` turns peers off.
- **Windows' `/info`**: `screen` is `{mode: "dxgi", encoders, audio, session, secureDesktop, capture}`: `session` is
  what Windows says now (`locked`, `inputDesktop` (null: a secure desktop this process may not open), `display`
  `on`/`off`/`dimmed`, `console` and `session`, `connected`, `remote`, `idleMs`), `secureDesktop` is the service's
  status (below) and whether this remoted reaches its helper (`connected`), `capture` each screen's status by monitor.
  Remoted caches the active monitor list for one second. If a monitor disappears, the editor opens the primary
  active monitor at its next status refresh and returns to the selected monitor when it becomes active again.
  When no displays are active, `screen.reason` explains that a virtual display can provide a screen with the lid closed.
- **Encoders** (Linux, [`encoders.rs`](src/media/linux/encoders.rs)): NVENC where an NVIDIA driver passes castd's
  self-test, then VA-API's (Intel, AMD, and D3D12 on WSL2; cast-core's `vaapi`), then the software encoder: openh264
  (BSD) in the default build, x264 (GPL) only behind the `x264` feature, for comparisons. Both hardware encoders'
  libraries are opened at run time, so the one binary runs with or without them. Each self-test runs once as remoted
  starts, in a child process (`encoder-probe`): a GPU driver may crash instead of failing (Mesa's d3d12 driver does,
  in its video processor and without a packed header), and a crash then costs that encoder (`the GPU driver crashed in
  the self-test (signal 11)`), not remoted. Every encoder that passed is tried in that order when a screen opens (a
  driver out of sessions), before openh264 takes the picture. `/info`'s `screen.encoders` says why each one is or is
  not used; `INTENTIC_REMOTED_ENCODER=software` leaves hardware out, `nvenc` or `vaapi` tries that one alone, and
  `CAST_VAAPI_VPP=1` gives VA-API BGRA to convert on the GPU (off: below, "Measured (Linux)").

### Linux

([`src/media/linux/`](src/media/linux)) Looked at again every 3 s; `/info`'s `screen.mode` says which case applies:

- **`x11`, a person's X11 session.** remoted is usually started without `DISPLAY` or `XAUTHORITY` (a systemd service,
  the agent at boot), so it reads them from the session's own processes ([`session.rs`](src/media/linux/session.rs)):
  those of its own user, or everyone's when it runs as root, the busiest session winning, GDM's and the home's cookie
  file when they name none. Every monitor RandR 1.5 lists is a screen (`screen-DP-1`), the X screen cropped to it,
  captured with MIT-SHM GetImage and XDamage, typed into with XTEST at the monitor's origin; the cookie is handed to
  cast-x11 (`connect::set_authority`) rather than set in the environment under running threads. The person's pointer
  stays drawn on their display, and the clipboard goes both ways. An Xvfb taken for a session and read in place (its
  `-shmem` framebuffer) has its pointer hidden by the capture, which would otherwise read it in the picture.
- **`wayland`, a Wayland session (GNOME, KDE, wlroots)** ([`wayland/`](src/media/linux/wayland)). Xwayland's root
  shows only X clients, so the screen comes through the desktop portal on the session's bus (the session's own
  `DBUS_SESSION_BUS_ADDRESS`, else `$XDG_RUNTIME_DIR/bus`): one screen, `screen-wayland`, the monitor the person
  picks in the portal's dialog.
  - **Consent.** A viewer's open starts a RemoteDesktop session with a screen cast in it (`SelectDevices` keyboard and
    pointer, `SelectSources` one monitor, cursor as metadata, `Start`) with `persist_mode` 2. Without a restore token
    the portal asks the person at the computer; the open answers within 4 s that they are being asked, and `/info`'s
    `screen.consent` is `pending` (with `reason`), then `granted`; `refused` (not asked again for a minute, the
    viewer's error counting down), or `failed` (no portal, no ScreenCast: asked again on the next open). The restore
    token the portal hands back is kept 0600 in `$XDG_STATE_HOME/intentic-remoted/portal-restore-token` (else
    `~/.local/state/…`), rewritten after every start; `remembered` means one is kept and the next open will not ask.
    A token the portal no longer honours asks once more. Where the portal has no RemoteDesktop (wlroots), a screen
    cast alone, which leaves every viewer watching.
  - **The picture** ([`pipewire.rs`](src/media/linux/wayland/pipewire.rs)): `OpenPipeWireRemote`'s fd, a stream of
    32-bit RGB in shared memory (MemFd or MemPtr), converted to BGRX where the compositor sends another order, the
    compositor's damage list used where it sends one and otherwise row runs that differ from the last picture. The
    cursor is metadata: its shape and position go to viewers (`cursor`, `pointer`), never into the picture.
  - **Input** ([`input.rs`](src/media/linux/wayland/input.rs)): pointer motion in the stream's logical coordinates
    (`NotifyPointerMotionAbsolute`, scaled from picture pixels on a scaled monitor), buttons as evdev codes, wheel
    notches (`NotifyPointerAxisDiscrete`, 120 picture pixels a notch as on X11), and keys by the viewer's physical
    `code` (`NotifyKeyboardKeycode`, [`keycodes.rs`](src/media/linux/wayland/keycodes.rs)), so the person's own
    layout applies; a key with no physical code, an AltGr character and an IME's text go by keysym. Mutter (GNOME 48)
    drops a remote desktop session's first key event, so a `KEY_UNKNOWN` press, which types nothing, goes first.
  - The portal session ends with the screen (its last viewer gone 10 s), which takes GNOME's "sharing" indicator off
    the person's screen; stopping the share from that indicator ends the screen (`the screen cast ended`) and the next
    viewer's open restores it with the token. Not wired yet: the clipboard (the portal's Clipboard interface) and more
    than one monitor. remoted must run as the session's user: a session bus takes no other uid.
- **`virtual`, no display at all** ([`desktop.rs`](src/media/linux/desktop.rs)). The first viewer starts an X
  server (Xvfb `-shmem`, or Xorg with the dummy driver where Xvfb is absent) at 3840x2160, sized down to 1920x1080 and
  then to the driving viewer's box through RandR, and on it the desktop session installed (Xfce first; GNOME and KDE
  last, since they want OpenGL), else a window manager there is, as remoted's user, with a cookie of its own in
  `$XDG_RUNTIME_DIR/intentic-remoted`. It is captured in place from Xvfb's framebuffer, exactly as castd captures the
  sandbox's desktop. The desktop outlives its viewers (windows stay where they were) and ends with remoted, or when its
  session exits; a session that exits at once is an error with its last words. What is missing is named per
  distribution in `screen.missing` (`["xvfb", "xfce4"]` on Debian) and `screen.reason`; remoted installs nothing.
  Xvfb never removes its framebuffer (33 MB at this size) from memory, so remoted marks it once the server is up
  (`capture::free_with_server`) and the kernel frees it with the server, even one killed outright. Until 2026-12-22 each
  desktop that ended left its own behind until the computer restarted.

(2026-11-20) The X server and the session are started from a thread kept for the desktop's life: `PR_SET_PDEATHSIG`,
which ties them to remoted, fires when the forking *thread* ends, and tokio retires an idle blocking thread after 10 s,
which killed the desktop under its viewer on z440.

(2026-11-21) Decisions:

- **libpipewire is opened at run time**, its dozen calls and structs written out by hand from PipeWire 1.0's MIT
  headers, and SPA's PODs built and read by hand ([`pod.rs`](src/media/linux/wayland/pod.rs): libspa's builders are
  inline functions a library opened at run time does not have). Rejected: the `pipewire` crate, which needs
  libpipewire's headers to build and links it, so a computer without PipeWire would not start remoted at all. The cost
  is the layouts to keep (a test holds their sizes) and no PipeWire API newer than 0.3's stream. D-Bus is zbus, pure
  Rust, on remoted's tokio runtime.
- **Shared memory, not DMA-BUF**, for now: the compositor copies the picture to memory on its side. DMA-BUF frames
  handed to VA-API without a CPU copy need VA-API's video processor (BGRx in, NV12 out) to take them, and the only
  VA-API driver these computers have (Mesa's d3d12, WSL2) crashes in it, FFmpeg's `scale_vaapi` too; no Intel or AMD
  machine with a Wayland session was there to build it against. The same holds for X11 through DRI3.
- **No polling for WSLg.** WSLg's rootless Xwayland reports no damage on its root window, but a distro's remoted serves
  no screen (the sandbox offers a PC's screen from its Windows side, whose duplication shows WSLg's windows), so
  polling would cost a full copy and comparison a frame for a screen nobody opens.
- **The Linux release is glibc 2.28** (`build-remoted.sh`, cargo-zigbuild), linking only libc: a static musl binary
  cannot `dlopen`, so the shipped musl build never reached NVENC either (only glibc builds were measured with it).

### Measured (Linux)

`cargo test --release --test screen -- --ignored --nocapture measure`, the suite and a release remoted copied to the
computer: a fake sandbox's uplink on loopback, one viewer acking every frame as soon as it arrives, a 1920x1080
virtual desktop, 10 s of each motion. Latency is from capture to the frame's arrival at the viewer, encoding included.
2026-11-20, z440 (Debian 13, Xeon E5-1620 v4, 4 cores at 3.5 GHz, no GPU driver), openh264:

| | frames/s | kbit/s | capture to arrival, p50 / p95 | remoted CPU |
|---|---|---|---|---|
| a 400x300 box moving at 60 Hz (a window dragged) | 67 | 204–324 | 21 / 29 ms | 100% of a core |
| the whole screen repainted at 30 Hz | 50 | 1,950 | 46 / 71 ms | 160% of a core |

Frames per second count the paint-over passes that sharpen what stopped moving, hence more than the 60 Hz drawn. The
desktop started (Xvfb and openbox) and the first frame arrived 0.9 s after the socket opened.

2026-11-21, the release build (glibc 2.28) and the suite cross-built with it, 10 s of each motion, one viewer acking
every frame. "X11" is an X server remoted reads as a person's (`REMOTED_MEASURE_DISPLAY`: MIT-SHM GetImage and
XDamage), here a scratch Xvfb started without `-shmem`; "Wayland" is the portal path (`REMOTED_MEASURE_SCREEN=wayland`)
on a headless GNOME 48 (mutter 48.7, llvmpipe, PipeWire 1.4.2, xdg-desktop-portal-gnome) in a Debian 13 container on
rog, painted through its Xwayland. A Wayland frame's capture time is its arrival from PipeWire, so the compositor's
own latency is not in it, and GNOME composited at most about 43 frames a second under llvmpipe there.

| Computer | Screen | Encoder | Box dragged at 60 Hz: fps, kbit/s, p50 / p95, CPU | Whole screen at 30 Hz: fps, kbit/s, p50 / p95, CPU |
|---|---|---|---|---|
| z440 (Xeon E5-1620 v4, 4 cores) | X11 1920x1080 | openh264 | 68, 324, 21 / 27 ms, 96% | 49, 1,924, 49 / 64 ms, 153% |
| z440 | X11 2560x1440 | openh264 | 56, 201, 47 / 59 ms, 125% | 28, 2,446, 91 / 169 ms, 155% |
| radarsu-server (VM, 2 vCPUs of a Xeon E5-2667 v4) | X11 1920x1080 | openh264 | 57, 296, 35 / 71 ms, 121% | 31, 1,537, 70 / 141 ms, 148% |
| radarsu-server | X11 2560x1440 | openh264 | 40, 172, 56 / 116 ms, 125% | 20, 1,840, 97 / 190 ms, 153% |
| rog (WSL2 Arch, 16 cores, RTX 5080 Laptop) | X11 1920x1080 | NVENC | 64, 88, 7 / 20 ms, 9% | 60, 709, 20 / 24 ms, 13% |
| rog | X11 1920x1080 | VA-API (d3d12, the RTX) | 64, 85, 8 / 19 ms, 9% | 60, 712, 19 / 25 ms, 14% |
| rog | X11 1920x1080 | openh264 | 65, 318, 9 / 20 ms, 38% | 60, 2,171, 23 / 26 ms, 73% |
| rog | X11 2560x1600 (its panel) | NVENC | 65, 115, 15 / 29 ms, 13% | 60, 1,277, 29 / 33 ms, 26% |
| rog | X11 2560x1600 | VA-API (d3d12, the RTX) | 64, 112, 14 / 25 ms, 13% | 60, 1,753, 22 / 28 ms, 28% |
| rog | X11 2560x1600 | openh264 | 66, 208, 17 / 26 ms, 72% | 48, 3,425, 53 / 60 ms, 114% |
| rog (GNOME container) | Wayland 1920x1080 | openh264 | 43, 253, 6 / 8 ms, 31% | 30, 1,717, 11 / 12 ms, 37% |
| rog (GNOME container) | Wayland 2560x1440 | openh264 | 43, 179, 10 / 12 ms, 52% | 30, 2,788, 18 / 19 ms, 62% |

- **z440 has no hardware encoder to use**: its Quadro P2000 runs on nouveau, whose VA-API driver decodes only; NVENC
  needs NVIDIA's driver, which is the owner's to install. radarsu-server has neither a GPU (a virtual display only, no
  render node) nor a session. Neither has a desktop: Xvfb, xkbcomp and their libraries were unpacked from the
  distribution's own packages into a scratch folder (`apt-get download`, nothing installed), Xvfb's built-in
  `/usr/bin` for xkbcomp patched in its copy to the scratch path, and all of it removed afterwards. On both, openh264
  at 1440p and above and on 2 vCPUs is where full-screen motion stops keeping up.
- **VA-API on rog** is Mesa's d3d12 driver (Mesa 26.2.7, libva 2.24) on the RTX 5080, picked with
  `MESA_D3D12_DEFAULT_ADAPTER_NAME=NVIDIA`: on the Intel iGPU, which it picks by default, the driver encodes nothing
  (FFmpeg's `h264_vaapi` neither), and remoted's probe says so and leaves it out. Its video processor crashes (so does
  FFmpeg's `scale_vaapi`), which is why BGRA in is off by default. No Intel (iHD) or AMD (radeonsi) driver was
  reachable: those are the encoders VA-API is for, and they are not measured.
- **The portal on GNOME 48**: the first open asked (the "Remote Desktop" dialog, "Remember This Selection" ticked,
  "Allow Remote Interaction" off until the person turns it on); once allowed, every later open (gnome-shell restarted
  in between, at another size, included) was granted without a dialog, the first frame 140–220 ms after the socket
  opened. `wayland_input` (ignored, run by hand) moved the session's pointer (its position came back in the cursor
  metadata), clicked and typed `a`, `1` and Enter into an X window there. KDE and wlroots portals were not tried. z440 has neither Xvfb nor
a desktop, which `/info` said (`missing: ["xvfb", "xfce4"]`); for the measurement a Debian 13 Xvfb, xkbcomp and
openbox with the libraries z440 lacks were copied into a scratch directory and used through `PATH` (xkbcomp through an
overlay in a private mount namespace, Xvfb looking for it in /usr/bin only). On rog's Arch WSL (an
NVIDIA laptop GPU through WSL's driver) NVENC passed remoted's self-test in 2.5 s and a 2560x1600 screen opened on it;
no throughput was measured there, since WSLg's rootless Xwayland reports no damage on its root window.

## Sound

(2026-12-01) The sandbox itself, never a person, hears this computer: what it plays (`output`), its microphone (`mic`),
or one program's sound (`app:<pid>`, the program's process tree), to transcribe a call for example. `output` and `mic`
follow the default devices; each output and microphone is also a source of its own, `output:<endpoint>` and
`mic:<endpoint>` (2026-12-02: rog has Speakers and Headphones and two microphones, and the default alone reached one of
each), listed with whether it is the default now. An endpoint id is the device's name slugged, then six hex digits of a
SHA-256 of the OS's id for it (Windows' endpoint id, the Pulse sink's or source's name), stable across restarts, as
`mic:microphone-array-realtek-r-audio-3f2a1c` ([`src/audio/endpoint.rs`](src/audio/endpoint.rs)). The two `/audio`
routes are the daemon's own calls, like `/info`, held to the uplink's `hearOutput` (every output and the programs) and
`hearMic` (every microphone) switches; [`schemas/device-audio.ts`](../../_shared/sandbox-contract/src/schemas/device-audio.ts) is their contract and
holds the frames' test vector, which `src/audio/wire.rs`'s tests reproduce byte for byte.

- **One capture per source, shared** ([`src/audio/mod.rs`](src/audio/mod.rs)): opened on the computer when the first
  stream of it is read, closed as the last ends, whichever sandboxes read it; `output` with a program left out is a
  capture of its own. Each runs on a thread of its own ([`src/audio/capture.rs`](src/audio/capture.rs)) that reads
  10 ms at a time, stamps each 20 ms with the monotonic clock (QueryPerformanceCounter, CLOCK_MONOTONIC) at capture,
  kept on a steady timeline across reads that come in bursts, and encodes it once per channel count being read. It
  never waits for a reader: one more than a second behind loses its oldest packets and hears `overrun`.
- (2026-12-02) **A busy computer loses nothing it can hold.** The sound server or WASAPI holds `HEARING_BACKLOG_MS`
  (2 s) for a capture thread that is not scheduled, where castd keeps 80 ms for a live viewer; the timeline
  ([`src/audio/clock.rs`](src/audio/clock.rs) `Stamper`, told the source's `backlog_ns`) places the burst read after a
  stall where it was captured, and only a stall longer than the backlog is sound lost, which every reader hears as
  `overrun` (a gap in the transcript) unless what follows it is silence. The end-to-end run over netd found the old
  80 ms and a timeline that collapsed the burst into one instant: on a machine at load 20, the first ~0.4 s of a
  phrase went missing with nothing said.
- **Opus**, cast-core's `OpusEncoder`: 48 kHz, 20 ms, application AUDIO, mono at 32 kbit/s by default (left and right
  averaged), stereo at 64 kbit/s with `channels=2`. opus1 (libopus in Rust) on every platform, so no libopus is linked.
  Silence is not sent: a jump in `monoNs` is time with nothing to hear, and a tick at most a second apart says the
  stream lives.
- **The frames**: `hello` (the source, its label, both clocks read once), `audio` (`seq`, `monoNs`, one packet),
  `tick`, `event` (`device-changed`, `paused`, `resumed`, `overrun`) and `end` (`revoked`, `lost`, `shutdown`, `error`).
  The person's pause closes every capture (nothing is captured), and each stream says `paused`, sends nothing at all,
  then `resumed`. A source that fails is opened again up to five times a second apart, a new default device said as
  `device-changed`, before its streams end `lost`: so an endpoint unplugged or disabled ends its streams `lost` within
  about five seconds, and a new stream of it is 404 until it is back.
- **The status line's `listening`** names every capture and who reads it, which the agent puts on the computer's notice
  ("alpha.example.dev is listening to Speakers") and audits, one line when a sandbox starts hearing a source and one
  when it stops, with how long; never any sound.

| | `output` | `mic` | `output:<endpoint>` | `mic:<endpoint>` | `app:<pid>` | `exclude=<pid>` |
|---|---|---|---|---|---|---|
| Windows (cast-win, WASAPI) | loopback of the default output | the default capture device | loopback of each active output, by its endpoint id | each active capture device, by its endpoint id | process loopback of the program's tree (Windows 10 2004 and later) | process loopback of all but that tree (2004 and later), `output` alone |
| Linux (PulseAudio, or PipeWire's pulse server) | `@DEFAULT_MONITOR@` | `@DEFAULT_SOURCE@`; none when the default source is a monitor | each sink's monitor | each source that is no sink's monitor | `parec --monitor-stream` of the program's sink input, where `parec` is installed | 501 |

On Linux libpulse-simple is opened at run time (cast-core's `pulse-source`), so the release, which links only libc,
still starts where PulseAudio is not installed and lists its sources unavailable, saying why. Labels and programs come
from `pactl -f json` (PulseAudio 16 or pipewire-pulse's); an older pactl leaves plain labels and lists no programs. A
WSL distro's remoted hears WSLg's pulse server, which is the Windows side's sound. Labels on Windows are the devices'
own names. PulseAudio moves a stream whose device goes to the default rather than ending it, so while a Linux endpoint
is heard `pactl subscribe` tells remoted of each device removed, the endpoint is looked for then (`pactl list short`),
and once it is gone its read fails rather than quietly hearing another device (2026-12-07: before, it was looked for
every second; against a PulseAudio null sink unloaded, the removal was seen in 15-75 ms).

What ran (2026-12-01): the hub, the frames, the pause, the revoke and two sandboxes sharing a capture against a source
of the tests' own (`src/audio/tests.rs`). Through remoted's own route with the real sources: on rog (Windows 11, build
26300) `output` streamed 148 mono packets in 3 s with no hole in `seq` and `monoNs` spanning 2,940 ms, an inaudible
tone (amplitude 16) decoded back at its level, stereo at 64 kbit/s, `app:<pid>` heard the tone's program alone and
`exclude=<pid>` left it out (ticks only); on Linux, against a PulseAudio null sink, `output`, `app:<pid>` through
`parec`, the labels from `pactl`, and a monitor as default source refused as no microphone. In rog's Arch distro, with
no libpulse installed, the same binary started and listed both sources unavailable, saying why. Not measured: a
device change (`device-changed`) and the pause on a real source. Endpoints (2026-12-02): the listing, a stream of one
microphone under `hearMic` and its unplugging ending `lost`, against the tests' own source; on rog, through cast-win's
`audioprobe`, the non-default Microphone Array and loopback of the non-default Headphones captured by their Windows ids
(cast-win's README has the levels); remoted's own route was not run on rog with an endpoint.

End to end (2026-12-02), over this checkout's netd and the uplink, with the daemon's remote-access taking the audio
hold through a stand-in agent that writes remoted.json: on rog, the Windows remoted (dialling netd through a relay on
rog's loopback) carried the speakers' sound to a listening session that transcribed every phrase word for word about
1.2 s after it ended, `host-audio record` shared the same stream, and `hearOutput` turned off ended the session
`revoked` 0.5-0.6 s after remoted read its new config. On Linux the same, at load 28, every phrase whole after the
backlog fix. `src/hosts/audio/audio-netd.integration.test.ts` in the daemon keeps the Linux half (a tone, no speech
model). Not run: the machine agent's own config writer and notice, which the stand-in replaced.

## Cameras

(2026-12-02) The sandbox itself sees through this computer's cameras and drives their controls (zoom, focus, exposure,
white balance, pan and tilt): the four `/camera` routes, the daemon's own calls like `/info`, every one but the list held
to the uplink's `seeCamera`; [`schemas/device-camera.ts`](../../_shared/sandbox-contract/src/schemas/device-camera.ts)
is their contract and holds the frames' test vector, which `src/camera/wire.rs`'s tests reproduce byte for byte.

- **A camera's id** is its name slugged (accents dropped) and six hex digits of a hash of the OS's path for it, the
  Windows symbolic link without its interface class or the Linux `/dev/v4l/by-path` link, so it stays the same across
  restarts and replugs into the same port: `asus-fhd-webcam-27fc7a`. `default` is the first colour camera the OS lists
  that can be opened.
- **One capture per camera, shared** ([`src/camera/mod.rs`](src/camera/mod.rs)): started when the first stream or
  snapshot of it is read, stopped (its light off) as the last ends, whichever sandboxes read it. A reader asking another
  format while it runs gets the running one, its `hello` saying which: a camera captures in one format at a time. The
  capture thread ([`src/camera/capture.rs`](src/camera/capture.rs)) never waits for a reader: each holds one slot with
  the newest frame, never a queue, so a reader that falls behind gets the newest frame next and a gap in `seq`.
- **The format** ([`src/camera/choose.rs`](src/camera/choose.rs)): the smallest native size at or above what was asked
  (the largest when none is), so a frame is never upscaled; at that size the slowest rate at or above the one asked; the
  camera's own MJPEG over raw frames. Nothing asked is the camera's current format. MJPEG is passed on as the camera made
  it, the standard Huffman tables put back where a camera leaves them out; YUY2, NV12 and grey (an infrared camera's)
  are encoded once per asked `quality` (80 by default) with jpeg-encoder, straight from the camera's planes
  ([`src/camera/jpeg.rs`](src/camera/jpeg.rs)).
- **The frames**: `hello` (the camera, its label, the format, both clocks read once), `frame` (`seq` counting the frames
  captured, `monoNs`, one whole JPEG), `tick` every second without a frame (a camera stalled in the dark), `event`
  (`paused`, `resumed`, `format-changed`, `controls-changed`) and `end` (`revoked` within a second of the switch going
  off, `lost` after five restarts a second apart, `shutdown`, `error`). The person's pause stops every camera; each
  stream says `paused`, sends nothing at all, then `resumed`.
- **A snapshot** takes a running capture's newest frame once it has settled; otherwise it starts the camera, discards
  the frames of the first 750 ms after the first one while exposure settles, takes the next and stops it. It holds its
  seat half a second at least, so the status line the agent audits shows it either way.
- **Controls** are read and set on the running capture's own device between frames, or on the device opened for the call
  alone (never its capture). A set is checked whole first (an unknown control, out of range, off its step, no auto mode:
  400 naming it); one the driver then refuses puts back those applied before it. A change is said to every stream of
  the camera as `controls-changed`.
- **The status line's `watching`** names every camera captured and who reads it, which the agent puts on the computer's
  notice ("alpha.example.dev is watching ASUS FHD webcam") and audits.

| | Cameras | Frames | Controls |
|---|---|---|---|
| Windows ([`src/camera/windows.rs`](src/camera/windows.rs)) | Media Foundation's video capture sources: webcams, and sensor cameras (Windows Hello's, `kind: "infrared"`) | a synchronous `IMFSourceReader` on the media source, set to a native MJPG, YUY2, NV12 or L8 type | `IAMVideoProcAmp` and `IAMCameraControl` on the media source ([`src/camera/names.rs`](src/camera/names.rs)) |
| Linux ([`src/camera/linux.rs`](src/camera/linux.rs)) | V4L2: `/dev/video*` that capture by streaming; grey alone is `infrared` | mmap streaming of MJPG, JPEG, YUYV, NV12 or GREY | QUERYCTRL, QUERYMENU, G_CTRL, S_CTRL over the user and camera classes, each auto control folded into the one it drives |

On Windows the camera privacy setting (CapabilityAccessManager's ConsentStore `webcam`: the computer's, the user's and
desktop apps') lists every camera unavailable, saying which switch is off, and Windows refusing a camera
(`E_ACCESSDENIED`) is a 503 in the same words; a camera preempted or held without sharing is a 409. Windows 11's frame
server shares a camera between programs, so on rog a second capture at another format started rather than being
refused.

What ran (2026-12-02): the hub, the routes, the frames, the pause, the revoke, a slow reader, a stalled and a lost
camera, snapshots cold and warm and controls all or none against a camera of the tests' own (`src/camera/tests.rs`).
On rog (Windows 11, build 26300), through `examples/cameraprobe.rs`: the ASUS FHD webcam (raw formats only, 1920x1080
down to 640x360 at 30 and 15 fps, eleven controls), the IR camera as a sensor camera (`AvStream Media Device`, 640x360
grey at 15 fps, listed infrared) and a phone through Windows' virtual camera; brightness set a step, read back and put
back; a 1080p frame encoded to JPEG in 11 ms; through remoted's own routes, a 640x360 stream with no hole in `seq`, a
warm snapshot, a control set through the running capture, a cold snapshot in 1.7 s and the camera stopped about
100 ms after its last reader left. The webcam was behind its privacy switch, so its frames were Windows' "camera turned
off" picture (decoded intact); the IR camera's and the phone's frames held the room. Not run: Linux on a camera (none
here), a 409 from a camera held exclusively, `format-changed`.

## The lock screen and admin prompts (Windows)

([`src/service/`](src/service/mod.rs)) A process in the person's session cannot see or type into Windows' secure
desktop: the credential screen of a sign-in or a lock, a UAC prompt, Ctrl+Alt+Del. Opt-in, one administrator's yes:
`intentic-remoted service install --client <the agent's remoted>` (the machine agent's `remoteService`, the editor's
"Lock screen and admin prompts" row) makes this binary a Windows service as well.

- **The service** (`IntenticRemoted`, LocalSystem, automatic) runs from its own copy in
  `%ProgramData%\Intentic\Remoted\bin`, a folder only SYSTEM and administrators may write, so no program of the
  user's can change the code that runs as SYSTEM. It keeps one helper in the session on the computer's screen
  (`WTSGetActiveConsoleSessionId`, followed on session changes): its own token duplicated, moved into that session
  (`SetTokenInformation(TokenSessionId)`; there is no user token at a sign-in screen), started on `winsta0\default` in
  a job that ends it with the service. It writes a new 32-byte secret at each start, readable only by the user it was
  installed for (the owner of the `--client` binary). Ctrl+Alt+Del needs `SoftwareSASGeneration` to allow services:
  install sets it to 1 if it did not, and records what it was, which uninstall puts back. Its log is
  `%ProgramData%\Intentic\Remoted\service.log`, with the helper's lines in it.
- **The helper** (`desktop-helper`, SYSTEM) is a capture and input backend for remoted, not a second streaming stack
  (cast-win's `helper`): it listens on `\\.\pipe\intentic-remoted-desktop-<session>`, duplicates the monitors remoted
  asks for on whichever desktop takes input, shares each mirror texture with remoted's GPU device by an NT handle, and
  types remoted's input there; Ctrl+Alt+Del is a secure attention sequence it asks the service for. While a monitor is
  duplicated and a secure desktop shows, it draws a "Someone is connected" strip on it. It does nothing unless the
  person's remoted asks, and remoted runs only while one of the computer's remote switches is on and gates every
  viewer by them.
- **Who may talk to whom.** The pipe's access list names SYSTEM and that user only, and refuses remote clients. The
  helper accepts a process in its own session whose image is one of the installed `--client` paths and whose hello
  carries the secret. remoted accepts a pipe owned by SYSTEM or Administrators (which a process of the user cannot make)
  whose process runs from the service's binary. Nothing listens on a network.
- **remoted's screens** run on the helper whenever it is reachable ([`media/windows.rs`](src/media/windows.rs)),
  on their own duplication otherwise; a screen showing a placeholder because it cannot see its desktop checks every 2 s
  and hands over to a helper that appeared. With no service, a secure desktop is a placeholder saying why.
- **Removing it** needs no administrator when asked by the installing user's remoted: `service uninstall` run
  unelevated asks the service through its helper to remove itself (it marks itself for deletion, restores the policy,
  and a `cmd` it leaves behind deletes its folder once it ended). Taking a privilege away needs nobody's yes, and the
  person may not be at the computer. Elevated, `service uninstall` removes it directly. `--result <file>` writes the
  one-line answer to a file too, since an elevated run's output does not come back to the agent.
- **Administrator runs** (`service admin-run --status <file> [--cwd <dir>] [--grant <envelope>] -- <program>
  [<arg>…]`, [`windows/admin.rs`](src/service/windows/admin.rs)). The machine agent spawns this like any process when
  a `run_command` asks for `admin` and the owner said yes. The helper starts the program with the signed-in person's
  own elevated token in their session: `WTSQueryUserToken` for the session, then the linked token of the UAC split
  token (an account that is a full administrator already, with UAC off or the built-in Administrator, uses its own
  token; a standard user's is refused). That is what clicking Yes on a UAC prompt gives: their profile, HKCU and
  `%APPDATA%`, their environment (`CreateEnvironmentBlock`), any window on their desktop. A program named bare is
  looked up along the person's own PATH (the helper's is SYSTEM's), `.exe` first, and a relative path is the run's
  folder's.
  - It has its own pipe, `\\.\pipe\intentic-remoted-admin-<session>`, with the desktop pipe's access list, client
    check and secret, and the caller checks the pipe's server as remoted does. Any program of the installing user can
    pass those checks (by running the agent's remoted, which is the user's to start), so they are not what stands
    between a program of the user and an administrator's rights. The grant is.
  - **The grant.** Each run carries one (`--grant`): a payload `{kind: "admin-run", commandSha256, nonce, issuedAt,
    expiresAt}` and its Ed25519 signature over `intentic-admin-run/grant/v1`, a NUL and the payload, each base64url in
    a JSON envelope. The sandbox signs it with its keyring's signing key, the pair Passwords grants are signed with
    (under another domain string, so neither kind of grant stands for the other), once the owner said yes to that
    command. `service install --trust <key>` pins a sandbox's public key in `service.json` (`adminKeys`); a later
    install adds its key to those pinned before, so a second sandbox setting the service up keeps the first's runs.
    The helper starts nothing, and asks Windows for no token, until the grant verifies under a pinned key (`untrusted`
    when none is pinned), is an `admin-run` grant within its times (at most 5 minutes long, issued at most 30 s ahead
    of this clock, not expired), names a nonce no earlier run used (kept in memory until the grant's expiry), and
    covers exactly this command: `pwsh.exe` or `powershell.exe`, the machine agent's `-NoProfile -NonInteractive
    -ExecutionPolicy Bypass -Command` and the script whose SHA-256 it signed. PowerShell must also come from Windows
    PowerShell's folder or PowerShell's under Program Files, which only an administrator can change. Every refusal is
    in the log with its reason. A program of the user can reach the pipe, but it cannot sign a grant, and a grant it
    copies from the agent's command line runs the approved script and nothing else, once. The grant does not cover
    the run's folder.
  - **Post-quantum** (2026-12-01). The envelope also carries `sigPq`, the sandbox's `hsig/1` signature (Ed25519 and
    ML-DSA-87, `_shared/pq-suite`) over the same payload under the domain `admin-run-grant`. `service install
    --trust-pq <key>` pins the sandbox's hsig/1 key (base64url of its Ed25519 key then its ML-DSA-87 key, 3499
    characters) in `adminKeysPq`, and trusts its Ed25519 half as `--trust` would. Once a post-quantum key is pinned for
    a sandbox key, a grant that key signed must also carry a `sigPq` that verifies under one of them, or nothing runs.
    This is the no-downgrade rule, `verify_grant` in [`src/service/admin.rs`](src/service/admin.rs). A later install
    adds post-quantum keys and never drops one. A grant from a sandbox with none pinned runs on its Ed25519 signature,
    as before. The machine agent passes `--trust-pq` with the key `GET /keyring/keys` shows as `signPq`, and only to a
    remoted whose `service status` says `trustPq: true`, since an older one refuses the flag and the install with it.
  - The secure desktop's input path (cast-win's helper protocol on the desktop pipe) still rests on the older, weaker
    boundary: a program of the user that replaces or injects into the client remoted can drive it, and so can click
    Yes on a UAC prompt that is showing. Administrator runs no longer share that boundary.
  - stdout and stderr come back in chunks as the command writes them and go to the caller's own stdout and stderr; the
    caller exits with the command's exit code. The command runs in a job of its own (stdin is `NUL`). When the caller
    goes before the command ends (the agent's deadline killed it), the helper ends the job: the command and everything
    it started. After a normal end nothing is killed: what it started in the background keeps running, as with an
    unelevated `run_command`, and its output is collected for 2 s more at most. The command breaks away from the
    helper's job, so a helper started again (another session, an update) leaves it running.
  - Each run is in the service's log: the caller's process, the program, the first 200 characters of its arguments,
    the process started and its exit code.
  - `--status` gets one JSON line before the caller exits: `{"ran":true,"exitCode":<n>}`, or
    `{"ran":false,"reason":…,"error":…}` with exit code 125. `reason` is `not-windows`, `not-installed`, `outdated` (a
    service installed before administrator runs, whose `service.json` lacks `"features":["admin-run"]`),
    `not-running`, `unreachable`, `refused` (the helper refused this remoted, or the run's grant), `untrusted` (the
    service pins no sandbox key), `nobody-signed-in`, `not-administrator`, `start-failed` or `lost` (the pipe broke
    before the exit code came); `error` is a sentence a person can act on.
  - It uses its own pipe and protocol rather than cast-win's: a change to cast-win's helper protocol makes every
    installed service refuse remoted until someone sets it up again through a UAC prompt.
- `service status` needs no administrator: `{supported, installed, state, version, binary, clients, helper: {session,
  pid, desktop}, adminRuns, adminKeys, adminKeysPq, pinnedKeys, trustPq}`, `adminKeys` the number of sandbox keys
  pinned, `adminKeysPq` the number of their hsig/1 keys, `pinnedKeys` the pinned keys themselves (2026-12-08: the
  machine agent compares them with its link's sandbox's key, so the sandbox refuses an administrator run this service
  would not trust before asking the owner; the command line's alone, never `/info`'s), `trustPq` that this remoted's
  install takes `--trust-pq` (also on the answer when nothing is installed).

(2026-11-20) The helper is a capture and input backend behind remoted rather than the screen backend itself (remoted
forwarding whole media sockets to a SYSTEM process). Measured on rog, a frame through the helper costs what one on
remoted's own duplication does (cast-win's README), and this way the viewers, tokens, switches, the pause, drops, the
status line, peer connections and the clipboard and sound (which are the person's session's) stay in one process; the
rejected shape would have put all of them, and the WAN transport being reworked beside it, behind the pipe too.
Rejected as well: the service running from the agent's folder under the user's profile, which any program of the user
could have replaced with code that then ran as SYSTEM.

(2026-11-23) Administrator runs start the command with the signed-in person's elevated token through the helper.
Rejected: an agent clicking Yes on the UAC prompt through the screen, which is consent nobody gives, depends on a
picture of a dimmed secure desktop, and cannot tell whose prompt it is answering. Running the command as SYSTEM, where
a per-user install lands in the system profile instead of the person's, and a window opens in session 0, where nobody
sees it. Adding the run to cast-win's helper protocol, whose new version would have made every PC's service refuse
remoted until it was set up again through a UAC prompt. Trusting the caller's process for the run (its image, its
session, the secret), which any program of the installing user can satisfy by starting the agent's remoted: each run
carries the sandbox's grant for its exact command instead.

## Testing on Windows

The suite runs a built `intentic-remoted` against a fake sandbox with real shells, so on Windows it exercises ConPTY,
pwsh and `wsl.exe`. Cross-built here and run on a Windows PC:

```sh
cargo xwin test --no-run --target x86_64-pc-windows-msvc   # then copy intentic-remoted.exe and the terminal-*.exe beside it
.\terminal.exe --test-threads=1                             # on the PC; add `--ignored wsl` for a distro's terminal
```

`examples/cameraprobe.rs` checks a camera backend on the computer itself: `cargo xwin build --release --example
cameraprobe --target x86_64-pc-windows-msvc`, then `cameraprobe.exe [--camera <id>] [--only
list,controls,snapshot,stream,busy,route] [--width W] [--seconds N] [--out <dir>]` lists the cameras with their formats
and controls, sets a control and puts it back, takes a snapshot (written to `--out`, decoded back to its size and
brightness), streams a few seconds (frames a second, frames missing), opens the camera twice, and runs the same through
remoted's own routes.

`tests/screen_windows.rs` runs the screens the same way (`CARGO_BIN_EXE_intentic-remoted` naming the remoted): a
monitor streamed at its native size with its `/stats` status and a screenshot, and the same through the helper, run by
hand as the user from a folder standing in for the service's (`INTENTIC_REMOTED_SERVICE_HOME`; no administrator, and
so no secure desktop). Ignored: `measure` (with `REMOTED_MEASURE_PATTERN` naming cast-win's `pattern.exe`,
`REMOTED_MEASURE_SIZE` its window, `REMOTED_MEASURE_HELPER=1` through the helper), and `drive`, a person scripted
(`REMOTED_DRIVE`: `shot:<name>`, `wait:<ms>`, `key:<Key>[:<Code>]`, `type:<text>`, `cad`, `click:<x>,<y>`, screenshots
into `REMOTED_SHOTS`), which with the real service installed is how the secure desktop was tried.

## Key files

- [src/uplink.rs](src/uplink.rs) — dialling a sandbox, the backoff, and serving the yamux streams it opens.
- [src/http.rs](src/http.rs) — every route on a stream, the token check and the terminal socket's upgrade.
- [crates/terminals/src/session.rs](crates/terminals/src/session.rs) — one terminal: its pseudo-terminal, the shared grid and the viewers' hub.
- [crates/terminals/src/screen.rs](crates/terminals/src/screen.rs) — the screen remoted keeps, its snapshot, and the queries it answers itself.
- [src/daemon.rs](src/daemon.rs) — the configuration as it stands, enforced: switches, drops and the pause.
- [src/media/mod.rs](src/media/mod.rs) — the screens: one pipeline per monitor, the media socket's route, its guard, the peer port.
- [src/media/linux/mod.rs](src/media/linux/mod.rs) — which Linux case this computer is, its monitors, opening one.
- [src/media/linux/desktop.rs](src/media/linux/desktop.rs) — the virtual desktop: its X server, its session, what is missing.
- [src/media/linux/encoders.rs](src/media/linux/encoders.rs) — NVENC, VA-API, openh264: each hardware self-test in a
  child process, the order they are tried in.
- [src/media/linux/wayland/mod.rs](src/media/linux/wayland/mod.rs) — a Wayland session's screen: consent, the portal
  session's life, the stream as a screen source.
- [src/media/linux/wayland/portal.rs](src/media/linux/wayland/portal.rs) — the desktop portal over zbus, the restore
  token.
- [src/media/linux/wayland/pipewire.rs](src/media/linux/wayland/pipewire.rs) — libpipewire at run time, the stream,
  the capture and the cursor metadata.
- [tests/terminal.rs](tests/terminal.rs) — the binary end to end against a fake sandbox's uplink.
- [src/camera/mod.rs](src/camera/mod.rs) — the cameras: one capture per camera, its readers' newest-frame slots,
  controls through the running capture; [src/camera/route.rs](src/camera/route.rs) the `/camera` routes.
- [src/service/mod.rs](src/service/mod.rs) — the lock screen and admin prompts service: install, the SYSTEM helper, who
  may talk to it.
- [src/service/windows/admin.rs](src/service/windows/admin.rs) — administrator runs: the elevated token, the process
  and its job, the output relay, and `service admin-run`; [src/service/admin.rs](src/service/admin.rs) holds their
  protocol, the command line's quoting and the status line.
- [tests/screen.rs](tests/screen.rs) — a screen end to end on an Xvfb of the suite's own, a virtual desktop, a peer
  connection through the uplink's STUN servers, and `measure`.

## Commands

```sh
cargo test --manifest-path _devices/remoted/Cargo.toml   # the screen tests need Xvfb, else they stand down
# On a Wayland session (its bus in DBUS_SESSION_BUS_ADDRESS, its Xwayland at REMOTED_MEASURE_DISPLAY with XAUTHORITY);
# the first run waits for the person to allow sharing:
REMOTED_MEASURE_SCREEN=wayland cargo test --manifest-path _devices/remoted/Cargo.toml --test screen -- --ignored --nocapture measure
cargo test --manifest-path _devices/remoted/Cargo.toml --test screen -- --ignored --nocapture wayland_input
cargo xwin clippy --manifest-path _devices/remoted/Cargo.toml --all-targets --target x86_64-pc-windows-msvc
bash _tools/scripts/build/build-remoted.sh [--version <v>] linux-x64 linux-arm64 windows-x64   # NASM too, which it installs
```

A build without NASM works and is slow: openh264, the encoder of a computer with no hardware one, is then plain C, three
to five times slower a picture. `build-remoted.sh` refuses to ship one; a plain `cargo build` does not say.
