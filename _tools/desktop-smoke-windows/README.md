# desktop-smoke-windows

Installs the shipped NSIS installer on a real Windows machine, holds the installed app to what it shows when intentic is down, runs the sandbox setup it ships, drives one `/agents` turn, and runs Intentic's own container engine beside Docker Desktop, one tier per subcommand.

```mermaid
flowchart LR
    wf["windows-smoke.yml<br/>the Windows runner"] --> main(["desktop-smoke-windows<br/>dist/main.js"])
    main --> doctor["doctor<br/>can this machine answer"]
    main --> install["install · tier 1<br/>installer, deep link"]
    main --> outage["outage · tier 5<br/>intentic down, three ways"]
    main --> setup["setup · tier 2<br/>connect.ps1 on Docker"]
    main --> agents["agents · tier 3<br/>one /agents turn"]
    main --> engine["engine · tier 4<br/>our engine, a sandbox moved"]
    main --> teardown["teardown<br/>machine put back"]
```

- Runs on the one self-hosted Windows runner through `windows-smoke.yml`, which CI, the release and the nightly
  call. Every assertion reads a real window, so the runner must run in a logged-in desktop session
  ([docs/ops/ci-runner-windows.md](../../docs/ops/ci-runner-windows.md)); `doctor` names that and other machine
  faults before any tier runs.
- Tier 1 needs no Docker and no credentials, so it gates every release. Its deep-link setups still pass the app's
  gate for this PC (desktop-app `pcGate.ts`), which holds a confirmed setup back while the app's check
  (`ic docker prepare --dry-run`) says the PC needs setting up and Docker does not answer. So a setup that never starts
  is followed by what the app did: whether it parked the setup, what that check says on the runner now, and the app's
  run transcripts since the link. Tiers 2 and 3 need a Windows Docker daemon
  and a shared agent-auth volume, so they run nightly. The daemon can be Docker Desktop or Intentic's engine. On a
  runner with only the engine, the workflow points `docker` at it, and tier 2 sets up there (`IC_ENGINE=intentic`)
  rather than on Docker Desktop.
- Tier 5 (`outage`) launches the app tier 1 left installed once per shape an outage takes, and reads which page the
  workspace window holds from WebView2's DevTools listing (`--remote-debugging-port`), since the frame is titled
  "Intentic" whichever page it is: nothing resolves (the offline page, `status=host-name-not-resolved`); the address
  answers a Cloudflare-style 530 (the offline page with `status=http-530`, held there without reloading the 530, and
  back on the workspace once it answers, which is told `machineFace` only on a computer that hosts sandboxes); and,
  given `--editor-dist`, only the API down (the editor's own `/platform-unavailable`, left up). Each launch has its own
  WebView2 profile (`WEBVIEW2_USER_DATA_FOLDER`), the app's decision files and `roster.json` (one sandbox listed, so the workspace opens) pinned and put back, the
  Rust side's calls sent to a dead proxy, and the names on `.test`, so nothing reaches intentic. The app's own
  WebView2 arguments are read from `scripts.rs` and kept ahead of the scenario's, since the variable replaces them
  (`outage.ts`). It quits any running copy of the app first. Deep runs only; the Linux tier's half is
  `_tools/desktop-smoke/outage.sh`.
- Tier 4 installs Intentic's engine (a dockerd in a WSL distro of ours) from the rootfs the build job made, beside the
  runner's Docker Desktop, and checks Windows reaches a port it publishes; on main pushes that much, nightly also a
  sandbox moved onto it and back with its files (a move that stands down, saying so, on a runner with no Docker
  Desktop to move from). It runs `ic` with a home, a disk and a distro of its own
  (`engine.ts`), so the runner's own `~/.intentic`, a real engine and the Run key are never touched, and it removes
  what its engine put into WSL's network, which the runner's Linux fleet shares.
  Dispatch Nightly with `only: desktop-engine` to build the current `ic` and rootfs and run this install-and-port
  check alone, or `only: desktop-engine-move` to include the move without running the installer tiers. The move
  fixture has a separate ic home, and its encryption key is checked before, across and after the move, so recovery
  from Docker Desktop's mounted key is exercised. The `desktop-windows` choice also builds the app and runs the
  desktop and sandbox tiers.
  The move uses a Docker context under its temporary home, backed by a local proxy to the real Docker Desktop daemon.
  Its inventory exposes only the `winengine` fixture and its companions; direct requests against unrelated containers
  are refused. Existing sandboxes, including unstamped legacy containers, stay on Docker Desktop. Attached streams
  use Docker's `system dial-stdio` bridge so stdin EOF preserves the Windows pipe's remaining output. Disconnecting
  a client or closing the context closes its daemon requests and stream bridges, including cancelled wait/event streams. Cleanup preserves that home and the test distro if another container
  still mounts files there, including a stopped container whose encryption key must survive.
- Each assertion polls to its own deadline, a failure does not stop the run, and the exit code is the failure
  count. `parse.ts` keeps what the machine answers pure, so it is tested off Windows.
- `constants.ts` holds the strings this tier shares with the Linux tier's `_tools/desktop-smoke/smoke.sh`.

## Usage

Build with `pnpm turbo run build --filter=@intentic/desktop-smoke-windows...`, then from the repository root:

```sh
node _tools/desktop-smoke-windows/dist/main.js doctor [--needs-docker]
node _tools/desktop-smoke-windows/dist/main.js install --installer <Intentic-<version>-x64-setup.exe> \
    [--expected-version <version>] [--app-url <origin>] [--keep-installed]
node _tools/desktop-smoke-windows/dist/main.js outage [--editor-dist <_editor/web/dist>]
node _tools/desktop-smoke-windows/dist/main.js setup [--sandbox-image <ref>] [--ic-bin <ic.exe>] [--web-origin <url>]
node _tools/desktop-smoke-windows/dist/main.js agents [--turn-seconds <n>]
node _tools/desktop-smoke-windows/dist/main.js engine --ic-bin <ic.exe> --engine-tarball <intentic-engine-*.tar.gz> \
    [--sandbox-image <ref>] [--web-origin <url>] [--move [--engined-tarball <engined-*.tar.gz>]]
node _tools/desktop-smoke-windows/dist/main.js teardown
```

`--keep-installed` leaves the app for tiers 2 and 3, which run the scripts the installer put on disk. `agents`
reads `INTENTIC_AGENT_AUTH_VOLUME` and stands the turn down without it. `teardown` always exits 0.

## Key files

- [src/main.ts](src/main.ts) — one subcommand per tier, and the flags each takes.
- [src/tier-install.ts](src/tier-install.ts) — tier 1: install, files on disk, `intentic://` before and after launch.
- [src/tier-outage.ts](src/tier-outage.ts) — tier 5: what the installed app shows when intentic is down.
- [src/tier-setup.ts](src/tier-setup.ts) — tier 2: the installed `connect.ps1` brings a sandbox up.
- [src/tier-agents.ts](src/tier-agents.ts) — tier 3: the sandbox is reachable, gated, and runs a turn.
- [src/tier-engine.ts](src/tier-engine.ts) — tier 4: Intentic's engine installs, publishes to Windows, and carries a
  sandbox across and back, between dockerd and engined too where it is given a build of that.
- [src/doctor.ts](src/doctor.ts) — whether this machine can answer what the tiers ask.
- [src/harness.ts](src/harness.ts) — per-assertion deadlines and the failure count.
