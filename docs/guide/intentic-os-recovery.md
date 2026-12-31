# When Intentic OS breaks

Your files, sandboxes and settings are apart from the system: putting it back leaves them alone.

Before anything breaks, keep the **recovery key**. Without it, a disk this PC cannot open is lost.

1. Open **System settings ▸ System ▸ Recovery key ▸ Show**.
2. Scan the code with your phone. The [Intentic app](https://intentic.dev/phone) for Android keeps it, on that phone only. Or write it on paper.
3. Press Enter and type the group the PC asks for.

![Recovery escalates from automatic rollback to the recovery menu, then USB repair. Repair choice 1 keeps your files; choice 2 erases them.](intentic-os/recovery.svg)

## What went wrong

| | Do this |
| --- | --- |
| An update does not start, or shows no screen | Nothing. The version before comes back by itself. |
| The new version works badly | **System settings ▸ System ▸ Roll back**. It stays away. |
| The screen stays dark or unreadable | Open the recovery menu and start with the settings the PC came with. |
| It never gets as far as working | After three such starts the recovery menu opens by itself. |
| The disk is full, and no sandbox starts | Restart: some room is kept for that. Then delete files. |
| Only sandboxes fail | **System settings ▸ Sandboxes ▸ Repair** looks for the cause. |
| A blue screen says **Security Violation** | The PC forgot our key. [Confirm it again](intentic-os.md#with-secure-boot-on). |
| It does not start at all | Repair it from the stick. |

## The recovery menu

**System settings ▸ System ▸ Recovery menu** restarts into it. Without a screen, pick **Intentic OS recovery** in the PC's boot menu: F12, F9 or Esc as it starts.

It starts the other version, puts the screen settings aside, checks the disk, or gives the sandboxes a new container engine. Nothing in it deletes your files. After a new engine, connect each sandbox again from its page.

## Repair from the stick

1. Write the [newest image](https://intentic.dev/os/) to a USB stick, as [for an install](intentic-os.md).
2. Start the PC from the stick and pick the disk marked **Intentic OS and what you keep on it**.
3. Choose **1, Put the system on it again**. Number 2 erases everything.
4. Take the stick out. If asked, type the recovery key once.

## When the PC itself is broken

Put its disk into another PC. The recovery key opens it there, in any Linux.

A disk that dies takes everything with it but what was elsewhere: repositories online, a [sandbox backup](sandbox-backups.md) on another drive, a [browser backup](browser-backup.md).
