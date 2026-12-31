# Back up your sandboxes

Keep encrypted copies of your sandboxes, so a mistake, a broken disk or a lost computer does not take your work.

1. Open **Devices**, pick the computer that runs your sandboxes, and go to **Backups**.
2. Turn on **Daily backups**. They are off until you do, as they take disk space.
3. Beside **Copy outside this computer**, press **Choose a place…** and give a folder on another drive or a network share.
4. Press **Save recovery kit…** and keep the file and its passphrase off this computer. On another computer, no backup opens without them.

## What is kept

- One backup a day for 7 days, then one a week for 4 weeks. Only what changed is stored again.
- Files, conversations and settings are in it. What can be made again, such as `node_modules` and caches, is not.
- A tenth of the disk stays free. As it fills up, the oldest backups go first.
- A backup much smaller than the one before, or with no workspace in it, never pushes out older ones. If you did delete that much, press **That's intended**.

## Go back to an earlier day

1. In **Backups**, press the sandbox.
2. Pick a day. You see what it holds.
3. Restore it into a new folder to look through, or over the sandbox. Over the sandbox, changes made since then are lost.

To have another computer take the sandbox over, see [when a sandbox's computer is lost](lost-computer.md).

On another computer, choose **Restore from a folder…**, open the recovery kit, and pick the sandboxes and their dates.

## How you know they work

Every week the computer reads back a part of what is stored, and restores a sample: it opens the database and compares some files. The page shows when, and what it found. It waits while the computer is busy.

You get a notification when

- a backup is damaged, or did not restore,
- the newest one looks wrong,
- the newest copy outside the computer is over 7 days old.

## In a terminal

| Command | Does |
| --- | --- |
| `ic sandbox backups <name>` | Lists its backups by date |
| `ic sandbox backup-outside <place>` | Sets where the copy outside goes |
| `ic sandbox backup-check <name>` | Reads back and tries a restore now |

A server, such as SFTP or S3, can be the place outside too. Set it with the command, as a [restic](https://restic.net) address.
