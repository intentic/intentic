# google-workspace

The Google Workspace connection: one card that gives the agent `gw`, a CLI for Gmail, Calendar, Drive, Docs, Sheets and Contacts, plus a watcher that wakes automations on new mail and upcoming meetings.

```mermaid
flowchart LR
    card["Google card<br/>Connect Google, own client<br/>or service account"] -->|"env per instance"| gw(["gw CLI<br/>bin/gw"])
    agent["Agent"] --> gw
    gw --> google["Google APIs"]
    watcher["watcher process<br/>node dist/gateway.js"] -->|"poll"| google
    watcher -->|"mail · event"| daemon["Daemon<br/>automations"]
```

- `gw` reaches the agent's PATH through `contributes.bin`. Its router picks the account, applies the read-only switch and formats failures once; each command in `src/services/` is only the API call and its output. Several accounts can be connected, and a company connection can act as anyone in the domain with `--as`. It keeps the agent-CLI contract: failures print to stdout (an agent drops stderr) with exit 2, and a flag no command reads is refused before anything runs rather than dropped.
- Three ways a card signs in. **Connect Google** (the default): a button on the card runs Google's consent on the platform's own OAuth client and puts the refresh token on the card; nobody makes a Cloud project or pastes a token. The client secret never leaves the platform, so `gw` and the watcher get each hour's access token from the daemon (`POST /capabilities/{id}/oauth-access`, through `@intentic/connector-runtime`), which trades the card's token at the platform. **Your own client** (Advanced): `gw auth login` runs the consent and stores the grant on the card through the daemon's `oauth-token` route rather than printing it. **Whole company**: a service account with domain-wide delegation.
- Read-only is enforced twice: the card asks Google for read scopes, and every command marked `writes` is refused by the router.
- Access tokens are cached per credential fingerprint in a `0600` file under the workspace runtime tree, since each `gw` call is a fresh process.
- The watcher polls because Gmail push needs a public endpoint the sandbox lacks. Mail follows Gmail's `history.list` cursor; calendar looks a short window ahead. A watermark file per connection means a restart neither replays the inbox nor skips mail. It runs only while an automation listens to `google`.
- The manifest ships a "Morning brief" automation template. The built tree ships in the `messaging` image pack; a core image has only the card.

- **Who decides a send.** The card declares what `gw` does out in the world (`commandActions`: sending and replying to mail, creating, changing or
  deleting events, uploading to Drive and sharing a file), so the command guard holds each to the owner's rule for it
  and records it in Activity, as it does the other senders' (2026-12-21: until then `gw mail send` was the one mail
  sender no rule reached). It reads the command as typed, so a send inside a script is not seen.

## Key files

- [src/cli.ts](src/cli.ts) — the `gw` router: account choice, write guard, error output.
- [src/cli/command.ts](src/cli/command.ts) — a subcommand as data: run, help and `writes`.
- [src/google/accounts.ts](src/google/accounts.ts) — connected accounts read from the per-instance env vars.
- [src/gateway.ts](src/gateway.ts) — the watcher process: one poller per connected account.
- [src/watch/poller.ts](src/watch/poller.ts) — Gmail history and calendar window polling.
- [intentic-extension.json](intentic-extension.json) — the card, listener events, watcher process and template.

## Commands

```sh
pnpm --filter @intentic/ext-google-workspace build   # tsc to dist/, which bin/gw and the watcher run
pnpm --filter @intentic/ext-google-workspace test
```
