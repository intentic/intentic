# Move a sandbox to another machine

Carry one sandbox, with its files, conversations, credentials and keys, from one of your machines to another.

You need Full access, which makes you a maintainer. Both machines must be connected, up to date and have **Manage sandboxes on this device** turned on.

1. Open **Devices ▸ Placement**. Each machine has a column of its sandboxes.
2. Drag the sandbox to another column, or press **Move to…** and pick a machine.
3. Read how much will copy and how long it will be offline.
4. Under **When it stops**, pick **When idle** or **Now**.
5. Press **Move it**.

The files copy while the sandbox keeps running. Then it stops, sends what changed, and starts on the other machine at the same address.

An agent can do the same from another sandbox. It asks you first:

```bash
sandboxes move <name> --to <computer> --why "it stays on at night"
```

Add `--manager compose` to run it with Docker Compose on the new machine.

## Good to know

- The old machine keeps a stopped copy for 7 days. Within that time **Move back to** sends only what changed.
- If the move fails before the new copy is up, the old one starts again.
- If the connection broke at the very end, the old copy stays stopped. Check the new machine first. If nothing runs there, start the old one with `ic sandbox start <name>`.
- **Move all to…** on a column empties a machine before you reinstall or retire it.
- A sandbox can't move itself with the command. It can from the Devices page, if the two machines reach each other directly.
