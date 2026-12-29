# whatsapp

Links the sandbox to a WhatsApp number as a linked device, so an agent can read and answer its chats and groups.

The card is called **WhatsApp number**. It installs from the registry as `intentic.whatsapp`. The agent sends through a
`whatsapp` command; the gateway process holds the only session. To just chat with your agent, use
[whatsapp-agent](../whatsapp-agent) instead.

## Rules

- This is unofficial and against WhatsApp's terms. Numbers get banned, so use a dedicated one.
- An install runs no package install. The gateway and command must be bundled whole, including Baileys.
- WhatsApp refuses a made-up operating system or a stale web version when linking.
- WhatsApp sends contacts, chats and recent messages once, right after pairing. The gateway keeps them.
- Messages sent while the device was offline are answered on reconnect, up to a day old. Synced history wakes nothing.
- Sends go one at a time: parallel sends on one connection have misrouted messages.
- Removing the card or changing its number unlinks the device and wipes the session.

## Key files

- [intentic-extension.json](intentic-extension.json): the card, events, process and command.
- [src/client.ts](src/client.ts): the only file that loads Baileys.
- [src/store.ts](src/store.ts): contacts, chats and messages.
- [src/listener.ts](src/listener.ts): incoming messages into events.
- [src/cli.ts](src/cli.ts): the agent's `whatsapp` command.

## Commands

```sh
pnpm turbo run build --filter=@intentic/ext-whatsapp
pnpm --filter @intentic/ext-whatsapp test
```
