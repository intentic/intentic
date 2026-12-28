# slack

Connects Slack: a mention or a direct message starts an agent that answers in a thread.

The connection card holds the bot token and, for how Slack reaches the sandbox, an app-level token (Socket Mode) or a
signing secret (Request URLs). A skill teaches the agent Slack's Web API.

## Rules

- A hosted sandbox sleeps, and a socket sleeps with it. There Slack must send to a Request URL, which wakes the sandbox.
  [src/mode.ts](src/mode.ts) picks the way.
- [app-manifest.json](app-manifest.json), the card's setup link and [src/app-manifest.ts](src/app-manifest.ts) must say
  the same thing. A test holds them.
- Slack resends what is not acknowledged within three seconds. Acknowledge only once the message is kept.
- A file reaches the agent as its id, and the skill says how to open it. That takes the `files:read` scope: the owner of
  an app made without it is told once ([src/files-notice.ts](src/files-notice.ts)).
- Posts from the app itself never start an agent, and nothing it posts can ping `@channel`.
- The runnable gateway is only in the messaging image pack. The card is in every image.

## Key files

- [intentic-extension.json](intentic-extension.json): the card, the events, the template and the gateway process.
- [src/listener.ts](src/listener.ts): which messages are for the bot.
- [src/http.ts](src/http.ts): checking and reading Request URL calls.
- [src/reply.ts](src/reply.ts): how an answer looks in Slack.
- [src/client.ts](src/client.ts): connections and which errors stop retries.

## Commands

```sh
pnpm --filter @intentic/ext-slack build
pnpm --filter @intentic/ext-slack test
```
