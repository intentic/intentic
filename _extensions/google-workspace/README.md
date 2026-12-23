# google-workspace

The Google connection: `gw`, a command for Gmail, Calendar, Drive, Docs, Sheets and Contacts, and a mail watcher.

A card signs in one of three ways: **Connect Google**, your own OAuth client, or a company service account. The watcher
polls for new mail and upcoming meetings, and runs only while an automation listens.

## Rules

- A command that changes something must be marked `writes`, or a read-only card will run it.
- Sends, event changes, uploads and shares are held to your guardrails by reading the typed command. A send made
  inside a script is not seen.
- `gw` prints failures to stdout and exits 2, since an agent drops stderr. A flag no command reads is refused.

## Key files

- [src/cli.ts](src/cli.ts): the `gw` router, account choice and write guard.
- [src/cli/command.ts](src/cli/command.ts): how a subcommand is declared.
- [src/google/accounts.ts](src/google/accounts.ts): the connected accounts.
- [src/watch/poller.ts](src/watch/poller.ts): mail and calendar polling.
- [intentic-extension.json](intentic-extension.json): the card, watcher and automation template.

```sh
pnpm --filter @intentic/ext-google-workspace build   # dist/, which bin/gw and the watcher run
pnpm --filter @intentic/ext-google-workspace test
```
