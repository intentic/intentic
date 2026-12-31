# When a sandbox's computer is lost

Hear about it when a sandbox can't be reached, and run it on another computer from its newest backup.

## The message

When a sandbox that should be running has been unreachable for a few minutes, you get a notification on your phone and in your browsers. If none of them can be reached, you get a mail. It says whether its computer is gone too, or answers without the sandbox. When the sandbox is back, a second one says how long it was away.

You get nothing when

- you stopped the sandbox, or it is updating or restarting,
- its computer was shut down or put to sleep,
- the connection drops and comes back,
- the fault is ours.

To turn it off, open **Settings ▸ Notifications** and clear **Tell me when a sandbox can't be reached**.

## Choose a second computer

Do this while everything works. Both computers need to be connected, and the sandbox needs a [backup outside its computer](sandbox-backups.md).

1. Open the sandbox's **Overview**. Beside **If it's lost**, press **Choose a computer**.
2. Pick one. It reads the newest backup, and the page shows how old it is.
3. If it can't find the backups' folder, type the folder's path as that computer sees it.

The computer gets the backups' key. A server such as S3 or SFTP also needs its sign-in set on that computer.

## Take over

Nothing takes over by itself. Either

- open the message or the sandbox, and press **Let … take over**, or
- on the second computer, run `ic sandbox take-over`.

It waits until nothing was heard from the sandbox for 10 minutes. Then it restores the newest backup and runs at the same address. Work done after that backup is only on the first computer.

## When the first computer comes back

Its copy goes on standby and starts no work, so the sandbox never runs twice. With no network it waits until it can ask.

To go back, open **Overview**:

- To keep the work done since, [move the sandbox](move-sandbox.md) to the first computer.
- To use the copy the first computer still has, run `ic sandbox claim <name>` there.
