# discord

Connects Discord: a mention or a direct message starts an agent that answers in a thread, and voice calls can start
automations.

A card holds the bot token, a skill teaches the agent Discord's REST API, and a gateway process holds the connections.
Posts you approve for Discord are published by the extension's backend.

## Rules

- A hosted sandbox's connection sleeps with it. Only if the owner turns on the card's switch does intentic keep the bot
  token while the sandbox sleeps, to notice a mention and wake it. This is the one case where a credential leaves the
  sandbox.
- A thread is opened only once an automation answers, so ignored messages leave no empty threads.
- Replies go through plain REST ([src/discord-rest.ts](src/discord-rest.ts)), so they work with no open connection.
- The bot's own speech in a call is not turned into events, so an automation cannot answer itself.
- The runnable gateway is only in the messaging image pack.

## Key files

- [src/gateway.ts](src/gateway.ts): the process, delivery, buttons and voice routes.
- [src/inbound.ts](src/inbound.ts): whether a message is for the bot, and its thread.
- [src/reply.ts](src/reply.ts): how an answer looks in Discord.
- [src/voice.ts](src/voice.ts): transcribing and speaking in calls.
- [src/replay.ts](src/replay.ts): answering what arrived while the sandbox slept.
- [src/publish.ts](src/publish.ts): publishing approved posts.

## Commands

```sh
pnpm --filter @intentic/ext-discord build
pnpm --filter @intentic/ext-discord test
```
