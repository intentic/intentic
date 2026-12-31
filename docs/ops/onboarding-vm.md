# A PC nobody has used

A Windows 11 VM on omen that goes back to its first day whenever you ask, to try what a new user of Intentic goes through: WSL2, the restart, the engine, the first agent.

## Use it

In a terminal of the sandbox, or ask an agent to:

```sh
pnpm try:new-pc start            # a clean PC; its screen opens on the sandbox's desktop
pnpm try:new-pc start --keep     # goes on where the VM was left
pnpm try:new-pc status
pnpm try:new-pc stop             # or Ctrl+C where it runs
```

The sign-in is `tester`, password `onboarding`. Windows drops the screen when it restarts; it comes back by itself.

## What a session does

1. Starts the standby CI runners on radarsu-worker ([ci-runner.md](ci-runner.md)).
2. Pauses omen's CI workers. Each finishes its job first, which can take half an hour.
3. Clears WSL's file cache on omen for the memory the VM needs, puts the VM back and starts it.
4. At the end: VM off, omen's workers back, then the standby off.

A session ends by itself after four hours (`--hours`), also when the sandbox is gone.

## Good to know

- The VM has 10 GB of memory. `ic` refuses a PC under 7.
- To try the "cannot run here" screen, turn the VM off and run `Set-VMProcessor -VMName intentic-onboarding -ExposeVirtualizationExtensions $false` on omen.
- A VM cannot show "virtualization is off in the BIOS": `ic` sees that it is a VM and says something else.
- It is Windows Enterprise, not Home, and Remote Desktop is on. Otherwise it is as it comes.
- Installing WSL can fail with 403. Its installer asks GitHub for the newest version without an account, and GitHub answers one address 60 times an hour. The VM shares omen's, which is often used up; a session says so at its start, with the time it ends.
- Alt+F4 closes the viewer, not the window in the VM. It opens again by itself.

## Build it again

The evaluation runs out 90 days after the VM's first start. Then, on omen, in PowerShell 7 as administrator:

1. Download the ISO ([Microsoft](https://www.microsoft.com/en-us/evalcenter/download-windows-11-enterprise), 64-bit, en-US) to `~\intentic-onboarding\iso\windows-11-enterprise-eval-26h2-en-us.iso`.
2. In `~\intentic-onboarding\tool`: `./host.ps1 remove`, then `./host.ps1 build`, then `./host.ps1 start`.
3. Sign in once, wait until the desktop is quiet, sign out.
4. `./host.ps1 clean`.

The scripts are in `_tools/scripts/desktop/onboarding-vm/`. A session copies them to omen.
