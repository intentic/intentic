# Update a sandbox and roll back

Take a new release without losing your files, and go back if it is worse.

1. Open **Sandbox ▸ Overview**. The card says **Update available**, or **Update ready to apply** once it has downloaded.
2. Press **Update now**. Most take seconds and leave what you run alone. Others restart the whole sandbox, about 30 seconds.
3. To go back, press **Having trouble?** on the card, then **Roll back**.

## What an update never breaks

- Your files, conversations and history stay, through updates and rollbacks.
- A change that takes away something developers build on is on the card and in the [changelog](https://intentic.dev/changelog/). With an added extension or a control token, it waits for you.
- Stored files an update has to convert are copied aside first, and put back if the new version does not start.

Screens and defaults you never set can change without a warning.

## With a tools change waiting

An approved change to the installed tools waits on the **Environment** card and goes in with the update.

## Automatic updates

With **Update automatically** on, a downloaded update installs when no agent is working and nobody is at the editor. A busy terminal, a scheduled run, an open app or an agent's background command also holds it. **Not now** and **Not today** put it off.

If your guardrails ask before **Restarting the sandbox**, every update waits for you.

A cloud sandbox also updates while it sleeps, by the same rules and without using your hours. One with an added extension or a control token waits until it is awake.

## The page and the desktop app

These update themselves while you are away, the app only with no window open. A call, a running terminal or an unsaved file makes them wait. After a week, or for an urgent fix, a card asks you. To be asked every time, set **Account ▸ Notifications & voice ▸ Updates** to **As soon as they're out**.

## From a terminal on the sandbox's machine

```bash
ic sandbox update <slug>
ic sandbox versions <slug>
ic sandbox rollback <slug>
ic sandbox rollback <slug> --to <version>
```

## Good to know

- A new version that does not start, or keeps failing in its first 24 hours, is swapped back by itself.
- With Docker Compose, run `docker compose pull && docker compose up -d`.
- After a rollback, the older version leaves alone any file it cannot read. Update again to read it.
