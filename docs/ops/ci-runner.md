# The CI runner fleet

Our own runners do the CI jobs that need a warm disk or the machine itself. GitHub's runners do the rest.

| Where | Jobs | Why |
| --- | --- | --- |
| GitHub's runners | `changes`, `preflight`, the verify lanes, the images, the CI images, a release's plan, images, agents, Windows installer check and `publish`, the Windows unit tests, CodeQL | They start well from nothing, or mostly move files to and from GitHub. The repository is public, so they are free, and twenty run at once. |
| The fleet | Every native and desktop build, browser and Postgres tests, the privileged suites, the platform deploy, nightlies | A cold cargo or Blood build takes twenty minutes, a warm one two. |

The fleet is ten runners:

| Computer | Workers | Light | Notes |
| --- | --- | --- | --- |
| omen, in WSL2 | 6 | 2 | |
| radarsu-server | 1 | 1 | 32 GB of memory but four cores: a job takes up to three times as long as on omen, and a second worker would slow both. So no heavy jobs. It also runs the platform's standby. |

Workers carry `intentic`. omen's also carry `desktop`, which every heavy job asks for: Blood, desktop and `ic` checks, `e2e-platform`, release builds. While omen is off those jobs wait. `setup-linux-runner.sh` gives both labels, so take `desktop` off a slow machine on GitHub.

**Standby:** `standby-1` and `standby-2` on radarsu-worker carry the same labels as omen's and are off. `pnpm try:new-pc` ([onboarding-vm.md](onboarding-vm.md)) starts them before it pauses omen and stops them after. By hand, on radarsu-worker: `~/ci-standby/standby-runners.sh start <minutes>`, `drain` or `status`. That computer also runs agents' work, so jobs are slower there. Its kernel is 6.8 and its Docker has no unnamed files (`O_TMPFILE`): a test cannot count on either. It has no fleet service, so nothing clears its `/ci-cache`.

The `-light-` ones carry only `intentic-light` and run `autofix`, which must push before main moves on.

Before you put a job on the fleet, ask whether it needs the warm disk. A job that would do as well on GitHub's runners takes a place from one that would not.

## How main's pushes queue

Main runs one set of checks at a time (`checks.yml`). A set that started always finishes. Of the pushes that arrive meanwhile only the newest runs next, so the others show as cancelled. Nothing is lost: each check compares with the last commit it passed at (`passed-bases.mjs`), so the next push answers for them too. Platform deploys queue the same way. Releases don't hold up the checks.

A pull request's newer push still cancels the older one.

## What GitHub's runners keep

They start empty, so CI saves what it needs in GitHub's cache, 10 GB for the whole repository:

- `verify-<lane>-…`: turbo results, type-check state and test timings of one verify lane. Main saves it after every run that built something.
- `quarantine-<lane>-…`: the lane's flaky tests.
- `pnpm-store-<arch>-<week>`: the packages. Main saves it once a week.
- `image-blood-…` holds netd, castd and castd-bench. `image-xvfb-…` holds patched Xvfb. Main pushes and releases keep separate entries for each architecture. A job reuses an entry only when its Docker inputs and build scripts match and the binaries pass their checksum checks. Both keys change weekly to pick up upstream package changes.

Deleting any of them is safe. The next run is slower, not wrong.

## What the fleet's runners keep

`/ci-cache` on each computer. Blood's compiled output is there once per compiler version and runner (`blood-<version>-<runner>-target`), because the next job empties the checkout. Without it `blood-check` takes ten minutes instead of six.

## The fork boundary

The repository is public and the runners hold release credentials and the host's Docker socket, so a fork's code must never reach them. `workflow-policy.mjs` fails a job a fork could reach. To run CI on an outside change, read the diff, push the branch here and open the pull request from it.

## What a release reads

Release jobs mount the Docker volume `intentic-release-cache` at `/ci-cache`, separate from branch builds. The release lock lets each job keep a Blood store by job name and compiler version across runners on that host. A job starts fresh if its store exceeds 5 GiB. Older compiler versions stay on disk until the volume is cleared on an idle host.

## The token a checkout leaves behind

Workspaces persist between jobs. Every checkout sets `persist-credentials: false`, except `publish` in `release.yml`, which pushes the tag and runs on a GitHub runner that is thrown away.

## Shared box

Containers cannot see each other, so test runs share a memory pool: `TEST_SLOTS: "16"`, sized for 26 GB. A smaller host sets `slots.usable` in `/etc/intentic-ci/fleet.json` (omen 8). On the fleet only a gate job waits for slots.

## Registering a runner

In the app: Pipelines, Runners, Add a runner.

The fleet service `intentic-ci-fleet` cleans up and keeps the disk. It never removes sandboxes, named volumes that are not CI's, or images a Compose stack on the host names, started or not.

```sh
sudo $(command -v intentic-machine) ci-fleet install --user <account> [--prune]   # --prune: all of Docker is CI's
intentic-machine ci-fleet status
intentic-machine ci-fleet prune --dry-run
```

On Windows, then run `setup-wsl-fleet.ps1` (first time with `-Restart`) from PowerShell.

## A Linux host

```sh
sudo RUNNER_TOKEN=<token> ./setup-linux-runner.sh --name z440 --workers 3 --light 1 --user radarsu --test-slots 9
```

## When jobs are slow

Check the network first. Every job downloads its container and its artifacts. From 2026-12-17 to 12-22 omen was on a slow Wi-Fi network and a release's `publish` took 72 minutes instead of 5. On omen, `netsh wlan show interfaces` names the network and its speed.

## When jobs sit queued

A run whose `checks` waits is in main's queue, behind the run before it. If that one is stuck, say because the fleet is off, cancel it and the newest push starts.

1. Check the Pipelines view or `ci-fleet status`.
2. On Windows: `setup-wsl-fleet.ps1 -Check`; the log is `%LOCALAPPDATA%\intentic\ci-fleet\fleet.log`.
3. `journalctl -u intentic-ci-fleet` has every cleanup pass.
4. `pnpm ci:audit --logs` groups recent failures.
5. A runner that is online but never busy has probably lost its labels: compare them on GitHub with the table above. Never take labels off because a disk is full. The fleet service holds a computer's runners while its disk is low, and lets them go by itself.

No Docker in the WSL distro: restart Docker Desktop's WSL integration.

To resume workers a Windows smoke run paused:

```sh
wsl -d archlinux -u root -- bash _tools/scripts/ci/wsl-workers.sh resume
```

Scripts are in `_tools/scripts/ci/`.
