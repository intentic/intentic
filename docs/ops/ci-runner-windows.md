# The Windows CI runner

One Windows machine, labelled `windows-desktop`, installs and drives the Windows app in a signed-in desktop session. It also runs the `_devices` unit tests.

## Set up

1. Install Git and PowerShell 7 (the MSI, not the Store package).
2. Run `ic docker prepare --dry-run` until it says `ready`. `ic docker prepare --yes` fixes what it can.
3. Get a token: GitHub Settings, Actions, Runners, New self-hosted runner.
4. From an elevated PowerShell:

   ```powershell
   ./setup-windows-runner.ps1 -Url https://github.com/intentic -Token <token> -AutoLogon -KeepAwake
   ```

   It ends with a `ready: listener in session ...` line.

`-AutoLogon` stores the password in the registry. Use it and `-KeepAwake` only on a dedicated machine.

## Repair

- `node _tools/desktop-smoke-windows/dist/main.js doctor` names the fault and the fix.
- `./setup-windows-runner.ps1 -Repair` (elevated) restores the logon task.

## Good to know

- Do not run the runner as a service: a service has no desktop, and the tests read window titles.
- A sleeping, locked or signed-out machine fails or queues jobs.
- While it is away, set the repository variable `WINDOWS_UNIT_LANE=off`, and delete it afterwards. A queued release job otherwise holds every later release.
- With that switch on, a release is held. To publish without the Windows check, set `RELEASE_SKIP_WINDOWS_VERIFY` to that version and re-run the failed jobs.
- The variable `WINDOWS_AGENT_AUTH_VOLUME` names a Docker volume with an AI account signed in by hand. Without it the agent test is skipped.
- It shares the box with the Linux fleet ([ci-runner.md](ci-runner.md)), which pauses during a Windows run.
- A daily task, `windows-runner-prune.ps1 -Install`, clears old images and logs.
