# google-workspace

The Google connection: `gw`, a command for Gmail, Calendar, Drive, Docs, Sheets and Contacts, and a mail watcher.

A card signs in one of three ways: **Connect Google**, your own OAuth client, or a company service account. The sign-in
stays in this extension's backend, and `gw` in the agent's shell only passes it the words typed and the files named. The
watcher polls for new mail and upcoming meetings, and runs only while an automation listens.

## Rules

- A command that changes something must be marked `writes`, or a read-only card will run it.
- Sends, event changes, uploads and shares ask your guardrails first, however the command was started. A held one waits
  in the approvals queue, and after a yes the backend sends exactly what was approved.
- A command declares what it changes as an action; one that calls Google's write routes itself skips the approval.
- Workspace files travel to and from the backend in pieces, so a file of any size works.
- `gw` prints failures to stdout and exits 2, since an agent drops stderr. A flag no command reads is refused.

## Key files

- [src/cli.ts](src/cli.ts): the `gw` in the shell: card choice, file transfer, printing.
- [src/server.ts](src/server.ts): the backend that holds the sign-in and runs a command.
- [src/cli/command.ts](src/cli/command.ts): how a subcommand is declared.
- [src/actions.ts](src/actions.ts): what asks the guardrails, and what is sent after a yes.
- [src/watch/poller.ts](src/watch/poller.ts): mail and calendar polling.
- [intentic-extension.json](intentic-extension.json): the card, backend, watcher and automation template.

```sh
pnpm --filter @intentic/ext-google-workspace build   # dist/, which bin/gw and the watcher run
pnpm --filter @intentic/ext-google-workspace test
```
