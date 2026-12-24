# microsoft-365

The Microsoft 365 connection: `m365`, a command for Outlook mail, calendar and OneDrive or SharePoint files.

An office registers its own app in Entra ID, types its two ids on the card and signs in with a short code. The card's
own steps say how. A watcher polls the inbox while an automation listens.

## Rules

- The refresh token reaches only this extension's backend, never the agent's environment.
- Sending mail, changing meetings and uploading files follow your guardrails. When one is held, the backend keeps the
  exact request and sends only that after a yes. Saving a draft is never held.
- A read-only card asks Microsoft for read permissions only, and the backend refuses writes.
- Each cloud pairs one sign-in host with one Graph host. Never send a token to another cloud's.
- Uploads stop at 4 MiB.
- If Conditional Access blocks the device-code sign-in, a tenant administrator has to allow it for the app.

## Key files

- [intentic-extension.json](intentic-extension.json): the card, its setup steps and tools.
- [src/server.ts](src/server.ts): the backend that holds the sign-in.
- [src/commands.ts](src/commands.ts): the command line.
- [src/actions.ts](src/actions.ts): what asks the guardrails, and what is sent after a yes.
- [src/auth.ts](src/auth.ts): sign-in, refresh and rotation.

```sh
pnpm --filter @intentic/ext-microsoft-365 build
pnpm --filter @intentic/ext-microsoft-365 test   # Microsoft is mocked
```
