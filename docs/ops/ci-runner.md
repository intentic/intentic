# The CI runner fleet

Self-hosted runners on two machines run almost all CI, release and nightly jobs in containers: eight on omen (in WSL2) and four on z440 (Debian).

Most carry `intentic,desktop`. The `-light-` ones carry only `intentic-light` and take a pipeline's first two jobs.

## The fork boundary

The repository is public and the runners hold release credentials and the host's Docker socket, so a fork's code must never reach them. `workflow-policy.mjs` fails a job a fork could reach. To run CI on an outside change, read the diff, push the branch here and open the pull request from it.

## What a release reads

Release jobs mount the Docker volume `intentic-release-cache` at `/ci-cache`, so no branch build can write into what gets signed. Nothing trims it yet; remove it on an idle host if it grows.

## The token a checkout leaves behind

Workspaces persist between jobs. Every checkout sets `persist-credentials: false`, except where semantic-release pushes.

## Shared box

Containers cannot see each other, so test runs share a memory pool: `TEST_SLOTS: "16"`, sized for 26 GB. A smaller host sets `slots.usable` in `/etc/intentic-ci/fleet.json` (omen 8, z440 9).

The verify jobs ask for the label `intentic-heavy`, so they take turns. Only `radarsu-worker-1` has it. If no runner has it, they queue forever.

## Registering a runner

In the app: Pipelines, Runners, Add a runner.

The fleet service `intentic-ci-fleet` cleans up and keeps the disk. It never removes sandboxes or named volumes that are not CI's.

```sh
sudo intentic-machine ci-fleet install --user <account> [--prune]   # --prune: all of Docker is CI's
intentic-machine ci-fleet status
intentic-machine ci-fleet prune --dry-run
```

On Windows, then run `setup-wsl-fleet.ps1` (first time with `-Restart`) from PowerShell.

## A Linux host

```sh
sudo RUNNER_TOKEN=<token> ./setup-linux-runner.sh --name z440 --workers 3 --light 1 --user radarsu --test-slots 9
```

## When jobs sit queued

1. Check the Pipelines view or `ci-fleet status`.
2. On Windows: `setup-wsl-fleet.ps1 -Check`; the log is `%LOCALAPPDATA%\intentic\ci-fleet\fleet.log`.
3. `journalctl -u intentic-ci-fleet` has every cleanup pass.
4. `pnpm ci:audit --logs` groups recent failures.

No Docker in the WSL distro: restart Docker Desktop's WSL integration.

To resume workers a Windows smoke run paused:

```sh
wsl -d archlinux -u root -- bash _tools/scripts/ci/wsl-workers.sh resume
```

Scripts are in `_tools/scripts/ci/`.
