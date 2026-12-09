# The CI runner fleet

Self-hosted GitHub Actions runners on two machines run almost every CI, release and nightly job inside containers on their host's Docker. Eight live in one WSL2 distribution on omen: six share the work and two are kept for the pipeline's first two jobs. Four more run natively on z440, a Debian box ([A Linux host](#a-linux-host)): three share the work and one takes the first two jobs. Each machine has its own Docker, `/ci-cache` and test-memory pool, so a job landing on z440 starts from z440's caches.

```mermaid
flowchart LR
    gh["GitHub Actions<br/>self-hosted, intentic"] --> fleet(["eight runner processes<br/>systemd units in WSL2"])
    fleet --> job["job container<br/>ci-base · ci-desktop"]
    job --> sock["host Docker<br/>/var/run/docker.sock"]
    job --> cache["/ci-cache<br/>pnpm · turbo · cargo"]
    job --> ws["persistent workspace<br/>clean: false"]
    task["Intentic CI Fleet task<br/>setup-wsl-fleet.ps1"] -.-> fleet
    task -.-> sock
```

- Six Linux instances on omen (`radarsu-worker-N`) and three on z440 (`z440-worker-N`) carry the labels `intentic` and `desktop`; jobs ask for `[self-hosted, intentic]` or `[self-hosted, intentic, desktop]`. Two more on omen (`radarsu-light-N`) and one on z440 (`z440-light-1`) carry only `intentic-light`, which only `changes` and `preflight` ask for. Those two jobs start every pipeline and take seconds, but on the shared runners they waited behind the previous push's long jobs, up to 7.5 minutes, and every other job of the push, including the ones whose start cancels a superseded push, waited with them. [`.github/actionlint.yaml`](../../.github/actionlint.yaml) declares the labels, so a job asking for one no runner carries fails the lint. The Windows machine carries only `windows-desktop` ([ci-runner-windows.md](ci-runner-windows.md)).
- Jobs run in `ghcr.io/intentic/ci-base` or `ci-desktop` and mount `/ci-cache` and, where they drive Docker, the host docker socket. `/ci-cache` sits on the same filesystem as the runners' work directories so pnpm can hard-link from its store.
- One job, `verify-machine`, starts its container `--privileged` with a tmpfs at `/history`: the worktree-isolation suites need `unshare --mount` and an overlay mount, as a sandbox has them. It needs nothing of the host beyond what Docker Desktop grants any privileged container, and a job mounting the docker socket already holds as much.
- Nothing inside a container can see that six jobs share the box. The test suites size their workers from a pool every job draws from: `TEST_SLOTS: "16"` one-GiB slots in `TEST_SLOTS_DIR: /ci-cache/test-slots`, held by flock ([`test-memory-pool.mjs`](../../_tools/scripts/lib/test-memory-pool.mjs)), set in `ci.yml`, `verify.yml` and nightly's `verify-clocks`. A run takes at most three quarters of what is free. The first `TEST_SLOTS_RESERVED: "6"` are only for the verify groups (`TEST_SLOTS_PRIORITY: gate` in `verify.yml`), whose suites the release and the platform deploy wait on, and nightly's `verify-clocks`, which gates nothing, holds at most `TEST_SLOTS_CAP: "6"`. A suite that wants three workers or more and finds less than half of them free waits up to `TEST_SLOTS_WAIT: "90"` seconds for room, then runs with what it holds, one worker at least. Without the band, the web suite once ran on one worker for 14.6 minutes instead of 4.3 on four. 16 is what a 26 GB WSL VM leaves after typechecks, builds and Docker: a host with less keeps the difference with `usable` (below). omen's VM has been `memory=22GB` since 2026-11-24, so its fleet keeps 4 slots for good (`"usable": 12`, set 2026-12-05): with all 16 open, two verify groups and the e2e jobs filled the 22 GB and the engine stopped answering three times in one night. The pool does not see the Intentic sandboxes on the same engine by itself, so the fleet service ([The fleet service](#the-fleet-service)) holds slots of it for them: every 15 seconds it measures what the containers labelled `dev.intentic.kind` (`sandbox`, `runner`) use and holds that many slots from slot 16 down, growing at once and shrinking only after two minutes of a lower need, never into the gate band. A host's floor (`--slots-usable N`) is held the same way, for good. What still sizes by division (the e2e tiers, `nightly.yml`) reads `CI_HOST_JOBS: "6"`, which [`test-workers.mjs`](../../_tools/scripts/verify/test-workers.mjs) divides memory by. Change it with the fleet.
- The web's vue-tsc keeps its build info in `/ci-cache/tsbuildinfo` (`TSBUILDINFO_SHARE_DIR`), so a check on any runner starts from the last passing one rather than from whatever push that runner last saw.
- CI-produced Turbo entries may use the standard remote named by repository `TURBO_API`/`TURBO_TEAM` variables and the `TURBO_TOKEN` secret. With any of them unset, only `/ci-cache/turbo` is used. Every Turbo invocation gives up on a remote request after 10 seconds (`TURBO_REMOTE_CACHE_TIMEOUT`) and on an artifact upload after 30 (`TURBO_REMOTE_CACHE_UPLOAD_TIMEOUT`, which turbo times separately), so a slow or unreachable remote falls back to execution. The verify graph also runs at most four cache operations at once (`--cache-workers=4`; turbo reads no environment variable for it), where every other invocation keeps turbo's ten. CI must never read directly from the sandbox-facing Turbo service, whose read set includes quarantined writes: sandbox results enter only through `import.mjs`, which validates them against CI's own hashes and accepts logs alone.
- A newer push supersedes the older one's measurement. Every job that only measures carries a per-job concurrency group with `cancel-in-progress`, so its copy for the older push stops when the newer push's starts; the jobs that publish or deploy carry none. A superseded push publishes nothing, because every publishing job requires its gates to have succeeded, and the push on top publishes instead.
- The host's Docker Desktop also runs the owner's sandboxes, so nothing here prunes a tagged image or a volume.
- Off the fleet: CodeQL, Scorecard, npm publish (provenance needs a GitHub-hosted builder), the arm64 sandbox image, the mobile builds, the engines bump and the hourly release flush.
- A failing commit still costs a whole pipeline. Every verification job in `ci.yml` runs whatever preflight concluded, so one run reports everything wrong with a commit, and only the jobs that push or deploy wait on proofs. A failing commit builds no image: the next push whose gates pass builds and boots it in `images` (or the release does) before any tag moves. `images-dry`, which built and booted one for a failing push, was removed in November 2026: it ran only on pushes that were already red, and over 79 runs its failures were those gates' own errors again or buildkit running out of memory.

- A green push to main releases at most once per `RELEASE_MIN_INTERVAL_MINUTES` (a repository variable; 180 when unset, `0` releases every green push). Inside the interval `release.yml`'s plan job holds the release with a `Release held` notice, the run publishes `latest` through `images`, and the commits ride the next release. [`release-flush.yml`](../../.github/workflows/release-flush.yml) checks hourly on a GitHub-hosted runner and dispatches CI at main once a held head's interval is over and no push has come since ([`release-flush.mjs`](../../_tools/scripts/release/release-flush.mjs)). Before the interval every green push released: 179 attempts from 2026-10-16 to 11-23, 30% of the pipeline's job-minutes, each also pausing omen's six workers for the Windows smoke.

Dispatch `CI` on a repair branch with `desktop_smoke` or `windows_smoke` to verify installers on their runners.
`platform_image_smoke` builds and pushes the web image as `ci-<run-id>-<attempt>`, without updating `latest`,
commit or content tags, and without deploying. It runs the same release script with its content shortcut disabled,
so an existing image cannot turn a registry-push check into a retag. Desktop downloads retry DNS failures within
a bounded budget; AppImage tools are checksum-verified and cached before bundling.

Release artifact downloads, including Windows smoke verification, use
[`download-artifact-retry`](../../.github/actions/download-artifact-retry/action.yml): up to three attempts,
with 15- and 45-second delays. This also retries metadata and signed-URL requests, so a connection reset before
the transfer does not discard completed builds. The final failure still stops the job, and the upstream action's
digest verification remains enabled.

The machine lane's pinned canonical-template fetch retries DNS and connection failures up to five times,
with 2-, 4-, 8- and 16-second delays. Other failures stop immediately; an exhausted retry budget still fails
the job before the suites run.

## The fork boundary

The repository is public and the runners hold release credentials, a shared cache and the host docker socket, so a fork's code must never reach them.

- In `ci.yml`, the two DAG roots (`changes`, `preflight`) skip a pull request whose head repository is not this one; every other job hangs off a root or runs only on main. [`workflow-policy.mjs`](../../_tools/checks/workflow-policy.mjs) fails any job a fork could reach.
- The repository setting that requires approval for all outside contributors covers a fork that edits the workflow file itself.
- To run CI on an outside contribution, read the diff, push the branch here and open the pull request from it.

## What a release reads

A branch's pull request runs on the same runners as the release, with `/ci-cache` mounted read-write, so a pnpm store, turbo cache, cargo registry or retained workspace it wrote would be built into what the release signs. `release.yml`'s fleet jobs and `ci.yml`'s `images` and `images-platform` mount the docker volume `intentic-release-cache` at `/ci-cache` instead (Docker creates it on first use, so the first release on a host builds cold), read no turbo remote cache, and start by emptying their workspace and `$HOME`. That closes the path for pull-request code without the docker socket. A pull-request job that holds the socket (`preflight`, `e2e-platform`, the desktop checks) can still reach any volume and the host; closing that takes release runners no pull request lands on (their own labels, or a runner group allowed only main's workflows).

## The token a checkout leaves behind

Workspaces persist between jobs, so a token written into `.git/config` outlives its job. Every checkout sets `persist-credentials: false` except the two in `release.yml` that run semantic-release; zizmor's `artipacked` rule fails any other.

## Keeping it bounded

Runners are not ephemeral. Fleet checkouts use `clean: false` to keep `node_modules` warm, and a job that stages build outputs first runs [`prepare-workspace`](../../.github/actions/prepare-workspace/action.yml), which removes everything but an allowlist of caches. Each store that outlives a job has an owner:

| Store | What bounds it |
| --- | --- |
| each runner's `_temp`, including the job's `$HOME` | the janitor, while that runner is idle; it keeps the `_github_home` and `_github_workflow` folders themselves, which a job container mounts, and hands either back to the runner's account if Docker made it as root (a runner that cannot write `_github_workflow/event.json` fails every job in seconds) |
| each runner's `_diag` (its logs, and step-log `pages/` and `blocks/` it never uploaded) | the janitor, after 14 days |
| superseded runner versions (`bin.<version>`, `externals.<version>`) and `actions-work-N/_update` | the janitor, while that runner is idle: every version the `bin`/`externals` links no longer point at, and an update download a day old |
| `actions-work-N/.pnpm-store` | the janitor, above 6 GB |
| each runner checkout's `.git` (`actions/checkout` sets `gc.auto=0`, and every shallow fetch adds a pack) | the janitor, while that runner is idle: `git gc --prune=now` once it holds more than 50 packs, with the runner's service stopped for the 20 seconds it takes |
| `/ci-cache/turbo` | age sweep in the `pnpm-setup` action; the janitor above 10 GB |
| `/ci-cache/pnpm-metadata` | 14-day age sweep in `pnpm-setup`; pnpm's successful lockfile/policy verification records survive jobs here |
| `/ci-cache/test-timings` | [`timings.ts`](../../_tools/testing/src/timings.ts) keeps the 24 newest histories per package and test kind, each written once by Bun; filtered runs merge earlier file timings rather than forgetting them |
| `/ci-cache/quarantine` | [`quarantine.mjs`](../../_tools/scripts/verify/quarantine.mjs): at most 50 listed tests, each expiring after 14 days, and pending main failures forgotten after the same |
| each fleet checkout's `.turbo/runs` | verify's cache report, once it has read the run's summary |
| `/ci-cache/turbo-sandbox` | the [turbo-cache](../../_tools/turbo-cache) server's own 14-day sweep; the janitor above 15 GB |
| `/ci-cache/*-target` | the janitor, above 20 GB each or after 14 days without a build, and the least recently built first once they add up to 60 GB |
| `/ci-cache/onboarding-docker` | the janitor, above 30 GB |
| `/ci-cache/pnpm-store`, `/ci-cache/cargo` | the janitor, above 20 GB |
| any other `/ci-cache` entry (`xwin`, `ms-playwright`, ...) | the janitor, above 15 GB |
| docker volume `intentic-release-cache` (the release's `/ci-cache`) | its turbo and pnpm metadata by `pnpm-setup`'s age sweep; nothing else yet, so `docker volume rm intentic-release-cache` on an idle host when it grows |
| buildx builder `intentic-cache` | age sweep in `publish-images.sh`; the janitor keeps 25 GB |
| dangling images | `docker image prune` in `nightly.yml` |
| a drill's throwaway Docker host (`lib/dind-host.sh`) and its anonymous `/var/lib/docker` volume, 8 GB each | the drill's own trap, `docker rm -fv`; the hourly guard removes any anonymous volume left unused |
| host disk | the fleet task prunes build cache under `-LowDiskGb`; the fleet service's keeper stops idle runners under its floor (below) |

The janitor is a round of the fleet service ([`ci-fleet/janitor/`](../../_devices/machine/src/ci-fleet/janitor), ported rule for rule from `fleet-janitor.sh`, which it replaced on 2026-11-24), hourly. It runs as root because job containers write as root, and the runner, which runs as the distro user, cannot empty `_temp` after them. It removes a runner's leftovers only while that runner has no job, and shared `/ci-cache` directories only while no runner has one. `journalctl -u intentic-ci-fleet` has every pass, `intentic-machine ci-fleet status` and the Pipelines view's Runners section show the last one, and `intentic-machine ci-fleet janitor --dry-run` reports a pass without removing anything. Its thresholds are the `janitor` section of `/etc/intentic-ci/fleet.json`, under the names the script's environment used. It is updated with the agent: the service follows the agent's version through a signed release, so a change merged to `main` reaches a host with the next agent release rather than within the hour, and never unsigned. A host still on the old `intentic-ci-janitor.timer` keeps running its installed copy until the service is installed there: the copy's self-update finds nothing on `main` and runs as installed.

What the janitor frees goes back to Windows through the host's maintenance task (below). When one pass frees 40 GB or more it also writes `/var/lib/intentic-ci/compact-requested`, which matters only while a disk is not sparse.

## Keeping the WSL disks small

A VHDX grows when the guest writes and does not shrink when it deletes, so on a host that is not looked after the CI distro's `ext4.vhdx` and Docker Desktop's `docker_data.vhdx` end up at the high-water mark of everything CI ever held, and C: fills. On omen that has run C: down to 48 GB free three times since September. [`wsl-maintenance.ps1`](../../_tools/scripts/ci/wsl-maintenance.ps1) keeps both disks at what they hold:

- **Sparse disks.** Both VHDX files are NTFS sparse files, so a TRIM from the guest punches a hole in the file and the space is back on C: at once, with no downtime. The distro's root is mounted with `discard`, and the task runs `fstrim` in the distro and, through a privileged `alpine:3` container, on Docker's data disk every hour. WSL 3.0.2 made sparse VHDs available again, labelled experimental (2.5.6 to 3.0.1 hid them behind `--allow-unsafe` after ext4 corruption reports). A disk that is not sparse, a new distro or a Docker disk recreated by a reset, is converted in its next compaction window.
- **Compaction only as a fallback.** Stopping Docker Desktop, `wsl --shutdown` and diskpart's `compact vdisk` take WSL down for about 10 minutes and fail every job in flight. The task does it only for a disk that is not sparse and holds 50 GB of freed space, only while no runner has a job, between 01:00 and 07:00, and at most once in 20 hours. Below 80 GB free on C: the hours rule is lifted.
- **Docker pruned by age, by count and by size.** Images wait while any runner has a job, unless C: is low (the aggressive and panic levels prune them regardless): `--filter until=` reads when an image was built, so one a job pulled a second ago would go before its container is made. Daily: stopped containers older than a day, release images (`ghcr.io/intentic/*`) beyond the newest three of each repository, unused images older than 48 hours, build cache above 20 GB per builder, unused volumes. Hourly once Docker's disk holds more than 120 GB: the same release images, unused images older than a day, and unused volumes. The release images go by count because a release lands every few hours and a sandbox image is about 12 GB: by age alone they never qualified, and the disk stayed over its budget with every hourly prune freeing nothing (2026-10-18). A tag is removed only when no container is made from its image. Every hourly pass also removes unused anonymous volumes, whatever docker's size, and the swap disk a crashed or killed WSL VM left in `%TEMP%\<guid>\swap.vhdx` (up to `swap=`, 16 GB on omen; one nobody has open). Below 50 GB free on C:, everything unused. Intentic sandboxes and runners are never touched: no container carrying the `dev.intentic.kind` label (`sandbox` or `runner`), and no `intentic-*` volume outside `-Mode panic`.

Two scheduled tasks run it elevated as the user who owns the distros: "WSL Docker Space Guard" hourly at :20 (`-Mode guard`) and "WSL Docker Maintenance" daily at 05:30 (`-Mode routine`). Every pass logs to `C:\ProgramData\wsl-maintenance\maintenance.log`, including a line per disk with its size on C: and what it holds inside. Each run first fetches `main`'s copy from raw.githubusercontent.com and, when it differs and parses, installs it, keeps the old one beside it as `wsl-maintenance.ps1.bak-<date>` and starts over as the new one: a change merged to `main` reaches omen within the hour. `-SelfUpdateUrl ''` turns that off. The folder is admin-only, so the first install, or one by hand, is from an elevated PowerShell:

```powershell
Copy-Item C:\ProgramData\wsl-maintenance\wsl-maintenance.ps1 C:\ProgramData\wsl-maintenance\wsl-maintenance.ps1.bak-$(Get-Date -Format yyyyMMdd)
Copy-Item <checkout>\_tools\scripts\ci\wsl-maintenance.ps1 C:\ProgramData\wsl-maintenance\
```

`fsutil sparse queryflag <file>` says whether a disk is sparse. `-NoSparse` stops the task converting disks; `wsl --manage <distro> --set-sparse false` and `fsutil sparse setflag <file> 0`, with WSL shut down, turn a disk back.

## The fleet service

`intentic-ci-fleet.service` is the machine agent's root service for a host's runners ([`_devices/machine/src/ci-fleet/`](../../_devices/machine/src/ci-fleet), its README entry says how it works). It is the agent binary from a root-owned copy in `/usr/local/lib/intentic-ci`, downloaded from the agent's release and checked against its signed `SHA256SUMS`, and it replaces the janitor and prune timers and the static slot holder with one process. Its rounds: the keeper (a runner unit that is down and not held down on purpose is started every minute, with a wait doubling from 10 minutes to 4 hours after starts that did not bring it back), drains, the janitor, the host prune (native hosts only) and the slot holder. The person's agent reads the runners itself and asks the service over `/run/intentic-ci/fleet.sock` for anything needing root, which is how the Pipelines view's Runners section starts, stops, drains, restarts, registers and removes them. A runner stopped or drained from there stays down, and the keeper leaves it, until it is started from there again; a runner `wsl-workers.sh` paused for a Windows smoke job reads as held for it. The keeper also holds the fleet off a nearly full drive (since 2026-12-05, after omen's C: reached 0 bytes free and took Docker Desktop and every runner with it). It reads the drive the runners' work lands on, which inside WSL is the Windows drive C: through `/mnt/c`, not the distro's own disk (a virtual 1 TB one kept on C:, which read 752 GB free that day), and `/` on a native host. Under its floor, 5% of the drive and never under 25 GB, it stops every idle runner so none takes a new job, stops a busy one once its job ends, and starts none; it starts them again once twice the floor is free. Each change is one line in the service's journal and the keeper's pass. While the hold stands the keeper writes `/run/intentic-ci/disk-held`, and `setup-wsl-fleet.ps1`'s reconciler, which starts runner units while the service is down, leaves them stopped too. `keeper.disk` in `/etc/intentic-ci/fleet.json` names another drive, moves the floor or switches it off. Every round the keeper also stops a job container left running after its job (since 2026-12-09): a job's runner removes its container as the job ends, and when the engine is not answering then, the container and everything in it go on running. On omen two cancelled verify jobs' containers held 17.5 GB and the CPU (load 228) for two hours, so the next run's verify jobs starved past their timeout and left theirs behind too. A running container named as a job container (`<job guid>_<image>_<6 hex>`) that bind-mounts a runner's folder, on two rounds in a row with no Runner.Worker under that folder, is stopped with `docker container stop -t 10`, and the prune or `wsl-maintenance.ps1` removes it a day later.

```sh
sudo intentic-machine ci-fleet install --user <the agent's account> [--prune] [--slots-usable N]
intentic-machine ci-fleet status          # the runners, the service, its last passes
sudo intentic-machine ci-fleet uninstall  # the runners run on; the old timers stay disabled
```

`setup-wsl-fleet.ps1` and `setup-linux-runner.sh` run the install for you. A runner folder whose `.service` names a unit systemd no longer has reads as `not-installed`: nothing can start it until it is registered again (z440's four read so on 2026-11-24).

## Registering a runner

From the Pipelines view: Runners, then Add a runner on the computer, with a name and labels. The sandbox mints the registration token through its GitHub connection (admin on the repository), and the fleet service downloads the runner release the host's runners already run, checks its SHA-256 against the release notes, and runs `config.sh` and `svc.sh` as the runners' account in `~/actions-runner-<name>`. By hand, the steps it takes:

1. In the distro, create `/ci-cache` and turn on Docker Desktop's WSL integration for the distro.
2. Settings > Actions > Runners > New self-hosted runner (Linux x64) gives a token. In a new directory per instance (`~/actions-runner-<n>`, which the janitor's glob covers): `./config.sh --url https://github.com/intentic/intentic --token <token> --name <host>-<n> --labels intentic,desktop --unattended`. A light-lane instance is `--name <host>-light-<n> --labels intentic-light`, nothing else: a runner that also carried `intentic` would be handed any job and be busy when a pipeline's first job needs it.
3. `sudo ./svc.sh install && sudo ./svc.sh start`.
4. On Windows, from an ordinary PowerShell, run [`setup-wsl-fleet.ps1`](../../_tools/scripts/ci/setup-wsl-fleet.ps1). The first time add `-Restart`, which applies `vmIdleTimeout=-1`. It also points each runner's `.env` at the job-started hook (`ACTIONS_RUNNER_HOOK_JOB_STARTED`) and restarts that runner once it is idle.

## A Linux host

A machine running Debian or Ubuntu natively takes runners with [`setup-linux-runner.sh`](../../_tools/scripts/ci/setup-linux-runner.sh), run as root. It installs Docker Engine from download.docker.com, creates `/ci-cache`, registers the instances as systemd services under one account, and installs the fleet service with its host prune (`ci-fleet install --prune`), finding the agent in the runner account's home or root's. If its `daemon.json` changes while a job is running, docker is restarted at the next prune pass with no job running. Re-running it changes nothing that is already in place, so it doubles as the repair. A new instance needs a registration token (Settings > Actions > Runners, or `POST /repos/intentic/intentic/actions/runners/registration-token`):

```sh
sudo RUNNER_TOKEN=<token> ./setup-linux-runner.sh --name z440 --workers 3 --light 1 --user radarsu --test-slots 9
```

A native host differs from the WSL fleet in three ways:

- **No Windows tasks.** Docker is a systemd service, so the docker watchdog and the job-started hook are not needed. Where `wsl-maintenance.ps1` keeps omen's Docker small, two things do it here:
  - `/etc/docker/daemon.json` caps what grows continuously. Each container's log rotates at 20 MB × 3. The default builder's cache stays under 40 GB, and dockerd prunes it further once less than 100 GB is free. `live-restore` keeps job containers running through a docker upgrade.
  - The fleet service's host prune ([`ci-fleet/prune/`](../../_devices/machine/src/ci-fleet/prune), ported rule for rule from `linux-host-prune.sh` on 2026-11-24), every 15 minutes. Every pass removes stopped containers and unused networks older than a day, runner `_diag` logs older than 14 days and superseded runner tarballs. Untagged images, build cache above 40 GB, unused tagged images older than two days and unused anonymous volumes (of the named ones, only testcontainers') go only in a pass with no job running: a job pulls its image a moment before it creates the container, and on the containerd image store an image still being pulled is untagged, so pruning untagged images mid-pull took the pull's lease and failed release 1.398.1's smoke (2026-11-05). A host busy for 24 hours straight gets that pass anyway. Images and build cache also wait while containerd is writing an image for anyone (`ctr -n moby content active`): "no job" says nothing about a sandbox move or a Komodo build, and an idle pass took the lease of a sandbox move's image load on z440 (2026-11-17). Once `/` is 80% full, a pass runs at once, removes every unused image and all build cache, and starts the janitor if that was not enough. Its passes are in the service's journal and status. The host may also run long-lived deployments (z440 runs Komodo stacks and Intentic sandboxes), so a container of a compose project or one carrying `dev.intentic.kind` is never removed, stopped or asleep, and neither is a compose project's network or any other named volume. Until 2026-11-17 the stopped-container prune took any container created a day ago and `volume prune -a` then took its volumes: z440 lost a Komodo-run sandbox the keeper had put to sleep and the auto-translate stack's data that way.
- **A smaller test-memory pool.** Every workflow sets `TEST_SLOTS: "16"`, which is sized for a 26 GB VM. `--test-slots N` installs the fleet service with `--slots-usable N`, whose slot holder keeps the flocks on slots N+1 to 16 for good (where `intentic-ci-test-slots.service` did until 2026-11-24), so jobs on this host can take only the first N. The gate band (slots 1 to 6) stays whole. z440 has 15 GB of RAM and keeps 9; omen's 22 GB VM keeps 12. On a host already installed, the same setting is `slots.usable` in `/etc/intentic-ci/fleet.json`, read when the fleet service starts.
- **Cold caches.** `/ci-cache` is per machine. The first jobs on a new host build turbo, cargo and tsbuildinfo from scratch.

z440 (`radarsu-ops-01`, 192.168.0.227: 8 cores, 15 GB RAM, 15 GB swap, 922 GB on `/`) runs `z440-worker-1..3` and `z440-light-1` from `~radarsu/actions-runner-*`. `intentic-machine ci-fleet status` (or `systemctl list-units 'actions.runner.*' 'intentic-ci-*'`) lists them, and `journalctl -u intentic-ci-fleet` has every pass. The journal is capped at 2 GB.

## When jobs sit queued

1. The Pipelines view's Runners section, or `intentic-machine ci-fleet status` on the host, says which runners are down, held, draining or not installed.
1. `setup-wsl-fleet.ps1 -Check` reports the engine, the distro, the units and the disk without changing anything; `%LOCALAPPDATA%\intentic\ci-fleet\fleet.log` has every pass.
2. `pnpm ci:audit --logs` groups recent failures by step and marks runner-side steps as infra.

## When docker is missing in the distro

Docker Desktop's WSL integration puts `/var/run/docker.sock` into the distro. After a Docker Desktop restart it can fail on a distro that is still booting ("setup groups"), and then it waits for someone to click "Restart the WSL integration" while the engine keeps answering on Windows.

- Each pass of the fleet task asks docker inside the distro, as the runners' user. When no daemon answers there and the engine answers on Windows, it runs `docker desktop restart`, at most once every 10 minutes and only while no job is working. The distro and its runners stay up.
- A job that lands in the meantime waits in its job-started hook (`/usr/local/lib/intentic-ci/wait-for-docker.sh`) for up to 10 minutes. It fails only if docker is still missing after that, with an error naming the machine. A job waiting there does not count as working.

## While the disks are being compacted

A compaction (see [Keeping the WSL disks small](#keeping-the-wsl-disks-small)) stops Docker Desktop, runs `wsl --shutdown` and compacts each VHDX that is not sparse, and diskpart can compact a file only while nothing has it open.

- The fleet task skips its whole pass while that run's lock (`C:\ProgramData\wsl-maintenance\.lock`) exists, and logs one line saying so. Each pass would otherwise boot the distro or restart Docker Desktop under the compaction. It ignores a lock older than 3 hours, or one whose PowerShell is gone. `-MaintenanceLock ''` turns the skip off.
- The intentic device agent does not boot a distro that WSL stopped. Its session starts again once something else starts the distro, or after 5 minutes.
