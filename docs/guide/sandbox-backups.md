# Back up your sandboxes

Keep a second copy of your sandboxes, so a broken disk or a lost computer does not take your work.

## Git is the first copy

Connect GitHub or GitLab. A hands-off sandbox sends each repository there as work is saved; otherwise you push. For the workspace itself, press **Publish** in **Sandbox ▸ Environment**. Then you are not asked for another copy.

| On git | Not on git |
| --- | --- |
| Your code and files | Conversations |
| Settings, skills, roles, automations | Passwords, keys and sign-ins |
| Tools you approved, Nix packages | Work not saved yet |
| The list of your repositories and connections | Files git ignores |

To build the sandbox again, connect the same account in a new one, then [bring in](sandbox-definitions.md) `.intentic/config/sandbox.toml` from the workspace's repository.

## Daily backups keep the rest

1. Open **Devices**, pick the computer that runs your sandboxes, and go to **Backups**.
2. Turn on **Daily backups**. They take disk space, so they start off.
3. For a copy of these too, press **Choose a place…** beside **Copy outside this computer**: another drive or a network share.
4. Press **Save recovery kit…** and keep the file and its passphrase off this computer. No other computer opens a backup without them.

They are encrypted: one a day for 7 days, then one a week for 4 weeks. A tenth of the disk stays free, and the oldest go first.

A backup much smaller than the last never pushes out older ones. If you did delete that much, press **That's intended**.

## Go back to an earlier day

1. In **Backups**, press the sandbox and pick a day.
2. Restore it into a new folder, or over the sandbox. Over the sandbox, changes made since then are lost.

On another computer, choose **Restore from a folder…** and open the recovery kit. To have that computer take the sandbox over, see [when a sandbox's computer is lost](lost-computer.md).

## How you know they work

Every week the computer tries a restore of a sample. You get a notification when

- a backup is damaged, or did not restore,
- the newest one looks wrong,
- the place you chose has had no new copy for 7 days.

## In a terminal

| Command | Does |
| --- | --- |
| `ic sandbox backups <name>` | Lists its backups |
| `ic sandbox backup-outside <place>` | Sets the place outside: a folder, or a [restic](https://restic.net) address such as SFTP or S3 |
| `ic sandbox backup-check <name>` | Reads back and tries a restore now |
