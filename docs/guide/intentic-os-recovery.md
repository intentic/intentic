# When Intentic OS breaks

Putting the system back leaves your files, sandboxes and settings alone.

Before anything breaks, keep the **recovery key**. Without it, a disk this PC cannot open is lost.

1. Open **System settings ▸ System ▸ Recovery key ▸ Show**.
2. Scan the code with the [Intentic app](https://intentic.dev/phone) for Android, which keeps it on that phone only. Or write it down.
3. Press Enter and type the group the PC asks for.

![Recovery escalates from automatic rollback to the recovery menu, then USB repair. Repair choice 1 keeps your files; choice 2 erases them.](intentic-os/recovery.svg)

## What went wrong

| | Do this |
| --- | --- |
| An update does not start, or shows no screen | Nothing. The version before comes back by itself. |
| The new one works badly | **System settings ▸ System ▸ Revert**. It stays away. |
| The screen stays dark or unreadable | In the recovery menu, start with the original settings. |
| A TV stays black at 4K | Use an HDMI cable marked **Premium High Speed**. |
| It never gets as far as working | After three such starts the recovery menu opens. |
| The disk is full, and no sandbox starts | Restart: some room is kept for that. Then delete files. |
| Only sandboxes fail | **System settings ▸ Sandboxes ▸ Repair** looks for the cause. |
| A blue screen says **Security Violation** | The PC forgot our key. [Confirm it again](intentic-os.md#with-secure-boot-on). |
| It does not start at all | Repair it from the stick. |

## The recovery menu

**System settings ▸ System ▸ Recovery menu** restarts into it. Without a screen, pick **Intentic OS recovery** in the PC's boot menu: F12, F9 or Esc as it starts.

It starts the other version, resets the screen settings, checks the disk, or gives the sandboxes a new container engine. Nothing in it deletes your files. After a new engine, connect each sandbox again from its page.

## Repair from the stick

1. Write the [newest image](https://intentic.dev/os/) to a USB stick, as [for an install](intentic-os.md).
2. Start from the stick and pick the disk marked **Intentic OS and what you keep on it**. One that installs by itself: press Enter first.
3. Choose **1, Put the system on it again**. 2 erases everything.
4. Take the stick out. If asked, type the recovery key once.

## When the PC itself is broken

Put its disk into another PC. The recovery key opens it in any Linux.

A dead disk takes everything but what was elsewhere: repositories online, a [sandbox backup](sandbox-backups.md) on another drive, a [browser backup](browser-backup.md).
