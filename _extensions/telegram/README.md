# telegram

Connects a Telegram bot: a mention, a reply or a private message starts an agent that answers in the chat.

A card holds the token from `@BotFather`, a skill teaches the agent the Bot API, and a gateway process asks Telegram for
new messages. No public address is needed while the sandbox is awake.

## Rules

- Telegram allows one reader per bot. A webhook or a second poller gets a 409, and the gateway gives up. It only ever
  removes a webhook it set itself.
- Before a hosted sandbox sleeps, the gateway points each bot at a wake door, and switches back on start. The door
  dispatches nothing: polling is the only way messages come in.
- Bots cannot read a chat's past. The history given to the agent is what this process saw, and a restart empties it.
- In a group the bot hears only mentions and replies until privacy mode is turned off in BotFather.

## Key files

- [src/gateway.ts](src/gateway.ts): the process.
- [src/client.ts](src/client.ts): polling and which errors are fatal.
- [src/wake.ts](src/wake.ts): webhooks around a hosted sleep.
- [src/server.ts](src/server.ts): the wake door.
- [src/threads.ts](src/threads.ts): which reply chain a message belongs to.
- [src/listener.ts](src/listener.ts): updates into events.

## Commands

```sh
pnpm --filter @intentic/ext-telegram build
pnpm --filter @intentic/ext-telegram test
```
