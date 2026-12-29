# Update a sandbox and roll back

Take a new release without losing your files, and go back to the version before if it is worse.

1. Open **Sandbox ▸ Overview**. The card says **Update available**, or **Update ready to apply** once it has downloaded.
2. Press **Update now**. On your own machine the restart takes about 30 seconds.
3. To go back, press **Having trouble?** on the card, then **Roll back**.

## What an update never breaks

- Your files, conversations and history stay, through updates and rollbacks.
- A change that takes away something developers build on is listed on the card. That update never installs by itself. The [changelog](https://intentic.dev/changelog/) marks it too.
- Stored files an update has to convert are copied aside first, and put back if the new version does not start.

How screens look, how features work inside and defaults you never set can change without a warning.

## With a tools change waiting

An approved change to the sandbox's installed tools goes in with the update. The **Environment** card is where those changes wait. **Update now** brings both in one restart, from Overview or from that card. A change you have not approved yet stays behind, and the update card says so.

## Automatic updates

With **Update automatically** on, a downloaded update installs when no agent is working and nobody is at the editor. A busy terminal, a scheduled run or an app open on your screen also makes it wait. So does a command an agent left running in the background and is waiting for, for up to a day. **Not now** and **Not today** put it off.

If your guardrails ask before **Restarting the sandbox**, every update waits for you.

## From a terminal

On the machine that runs the sandbox:

```bash
ic sandbox update <slug>
ic sandbox versions <slug>
ic sandbox rollback <slug>
ic sandbox rollback <slug> --to <version>
```

## Good to know

- A new version that does not start, or keeps failing in its first 24 hours, is swapped back by itself.
- A sandbox run by Docker Compose updates the Compose way: `docker compose pull && docker compose up -d`.
- A sandbox intentic hosts is restarted onto the new version by intentic.
- After a rollback, an older version may not read a file a newer one wrote. It leaves the file alone. Update again to read it.
