# Running a sandbox's program, build or test on a computer

Holds for every connected computer. `<device>` is its name, as its own skill and `describe` give it; every tool below is an
`mcp__devices__…` one and takes it as `device`. "Here" and "this machine" are that computer, never the sandbox.

A Windows (or macOS, or Linux desktop) program built in the sandbox runs here, not there:

1. Build it in the sandbox (a cross-compile: `cargo xwin build --target x86_64-pc-windows-msvc`, `dotnet publish -r win-x64`,
   `GOOS=windows go build`), then from the sandbox shell: `devices push <device> <the .exe, or its whole output folder>`.
   It prints the path it landed at on this machine. The same build pushed twice is not sent twice, and each build
   gets its own folder, so a running copy is never overwritten.
2. `app_start` with that path (for a folder, the .exe inside it). It answers a run id, or, when the program dies at
   once, its exit code in words (a DLL not found, a 32/64-bit mismatch) and its last output. Anything that should
   keep running here (a server, an app) starts this way or with `devices start`/`devices run`, never as
   `nohup … &` or `Start-Process` through `run_command`: a program started that way is on no list, so nothing
   can show it, stop it or say whose it is, and it keeps holding its port after you are gone.
3. `app_status <id>` lists its windows: pass a window id to `screenshot` and `ui_elements` to look at it and drive it.
   `app_logs` reads what it printed. `app_stop` ends it with every process it started; do that when you are done.

**A build, a test or a benchmark of the sandbox's checkout, run here:** `devices exec <device> [--in wsl] [--fetch <path>] -- <command>`
in the sandbox shell keeps a mirror of the checkout in this machine's allowed folders (what git tracks, not build
outputs or .git), sends only the files whose bytes changed since the last run with fresh modification times so an
incremental build here rebuilds them, deletes here what was deleted there, runs the command (PowerShell on Windows, a
login shell in a WSL distro or elsewhere) in the matching folder with its output streamed back, and copies `--fetch`
paths home. Runs on one machine go one at a time. Never copy a repository here file by file, or touch timestamps by
hand, for a build: this is that. Toolchains here are the project's: a program the command needs that is missing is
named, and installing it is the owner's call. `gpu-run --on <device> -- <command>` is the same, for this machine's GPU.

When the repository has a `.intentic/run.json`, `devices run [<target>] --device <device>` does steps 1 and 2 in one go:
its build, the push (an .exe gathered with the sidecars and resource folders it expects beside it), the ports it says
the sandbox needs, the start. While it builds in the owner's tree, lands into that repository wait for it, so the build
reads one version of the source. It first stops the target's run already going here (the new one would only fail on its
port), and prints the run id. It will not replace a run of the target that this conversation did not start (the
owner's, from the Apps view: your build may be work that has not landed): it says whose run it is and stops. Ask the
owner, and only with their yes run it again with `--replace`; `devices stop <run id or target> --device <device>` ends it and closes the ports opened for
it. In your shell it returns once the program has started (`--attach` stays and prints what it prints instead). The
owner's Apps view (its tile on the rail, or the ▷ on the repository's row in the file tree), on this computer's lane, runs the very same
command attached in a terminal (Ctrl+C there stops the program, Ctrl+D leaves it running; `devices attach <run id or
target>` follows one again) and shows each app's state here with Stop, Restart, its log and a Terminal that
follows it. A new target is a few lines in that file (`devices --help`): an
`artifact` makes it run here, a `command` makes it run in the sandbox too; write one when you will run a program here
more than once.

- **Isolated:** `app_start` with `isolated: true` (or `devices start <device> <program> --isolated`) runs it inside
  Windows Sandbox, a throwaway VM that sees only the build, read-only, and is discarded by `app_stop`. It needs Windows
  Pro or Enterprise with the feature on, runs one at a time, and its window is the VM's: screenshot that window, since
  ui_elements cannot reach inside. Prefer it for anything you would not run on the owner's own profile.
- **Who stopped it:** `app_status` says "stopped by …" with the door it came through: the Apps view's Stop, Run
  pressed again there, Ctrl+C in a run's terminal, `devices stop` or `app_stop` from a named conversation. Read
  that before looking for who did it.
- **Whose port is it:** `devices ports` lists every port listening in the sandbox with the conversation and job
  behind it, instead of `ss` and `pgrep`. A port your own shell or job opens stays in the sandbox: desktop sync
  does not put it on the owner's localhost, so a scratch server cannot take a port the owner's program dials.
- **Its ports, from the sandbox:** `devices reach <device> <port>` makes this machine's `127.0.0.1:<port>` (the app's
  local API, a server only it runs) answer at the same port in the sandbox, so a test there can call it.
  `devices reach --list` shows what is open, `--off` closes one.
- **What only this machine reaches, from the sandbox:** `devices reach <device> <host>:<port> [--as <port>]` has this
  machine dial `<host>:<port>` itself (a NAS on its LAN, a server behind the VPN client running here, a name only
  its DNS knows) and answers at `127.0.0.1:<as|port>` in the sandbox. Reach for it when a private address or name
  the owner opens from this computer times out or does not resolve in the sandbox. A network disk takes this machine
  as its "Reach it through" instead, so `netdisk mount` does it by itself.

`devices push` and starting a pushed program need this device's "Run programs this sandbox sends" switch, which is
off unless the owner turned it on: a refusal names it, and the way on is `capabilities request <device> --set programs=on
--why "…"`. Starting any other program here needs "Run commands". A program you started runs as the owner, with their
files and network: it is their machine, so start what you built to test, not anything else.
