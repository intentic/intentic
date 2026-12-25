# Fix a sandbox that does not answer

Find out why a sandbox will not open, and get it running again. Your files stay through restarts and updates.

## Check in this order

1. Ask the sandbox. If this answers `"ok": true`, the sandbox is fine and the problem is your sign-in or access.

```bash
curl https://<your sandbox's address>/health
```

2. On the machine that runs it, check and repair. It asks before anything disruptive.

```bash
ic sandbox fix
```

3. Read its log. `<slug>` is the first part of the sandbox's address.

```bash
ic sandbox logs <slug>
```

`ic sandbox doctor` checks the same things as `fix` and changes nothing.

## What you see

| Message or sign | Do this |
| --- | --- |
| It has been silent for a while | Wake the machine, then run `ic sandbox fix`. |
| Its Docker container was deleted | Run `ic sandbox restore` within 7 days. |
| This sandbox belongs to another account | Ask its owner to give you access. |
| You're signed into Google as someone else | Press **Switch Google account**. |
| The session has expired | Press **Sign in again**. |
| The setup code no longer works | Codes last 30 minutes. Copy a fresh command from the app. |
| The awake hours are used up | Hosted only. They return on the 1st, or pick a bigger plan. |
| Worse since an update | [Roll back](updates.md). |
| Written by a newer intentic | Update again. |

## Windows setup

Check without changing anything:

```powershell
ic docker prepare --dry-run
```

| Message | Do this |
| --- | --- |
| Virtualization is switched off | Turn it on in the firmware (BIOS) settings. |
| Running inside a virtual machine | Turn on nested virtualization on the computer that contains it. |
| Needs at least 7 GiB of memory | Use another PC or a sandbox we run. |
| Too little free disk | Free at least 5 GB. |
| Antivirus is blocking `intentic-machine.exe` | Ask whoever manages it to allow the file, then press **Try again**. |

## Installer exit codes

The Microsoft Store shows an exit code when the silent Windows installer (`/S`) stops. The installer only puts the app on disk; the sandbox engine is set up later if you create a sandbox.

| Code | Means | Fix |
| --- | --- | --- |
| `0` | Installed. | Nothing. |
| `1` | Cancelled: you closed it, or declined a Windows prompt. | Run it again and accept the prompt. It installs for your user only and does not need administrator. |
| `2` | Install failed: usually low disk space, antivirus holding a file, or intentic already running. | Quit intentic from the tray and try again. |

## Still stuck

Ask on [Discord](https://discord.gg/3veuzYp32T) or [open an issue](https://github.com/intentic/intentic/issues) with the log.
