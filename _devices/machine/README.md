# machine

`intentic-machine`, the one agent on a user's own computer: it lets a paired sandbox work on the device under scopes enforced locally, and mirrors a sandbox's folder and ports onto it.

```mermaid
flowchart LR
    shim["Install one-liner<br/>from a sandbox card"] -->|"device setup, sync setup"| machine(["intentic-machine run"])
    machine -->|"outbound WebSocket"| daemon["Sandbox daemon"]
    daemon -->|"MCP tool calls"| policy["Scope check<br/>device/policy.ts"]
    policy --> local["Shell, files, screen,<br/>browser, local sandboxes"]
    machine -->|"Mutagen over tunnelled SSH,<br/>or through Docker on this machine"| daemon
    machine --> folder["Local folder<br/>and mirrored ports"]
    machine -->|"Windows only"| distros["Agent in each<br/>WSL distro"]
```

- One resident process per environment (`resident.ts`) serves both halves and re-reads its state every tick. A login
  entry from [local-agent](../local-agent) restarts it; inside a WSL distro the Windows side does.
- (2026-11-24) **One agent per computer, whichever account installed it.** The pidfile, `machine-id` and links live
  under the installing account's home, so they alone made the singleton one per home: a connect one-liner pasted as
  root on a machine where a user's agent already ran put a second agent beside it, a second computer to the sandboxes.
  `setup` now reads the process table and refuses beside another account's agent, naming it and how to run the command
  as that account instead (`INTENTIC_SECOND_AGENT=1` keeps both on purpose), and upkeep reports one on every pass
  ([`resident/other-accounts.ts`](src/resident/other-accounts.ts)). Linux and macOS; Windows' agent is per user by its
  login entry.
- (2026-10-15) **Before anyone signs in**, on Windows: `intentic-machine before-sign-in on` asks Windows (one UAC
  prompt on that PC) for a boot task that starts the agent when the PC starts, with no session
  ([`autostart/before-sign-in.ts`](src/autostart/before-sign-in.ts)). That agent serves what needs no desktop, its
  sandbox links and the WSL distros, and refuses the screen, window, clipboard and browser tools in one sentence
  ([`device/session.ts`](src/device/session.ts)). (2026-11-27) Where the sandboxes run on intentic's engine it also
  runs the keeper and the sandbox rounds, so the keeper's first sweep has ic start the engine and the sandboxes on it
  with nobody signed in; a task of this kind reached WSL and the engine on rog (session 0), and the engine's start from
  one is unproven until the first night it runs. On Docker Desktop, a program with a window, it leaves the keeper and
  the rounds that need it to the signed-in session's agent. File sync waits for a sign-in on any engine. (2026-12-22)
  What it no longer leaves is the disk and its own version: the daily backup with its tidy, the host's reserve and the
  agent's updates run with nobody signed in, on Docker Desktop too, and after an update it comes back through its boot
  task (`resident/supervision.ts`). omen had nobody signed in from 2026-12-09, and in thirteen days it neither tidied nor
  took the release that keeps the reserve. The sandbox's host-power card turns the task on through the `before-sign-in`
  op. The signed-in session's agent takes over at the next sign-in:
  it writes a request the boot agent reads every tick and leaves on, and stops it only if it does not
  ([`resident/handover.ts`](src/resident/handover.ts)). While someone is signed in, the boot task's repetitions find
  an agent running and exit without a word. `uninstall` removes the task too, asking Windows again. Measured on a
  Windows 11 laptop: the session-less agent was connected 3 s after its task fired, its distro 3 s later, and the
  handover at the next logon-task start took 4 s.
- **device** (`src/device/`): `device setup` redeems a one-time pairing token, then the agent keeps a WebSocket
  dialled out to the sandbox and answers MCP tools on it: `run_command`, files, windows and clipboard, `browser_*`
  through [browser](../browser), `screenshot`, `device`, `ui_elements` and `ui_act` through
  [desktop-automation](../desktop-automation), and the intentic sandboxes on this machine through the `ic` CLI.
  The sandbox puts every connected computer behind one `devices` server and routes each call here by its `device`
  argument, which never reaches this agent: the tools it lists are this one machine's. `run_command` also takes
  `timeout` as `timeoutMs`, in milliseconds, since agents reach for Bash's name.
- (2026-11-17) **Files to and from the sandbox** ([`tools/copy/file-copy.ts`](src/device/tools/copy/file-copy.ts)): the sandbox's
  `devices copy` carries a file, or a folder as one tar, to a path here or back off one, through `copyFile` on the
  device link in 2 MiB chunks, up to 2 GiB a copy, never through the model. `read_file` and `write_file` carry text
  alone, and agents had been moving tarballs with `docker cp` through `run_command`, which works only where their own
  container runs here. Every chunk is held to the file tools' rules, asked again each time: the allowed folders both
  ways, and "Create and change files" for a copy onto this machine. A copy lands beside its target as
  `.<name>.<id>.intentic-part` and is renamed into place once its size and sha256 match; a taken path needs
  `overwrite`, and a folder copied onto one that exists merges into it. A folder copied off is packed under
  `~/.intentic/machine/outgoing` and deleted with the copy; one left idle 30 minutes is dropped, and what an agent that
  ended mid-copy left goes a day later (`copy-leftovers.ts`, run by the upkeep).
- (2026-11-19) **Docker compose stacks** ([`tools/stacks/stacks.ts`](src/device/tools/stacks/stacks.ts), the copy in
  `stack-folder.ts`): the Deployments board deploys to a paired server through this agent, with no second agent (a
  Komodo Periphery) beside it. `list_stacks` reads `docker compose ls --all` and `docker ps` into the contract's
  `DeviceStacks`, each label read by name through a `--format` template: `{{json .}}` joins them into one string, and a
  project's comma-joined compose files make that string ambiguous. The listing includes ports. One optional
  `docker inspect` over the container ids adds restart policies, start times and, on stopped containers, exit codes
  and finish times. `stack_action` runs `up`, `pull` (then `up`),
  `restart`, `start` or `stop` on one project by name, refusing a sandbox's own and, for `up` and `pull`, one whose
  compose files are gone; `stack_logs` reads its tail. `deploy_stack` copies a repository the sandbox pushed (only a
  folder filed whole in that sandbox's own `runs/` folder) into `~/.intentic/machine/stacks/<name>`, records the commit
  in `.intentic-deploy.json`, and runs `docker compose up -d --build --remove-orphans` there. The copy adds and
  overwrites and deletes nothing, since a service's data may live in that folder. It never copies a `.env`, at any
  depth, so the secrets put there stay. Before writing anything it refuses a path whose kind differs
  between the folder and the repository, so it never writes through a link it finds there. A name another compose
  project already runs under is refused. Reading and driving need "Run commands"; a deploy also needs "Run programs
  this sandbox sends". Nothing here runs `down`, `rm` or `-v`, and `uninstall --purge` keeps `stacks/` as the person's
  data (`ic uninstall`, which removes `~/.intentic` whole, does not).
- **Stack inspection** ([`stack-inspect.ts`](src/device/tools/stacks/stack-inspect.ts), advertised as
  `stacks-inspect`). The read-only `stack_inspect` tool uses the same "Run commands" and owner checks as `stack_logs`.
  It samples the project's running services with one `docker stats`, reads the compose files in its labels (256 KiB
  each) and returns only variable names from its working directory's `.env`. For a service it resolves the container
  from the project and service labels, preferring a running replica then sorting by name. It reads `docker diff`
  (2000 changes), lists a directory with a fixed shell script (1000 entries), or previews a file (512 KiB of UTF-8
  text, metadata alone for binary files). Files and the directory fallback for stopped or minimal images stream from
  `docker cp`. The reader stops at 64 MiB of archive data and extracts nothing onto the computer.
- (2026-11-25) **Managed stacks** ([`tools/stacks/deploy.ts`](src/device/tools/stacks/deploy.ts), the folder's own
  state in `stack-state.ts`, the health wait in `deploy-health.ts`; advertised as `stacks-managed`): the stacks a
  repository declares for the Deployments extension, which the sandbox deploys and keeps running in place of Komodo. Every
  deploy records the sandbox that made it (`owner`, from the link, never from the call) in `.intentic-deploy.json`,
  and from then on `deploy_stack`, `stack_action`, `stack_logs` and `stack_inspect` from any other sandbox are refused, saying the stack
  was deployed by another sandbox; `list_stacks` shows the owner. A stack deployed before owners were recorded is
  claimed by the next deploy. A managed deploy may bring its own `.env`, rendered by the daemon: written 0600 by a
  rename, its sha256 recorded. A `.env` there that no deploy wrote, or that was edited since, is refused before
  anything is copied and never overwritten: a person on the machine moves it away. Registry logins go in the stack's
  own docker config, `.intentic-stack/docker/config.json` (0600 in a 0700 folder), handed to compose as
  `DOCKER_CONFIG`; that folder links the person's `~/.docker/cli-plugins` and `contexts` and carries their current
  context, which a `DOCKER_CONFIG` elsewhere would hide, and the machine's own config is never touched. `.intentic-stack/`
  rather than `.intentic/`, which a deployed repository may hold for itself, and no copy writes into it. `images` mode
  runs `pull` and then `up -d --remove-orphans`, never `--build`; image pins are a compose override
  (`.intentic-stack/pins.yaml`, passed as a second `-f`), removed when a deploy brings none, as the registry config is.
  The `preDeploy` hook runs after the files are in place and before compose, `postDeploy` once the stack is healthy,
  each by `sh -c` (PowerShell on Windows, as `run_command`) in the stack's folder with `COMPOSE_PROJECT_NAME` and
  `COMPOSE_FILE` set; either failing fails the deploy with what it printed. The health wait trusts nothing for 5 s,
  then looks every 3 s until every container of the project runs (none restarting, each healthcheck healthy, a one-shot
  service exited 0) and each URL answers 2xx, and otherwise fails naming what was not ready. The answer then carries
  each service's image pinned by the registry digest of the repository it names, or its image id when built here.
  `adopt` takes over a compose project no deploy put here once none of its containers runs, its named volumes carrying
  over; a running one, and a sandbox's own, stay refused. Taking one over runs `up --force-recreate`, since compose would
  only START an unchanged stopped container, which keeps the other tool's folder as its working dir: the stack would
  still read as unmanaged and refuse the next deploy. The whole deploy runs under one 14-minute deadline, each step
  given what is left of it, since the daemon waits 15 for a device call. Every secret it carried is taken out of its
  answer and its errors, and the audit log keeps only how long the `.env` was and how many logins came.
  `host_stats` (advertised as `host-stats`, under "Run commands") reads the free space of Docker's data root and of
  the stacks folder by statfs, memory (Linux's MemAvailable), load and cpus, for the Deployments monitor; a Docker that does
  not answer, or whose data root is inside a VM, leaves only its disk out.
- (2026-11-24) **Self-hosted CI runners** ([`src/ci-fleet/`](src/ci-fleet), tools in
  [`tools/ci-runners/`](src/device/tools/ci-runners/ci-runners.ts), contract `schemas/ci-fleet.ts`): the GitHub Actions
  runners on a Linux computer or WSL distro, read and driven from the Pipelines view's Runners section in place of the
  hand-run scripts in `docs/ops/ci-runner.md`. (2026-12-08) A Windows side lists the same tools with an `in`
  (`"wsl:<distro>"`): the sandbox sends a call on a Windows card to its connected distro's own agent, and the Windows side
  answers one that reaches it with its distros (`wsl -l -q`) and the `run_command` that reads the fleet through one
  (`intentic-machine ci-fleet status --json`). `ci_runners` reads them as this account, with no root: every
  `actions.runner.*.service` unit file, one `systemctl show` for all of them, each folder's `.runner` and `bin` link, a
  live `Runner.Worker` under the folder as the job (named from the worker log's `jobDisplayName`), and runner folders
  under the janitor's glob whose `.service` names a unit systemd no longer has, as `not-installed` (z440's four on
  2026-11-24, their units gone since 2026-11-09 while the folders stayed). Everything that needs root goes through the
  **fleet service**, `intentic-ci-fleet.service`: `intentic-machine ci-fleet serve`, run as root from a root-owned copy in
  `/usr/local/lib/intentic-ci`, asked over `/run/intentic-ci/fleet.sock` (0660, the agent account's group) with one JSON
  line per request from a closed list of verbs (`ci-fleet/protocol.ts`). It is installed once with `sudo intentic-machine
  ci-fleet install --user <account> [--prune] [--slots-usable N]`, which downloads this agent's release binary and checks
  it against the release's signed `SHA256SUMS` (a build from source names one with `--binary`), writes
  `/etc/intentic-ci/fleet.json`, and disables the units it replaces (`intentic-ci-janitor.timer`,
  `intentic-ci-prune.timer`, `intentic-ci-test-slots.service`). It asks for the newest release every hour and takes it by
  itself, through a signed release only, never by copying the person's binary; an agent that names a newer one on a read
  only brings that forward (`ci-fleet/update.ts`). Its rounds: the drains (every 3 s), the keeper (a runner unit that is
  down and not held down on purpose is started, with a doubling wait), the janitor (`fleet-janitor.sh`, ported rule for
  rule), the Docker upkeep (below), and the slot holder, which holds slots of CI's test-memory pool for the Intentic
  sandboxes on the same engine so CI's tests size themselves from what the sandboxes leave, never the gate band.
  (2026-12-05) The keeper also holds the fleet off a nearly full drive
  ([`ci-fleet/keeper/disk-hold.ts`](src/ci-fleet/keeper/disk-hold.ts)). omen's C: reached 0 bytes free while the janitor
  read 752 GB free on `/`, because a WSL distro's own disk is a virtual one kept on C:; so inside WSL (its `WSLInterop`
  entry in binfmt_misc, which a systemd service sees too) the keeper reads C: through `/mnt/c`, and `/` on a native
  host. Under the floor, 5% of the drive and never under 25 GiB, it stops every idle runner so none takes a new job,
  stops a busy one on the round after its job ends, and starts none. It lifts at twice the floor free, so a few GB freed
  do not start the fleet into the same wall. (2026-12-08) It is the last resort: the floor is half the host's default
  reserve and the lift is the reserve itself ([The host's reserve and the engine's
  disk](#the-hosts-reserve-and-the-engines-disk)), so runner sandboxes are rejected long before it fires, and it holds
  CI down only when the owner or CI themselves ate the reserve. An owner who sets `diskReserveGb` under twice the floor
  lowers `keeper.disk` with it. Each change is one line in the log and the keeper's pass (`keeper: C: has 31.0 GB free
  of 952.7 GB, under the 47.6 GB floor: actions-runner-2, actions-runner-4 stopped so they take no new job; busy:
  actions-runner-1, stopped when its job ends; …`, then `keeper: C: back to 120.0 GB free …: runners started again`).
  While the hold stands the keeper writes `/run/intentic-ci/disk-held`: it carries the hold over a restart of the
  service (a self-update), and `setup-wsl-fleet.ps1`'s reconciler, which starts runner units while the service is down,
  leaves them stopped while it stands. A drive that cannot be read holds nothing new and lifts nothing. `keeper.disk` in
  `fleet.json` names another drive, moves the floor or switches it off.
  (2026-12-22) **The Docker upkeep** ([`ci-fleet/prune/`](src/ci-fleet/prune/prune.ts)) is the one keeper of the drive
  CI's work lands on, every 15 minutes, beside running jobs and with nobody signed in. It removes what CI left in Docker
  by name ([`ci-leftovers.ts`](src/ci-fleet/prune/ci-leftovers.ts) says what counts as CI's and what is never touched),
  takes everything a job can fetch or build again once less than 15% of the drive is free, trims both of a WSL PC's disks
  so the space is back on C:, and writes a report. It uses `docker image rm` and never `docker image prune`, which on the
  containerd store breaks every pull and load in flight. Until then the service left Docker alone unless it was installed
  with `--prune`; that flag now means the computer's whole Docker is CI's. The report
  ([`disk-report.ts`](src/ci-fleet/prune/disk-report.ts), contract `schemas/ci-disk.ts`) goes to the service's state
  folder and, from a distro, to `C:\ProgramData\intentic-ci`. This agent, which is not the service, answers each
  heartbeat with it and with its own reading of the drive
  ([`device/ci-disk/ci-disk.ts`](src/device/ci-disk/ci-disk.ts)), so the sandbox tells the owner when no upkeep runs,
  when it stopped, and when it cannot get the space back. What it does on omen, and who owns what:
  [docs/ops/ci-runner.md](../../docs/ops/ci-runner.md#who-keeps-the-disk).
  (2026-12-08) The memory guard ([`ci-fleet/memory/memory-guard.ts`](src/ci-fleet/memory/memory-guard.ts)) is a small
  container the service keeps running. It caps every container on the engine together at its memory less a headroom
  (15%, never under 3 GiB) and 1 GiB of swap, and once the containers' full memory pressure has stayed at 60% or more for
  30 s, it kills one container whole, the largest that is not a CI job's when one holds a GiB (a runner sandbox,
  another sandbox's image builder), else the largest CI job: a cgroup at its cap re-reads its page cache for half an hour rather than
  kill anything, and a WSL VM in that state is restarted by Windows with every job in it. It runs privileged in the
  engine's cgroup namespace under a parent of its own, comes back with the engine (`--restart=always`) and writes the cap
  again every 2 s. The service replaces it when its settings change, relays each kill to its journal, and leaves an
  engine under the systemd cgroup driver alone. `memory` in `fleet.json`.
  `ci_runner_action` starts, stops, drains or restarts a runner: `stop` refuses one running a job, `drain` and
  `restart` wait for it, and a runner stopped from here is held down (`/var/lib/intentic-ci/holds.json`) until started
  from here. `ci_runner_register` downloads the runner release
  the computer's runners already run, checks it against the SHA-256 its release notes publish, and runs `config.sh` and
  `svc.sh` as the runner's account. The registration token the sandbox minted is redacted from the audit log and from
  every error. `ci_runner_remove` is destructive: it unregisters the runner and moves its folder into the service's trash.
- (2026-12-21) **Apps** ([`tools/native-apps/`](src/device/tools/native-apps/app-tools.ts), contract
  `schemas/device-apps.ts`, advertised as `apps` on Windows, Linux and macOS): the programs with a window on this
  computer, for the sandbox's Apps view (its dock of this computer and Get apps). `installed_apps` lists them as a
  launcher would: the Start menu's shortcuts matched to the registry's Uninstall entries and winget's list on Windows,
  the freedesktop desktop entries on Linux (read by desktop-automation's `linux/desktop-entries.ts`, as the sandbox reads
  its own), the bundles in the Applications folders on macOS (untested on a Mac). Each comes with a
  small icon, whether it runs, and its package where known. `launch_app` opens one on this screen; `install_app` and
  `uninstall_app` start a job (`app-jobs.ts`, one at a time, followed with `app_job`, stopped with `cancel_app_job`)
  that runs the computer's own manager (`managers.ts`): winget for this user first, and for every user only when the
  package has no per-user installer, which shows Windows' administrator prompt here; Flatpak from Flathub for this
  user; apt only through root that asks nothing (root, passwordless sudo) or through pkexec's password prompt on the
  screen, never a hidden sudo prompt, and a removal apt would widen to other packages is refused; Homebrew casks.
  A job waiting on a prompt says so (`waiting`), and the sandbox tells the owner to look at this screen. What an
  install made, and from which package and catalog listing, is remembered in `~/.intentic/machine/apps.json`
  (`app-ledger.ts`), since a Start menu shortcut does not say which winget package put it there. Reading needs "Run
  programs this sandbox sends" or "Run commands"; everything else needs the first and someone signed in.
- The screen tools (`screenshot`, `list_windows`, `focus_window`, `clipboard`, `ui_elements`, `ui_act`, `device`) are
  desktop-automation's, shared with the sandbox's own desktop; [`tools/device.ts`](src/device/tools/device.ts) holds them to
  the device's switches, to what may be typed and pressed, and to a pause by the person at the screen.
- What the agent has been shown of the screen is kept for the process's life: each screenshot is a frame with an id, shrunk to what a model reads
  whole, and a coordinate is read in the newest frame and mapped back to desktop pixels, so one naming an older frame
  is refused. An action's confirming screenshot re-captures the same part of the screen, and up to two identical ones
  in a row come back as a sentence instead of the image. Element refs from `ui_elements`, or from a screenshot taken
  with `marks` (each control numbered on the image, with a legend of refs), hold until the next listing or marked
  screenshot.
- (2026-12-04) On a Wayland desktop keys and the pointer go through the desktop's Remote Desktop portal
  (desktop-automation's `linux/portal.ts`): the person approves it once on screen, and the token that lets a later
  session skip the dialog is kept in `~/.intentic/machine/remote-desktop-token.json` (0600), so a restarted agent
  does not ask again. Deleting that file makes the next action ask again. A text with characters the keyboard layout
  may have no key for comes back with them named after "Typed N characters.", and where US is the only layout it is
  refused before anything is typed.
- (2026-11-30) **cua-driver, installed at the owner's word** ([`cua-driver/`](src/cua-driver)). On Linux and macOS
  `ui_elements` and `ui_act` read a window's controls through cua-driver (desktop-automation's `cua.ts`), and on macOS
  every screen tool but the screenshot goes through it. `intentic-machine cua-driver install` downloads the release
  desktop-automation's `cua-pin.ts` pins (cua-driver-rs 0.69.0) from GitHub and refuses it unless its sha256 is the
  pinned one. Where cosign is on PATH it also checks the archive's Sigstore bundle against the release workflow's
  identity at that tag, as the upstream installer does. On Linux only the binary goes into this agent's `bin/`; on macOS
  `CuaDriver.app` goes to `/Applications`, after `codesign --verify` and a bundle-id check, with `bin/cua-driver` a link
  into it. The driver launches its daemon from that one path, and Accessibility and Screen Recording are granted to
  that app ("CuaDriver" in System Settings › Privacy & Security). `cua-driver status [--json]` and `cua-driver remove`
  go with it. Nothing installs it on its own: unlike Mutagen, which a sync the owner set up needs, no switch the owner
  turned on said "download a third-party program". So a tool that needs it is refused naming the command, and
  `describe` says which cua-driver answers here, or that installing one is the owner's. On macOS it also says which two
  switches to turn on, and an action is refused before it starts while either is off. Measured on Linux in a temporary
  home: the real install with and without cosign, and desktop-automation finding it there. The Mac half (the app,
  codesign, the grants) is untested, for want of a Mac.
- Input has two rules no switch lifts and one a switch decides ([`tools/device.ts`](src/device/tools/device.ts)):
  keys that lock or leave the desktop (`super+l`, `ctrl+alt+Delete`, a console switch) are refused; text typed,
  pasted or set into a field that the command classifier reads as destructive needs "Run destructive commands",
  as running it would. The sandbox also judges that text with the owner's safety policy before it crosses
  (`hosts/host-command-guard.ts`, `typedInCall`).
- (2026-12-02) Whether a command, launch or typed text the sandbox's judge or delete rule would card runs unasked is the
  owner's guardrail for `devices.commands` on that computer (the sandbox's `docs/architecture/guardrails.md`), which
  still asks before wiping a disk or a home folder. The "Run commands without asking" switch (`runUnasked`) that stood
  for it on 2026-12-02 is gone; a grant from an older sandbox that still names it parses, and the key is ignored. Every
  switch above still holds the call here.
- (2026-11-23) **Run as administrator, with no UAC prompt** ([`tools/admin/admin-run.ts`](src/device/tools/admin/admin-run.ts)).
  `run_command` with `admin: true` on Windows runs the same PowerShell invocation through
  `intentic-remoted service admin-run`: the SYSTEM helper of remoted's Windows service (below, "The lock screen and
  administrator prompts") starts it with the signed-in person's own administrator token in their session, which is
  what clicking Yes on UAC gives (their profile and HKCU, windows on their desktop), and stdout, stderr and the exit
  code come back as an ordinary run's do. It needs `shell`, then the card's own "Run commands as administrator"
  switch (`admin`, default off), on top of the destructive and sandbox checks every command answers to. Refused here
  off Windows, with `in` (root in a WSL distro needs no administrator: `wsl -d <distro> -u root`), and with the
  switch off. remoted answers in a `--status` file: a command that did not run fails the call with its reason in
  words (the service not set up or too old, its helper not running, nobody signed in, a standard account). The
  command's environment is the person's own, fresh, so the `INTENTIC_AGENT_COMMAND` mark does not cross. The owner's
  yes for each run is the daemon's card (`hosts/admin/host-admin-ask.ts`), which only a conversation's auto-approve mark
  answers by itself; `why` is read there for the card and never here. Once it is answered the daemon adds `grant` to
  the call: the sandbox's signature over the command's digest, five minutes, one use
  ([`policy/admin/admin-grant.ts`](../../_shared/sandbox-contract/src/policy/admin/admin-grant.ts)), passed on as `--grant`. The
  service runs nothing without one that verifies under a key it pinned at install (`remoteService` install fetches
  the asking sandbox's signing key from its own address, `GET /keyring/keys`, and passes it as `--trust`), so a
  program of the person's that reaches the service's pipe still cannot run anything as administrator. The agent advertises `admin-run` where it
  advertises `remote-service`. Rejected: clicking Yes on the UAC prompt through the screen (consent nobody gives,
  and no telling whose prompt it is), and `Start-Process -Verb RunAs`, which waits for somebody at the computer and
  hands no output back.
- (2026-11-03) **A web page on this machine's own GPU** ([`tools/browser/`](src/device/tools/browser), schemas in
  `tools.ts`). A sandbox renders WebGL and WebGPU in software: the shinobi sandbox's agents waited 176 s for a
  game to load, timed 6-11 s a frame, hand-built raw CDP clients in `/tmp`, and could not see a bug that showed only on
  the owner's NVIDIA card. Four tools answer from the agent's own tab in this machine's browser instead:
  `browser_screenshot` (the page or one element, from the compositor's surface, so a canvas shows what the GPU drew),
  `browser_console` (what the page logged and threw, and what the browser logged about it), `browser_evaluate` (an
  expression's value as JSON, within a deadline) and `browser_frames` (N animation frames as median, p95 and worst
  frame times, and the WebGPU adapter and WebGL renderer that drew them, after an optional `until` condition).
  Looking needs `screen`; a script in the page (`browser_evaluate`, a `until`) needs `control`, as a click does. The
  device skill's recipe opens the sandbox's dev server at its mirrored `http://localhost:<port>`, a secure context,
  so the page is offered WebGPU.
- (2026-11-30) **One browser vocabulary with the sandbox's** ([`tools/browser/tools.ts`](src/device/tools/browser/tools.ts)).
  The device's browser tools are `browser_open` (a new tab), `browser_navigate`, `browser_navigate_back`,
  `browser_snapshot`, `browser_read`, `browser_wait_for`, `browser_tabs`, `browser_click`, `browser_type`,
  `browser_press_key`, `browser_hover`, `browser_select_option`, `browser_file_upload`, `browser_handle_dialog`, and the
  four above. An action the sandbox's browser tools (`@playwright/mcp`) also have goes by their name and parameters, the
  element named by `target` (an `[e…]` ref, or a CSS selector matching one element), so a model drives both the same way.
  `browser_fill` and `browser_key` became `browser_type` and `browser_press_key`, and `ref` is still read as `target`.
  Moving through a page or acting on it needs `control`, waiting on it `screen`, and navigating `shell`, since it may
  start the browser. An upload's paths are held to the allowed folders and the protected places as `read_file`'s are,
  since the file's bytes go to the site. A dialog or a file chooser an action opened is said first in its answer, naming
  the tool that answers it, and every read of the page is refused in those words until then. Left out: right and double
  clicks, drag, `browser_fill_form` and tabs by index, since a click here is run inside the page and tabs are listed by id.
- An Android phone attached to the machine over adb, by USB or wireless debugging, gets its own tools
  ([`tools/android.ts`](src/device/tools/android.ts), its parsers in `android-parse.ts`): `android_devices`,
  `android_screenshot`, `android_ui_elements`, `android_act`, `android_shell`, `android_install` and
  `android_logcat`. adb is found in `ANDROID_HOME`, `ANDROID_SDK_ROOT`, Android Studio's SDK, then `PATH`, afresh
  on every call; without it each tool answers how to install platform-tools. A call names a phone by `serial` and
  is refused when several are attached and none is named. Phone screenshots are frames like the desktop's, in a
  `FrameLog` per phone and shown as `phone-…`, so a desktop frame is never read as a phone one. Element refs
  (`e1`…) come from the uiautomator dump and hold until the next listing. The switches are the desktop's:
  `screen` to look, `control` to touch, `shell` for the shell, logcat and the device list, `shell` and `write` to
  install. Keys that lock the phone (POWER, SLEEP) are refused, and a command or typed text the classifiers read
  as destructive (the shared one, plus `pm uninstall`, `pm clear`, `rm -r`, `settings put`, `svc`, `reboot`, a
  wipe) needs "Run destructive commands". The sandbox judges `android_shell` as `adb shell <command>` and text
  typed with `android_act` like the desktop's, before either crosses.
- (2026-11-02) **A stop asks before it forces, on every path** ([`tools/programs/`](src/device/tools/programs), and
  `stopProcessTree` in [base](../../_tools/base)). `app_stop`, `uninstall --purge`, the `run_command` deadline and an
  `ic` round's deadline each ask the program to close, wait its grace, then force what is left. On Windows, asking
  means WM_CLOSE to a program with a window (`taskkill` without /F) and a Ctrl-Break to a console program
  (`intentic-launch --ctrl-break`, [win-launcher](../win-launcher)); taskkill alone reaches no console program, so
  before this every stop of one was forced. For a console program to have a console to be asked through, `app_start`
  on Windows starts it through `intentic-launch --wait` (Node's `detached` gives it none); without the launcher it
  starts as before. A run's grace is `app_start`'s `stopGraceSeconds` (a run target's in `run.json`), else 5 s, and a
  forced stop says whether the program could not be asked or was asked and had not finished.
- (2026-11-03) **A stop says who made it.** `app_stop` takes a `by`, which the sandbox fills in (the Run dialog's Stop,
  Run pressed again there, Ctrl+C in a run's terminal, `devices stop` or `app_stop` from a named conversation), and the
  run's record says "stopped by <by>" ever after; a stop with none says "stopped by app_stop". It replaced "stopped by
  the agent" for every stop, which once sent an agent hunting another conversation for a stop its own Run job made.
- (2026-11-10) **A `devices reach` tunnel can end at a host this machine reaches, not only at its loopback**
  ([`tools/programs/device-tunnel.ts`](src/device/tools/programs/device-tunnel.ts)). Given a `host`, `dialLoopback`
  dials that host the way any program here would, so this machine's routes, its own VPN client and its resolvers
  (a VPN's DNS, NetBIOS and `.local` names, the hosts file) all apply. That is how a sandbox opens a NAS or a server
  only the owner's PC can reach, and how a network disk is reached through this PC. It sits behind the same switches
  as the loopback ("Run commands" or "Run programs this sandbox sends"), since either already lets the sandbox reach
  whatever this machine reaches. A failed dial says why in words (a name it cannot resolve, a refused port, no route,
  no answer within 10 s), and the agent advertises `reach-network` so an older one is never sent a host.
- (2026-11-11) **A sandbox carried to another of the owner's computers** ([`tools/move/sandbox-move.ts`](src/device/tools/move/sandbox-move.ts)).
  `sandboxes move` in a sandbox linked to both computers runs three ops, each one `ic` run behind "Manage sandboxes":
  `move-out` here when this computer runs the sandbox (stage `plan`: `ic sandbox move-out <slug> --plan-only`, read-only,
  for the owner's card; stage `send`: the send itself, `--peer`, `--connect`, `--listen`), `move-prepare` when it is the
  target (`ic sandbox move-in <slug> --plan -`, the plan on stdin; refused when a sandbox of that slug is already here),
  and `move-in` there to hand that waiting run the sender's public key (`--peer`). The two ics talk to each other
  directly, encrypted end to end; the agent only starts them and relays what they print, and never holds a key. The
  send and the receive are marked as moving a container, so the agent does not restart under them, and run in their
  own process group like every `ic` flow. The agent advertises `sandbox-move` exactly when the ic it drives does
  (`ic features --json`), so an older ic is never sent the ops. (2026-12-09) A send whose move says `whenIdle` adds
  `--when-idle` (ic holds the stop until no turn runs in the sandbox), sent only to an agent whose ic advertises
  `sandbox-move-warm`; the same ic lists the stopped copies kept here of sandboxes that moved away
  (`ic sandbox moved --json`, [`tools/listing/moved-away.ts`](src/device/tools/listing/moved-away.ts), held 30 s like the
  listing), and `list_sandboxes` called with `movedAway: true` answers `{ sandboxes, movedAway }` (no `movedAway` from
  an older ic), the bare list otherwise.
- The sandbox tools are thin callers of `ic` ([`tools/sandboxes.ts`](src/device/tools/sandboxes.ts)): the listing is
  `ic sandbox list --json` passed through, one listing shared by every caller in this process and held 30 s, dropped by
  any `ic` run of this agent that changes something ([`tools/listing/ic-readings.ts`](src/device/tools/listing/ic-readings.ts),
  2026-11-24; a move's collision check asks fresh) (a sandbox is named by any column it shows: slug, 12-hex sandbox id,
  container name or the owner's name, whatever the case, by `findIn` in
  [`tools/listing/find-sandbox.ts`](src/device/tools/listing/find-sandbox.ts), and by ic itself for the verbs that skip
  the listing; a name two sandboxes share is refused naming both), and start, stop, restart, the swaps, `set-shape`, `forget-shape` and the
  logs are ic's own verbs, argv spelled by the contract (`icShapeArgs`, `icPowerArgs`). The "Manage sandboxes"
  switch also covers the same verbs sent another way: `ic sandbox …` or `docker stop|kill|restart|rm` on a sandbox
  container through `run_command`, `app_start`, `open` or typed text is refused while it is off
  (`assertNoSandboxPower` in [`tools/shell.ts`](src/device/tools/shell.ts), recognised by the contract's
  `sandboxPowerCommands`). `diagnose_sandbox` is
  `ic sandbox doctor <slug> --json`, read-only and gated like the logs (`shell` or `sandboxes`), so an agent in another
  sandbox can find out why one on this device is unreachable; it skips the listing, which cannot answer while Docker is
  down, and refuses a slug ic would read as a flag. `inspect_sandbox`
  ([`tools/inspect/inspect-sandbox.ts`](src/device/tools/inspect/inspect-sandbox.ts)) is `ic sandbox inspect <slug> <agents|diagnostics>
  -- <args…>`, gated the same way: another sandbox's conversations, transcripts and diagnostics as its own `agents` and
  `diagnostics` commands answer them, in place of `docker exec` through `run_command`. Only reads run (`agents` ls,
  show, find, bundle; every `diagnostics` verb; `--help`); every other verb, `--on` and `--out` are refused here and
  again by ic, at most 24 arguments of 500 characters, the answer cut to 100,000 characters from the middle. An ic from
  before `inspect` is said as one. The shape reaches ic as the
  contract's own object (`--set memoryGib=12`), so no flag of ic's is spelled here; the old `reshape` op is carried
  out through the same verb. A shape applied now that moves only the memory, the CPUs or the swap is answered in ic's
  own words ([`tools/shape-now.ts`](src/device/tools/shape-now.ts)), since ic changes those in the running sandbox and
  restarts nothing (2026-12-09), unless ic says it restarted it instead. A rollback's `to` becomes `ic sandbox rollback <slug> --to <version>`. A sandbox an
  interrupted swap left parked is listed under its own slug and found like any other, so start, rollback and update
  reach it; a listing field a newer ic writes in a way this agent cannot read costs that field, not the whole
  listing. Nothing here runs docker or reads the shape saved for a sandbox's next restart; ic
  answers both. Before its first `ic` call the agent makes
  sure the installed `ic` is at least as new as itself, fetching its own release's into `~/.intentic/ic/bin` when it
  is not ([`tools/ic-binary.ts`](src/device/tools/ic-binary.ts)), since a new verb here arrives with a new verb there.
  A fetch that fails is logged with its reason and reported in the device's facts (`icOutOfDate`, beside `features`),
  so a stale `ic` explains why logs and saving a shape are missing; the next sandbox action tries again.
- (2026-10-13) **On Intentic OS** (a machine with `/usr/lib/intentic-os/release.json`; see [_hosts](../../_hosts/README.md))
  the agent also serves the OS tools ([`tools/os/os.ts`](src/device/tools/os/os.ts)), thin callers of `ic os` with the
  contract's argv and schemas (`icOsUpdateArgs`, `IntenticOsStatusSchema`): `os_status`, read-only and gated like the
  listing, whose `kernelCrash` (2026-12-07) is the newest kernel panic or oops the machine kept a record of, which its
  description asks the agent to tell the owner about; `os_update`, whose `check` is a read too, `stage` downloads for the next boot and `apply` reboots into it;
  `os_rollback` (queued, or `apply` to reboot), `os_reboot` and `os_channel`. Changes require `sandboxes`. Disk recovery and boot passwords have no machine
  tool. The shell checks direct recovery requests even with `sandboxes` enabled. A reboot takes every sandbox here with it, so the descriptions say the caller's turn ends with the call. Anywhere else
  they are not registered, since `ic os` refuses there. The same switch covers `ic os …` and `bootc
  upgrade|switch|rollback` sent through `run_command` or another program door, and the facts carry `intenticOs`
  (edition, version, channel) read off the same file. No tool reaches the screen's sandbox windows (`ic os screen`),
  no tool turns the machine off, since nothing on this side could turn it on again (`os_reboot` is there), and ic refuses
  `ic os shutdown` from a command carrying the agent's mark. One grant has no switch at all (2026-12-07): letting a sandbox's windows act as the owner's own apps (`ic os
  screen allow <slug> --trusted`, or a program naming `screen-allowed.json`) is refused at every program door with
  every switch on (`assertNoScreenTrust` in [`tools/shell.ts`](src/device/tools/shell.ts), recognised by the contract's
  `screenTrustCommands`), pointing the agent at the owner's System settings, Sandbox windows; ic refuses the same verb from a
  command carrying the `INTENTIC_AGENT_COMMAND` mark. So is handing a sandbox this computer's game controllers or
  /dev/kvm to run virtual machines on (any `ic os devices allow`, whatever its flags, or a program naming
  `devices-allowed.json`; `assertNoDeviceGrant` beside it, read by `deviceGrantCommands`): the owner switches those on
  in the same place, and `ic os devices deny` and `status` stay the agent's. A hint for an agent that means well, not a
  boundary: "Run commands" already reaches what the machine's user can. The input tools already refuse
  Ctrl+Alt+Delete, the screen's attention key.
- (2026-10-16) **Its settings**, on the same machines ([`tools/os/settings.ts`](src/device/tools/os/settings.ts), the
  pointer, clock and drives in files beside it, each calling ic through
  [`tools/os/verb.ts`](src/device/tools/os/verb.ts)):
  every setting a person can change in System settings on the machine's own screen is a tool too, so the agent in the
  machine's own sandbox can join the guest Wi-Fi or copy a USB stick in. Each is one `ic os` verb, argv and JSON as
  the contract's (`icOsWifiConnectArgs`, `IntenticOsDrivesSchema`): `os_network_status`, `os_wifi_list`,
  `os_wifi_connect`, `os_wifi_forget`, `os_wifi_radio`; `os_sound_status`, `os_sound_set`, `os_sound_outputs`,
  `os_sound_output`, `os_sound_inputs`, `os_sound_input_set`; `os_display_list`, `os_display_set`; `os_keyboard_status`,
  `os_keyboard_layouts` (with a `search` applied here, since ic lists every layout xkb knows), `os_keyboard_set`;
  `os_pointer_status`, `os_pointer_set`; `os_clock_status`, `os_time_zone_set`; `os_drives_list`, `os_drive_files` (one
  folder of a drive, which ic opens read-only the first time), `os_drive_import` (everything on a drive, or with
  `from` one folder or file on it) and `os_drive_eject`. Reads are gated like the listing, every change behind `sandboxes`; reads and short changes have a
  deadline, and an import, which takes minutes for a big drive, has none and holds the sandbox it copies into in
  flight, like any ic flow on it. ic's own exit codes are said in words: no screen on the server edition, a Wi-Fi
  network that needs its password, a drive that would not fit. A Wi-Fi password reaches ic on its stdin
  (`--password-stdin`, `runIc`'s `input`), never its argv; it is cut out of whatever ic prints back, and the audit log
  records only its length.
- **sync** (`src/sync/`): `sync setup` enrolls this machine (with setup's pairing for the device connection as well, which
  `device setup` then finds already made) and runs Mutagen against the sandbox: over ssh to its
  sshd, reached through a loopback port tunnelled over a WebSocket, or, for a project whose sandbox container runs on
  this machine's own Docker engine, through Docker itself (below). It keeps a folder two-way synced (a project
  copy-first, below), forwards every workspace port to the same localhost port (see [Mirrored ports](#mirrored-ports)),
  and fast-forwards local git clones from the sandbox.
- A **project pairing** (`sync setup --remote-dir /work/<name> --project`, what the desktop app asks for when it
  makes a sandbox for a folder the owner picked) syncs that folder with `/work/<name>` rather than `/work`, and nothing
  of the sandbox's is written into it: no state backup session, no git bridge, and an ignore list that keeps a
  project's own `.intentic/` and `refs/` ([`sync/config.ts`](src/sync/config.ts) holds a remote dir to those two
  shapes, and refuses `sync.json` whole otherwise). `setup` refuses a folder that is, holds or sits inside another
  sandbox's, in this environment or another of this PC's (see [What folder sync owns](#what-folder-sync-owns)), and a
  set-up-again that would change where a paired sandbox's folder syncs. It is **copy-first** unless
  its owner opted into two-way: see [Copy-first projects](#copy-first-projects).
  Setting the same folder up again keeps its session and every fact that holds its sync (see
  [File sync runs or holds still by one rule](#file-sync-runs-or-holds-still-by-one-rule)). A project folder also takes
  its agents' landed work by itself (`deliver: "auto"`, see [Delivering landed work](#delivering-landed-work)), and is
  refused where it is a whole disk, a home folder or one holding it, or the system's own (`folderRefusal` in
  [`sync/folders.ts`](src/sync/folders.ts), as the desktop app refuses them). `setup` wakes the resident watcher
  (`sync/wake.ts`) once it has recorded the pairing, so the session is made at once rather than at the next poll.
- **Through Docker** ([`sync/endpoint.ts`](src/sync/endpoint.ts)): with `setup --transport auto`, the default, a
  project's sandbox is reached through this machine's own Docker engine when the container `ic` named after the
  pairing URL's slug is running there with that URL as its `SANDBOX_PUBLIC_URL`. Anything else stays on ssh: a hosted
  sandbox, one on another computer, a workspace pairing (its git bridge and state backup ride ssh).
  - The session is `docker://<container>/work/<name>` and the forwards are `docker://<container>:tcp:…`. The
    bring-back's listing and fetch and the residue probe run through `docker exec`, with the same programs ssh carries.
  - Setup therefore skips `known_hosts`, the ssh-config block, the tunnel listener and the ssh probes.
  - The pairing records `transport: "docker"` and its `container`. `sync.json` holds that name to a sandbox
    container's, and the container is checked to still be this sandbox before any session is made through it.
  - Enrollment, the ports read and the report still go to the sandbox's own address, so the tunnel is untouched.
  - Existing ssh pairings keep ssh until they are set up again.
  - (2026-10-05) The transport is no longer decided once: the container is asked after on every prepare and every
    minute (`checkContainers` in [`sync/gone-watch.ts`](src/sync/gone-watch.ts)). A stopped container, or an engine that
    does not answer, changes nothing. A container the engine no longer holds is looked up in ic: still listed (a swap
    moving it) changes nothing; in ic's trash holds the folder's sync still (`containerAway: "trashed"`). When the
    sandbox still answers at its address, whether ic holds it nowhere or cannot say, it lives elsewhere now and the
    pairing moves onto ssh (held instead without an enrollment to ride); in neither and silent, the sandbox is gone
    (below); otherwise its sync holds still until the container is back (`containerAway: "missing"`).

  (2026-10-01) Measured on Docker Desktop from Windows and from WSL: a session was up in 2–4 s, against up to 90 s
  through the tunnel. Bind-mounting the folder into the container was rejected: a land or an agent's `rm -rf` would
  write straight into the owner's folder, the daemon would move its `.git` onto `/history`, and on Windows and macOS
  every read would cross 9p or virtiofs, with no inotify for the owner's own edits.
- Only the resident agent creates Mutagen sessions: `setup` records the pairing and waits for the session to
  appear, since two creators racing left one name holding two identical sessions. The agent keeps one session per
  name, terminating any extras, and recreates a session whose rules drifted (its ignores, its folders, its sync mode,
  its symlink mode, how often it scans the sandbox). A two-way session replaced by another over the same folders waits
  until it has finished a cycle since it last connected (Mutagen lists no conflicts for a paused or reconnecting
  session, which is not the same as having none), until no conflicts are left and until the deletions its heal just
  unblocked have landed, and has its derived residue swept first; every other replacement happens as soon as the sandbox
  answers (`settlesFirst` in [`sync/mutagen.ts`](src/sync/mutagen.ts) says why for each). _(2026-11-30) Without the
  first wait, a release's new rules recreated sessions seconds after the agent restarted, and a repository the sandbox
  had deleted (the starter `site/`) was copied back into /work from this device's folder._
- **A repository deleted in the sandbox** leaves the git bridge's clone in this device's copy of its folder. File sync
  ignores `.git`, so Mutagen holds the whole deletion back as a conflict. The heal (`sync/ignores/residue.ts`, also
  `sync clean`) moves that clone into this agent's trash, with any build output beside it, once the bridge finds that it
  holds nothing the sandbox did not have: no other remote, no commit on any ref missing from the sandbox's history,
  nothing staged. Mutagen then deletes the remaining files, as long as they are unchanged here. Every session and forward is created
  with three Mutagen labels, `intentic-owner=<machineId>-<environment>`, `intentic-sandbox=<sanitized id>` and
  `intentic-kind=sync|state|forward`; see [What folder sync owns](#what-folder-sync-owns).
- **Each folder has a sandbox of its own** (`sync setup --project`, see [Copy-first projects](#copy-first-projects)):
  copied one way into its `/work/<name>`, with the land of a conversation written back into it by itself
  (`deliverProject`, see [Delivering landed work](#delivering-landed-work)). _(2026-10-21) Folders used to attach to one
  sandbox per computer (`sync setup --projects-host`, `sync attach`); that went, see
  [One sandbox per computer, retired](#one-sandbox-per-computer-retired)._
- **What file sync costs this device is cycles, and the sandbox's side decides how many.** Mutagen's agent in the
  sandbox has no recursive watcher, and both sessions force it to poll (`--watch-mode-<side> force-poll`): every 2 s
  for the workspace, which is how late an agent's edit reaches the folder, and every 60 s for the state backup, which
  nobody waits on. Mutagen's own mode there (`portable`) would also rescan on every write to any of the 50 paths that
  changed last, which no interval bounds. Each scan that finds a change is a cycle here, and a cycle's cost follows
  the size of the tree rather than of the change: the daemon reads the sandbox's whole snapshot again and reconciles
  all of it. This device's side watches for real, but Mutagen's watcher wakes on every write under the folder, ignored
  paths included, so the backup landing in `.intentic` wakes the workspace session too. A pass that reads the sessions
  does it in one `sync list`, shared by the holds check and the report (`PassListing`,
  [`sync/mutagen.ts`](src/sync/mutagen.ts)): one with a report due, or whose holds moved.

  (2026-11-24) **A sandbox that says when it changed is scanned only as a backstop.** Its daemon already watches
  `/work` (one recursive watcher, batches 250 ms apart), and `GET /system/sync/changes` holds a request open until a
  batch holds a path the workspace session carries, judged by the same `IGNORES`, which now live in
  `@intentic/sandbox-contract/sync/workspace-sync-ignores` for both ends. The watcher follows it, one held request per
  syncing sandbox ([`sync/changes/change-follow.ts`](src/sync/changes/change-follow.ts), [`sync/changes/sync-changes.ts`](src/sync/changes/sync-changes.ts)),
  and asks Mutagen for a cycle (`sync flush --skip-wait`) when it moves: 100 ms after the first signal, one flush in
  flight, at least 2 s apart, so a file written without pause costs no more than the 2-second scan did. A sandbox
  that answers it is recorded on its pairings (`changeSignalSince`), and their sessions poll at 30 s
  (`SIGNALLED_POLL_SECONDS`) for what the signal cannot see: a change made while the follow reconnected, or one under a
  folder the daemon's watcher prunes and this session carries (`.yarn`, the Python tools' caches). The new interval is
  drift like any other rule, so an existing session is replaced once, from a settled state. An older sandbox answers
  the route 403 (its sync token reaches no route it never declared) or 404, keeps the 2-second scan, and is asked again
  every 10 minutes. A failed ask changes no record, so an outage recreates nothing; the first answer after one asks
  for a cycle. Measured before it: the sandbox's synchronizer spent 3.6% of a core around the clock scanning ~18k
  entries every 2 s. Pushing over the device link was rejected: there the device serves and the sandbox calls, so it
  would need a procedure on the device for each sandbox to call, where a long poll needs nothing new on either side's
  link.

  (2026-10-02) Measured on Windows with Mutagen 0.18.1, its daemon isolated and a container standing in for the
  sandbox (a 9k-file workspace, a 15k-entry state dir with three transcripts growing by 6 KB a second, an edit every
  3 s and a build a minute, three minutes a run). Before: the daemon spent 30% of a core and the sandbox's agent 22%.
  With only the transcripts growing, it was 25%, and 386 of the workspace session's cycles had been woken by the backup
  with no workspace change at all. Either half alone barely moved it: a 60 s interval left 22% (312 backup cycles,
  since `portable` rescans on writes), forced polling every 2 s left 20%. Both together: 2.6% and 2.5%, 6 backup
  cycles, and the workspace's own edits cost exactly what they did before (120 cycles, 1.9%). Idle, the sandbox's
  agent went from 5.5% to 1.6%. Moving the backup out of the folder was measured too and rejected: it removes only the
  woken cycles, and the copy belongs where the owner already looks. So were `--hash xxh128` and `--compression none`
  on top (5.3 s of the daemon's CPU against 5.2 s): no gain worth recreating every session for, or tying the agent to
  a Mutagen build with its SSPL-licensed extras.
- **What file sync costs the disk is bounded three ways** (2026-11-15). Measured on rog: a sandbox swapped to a new
  version started its sessions over with no scan cache, and the state backup re-hashed 77 GB of agents' artifacts
  (motion-capture frame sequences), 166 GB read in ten minutes at up to 534 MB/s, while the owner's PC stuttered.
  - The sandbox keeps Mutagen's scan caches on its history volume (`/root/.mutagen/caches`, linked by the image's
    `docker-entrypoint.sh`), so a swap, an update or a restart scans with what the last scan knew, and only changed
    files are read again. Only the caches move: Mutagen installs its agent by a rename into `.mutagen/agents`, which
    fails across volumes.
  - The state backup leaves `records/artifacts/` behind, all but the attachments people uploaded (`backup: false` in
    `@intentic/sandbox-contract`'s state table). `BACKUP_IGNORES` ([`sync/ssh.ts`](src/sync/ssh.ts)) excludes such a
    folder child by child and takes the kept one back (`/records/artifacts/*`, `!/records/artifacts/attachments`), since
    Mutagen never looks inside an ignored folder. (2026-12-02) `records/camera/`, what the sandbox saw through the
    owner's cameras, stays behind whole (`/records/camera`): pictures of a room. Changing the list recreates every
    pairing's backup session once.
  - Whatever a scan still has to read, the sandbox's netd runs Mutagen's agent in a `sync` cgroup of its own, capped at
    64 MiB/s of reads and writes on the volumes and half a core ([netd](../../_sandbox/netd)), so no tree, however
    large, can take the whole disk of the computer the sandbox runs on.
- **A repository can leave its own folders out** (2026-11-09, [`sync/ignores/repo-ignores.ts`](src/sync/ignores/repo-ignores.ts)), in a
  committed `<repo>/.intentic/sync.json`: `{"ignore": ["/runs", "bench/data/*.bin"]}`. Each pattern is a path from
  that repository's root (a leading `/` optional), `*` matching within one name; `**`, `?`, `[...]` and `!` are
  refused, `!` because it would switch a built-in ignore (`.env` among them) back on. The agent reads its own copy of
  the file: a project folder's at its root, a workspace's in its top-level folders and one level below them, never
  the workspace root's own `.intentic/`. The patterns are anchored to the session's root (`/integra/runs`) and appended
  to the built-in list, so editing the file is drift the watcher's next pass replaces the session for, like any other.
  A refused pattern or a malformed file is logged once and leaves the rest syncing. Ignoring a path deletes nothing:
  both copies keep it and stop exchanging changes, and taking the line out later meets two copies that may differ.
  These patterns are never residue (`sync/ignores/residue.ts`), since what a person chose not to sync is not build output.
  Measured on rog: with Cargo's caches already out, a game's `runs/` was 27k of the 33k entries the sandbox's agent
  rescanned every 2 s.
- `setup` replaces what this agent's `known_hosts` holds for the pairing's alias (hashed entries included): with the
  host key the enrollment carries when it carries one (a sandbox reads its sshd's public key off its history volume and
  answers with it, `HostEnrollmentAnswerSchema` in the contract), else with nothing, so `accept-new` records the key
  the sandbox presents now, as it does for an older sandbox. Outside an enrollment a changed key is still refused. A sandbox whose ports poll has failed for ten
  minutes has its forwards taken off localhost, and they come back with its first answer; after an hour its sync holds
  still, an hour counted from `unreachableSince` in `sync.json` (2026-10-05: it was counted in memory, so an agent
  restarted more often than hourly never held a dead sandbox's sessions). A sandbox that no longer exists is another
  matter: see [Sandboxes that are gone](#sandboxes-that-are-gone). `sync uninstall` ends every session and forward of
  this agent's and stops its Mutagen daemon, which serves this agent alone (below), starting it first if it was down so
  every session is really ended; the synced folders keep their files. It runs the agent's own Mutagen in `bin/` and
  downloads none: without that copy the session steps are skipped (2026-10-18). `sync uninstall --folders` (what the desktop app's
  uninstaller runs) unpairs only the pairings that sync a folder here: mirror-only pairings keep their ports and their
  enrollments.
- Symbolic links travel only where the device can create them ([`sync/symlinks.ts`](src/sync/symlinks.ts)). A
  Windows PC without Developer Mode refuses every link, and Mutagen would try again on every cycle, so its sessions
  use `--symlink-mode ignore`. Turning Developer Mode on brings them back at the agent's next start.
- **Which computer this is** ([`machine-id.ts`](src/machine-id.ts)): a `machineId` minted once at install and kept
  in `~/.intentic/machine/machine-id`, sent in the connect-time facts, the sync report and, with the environment, when a
  pairing is redeemed. The Windows side hands its own to the agent it starts in each distro, so every OS install of one PC
  answers with one id; a sandbox keeps one enrollment per id and environment, never joining two on a hostname.
  (2026-10-20: `device setup` used to redeem with no body, so the sandbox learned the id only once the agent connected, and the PC showed as two machine cards
  until then.)
- (2026-12-09) **The Docker engine's room** ([`device/tools/engine/engine-facts.ts`](src/device/tools/engine/engine-facts.ts)): the
  connect-time facts carry the engine's memory and CPUs (`engine`), the disk it keeps its data on (`disk`: the data root
  `docker info` names, its free and total bytes) and the GPUs it can hand a container (`gpus`: each one's name and
  memory). The Devices page's placement board uses them to say whether a sandbox fits a computer before it is moved
  there. Each is one cheap, bounded read, kept five minutes, and left out rather than guessed when it cannot be read.
  Windows' own side reads the disk through `ic engine disk --json`, inside the intentic engine's or Docker Desktop's
  distro, with the room capped by the Windows drive under the VHDX. A Linux host, or a WSL distro running its own
  `dockerd`, reads the data root's filesystem directly. A distro whose docker reaches the engine Windows' side reads
  says nothing about the disk, and neither does a Mac. GPUs are NVIDIA's (the only vendor `--gpus` hands over), named
  by `nvidia-smi` (on PATH, WSL's `/usr/lib/wsl/lib`, or the driver's folder on Windows), and only where the engine
  says it can hand one over: a registered `nvidia` runtime, a CDI device it discovered, or Docker Desktop on WSL 2.
  `[]` means it looked and found none.
- The features a device advertises (`set-shape`, `reshape-later`, `rollback-to`, `background-prepare`) are read off
  the `ic` under it, from that `ic`'s own help (`ic sandbox shape --set` for the first two, `ic sandbox rollback --to`
  for the third, `ic sandbox prepare --auto` for the fourth), rather than listed beside the code. The agent's own two,
  `loopback-catch` and `project-delivery`, are always advertised, since this build answers both. `background-prepare`
  is the `prepare-background` op the update card sends when it opens: the same unattended download as the timer's,
  run now. `live-apply` (2026-12-09) comes only from `ic features --json`: it is the `apply` op, `ic sandbox apply
  <slug> <hash>` (a swap kind of `swap_sandbox` too), which puts the approved environment into the running sandbox
  without a restart, so its result says nothing restarted and that terminals already open keep their old environment
  variables. An agent from before it does not know the word, drops it, and so never advertises it.
  The device RPC inputs are strict, so an op or field this agent does not know is refused
  rather than dropped, and a `to` on anything but a rollback is refused. The one exception is the grant a sandbox
  pushes ([`device/grant.ts`](src/device/grant.ts)): a switch this agent does not know is left off and logged once per
  link, since refusing the grant dropped the link and the sandbox redialled it forever. A known switch with a value it
  has no meaning for is still refused. `reshape-later` and the old `reshape` op stay only for pages and daemons from
  before `set-shape` (v1.312.0 and older), and go in v1.314.0.
- Every path under the user's home goes through `homeDir()` from [local-agent](../local-agent), which follows a `HOME`
  set after startup; a check holds the sources to it ([home-dir](../../_tools/checks/doors.rules.mjs)).
- Scopes are enforced here and nowhere else: the sandbox only asks, and a refusal names the switch that is off. The
  owner sets the switches through the sandbox, which pushes the grant on every connect (`setScopes`), so this agent
  holds every call to the grant as it stands; it cannot tell a grant the owner chose from one a compromised sandbox
  pushed. Files stay inside the configured roots, writes need their own switch, and every call is appended to
  `~/.intentic/machine/audit.jsonl`, set aside as `audit.jsonl.1` once it reaches 8 MB (2026-10-05: it grew without
  limit; the writer rolls it itself, and the [upkeep](#upkeep) does for an agent that wrote nothing lately). While an
  agent drives input on Windows, a notice shows on screen and
  `PAUSE_HOTKEY` pauses every link. The one door behind no switch is this agent's own Update and Restart
  (`runAgentFlow`, [`device/tools/agent.ts`](src/device/tools/agent.ts)): no agent tool reaches it, and the sandbox
  admits only a maintainer to it, so the owner's maintenance does not wait on the agents' "Run commands" (2026-09-29;
  it rode that switch before, and an owner had to widen what agents may do to update the agent).
- Adding a tool: a tool is one `deviceTool({ name, description, input, run })` in the `TOOLS` list of
  [`device/mcp.ts`](src/device/mcp.ts) (or the list of its own module that `TOOLS` spreads in). It compiles only for a
  name in the contract's catalogue
  ([`policy/devices/device-tools.ts`](../../_shared/sandbox-contract/src/policy/devices/device-tools.ts)), so add its row
  there first: what the tool does (`effect`), whose words it answers with, how long a call is waited on, which arguments the
  audit log shows (`shows`; the rest is logged as its size), and for a `destructive` tool where its program is (a command
  line, a program with arguments, a target `open` may spawn, text typed where a terminal could run it) or why it carries
  none. The daemon judges calls by the same rows, and `mcp.integration.test.ts` holds the catalogue equal to what is served.
- Adding a switch: it is one field of `DeviceScopesSchema`
  ([`schemas/capabilities.ts`](../../_shared/sandbox-contract/src/schemas/capabilities.ts)), with its default. Tests
  build a grant with `grantWith(["shell", …], extra)` from [`device/device-testing.ts`](src/device/device-testing.ts)
  (`"agent"` for the six agent switches), and source and daemon tests with the contract's `deviceScopesOn`: both read
  the schema's keys, so a new switch is off everywhere it is not named and no test needs an edit for it. The daemon's
  setup grant (`SETUP_HOST_SCOPES`) is the one place spelled out on purpose, and its test fails until someone decides
  whether a setup-connected machine gets the new switch.
- (2026-11-24) **Protected places** ([`device/protected-places.ts`](src/device/protected-places.ts)): even inside the
  allowed folders, the file tools (read, list, write, edit, trash, `devices copy` both ways, a command's working folder)
  refuse `~/.ssh`, `~/.gnupg`, `~/.aws`, `~/.azure`, gcloud's config, `~/.kube`, `~/.docker/config.json`, `~/.netrc`,
  `~/.git-credentials`, `~/.pgpass`, `~/.claude/.credentials.json`, `~/.intentic` (link tokens, the sync key, the
  keyring's vault), the OS keychains, Chrome, Chromium, Edge, Brave and Firefox profiles on all three systems, and
  Windows' `Credentials`, `Vault` and `Protect` folders. Judged after links are resolved (a place that is itself a link
  protects where it leads), and on Windows and macOS without regard to case; a folder taken whole (a copy off, a copy
  merged onto it, the trash) is refused while it holds one. The owner opens a place by naming it, or a folder inside
  it, as a line of "Folders it may touch"; a line that merely holds it, the home folder included, does not. Reads had
  needed no switch and defaulted to the whole home folder, so an agent could read SSH keys and this agent's own link
  tokens. The files the sandbox's provider-key import reads (`.hermes`, `.openclaw`, `.codex/auth.json`,
  `.gemini/.env`, opencode's `auth.json`) are not protected.
- (2026-11-24) **`clipboard` reads a length, never the text**: what the owner copied is as likely to be a password as
  anything typed. Its comment had said so while it returned the whole text. `focus_window` and `ui_elements` take only
  a window id in a spelling a window list hands out (desktop-automation's `isWindowId`): Windows' focus put the id into
  a double-quoted PowerShell string, where `$(…)` runs.
- (2026-11-24) **A loopback daemon is dialled only once it proves itself** ([`daemon-base.ts`](src/daemon-base.ts)). The
  agent prefers `127.0.0.1:<port derived from the sandbox id>` for the link, remoted's uplink and folder sync, and used
  to trust any listener whose `/health` echoed the id: another account or container on that port took the link token
  from the first frame and pushed itself a grant. Now each probe sends a fresh challenge with a key naming the
  credential it is about to send (the link token, or the sync token), and only a daemon that keeps that credential's
  digest answers it, on its loopback port alone (sandbox-contract `protocol/doors/loopback-proof.ts`). No proof, or a
  daemon from before it, and the public address is dialled. Redeeming a pairing always goes to the public address.
- Every connection dials out; the only listeners are on loopback. One of them is short-lived: while a sandbox's
  sign-in is open, [`device/loopback-catch.ts`](src/device/loopback-catch.ts) listens on the
  `http://localhost:<port>/…` address the provider redirects to, the one a CLI running here would have held, and
  streams each landing back (`catchLoopback`, advertised as the `loopback-catch` feature). It checks nothing: the state
  and the PKCE verifier stay in the sandbox, which alone can tell the sign-in from anything else that hits the port. A
  taken port answers `busy`, and the sandbox leaves the paste to the person.
- On Windows the Windows side is the root of the PC (`src/environments/`): it holds one `wsl.exe` session per
  distro with an agent, and `upgrade` brings every environment to the same release. The root also updates itself
  on a timer and pre-downloads sandbox updates with `ic sandbox prepare --auto`, which the update card can also ask
  for at once (`prepare-background`) and follows while it runs (ic's `update-preparing.json`).
- (2026-11-02) The Windows side gives the WSL VM's file cache back to Windows when Windows runs low
  ([`environments/wsl-cache-drop.ts`](src/environments/wsl-cache-drop.ts), the rules in `windows-memory.ts`). WSL keeps
  the cache its builds and pulls leave as memory taken from Windows, and `.wslconfig`'s autoMemoryReclaim returns it
  only once WSL is idle: on 2026-11-02 rog had 1.1 GB available while the VM held 20 GB, half of it cache, and froze
  for 43 s. Each tick reads Windows' available memory (`os.freemem()`, which is ullAvailPhys there); under 1.5 GiB or a
  tenth of the machine, whichever is more, and at most once every five minutes, it runs `sync; echo 3 >
  /proc/sys/vm/drop_caches` and compacts memory as root in one running distro (the user's own first, else
  docker-desktop: every distro shares the one kernel). Under a fifth of the machine it drops at most every 30 minutes.
  WSL is never booted for this: with nothing in `wsl.exe --list --running` there is no cache to give.
  The agent's log gets one line per drop with what Windows had before and five seconds after. (2026-11-24) A drop that
  gave Windows back less than 0.5 GiB doubles the wait before the next one under the tenth-of-the-machine line, up to an
  hour; one that gave back more, or Windows climbing over a fifth of the machine, brings the five minutes back, and under
  1.5 GiB they hold regardless. rog's Windows never left that line while its VM kept the 22 GB `.wslconfig` gives it: 287
  drops in 39 hours, five minutes apart, a median 0.2 GiB back each, and each one cost every sandbox up to 8.5 GB of
  cache read back from disk. (2026-11-26) Each sandbox on such a PC first reclaims from its own cgroup when its host
  reading is under the same line (the sandbox's `hosts/reclaim/host-reclaim.ts`), so above 1.5 GiB the drop waits a
  minute into each low spell (`RECLAIM_GRACE_MS`) before it runs; under 1.5 GiB it runs at once as before. Measured on
  rog that day, a sandbox's own 1 GiB reclaim did not move Windows' available memory beyond its noise: the drop, which
  compacts, is still what gives memory back. The same side answers the
  sandbox's heartbeat (`ping`) with Windows' available and total memory, which the sandbox's heavy-command gate holds
  work back on while this PC is the one running it ([sandbox README](../../_sandbox/sandbox/README.md)); a distro's agent
  and other platforms answer `{ ok: true }` as before.
- (2026-11-26) **Free memory the VM cannot give back.** The VM returns free memory to Windows through free page
  reporting, which reports only free blocks of 2^`page_reporting_order` pages or more; WSL boots its kernel with 5
  (128 KiB), and smaller free blocks stay charged to Windows. On rog, 1.1-1.7 GB of the VM's free memory sat stranded
  on average, 7.5 of the 9.1 GB a drop had just freed, and 93% of what a sandbox's `memory.reclaim` freed (58% still
  under 16 KiB). So while Windows is tight (under a fifth of its memory) the Windows side reads the guest's
  `/proc/buddyinfo`, its order and its kernel command line through a distro already running (`wsl.exe -d <distro>`, as
  its own user; every five minutes, every minute in a low spell until the order is lowered), and the heartbeat carries
  it beside Windows' figures with vmmemWSL's working set from the watch below (`HostMemory.vm`, `guestFree`; dropped
  after ten minutes without a reading). When Windows is under its low line with more than 1 GiB stranded, or a drop is
  due and that much is stranded, it lowers the order to 2 and compacts once as root instead of dropping, and the drop
  then waits its cooldown from there (under 1.5 GiB the drop runs as well). The order it found goes back once Windows
  has had more than a fifth of its memory for ten minutes, and when the agent stops; one log line each, with stranded
  memory and Windows' available before and after ([`environments/wsl-page-reporting.ts`](src/environments/wsl-page-reporting.ts)
  decides, [`environments/wsl-guest.ts`](src/environments/wsl-guest.ts) acts). An order that no longer reads 2 was
  someone else's or a restarted VM's and is left alone; one at 2 the agent holds no record of (it was killed holding
  it) is adopted and put back to the kernel's boot value. A root that cannot write it leaves the drops as before for
  half an hour. Measured on rog: lowering with 2.7 GB stranded took vmmemWSL's private bytes down 1.6 GB and raised
  Windows' available by 0.8 GB within 16 s (0.9 GB after the compaction), and the stranded mean over minutes fell from
  1.1-1.7 GB to 0.3 GB. That is for a VM whose memory the host backs with large pages (WSL boots it at 9), where 16 KiB
  blocks would split them. A VM WSL boots at 5 or lower is backed by 4 KiB pages (`WslCoreVm.cpp` in microsoft/WSL), so
  there it is lowered as soon as Windows is under a fifth of its memory with more than 1 GiB stranded, and held until
  the agent stops. Measured on rog (booted at 5): memory re-touched after page reporting took it cost 1390 ns a page
  against 1137, and rog's VM allocates 25-54 thousand pages a second, so the lower order costs it at most 0.08% of its
  16 vCPUs.
- (2026-11-26) **A WSL VM too big for its PC.** Dropping cache could not help rog: its `.wslconfig` gives the VM 22 GB
  of 31.4 GiB and the VM keeps it. So the same side reads Windows' available memory and vmmemWSL's working set and
  private bytes every five minutes (`Get-Process`, a PowerShell's 0.35 s of CPU; `tasklist` for the working set alone
  where PowerShell fails) and keeps four hours of readings in memory ([`environments/wsl-memory-watch.ts`](src/environments/wsl-memory-watch.ts)).
  The private bytes are what Windows charges the VM, in RAM or pushed out of it: rog's VM held 21.7 GiB against an
  18.2 GiB working set (2026-11-26), and the heartbeat's `vm` carries both.
  When Windows was under its low line in at least 60% of three or more hours of them, while the VM's median private
  bytes (its working set where they were not read) were a third of the RAM or more and above the size that fits, it
  proposes `memory=` as the RAM less Windows' own
  use outside the VM (its 90th percentile), the low line and 0.5 GiB, rounded down to a whole GB, never under 8 GB
  (the heaviest command the heavy-command queue prices plus the agent running it), and only when that is at least
  2 GB under what the VM may take now ([`environments/wsl-memory-fit.ts`](src/environments/wsl-memory-fit.ts)). On
  rog's readings: 15 GB, with both 18 GiB sandbox caps named as past it. The device facts carry it
  (`DeviceFacts.wslMemory`); the sandbox asks the owner on a card, and their yes runs the `wsl-memory` op,
  `intentic-machine wsl-memory apply --gb <N> --why <…>`: the file is copied to `.wslconfig.bak.<date>` (`.2`, `.3`
  on a day that has one), then only the `memory=` line of `[wsl2]` is rewritten (or added) with a dated line above it
  in the owner's own style, every other line, its line endings and its encoding as found
  ([`environments/wslconfig-memory.ts`](src/environments/wslconfig-memory.ts)). Nothing restarts WSL: that restarts
  every sandbox on the PC, and is the owner's to do. Readings are not kept across a restart of the agent, so after an
  update it decides nothing for three hours.
- (2026-11-03) The same heartbeat answer carries the GPU resets and crashes Windows logged in the last day
  (`crashes`, [`environments/windows-crash-events.ts`](src/environments/windows-crash-events.ts)). On 2026-11-02 a
  sandbox's browser rendered on rog's display GPU through WSL, the driver lost the device (LiveKernelEvent 0x141) and
  the PC powered off, and the sandbox could only say it had been killed without warning. One PowerShell, at most every
  five minutes (once a minute until 2026-11-24) and never two at once, reads the event log, filtered by the event log
  service itself (`-FilterXPath`) and from the last record each log answered with, the whole day again every six hours: System's Display 4101 (a GPU timeout the driver recovered from),
  Kernel-Power 41 (rebooted without a clean shutdown) and WER-SystemErrorReporting 1001 (a bugcheck; 0x116, 0x117 and
  0x141 are the display driver's), and Application's Windows Error Reporting 1001 for a LiveKernelEvent whose P1 is
  141, 117 or 116. P1 193 is left out: rog writes a benign 193 live dump every few days. Each is a `gpu-reset` or a
  `host-crash` with its time, code and Windows' first line; the sandbox names them where it explains a restart and
  pauses GPU work after a reset. A failing read keeps the last answer and is logged once. A WER report is one event
  by its report id and dated by its dump's name (`WATCHDOG-20261102-2030.dmp`), not by the log entry: Windows logs a
  queued report again every few minutes until it uploads, and on rog on 2026-11-03 the 0x141 and three 0x117s from
  July to September were all logged anew at 12:34, which read by record would have been four fresh GPU resets.
- The install shims only put a first binary down and run `setup`; `install.ts` decides the rest. `status --json`
  is what the desktop app's tray reads.

### Mirrored ports

Every workspace port a paired sandbox listens on is forwarded to the same port on this device's localhost
([`sync/mirror.ts`](src/sync/mirror.ts)). The watcher reads each sandbox's ports every five seconds. A port it does not
put on localhost is still reported, with its reason:

- `busy`: something on this machine holds the number. That is a process bound to it now, a container on this
  machine's Docker that publishes it, or a holder seen too recently (below).
- `held-by-sandbox`: another sandbox paired here already mirrors it.
- `ignored`: this device was told to leave the number alone, by `intentic-machine sync mirror ignore --sandbox <id>
  --port <n>` (without `--sandbox`, for every pairing). `unignore` hands it back, and it is mirrored once it is free.

(2026-11-24) **The local-daemon band is never mirrored**: a port from 28000 to 31999 is where this agent dials a
sandbox's daemon over loopback (`isLocalDaemonPort` in sandbox-run), so a sandbox listening on one is neither mirrored
nor reported, even when asked for with `include`.

(2026-11-03) **An agent's own server stays in the sandbox.** A port the sandbox's list names an agent's (`owner`: its
shell, or a background job it ran) is not mirrored and not reported, unless the agent left the job running for the
owner (`job`) or the owner asked for it on this device with `sync mirror include --port <n>` (`exclude` restores the
default). In the owner's shinobi workspace an agent's scratch server sat on 7878, the port his own game client dials,
and the mirror put it on his localhost.

Two rules cover what a bind probe cannot see, a holder that is down for a moment:

- **A port any container on this machine's Docker publishes is never mirrored**: a running container's, and a stopped
  one's whose restart policy (`always` or `unless-stopped`) brings it back by itself. A forward already on such a port
  is taken down. Docker is asked (`docker ps`, then `docker inspect`) at most every 30 seconds; when it cannot be asked,
  the next rule holds alone. A container's name appears in the agent's log, never in a report.
- **A port seen busy stays skipped until it has been free for 15 minutes**, which covers a Docker restart. Its `busy`
  row in `sync.json` is the memory, so an agent restarted meanwhile still holds the port off, and starts the 15 minutes
  over. A port held by another paired sandbox's forward is filed `held-by-sandbox` instead, and waits for nothing.

(2026-10-02) Both rules replaced trusting one instant's bind probe on 127.0.0.1, which handed the host's own Postgres
port to a sandbox during a Docker Desktop restart. The agent came back first and found 5440 free before Docker had
published it again; Docker's own publish then failed for good, and the host's API read the sandbox's empty database.

### Copy-first projects

A project's folder flows **one way**, this device to the sandbox, so nothing an agent does in `/work/<name>` (an
`rm -rf` included) reaches the owner's files. What an agent changed comes back only when the owner asks, through
`sync bring-back`, which keeps a restore point first. Two-way stays one switch away.

- **Direction** is the pairing's `direction` in `sync.json`: `"to-sandbox"` (Mutagen's `one-way-safe`, this device as
  alpha) or `"both"` (`two-way-safe`, as every workspace pairing). Absent, as on every project paired before it existed,
  means `"to-sandbox"`, and so does a value this build has no word for; it means nothing on a workspace pairing
  ([`sync/config.ts`](src/sync/config.ts) `projectDirection`). An older agent keeps the field through every write but a
  `setup` (which resets it, with the pairing's other switches), and keeps the copy-first session it finds, since it never
  compared sync modes. `sync direction` rewrites the field; the watcher sees the new mode on its next tick and recreates
  the session (`sessionMatchesSpec` compares the live session's `mode`).
- **Replacements** into copy-first happen at once, conflicts or not, with no flush and no residue sweep: a last flush
  of a two-way session would carry the sandbox's latest changes into the folder, and the new session never writes here.
  Out of copy-first too: a one-way session's conflicts are the agent's kept edits, which differ whoever holds them. This
  is how every existing project becomes copy-first on its first start of this build.

**What one-way-safe does**, measured with Mutagen 0.18.1 over ssh against an sshd whose `/work` was a scratch folder,
driving this agent's own session code and CLI (alpha is this device, beta the sandbox):

| The sandbox (an agent)… | Mutagen one-way-safe |
|---|---|
| edits a file this folder has | keeps the sandbox's version and reports it as a conflict; this folder is untouched |
| creates a file | keeps it in the sandbox, no conflict; nothing reaches this folder |
| deletes a file or a folder | puts it back from this folder on the next cycle |
| runs `rm -rf /work/<name>/*`, or removes `/work/<name>` | refills the sandbox's copy from this folder; this folder is untouched |

| This device… | Mutagen one-way-safe |
|---|---|
| edits, creates or deletes a file | carries it to the sandbox, except over a file the sandbox changed, which is kept |
| deletes a file the sandbox changed | the sandbox keeps its version, and the conflict clears |

Through Docker the transport changes and these rules do not. Re-measured on Docker Desktop, from Windows and from WSL:
an agent's edit and an agent's new file stayed in the sandbox, and the owner's later edit of the same file was
reported as a conflict, with the agent's copy kept.

A fresh session over two copies that already differ (what any replacement starts from) deletes nothing on either side.
One-way-safe copies what only this folder has into the sandbox and keeps every sandbox file that differs, as a conflict.
Two-way-safe also copies what only the sandbox has into this folder, and reports what differs on both as a conflict.
`mutagen sync list --template '{{json .}}'` prints the mode as a top-level `mode`, absent on a session created without
`--sync-mode`, which Mutagen runs two-way-safe.

**The commands**, all under `intentic-machine sync`, name the project by `--dir <its folder>` (links resolved, case
folded where the platform folds it). With `--json` each prints exactly one JSON object on stdout, and on failure
`{ "ok": false, "error": "<sentence>" }` with exit code 1. The desktop app parses these, so fields are only ever added.

| Command | Success output |
|---|---|
| `sync changes` | `{ "ok": true, "pairing": "<pairing key>", "direction": "to-sandbox"\|"both", "changes": [{ "path", "kind": "added"\|"modified"\|"deleted", "size"?, "conflict"?: true }], "truncated"?: true }` |
| `sync bring-back [--path <p>]... [--paths-file <file>]` | `{ "ok": true, "point": "<id>", "applied": [{ "path", "kind" }], "skipped": [{ "path", "reason" }] }` |
| `sync restore-points` | `{ "ok": true, "points": [{ "id", "createdAt", "entries": n }] }` |
| `sync restore --point <id>` | `{ "ok": true, "restored": n, "skipped": [{ "path", "reason" }] }` |
| `sync direction <to-sandbox\|both>` | `{ "ok": true, "direction": "…" }` |

- **`sync changes`** lists what the sandbox did, relative paths with `/`, sorted, the first 5,000 (`truncated` when
  there were more): `added` exists only in the sandbox's copy, `modified` on both with different content (`size` is the
  sandbox copy's), `deleted` was removed there. The sandbox is listed by ONE command over the pairing's ssh alias, a
  node program that walks `/work/<name>` and prints path, size and sha256 NUL-separated, so any name survives. This
  device is walked the same way, reading a file only where its size matches the sandbox's, through a hash cache keyed
  by path, size and times in `~/.intentic/machine/hashes/<pairing key>.json`. Both walks prune by the pairing's ignore list
  read as Mutagen reads it: a name, `*` within it, at any depth (or at the root with a leading `/`), taking a matched
  folder's contents along; any other spelling is refused rather than approximated. Mutagen's `.mutagen-temporary-*`
  scratch files are left out too, and so are links and anything else that is not a regular file, on either side.
- **Whose change it is, and never over a newer edit.** The same cache file records each path's content when both
  copies were last seen equal. A difference the sandbox did not move away from (an edit made here, still on its way) is
  not listed at all. A file only this device holds is offered as `deleted` only when that record shows the sandbox had
  exactly this copy. A `modified` file is written over here only when this device's copy is still what the two last
  agreed on, which only a session that was running and whose flush just finished a whole cycle can show. Mutagen's own
  record says so for the files it reports in conflict (ten at most, each with SHA-1 digests of what the two last agreed
  on and of this device's copy, the latter checked against the file here now); the listing record says so for the rest.
  Anything else is listed with `conflict: true` and skipped by bring-back with its reason, even when named by `--path`:
  both copies moved (a record gone stale while the sync was paused, say, with the owner's own older version in the
  sandbox), no record of the two ever agreeing on it, or a session that was paused, absent, or whose flush did not
  finish. Since one-way-safe puts an agent's deletions back, `deleted` shows up mainly while the session is paused, and
  a rename in the sandbox comes back as an addition (the old name is put back there). The record is written only by
  whoever holds the folder's lock, so a listing beside a running bring-back never undoes what that one recorded.
- **`sync bring-back`** runs with the session paused (after a flush) if it was running, and leaves one somebody paused
  as it is. It lists both sides and fetches the `added` and `modified` files in ONE ssh stream into a private staging
  folder, each checked against the listing's sha256 (a file that changed since is skipped with the reason). Then it
  writes the restore point, and only then touches the folder: each file renamed into place from a copy beside it, only
  where the folder still holds what the point kept of it. `deleted` files are removed with the folders they leave
  empty. `--path` takes a file or a folder, repeatable; `--paths-file` names a UTF-8 file holding a JSON array of such
  paths (a Windows command line holds 32,767 characters, fewer than a long selection), taken together with any
  `--path`. An unreadable file, one that is not such an array, or an empty one (which would otherwise mean every change)
  is refused before anything is listed. A new file gets the sandbox copy's executable bit. Nothing is written through a
  link: every folder on the way is checked.
- **Why the session pushes nothing stale back.** Paused, it runs no cycle between the listing, the fetch and the writes,
  and on resume it rescans both sides. What was written here is byte for byte the sandbox's, so both sides moved from
  their last agreement to the same content: Mutagen records that and transfers nothing. A sandbox file that changed
  again meanwhile is a sandbox modification one-way-safe keeps, as a conflict. The e2e run checked all of it: no
  conflicts after resume, the sandbox still holding the agent's content, and a later edit here carried over as usual.
- **Restore points** live in `~/.intentic/machine/restore/<pairing key>/<id>/`, the id being the creation time in ISO 8601
  basic format (`20260928T213000.123Z`, a folder name on every system). Each holds `manifest.json`, which is
  `{ id, createdAt, dir, entries: [{ path, kind, backedUp, applied, backup?, mode? }], landing? }` (`applied` is the
  sha256 bring-back left, null for a deletion; `landing` names the land a delivery wrote), and `files/<path>`, a copy of
  every file bring-back overwrote or deleted. A delivery keeps its points here in the same shape. Only
  what was actually written stays in the manifest. All of it is on the disk before the first write here: each copy is
  flushed as it is made, the manifest by a durable write, then every folder of the point up to `restore/<pairing>`, so a
  crash right after a bring-back never finds the folder rewritten and the copies empty. Files put in the folder are
  flushed before the rename that places them.
- **Retention**, after each bring-back or delivery and under its lock: a pairing keeps its newest 20 points that hold files, plus
  every such point younger than 30 days. A point that holds nothing (a bring-back that wrote nothing, or one cut off
  before its manifest) never counts toward the 20, is never listed, and goes at the next bring-back. Until then it is
  the `point` that bring-back answered with, so that answer always names a real point, as the desktop app expects.
- **`sync restore --point <id>`** puts each backed-up file back and removes each file bring-back added, where the
  folder still holds exactly what bring-back left (by sha256). Anything else is skipped and reported, one already put
  back included. Copy-first then carries the restored files to the sandbox, as it does any edit here, so the agent's
  versions they replace are gone from there too.
- One bring-back, restore or delivery runs per folder at a time (`restore/<pairing key>/.operation.pid`, a pid of this
  boot, checked alive). Its pause is a hold like any other (`transferSince`, below): recorded on the pairing before
  the session is paused and lifted as the operation lets go, so the watcher's pass keeps the session paused while it
  writes. (2026-10-21: recorded nowhere, it read as a pause nothing explained, and the next pass resumed the session in
  the middle of the write.) A pause an operation made and never lifted (the process killed in between) is recorded in
  `restore/<pairing key>/.paused`, and the next command about that folder resumes the session; the watcher lets go of
  its hold by itself once the folder's lock names no live process.

### One sandbox per computer, retired

(2026-10-21) Each computer used to have one always-available sandbox that every folder attached to as `/work/<name>`:
`sync setup --projects-host` enrolled it with no folder of its own, and `sync attach` / `sync detach` filed each
folder under a key of its own (`<sandboxId>~<name>`), polled and reported once per sandbox and announced to the daemon
before its first copy. The owner retired it: a central sandbox for everything was the wrong shape, and each folder now
gets a sandbox of its own, made for it (`sync setup --project`, [Copy-first projects](#copy-first-projects)), which
takes landed work by itself. So there is one pairing per sandbox again, filed under its sandbox id, and `sync.json` is
refused whole for two pairings of one sandbox, as before.

A `sync.json` an older agent wrote is never refused for what that design left in it. Reading leaves out its folderless
pairing (`projectsHost: true`) and every attached folder (`key`), so nothing syncs them; the watcher's start writes
the file without them and says each in one line (`retireLegacyPairings` in [`sync/config.ts`](src/sync/config.ts)),
and the orphan sweep ends their Mutagen sessions and forwards. Nothing is deleted on either side: each folder keeps its
files, and that sandbox keeps its copies and its agents' history, carrying on as an ordinary sandbox. The sync scripts
refuse `SYNC_PROJECTS_HOST` from a desktop app older than this, rather than reading it as a folder for that
sandbox's whole `/work`.

### Delivering landed work

([`sync/project/project-delivery.ts`](src/sync/project/project-delivery.ts)) When a conversation's work lands in a
project sandbox's `/work/<name>`, the daemon calls `deliverProject` on the device link (`ProjectDeliverySchema` in the contract),
and this agent writes the change into the folder. It is a procedure of the link, not an MCP tool, so no agent can call
it, and it sits behind no switch of the grant: the folder's own `deliver: "auto"` is the permission. It is logged and
appended to the audit file like every call.

- **Which folder**: a project pairing whose `remoteDir` is the delivery's, of the sandbox on the other end of the link
  (by URL host), with `deliver: "auto"`. None is `NOT_FOUND`, one without delivery `FORBIDDEN`, each with a sentence.
  A delivery past `PROJECT_DELIVERY_MAX_BYTES` decoded (base and next together), not base64, a kind that does not carry
  what it says, or a path twice is refused whole as `BAD_REQUEST`.
- **How**: under the folder's lock, with its session flushed and held still, as a bring-back is. Each file, against
  what the folder holds now:
  - the folder already holds `next` (or nothing, for a deletion): `already`;
  - it holds `base` (nothing, for an addition): written as landed, or removed, `applied`;
  - the owner changed it too, and `base`, `next` and the folder's copy are all text (no NUL in the first 8000 bytes):
    merged by `git merge-file`, and `merged` with the content when that is clean. A clash is `edited`, and so is
    anything not text, a file the owner deleted, a deletion of a file the owner changed, and a file the owner made
    where the land adds one. No `git` on PATH is `missing-git`;
  - a link or a non-file on the way is `link`; a non-portable path, or one into any `.git` folder, is `outside`. On
    Windows a name Windows cannot hold (`<>:"|?*`, a trailing dot or space, a device name such as `NUL` or `COM1.txt`)
    is not portable either, and is refused before anything is made for it (2026-10-06: `notes:extra` used to leave an
    empty `.notes` behind and read as `edited`);
  - (2026-10-06) a case-only rename (`Readme.md` deleted, `README.md` added) on a disk that holds both spellings as one
    file (the two lstat to one file) is not a deletion: the addition is planned as a change of the old spelling's
    content, and the file takes the new spelling once it holds what landed. The old spelling answers as its new one
    did, `already` or the same conflict.
- **The restore point** is taken before the first write, with the bring-back's own primitives and shape, and cut to what
  was written, so `sync restore --point <id>` undoes a delivery unchanged. None when nothing is written. A file that
  moved between the plan and its write is the owner's, and is reported `edited` instead. A new file gets the landed
  executable bit; an existing one keeps its own mode.
- The answer is `{ point?, folder, applied, merged: [{ path, content }], already, conflicts: [{ path, reason }] }`. The
  sandbox already holds what landed, so a file written as landed has moved to the same bytes on both sides, which
  Mutagen records as agreement. A merged one differs until the daemon writes `content` there too.

(2026-10-05) The merge runs `git merge-file` in place on copies in the staging folder and reads the result back as bytes,
rather than with `-p`: stdout comes back decoded as UTF-8, which would rewrite a Latin-1 file's bytes.

### Sandboxes that are gone

(2026-10-05) A pairing used to be dropped only on three rejected polls in a row, an uninstall or a setup again. A sandbox
deleted elsewhere answered 502 forever, which is also what a restarting one answers, so its pairing, its paused sessions
and its forwards stayed for good: one PC held 13 pairings, 10 for gone sandboxes, logged a failed reconcile for each every
ten minutes and posted 5,760 unlogged reports a day to each.

Two witnesses can say a sandbox is gone ([`sync/gone.ts`](src/sync/gone.ts)); absence alone never does:

- **The edge.** Every answer from the sandbox's address that is not OK (the ports poll, a report, the announcement of a
  folder's first copy) has its `x-intentic-edge` header read. `unknown-sandbox`, the contract's final verdict
  (`edgeVerdictIsFinal`), means the platform has no such sandbox.
- **This machine's ic**, only for a sandbox kept here: one its pairing reaches through Docker, or one ic has listed here
  before (the slug is recorded as `icSlug` the first time `ic sandbox list --json` names it; a sandbox whose daemon
  answered on loopback is asked about). It is gone when ic answered its listing and its trash (`ic sandbox list`'s
  "removed, still recoverable" lines) and neither holds it, while the sandbox's own poll does not answer either. Asked
  every ten minutes, and only on a machine that keeps one of its pairings' sandboxes. An ic that does not answer (Docker
  Desktop not started yet) concludes nothing. (2026-10-06) A sandbox that still answers at its address lives on another
  computer now, whatever ic here says: marked gone on ic's word alone, its answer unmarked it at the hourly recheck and
  ic marked it again minutes later, for good.

What follows is the same for both ([`sync/gone-watch.ts`](src/sync/gone-watch.ts)):

- **Marked.** Every pairing of the sandbox gets `goneSince` (first heard), `goneCheckedAt` and `goneBy` (`edge` or
  `local`) in `sync.json`, which is what holds its file sync still. Its ports come off localhost, its tunnel listener
  closes, no report is posted to it, nothing is created for it, and its folders do nothing more. One line says so, with
  the day it will be retired.
- **Asked again** at most hourly (one ports poll), whatever the outcome. An answer clears all three fields, which lets
  its sync go, and the next pass puts the ports back. A sandbox ic listed again (restored from its trash) is cleared at once
  when ic was the witness; the edge's word is withdrawn only by the sandbox answering.
- **Retired** once seven days (the trash window) have passed since it was first said to be gone, on a verdict asked
  within the last hour, so an agent that was off for a week asks once first. Retiring ([`sync/retire.ts`](src/sync/retire.ts))
  removes the pairings from `sync.json` first, then terminates their Mutagen sessions and forwards, rewrites the ssh
  config fragment without the sandbox's block, strips its alias from this agent's `known_hosts` under every port it
  was bound to, deletes each pairing's `hashes/<key>.json`, and removes the git bridge's `sandbox` remote,
  `refs/remotes/sandbox/*` and `refs/intentic/bridged/*` from each repo whose remote pointed at the sandbox. The local
  folder and every restore point under `restore/<key>/` stay, and the one log line says so.

**`intentic-machine sync forget <slug|sandboxId> [--json] [--here]`** retires a sandbox's pairings now, with the same
retirement. The name is matched exactly: the sandbox id (as written or sanitized), either slug its URL carries, the
slug ic listed it under, or its container's name. Naming nothing paired is not a failure (`Nothing paired in this
environment is called <name>.`), since the caller is a removal that already happened. On a Windows PC's Windows side it
also runs `sync forget <name> --here --json` in each supervised WSL distro, through `wsl.exe` as the distros' agents
are run. `ic sandbox remove` calls it, best effort. With `--json` it prints one object:
`{ "ok": true, "retired": [{ "sandboxId", "pairings": [<key>], "folders": [<dir>] }], "environments"?: [{ "environment": "wsl:<distro>", "ok", "retired"?, "error"? }] }`,
or `{ "ok": false, "error" }` with exit code 1.

**The device link** ([`device/connection.ts`](src/device/connection.ts)) has its own form of the same rule. A WebSocket
cannot read the edge's 502, so after six failed dials in a row each further attempt first asks the sandbox's address
with a plain `GET /health`. On `unknown-sandbox` the link stops dialling and is marked with `goneSince` on its own entry
in `device.json` (matched by address and token, so connecting the sandbox again replaces the mark with the link). It is
asked again every hour and dials at once when the sandbox answers; seven days on it is forgotten, as a revoked (1008)
link is.

(2026-11-17) A link that has failed twenty dials in a row rests **a minute** between tries (`DEVICE_LONG_OUTAGE_MS`),
plus the ladder's own draw of up to 30 s, not peer-dial's default quarter of an hour. A sandbox that no longer exists
is stopped by the probe above, so what is left on the ladder is one that is down for now, and its machines are wanted
the moment it is back: with the quarter hour, sandbox `a29b15760ba3` came back at 19:25 and had rog at once while omen
and z440 waited for their next try, each on its own clock, and its cards read "the device is offline" meanwhile.

(2026-12-04) **A link to a sandbox asleep on this computer waits for it to wake** instead of dialling it. The edge
answers a sleeping sandbox with the same `no-tunnel` 502 as one that is down, so on an Ubuntu laptop whose only sandbox
the keeper had put to sleep at 06:02 the link was still dialling every minute and a half at 10:25, 193 attempts on, and
the tray read "0 of 1 sandbox connected". The keeper's sleepers (below, [Sleep and wake](#sleep-and-wake)) are now this
process's one set (`sleepersHere` in [`sleep.ts`](src/device/sandbox-rounds/sleep.ts)), which the links read: a link
whose sandbox is in it logs `its sandbox is asleep on this computer, so this link stops dialling it…` once and dials
nothing, asks no edge probe, and waits for the keeper to say the set changed (2026-12-07; it looked every 5 s before), with
no timer of its own but the backstop below. A sleep the keeper made is in the
set at once; one made another way (`intentic-machine sandbox sleep`, ic itself, a sandbox's `manage_sandbox`) when its
next listing reads it, within five minutes, and until then the link is on the ladder as before. It dials at once when the keeper
says the sandbox is starting (its wake round or its listing, peer-dial's `retryNow`) or stops listing it asleep, and
logs `its sandbox is awake again, so this link dials it now.` A dial every 15 minutes is the backstop for a wake the
keeper missed (switched off, or another sleeper hiding the count's fall), and its failure writes nothing. The link's
stamp carries `asleepSince`. `status` counts such a link apart, not against the connected ones: `1 sandbox asleep`,
`1 sandbox connected, 1 asleep`, `0 of 1 sandbox connected, 1 asleep`. Its row says `its sandbox is asleep on this
computer; connects as <id> when somebody opens it`, and the summary drops that sandbox's folders from "syncing" and
"file sync held" (an owner's pause is still said). File sync asks such a sandbox nothing either: see
[`sync/asleep.ts`](src/sync/asleep.ts). Only this side's own sandboxes are known asleep (ic's records); a link to one
asleep on another computer, or hosted, stays on the ladder above and reads as not connected, since nothing this agent
can ask tells its sleep apart from an outage.

### What folder sync owns

(2026-10-05) Several things folder sync makes are shared with somebody else: a Mutagen daemon with the owner's own
Mutagen, a sandbox's enrollments and the PC's loopback ports with the other environments of the same PC. Each now says
whose it is.

- **Mutagen sessions carry their owner.** Created with `--label intentic-owner=<machineId>-<environment>` (environment is
  `windows`, `macos`, `linux` or the WSL distro's name, [`sync/environment.ts`](src/sync/environment.ts)),
  `intentic-sandbox=<sanitized id>` and `intentic-kind=sync|state|forward`. Listings print each session as
  `<name>@<owner>@<identifier>`. A sweep acts on a session labelled with this owner, or on an unlabelled one under the
  `intentic-` prefix (every session made before labels); one labelled with another owner is never touched, and
  terminations go by identifier so a session of another owner under the same name never goes along. Mutagen cannot add
  a label to an existing session, so an unlabelled one is recreated only when that is safe (the sandbox answers, and a
  two-way session has settled, as for any replacement) and at most one per pass (`RelabelBudget`): a recreate over two
  copies that agree rescans and copies nothing. Forwards get labels when they are next created.
- **Mutagen's state is this agent's own** (2026-10-18, [`sync/mutagen-env.ts`](src/sync/mutagen-env.ts)). Every Mutagen
  this agent runs has `MUTAGEN_DATA_DIRECTORY=~/.intentic/machine/mutagen`, so its daemon, sessions and forwards no
  longer sit in the user's shared `~/.mutagen`, beside their own Mutagen's, where deleting `~/.intentic` left them
  registered and the next `mutagen` anything resumed them. Every call also has `MUTAGEN_DISABLE_AUTOSTART=1`: only
  `daemon start` starts the daemon (setup, the watcher's start, and the watcher finding it down, at most once a
  minute), so `status`, reports and listings never bring one back, and read a stopped daemon as not answering. The
  daemon has no sign-in entry of its own any more: the resident agent, started at sign-in, starts it. Once per
  environment the watcher (and `sync uninstall`) moves off the old directory
  ([`sync/mutagen-move.ts`](src/sync/mutagen-move.ts)): each of this agent's sync sessions there is carried, not made
  again. It is paused, its state files (`sessions/<id>` and `archives/<id>`, the last state both sides agreed on) are
  copied into the new directory, it is terminated in the old one, and this agent's daemon, started again, loads it. A
  session that was paused there is the owner's pause (`ownerPausedAt`), and the watcher's next pass resumes the rest.
  _(2026-10-20)_ Which sessions were paused is written down at the move's first look (`mutagen-move-paused.json`, gone
  once the move is recorded done) and declared before the move pauses anything; a later try reads that record, not a
  listing in which the move's own pauses look like the owner's. Declared after the terminate instead, a move cut short
  in between left nothing saying whose the pauses were, and its retry declared every session the owner's, so folders
  nobody paused stayed paused. Made again from nothing, a two-way session would bring back what one side deleted while it
  could not sync and read a one-sided edit as a conflict; nothing could be flushed first, since the move runs before the
  transport is up. Forwards are terminated and made again. A session that cannot be carried is terminated and made again
  by the watcher, paused if it was, since its pause was declared the same way. The old daemon is stopped only
  when nothing else is left in it or the move started it; one of another Mutagen version is stopped and started with
  this agent's copy for the move, then started again with the owner's own Mutagen where one is on PATH. Mutagen's own
  sign-in registration is removed only where it starts this agent's copy.
- **The orphan sweep is standing**: every minute, not only at the watcher's start, a setup and a revocation.
- **Mutagen is this agent's pinned copy** (0.18.1, downloaded into its own bin), with a Mutagen on PATH used only while
  that download cannot be had. A daemon of another version refuses every client ("client/daemon version mismatch"),
  and each failed listing used to read as "no sessions". Now a listing that fails is a failure everywhere (the report
  leaves session statuses out, nothing is created or swept on it, the pass skips that step), and a version mismatch
  restarts the daemon with this agent's copy, at most once every half hour. Sessions are kept on disk and come back.
- **Every child call is bounded**: listings and terminations 60 s, a create 5 minutes, a flush 60 s, ssh's config and
  key calls 30 s, and any child started without a bound of its own 10 minutes (`CHILD_TIMEOUT_MS`, sync/exec.ts). On
  top of that the watcher marks its progress at every step; one that has made none for 20 minutes is abandoned, says so
  in one line ("no progress for 20 minutes (it was at: ...); restarting it"), releases its tunnels and is replaced by a
  fresh loop. Its heartbeat going stale is what `status` reports meanwhile.
- **Stalled means the agent's own restart is overdue** (2026-10-21, [`sync/heartbeat.ts`](src/sync/heartbeat.ts)). The
  heartbeat (`mirror.tick`, the report's `lastTickAt`) is stamped as the loop moves, at most every 5 s, rather than at
  the end of a whole pass, and read as stalled only past the 20-minute restart plus two minutes (the contract's
  `WATCHER_STALL_MS` and `agentStalled`, which this loop's stall check shares). A loop that ends because its last
  pairing went removes its stamp, and the report leaves the stamp out while nothing is paired, so `status` says
  "nothing paired to sync". Before, a stamp left behind by a loop that had ended on purpose read as "sync stalled" on
  `status` and "Agent stalled" on the Devices page for as long as the agent ran, and a healthy pass against one slow
  sandbox read the same after one minute.
- **A git fetch that cannot finish is not run again every pass** (2026-10-18, [`sync/bridge/git-bridge.ts`](src/sync/bridge/git-bridge.ts)).
  The bridge's fetch shared the two-minute bound of every other command and ran again on the next pass when cut off;
  a repository whose history did not fit in two minutes over the owner's connection was killed mid-transfer every time,
  and each killed fetch left its half-received `tmp_pack_*` in `.git/objects/pack`, which git never removes by itself.
  A Windows laptop's drive filled with hundreds of GB of them. Now the fetch runs with `--progress` for as long as git
  keeps reporting (stopped after 3 minutes of silence, and at 3 hours in any case, `runWatched` in
  [`sync/exec.ts`](src/sync/exec.ts)), beside the watcher's pass rather than in it, one per sandbox at a time
  (`startBridge` in [`sync/mirror.ts`](src/sync/mirror.ts)). One that ends unfinished has the temporary files it left
  removed (never a finished pack, never a file still growing, which may be the owner's own git), and the repo is held
  (`bridgeHolds` on the pairing) for a wait that starts at 10 minutes and doubles to half a day; a fetch that ran out
  of time starts at half a day. A clone the bridge started, or one already shallow, takes the sandbox's shallow boundary
  (`--update-shallow`). A clone with a full history of its own is never made shallow: it fetches as usual when it holds
  every commit the sandbox's history is cut at (read from the sandbox's `shallow` file, then `cat-file -e` here), and
  is held only when it lacks one, the case where git takes the whole pack and then refuses the ref
  ([`sync/bridge/shallow-sandbox.ts`](src/sync/bridge/shallow-sandbox.ts)). That hold asks again at 10 minutes, up to an hour, since
  asking fetches nothing; a hold an older agent set for longer than its reason now waits is due at once. A fetch that
  exits 0 with a ref refused counts as failed, never as landed. Before 2026-10-21 every full clone behind a shallow
  sandbox was held for a day, then up to a week, including clones that held the cut commit. Leftovers older than an
  hour from an earlier agent are cleared once per process. Holds are in `status` and the report.
- **A quiet repo costs the bridge no SSH login** (2026-11-24, [`sync/bridge/git-bridge.ts`](src/sync/bridge/git-bridge.ts)).
  The bridge asked every repo's branch and tip with `git ls-remote` over a fresh SSH login every five seconds, and
  listed the repos with `ls /history/gits` every minute: two logins a second into a ten-repo sandbox, each one sshd,
  PAM and a `git-upload-pack` there, plus six local gits per repo per pass here. A sandbox since then names every repo's
  branch and tip on the `/ports` answer the watcher polls anyway (`bridgeHeads`, read off its git dirs' files,
  [`bridge-heads.ts`](../../_sandbox/sandbox/src/git/remote/bridge-heads.ts)). Against it the bridge runs no
  ls-remote and no listing, fetches only a repo whose advertised tip differs from the clone's, and keeps what it read of
  a level clone with the stamps of the files those answers come from (`.git/config`, `HEAD`, `packed-refs`, the
  branch's ref and its marker), so a repo nothing moved in costs no process; a pass whose poll failed leaves such a
  sandbox's bridge be. Against a sandbox without the field, the bridge runs as before.
- **A nearly full drive holds folder sync still** (2026-10-18, [`sync/low-disk.ts`](src/sync/low-disk.ts)). Every
  pass measures the drive holding each folder whose session writes there (not a copy-first project, which only sends).
  Under 2% of the drive, clamped to 5–20 GiB, the pairing's sync and git bridge hold still (`lowDisk`); they carry on
  once the floor and 2 GiB more are free. `status` and the device card say why, with the numbers.
- **Keys and enrollments per environment.** A newly made key is commented `<hostname>-<environment>`, so the sandbox
  files a new enrollment under that name. An existing key keeps its comment (a sandbox older than this agent would read
  a changed comment on the same key as a second machine holding sync); the sandbox tells existing ones apart by machine
  and environment instead (`_sandbox/sandbox/src/hosts/enrollment/install-records.ts`).
- **Tunnel ports per environment.** Under WSL's mirrored networking a distro's loopback is the Windows side's, so both
  sides pairing one sandbox derived one port twice. A distro now derives its ports in 20000-23999 from its name and the
  sandbox id; every native environment keeps 24000-27999 exactly as before, so nothing outside WSL moves.
- **One folder, one sync, across the PC.** `setup` reads the other environments' `sync.json` (from the
  Windows side each supervised distro's through `wsl.exe -d <distro> cat`; from a distro the Windows side's beside its
  agent) and compare after one spelling: `C:\code\app` and `/mnt/c/code/app` are `drive:c/code/app`, and
  `\\wsl.localhost\Ubuntu\home\ada\app` and Ubuntu's `/home/ada/app` are `wsl:ubuntu/home/ada/app`. An overlap is refused
  naming the side that syncs it; a side that could not be read is said in a note, and not checked.

### Upgrades that can be undone

- **A swap is never cut short by this agent.** `ic` runs in a process group of its own on POSIX, keeps its pipes, and
  is never killed when the link or request that asked for it goes away. The one run it ever stops is the keeper's
  `sandbox fix` past its deadline (below), which is not a swap. Every restart of the agent (the auto-upgrade
  tick, `upgrade`, `run`, the browser's Update and Restart) waits while `ic sandbox swaps --json` says a cutover is in
  progress, or while this process runs a flow that moves a container
  ([`device/sandbox-rounds/ic-swaps.ts`](src/device/sandbox-rounds/ic-swaps.ts)). One answer serves every reader (the
  mirror pass every 5 s, the probation watch, the keeper, the auto-upgrade), held while ic's channel records stay
  unchanged and 30 s at most; the restart's own gate asks fresh (2026-11-24). The verdict is ic's own, heartbeat
  and all, and the command answers without Docker. An older ic that lacks it is read by a fallback that applies the
  same rule from the shared `swap-verdicts.json` fixture, marked `COMPAT(ic-swaps)`. The keeper skips a sandbox on the
  same answer. The agent no longer reads ic's records itself. The tick
  looks again in five minutes, a command waits and says so. A keeper's fix is not such a flow (see [The keeper](#the-keeper)).
- **The probation watch** ([`device/sandbox-rounds/probation-watch.ts`](src/device/sandbox-rounds/probation-watch.ts)) runs
  `ic sandbox watch <slug> --json` every minute for each sandbox whose record names a `swap_phase`, and
  `ic sandbox watch --json` over every sandbox half a minute after start (a reboot mid-swap) and every ten minutes.
  ic finishes or undoes an interrupted cutover and rolls a failing new version back; the agent logs what it did.
  The per-record watch runs in every environment, since only the environment that swapped holds the record, and so
  does the sweep: ic answers each environment only for the sandboxes it keeps (`HOST_PLATFORM` on the container,
  [`ic`'s side.rs](../../_hosts/ic/src/sandbox/side.rs)).
- **Daily**, in every environment, for the sandboxes it keeps: `ic sandbox backup <slug> --auto --json` for each
  sandbox, only where the owner turned daily backups on (2026-12-15: off by default, `machine.json` `sandboxBackups: true`
  the one way on, so a file from when absence meant on reads as off; each backup takes the owner's disk, one copy per
  sandbox), running or stopped (2026-12-15: running ones only before, so one asleep at the round was never backed up; ic
  skips a stopped one backed up since it stopped), one at a time, twenty to forty minutes after start (a supervised distro half an hour later than the
  root, so the two sides of a PC never read one engine's disks at once) and then every day, then one
  `ic sandbox tidy --json`. Volumes nobody claims are never deleted outright: ic moves each unclaimed set into its
  trash, where a person can restore it for a week.

  (2026-10-05) These ran on the root only, because a WSL distro shares the Windows side's engine. Once ic began leaving
  each side's sandboxes to that side, a sandbox made from WSL had nobody backing it up, preparing its update or tidying
  after it, so each environment now runs them for its own. Both back off from a slug that keeps failing, as auto-prepare does, and each has its switch
  beside the update ones (`intentic-machine updates --backups on`, `--tidy off`).
- (2026-12-15) **Backups onto a drive and back** ([`tools/backup/sandbox-backup.ts`](src/device/tools/backup/sandbox-backup.ts)),
  each op one `ic` run behind "Manage sandboxes" carrying the flow's `backup` object, its `--json` lines passed on for
  the daemon to read (`@intentic/sandbox-contract/schemas/device-backups`): `backup-to` (`ic sandbox backup <slug> --to
  <folder>`), and with slug `*`, `backups-in` (what a folder holds), `backup-kit` (the recovery kit, answered as ic sealed
  it), `backup-kit-open` (its keys written here, never over a different one) and `set-daily-backups` (machine.json
  `sandboxBackups`, the daily round's switch, also reported as the `sandboxBackups` fact); `restore-create` makes a
  sandbox here from its drive backup as itself (`ic sandbox backup-restore … --create`), marked as moving a container;
  `backup-delete` deletes the one backup this device keeps of a sandbox on its own disk (`ic sandbox backup-delete`), its
  key left for any drive backup, sent only to an agent whose ic says `backup-delete`.
  The passphrase and the kit reach ic on stdin only. Sent only to an agent advertising `backup-drive` and
  `restore-create`, which it does exactly when its ic says them.
- **File sync holds still while its sandbox is swapped here** ([`sync/holds.ts`](src/sync/holds.ts) `holdsSync`). A
  pairing's local slug is the first label of its sandbox's public hostname (what ic names a sandbox with one) or the
  id in it (what ic names one from its connect token), so the mapping is exact. Its sync holds still while ic's record
  says a cutover is in flight, and after that until the sandbox answers a poll the watcher made once it saw the cutover
  done; while ic still watches the swap (its probation not yet over), a sandbox silent for a minute holds it again until
  its next answer. (2026-10-30: one failed poll used to be enough, and a probation record ic's watch could not settle
  outlived its day, so on rog every ports read that timed out logged "being swapped" and paused sync with no swap
  anywhere. A port forward that fails to be made no longer counts as the sandbox not answering either: it skips that
  port for the pass.) The swap
  is kept on the pairing (`swapSince`), so the hold outlives ic's record of a swap that leaves none (the dev loop) until
  that answer. (2026-10-26: the hold used to last a quarter hour from the cutover whatever happened, so a dev-loop
  rebuild serving again within a minute left the owner's folder fourteen minutes behind. The old and new containers
  share one volume, so a rollback changes nothing sync could read; the cutover and the first answer are what matter.)
  Only this environment's records count: a distro syncing a sandbox the Windows side swaps is not held.
- **File sync runs or holds still by one rule** (2026-10-20, [`sync/holds.ts`](src/sync/holds.ts)). Eight facts on a
  pairing hold its sync still: the owner's `sync pause` (`ownerPausedAt`), the sandbox said to be gone (`goneSince`),
  its container away or in ic's trash (`containerAway`), a swap (`swapSince`), an hour without an answer
  (`unreachableSince`), a nearly full drive (`lowDisk`), and a bring-back, restore or delivery writing into the folder
  (`transferSince`, 2026-10-21; that operation also pauses its session itself, at once, before it writes). Each is kept
  by the one rule that observes it, and none of
  them touches Mutagen. After the rules have run, a pass on which a hold moved, and every pass with a report due
  (`holdWhenMoved`), has `holdSessions` read every session in one listing and make Mutagen agree: what runs while anything holds it is paused, and what is paused while nothing does is resumed,
  one session per call and read back (`resumeSessions`), tried again each pass until Mutagen took it. A session is made
  paused while its pairing is held. `sync resume` lifts the owner's pause alone and says what else still holds it; the
  report carries the holds as `heldBy`, so a page offers Resume only for the owner's pause. Before this, each reason
  paused and resumed Mutagen itself behind a marker of its own (`fileSyncAutoPaused`, `fileSyncSwapPaused`,
  `fileSyncPausedFor`, `fileSyncLowDisk`, translated on read into the facts above), set only when it found the session
  running, and a person's pause had no record at all. A marker cleared before the resume took (fair-moth, 2026-10-19),
  one a reattach dropped (swift-cedar, 2026-10-17), or a pause another reason found in place left sync paused with
  nothing to lift it, or lifted one somebody still meant. The first pass of this build takes every paused session no
  fact explains as the owner's, once (`sync-owner-pauses-adopted`).
- (2026-10-15) **Nothing downloaded replaces a binary until the release vouches for it**
  ([`release-verify.ts`](src/release/release-verify.ts)). Before an upgrade runs the new agent (and the Windows launcher
  beside it), before ic is put in place ([`tools/ic-binary.ts`](src/device/tools/ic-binary.ts)), and before setup
  installs the launcher, the agent fetches the release's `SHA256SUMS` and `SHA256SUMS.sig`, checks the signature
  against the release key built into it (the desktop updater's minisign key, held equal to `tauri.conf.json` by a
  test), and then the file's SHA-256 against the sums. The minisign reader is
  [`release-signature.ts`](src/release/release-signature.ts): Ed25519 from `node:crypto`, the prehashed `ED` signatures
  Tauri's signer writes and the legacy `Ed` ones, and the signature over the trusted comment, which must name
  `SHA256SUMS` and this release's version. From `SIGNED_SUMS_FROM` (1.338.0) on, a release without the signature is
  refused; an older one has no signature, and its sums list only the installers, so nothing moves onto an agent or
  ic that old. Anything that does not check out is deleted unrun, the binary in place stays, and the reason is the
  upgrade's failure (or ic's stale note). Rotating the key needs a release that agents with the old key can still
  verify. (2026-12-01) A second, post-quantum signature over the same sums, `SHA256SUMS.slh.sig` (hsig-root/1: Ed25519
  and SLH-DSA-SHA2-256s, [`release-pq-signature.ts`](src/release/release-pq-signature.ts), over `"<version>\n"` then
  the sums), is fetched and checked once a post-quantum release key is built in
  ([`release-pq-key.ts`](src/release/release-pq-key.ts)), and required from `PQ_SIGNED_SUMS_FROM` on. Both are null
  until the owner makes the key (`_tools/scripts/README.md`), and until then nothing more is fetched. The log names a
  download that passed both ("post-quantum signature included").
- **A self-update is kept undoable** ([`agent-trial.ts`](src/agent-trial.ts)). The replaced binary stays as
  `<bin>.previous` until the new agent has run for ten minutes and written its "healthy since" marker. Three starts of a
  release within ten minutes, none ended by a stop, restart or upgrade, put `.previous` back (at that start, or at the
  next upgrade pass) and record the release as `skippedAgent` in `machine.json`: neither the auto-upgrade nor an
  `upgrade` moves this environment onto it again until a newer one is published (`upgrade --force` does). A restart
  that throws during an upgrade puts the old binary back too.
- **A from-source agent holds a machine for a week** ([`upgrade.ts`](src/upgrade.ts) `SOURCE_BUILD_LEASE_MS`). An agent
  built from source reports `0.0.0`, which no release compares with, so the update round left it alone ("Left as it
  is"), and the `ic` beside it stayed where it was too. Since 2026-11-10 the round leaves it alone only while its file
  is younger than seven days, and says when that ends. Past that it puts the newest release back, as
  `upgrade --force` does. Installing a new source build starts a new week. omen's Windows side ran a test build from
  2026-10-15 to 2026-11-10 and missed every keeper and `ic` fix in between.
- **What the agent leaves behind.** Under a systemd user unit the default `KillMode` ended the unit's whole cgroup on
  every `systemctl stop` and every agent exit, `ic` mid-swap included: the unit now says `KillMode=process`, and a
  unit an older build wrote is rewritten at the agent's next start, since a repair now replaces an entry that starts
  this same agent with other settings. What outlives the agent on purpose is `ic` (bounded by its own swap), Mutagen's
  daemon and the browser it opened; what must not, the agent ends itself: every `run_command` group still running
  when it stops, and on Linux the groups a crashed agent left, which the next agent ends at its start
  ([`tools/command-ledger.ts`](src/device/tools/command-ledger.ts)). What older generations of the agent left (the
  login entries, folders and PATH links of the two agents this one replaced on 2026-08-29) is the [upkeep](#upkeep)'s.
- `intentic-machine sandbox <verb> [slug]` passes `list`, `start`, `stop`, `restart`, `update`, `rollback [--to]`,
  `versions`, `logs`, `doctor`, `watch`, `backup`, `backups` and `fix [--code] [--auto] [--yes] [--accept] [--json]
  [--source]` straight to ic, in this terminal, with ic's exit code: a sandbox can be looked at and repaired from here
  when no browser reaches it, and `fix` asks here for the yes the keeper never gives.

### The keeper

When a sandbox on this machine stops answering (Docker Desktop not started after a reboot, a stopped container, a
daemon whose registration gave up, a full disk), the agent heals what is safe to heal by itself and reports the rest
([`device/sandbox-rounds/keeper.ts`](src/device/sandbox-rounds/keeper.ts)). ic does every fix; the keeper keeps the
clock.

- **When.** `ic sandbox fix --auto --json --source agent` over every sandbox half a minute after the agent starts (the
  logon case: Docker Desktop is off by default after a reboot), then every five minutes while the look before it finds
  something wrong (a sandbox of this side listed neither running nor asleep or with no container, Docker not answering,
  the last sweep not clean) and every quarter hour otherwise (2026-11-24; under ic's 30-minute adoption window, since
  each sweep writes the keeper's lease), and `ic sandbox fix <slug> …` as
  soon as the agent's link to a sandbox that runs on this machine has failed for a minute. A link's sandbox runs here
  when this environment's ic has a record of it or listed it (by its hostname's first label or the id in it, as sync's
  swap pause maps them), or when the agent has reached it over loopback.
- **What ic does by itself** under `--auto`: starts Docker Desktop and waits for it, starts a sandbox its owner did not
  stop on purpose, restarts one whose registration gave up, tidies when the disk is low. It posts its report to the
  platform itself; nothing comes back down to the device (there is no platform-to-device relay).
- **What the keeper never does**: apply a fix that needs a yes (each is logged with `intentic-machine sandbox fix
  <slug>`, which asks in a terminal, as the desktop app's buttons and the recovery panel's command do), run two fixes at
  once, run while the probation watch is running ic, fix a sandbox a swap is moving or one a flow of this agent holds,
  or start the sweep while any flow runs. Each run holds the sandboxes it acts on (this side's containers, and any
  other ic names in a progress line) so the other rounds leave them alone.

  (2026-10-05) A run used to hold every slug it might touch, records of removed sandboxes included, as a flow that
  MOVES a container, and auto-upgrade reads those as swaps: rog put its agent upgrade off seven times "while" eight
  sandboxes were "mid-swap", one with no container and two in the trash. A fix is now held as fixing, which no agent
  restart waits for. A fix starts or restarts a container at most; on POSIX `ic` outlives an agent restart, on Windows
  the restart ends the run and the next sweep starts it again. The one step of a fix a restart must not land in,
  finishing an interrupted cutover, is in ic's own cutover record, which every restart already waits for.
- **Bounded.** A run is stopped after eight minutes (starting Docker Desktop alone can take five), with its process
  group on POSIX and its process tree on Windows.
- **Waiting.** A sandbox whose run left something (needs-you, failed, no verdict) waits 3 minutes, then 6, 12, 24 and
  30 at most, and the wait ends when its link comes back. One ic found healthy or fixed while its link stays down is
  asked about again after five minutes, not every ten seconds. The sweep's own cadence stretches on the same ladder
  (never under five minutes) while a sweep leaves something. An ic that cannot fix (one from before `sandbox fix`,
  which clap refuses with no JSON, or no ic at all) is said once and asked again on the same ladder. A run that found
  no sandbox at all prints the machine's own report under `"slug": null` and exits 1: that is a fix that ran, not an ic
  that cannot fix (2026-10-06: read as one, it held every round back), and what it left on the machine is said once.

  (2026-10-05) A "fixed" no longer always clears the ladder: the first one after two or more failures within the hour
  keeps it (the next look waits that rung, never under five minutes, and the next failure goes a rung higher), so a
  sandbox that breaks again after each restart is restarted less and less often instead of every three minutes. A
  second "fixed" in a row, a "healthy", or an hour without a failure clears it. The ladder stays in memory: ic keeps the
  lasting ledger of its own repairs.
- **The log** (`~/.intentic/machine/machine.log`, like every round): what ic is doing as it does it, and each
  sandbox's verdict when it changes (a standing `healthy` or `needs-you` is said once per stretch; `fixed` always).
  A restart of one sandbox is said whole: ic's finding ("Restarting the sandbox, because Daemon health: …"), what made
  the keeper run ic (its sweep, or this agent's link down since when), its side of the computer and the failed check
  ids. The same goes into the container as `/history/logs/restart-intent.json` (`{at, by: "keeper", host, side, action,
  reason, checks}`, read by the daemon at boot) through a `docker exec` of at most three seconds that the restart never
  waits on; ic may write its own over it.
- **Where.** Every environment runs its own keeper, since `ic sandbox fix` knows only the sandboxes its own ic keeps
  records of; a WSL distro's shares the Windows side's Docker Desktop. Each keeper sweeps only while its environment
  keeps a sandbox of its own: one the listing names without `keptElsewhere`, or one its ic still has a record of that
  sits in ic's trash (read off ic's `intentic-trashed-<time>-<slug>` marker volumes). An environment that keeps none
  says so once and does not sweep, so it never starts Docker Desktop for the other side's sandboxes. A sandbox that ic
  stops marking `keptElsewhere` (adopted from a side whose keeper went silent) counts as this side's by the same rule.
- **Gone is gone.** (2026-10-05) A slug with no container and no trash entry is not fixed, whatever names it: a link
  that is down, a leftover record, a loopback address. rog ran `ic sandbox fix sandbox-2e8d89d75865` every few minutes
  for a sandbox removed long before. It is said once and left. Until Docker has answered a listing once, nothing can be
  told, so the records stand in for the listing, which is the logon case the keeper is for.
- **Runners** ([`device/sandbox-rounds/runner-keeper.ts`](src/device/sandbox-rounds/runner-keeper.ts), 2026-11-09)
  are kept by their link, not by `ic sandbox fix`: nobody opens a runner, and its parent cannot reach this machine's
  Docker, so nothing else would bring one back. Once a minute, for every runner this side keeps (one `docker exec` that
  reads its link, and a `docker inspect` only when that fails), a container that is not
  running (asleep, stopped, exited) is started with `ic sandbox start`, and a running one whose link to its parent has
  been down for ten minutes of the keeper watching is restarted with `ic sandbox restart`, but only while that parent
  answers `/health` from this machine (otherwise it is asleep, restarting or gone, and the runner keeps dialling on its
  own). The runner says how its link stands in `/run/intentic/runner-link.json` inside its container (written on every
  change and once a minute); a reading that stops moving is a hung daemon, restarted without asking the parent. A gap of
  more than three minutes between looks is this machine having slept, and starts the watch over. A runner refused by its
  parent, or still running work a restart would cut, is said once and left. A try that did not bring it back waits
  10 minutes before the next, doubling to 4 hours. `runner-up` and `runner-remove` hold the runner while they run, so the
  round never starts one being set up or removed. Until Docker answers a listing, a runner's record counts for the sweep,
  whose fix is what starts Docker Desktop after a reboot.
- **The switch** is this environment's `sandboxKeeper` in `machine.json` (absent means on), set by
  `intentic-machine sandbox keeper on|off` and read by `keeper status`. It is re-read every round.
- **It keeps the agent resident.** An agent with no link, no pairing and no distro to serve used to take its login
  entry away and exit, and then nothing started Docker Desktop after the next reboot. It now stays while the keeper is
  on and this machine hosts a sandbox or a runner: the ones `ic sandbox list --json` names when Docker answers,
  except those another side keeps (`keptElsewhere`, 2026-10-05: a distro's agent stayed for the Windows side's
  sandboxes), else the ones ic keeps a record of (a removed sandbox's record lasts until `ic sandbox tidy` archives it,
  so the listing wins whenever it answers). The resident asks at start and then every five minutes, and only while it has
  nothing else to serve. `keeper off` lets it go; `intentic-machine uninstall` retires it whatever this machine hosts,
  while `device uninstall` and `sync uninstall` leave it running for the sandboxes here and say so (2026-09-30:
  retiring as before was rejected, since a machine whose last link was revoked kept its sandbox down after every
  reboot).

### Sleep and wake

(2026-10-10) A PC holding a dozen sandboxes, one or two of them in use, kept every one up: about 1.4 GB each on rog.
The keeper now puts an unneeded sandbox to sleep and wakes it when somebody opens it
([`device/sandbox-rounds/sleep.ts`](src/device/sandbox-rounds/sleep.ts)), and puts one more to sleep while the
computer stays short of memory (below).

- **Sleep.** Right after each sweep the keeper runs `ic sandbox sleep --idle <minutes> --json --source agent`. ic stops,
  through Docker (so `--restart unless-stopped` leaves it down), every running sandbox of this side whose daemon has
  said for that long that nobody needs it: no editor connected, nothing in flight, no terminal typed in, nobody
  connected to one of its apps (`quietSince` in its work signal), and no promised moment due within the alarm's lead (below). ic
  records it asleep and reports `asleep: true` to the platform, so the editor can say so. A sleeping sandbox's dead link
  is never a repair: the keeper leaves it alone, and `ic sandbox fix` finds it healthy.
- **Wake.** The platform never calls a machine. A browser that finds the sandbox asleep asks the platform to wake it,
  and this agent's wake round asks the platform for such requests (`ic sandbox wakes --json --source agent`, one request
  for every sleeper on this side, each under its own report key), starting each one asked for through `ic sandbox
  start`. While anything sleeps the ask is held (2026-10-19): `--wait 25` has the platform answer the moment somebody
  asks for a wake, or after 25 s, and the next ask follows at once, so a wake no longer waits up to fifteen seconds for
  the next poll. An ic or a platform from before the held ask is asked every fifteen seconds as before; an ic that
  refuses the flag (clap's exit 2, no JSON) is asked again at once without it, and plainly for an hour. With nothing
  asleep it asks every five minutes, to catch a sleep made by hand, and runs nothing in between (2026-12-07; it woke
  every fifteen seconds to find nothing to ask): a sleep the keeper makes is told to it and asked about at once. It runs
  whatever the keeper's switch says, so a
  sandbox asleep when the keeper was switched off still wakes.
  The desktop app on the same computer runs the same command the moment its workspace page has asked
  (`--source app`, the app's `sandbox_wakes.rs`), so a sandbox opened there need not wait for this round.
- **The link comes back with it** (2026-10-19). A sleep leaves this agent's link to the sandbox on its dial ladder,
  which after twenty failures rested a quarter of an hour between tries (a minute since 2026-11-17): on rog a sandbox
  woken at 16:48 had its device tools back at 17:12. Each start is acted on as ic prints it, and every link naming the slug is dialled at once and put
  back on the ladder's first rung (peer-dial's `retryNow`); so is a sandbox somebody else woke, once ic counts nothing
  asleep or the keeper's next listing shows it running. (2026-12-04) While it sleeps the link no longer sits on the
  ladder at all: it waits for one of those signs ([Sandboxes that are gone](#sandboxes-that-are-gone), the device link's
  paragraph of that date), and so does file sync.
- **The setting** is this environment's `sandboxSleepMinutes` in `machine.json`: absent means 30, `0` means never. Set
  it with `intentic-machine sandbox sleep-after <minutes|off>` and read it with `sleep-after status`. A sandbox that
  nothing has run in since it started (opened and left, or restarted by an update with nobody there) sleeps after half
  of it, 15 minutes by default (2026-11-29): its daemon says `workedAt` 0 in its signal, the last moment anything a
  sleep waits for ran this boot, and ic's `idle_limit` halves the limit for it. A daemon that does not say gets the
  whole limit. The keeper's line gives ic's own quiet minutes (`nobody needed it (quiet for 16 minutes)`). One sandbox can
  be kept awake from its own editor instead (Overview, "Sleep when unused", settings `sleepWhenUnused`, 2026-10-18):
  its daemon then never says it is quiet, and its signal's `keepAwake` is the reason ic gives.
- **Alarms** (2026-10-18). A sleep keeps the schedule. As ic puts a sandbox to sleep it records the soonest moment
  the daemon promised (a cron, a one-time automation, a scheduled send, an approved post: the signal's `nextWakeAt`)
  as an alarm, and the same `ic sandbox wakes` this agent polls starts the sandbox ahead of it, off this machine's clock
  alone, by twice what its starts from sleep have been taking plus a minute (two minutes at least, ten at most), so the
  daemon is up and fires it on the minute. A moment due within that lead and five minutes keeps the sandbox awake
  instead. A sandbox the alarm woke that no person has used since sleeps again five minutes after the work is done. The
  log says `something it scheduled is due` for such a start. The computer itself asleep or switched off still misses
  it: the daemon then fires it once, late, when it next starts (the scheduler's catch-up; the computer's own sleep is
  [Power settings](#power-settings) below).
  `intentic-machine sandbox sleep <slug>` puts one sandbox to sleep now. An `ic` without the verbs is said once and
  nothing sleeps.
- **An update's probation** (2026-11-29). ic used to keep every sandbox awake for the whole day-long probation after
  an update. The automatic update installs each release as soon as an unused sandbox is quiet, so with releases less
  than a day apart rog's unused sandboxes went from one probation straight into the next and never slept. Now only a
  swap in flight, the first quarter hour of a probation (when the watch can still be waiting on the new version), or a
  probation with a strike standing keeps a sandbox awake. The probation watch treats a sleeping sandbox as stopped on
  purpose: it waits rather than rolling back. A probation that runs out while the sandbox sleeps keeps the new version,
  and a wake is a start through ic, which is never counted as a crash.
- **When memory is short** (2026-11-26). rog sat under its low line for hours while a second sandbox nobody had opened
  for 15 hours held about 1.9 GB. So, apart from the stretch above, the keeper puts ONE sandbox to sleep for memory
  ([`device/sandbox-rounds/memory-relief/memory-sleep.ts`](src/device/sandbox-rounds/memory-relief/memory-sleep.ts)): once the computer has been
  under the low line both sides keep (`hostMemoryLowBytes`) for ten minutes running, as Windows' side reads Windows
  (`windows-memory.ts`) and a Linux host reads its kernel's `MemAvailable` (never a WSL distro, whose meminfo is the
  VM's). Of the sandboxes this side keeps, it reads each one's work signal (`docker exec … cat /run/intentic/work.json`,
  the daemon's answer to idle-stop's questions) and asks ic to sleep the one quiet longest, at least an hour, with
  nothing it promised due within a quarter of an hour: `ic sandbox sleep <slug> --idle 60 --json --source agent
  --unattended --reason "<why>"`. ic decides as for every sleep and asks the daemon again just before the stop. Here,
  and only here (the owner's call, 2026-11-26), an editor tab or desktop app left connected that nobody has been at
  for half an hour counts as nobody: the daemon says so as `unattendedSince`, from the editor's own `idle`/`away`
  reports, and `--unattended` has ic read it instead of the strict `quietSince`. Somebody back at the editor withdraws it
  in the daemon's last answer, so the sleep is refused; the line then says `(an editor is still open on it, untouched)`
  for a sandbox slept with one open. It never sleeps the
  only sandbox awake on the engine (the other side's count), a runner, one another flow is touching, or one kept awake
  by its own "Sleep when unused". One it leaves awake is skipped for the next. After a sleep the next look waits ten
  minutes and reads memory again first, so another sandbox sleeps only while the computer is still short. A look that
  slept nothing waits five minutes and says why once. The log says
  `keeper <slug>: put to sleep to give memory back: …`, with the figures, how long it had been unused and that opening
  it wakes it. `--reason` puts the same cause into the sandbox's own record of the stop, which it reads at its next
  boot. An ic from before the two flags is asked without both, and for an hour after; it then keeps an open editor as
  somebody there. Waking is the same as for any sleeping
  sandbox, above. The switch is the PC's `memorySleep` (`intentic-machine updates --memory on|off`, absent means on);
  `sleep-after off` does not turn it off, and a sandbox's "Sleep when unused" keeps that one up.

### Power settings

(2026-11-22) The section above is about a SANDBOX asleep, which the keeper decides; this one is about the COMPUTER
asleep, which its own OS decides, and which stops every sandbox on it at once. Two sandboxes on rog had conversations
booked for the night. rog's power plan said "Sleep after (plugged in): 5 hours", so five hours after the last keypress,
at 05:37 UTC, Windows took it from Modern Standby into real sleep, and nothing on it ran until its lid was opened at
10:01: a send booked for 07:10 went out three hours late, and nobody had been told this could happen. The owner chose
not to hold the computer awake from software: the agent reads the settings that would stop work left running, says
what each does, and changes them only at the owner's word ([`power/`](src/power)).

- **What is read.** Only by the environment that owns the settings: Windows' own side, a Linux host, a Mac, never a WSL
  distro (its computer is the Windows PC around it). On Windows, one PowerShell
  ([`windows-reading.ts`](src/power/windows-reading.ts)) reads four settings from EVERY power plan, since a vendor's
  tool switches plans by itself (rog's ASUS software moves between Performance, Balanced, Silent and Turbo): sleep after
  (STANDBYIDLE), hibernate after (HIBERNATEIDLE), the lid (LIDACTION) and the network in Modern Standby
  (CONNECTIVITYINSTANDBY), each on mains power and on battery. It also reads whether the PC has Modern Standby, a
  battery and a lid (CallNtPowerInformation, through Add-Type), Windows Update's active hours, whether it is paused and
  until when, whether an update already waits for a restart, and the offset from UTC.
  `powercfg` prints its labels in the PC's language (owners run Polish and German Windows), so only its GUIDs and
  `0x` numbers are read: `powercfg /qh <plan> <subgroup> <setting>` ends, in every language, with the AC index and then
  the DC index. A setting a plan lacks reads as absent, never as an error. Measured on rog: about a second, most of it
  PowerShell starting. On Linux, all four sleep targets masked (`systemctl is-enabled`) means the computer cannot suspend
  at all (z440); otherwise logind's lid action on mains power (on a computer with a lid), logind's `IdleAction` and
  GNOME's idle suspend are read ([`linux.ts`](src/power/linux.ts)). On a Mac, `pmset -g custom`'s AC `sleep`
  ([`macos.ts`](src/power/macos.ts)).
- **What it says.** Findings ([`windows-findings.ts`](src/power/windows-findings.ts), the contract's `HostPowerSchema`),
  each with a plain sentence of the agent's own, and the plans that hold it where that matters:
  - `sleep-idle` and `hibernate-idle`: a plan sleeps or hibernates the PC after a time without input on mains power,
    the shortest across plans (a value from 0x7FFFFFFF up counts as never);
  - `lid-close`: closing the lid on mains power sleeps, hibernates or shuts it down (only where there is a lid);
  - `standby-network`: on Modern Standby, a plan cuts the network while the screen is off, so whatever a sandbox calls
    out to fails;
  - `battery-sleep`: on battery it sleeps after a time or when the lid closes. Told, never changed: a laptop in a bag
    must still sleep;
  - `update-restart`: Windows Update may restart the PC outside its active hours (rog's 08:00 to 02:00 make 02:00 to
    08:00). Stay-on never changes it: the active hours are the owner's to pick. (2026-11-27) It says what follows a
    restart (`comesBack`: a sign-in, or the PC starting its sandboxes itself, where the start before sign-in is on and
    they run on intentic's engine), a pause in force (`pausedUntil`), an update waiting for a restart
    (`restartPending`), and the ops that answer it (`offers`): `update-pause` always, and `before-sign-in` on
    intentic's engine while that task is off;
  - `os-sleep`: Linux or macOS may suspend the computer. The fix needs root, so the finding carries the command
    (`sudo systemctl mask sleep.target suspend.target hibernate.target hybrid-sleep.target`, `sudo pmset -c sleep 0`)
    and the agent never runs it. A MacBook's lid sleeps it whatever the setting, unless an external display is attached.
- **Where it goes.** The device's facts carry it as `power` (`describe` at every hello and every two minutes), so the
  sandbox can raise a card when work it booked would be slept through. A reading is kept half an hour (dropped at
  once when this agent's own stay-on or restore changed the settings) and an older one is answered while the next is
  read; the C# it loads for the native read is compiled once into a DLL under `~/.intentic/machine/cache` rather than on
  every reading; a read that fails is said once in `machine.log` and leaves the field absent until
  one works. `describe` says the findings in one line and that they are the owner's to change. The Windows side
  advertises `power`, the feature that says it takes the `power-stay-on` op, and `power-restart`, the `update-pause`
  and `before-sign-in` ops.
- **Pausing Windows Update** (Windows only, [`update-pause.ts`](src/power/update-pause.ts)). `intentic-machine power
  pause-updates --until <when>`, which the card's `update-pause` op runs, writes the six values Windows' own Settings
  page writes under `HKLM\SOFTWARE\Microsoft\WindowsUpdate\UX\Settings` (that key lets a signed-in user set values,
  so there is no prompt), then has the orchestrator read them (`UsoClient RefreshSettings`). It never shortens a pause
  already in force and never pauses for more than Windows' five weeks. Checked on rog unelevated: the orchestrator's own
  state read both feature and quality updates paused within half a minute.
- **Stay-on** (Windows only, [`writes.ts`](src/power/writes.ts) decides, [`apply.ts`](src/power/apply.ts) does). The
  owner's yes on that card runs the `power-stay-on` op, which is `intentic-machine power stay-on` detached, as `upgrade`
  is. For every plan, on mains power only: sleep after and hibernate after to never, the lid to do nothing (where there
  is a lid), and on Modern Standby the network in standby from disabled to enabled. Only values that differ are written,
  so a second run writes nothing. Each goes through `powercfg /setacvalueindex`, which needs no elevation (checked on
  rog), and then `powercfg /setactive` on the active plan, which otherwise keeps what it had loaded. Battery values are
  never written. The run reads the settings again and says, per finding, whether it changed; one stay-on would change
  that is still there makes it exit 1.
- **Put back.** Before the first write the values as they were go to `~/.intentic/machine/power-before.json`. An entry
  already there is never overwritten, since after the first stay-on a plan holds stay-on's own value, not the owner's: a
  later stay-on only adds what it had not saved. A snapshot that cannot be read stops the run before anything is
  written. `intentic-machine power restore` writes each saved value back where the plan still holds what stay-on wrote,
  leaves one the owner has changed since (and says so), reloads the active plan and removes the snapshot.
- **Told at once.** Both runs touch `~/.intentic/machine/power-changed` when they wrote anything; the resident agent
  drops a reading older than it at the next ask and waits up to three seconds for a fresh one, and the op forgets it
  too as it ends. So the facts the daemon reads right after the owner's yes say what Windows now holds, whether the
  run was the op or a person in a terminal.
- **By hand.** `intentic-machine power status [--json]` reads and shows the same findings (`--json`: the facts' `power`
  plus `ok` and `restorable`); `power stay-on` and `power restore` as above. In a WSL distro each verb is handed to the
  Windows side's agent. On Linux and macOS, `stay-on` changes nothing: it prints the finding's command and exits 1.

### Remote reachability

The device facts carry `reach` on native Windows and Linux hosts. The checks describe whether the computer stays
awake, has a display to stream, and lets someone reach the session after a lock or restart. The reading shares the
power settings cache and refreshes after a change made by the agent. Windows reads the power plans and reachability
settings in one PowerShell invocation.

`reachPlan` accepts selected check IDs and returns a five-minute plan with any skipped checks. `reachFix` consumes
that plan, applies the user settings and runs the administrator changes together through the signed remoted service
or a Windows administrator prompt. It returns each outcome and reads the settings again. Sleep and lid changes on
Windows save the AC values for `power restore`. The lock-screen service and start-before-sign-in task use their
existing controls.

For automatic sign-in, Windows verifies the account password before storing it in the LSA secret
`DefaultPassword`. The administrator script receives the password through a private, DPAPI-encrypted temporary
file. The script deletes it on opening, and the agent removes it when the run ends.

### The host's reserve and the engine's disk

(2026-12-08) A Windows PC that lends itself as a runner keeps a share of its drive free for its owner and its CI, and
its runner sandboxes may use only what is free above it. One keeper on the Windows side owns what they take of the PC's
disk ([`device/sandbox-rounds/host-reserve/host-reserve.ts`](src/device/sandbox-rounds/host-reserve/host-reserve.ts),
its decisions pure in [`host-reserve-plan.ts`](src/device/sandbox-rounds/host-reserve/host-reserve-plan.ts)). ic does
the measuring and the clearing ([`ic engine disk`](../../_hosts/ic/README.md)); this keeps the clock, decides and tells.
The file it writes and what a runner does with it are the contract's
([`schemas/host-reserve.ts`](../../_shared/sandbox-contract/src/schemas/host-reserve.ts)).
Before it, omen (952.7 GB C:) held Docker Desktop's `docker_data.vhdx` at 459 GB, two runner sandboxes 294 GB of it,
with 57.7 GB of C: left, and five watchers each reacting to C:'s free space without giving runners a budget: the CI
fleet keeper stopped CI, the tenant the owner wants guaranteed, while the runners kept growing.

- **The setting** is the PC's `diskReserveGb` in `machine.json`, in GiB: absent means a tenth of the drive and 50 GiB at
  least. `intentic-machine updates --reserve <GB|default>` sets it, and `intentic-machine updates` shows it with the
  keeper's last reading: the drive's free space, the room left for runners and the runners rejected.
- **Every minute**, from `ic engine disk --json` (the drive under the engine's VHDX, the VHDX's size on it, and the
  disk inside), it writes `~/.intentic/host/reserve.json` atomically, beside ic's `disk-<engine>.json` hints, which ic
  binds read-only into every sandbox and runner at `/run/intentic/host`: the reserve, the drive's free space, the room
  (the free space above the reserve plus what the VHDX holds on the drive and does not use, never more than the disk
  inside still takes), the rejected runners, and each runner's footprint by ic's last measurement. A runner finds itself
  by `HOST_SANDBOX_SLUG`, admits a job only when its expected growth fits the room, and treats a file older than ten
  minutes as no promise. The first read of a run carries ic's kept measurement (`--consumers --kept`), so the file names
  the runners at once. Rejected: one budget per runner. The room is shared, and only the drive says what is left.
- **Whose share of the disk.** (2026-12-22) The same file names what every sandbox on the engine holds by that measurement
  (`sandboxes`) and the size of the engine's disk, so each sandbox knows whether it is the one that should clean first
  (`diskShareOf` in the contract, [sandbox README](../../_sandbox/sandbox/README.md)). Once the engine's disk is under 25%
  free a measurement a day old is made again in the background, at most every twelve hours, since it walks every volume.
- **Under the reserve** anyway (an estimate was wrong, or the owner or CI wrote more): ic clears what is nobody's data
  as at least `critical` (`--relieve --relieve-level critical`: all unused build cache and dangling images, never a
  volume) and trims the engine's disk so a sparse VHDX hands the freed blocks back (`--trim`), every ten minutes while it
  stays under. Where the PC's CI fleet service has reported in the last two hours, the clearing is that service's and this
  only trims (2026-12-22): its line is above this one, and it clears more. Still under after that, the heaviest runner
  by ic's measurement (its volumes, images and container, grouped by slug) is rejected: it takes no new work, gives back
  everything it can (offload trees, handed-back checkouts, its compiler cache, its inner Docker's unused data; never
  work in flight) and tells its parent, which stops placing work there. The next is rejected only after a settle window
  of twenty minutes. Only `runner-` slugs are ever rejected, never the owner's own sandboxes. With none left, the line
  says so once a stretch, naming the biggest consumers on the engine's disk: what fills the drive is then the owner's or
  CI's, and the CI fleet keeper's floor, half the reserve, is the last resort
  ([`ci-fleet/keeper/disk-hold.ts`](src/ci-fleet/keeper/disk-hold.ts)). Nothing
  measured yet: one is made in the background, and the heaviest is rejected once it lands.
- **Lifted** only once the drive has kept the reserve plus a margin (a quarter of the reserve, 10 GiB at least) free for
  half an hour, the last rejected first and one per half hour, so a drive that hovers at the line never lets runners in
  and out. Rejections outlive an agent restart: the keeper reads them back from its last file.
- **Compaction** has one owner, [`wsl-maintenance.ps1`](../../_tools/scripts/ci/wsl-maintenance.ps1)'s scheduled task,
  where it is installed (omen). A VHDX that is not sparse and holds 20 GiB or more on the drive it does not use, while the
  drive is under the reserve, is put on its list once a stretch (`~/.intentic/host/compact-requested`); it compacts in
  its quiet hours with no CI job running. This agent never compacts: `ic engine compact` needs a UAC prompt and stops
  every sandbox on the engine.
- **The engine's own disk.** (2026-11-03) On rog one sandbox's history volume (462 GB of Rust build output) filled the
  engine's disk, and an unrelated Postgres of the owner's PANICked on ENOSPC. Where the virtual disk itself runs short,
  not the drive (ic's `diskLevel`: `low` under 10% left to write, `critical` under 5%, `full` under the ballast the
  engine's keeper holds back, [engine README](../../_hosts/ic/engine/README.md#its-disk)), each level crossed upwards,
  and every quarter hour at critical or full, `--relieve` clears what is nobody's data for that level (when full, the
  ballast first), and one line in `machine.log` names what takes the space and whose it is: `engine disk: critical —
  40.0 GB of 1006.9 GB left to write (3%). Cleared build cache 82.5 GB. Biggest: sandbox a4ba63bf2aa5's history volume
  430.3 GB, … (measured 2 h ago).` Back to ok is said once. The drive's own pressure is the reserve's, not this.
- **Words.** One line per change in `machine.log`, prefixed `host reserve:`: the drive under its reserve with what was
  cleared and who was rejected, a runner lifted, back over the reserve, nothing left to reject, a compaction asked.
  Sizes are this agent's (`sizeLabel`: binary units, as Explorer shows them); ic and Docker print decimal ones.
- **What takes the space** is Docker's `docker system df -v`, which sizes every volume by walking it: minutes on a big
  disk. So the keeper uses the measurement ic last kept, and a fresh one runs in the background while the drive is under
  the reserve or the engine's disk is short and the kept one is over six hours old, one at a time and, after a failure,
  not again for three hours.
- **The switch** `intentic-machine updates --disk on|off` (`engineDiskRelief`, absent means on) turns ic's clearing off
  for both; the reserve's trims, rejections, file and words stay.
- **Unreadable or not watched.** A failed read that points to I/O or a broken WSL attachment is said once, with the
  repair (free space on the drive, then `ic engine restart --wsl`); a stopped engine or an ic too old to answer is said
  once and asked again every ten minutes. The file is not written meanwhile, so it goes stale and each runner falls back
  to its own reading of its disk. An ic from before the reserve's flags is asked without them for an hour.
- **Windows only for now.** Linux and macOS hosts have no host hint bind: their runners read their own disk, and
  nothing here keeps a reserve for them.

### Upkeep

What older releases left on a device, and the stores with no bound, are put right by a reconciler that ships with each
release ([`upkeep/`](src/upkeep)). Every environment's agent runs it a minute after it starts and every six hours, so a
machine converges whether or not it restarts. It replaced `legacy-autostart.ts`, whose one marker file retired five
login entries once and then stood in for every later cleanup too (2026-10-05).

- **The manifest** ([`upkeep/manifest.ts`](src/upkeep/manifest.ts)) is a list in code that grows with every release.
  Each entry says how to find one kind of thing and what is done with it: `retire`, `trash` (moved to
  `~/.intentic/machine/trash/<stamp>-<name>`, never deleted outright), `prune`, `rotate`, `repair` or `report`. An entry
  is an idempotent check, or done once behind a marker of its own (`~/.intentic/machine/upkeep/<id>`), so an entry a
  later release adds runs on machines that hold every older marker. Nothing is acted on in doubt: what cannot be read,
  or is in use, is skipped and reported with why.
- **What it covers now:**
  - the login entries of `intentic-host` and `intentic-sync`'s mirror, once (the old `legacy-autostart-retired` marker
    counts as done and is moved to the new name);
  - their folders `~/.intentic/host` and `~/.intentic/sync`, their `~/.local/bin` links where those point into them,
    and `sync.json.bak-loopback`, to the trash, unless a program from the folder is running (read from `/proc` on
    Linux, `ps` on macOS; on Windows a running binary makes the move fail, which is the same skip);
  - `intentic-link-watch` (its script and systemd timer and unit): disabled and trashed, since the link has its own
    silence watchdog (`peerLinkSilenceMs`);
  - this agent's own login entry, written again where it differs from what this build writes, a logon task's action
    and settings included ([local-agent](../local-agent)); an entry launching another install's command is left on
    Linux and macOS, as at start. Only the installed agent checks it, never a `doctor` run from a checkout;
  - `IntenticMutagenDaemon` on Windows, the Run value older builds wrote to start Mutagen's daemon: removed (the
    resident agent starts the daemon itself now);
  - `~/.intentic/machine/trash` entries older than 30 days, by the stamp in their name (a moved folder keeps its old
    times), deleted; a name with no stamp is left and reported;
  - `audit.jsonl` set aside at 8 MB;
  - what programs started with `app_start` printed (`runs/<sandbox>/.logs`), after 14 days or past the newest 100 per
    sandbox, never a run `apps.json` still holds as running;
  - what sandboxes pushed here (`devices push`, `devices run`: `runs/<sandbox>/<name>/<sha12>/`), the newest three of
    each name for 30 days, never one a run `apps.json` holds as running starts from, reads or works in, and nothing
    filed in the last hour. The same rule runs for a name as soon as a new build of it is filed, and a build asked for
    again counts from then. A pruned build costs a push: `devices run` sends it again. Before this nothing removed one,
    and omen held 102 GB of them (2026-11-12). Pushes that never finished (`runs/<sandbox>/.incoming/*.part`) go after
    a day;
  - the install command's half downloads in `bin/` (`*.part`, `*.part-<release>`) older than a day, never while an
    upgrade runs;
  - a second `ic` found first on PATH (a root install's `/usr/local/bin/ic`), reported with both versions, since only
    sudo could change it.
- **What it says.** One line in `machine.log` per pass, and `~/.intentic/machine/upkeep.json`:
  `{ at, version, found: { <kind>: n }, fixed: { <kind>: n }, skipped: [{ kind, what, why }] }` (`at` in epoch ms).
  The device's facts carry it to the sandboxes it is linked to as `upkeep` (`DeviceUpkeepSchema` in the contract's
  `schemas/hosts.ts`), with at most ten skipped lines, refreshed on every pull of the Devices view.
- **`intentic-machine doctor`** runs the same pass in a terminal and changes nothing; `--fix` does what the agent's pass
  would, under the same lock, and writes `upkeep.json`; `--json` prints one object, `upkeep.json`'s shape plus `fix`
  and `items: [{ id, kind, action, what, outcome: "fixed" | "would-fix" | "skipped", why? }]`. While another pass that
  fixes runs, it answers with that pass's pid.

### The hang watchdog

Every supervisor of this agent restarts it when it exits, and none can tell a hung agent from a busy one
([`watchdog.ts`](src/resident/watchdog.ts), 2026-10-05). So the agent watches its own event loop from a Worker thread, which has
a loop of its own: the main loop pings it every five seconds, and after three minutes without a ping the Worker writes
`event loop stalled for N s; exiting so the supervisor restarts the agent` to the log (straight to fd 2, where every
supervisor sends it) and kills the process with SIGKILL. Checks of its own held apart by far more than their
interval (three of them and at least three seconds, at most half the limit) mean the whole process was paused, by a
sleep, a suspended VM or a clock stepped forward, and start the count again (2026-10-06: the first check after a
laptop's sleep found the last ping minutes old and killed a healthy agent). That is an unclean exit to every supervisor: systemd's
`Restart=on-failure` and launchd's `KeepAlive` restart it, on Windows TerminateProcess leaves exit code 1, which the
launcher passes to the logon task, and the Windows side restarts a distro's agent that stopped. The Worker is made from
source text, so the compiled binary needs no second file; both it and the SIGKILL were checked in the compiled
binary, bundled and ahead of time (where Bun runs a Worker made from text interpreted, which is fast enough for a ping). Like any crash, a stall counts toward a new release's trial ([`agent-trial.ts`](src/agent-trial.ts)).
The stall is read on the monotonic clock, and the wall clock running ten seconds or more ahead of it between two checks
(Linux's monotonic clock stops while the machine sleeps, so only the wall clock shows the time away) is a sleep too:
either kind is logged as `watchdog: the agent was paused for N s (a sleep, a freeze, or the clock set forward; checking
which)` and never counted, and a real stall within ten minutes of one says how long after it came (2026-10-11). The
clocks alone cannot tell a sleep from a freeze on Windows, whose monotonic clock counts through a sleep (2026-11-02: a
PC paging itself to a standstill with 1 GB free was logged as a suspected sleep). So the main thread, told of the pause
by the Worker, finds out and logs a second line ([`pause-cause.ts`](src/resident/pause-cause.ts)): on Windows one
PowerShell, bounded to a minute, reads the System log for Kernel-Power 42/107 (sleep and resume), 506/507 (Modern
Standby) and Power-Troubleshooter 1 (wake) within a minute of the pause, and memory from the CIM performance classes,
whose names no locale translates; elsewhere a monotonic gap is a freeze, since that clock stops in a sleep, and Linux's
memory comes from `/proc`. The line reads `watchdog: the 43 s pause from <time> was not a sleep (Windows logged no sleep
or wake around it): a freeze, the machine or this process held up; memory: 1,050 MB free of 32,405 MB, 2,300 pages/s
paging`, or `… was a sleep: Windows went to sleep at … and woke at …`. One question runs at a time.

### Why the agent before ended

Every way out of the agent writes `~/.intentic/machine/last-exit.json` ([`last-exit.ts`](src/resident/last-exit.ts)):
its own exits (a signal, a takeover, nothing to serve, an uncaught error), the watchdog's kill from its Worker, and
whoever stops it from outside (`run --stop`, a restart, an update) before the signal, since Windows runs none of the
agent's handlers then. The record is keyed by pid and only an open one is closed, so the stopper's reason is not
overwritten by the signal that carries it out. The next agent says it in `machine.log` at start and in `describe`; a
record left open is told apart by the machine's boot time against the last-alive stamp the agent writes each tick.

### The agent's own logs

`machine.log` is checked every ten minutes and, at 8 MB, copied to `machine.log.1` and cut in place
([`log-roll.ts`](src/resident/log-roll.ts)): the supervisor holds it open for appending, so a rename would leave its
lines going to the `.1` (or fail on Windows). The `device_logs` tool ([`tools/logs/logs.ts`](src/device/tools/logs/logs.ts))
lists `machine.log`(`.1`), `machine-update.log`, `audit.jsonl`(`.1`) and ic's per-run logs (`$INTENTIC_LOG_DIR`, else
`~/.intentic/logs`, newest first), and tails one by name, never by path: the last MB, with `grep`, `lines`, and for
the audit `tool` and `failedOnly`. It is gated like `sandbox_logs`. `describe` names the `ic` that answers (path,
version, file time) and the `IC_*`/`INTENTIC_*` variables in the agent's environment, secrets by length only.

### The agent's own memory

(2026-11-22) On rog, the Windows agent showed 520 MB of commit charge but held under 100 MB in RAM. Commit charge is
memory Windows has promised a process and counts against RAM plus the page file. Most of the gap was threads: the
compiled agent's runtime (Bun) runs file and DNS work on Windows in libuv's thread pool, sized by the CPU count, and
each thread commits about 2.5 MB of stack and several MB of allocator heap that it barely touches. Concurrent file work
grew the pool to about 45 threads, and they never left.

- **The pool is capped at 4 on Windows** ([`io-pool.ts`](src/resident/io-pool.ts)), the size libuv and Node use.
  libuv reads `UV_THREADPOOL_SIZE` once, when the pool first starts, so `cli.ts` imports this module first. It sets
  the variable only where nobody chose a size, starts the pool with one stat, and removes the variable again, so no
  program the agent starts inherits it. Measured with a probe doing the agent's kinds of work: 44 threads and 374 MB
  of commit uncapped, 26 threads and 206 MB capped, RAM no higher. Linux and macOS are left alone: there the runtime
  does not use libuv, and the probe saw no difference.
- **The JavaScriptCore GC-marker threads** (`BUN_JSC_numberOfGCMarkers`) would save about 7 threads and 20 MB more, but
  the runtime reads that variable only at process start, before any of the agent's code runs. Setting it means a
  change in every supervisor that starts the agent, so it is not set.
- **A memory reading every ten minutes** ([`memory-log.ts`](src/resident/memory-log.ts)) goes into
  `~/.intentic/machine/memory.jsonl`, one JSON line each, the newest week kept. The first comes a minute after the
  start, before sign-in too. Each reading has the process's own figures (`process.memoryUsage`: `rss` is the working
  set on Windows), the JavaScript heap as JavaScriptCore counts it with its twelve most numerous kinds of object
  (`bun:jsc` `heapStats`; absent under Node), and on Linux the thread count. Commit charge has no cheap reading from
  inside the process, so it is still read from outside. `status` shows the running agent's newest reading as its
  `memory` row, and `status --json` as `memory`. A reading from the agent before is left out.

### The keyring

[intentic-keyring](../keyring), the vault behind Passwords, is a process of its own beside this agent (2026-10-16):
the agent installs it, keeps it running and relays to it, and holds no vault key and no value. Since 2026-10-19 it has
one mode, the protected service: the vault is held by a system account of its own (`LOCAL SERVICE` from a startup task
on Windows, the `intentic-keyring` user from the systemd unit `intentic-keyring@<uid>` on Linux), and what starts at
sign-in is its session helper. `intentic-machine keyring setup` puts the `intentic-keyring` asset of this agent's own
release into `bin/` (checked against the release's signed `SHA256SUMS`, as the launcher is; a from-source agent copies
`_devices/keyring/dist-bin`'s build instead), makes `intentic-askpass` a hard link beside it, asks for an
administrator's yes once (UAC on Windows, `pkexec` on Linux) to run `intentic-keyring service install`, registers the
helper's login entry (`keyring`, `IntenticKeyring` on Windows, running `intentic-keyring session`), starts it, and sets
up the vault: it generates a recovery key (six groups of five Crockford base32 characters, 150 bits), sends it as the
setup op's `passphrase`, and prints it once; it is never stored. Windows Hello is enrolled through the helper unless
`--no-hello`; on Linux the daily unlock is a polkit yes. Without the administrator's yes setup stops with `declined`
and "Passwords needs an administrator's approval once…", having changed nothing; on macOS, or a Linux without
systemd, polkit or setfacl, it stops with `unavailable` before installing anything. A computer still on the per-user
keyring from before (`intentic-keyring serve`, retired) is moved by `setup` or `upgrade`: the old keyring is stopped,
`service install` carries `~/.intentic/keyring/vault.json` and its files into the service's folder, and the login entry
becomes the helper's. Its old passphrase still opens it where the recovery key would.

Nothing in the agent's own upgrade, its `bin/` sweep or its rollback touches the keyring's files: it moves to a new
release only through `keyring upgrade`, which downloads and checks the new binary, asks the running keyring (which asks
the person), and only then swaps it, keeping `.previous` and putting it back if the new one does not answer; the new
binary's `service install` then runs as an administrator, so the service's own copy follows.

The administrator's yes is asked one way for everything this agent installs that needs it
([`admin/elevated.ts`](src/admin/elevated.ts), 2026-11-20, factored out of the keyring's setup when remote access's lock-screen
service came to need the same): `Start-Process -Verb RunAs -WindowStyle Hidden -Wait` under PowerShell on Windows, each
argument quoted as the program reads it back (Start-Process quotes nothing, so a path under a profile with a space would
otherwise split), or `pkexec` on Linux; ten minutes for the person to answer, and UAC's "canceled by the user" (or
pkexec's 126 and 127) read as a no rather than a failure.

On Windows the service's startup task and the helper's logon task run at normal priority (Task Scheduler's 5,
2026-11-18), where this agent's own task stays below normal: a person waits on every answer the two carry, and a
computer busy with containers starved them past the desktop app's deadline, so Passwords read as not answering and
starting it again found it running. A keyring a task from before started below normal raises itself, and `keyring
status` and `keyring start` raise a running helper the same way.

- **Relayed for the sandbox** ([`keyring/relay.ts`](src/keyring/relay.ts)): the contract's `keyring*` procedures go
  to the keyring's pipe and back, with the sandbox named from the link the call came in on (`shares`, `copies`) and an
  inbox item naming another sandbox refused (`not-shared`). No keyring answering is a `no-keyring` refusal where the
  answer has room for one, an empty answer for `copies`, `syncOutbox` and `syncDeliver`, and an error for `syncState`; a
  keyring's own no on those is an error carrying its code, so it is never read as "none". Nothing in a request or an
  answer is logged.
- **Advertised** as the `keyring` feature only while the binary is in `bin/` and its pipe answers `state` within
  1.5 s, the answer kept for 30 s ([`keyring/feature.ts`](src/keyring/feature.ts)).
- **Marked**: what `run_command` and `app_start` start carries `INTENTIC_AGENT_COMMAND=1`, for the keyring's record
  and prompts, and for Intentic OS's `ic os screen allow --trusted`, which refuses a marked command. A hint, not a
  boundary: the agent's command can unset it.
- **Installed** is read from the marker `service install` writes for this user, which every user may read:
  `%ProgramData%\Intentic\Keyring\<SID>.hardened` on Windows (named from when the service was an optional "hardened
  mode"), `/var/lib/intentic-keyring/<uid>.installed` on Linux ([`keyring/service.ts`](src/keyring/service.ts)).
- `status` and `doctor` show one keyring row (not installed, not running, not set up, locked or unlocked), and
  `status --json` and `doctor --json` carry it as `keyring: { installed, running, setUp, locked?, unlockedUntil?, version? }`.

Every `keyring` command takes `--json` and prints one line: `{ "ok": true, … }`, or `{ "ok": false, "code", "refusal" }`
with exit code 1, `code` being the keyring's refusal code or `usage`/`failed` for this command's own. A value is typed
twice without echo, or piped with `--stdin` (one trailing newline dropped), and sealed to the vault's inbox key before
it reaches the pipe.

| Command | Success output |
|---|---|
| `keyring setup [--no-hello] [--stdin]` | `{ "ok": true, "path", "askpass": { "installed", "path"? }, "autostart", "setUp": true, "alreadySetUp", "recoveryKey"?, "state"? }` (`recoveryKey` only when this run made the vault). The passphrase the person chooses is read from stdin with `--stdin`, typed twice at a terminal otherwise, and left out where there is neither; the recovery key is the backup |
| `keyring status` | `{ "ok": true, "installed", "running", "setUp", "state"?, "serviceDown"?, "serviceInstalled"?, "askpass": { "installed", "path"? }, "support": { "canSetUp", "why"?, "hello", "platform" } }` (`serviceInstalled`: the protected service is there and its session helper did not answer within 10 s, asked once, so set up or not is unknown) |
| `keyring start` | `{ "ok": true, "autostart", "setUp", "state" }`: the session helper started where the service is installed (one that runs and stays silent for 15 s is stopped and started afresh), the service repaired after an administrator's yes if the helper still gets no answer from it |
| `keyring unlock [--minutes N]` / `keyring lock` | `{ "ok": true, "unlockedUntil" }` / `{ "ok": true }` |
| `keyring list` | `{ "ok": true, "entries": [EntryInfo], "backends" }` |
| `keyring add NAME [--stdin] [rules] [--backend B --ref R [--field F] [--attribute A]] [--replace]` | `{ "ok": true, "name" }` |
| `keyring edit NAME [--stdin] [rules] [--any-field on\|off]` | `{ "ok": true, "name", "valueChanged" }` |
| `keyring remove NAME` | `{ "ok": true, "name" }` |
| `keyring share NAME --sandbox URL\|LINK_ID --mode each-use\|while-here\|copy` | `{ "ok": true, "name", "sandbox", "machine", "mode", "fingerprint" }` |
| `keyring unshare NAME --sandbox URL\|LINK_ID` | `{ "ok": true, "name", "sandbox" }` |
| `keyring backend 1password\|bitwarden\|keepassxc [--cli] [--account] [--token-entry] [--password-entry] [--database] [--key-file]` | `{ "ok": true, "backend" }` |
| `keyring askpass install\|uninstall\|status` | `{ "ok": true, "installed", "path"?, "variables", "nextSignIn"?, "file"?, "profile"?, "removed"? }` (`nextSignIn`, Linux: set after the desktop signed in now began; `removed`, uninstall: the file was there) |
| `keyring sync status` | `{ "ok": true, "sync": { "key", "peers", "revision" } }` |
| `keyring upgrade` | `{ "ok": true, "upgraded", "from", "to" }`. Asks the running keyring first; where it has nobody to ask (no session helper let in), the administrator's yes stands for its own |
| `keyring reset` | `{ "ok": true, "setAside" }`: Passwords started over for a lost recovery key, after an administrator's yes. The service's vault files move into a `set-aside-<time>` folder beside them (never deleted; the old key still opens them) and `keyring setup` makes a new vault and key |
| `keyring uninstall` | `{ "ok": true, "removed", "vault", "service" }` |

The rule flags are `--kind password|text`, `--program P`, `--package P`, `--host H`, `--askpass M` (each repeatable;
on `edit` a list flag replaces the whole list, and a lone `""` empties it), `--username U`, `--remember-minutes N`, and
`--any-field` (`add`) or `--any-field on|off` (`edit`). `edit` with neither a rule flag nor `--stdin` asks for a new
value. `askpass install` sets `SSH_ASKPASS`, `SSH_ASKPASS_REQUIRE=prefer`, `SUDO_ASKPASS` and `GIT_ASKPASS` for the
user: through `[Environment]::SetEnvironmentVariable` on Windows, and on Linux and macOS in
`~/.config/environment.d/intentic-askpass.conf`, printing the `export` lines a shell profile needs. On Linux install and
uninstall then have the user manager read environment.d again (`systemctl --user daemon-reload`), so its environment
matches the file at once: programs it starts from then on have the variables, and so does the next sign-in, where
before a user manager kept by linger read the file only when the computer restarted. A desktop already signed in keeps
launching programs, terminals included, with the environment it began with (GNOME 46's dash and Ctrl+Alt+T both did),
so its terminals see the change at the next sign-in: `nextSignIn` says that is still to come (the file is newer than
the desktop session logind reports), and the Passwords app's Terminal row says "Sign out and back in for your
terminals to use it" (`pending` on `keyring app sources`). `keyring
uninstall` removes the service (an administrator's yes) and puts the vault back in `~/.intentic/keyring`, where it
stays; set up again, the same recovery key opens it.

The browser source on `keyring app sources` is ready only once some browser's extension says it saves sign-ins, not
when the native host's manifest is merely registered: a registered host saved nothing on the owner's PC for weeks while
the extension lacked the permissions only a click grants. Its `browsers` lists each browser heard from, as the
extension's hello left it in `~/.intentic/keyring/browsers.json` (`capturing`, `needs-permission` or `off`, the
extension's version, when), and one never heard from is not listed ([`keyring/browser-source.ts`](src/keyring/browser-source.ts)).
`asks` (set the source up) is there only while a browser found lacks the host's manifest, the one thing set-up does.

A Chromium browser's saved passwords come into Passwords through its own export (2026-12-21,
[`keyring/browser-stores.ts`](src/keyring/browser-stores.ts)), since Chrome's, Brave's and Edge's values are encrypted
for the browser alone. Each verb reads one JSON object on stdin, like every `keyring app` verb:

| Verb | What it does |
| --- | --- |
| `keyring app stores` | Each Chrome, Chromium, Brave and Edge profile with saved logins, and each Firefox profile: `logins`, and `missing` (logins the vault has no entry for, by place and user). Counted from a private copy of `Login Data`, removed at once; no value is read |
| `keyring app open-export {store}` | A new window of that profile, and `page`, the export page's address for the app to hand over: no Chromium opens a `chrome://` page from its command line |
| `keyring app find-export {store, since, waitSeconds}` | Waits up to 15 s for a `.csv` with a password export's header, saved after `since` into the profile's download folder or the system's Downloads: the folders are watched, not looked at on a clock. Reads its first line only |
| `keyring app import-export {store, since}` | Reads that file, deletes it (`rm` asking again for a moment while a scanner holds it), then seals each row (`via` the browser) and asks once. Answers `file`, `deleted`, `deleteFailed`, and the counts or `refused` |

### The egress fence

(2026-10-27) A sandbox's traffic to private networks (the LAN, the machine itself, VPN-reachable nets, link-local
metadata) can be fenced, per sandbox and off by default. `ic` enforces it on the host, never inside the container,
where the agent is root. This agent decides whether a change asked from the editor may be carried out
([`device/egress/`](src/device/egress)).

- **The op.** `set-egress` carries a sandbox's whole policy, behind "Manage sandboxes" like every verb that changes one.
  The agent reads what ic holds (`ic sandbox egress <slug> --json`) and compares. A change that only tightens
  (`egressOnlyTightens` in the contract) is carried out as it comes. Anything else (an exception added or widened, the
  fence turned off) needs the owner's passkey over exactly that change. The editor's only way to ic runs through the
  sandbox's own daemon, which is inside the fence, so the daemon's word cannot be what decides a loosening.
- **The pin.** The first tightening that carries the owner's passkeys (the daemon fills them in) pins them on this
  machine: trust on first use, written to the audit log. Pins live in `~/.intentic/machine/egress-pins.json` (0600), one
  per sandbox, keyed by slug and the sandbox's id from its connect token. A sandbox removed and made again under the
  same name starts unpinned. A tightening never moves a pin. A loosening signed by a pinned key may only NARROW it to the
  passkeys the request carries (a passkey the owner deleted drops off); it never adds one. A passkey the owner adds
  later is trusted here after `intentic-machine egress trust <slug> --reset` on this machine and one save of the fence
  from the editor, which pins again. `intentic-machine egress trust <slug>` shows a pin. (2026-10-27: a loosening used
  to move the pin to whatever key list it signed over, but that list is the daemon's word, so a daemon could slip in a
  key of its own beside the change the owner meant to sign, and hold the pin from then on.)
- **What a loosening must prove.** The signed text reads as an `EgressChangeDocument` for this machine's id, this
  environment's key (the one the agent enrolls with), this slug, the revision ic holds now, and the policy asked for. It
  expires within five minutes. Its `keys` digest matches the passkeys the daemon handed over. The WebAuthn assertion is
  from a pinned credential, of type `webauthn.get`. Its challenge is the sha256 of the document text, and it ran on a
  pinned origin, not cross-origin. Its rpIdHash is the pinned rpId, with user presence and user verification. The
  signature verifies with the pinned key, and a key that counts must count up (the last counter is kept with the pin,
  spent before ic runs). Every refusal says what to do: sign it, sign again, or change it on the machine with
  `ic sandbox egress <slug>`. The verifier is the daemon's own, moved to `@intentic/base/webauthn` so both read the
  same bytes.
- **The follower.** While this environment's ic advertises `egress` (`ic features --json`, nothing else), the agent
  keeps `ic sandbox egress --follow` running as a child. ic fences a container the moment docker starts it, so a
  sandbox Docker Compose recreates is fenced within a second. A follower that exits is started again after 1 s,
  doubling to a minute, and back to 1 s after a run that held a minute. The minute's `ic sandbox watch` is the
  backstop, and ic puts the rules back inside it.
- **What it does not cover.** A sandbox granted "Run commands" (`shell`) on this machine runs commands outside every
  fence, as this agent. The daemon marks such a sandbox (`hostShell`) so the editor can say so. Until a sandbox's first
  `set-egress` with passkeys, whoever drives its daemon can pin keys of their own. Any sandbox linked with "Manage
  sandboxes" can send the first one for a slug on this machine. A pin that looks wrong is reset here and pinned again
  from the editor.

### People's remote access (intentic-remoted)

(2026-11-20) A person in a sandbox's editor, never an agent, can see this computer's screen, use its mouse and keyboard,
or open a terminal on it. One daemon per environment serves them, [intentic-remoted](../remoted): it dials each linked
sandbox's `/system/device-uplink` and carries the view and the terminals over that uplink. An agent in a WSL distro runs
its own Linux remoted, so that distro's terminals are native shells there; the sandbox shows the screen on the Windows
side's connection only. The agent starts it only while
some link wants it, and enforces the switches ([`device/remote/`](src/device/remote)).

- **The switches.** Three per link, apart from the agents' own and all off by default: "Let people see the screen"
  (`remoteView`), "Let people use the mouse and keyboard" (`remoteControl`) and "Let people open terminals"
  (`remoteTerminal`). Each link's uplink allows what that link's grant says. A grant pushed with one of them changed
  rewrites the uplink's `allow` at once, and remoted re-reads its config within half a second, so terminals that stay
  allowed are not cut; all three off drops the uplink. (2026-12-01) Two more ride the same `allow`, for the sandbox
  itself rather than a person: "Hear what this computer plays" (`hearOutput`) and "Hear its microphone" (`hearMic`),
  which remoted holds its `/audio` routes to (`schemas/device-audio.ts`); a link with only those on keeps an uplink
  too. (2026-12-02) And "See through its cameras" (`seeCamera`), which remoted holds every `/camera` route but the list
  to (`schemas/device-camera.ts`); all six off drops the uplink.
- **Hearing.** The agent advertises `audio` wherever it advertises `remote` on Windows or Linux. While remoted's status
  lists a capture (`listening`), the notice names each sandbox and what it hears ("alpha.example.dev is listening to
  Speakers (Realtek(R) Audio)"), and the pause hotkey pauses it with everything else; the audit says `remote-hearing`
  once when a sandbox starts hearing a source and once when it stops, with the label and how long, never any sound.
- **Watching.** (2026-12-02) The agent advertises `camera` under the same rule as `audio`. While remoted's status lists
  a camera being captured (`watching`), the notice names each sandbox and the camera ("alpha.example.dev is watching
  ASUS FHD webcam"), the pause hotkey stops the camera with everything else, and the audit says `remote-camera` once
  when a sandbox starts watching a camera and once when it stops, with the camera and how long, never a frame
  ([`remote/watching.ts`](src/device/remote/watching.ts)). An adopted remoted of another build is kept while a sandbox
  watches, as while one listens.
- **The procedures.** `remoteStart({ device, uplinkToken, mediaKey, iceServers? })` and `remoteStop()`, called by the
  daemon alone and only on an agent advertising `remote`; `iceServers` (the sandbox's ICE server URLs, Cloudflare's public STUN) only to
  one advertising `remote-ice` as well, since the input is strict and an older agent would refuse the call. `remoteStart` is refused as `FORBIDDEN`, naming the six switches, while all
  six are off, and as `PRECONDITION_FAILED`, saying why, when no remoted can be had. Otherwise it writes the link's
  uplink under the next `generation`, starts remoted if it is not running, waits up to 10 s for its status to show the
  uplink `up` at that generation (not an `up` left from its last start), and answers remoted's version, what is allowed, the monitors and the environments. Past 10 s it answers
  `GATEWAY_TIMEOUT` with remoted's own last error for the uplink, which keeps dialling. `remoteStop` drops the link's
  uplink. Both are audited, never with the token or the key.
- **The binary.** `bin/intentic-remoted`, the asset `intentic-remoted-<os>-<arch>` of the agent's own release (published
  for windows-amd64, linux-amd64 and linux-arm64), checked against the release's signed `SHA256SUMS` as the launcher
  and the keyring are. It is fetched on the first `remoteStart` that needs it, and again when the one in `bin/` answers
  `version` with another release than the agent's. A from-source agent never downloads: it takes
  `_devices/remoted/target/release/intentic-remoted` from its checkout. `INTENTIC_REMOTED_BIN` overrides both. The
  agent advertises `remote` only where one can be had: the override, one in `bin/`, or a published platform.
- **The files.** `remoted.json` (0600, written whole by rename) holds `paused`, `notBefore` and one uplink per link:
  `id` (the link's sandbox URL), `url` (that sandbox's daemon as the link's own socket resolves it, loopback when it
  runs here), `device`, `uplinkToken`, `mediaKey`, `allow`, `generation` and, when the sandbox sent them, `iceServers` (the
  STUN servers remoted gathers its screens' outside address from; without them it offers host candidates only). An uplink not `up` for 30 s has its address
  resolved again, and rewritten if it moved: one timer armed from remoted's status lines
  ([`remote/remote-resolve.ts`](src/device/remote/remote-resolve.ts)), so nothing runs while every uplink is up. remoted prints a status line on stdout whenever anything in it changes, and
  the agent keeps the latest as `remoted-status.json`.
- **The supervisor** ([`remote/remoted.ts`](src/device/remote/remoted.ts)) keeps one remoted per environment, and it
  outlives the agent (2026-11-24): an upgrade, a watchdog kill or a crash leaves people's terminals and the programs in
  them running. The agent first connects to the control endpoint ([`remote/remoted-control.ts`](src/device/remote/remoted-control.ts);
  `remoted.sock` beside its state, or a named pipe on Windows, owner-only) and adopts the remoted it finds there when
  both speak a control protocol; otherwise it starts `intentic-remoted run --config <path> --control <endpoint>`
  detached (its own session on Unix, no window on Windows), its stderr into `remoted.log`, and adopts that one. An
  adopted remoted sends its status and its log lines over the endpoint, so they land in the agent's log as
  `remoted: …` as before. When the agent leaves it lets go of remoted, running; the next agent adopts it. A remoted
  that speaks no protocol of this agent's is asked to stop and replaced; one of another build (after an upgrade) is
  kept while anything is open on it and replaced once nothing is, so an upgrade ends no terminal. A remoted binary from
  before the control endpoint (it has no `control-protocol` word), and every remoted of an agent running before anyone
  signed in (it has no desktop, and the session's agent must not adopt it), runs as before as the agent's child with
  `--parent-stdin`, ending with it: on Windows the terminals opened before sign-in still end at the sign-in's handover.
  An exit nobody asked for is logged with its code and last line, and it is looked for and started again after 1 s,
  doubling to a minute, back to 1 s after a run that held a minute. Once no uplink is left (a `remoteStop`, every switch
  off, the link removed or revoked) it is asked to stop, and killed 3 s later if it is still there. Unadopted, remoted
  leaves by itself after 60 s with nothing open, and after 10 minutes whatever is open (remoted's README). `uninstall`
  (and removing the last link) asks it to stop over the endpoint, and names the pid in `remoted.pid` if nothing answers
  there. An agent starting takes up the uplinks `remoted.json` held for links that still exist and still allow
  something, and drops the rest.
- **The person at the computer.** On Windows, while anyone is connected, the agents' notice stays up and says so,
  naming the foremost kind: someone using the mouse and keyboard, else viewing, else in a terminal. (2026-11-20: ranked by
  the screen the person sits at, since a terminal shows whoever is connected nothing of it.) `Ctrl+Alt+Shift+P` pauses
  people's input as it pauses the agents', through the same `paused` file, which `remoted.json`'s `paused` follows.
  `intentic-machine remote end` sets `notBefore` to now, which drops everyone connected and refuses every way in handed
  out before it; `intentic-machine remote status [--json]` prints the latest status. People coming and going are audited
  (`remote-person`).
- **Before sign-in** remoted runs as it does after it, so terminals work; nothing is promised of the screen, and no
  notice is put up.
- **The lock screen and administrator prompts** (2026-11-20, Windows). remoted in the person's session cannot see or
  drive the secure desktop: the sign-in and lock screen, Ctrl+Alt+Del, UAC prompts. remoted's own Windows service can,
  and installing it needs an administrator, so it is opt-in: the device procedure `remoteService({ action })`
  ([`remote/remoted-service.ts`](src/device/remote/remoted-service.ts)), advertised as `remote-service` by a Windows
  agent that advertises `remote`. `status` runs `intentic-remoted service status` as the agent; `install` runs
  `intentic-remoted service install --client <bin/intentic-remoted>` (fetched first if it is not there, so the service
  serves the remoted this agent starts; again to update it) through ONE UAC prompt the person at the computer answers,
  waited on for up to ten minutes, then reads `status` again unelevated; the elevated run's own answer comes back
  through a file (`--result`), read for the reason when it failed. `uninstall` first runs `service uninstall`
  unelevated, which asks the running service through its helper to remove itself (taking the privilege away needs
  nobody's yes, and the person may not be at the computer), and goes through the prompt only when that cannot be done
  (remoted's exit 3). It answers `{ supported, reason?, installed,
  state?, version?, agentVersion?, outOfDate, helper?, declined?, error? }`: `version` is the service's, `agentVersion`
  what `intentic-remoted version` says of the agent's own remoted, and `outOfDate` that both are known and differ; a
  no at the prompt is `declined: true`, and a prompt that could not be shown, was not answered in time, or ran and did
  not leave the service as asked is `error`, in a sentence, beside the status read after it. One prompt is up at a
  time (a second change meanwhile is `CONFLICT`), none before anyone has signed in, and every change is audited
  (`remoteService`). Off Windows it answers `supported: false` without running anything. Who may ask: the daemon only,
  for a person with Full access to its sandbox, as for the switches; never a tool, so no agent can put a UAC prompt in
  front of the person, and no switch gates it, since the switches already bound what people may do through it.
  (2026-11-23) The same service runs an agent's command as administrator (`run_command`'s `admin`, above), so setting
  it up once is also what lets an agent do administrator work later with no prompt at this computer.
  `uninstall` of this agent does not remove the service yet.

### Uninstall

`intentic-machine uninstall [--purge] [--delete-data]` ([`src/uninstall/`](src/uninstall/)). `ic uninstall` is the one
orchestrator of a whole-device uninstall and runs `--purge` here; the agent's own command is the same removal for a
person who runs it alone, and either way it never downloads anything.

- **No flag**: every sandbox link, every sync pairing and the login entry go, as they always have. The agent goes even
  from a device that hosts sandboxes; on Windows it keeps running while WSL distros are attached, to keep them running.
- **`--purge`**: everything of the agent leaves this environment, in this order:
  1. On Windows, each WSL distro in `machine.json` is purged through its own agent (`wsl.exe`, five minutes at most
     each; an agent older than `--purge` takes the plain uninstall, and the warning says how to finish), and the list
     is emptied, so nothing is left for the Windows side's agent to keep running for.
  2. On Linux and macOS the binary is renamed to `bin/intentic-machine.uninstalling` before anything stops the agent.
     The Windows side restarts a stopped distro agent a second later through a script that exits 64 when the binary is
     missing, and then drops that distro from its list, so a purged distro does not come back.
  3. The programs sandboxes started with `app_start` are stopped, from every sandbox's `runs/<sandbox>/apps.json`.
  4. The plain uninstall runs (links, pairings, the login entry). Mutagen is the agent's own copy in `bin/` or none: a
     missing copy skips the session steps instead of downloading one.
  5. Windows' start before sign-in is removed (Windows asks for permission), and the resident agent is stopped with its
     login entry whatever it still served.
  6. The agent's Mutagen daemon is stopped and the ssh include removed, in case the sync step stopped early.
  7. The keyring goes with askpass (`keyring uninstall`). Its protected service needs an administrator's yes. If it is
     declined, the service stays, and so do `bin/` and the PATH entry, so the purge can be run again to finish it.
  8. What the agents before this one left goes: the `intentic-host` and `intentic-sync-mirror` login entries,
     `~/.intentic/host` and `~/.intentic/sync`, their `~/.local/bin` links, and the `intentic-link-watch` timer.
  9. The PATH entry goes: `bin` out of the per-user PATH on Windows (`removeFromWindowsPathValue`, written back under
     the value's own kind), and the `~/.local/bin/intentic-machine` link where it points into `bin`.
  10. Lingering is turned off only where the agent turned it on. local-agent writes `linger-enabled` beside the agent's
      log the one time `loginctl enable-linger` changes it from off to on. Lingering the user had already stays.
  11. The files go: `~/.intentic/machine` and `~/.intentic/keyring` except the person's data, then each folder once
      empty, and `~/.intentic` once nothing is left in it. Everything else under `~/.intentic` is ic's and is never
      touched. On Windows the running agent is moved to `%TEMP%` first, and a hidden PowerShell removes what was still
      in use once this process has exited.
- (2026-12-09) **Each sandbox hears it is being left**, before its link goes ([`uninstall/leaving.ts`](src/uninstall/leaving.ts)):
  `POST /system/hosts/leaving` on that link's own token, saying what goes (`agent` for `uninstall` with or without
  `--purge`, `link` for `device uninstall`) and why. The why is `INTENTIC_UNINSTALL_BY` verbatim when set (`ic uninstall`
  sets it, and a purge passes it into each WSL distro's own purge), else "intentic-machine uninstall was run on this
  computer", with the program that ran it on Linux and macOS (Windows has no cheap way to read it). The sandbox tells its
  owner at once (its `hosts/away/`). Every link at once, three seconds at most: a sandbox that is down or slow is named in
  a note and never stops the uninstall, and sees the computer go offline instead.
- **The data that stays** without `--delete-data`: the keyring's `vault.json`, `keys.json` and `audit.jsonl*`;
  `machine/restore`; `machine/audit.jsonl*`; `machine/stacks`, the compose stacks `deploy_stack` put here, whose
  services keep running; and in `machine/trash` the folders `trash_file` made for files a sandbox moved aside on this
  device (named for the moment alone; the upkeep's own trash entries go). The narration says what stayed and why.
- **`--delete-data`** implies `--purge` and removes the data too.
- A step that does not finish is a warning with the command that finishes it by hand (`fix:` on its own line), and the
  verdict counts them. The run fails, exit 1, only when the agent is still running or its files could not be removed.

## Key files

- [src/commands.ts](src/commands.ts) — the CLI: `device`, `sync`, `keyring`, `sandbox`, `egress`, `remote`, `power`, `ci-fleet`, `run`, `status`, `doctor`, `upgrade`, `updates`, `uninstall`.
- [src/uninstall/purge.ts](src/uninstall/purge.ts) — `uninstall --purge`: the steps in `steps.ts`, the distros in `distros.ts`, the files in `sweep.ts`, every decision pure in `plan.ts`.
- [src/resident/resident.ts](src/resident/resident.ts) — the resident process that holds links, pairings and WSL distros; `supervision.ts` beside it starts and stops it through whatever restarts this environment's agent.
- [src/device/mcp.ts](src/device/mcp.ts) — every tool a sandbox can call on this device.
- [src/device/policy.ts](src/device/policy.ts) — scope checks and the file-root boundary.
- [src/sync/endpoint.ts](src/sync/endpoint.ts) — how a pairing reaches its sandbox: the tunnelled sshd (`tunnel.ts`), or Docker for a project on this machine.
- [src/sync/project/project-delivery.ts](src/sync/project/project-delivery.ts) — landed work written into a project folder (`deliverProject`).
- [src/sync/gone.ts](src/sync/gone.ts) — when a paired sandbox counts as gone; `gone-watch.ts` acts on it, `retire.ts` retires its pairings, `forget-command.ts` is `sync forget`.
- [src/sync/asleep.ts](src/sync/asleep.ts) — which paired sandboxes are asleep on this computer, so a pass asks them nothing until they wake.
- [src/environments/machine.ts](src/environments/machine.ts) — the Windows root and its WSL children.
- [src/environments/wsl-cache-drop.ts](src/environments/wsl-cache-drop.ts) — the WSL VM's file cache given back to Windows when Windows runs low; the decisions in `windows-memory.ts`.
- [src/upkeep/manifest.ts](src/upkeep/manifest.ts) — what the device upkeep finds and puts right; `reconcile.ts` runs it.
- [src/resident/watchdog.ts](src/resident/watchdog.ts) — the agent's own hang watchdog.
- [src/resident/memory-log.ts](src/resident/memory-log.ts) — the agent's own memory, read every ten minutes into `memory.jsonl`; `status` shows the newest.
- [src/resident/io-pool.ts](src/resident/io-pool.ts) — the I/O thread pool capped at 4 on Windows, before anything starts it.
- [src/resident/pause-cause.ts](src/resident/pause-cause.ts) — what a pause the watchdog saw was: a sleep, a freeze or the clock.
- [src/power/host-power.ts](src/power/host-power.ts) — what this computer's own power settings would do to work left running (the facts' `power`): Windows in `windows-reading.ts` and `windows-findings.ts`, Linux and macOS in `linux.ts` and `macos.ts`; `power stay-on` and `restore` decided in `writes.ts`, done in `apply.ts`, drawn in `power-command.ts`.
- [src/release/release-verify.ts](src/release/release-verify.ts) — a downloaded release binary checked against the release's signed `SHA256SUMS`.
- [src/device/egress/set-egress.ts](src/device/egress/set-egress.ts) — the `set-egress` op: a tightening as it comes, a loosening under the owner's passkey (`proof.ts`), checked against the pins in `pins.ts`; `follower.ts` keeps `ic sandbox egress --follow` running, `trust-command.ts` is `intentic-machine egress trust`.
- [src/ci-fleet/fleet-service.ts](src/ci-fleet/fleet-service.ts) — the root CI fleet service and its socket; `discover.ts` reads the runners, `units.ts` drives them, `register.ts` adds and removes them, `fleet-install.ts` sets the service up, and `keeper/`, `janitor/`, `prune/`, `slots/` and `memory/` are its rounds.
- [src/device/tools/native-apps/native-apps.ts](src/device/tools/native-apps/native-apps.ts) — the apps on this computer and the installs and removals of them: each platform's reading in `windows-apps.ts`, `linux-apps.ts` and `macos-apps.ts`, the package managers in `managers.ts`, the jobs in `app-jobs.ts`.
- [src/keyring/commands.ts](src/keyring/commands.ts) — `intentic-machine keyring …`; `service.ts` installs, starts, upgrades and removes intentic-keyring, `relay.ts` carries the sandbox's `keyring*` calls to its pipe.

## Commands

```sh
pnpm --filter @intentic/machine test
pnpm turbo run build --filter=./_devices/machine
node _devices/machine/dist/cli.js status
node _devices/machine/dist/cli.js doctor        # what the upkeep would do here; --fix does it
node _devices/machine/dist/cli.js power status  # what this computer's power settings would do to work left running
node _devices/machine/dist/cli.js ci-fleet status  # the CI runners here and what the fleet service last did
bash _tools/scripts/build/compile-agent.sh _devices/machine native /tmp/intentic-machine  # the shipped binary, for here
```

The released binaries (this agent's and intentic-keyring's, for five platforms) are compiled ahead of time by
[compile-agent.sh](../../_tools/scripts/build/compile-agent.sh): Bun turns the TypeScript into machine code instead of
shipping it beside its JIT, which on Windows halved the agent's memory and cut a `status` from 525 ms to 347 ms. Bun
cannot cross-compile machine code, so release.yml's `agent-binaries` job compiles each platform on a runner of that
platform and the Linux release job collects them; a build on any other computer bundles the JIT instead
(`bun build --compile --trim`) for the platforms it is not. ci.yml's `agents-aot` runs this package's tests compiled
the same way (`pnpm test --aot --disallow-code-generation-from-strings`).
