# imap

The email connection for any mailbox: the agent's `imap` command reads and sends, and a watcher reports new mail.

The card takes a password or an OAuth2 sign-in, and optional SMTP settings for sending. For an Outlook mailbox with its
calendar and files, use [Microsoft 365](../microsoft-365).

## Rules

- The password and tokens live only in the extension's backend, never in the agent's environment. The `imap` command
  holds no credential.
- The owner's rules decide every send, and a send with no rule is held. A held send keeps the exact message, and it
  goes out only if that still matches after a person says yes.
- Never retry a refused login. Providers lock accounts, so the watcher stops until the card changes.

## Key files

- [src/server.ts](src/server.ts): the backend, its tools and the send.
- [src/cli.ts](src/cli.ts): the `imap` command.
- [src/request.ts](src/request.ts): what a read request may do with the login.
- [src/connection.ts](src/connection.ts): one watched account, from sign-in to idle.
- [intentic-extension.json](intentic-extension.json): the card, tools, watcher and template.

```sh
pnpm --filter @intentic/ext-imap build
pnpm --filter @intentic/ext-imap test
```
