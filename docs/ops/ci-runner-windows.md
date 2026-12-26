# The Windows CI runner

There is none now. A release's installer check and the `_devices` unit tests run on GitHub's own Windows machines, so nothing waits for one of ours.

A Windows machine of ours, labelled `windows-desktop`, adds what GitHub's cannot show: a real sandbox setup, an agent turn and Intentic's engine, every night.

## Set up

1. Install Git and PowerShell 7 (the MSI, not the Store package).
2. Run `ic docker prepare --dry-run` until it says `ready`. `ic docker prepare --yes` fixes what it can.
3. Get a token: GitHub Settings, Actions, Runners, New self-hosted runner.
4. From an elevated PowerShell:

   ```powershell
   ./setup-windows-runner.ps1 -Url https://github.com/intentic -Token <token> -AutoLogon -KeepAwake
   ```

   It ends with a `ready: listener in session ...` line.

5. Set the repository variable `WINDOWS_RUNNER=on`.

`-AutoLogon` stores the password in the registry. Use it and `-KeepAwake` only on a dedicated machine.

## Repair

- `node _tools/desktop-smoke-windows/dist/main.js doctor` names the fault and the fix.
- `./setup-windows-runner.ps1 -Repair` (elevated) restores the logon task.

## Good to know

- Do not run the runner as a service: a service has no desktop, and the tests read window titles.
- A sleeping, locked or signed-out machine fails or queues jobs.
- While it is away, delete `WINDOWS_RUNNER`. A job queued for a missing machine waits a day. That stopped every release from 2026-12-25 to 12-26.
- To publish when the installer check fails for a reason of its own, set `RELEASE_SKIP_WINDOWS_VERIFY` to that version and re-run the failed jobs.
- The variable `WINDOWS_AGENT_AUTH_VOLUME` names a Docker volume with an AI account signed in by hand. Without it the agent test is skipped.
- It shares the box with the Linux fleet ([ci-runner.md](ci-runner.md)), which pauses during a Windows run.
- A daily task, `windows-runner-prune.ps1 -Install`, clears old images and logs.
