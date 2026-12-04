# local-agent

The shared plumbing for intentic CLIs that run on a user's own computer: a private state directory, login autostart, re-launching itself, and one background agent found again by pidfile.

```mermaid
flowchart LR
    machine["intentic-machine"] --> la(["local-agent"])
    bridge["acp-bridge"] --> la
    la --> home["~/.intentic/name<br/>owner-only files"]
    la --> auto["Login autostart<br/>Task Scheduler, systemd, launchd"]
    la --> pid["Pidfile + boot token<br/>one resident agent"]
    auto -->|"Windows"| stub["intentic-launch.exe"]
```

- Used by [`intentic-machine`](../machine) and [`acp-bridge`](../acp-bridge); it always runs on the
  user's device, never in a sandbox.
- `agentHome` puts state under `~/.intentic/<name>`, and `writeSecretFile` writes owner-only files, since they hold
  sandbox credentials.
- `autostart` registers the agent at login under something that restarts it, with no elevation: a per-user logon
  task through [`intentic-launch.exe`](../win-launcher) on Windows (a `HKCU\…\Run` value when the stub is absent), a
  systemd user unit on Linux (an XDG autostart entry without a user manager), a LaunchAgent on macOS.
- The systemd unit says `KillMode=process`: stopping or restarting the agent stops its own process only, so what it
  started to outlive it (an `ic` mid-swap, Mutagen's daemon) is not ended with the unit's cgroup, and the agent ends
  what must not outlive it itself. `register({ repair: true })` puts back a missing entry and rewrites one that starts
  this same command with other settings, so a unit an older build wrote picks up the change at the agent's next start;
  an entry starting something else (another install) is left to a full `register()`.
- A Windows logon task is checked by content too (2026-10-05), not only for being there: its action (program and
  arguments) and the settings that make it a supervisor (`IgnoreNew`, the restart-on-failure count and interval, the
  five-minute repetition, no time limit, not stopped on battery, enabled) are read back with `Export-ScheduledTask`
  (`schtasks /query /xml` where PowerShell is missing) and compared with what this build writes (`windowsTaskDrift`); a
  task that differs in any of them is written again. A task launching another command is rewritten as well: it is filed
  under the agent's own name for this user, so it can only be an older install of it. A task that cannot be read is
  left alone. `inspect()` gives the same reading without changing anything, and `present()` says whether any
  mechanism holds an entry under a spec's names, which is what retiring an old agent's entries asks.
- (2026-10-15) A Windows logon task runs only inside a signed-in session, so a PC that Windows Update restarted at
  night stayed unreachable until someone signed in. `beforeSignIn` is a second task for a spec with
  `beforeSignInArgs`: a boot trigger plus the same five-minute repetition (anchored 2½ minutes off the logon task's),
  running as the same user with an S4U principal, so no session and no stored password. Windows refuses both to a
  process that is not elevated, so `enable()` and `disable()` run schtasks through `Start-Process -Verb RunAs`: one
  UAC prompt on that PC, answered there, and never registered unasked. `state()` reads it back without elevation
  (`on`, `off`, `stale`, `unknown`). A Linux agent needs none of this: its systemd unit with lingering already starts
  at boot.
- (2026-10-18) A systemd registration turns lingering on (`loginctl enable-linger`), and writes `linger-enabled` beside
  the agent's log only when that changed it from off to on ([`src/linger.ts`](src/linger.ts)). An agent's purge turns
  lingering off only where that marker is (`lingerOn`, `disableLinger`), so lingering the user had already stays on.
- (2026-11-17) A registration that finds no user manager on a machine systemd booted starts one: it turns lingering on
  and points the process at `/run/user/<uid>` where nothing set `XDG_RUNTIME_DIR`
  ([`src/user-manager.ts`](src/user-manager.ts)), then writes the systemd unit as anywhere else. A shell that
  pam_systemd did not open (`su -l` inside an ssh login, sudo, cron) has neither, and the XDG entry it got instead is
  read only by a desktop session: a headless server set up as root that way restarted and stayed unreachable until
  somebody ran the setup again. The XDG entry is still the fallback where systemd did not boot the machine, lingering
  is refused, or no manager comes within ten seconds. `loginctl enable-linger` and `disable-linger` name the process's
  own user (`lingerArgs`): left to itself loginctl acts for the user of the caller's session, which under `su -l` is
  the ssh user, not root.
- (2026-12-04) The log's folder is made (0700) before a registration or a direct start, since neither the spawn nor a
  supervisor makes it (`ensureLogFolder` in [`src/detached.ts`](src/detached.ts)). Passwords' first setup on Ubuntu
  24.04 had no `~/.intentic/keyring` yet: its user unit stopped at exit 209/STDOUT every 5 s and the direct start failed
  with ENOENT on `keyring.log`.
- (2026-12-04) Lingering starts a Linux agent at boot, a moment before the desktop puts `DISPLAY` and `WAYLAND_DISPLAY`
  into the user manager, so the agent has no display of its own after a restart. `takeSessionDisplay`
  ([`src/session-display.ts`](src/session-display.ts)) copies the session's display variables from
  `systemctl --user show-environment` into a process that has none, and leaves a process that has a display alone. The
  machine agent calls it before its screen, window, clipboard and browser tools; Passwords' session helper before its
  boxes, typing and clipboard.
- Every supervisor restarts an agent that exits non-zero or is killed by a signal: the systemd unit's
  `Restart=on-failure`, the LaunchAgent's `KeepAlive { SuccessfulExit = false }`, and the logon task's restart on
  failure plus its five-minute repetition. That is what an agent's own hang watchdog relies on when it kills itself.
- A pidfile stores a boot token beside the pid, so a pid reused after a reboot never reads as a running agent, and
  `claimPidFile` settles two starters racing for one file.
- `cliLauncher` rebuilds the argv that re-invokes the current CLI, both as `node dist/cli.js` and as a bun-compiled binary.
- `createUi` is how `intentic-machine` speaks to a person: `rich` in a terminal, `plain` markers for a pipe, `nested`
  inside a parent's checklist. It draws the five shapes of [the CLI output protocol](../../docs/ops/cli-output-protocol.md)
  (a flow, an action, a report, a question, a stop). The shapes themselves are pure functions in `layout.ts`, and `ic`'s
  `ui.rs` draws the same ones; both are tested against `_shared/sandbox-run/src/terminal-layout.fixture.json`, so the two
  binaries cannot drift apart on a screen.

## Key files

- [src/index.ts](src/index.ts) — everything the package exports.
- [src/autostart.ts](src/autostart.ts) — the login entry per OS, including the Windows task XML.
- [src/detached.ts](src/detached.ts) — pidfiles, `spawnDetached`, the launcher-stub spawn and log rotation.
- [src/home.ts](src/home.ts) — the state directory and owner-only secret files, written atomically through `@intentic/base/fs`.
- [src/launcher.ts](src/launcher.ts) — the argv to re-launch this CLI and the stub command line.
- [src/ui.ts](src/ui.ts) — the terminal renderer: modes, the live line, and the five shapes over time.
- [src/layout.ts](src/layout.ts) — the shapes as text in, lines out; held to the layout fixture `ic` shares.
